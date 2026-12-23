import { afterEach, describe, expect, it, vi } from "vitest"
import plugin from "./index"

const SAMPLE = {
  usage: {
    rolling: { status: "ok", percent: 40, resetsAt: "2026-09-27T19:03:37.947Z" },
    weekly: { status: "ok", percent: 77, resetsAt: "2026-09-28T00:00:00.000Z" },
    monthly: { status: "ok", percent: 64, resetsAt: "2026-10-05T10:02:18.000Z" },
  },
}

type Registered = {
  definition?: { id?: string }
  implementation?: {
    get: (input: unknown, context: unknown) => Promise<unknown>
    getAll: (input: unknown, context: unknown) => Promise<unknown>
  }
}

const KEY_CREDENTIAL = { type: "key", key: "test-key" }

function fakeCtx(
  input: {
    credential?: unknown
    options?: Record<string, unknown>
    integrationID?: string
    includeProvider?: boolean
    connections?: ReadonlyArray<unknown>
  } = {},
) {
  const registered: Registered = {}
  const hooks: string[] = []
  const integrationLookups: string[] = []
  const activeLookups: string[] = []
  const providerLookups: string[] = []
  const connections = input.connections ?? [
    { type: "credential", id: "conn-1", label: "jhonyourangel1" },
    { type: "credential", id: "conn-2", label: "Personal" },
  ]
  const credential = "credential" in input ? input.credential : KEY_CREDENTIAL
  const ctx: Record<string, unknown> = {
    options: { failover: false, evaluateIntervalMs: 0, ...(input.options ?? {}) },
    integration: {
      get: async ({ integrationID }: { integrationID: string }) => {
        integrationLookups.push(integrationID)
        return { data: { connections } }
      },
      connection: {
        active: async (integrationID: string) => {
          activeLookups.push(integrationID)
          return connections.find(
            (entry) =>
              (entry as Record<string, unknown>).type === "credential" &&
              (entry as Record<string, unknown>).id === "conn-1",
          )
        },
        resolve: async () => credential,
      },
    },
    rpc: {
      register: async (definition: unknown, implementation: unknown) => {
        registered.definition = definition as Registered["definition"]
        registered.implementation = implementation as Registered["implementation"]
        return { dispose: async () => {} }
      },
    },
    session: {
      hook: async (name: string) => {
        hooks.push(name)
        return { dispose: async () => {} }
      },
      synthetic: async () => {},
    },
    credential: {
      activate: async () => {},
    },
  }
  if (input.includeProvider !== false) {
    ;(ctx as { provider?: unknown }).provider = {
      get: async ({ providerID }: { providerID: string }) => {
        providerLookups.push(providerID)
        return { data: { id: providerID, integrationID: input.integrationID } }
      },
    }
  }
  return { ctx, registered, hooks, integrationLookups, activeLookups, providerLookups }
}

async function setup(input: Parameters<typeof fakeCtx>[0] = {}) {
  const fake = fakeCtx(input)
  const cleanup = await (
    plugin as unknown as { setup: (ctx: unknown) => Promise<(() => void | Promise<void>) | void> }
  ).setup(fake.ctx)
  const context = {
    signal: undefined,
    error: (type: string, message: string, data: unknown) => ({ error: { type, message, data } }),
  }
  return {
    ...fake,
    cleanup,
    get: () => fake.registered.implementation!.get(undefined, context),
    getAll: (input?: unknown) => fake.registered.implementation!.getAll(input, context),
  }
}

afterEach(() => vi.unstubAllGlobals())

