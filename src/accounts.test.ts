import { describe, expect, it } from "vitest"
import { createAccountsService, credentialConnections, type AccountsContext } from "./accounts"

const SAMPLE = {
  usage: {
    rolling: { status: "ok", percent: 40, resetsAt: "2026-09-27T19:03:37.947Z" },
    weekly: { status: "ok", percent: 77, resetsAt: "2026-09-28T00:00:00.000Z" },
    monthly: { status: "ok", percent: 64, resetsAt: "2026-10-05T10:02:18.000Z" },
  },
}

const CONNECTIONS = [
  { type: "credential", id: "cred_1", label: "Work" },
  { type: "credential", id: "cred_2", label: "Personal" },
  { type: "credential", id: "cred_3", label: "Backup" },
  { type: "env", name: "OPENCODE_API_KEY" },
]

const DEFAULT_CREDENTIALS: Record<string, unknown> = {
  cred_1: {
    type: "oauth",
    access: "access-1",
    metadata: { orgID: "org_1", server: "https://opencode.ai/console" },
  },
  cred_2: { type: "key", key: "test-key-2" },
  cred_3: "test-key-3",
}

function fakeContext(input: {
  connections?: ReadonlyArray<unknown>
  active?: string
  credentials?: Record<string, unknown>
  integrationID?: string
}) {
  const connections = input.connections ?? CONNECTIONS
  const credentials = input.credentials ?? DEFAULT_CREDENTIALS
  const requestedIntegrationIDs: string[] = []
  const ctx: AccountsContext = {
    integration: {
      get: async ({ integrationID }) => {
        requestedIntegrationIDs.push(integrationID)
        return { data: { connections } }
      },
      connection: {
        active: async (integrationID) => {
          requestedIntegrationIDs.push(integrationID)
          return connections.find(
            (entry) =>
              (entry as Record<string, unknown>).type === "credential" &&
              (entry as Record<string, unknown>).id === input.active,
          )
        },
        resolve: async (connection) => credentials[(connection as { id: string }).id],
      },
    },
  }
  return { ctx, requestedIntegrationIDs }
}

function stubFetch(handler: (secret: string) => Response) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = []
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    const secret = headers.Authorization.replace("Bearer ", "")
    calls.push({ url: String(url), headers })
    return handler(secret)
  }
  return { fetch: fetch as typeof globalThis.fetch, calls }
}

const integration = async () => "opencode"

describe("credentialConnections", () => {
  it("keeps credentials and ignores env entries", () => {
    expect(credentialConnections(CONNECTIONS).map((entry) => entry.id)).toEqual(["cred_1", "cred_2", "cred_3"])
  })

  it("falls back to the id for a missing label", () => {
    expect(credentialConnections([{ type: "credential", id: "cred_x" }])[0]).toMatchObject({
      id: "cred_x",
      label: "cred_x",
    })
  })
})

