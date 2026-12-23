import { describe, expect, it, vi } from "vitest"
import { createAccountStore, type AccountContext } from "./accounts"

const CONNECTIONS = [
  { type: "credential", id: "cred_1", label: "Work", method: "key" },
  { type: "credential", id: "cred_2", label: "Personal", method: "key" },
  { type: "env", name: "OPENCODE_API_KEY" },
]

function fakeCtx(input: {
  connections?: ReadonlyArray<unknown>
  active?: unknown
  resolved?: unknown
} = {}) {
  const activate = vi.fn(async () => {})
  const integrationLookups: string[] = []
  const ctx: AccountContext = {
    integration: {
      get: async ({ integrationID }) => {
        integrationLookups.push(integrationID)
        return { data: { connections: input.connections ?? CONNECTIONS } }
      },
      connection: {
        active: async (integrationID) => {
          integrationLookups.push(integrationID)
          return input.active
        },
        resolve: async () => input.resolved,
      },
    },
    credential: { activate },
  }
  return { ctx, activate, integrationLookups }
}

const integration = async () => "opencode"

describe("createAccountStore", () => {
  it("lists only credential connections from the Provider's integration", async () => {
    const { ctx, integrationLookups } = fakeCtx()
    const store = createAccountStore(ctx, integration)
    expect(await store.list()).toEqual([
      { credentialID: "cred_1", label: "Work" },
      { credentialID: "cred_2", label: "Personal" },
    ])
    expect(integrationLookups).toEqual(["opencode"])
  })

  it("returns an empty list when the integration exposes nothing", async () => {
    const { ctx } = fakeCtx({ connections: [] })
    const store = createAccountStore(ctx, integration)
    expect(await store.list()).toEqual([])
  })

  it("reads the active credential id from the Provider's integration", async () => {
    const { ctx, integrationLookups } = fakeCtx({
      active: { type: "credential", id: "cred_1", label: "Work", method: "oauth" },
    })
    const store = createAccountStore(ctx, integration)
    expect(await store.activeID()).toBe("cred_1")
    expect(integrationLookups).toEqual(["opencode"])
  })

  it("returns undefined when the active connection is env-based", async () => {
    const { ctx } = fakeCtx({ active: { type: "env", name: "OPENCODE_API_KEY" } })
    const store = createAccountStore(ctx, integration)
    expect(await store.activeID()).toBeUndefined()
  })

  it("resolves OAuth and key credentials", async () => {
    const oauth = fakeCtx({
      resolved: { type: "oauth", access: "access-1", metadata: { orgID: "org_1" } },
    })
    expect(
      await createAccountStore(oauth.ctx, integration).credential({ credentialID: "cred_1", label: "Work" }),
    ).toEqual({ kind: "oauth", secret: "access-1", metadata: { orgID: "org_1" } })

    const key = fakeCtx({ resolved: { type: "key", key: "sk-object", metadata: { orgID: "org_2" } } })
    expect(
      await createAccountStore(key.ctx, integration).credential({ credentialID: "cred_1", label: "Work" }),
    ).toEqual({ kind: "key", secret: "sk-object", metadata: { orgID: "org_2" } })

    const plain = fakeCtx({ resolved: "sk-plain" })
    expect(
      await createAccountStore(plain.ctx, integration).credential({ credentialID: "cred_1", label: "Work" }),
    ).toEqual({ kind: "key", secret: "sk-plain" })
  })

  it("returns undefined when resolve returns nothing or an unusable shape", async () => {
    const missing = fakeCtx({ resolved: undefined })
    expect(
      await createAccountStore(missing.ctx, integration).credential({ credentialID: "cred_1", label: "Work" }),
    ).toBeUndefined()

    const external = fakeCtx({ resolved: { type: "external", metadata: {} } })
    expect(
      await createAccountStore(external.ctx, integration).credential({ credentialID: "cred_1", label: "Work" }),
    ).toBeUndefined()
  })

  it("returns undefined for an Account that no longer exists", async () => {
    const { ctx } = fakeCtx({ resolved: "sk" })
    expect(
      await createAccountStore(ctx, integration).credential({ credentialID: "cred_gone", label: "Gone" }),
    ).toBeUndefined()
  })

  it("activates by credential id", async () => {
    const { ctx, activate } = fakeCtx()
    await createAccountStore(ctx, integration).activate("cred_2")
    expect(activate).toHaveBeenCalledWith({ credentialID: "cred_2" })
  })
})
