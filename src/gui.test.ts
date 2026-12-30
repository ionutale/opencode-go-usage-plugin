import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it, vi } from "vitest"

const GUI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "gui")

type CjsModule = Record<string, any>
type Node = { type: string; props: Record<string, any>; children: Node[] }

/** Evaluates the Psychoscript CommonJS modules with a fake require; Node would treat gui/*.js as ESM. */
function loadCjs(file: string, externals: Record<string, any>, cache = new Map<string, CjsModule>()): CjsModule {
  const cached = cache.get(file)
  if (cached) return cached
  const code = readFileSync(file, "utf8")
  const module = { exports: {} as CjsModule }
  const localRequire = (id: string): any => {
    if (id.startsWith(".")) {
      const target = join(dirname(file), id.endsWith(".js") ? id : `${id}.js`)
      return loadCjs(target, externals, cache)
    }
    return externals[id]
  }
  new Function("require", "module", "exports", code)(localRequire, module, module.exports)
  const loaded = module.exports as CjsModule
  cache.set(file, loaded)
  return loaded
}

function toNodes(value: any): Node[] {
  if (value == null) return []
  if (Array.isArray(value)) return value.flatMap(toNodes)
  if (typeof value === "object" && typeof value.type === "string") return [value as Node]
  return []
}

const fakeUi: Record<string, any> = (() => {
  const layout =
    (type: string) =>
    (...args: any[]): Node => {
      const first = (args[0] ?? {}) as Record<string, any>
      if (args.length >= 3) {
        return { type, props: { ...first, ...(args[1] ?? {}) }, children: toNodes(args[2]) }
      }
      if (Array.isArray(args[1])) return { type, props: { ...first }, children: toNodes(args[1]) }
      if (args[1] && typeof args[1] === "object") {
        return { type, props: { ...first, ...args[1] }, children: toNodes(args[2]) }
      }
      return { type, props: { ...first }, children: [] }
    }
  return {
    box: layout("box"),
    row: layout("row"),
    col: layout("col"),
    frame: layout("frame"),
    text: (content: any, style?: Record<string, any>, props?: Record<string, any>): Node => ({
      type: "text",
      props: { ...(style ?? {}), ...(props ?? {}), content },
      children: [],
    }),
    progressCircle: (props: Record<string, any>): Node => ({ type: "progressCircle", props: { ...props }, children: [] }),
    dialogHeader: (props: Record<string, any>): Node => ({ type: "dialogHeader", props: { ...props }, children: [] }),
    spacer: (props: Record<string, any> = {}): Node => ({ type: "spacer", props: { ...props }, children: [] }),
    hex: (color: string) => color,
  }
})()

function flatten(node: Node | null | undefined): Node[] {
  if (!node) return []
  return [node, ...node.children.flatMap(flatten)]
}

function textNodes(node: Node | null | undefined): Node[] {
  return flatten(node).filter((item) => item.type === "text")
}

function textValues(node: Node | null | undefined): string[] {
  return textNodes(node).map((item) => String(item.props.content))
}

function fakeI18n() {
  const catalog = JSON.parse(readFileSync(join(GUI_DIR, "locales/en.json"), "utf8")) as Record<string, string>
  const host: Record<string, string> = { "ui.common.close": "Close" }
  return {
    T(key: string, args: Record<string, any> = {}) {
      const template = catalog[key] ?? host[key] ?? key
      return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => (args[name] == null ? "" : String(args[name])))
    },
    Direction: () => "ltr",
    Locale: () => ({ id: "en" }),
  }
}

function fakeSignal() {
  const callbacks: Array<(...args: any[]) => void> = []
  return {
    Connect(callback: (...args: any[]) => void) {
      callbacks.push(callback)
      return { Disconnect() {} }
    },
    fire(...args: any[]) {
      for (const callback of callbacks.slice()) callback(...args)
    },
  }
}

const NOW = Date.parse("2026-12-17T12:00:00.000Z")