describe("createAccountsService", () => {
  it("reads Accounts from the Provider's integration, marks the Active Account, and reads each usage", async () => {
    const { ctx, requestedIntegrationIDs } = fakeContext({ active: "cred_2" })
    const { fetch, calls } = stubFetch(() => new Response(JSON.stringify(SAMPLE), { status: 200 }))
    const service = createAccountsService(ctx, { integration, fetch })

    const { accounts } = await service.getAll()

    // Sorted like the Settings account list.
    expect(accounts.map((account) => account.label)).toEqual(["Backup", "Personal", "Work"])
    expect(accounts.map((account) => account.credentialID)).toEqual(["cred_3", "cred_2", "cred_1"])
    expect(accounts.filter((account) => account.active).map((account) => account.credentialID)).toEqual(["cred_2"])
    expect(accounts.every((account) => account.usage?.weekly.percent === 77)).toBe(true)
    expect(new Set(requestedIntegrationIDs)).toEqual(new Set(["opencode"]))

    const bySecret = new Map(calls.map((call) => [call.headers.Authorization, call]))
    expect(bySecret.get("Bearer access-1")).toMatchObject({
      url: "https://opencode.ai/zen/go/v1/usage",
    })
    expect(bySecret.get("Bearer access-1")?.headers["x-opencode-org-id"]).toBe("org_1")
    expect(bySecret.get("Bearer test-key-2")?.headers["x-opencode-org-id"]).toBeUndefined()
    expect(bySecret.get("Bearer test-key-3")).toBeDefined()
  })

  it("keeps the Settings label order, including duplicate labels", async () => {
    const connections = [
      { type: "credential", id: "c1", label: "jhonyourangel1" },
      { type: "credential", id: "c2", label: "2-workspace" },
      { type: "credential", id: "c3", label: "Personal" },
      { type: "credential", id: "c4", label: "1-workspace" },
      { type: "credential", id: "c5", label: "1-workspace" },
      { type: "credential", id: "c6", label: "Personal" },
      { type: "credential", id: "c7", label: "Default" },
    ]
    const { ctx } = fakeContext({ connections, active: "c1" })
    const service = createAccountsService(ctx, {
      integration,
      fetch: async () => new Response(JSON.stringify(SAMPLE), { status: 200 }),
    })

    const { accounts } = await service.getAll()
    expect(accounts.map((account) => account.label)).toEqual([
      "1-workspace",
      "1-workspace",
      "2-workspace",
      "Default",
      "jhonyourangel1",
      "Personal",
      "Personal",
    ])
    expect(accounts.filter((account) => account.active).map((account) => account.label)).toEqual(["jhonyourangel1"])
  })

  it("shows an OAuth 401 as reconnect account without dropping the other Accounts", async () => {
    const service = createAccountsService(fakeContext({ active: "cred_1" }).ctx, {
      integration,
      fetch: async (_url, init) => {
        const secret = ((init?.headers ?? {}) as Record<string, string>).Authorization
        return secret === "Bearer access-1"
          ? new Response("{}", { status: 401 })
          : new Response(JSON.stringify(SAMPLE), { status: 200 })
      },
    })

    const { accounts } = await service.getAll()

    expect(accounts).toHaveLength(3)
    expect(accounts.find((account) => account.credentialID === "cred_1")).toMatchObject({
      active: true,
      error: "reconnect account",
    })
    expect(accounts.find((account) => account.credentialID === "cred_2")?.usage?.rolling.percent).toBe(40)
    expect(accounts.find((account) => account.credentialID === "cred_3")?.usage?.monthly.percent).toBe(64)
  })

  it("keeps check API key for an API-key 401 and Go plan required for a 403", async () => {
    const credentials = {
      cred_1: { type: "key", key: "bad-key" },
      cred_2: { type: "key", key: "no-plan-key" },
      cred_3: "good-key",
    }
    const service = createAccountsService(fakeContext({ active: "cred_3", credentials }).ctx, {
      integration,
      fetch: async (_url, init) => {
        const secret = ((init?.headers ?? {}) as Record<string, string>).Authorization
        if (secret === "Bearer bad-key") return new Response("{}", { status: 401 })
        if (secret === "Bearer no-plan-key") return new Response("{}", { status: 403 })
        return new Response(JSON.stringify(SAMPLE), { status: 200 })
      },
    })

    const { accounts } = await service.getAll()
    expect(accounts.find((account) => account.credentialID === "cred_1")).toMatchObject({ error: "check API key" })
    expect(accounts.find((account) => account.credentialID === "cred_2")).toMatchObject({ error: "Go plan required" })
    expect(accounts.find((account) => account.credentialID === "cred_3")?.usage).toBeDefined()
  })

  it("reports a missing credential without dropping the Account", async () => {
    const service = createAccountsService(fakeContext({ active: "cred_1", credentials: { cred_1: "test-key-1" } }).ctx, {
      integration,
      fetch: async () => new Response(JSON.stringify(SAMPLE), { status: 200 }),
    })

    const { accounts } = await service.getAll()

    expect(accounts.find((account) => account.credentialID === "cred_2")).toMatchObject({ error: "not connected" })
    expect(accounts).toHaveLength(3)
  })

  it("caches each Account until the TTL", async () => {
    let clock = 1_000
    const { fetch, calls } = stubFetch(() => new Response(JSON.stringify(SAMPLE), { status: 200 }))
    const service = createAccountsService(fakeContext({ active: "cred_1" }).ctx, {
      integration,
      fetch,
      now: () => clock,
    })

    await service.getAll()
    const first = calls.length
    clock += 1_000
    await service.getAll()

    expect(calls.length).toBe(first)
  })

  it("bypasses the cache when fresh is true", async () => {
    let clock = 1_000
    const { fetch, calls } = stubFetch(() => new Response(JSON.stringify(SAMPLE), { status: 200 }))
    const service = createAccountsService(fakeContext({ active: "cred_1" }).ctx, {
      integration,
      fetch,
      now: () => clock,
    })

    await service.getAll()
    const first = calls.length
    clock += 1_000
    await service.getAll(undefined, { fresh: true })

    expect(calls.length).toBe(first * 2)
  })

  it("serves a stale cached value when a refresh fails", async () => {
    let clock = 1_000
    let fail = false
    const { fetch } = stubFetch(() =>
      fail ? new Response("{}", { status: 500 }) : new Response(JSON.stringify(SAMPLE), { status: 200 }),
    )
    const service = createAccountsService(fakeContext({ active: "cred_1" }).ctx, {
      integration,
      fetch,
      now: () => clock,
    })

    await service.getAll()
    fail = true
    clock += 60_000
    const { accounts } = await service.getAll()

    // Backup is first in label order.
    expect(accounts[0].usage?.rolling.percent).toBe(40)
    expect(accounts[0].stale).toBe(true)
    expect(accounts[0].error).toBeUndefined()
  })
})
