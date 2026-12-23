import { afterEach, describe, expect, it, vi } from "vitest"
import { createFailover } from "./index"

const failover = createFailover(() => {})

const HOUR = 3_600_000
const BASE = Date.now()

type UsageResponse = {
  usage: {
    rolling: { status: string; percent: number; resetsAt: string }
    weekly: { status: string; percent: number; resetsAt: string }
    monthly: { status: string; percent: number; resetsAt: string }
  }
}

function usagePayload(
  rolling: number,
  options: {
    blocked?: boolean
    resetInMs?: number
    resetAllMs?: number
    monthlyResetMs?: number
    weekly?: number
    monthly?: number
  } = {},
): UsageResponse {
  const at = (ms: number) => new Date(BASE + ms).toISOString()
  const all = options.resetAllMs
  return {
    usage: {
      rolling: {
        status: options.blocked ? "exhausted" : "ok",
        percent: rolling,
        resetsAt: at(all ?? options.resetInMs ?? HOUR),
      },
      weekly: {
        status: "ok",
        percent: options.weekly ?? Math.max(0, rolling - 1),
        resetsAt: at(all ?? 2 * HOUR),
      },
      monthly: {
        status: "ok",
        percent: options.monthly ?? Math.max(0, rolling - 2),
        resetsAt: at(all ?? options.monthlyResetMs ?? 72 * HOUR),
      },
    },
  }
}

const CONNECTIONS = [
  { type: "credential", id: "cred_1", label: "Work", method: "key" },
  { type: "credential", id: "cred_2", label: "Personal", method: "key" },
  { type: "credential", id: "cred_3", label: "Backup", method: "key" },
]

type Hook = { name: string; callback: (event: unknown) => Promise<void> | void; options?: { providerID?: string } }

function fakeContext(input: {
  usage: Record<string, UsageResponse>
  active?: string
  options?: Record<string, unknown>
  connections?: ReadonlyArray<unknown>
  sessionModel?: string | null
  failActivation?: string
  integrationID?: string
  includeProvider?: boolean
}) {
  let active = input.active ?? "cred_1"
  const hooks: Hook[] = []
  const activated: string[] = []
  const synthetic: string[] = []
  const integrationLookups: string[] = []
  const connections = input.connections ?? CONNECTIONS

  const ctx: Record<string, unknown> = {
    options: { evaluateIntervalMs: 0, ...(input.options ?? {}) },
    integration: {
      get: async ({ integrationID }: { integrationID: string }) => {
        integrationLookups.push(integrationID)
        return { data: { connections } }
      },
      connection: {
        active: async (integrationID: string) => {
          integrationLookups.push(integrationID)
          return connections.find((entry) => (entry as Record<string, unknown>).type === "credential" && (entry as Record<string, unknown>).id === active)
        },
        resolve: async (connection: { id: string }) => ({ type: "api", key: connection.id }),
      },
    },
    credential: {
      activate: async ({ credentialID }: { credentialID: string }) => {
        if (input.failActivation === credentialID) {
          input.failActivation = undefined
          throw new Error("activation failed")
        }
        active = credentialID
        activated.push(credentialID)
      },
    },
    session: {
      hook: async (name: string, callback: Hook["callback"], options?: Hook["options"]) => {
        hooks.push({ name, callback, options })
        return { dispose: async () => {} }
      },
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        model:
          input.sessionModel === null
            ? undefined
            : { providerID: input.sessionModel ?? "opencode-go", id: "deepseek-v4.1-flash" },
      }),
      synthetic: async ({ text }: { text: string }) => {
        synthetic.push(text)
      },
    },
  }
  if (input.includeProvider !== false) {
    ctx.provider = {
      get: async ({ providerID }: { providerID: string }) => ({
        data: { id: providerID, integrationID: input.integrationID },
      }),
    }
  }

  return {
    ctx,
    activated,
    synthetic,
    integrationLookups,
    hooks,
    hook: (name: string) => hooks.find((entry) => entry.name === name)?.callback,
  }
}

function stubUsage(usage: Record<string, UsageResponse>) {
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    const header = (init?.headers as Record<string, string>).Authorization
    const id = header.replace("Bearer ", "")
    const payload = usage[id] ?? usagePayload(0)
    return new Response(JSON.stringify(payload), { status: 200 })
  })
}

