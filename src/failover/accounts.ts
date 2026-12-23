import { credentialConnections, type CredentialConnection } from "../accounts"
import { resolveUsageCredential, type UsageCredential } from "../credential"
import type { IntegrationResolver } from "../provider"
import type { Account } from "./policy"

export type { Account }

export type AccountStore = {
  list: () => Promise<Account[]>
  activeID: () => Promise<string | undefined>
  credential: (account: Account) => Promise<UsageCredential | undefined>
  activate: (credentialID: string) => Promise<void>
}

export type AccountContext = {
  integration: {
    get: (input: { integrationID: string }) => Promise<{ data: { connections?: ReadonlyArray<unknown> } }>
    connection: {
      active: (integrationID: string) => Promise<unknown>
      resolve: (connection: unknown) => Promise<unknown>
    }
  }
  credential: { activate: (input: { credentialID: string }) => Promise<void> }
}

const asAccount = (credential: CredentialConnection): Account => ({
  credentialID: credential.id,
  label: credential.label,
})

export function createAccountStore(ctx: AccountContext, integration: IntegrationResolver): AccountStore {
  // Re-list on every use: credentials can be added or removed while the server
  // runs, and a transient empty response must not disable failover forever.
  const load = async (): Promise<CredentialConnection[]> => {
    const result = await ctx.integration.get({ integrationID: await integration() })
    return credentialConnections(result.data.connections ?? [])
  }

  return {
    async list() {
      return (await load()).map(asAccount)
    },

    async activeID() {
      const active = await ctx.integration.connection.active(await integration())
      return credentialConnections([active])[0]?.id
    },

    async credential(account) {
      const connection = (await load()).find((entry) => entry.id === account.credentialID)
      if (!connection) return undefined
      return resolveUsageCredential(await ctx.integration.connection.resolve(connection.connection))
    },

    async activate(credentialID) {
      await ctx.credential.activate({ credentialID })
    },
  }
}