function usage(
  rolling: number,
  weekly: number,
  monthly: number,
  resets: { rolling?: string; weekly?: string; monthly?: string } = {},
) {
  return {
    rolling: { status: "ok", percent: rolling, resetsAt: resets.rolling ?? "2026-12-17T16:59:30.000Z" },
    weekly: { status: "ok", percent: weekly, resetsAt: resets.weekly ?? "2026-12-21T00:00:30.000Z" },
    monthly: { status: "ok", percent: monthly, resetsAt: resets.monthly ?? "2027-01-07T11:01:30.000Z" },
  }
}

const WORK = { credentialID: "cred_1", label: "Work", active: true, usage: usage(8, 67, 31) }
const PERSONAL = { credentialID: "cred_2", label: "Personal", active: false, usage: usage(72, 31, 88) }
const BACKUP = { credentialID: "cred_3", label: "Backup", active: false, error: "not connected" }

function createHost(options: {
  routed?: { serverId: string; directory: string } | null
  rpc?: (input: any, options: any) => Promise<any>
  now?: number
} = {}) {
  const timers: Array<{ seconds: number; callback: () => void; cancelled: boolean }> = []
  const spawned: Promise<any>[] = []
  const task = {
    spawn(callback: (...args: any[]) => any, ...args: any[]) {
      const result = callback(...args)
      if (result && typeof result.then === "function") spawned.push(result)
      return { cancel() {} }
    },
    delay(seconds: number, callback: () => void) {
      const timer = { seconds, callback, cancelled: false }
      timers.push(timer)
      return timer
    },
    cancel(handle: any) {
      if (handle && typeof handle === "object") handle.cancelled = true
    },
    wait: async () => 0,
  }
  ;(globalThis as any).task = task

  async function settle() {
    for (let round = 0; round < 4; round++) {
      const pending = spawned.splice(0)
      if (pending.length > 0) await Promise.allSettled(pending)
      await Promise.resolve()
    }
  }
  function fire(timer: { seconds: number; callback: () => void; cancelled: boolean }) {
    if (timer.cancelled) return
    timer.cancelled = true
    timer.callback()
  }

  const clock = { now: options.now ?? NOW }
  const routedRef: { current: { serverId: string; directory: string } | null } = {
    current: options.routed === undefined ? { serverId: "local", directory: "/work" } : options.routed,
  }
  const rpcCalls: Array<{ rpcId: string; method: string; input: any; options: any }> = []
  const rpcHandler = options.rpc ?? (async () => ({ ok: true, json: { output: { accounts: [WORK, PERSONAL, BACKUP] } } }))
  const rpc = vi.fn(async (rpcId: string, method: string, input: any, opts: any) => {
    rpcCalls.push({ rpcId, method, input, options: opts })
    return rpcHandler(input, opts)
  })

  let changedVersion = 0
  const changed = {
    Version: () => changedVersion,
    Fire: () => {
      changedVersion += 1
    },
  }
  const sessionsChanged = fakeSignal()
  const serverConnected = fakeSignal()
  const disposing = fakeSignal()
  const dialog = { open: vi.fn(), close: vi.fn(), isOpen: false }
  const i18n = fakeI18n()
  const services: Record<string, any> = {
    Sessions: { Routed: () => routedRef.current, RoutedChanged: sessionsChanged },
    Server: { RpcAsync: rpc, Connected: serverConnected },
    Dialog: {
      Open: (id: string) => {
        dialog.isOpen = true
        dialog.open(id)
      },
      Close: () => {
        dialog.isOpen = false
        dialog.close()
      },
      IsOpen: () => dialog.isOpen,
    },
    I18n: i18n,
    System: { Now: () => clock.now },
  }

  const memo = new Map<string, { version: any; node: Node }>()
  const view = {
    dark: true,
    reducedMotion: false,
    Handler: (callback: any) => callback,
    Memo(key: string, version: any, build: () => Node) {
      const cached = memo.get(key)
      if (cached && cached.version === version) return cached.node
      const node = build()
      memo.set(key, { version, node })
      return node
    },
  }

  const contributions: { slot?: any; dialog?: any } = {}
  const contribution = () => ({ Withdraw() {}, Refresh() {} })
  const ctx = {
    id: "opencode-go-usage",
    half: "window",
    contract: "1.21",
    options: {},
    CreateSignal: () => changed,
    GetService: (name: string) => {
      if (!(name in services)) throw new Error(`unexpected service ${name}`)
      return services[name]
    },
    AddSlot: (spec: any) => {
      contributions.slot = spec
      return contribution()
    },
    AddDialog: (spec: any) => {
      contributions.dialog = spec
      return contribution()
    },
    Disposing: disposing,
    FocusChanged: fakeSignal(),
  }

  const plugin = loadCjs(join(GUI_DIR, "init.js"), {
    "@opencode/plugin": { defineWindow: (setup: any) => ({ setup }), contract: "1.21" },
    "@opencode/ui": fakeUi,
  })
  plugin.setup(ctx)

  return {
    ctx,
    timers,
    fire,
    settle,
    clock,
    routedRef,
    rpcCalls,
    rpc,
    sessionsChanged,
    serverConnected,
    disposing,
    dialog,
    i18n,
    slot: () => contributions.slot,
    dialogSpec: () => contributions.dialog,
    renderSlot: (): Node => contributions.slot.render(view, {}),
    renderDialog: (): Node => contributions.dialog.render(view, {}),
    changedVersion: () => changedVersion,
  }
}