async function setup(input: Parameters<typeof fakeContext>[0]) {
  const fake = fakeContext(input)
  stubUsage(input.usage)
  const cleanup = await (
    failover as unknown as {
      setup: (ctx: unknown) => Promise<(() => void) | void>
    }
  ).setup(fake.ctx)
  return { ...fake, cleanup: cleanup ?? (() => {}) }
}

function retryEvent(
  error: { type: string; message: string; status?: number; retryAfterMs?: number },
  attempt = 1,
) {
  return {
    sessionID: "ses_1",
    agent: "build",
    model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    error,
    attempt,
    decision: { retry: false as const } as { retry: boolean; delay?: number },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("hook registration", () => {
  it("registers a provider-scoped retry hook and a prompt hook", async () => {
    const fake = await setup({ usage: {} })
    expect(fake.hook("retry")).toBeTypeOf("function")
    expect(fake.hook("prompt")).toBeTypeOf("function")
    expect(fake.hooks.find((entry) => entry.name === "retry")?.options?.providerID).toBe("opencode-go")
  })
})

describe("Provider-aligned Accounts", () => {
  it("reads and activates Accounts from the integration the Provider reports", async () => {
    const fake = await setup({
      integrationID: "opencode",
      usage: {
        cred_1: usagePayload(100, { blocked: true }),
        cred_2: usagePayload(10, { monthlyResetMs: 24 * HOUR }),
        cred_3: usagePayload(20, { monthlyResetMs: 72 * HOUR }),
      },
    })

    await fake.hook("prompt")!({ sessionID: "ses_1" })

    expect(fake.activated).toEqual(["cred_2"])
    expect(fake.integrationLookups.length).toBeGreaterThan(0)
    expect(new Set(fake.integrationLookups)).toEqual(new Set(["opencode"]))
  })

  it("falls back to the legacy integration when the host reports none", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { monthlyResetMs: 72 * HOUR }),
        cred_2: usagePayload(10, { monthlyResetMs: 24 * HOUR }),
        cred_3: usagePayload(10, { monthlyResetMs: 48 * HOUR }),
      },
    })

    await fake.hook("prompt")!({ sessionID: "ses_1" })

    expect(fake.activated).toEqual(["cred_2"])
    expect(new Set(fake.integrationLookups)).toEqual(new Set(["opencode-go"]))
  })
})