describe("server plugin", () => {
  it("registers the go-usage RPC", async () => {
    const fake = await setup()
    expect(fake.registered.definition?.id).toBe("go-usage")
    expect(typeof fake.registered.implementation?.get).toBe("function")
    expect(typeof fake.registered.implementation?.getAll).toBe("function")
  })

  it("reads the active Account from the Provider's integration and sends OAuth usage headers", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = []
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> })
      return new Response(JSON.stringify(SAMPLE), { status: 200 })
    })
    const fake = await setup({
      integrationID: "opencode",
      credential: {
        type: "oauth",
        access: "access-token",
        metadata: { orgID: "org_01MAHSC", server: "https://opencode.ai/console" },
      },
    })

    const result = (await fake.get()) as { usage?: { rolling?: { percent?: number } } }

    expect(result.usage?.rolling?.percent).toBe(40)
    expect(fake.providerLookups).toEqual(["opencode-go"])
    expect(fake.activeLookups).toEqual(["opencode"])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("https://opencode.ai/zen/go/v1/usage")
    expect(calls[0].headers.Authorization).toBe("Bearer access-token")
    expect(calls[0].headers["x-opencode-org-id"]).toBe("org_01MAHSC")
  })

  it("returns per-Account usage from getAll for the Provider's Accounts", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(SAMPLE), { status: 200 }))
    const fake = await setup({ integrationID: "opencode", credential: KEY_CREDENTIAL })
    const result = (await fake.getAll({ fresh: false })) as {
      accounts?: Array<{ credentialID: string; label: string; active: boolean; usage?: unknown }>
    }
    expect(result.accounts?.map((account) => account.label)).toEqual(["jhonyourangel1", "Personal"])
    expect(result.accounts?.filter((account) => account.active).map((account) => account.credentialID)).toEqual([
      "conn-1",
    ])
    expect(result.accounts?.every((account) => account.usage !== undefined)).toBe(true)
    expect(new Set(fake.integrationLookups)).toEqual(new Set(["opencode"]))
  })

  it("maps an OAuth 401 to the declared reauth error with friendly text", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }))
    const fake = await setup({
      integrationID: "opencode",
      credential: { type: "oauth", access: "expired", metadata: { orgID: "org_1" } },
    })
    const result = (await fake.get()) as { error?: { type: string; message: string; data: unknown } }
    expect(result.error?.type).toBe("reauth")
    expect(result.error?.message).toBe("reconnect account")
    expect(result.error?.data).toEqual({ message: "usage API rejected the OpenCode account sign-in (HTTP 401)" })
  })

  it("maps an API-key 401 to the declared unauthorized error with friendly text", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }))
    const fake = await setup({ integrationID: "opencode", credential: "bad-key" })
    const result = (await fake.get()) as { error?: { type: string; message: string } }
    expect(result.error?.type).toBe("unauthorized")
    expect(result.error?.message).toBe("check API key")
  })

  it("maps a 403 to forbidden", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 403 }))
    const fake = await setup({ integrationID: "opencode", credential: KEY_CREDENTIAL })
    const result = (await fake.get()) as { error?: { type: string; message: string } }
    expect(result.error?.type).toBe("forbidden")
    expect(result.error?.message).toBe("Go plan required")
  })

  it("maps a missing connection to no_credential", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(SAMPLE), { status: 200 }))
    const fake = await setup({ integrationID: "opencode", credential: undefined, connections: [] })
    const result = (await fake.get()) as { error?: { type: string; message: string } }
    expect(result.error?.type).toBe("no_credential")
    expect(result.error?.message).toBe("not connected")
  })

  it("falls back to the legacy integration on older hosts without an integrationID", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(SAMPLE), { status: 200 }))
    const fake = await setup({ integrationID: undefined, credential: KEY_CREDENTIAL })
    const result = (await fake.get()) as { usage?: unknown }
    expect(result.usage).toBeDefined()
    expect(fake.activeLookups).toEqual(["opencode-go"])
  })

  it("falls back to the legacy integration when no Provider lookup exists", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(SAMPLE), { status: 200 }))
    const fake = await setup({ includeProvider: false, credential: KEY_CREDENTIAL })
    const result = (await fake.get()) as { usage?: unknown }
    expect(result.usage).toBeDefined()
    expect(fake.activeLookups).toEqual(["opencode-go"])
  })
})

describe("failover opt-in", () => {
  it("does not register failover hooks by default", async () => {
    const fake = await setup()
    expect(fake.hooks).toEqual([])
  })

  it("registers failover hooks and returns its cleanup when enabled", async () => {
    const fake = await setup({ options: { failover: true } })
    expect(fake.hooks).toEqual(["prompt", "retry"])
    expect(typeof fake.cleanup).toBe("function")
    await fake.cleanup?.()
  })
})