describe("Psychoscript Desktop GUI", () => {
  it("registers the session.header rings and the usage dialog", () => {
    const host = createHost()
    expect(host.slot().at).toBe("session.header")
    expect(host.slot().order).toBe(-10)
    expect(host.slot().id).toBe("rings")
    expect(host.dialogSpec().id).toBe("usage")
    expect(host.dialogSpec().size).toBe("normal")
    expect(host.dialogSpec().layer).toBe("standard")
    expect(host.dialogSpec().title).toBe("OpenCode Go usage")
  })

  it("polls getAll for the routed session's server and directory", async () => {
    const host = createHost()
    await host.settle()
    expect(host.rpcCalls).toHaveLength(1)
    expect(host.rpcCalls[0]).toEqual({
      rpcId: "go-usage",
      method: "getAll",
      input: {},
      options: { timeout: 15, server: "local", directory: "/work" },
    })
  })

  it("polls without a directory scope when no session is routed", async () => {
    const host = createHost({ routed: null })
    await host.settle()
    expect(host.rpcCalls[0]?.options).toEqual({ timeout: 15 })
  })

  it("renders three concentric rings with the active credential's percentages", async () => {
    const host = createHost()
    await host.settle()
    const node = host.renderSlot()
    expect(node.type).toBe("box")
    expect(node.props.role).toBe("button")
    expect(node.props.label).toBe("Work — rolling 8% · weekly 67% · monthly 31%")
    expect(node.props.help).toBe(node.props.label)
    expect(node.props.helpSide).toBe("bottom")
    expect(typeof node.props.onPress).toBe("function")

    const ringBox = node.children[0]!
    expect(ringBox.type).toBe("box")
    expect(ringBox.children).toHaveLength(3)
    expect(ringBox.children.map((ring) => ring.props.key)).toEqual(["rolling", "weekly", "monthly"])
    expect(ringBox.children.map((ring) => ring.props.percentage)).toEqual([8, 67, 31])
    expect(ringBox.children.map((ring) => ring.props.size)).toEqual([16, 12, 8])
    expect(ringBox.children.map((ring) => ring.props.progress)).toEqual([
      "status-success",
      "status-warning",
      "status-success",
    ])
    expect(ringBox.children.map((ring) => ring.props.pin)).toEqual([
      { left: 0, top: 0 },
      { left: 2, top: 2 },
      { left: 4, top: 4 },
    ])
  })

  it("dims empty neutral rings while loading", () => {
    const host = createHost({
      rpc: () => new Promise(() => {}),
    })
    const node = host.renderSlot()
    expect(node.props.label).toBe("Go usage: loading…")
    const ringBox = node.children[0]!
    expect(ringBox.props.opacity).toBe(0.45)
    expect(ringBox.children.every((ring) => ring.props.progress === "icon-weaker")).toBe(true)
  })

  it("refreshes fresh and opens the dialog when the rings are pressed", async () => {
    let accounts = [WORK, PERSONAL, BACKUP]
    const host = createHost({
      rpc: async () => ({ ok: true, json: { output: { accounts } } }),
    })
    await host.settle()
    accounts = [{ credentialID: "cred_2", label: "Personal", active: true, usage: usage(10, 20, 30) }]

    host.renderSlot().props.onPress()
    expect(host.dialog.open).toHaveBeenCalledWith("usage")
    expect(host.dialog.isOpen).toBe(true)
    await host.settle()

    expect(host.rpcCalls).toHaveLength(2)
    expect(host.rpcCalls[1]?.input).toEqual({ fresh: true })
    expect(host.renderSlot().props.label).toBe("Personal — rolling 10% · weekly 20% · monthly 30%")
  })

  it("resets and refetches when the routed session's location changes", async () => {
    const host = createHost()
    await host.settle()
    expect(host.rpcCalls).toHaveLength(1)

    host.routedRef.current = { serverId: "remote", directory: "/other" }
    host.sessionsChanged.fire()
    expect(host.renderSlot().props.label).toBe("Go usage: loading…")
    await host.settle()

    expect(host.rpcCalls).toHaveLength(2)
    expect(host.rpcCalls[1]?.options).toEqual({ timeout: 15, server: "remote", directory: "/other" })

    host.routedRef.current = { serverId: "remote", directory: "/other" }
    host.sessionsChanged.fire()
    await host.settle()
    expect(host.rpcCalls).toHaveLength(2)
  })

  it("polls again after ten minutes and cancels timers when disposed", async () => {
    const host = createHost()
    await host.settle()
    const poll = host.timers.find((timer) => !timer.cancelled && timer.seconds === 600)
    expect(poll).toBeDefined()
    host.fire(poll!)
    await host.settle()
    expect(host.rpcCalls).toHaveLength(2)
    expect(host.timers.some((timer) => !timer.cancelled && timer.seconds === 600)).toBe(true)

    host.disposing.fire()
    expect(host.timers.every((timer) => timer.cancelled)).toBe(true)
  })

  it("renders the dialog with every credential, Active badge, percentage colors and countdowns", async () => {
    const host = createHost()
    await host.settle()
    host.dialog.isOpen = true
    const node = host.renderDialog()

    const header = flatten(node).find((item) => item.type === "dialogHeader")
    expect(header?.props.title).toBe("OpenCode Go usage")

    const values = textValues(node)
    expect(values).toContain("Work")
    expect(values).toContain("Active")
    expect(values).toContain("Rolling")
    expect(values).toContain("8%")
    expect(values).toContain("· resets in 4h 59m")
    expect(values).toContain("Weekly")
    expect(values).toContain("67%")
    expect(values).toContain("· resets in 3d 12h")
    expect(values).toContain("Monthly")
    expect(values).toContain("31%")
    expect(values).toContain("· resets in 20d 23h")
    expect(values).toContain("Personal")
    expect(values).toContain("72%")
    expect(values).toContain("88%")
    expect(values).toContain("Backup")
    expect(values).toContain("not connected")

    const nodes = textNodes(node)
    expect(nodes.find((item) => item.props.content === "67%")?.props.color).toBe("status-warning")
    expect(nodes.find((item) => item.props.content === "88%")?.props.color).toBe("status-danger")
    expect(nodes.find((item) => item.props.content === "72%")?.props.color).toBe("status-warning")
    expect(nodes.find((item) => item.props.content === "Active")?.props.color).toBe("status-success")
    expect(nodes.filter((item) => item.props.content === "Active")).toHaveLength(1)
  })

  it("marks a stale credential as cached and falls back to Usage unavailable without an error", async () => {
    const stale = { credentialID: "cred_4", label: "Cached", active: false, usage: usage(0, 0, 0), stale: true }
    const missing = { credentialID: "cred_5", label: "Missing", active: false }
    const host = createHost({
      rpc: async () => ({ ok: true, json: { data: { output: { accounts: [stale, missing] } } } }),
    })
    await host.settle()
    expect(host.renderSlot().props.label).toBe("Cached — rolling 0% · weekly 0% · monthly 0%")
    host.dialog.isOpen = true
    const values = textValues(host.renderDialog())
    expect(values).toContain("cached")
    expect(values).toContain("Usage unavailable")
  })

  it("shows RPC error text in the tooltip and dialog and keeps an empty list fallback", async () => {
    const host = createHost({
      rpc: async () => ({
        ok: false,
        status: 400,
        json: {
          data: {
            _tag: "RpcError",
            type: "rpc.go-usage.upstream",
            message: "unreachable",
            data: { message: "unreachable" },
          },
        },
        text: "",
        error: "unreachable",
      }),
    })
    await host.settle()
    expect(host.renderSlot().props.label).toBe("Go usage: unreachable")
    host.dialog.isOpen = true
    const values = textValues(host.renderDialog())
    expect(values).toContain("Go usage: unreachable")
    expect(values).toContain("No OpenCode Go accounts found")
  })

  it("shows the transport error when the RPC cannot reach the server", async () => {
    const host = createHost({
      rpc: async () => ({ ok: false, status: 0, text: "", error: "This window has no server" }),
    })
    await host.settle()
    expect(host.renderSlot().props.label).toBe("Go usage: This window has no server")
  })

  it("schedules the dialog's next countdown wake at the next minute boundary", async () => {
    const host = createHost()
    await host.settle()
    host.dialog.isOpen = true
    host.renderDialog()
    const tick = host.timers.find((timer) => !timer.cancelled && timer.seconds < 600)
    expect(tick).toBeDefined()
    expect(tick!.seconds).toBeCloseTo(30.001, 3)

    const before = host.changedVersion()
    host.fire(tick!)
    expect(host.changedVersion()).toBe(before + 1)
  })

  it("groups Accounts into sections: monthly quota remaining on top, no monthly quota left below", async () => {
    const full = {
      credentialID: "cred_4",
      label: "Full",
      active: false,
      usage: {
        ...usage(0, 10, 100),
        monthly: { status: "rate-limited", percent: 100, resetsAt: "2027-01-07T11:01:30.000Z" },
      },
    }
    const host = createHost({
      rpc: async () => ({ ok: true, json: { output: { accounts: [full, WORK, BACKUP, PERSONAL] } } }),
    })
    await host.settle()
    host.dialog.isOpen = true
    const node = host.renderDialog()

    const body = flatten(node).find((item) => item.props.key === "usage-body")!
    expect(body.children.map((section) => section.props.key)).toEqual(["section:remaining", "section:exhausted"])

    const [remaining, exhausted] = body.children
    expect(textValues(remaining)).toEqual([
      "Monthly quota remaining",
      "Work",
      "Active",
      "Rolling",
      "8%",
      "· resets in 4h 59m",
      "Weekly",
      "67%",
      "· resets in 3d 12h",
      "Monthly",
      "31%",
      "· resets in 20d 23h",
      "Personal",
      "Rolling",
      "72%",
      "· resets in 4h 59m",
      "Weekly",
      "31%",
      "· resets in 3d 12h",
      "Monthly",
      "88%",
      "· resets in 20d 23h",
    ])
    expect(textValues(exhausted)).toEqual([
      "No monthly quota left",
      "Full",
      "Rolling",
      "0%",
      "· resets in 4h 59m",
      "Weekly",
      "10%",
      "· resets in 3d 12h",
      "Monthly",
      "100%",
      "· resets in 20d 23h",
      "Backup",
      "not connected",
    ])

    const allValues = textValues(node)
    const sectionGap = allValues.indexOf("No monthly quota left")
    expect(allValues.indexOf("Monthly quota remaining")).toBeLessThan(allValues.indexOf("Work"))
    expect(allValues.indexOf("Personal")).toBeLessThan(sectionGap)
    expect(sectionGap).toBeLessThan(allValues.indexOf("Full"))
  })

  it("omits a section when it has no Accounts", async () => {
    const onlyRemaining = createHost({
      rpc: async () => ({ ok: true, json: { output: { accounts: [WORK] } } }),
    })
    await onlyRemaining.settle()
    onlyRemaining.dialog.isOpen = true
    const remainingBody = flatten(onlyRemaining.renderDialog()).find((item) => item.props.key === "usage-body")!
    expect(remainingBody.children.map((section) => section.props.key)).toEqual(["section:remaining"])
    expect(textValues(onlyRemaining.renderDialog())).not.toContain("No monthly quota left")

    const onlyExhausted = createHost({
      rpc: async () => ({ ok: true, json: { output: { accounts: [BACKUP] } } }),
    })
    await onlyExhausted.settle()
    onlyExhausted.dialog.isOpen = true
    const exhaustedBody = flatten(onlyExhausted.renderDialog()).find((item) => item.props.key === "usage-body")!
    expect(exhaustedBody.children.map((section) => section.props.key)).toEqual(["section:exhausted"])
    expect(textValues(onlyExhausted.renderDialog())).not.toContain("Monthly quota remaining")
  })

  it("keeps the previous accounts' tooltip while the dialog is reopened", async () => {
    const host = createHost()
    await host.settle()
    host.dialogSpec().onDismiss()
    expect(host.renderSlot().props.label).toBe("Work — rolling 8% · weekly 67% · monthly 31%")
  })
})