describe("reactive failover", () => {
  it("rotates to the account whose plan renews soonest, even with less headroom", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(100, { blocked: true, resetAllMs: HOUR }),
        cred_2: usagePayload(20, { monthlyResetMs: 72 * HOUR }),
        cred_3: usagePayload(60, { monthlyResetMs: 24 * HOUR }),
      },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "usage limit reached", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual(["cred_3"])
    expect(event.decision).toEqual({ retry: true, delay: 0 })
  })

  it("rotates to the account with the most headroom when renewals tie", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(100, { blocked: true }), cred_2: usagePayload(20), cred_3: usagePayload(90) },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "usage limit reached", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual(["cred_2"])
    expect(event.decision).toEqual({ retry: true, delay: 0 })
  })

  it("does not rotate on a bare 429 when the active account is far from its limit", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(40), cred_2: usagePayload(10), cred_3: usagePayload(5) },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "RateLimitExceeded", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual([])
    expect(event.decision).toEqual({ retry: false })
  })

  it("rotates on a 429 whose message names a quota", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(40), cred_2: usagePayload(10), cred_3: usagePayload(5) },
    })
    const event = retryEvent({ type: "provider.unknown", message: "You have exceeded your quota", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toHaveLength(1)
    expect(event.decision).toEqual({ retry: true, delay: 0 })
  })

  it("keeps the 429 guard when proactive switching is disabled", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(40), cred_2: usagePayload(10) },
      options: { proactiveThreshold: 0 },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "RateLimitExceeded", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual([])
    expect(event.decision).toEqual({ retry: false })
  })

  it("tries the next account when activation fails", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(100, { blocked: true }), cred_2: usagePayload(20), cred_3: usagePayload(10) },
      failActivation: "cred_3",
    })
    const event = retryEvent({ type: "provider.go-limit", message: "usage limit reached", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual(["cred_2"])
    expect(event.decision).toEqual({ retry: true, delay: 0 })
  })

  it("honors the host retryAfter when every reset is already past", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(100, { blocked: true, resetAllMs: -HOUR }),
        cred_2: usagePayload(100, { blocked: true, resetAllMs: -HOUR }),
        cred_3: usagePayload(100, { blocked: true, resetAllMs: -HOUR }),
      },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "limit reached", status: 429 })
    event.error.retryAfterMs = 60_000
    await fake.hook("retry")!(event)
    expect(event.decision.retry).toBe(true)
    expect(event.decision.delay).toBeGreaterThanOrEqual(60_000)
  })

  it("still rotates on a named Go limit at 429, even below the threshold", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(40), cred_2: usagePayload(30), cred_3: usagePayload(20) },
    })
    const event = retryEvent({ type: "provider.go-limit", message: "usage limit reached", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual(["cred_3"])
    expect(event.decision).toEqual({ retry: true, delay: 0 })
  })

  it("still rotates on a bare 429 when the active account is blocked", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(100, { blocked: true }), cred_2: usagePayload(10), cred_3: usagePayload(20) },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "RateLimitExceeded", status: 429 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toHaveLength(1)
    expect(event.decision).toEqual({ retry: true, delay: 0 })
  })

  it("leaves the decision alone for a non-limit error", async () => {
    const fake = await setup({ usage: { cred_1: usagePayload(40), cred_2: usagePayload(10) } })
    const event = retryEvent({ type: "provider.invalid-request", message: "bad tool schema", status: 400 })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual([])
    expect(event.decision).toEqual({ retry: false })
  })

  it("waits for the soonest reset when every account is blocked", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(100, { blocked: true, resetInMs: HOUR }),
        cred_2: usagePayload(100, { blocked: true, resetInMs: 2 * HOUR }),
        cred_3: usagePayload(100, { blocked: true, resetInMs: 3 * HOUR }),
      },
      options: { maxWaitMs: 24 * HOUR },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "weekly limit reached" })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual([])
    expect(event.decision.retry).toBe(true)
    expect(event.decision.delay).toBeGreaterThanOrEqual(HOUR)
    expect(event.decision.delay).toBeLessThan(HOUR + 10_000)
  })

  it("does not rotate to the same account twice in one turn", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(100, { blocked: true }), cred_2: usagePayload(90), cred_3: usagePayload(20) },
    })
    const retry = fake.hook("retry")!
    const first = retryEvent({ type: "provider.rate-limit", message: "limit reached" })
    await retry(first)
    expect(fake.activated).toEqual(["cred_3"])

    const second = retryEvent({ type: "provider.rate-limit", message: "limit reached" }, 2)
    await retry(second)
    expect(fake.activated).toEqual(["cred_3", "cred_2"])

    const third = retryEvent({ type: "provider.rate-limit", message: "limit reached" }, 3)
    await retry(third)
    expect(fake.activated).toEqual(["cred_3", "cred_2"])
    // Every account was tried and usage still calls some available: waiting
    // cannot help, so the error surfaces instead of a buffer-only retry.
    expect(third.decision).toEqual({ retry: false })
  })

  it("does not throw when usage lookups fail", async () => {
    const fake = fakeContext({ usage: {} })
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down")
    })
    await (failover as unknown as { setup: (ctx: unknown) => Promise<void> | void }).setup(fake.ctx)
    const event = retryEvent({ type: "provider.rate-limit", message: "limit reached" })
    await expect(fake.hook("retry")!(event)).resolves.toBeUndefined()
  })
})