describe("format.js", () => {
  const format = loadCjs(join(GUI_DIR, "format.js"), {})
  const i18n = fakeI18n()

  it("parses ISO timestamps without Date and agrees with Date.parse", () => {
    const samples = [
      "2026-12-21T00:00:00.000Z",
      "2027-01-07T11:01:31.000Z",
      "2026-12-17T12:00:00+02:00",
      "2026-12-17T12:00:00.5-05:30",
      "2026-12-17 12:00:00Z",
    ]
    for (const sample of samples) {
      expect(format.parseTime(sample)).toBe(Date.parse(sample))
    }
    expect(format.parseTime("not a date")).toBeNaN()
    expect(format.parseTime("2026-13-01T00:00:00Z")).toBeNaN()
  })

  it("formats remaining durations", () => {
    expect(format.formatDuration(4 * 3600000 + 59 * 60000)).toBe("4h 59m")
    expect(format.formatDuration(3 * 86400000 + 12 * 3600000)).toBe("3d 12h")
    expect(format.formatDuration(20 * 86400000 + 23 * 3600000)).toBe("20d 23h")
    expect(format.formatDuration(59000)).toBe("0m")
    expect(format.formatDuration(-1)).toBe("0m")
    expect(format.formatDuration(Number.NaN)).toBe("0m")
    expect(format.formatResetsIn("2026-12-21T00:00:00.000Z", NOW)).toBe("3d 12h")
    expect(format.formatResetsIn("garbage", NOW)).toBe("0m")
  })

  it("maps percentages to usage tones and semantic colors", () => {
    expect(format.usageTone(0)).toBe("success")
    expect(format.usageTone(49.9)).toBe("success")
    expect(format.usageTone(50)).toBe("warning")
    expect(format.usageTone(74.9)).toBe("warning")
    expect(format.usageTone(75)).toBe("danger")
    expect(format.usageTone(100)).toBe("danger")
    expect(format.usageTone(Number.NaN)).toBe("neutral")
    expect(format.usageTextColor(80)).toBe("status-danger")
    expect(format.usageTextColor(60)).toBe("status-warning")
    expect(format.usageTextColor(10)).toBe("status-success")
    expect(format.usageTextColor(Number.NaN)).toBe("text-weaker")
    expect(format.usageProgressColor(80)).toBe("status-danger")
    expect(format.usageProgressColor(Number.NaN)).toBe("icon-weaker")
    expect(format.roundPercent(67.6)).toBe(68)
    expect(format.roundPercent(Number.NaN)).toBe(0)
    expect(format.clampPercent(-3)).toBe(0)
    expect(format.clampPercent(140)).toBe(100)
    expect(format.clampPercent(Number.NaN)).toBe(0)
  })

  it("chooses the active credential with usage, else the first with usage", () => {
    const ok = (accounts: any[]) => ({ phase: "ok", accounts })
    expect(format.activeAccount(ok([BACKUP, PERSONAL, WORK]))).toBe(WORK)
    expect(format.activeAccount(ok([{ credentialID: "x", label: "No usage", active: true }, BACKUP, WORK]))).toBe(
      WORK,
    )
    expect(format.activeAccount(ok([BACKUP]))).toBeUndefined()
    expect(format.activeAccount({ phase: "loading" })).toBeUndefined()
    expect(format.accountsOf({ phase: "error", text: "x" })).toEqual([])
  })

  it("builds the loading, error, no-usage and tooltip summaries", () => {
    expect(format.summary({ phase: "loading" }, i18n)).toBe("Go usage: loading…")
    expect(format.summary({ phase: "error", text: "unreachable" }, i18n)).toBe("Go usage: unreachable")
    expect(format.summary({ phase: "ok", accounts: [BACKUP] }, i18n)).toBe("Go usage unavailable")
    expect(format.summary({ phase: "ok", accounts: [WORK] }, i18n)).toBe(
      "Work — rolling 8% · weekly 67% · monthly 31%",
    )
  })

  it("unwraps raw and transport-wrapped RPC bodies", () => {
    const accounts = [WORK]
    expect(format.extractAccounts({ ok: true, json: { output: { accounts } } })).toEqual(accounts)
    expect(format.extractAccounts({ ok: true, json: { data: { output: { accounts } } } })).toEqual(accounts)
    expect(format.extractAccounts({ ok: true, json: { data: { accounts } } })).toEqual(accounts)
    expect(format.extractAccounts({ ok: true, json: { output: { accounts: [] } } })).toEqual([])
    expect(format.extractAccounts({ ok: true, json: { output: {} } })).toBeNull()
    expect(format.extractAccounts({ ok: false, json: { output: { accounts } } })).toBeNull()
    expect(format.extractAccounts(null)).toBeNull()
  })

  it("maps declared RPC errors, wrapped errors and messages", () => {
    expect(format.describeRpcError({ type: "rpc.go-usage.no_credential", message: "x" })).toBe("not connected")
    expect(format.describeRpcError({ data: { type: "rpc.go-usage.unauthorized", message: "x" } })).toBe(
      "check API key",
    )
    expect(format.describeRpcError({ type: "rpc.go-usage.reauth", message: "x" })).toBe("reconnect account")
    expect(format.describeRpcError({ type: "rpc.go-usage.forbidden", message: "x" })).toBe("Go plan required")
    expect(format.describeRpcError({ type: "rpc.go-usage.upstream", message: "x" })).toBe("unreachable")
    expect(format.describeRpcError(new Error("boom"))).toBe("boom")
    expect(format.describeRpcError({ data: { message: "nested" } })).toBe("nested")
    expect(format.describeRpcError({ type: "rpc.invalid_input", message: "Invalid RPC input" })).toBe(
      "Invalid RPC input",
    )
    expect(format.describeRpcError({})).toBe("unreachable")
  })

  it("maps failed responses, timeout text and transport errors", () => {
    const timeoutMessage = format.describeResponseError({ ok: false, status: 0 }, i18n, true)
    expect(timeoutMessage).toBe("timed out")
    expect(
      format.describeResponseError(
        { ok: false, status: 400, json: { type: "rpc.go-usage.upstream", message: "unreachable" } },
        i18n,
        false,
      ),
    ).toBe("unreachable")
    expect(format.describeResponseError({ ok: false, status: 0, error: "no server" }, i18n, false)).toBe("no server")
    expect(format.describeResponseError(undefined, i18n, false)).toBe("unreachable")
  })

  it("classifies Accounts by remaining monthly quota and preserves order in each group", () => {
    const monthly = (status: string, percent: number) => ({
      credentialID: "c",
      label: "c",
      active: false,
      usage: { monthly: { status, percent, resetsAt: "2027-01-07T11:01:30.000Z" } },
    })
    expect(format.hasMonthlyQuota(WORK)).toBe(true)
    expect(format.hasMonthlyQuota(PERSONAL)).toBe(true)
    expect(format.hasMonthlyQuota(BACKUP)).toBe(false)
    expect(format.hasMonthlyQuota(null)).toBe(false)
    expect(format.hasMonthlyQuota(monthly("ok", 0))).toBe(true)
    expect(format.hasMonthlyQuota(monthly("ok", 99.4))).toBe(true)
    expect(format.hasMonthlyQuota(monthly("ok", 99.6))).toBe(false)
    expect(format.hasMonthlyQuota(monthly("ok", 100))).toBe(false)
    expect(format.hasMonthlyQuota(monthly("ok", Number.NaN))).toBe(false)
    expect(format.hasMonthlyQuota(monthly("rate-limited", 100))).toBe(false)
    expect(format.hasMonthlyQuota(monthly("rate-limited", 40))).toBe(false)
    expect(
      format.hasMonthlyQuota({
        credentialID: "x",
        label: "x",
        active: false,
        usage: { rolling: { status: "ok", percent: 0, resetsAt: "2026-12-17T16:59:30.000Z" } },
      }),
    ).toBe(false)

    const full = { ...monthly("rate-limited", 100), credentialID: "d", label: "Full" }
    const split = format.splitByMonthlyQuota([full, WORK, BACKUP, PERSONAL])
    expect(split.remaining.map((account: any) => account.label)).toEqual(["Work", "Personal"])
    expect(split.exhausted.map((account: any) => account.label)).toEqual(["Full", "Backup"])
  })

  it("computes countdown buckets and the next minute-boundary wait", () => {
    const accounts = [{ usage: usage(8, 67, 31) }]
    expect(format.countdownBucket(accounts, NOW)).toBe("299.5040.30181")
    // Every window sits at :30 past the minute, so the next label change is in 30001 ms.
    expect(format.nextCountdownWait(accounts, NOW)).toBe(30001)
    // One second later the next label change is 29001 ms away.
    expect(format.nextCountdownWait(accounts, NOW + 1000)).toBe(29001)
    // A lone window under a minute left already reads 0m and needs no further wake.
    const soon = { rolling: { status: "ok", percent: 0, resetsAt: new Date(NOW + 30000).toISOString() } }
    expect(format.nextCountdownWait([{ usage: soon }], NOW)).toBeNull()
  })
})

describe("Psychoscript manifest and package wiring", () => {
  const root = join(GUI_DIR, "..")
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, any>
  const toml = readFileSync(join(GUI_DIR, "plugin.toml"), "utf8")

  it("exports the Psychoscript manifest folder from ./gui-experimental", () => {
    expect(pkg.exports["./gui-experimental"]).toBe("./gui/plugin.toml")
    expect(pkg.files).toContain("gui")
    expect(pkg.scripts["build:gui"]).toBeUndefined()
    expect(pkg.devDependencies.vite).toBeUndefined()
  })

  it("declares the manifest fields OpenCode Desktop 2.6.0 expects", () => {
    expect(toml).toMatch(/^id = "opencode-go-usage"$/m)
    expect(toml).toMatch(/^contract = "1\.20"$/m)
    expect(toml).toMatch(/^entry = "init\.js"$/m)
    expect(toml).toMatch(/^capabilities = \["server-write"\]$/m)
    const version = /^version = "([^"]+)"$/m.exec(toml)?.[1]
    expect(version).toBe(pkg.version)
    expect(toml).toContain("#:schema ../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json")
  })

  it("keeps every message key in the English catalog", () => {
    const catalog = JSON.parse(readFileSync(join(GUI_DIR, "locales/en.json"), "utf8")) as Record<string, string>
    const files = ["init.js", "view.js", "format.js"]
    const used = new Set<string>()
    for (const file of files) {
      const source = readFileSync(join(GUI_DIR, file), "utf8")
      for (const match of source.matchAll(/T\("([^"]+)"/g)) used.add(match[1]!)
    }
    for (const key of used) {
      if (key === "ui.common.close") continue
      expect(catalog[key], `missing locale key ${key}`).toBeTypeOf("string")
    }
    expect(catalog["rings.timedOut"]).toBe("timed out")
  })
})