describe("failure isolation", () => {
  it("still rotates when one account's usage cannot be read", async () => {
    const usage = { cred_1: usagePayload(100, { blocked: true }), cred_2: usagePayload(10), cred_3: usagePayload(50) }
    const fake = fakeContext({ usage })
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      const key = (init?.headers as Record<string, string>).Authorization.replace("Bearer ", "")
      if (key === "cred_1") throw new Error("401 from one account")
      return new Response(JSON.stringify(usage[key as keyof typeof usage]), { status: 200 })
    })
    await (failover as unknown as { setup: (ctx: unknown) => Promise<void> | void }).setup(fake.ctx)
    const event = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual(["cred_2"])
  })

  it("switches to a known account when the active account's usage cannot be read", async () => {
    const usage = {
      cred_1: usagePayload(20, { monthlyResetMs: 72 * HOUR }),
      cred_2: usagePayload(10, { monthlyResetMs: 24 * HOUR }),
      cred_3: usagePayload(5, { monthlyResetMs: 100 * HOUR }),
    }
    const fake = fakeContext({ usage, active: "cred_1", options: { proactiveThreshold: 100 } })
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      const key = (init?.headers as Record<string, string>).Authorization.replace("Bearer ", "")
      if (key === "cred_1") throw new Error("401 from one account")
      return new Response(JSON.stringify(usage[key as keyof typeof usage]), { status: 200 })
    })
    await (failover as unknown as { setup: (ctx: unknown) => Promise<void> | void }).setup(fake.ctx)
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_2"])
  })

  it("does nothing when only one credential is saved", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(40) },
      connections: [CONNECTIONS[0]],
      options: { proactiveThreshold: 1 },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    const event = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" })
    await fake.hook("retry")!(event)
    expect(fake.activated).toEqual([])
  })
})

describe("degraded mode", () => {
  it("rotates at most once per account per turn and then surfaces the error", async () => {
    const fake = fakeContext({ usage: {} })
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down")
    })
    await (failover as unknown as { setup: (ctx: unknown) => Promise<void> | void }).setup(fake.ctx)
    const retry = fake.hook("retry")!

    const first = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" }, 1)
    await retry(first)
    const second = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" }, 2)
    await retry(second)
    const third = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" }, 3)
    await retry(third)
    const fourth = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" }, 4)
    await retry(fourth)

    expect(fake.activated).toEqual(["cred_2", "cred_3"])
    expect(third.decision).toEqual({ retry: false })
    expect(fourth.decision).toEqual({ retry: false })
  })

  it("surfaces instead of waiting when every account was tried and usage still looks available", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(100, { blocked: true }),
        cred_2: usagePayload(20),
        cred_3: usagePayload(60),
      },
    })
    const retry = fake.hook("retry")!

    const first = retryEvent({ type: "provider.rate-limit", message: "limit reached" }, 1)
    await retry(first)
    const second = retryEvent({ type: "provider.rate-limit", message: "limit reached" }, 2)
    await retry(second)
    const third = retryEvent({ type: "provider.rate-limit", message: "limit reached" }, 3)
    await retry(third)

    expect(fake.activated).toHaveLength(2)
    expect(third.decision).toEqual({ retry: false })
  })
})

describe("notifications", () => {
  it("announces a reactive switch when notify is on", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(100, { blocked: true }), cred_2: usagePayload(10), cred_3: usagePayload(90) },
      options: { notify: true },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" })
    await fake.hook("retry")!(event)
    expect(fake.synthetic).toHaveLength(1)
    expect(fake.synthetic[0]).toContain("Personal")
  })

  it("stays quiet when notify is off", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(100, { blocked: true }), cred_2: usagePayload(10), cred_3: usagePayload(90) },
    })
    const event = retryEvent({ type: "provider.rate-limit", message: "usage limit reached" })
    await fake.hook("retry")!(event)
    expect(fake.synthetic).toEqual([])
  })
})

describe("proactive switching", () => {
  it("switches to the earliest-renewing account while the active is below the drain threshold", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(40, { monthlyResetMs: 72 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 24 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      options: { proactiveThreshold: 90 },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_2"])
  })

  it("does not switch when the active account is the earliest renewal and below the threshold", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { monthlyResetMs: 24 * HOUR }),
        cred_2: usagePayload(10, { monthlyResetMs: 48 * HOUR }),
        cred_3: usagePayload(5, { monthlyResetMs: 100 * HOUR }),
      },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual([])
  })

  it("moves on when the earliest-renewing account reaches the drain threshold", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(5, { weekly: 5, monthly: 90, monthlyResetMs: 24 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 48 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      options: { proactiveThreshold: 90 },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_2"])
  })

  it("honors a lower headroom floor when squeezing the last points", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { weekly: 93, monthly: 20, monthlyResetMs: 24 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 48 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      active: "cred_2",
      options: { proactiveThreshold: 90, minHeadroom: 5 },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_1"])
  })

  it("honors a configured headroom floor", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { weekly: 93, monthly: 20, monthlyResetMs: 24 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 48 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      active: "cred_2",
      options: { proactiveThreshold: 90, minHeadroom: 10 },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual([])
  })

  it("uses the earliest account even when its weekly window is near the limit", async () => {
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { weekly: 93, monthly: 20, monthlyResetMs: 24 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 48 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      active: "cred_2",
      options: { proactiveThreshold: 100 },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_1"])
  })

  it("uses the earliest account until a short window blocks, then moves on", async () => {
    const usage = {
      cred_1: usagePayload(20, { weekly: 93, monthly: 20, monthlyResetMs: 24 * HOUR }),
      cred_2: usagePayload(12, { monthlyResetMs: 48 * HOUR }),
      cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
    }
    const fake = await setup({
      usage,
      active: "cred_2",
      options: { proactiveThreshold: 100, usageCacheMs: 0 },
    })

    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_1"])

    usage.cred_1 = usagePayload(20, { weekly: 100, monthly: 20, monthlyResetMs: 24 * HOUR })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_1", "cred_2"])

    usage.cred_1 = usagePayload(20, { weekly: 0, monthly: 20, monthlyResetMs: 24 * HOUR })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_1", "cred_2", "cred_1"])
  })

  it("returns to the earliest-renewing account when its weekly window resets", async () => {
    const usage = {
      cred_1: usagePayload(20, { weekly: 93, monthly: 20, monthlyResetMs: 24 * HOUR }),
      cred_2: usagePayload(12, { monthlyResetMs: 48 * HOUR }),
      cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
    }
    const fake = await setup({
      usage,
      active: "cred_2",
      options: { proactiveThreshold: 90, minHeadroom: 10, usageCacheMs: 0 },
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual([])

    usage.cred_1 = usagePayload(20, { weekly: 0, monthly: 20, monthlyResetMs: 24 * HOUR })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual(["cred_1"])
  })

  it("does not switch proactively when the session model is unset", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(40), cred_2: usagePayload(5), cred_3: usagePayload(2) },
      options: { proactiveThreshold: 10 },
      sessionModel: null,
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual([])
  })

  it("does not switch proactively for a session on another provider", async () => {
    const fake = await setup({
      usage: { cred_1: usagePayload(40), cred_2: usagePayload(5), cred_3: usagePayload(2) },
      options: { proactiveThreshold: 10 },
      sessionModel: "anthropic",
    })
    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual([])
  })
})

describe("periodic evaluation", () => {
  it("re-evaluates on the interval without a prompt", async () => {
    vi.useFakeTimers()
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { monthlyResetMs: 72 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 24 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      options: { proactiveThreshold: 90, evaluateIntervalMs: 600_000 },
    })

    await vi.advanceTimersByTimeAsync(600_000)
    expect(fake.activated).toEqual(["cred_2"])
  })

  it("does not start a timer when the interval is zero", async () => {
    vi.useFakeTimers()
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { monthlyResetMs: 72 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 24 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      options: { proactiveThreshold: 90, evaluateIntervalMs: 0 },
    })

    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(fake.activated).toEqual([])
  })

  it("clears the timer on dispose", async () => {
    vi.useFakeTimers()
    const fake = await setup({
      usage: {
        cred_1: usagePayload(20, { monthlyResetMs: 72 * HOUR }),
        cred_2: usagePayload(12, { monthlyResetMs: 24 * HOUR }),
        cred_3: usagePayload(7, { monthlyResetMs: 100 * HOUR }),
      },
      options: { proactiveThreshold: 90, evaluateIntervalMs: 600_000 },
    })

    await fake.cleanup()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(fake.activated).toEqual([])
  })

  it("fetches fresh usage on the periodic evaluation", async () => {
    vi.useFakeTimers()
    const usage = {
      cred_1: usagePayload(20, { monthlyResetMs: 24 * HOUR }),
      cred_2: usagePayload(10, { monthlyResetMs: 48 * HOUR }),
      cred_3: usagePayload(5, { monthlyResetMs: 100 * HOUR }),
    }
    const fake = await setup({
      usage,
      options: { proactiveThreshold: 100, evaluateIntervalMs: 600_000, usageCacheMs: 600_000 },
    })

    await fake.hook("prompt")!({ sessionID: "ses_1" })
    expect(fake.activated).toEqual([])

    usage.cred_2 = usagePayload(10, { monthlyResetMs: 12 * HOUR })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(fake.activated).toEqual(["cred_2"])
  })
})
