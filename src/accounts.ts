import { resolveUsageCredential } from "./credential"
import type { IntegrationResolver } from "./provider"
import { CACHE_TTL_MS, STALE_MAX_AGE_MS, UsageError, fetchUsage, toUpstreamError } from "./service"
import { ERROR_TEXT, type UsageWindows } from "./usage"

/** One Provider Account with whatever usage could be read for it. */
export type AccountUsage = {
  credentialID: string
  label: string
  active: boolean
  usage?: UsageWindows
  /** Friendly text when the usage read failed and no cached value is usable. */
  error?: string
  fetchedAt?: string
  stale?: boolean
}

export type AccountsContext = {
  integration: {
    get: (input: { integrationID: string }) => Promise<{ data: { connections?: ReadonlyArray<unknown> } }>
    connection: {
      active: (integrationID: string) => Promise<unknown>
      resolve: (connection: unknown) => Promise<unknown>
    }
  }
}

export type CredentialConnection = { id: string; label: string; connection: unknown }

export type AccountsServiceOptions = {
  /** Resolves the integration the OpenCode Go Provider reads its Accounts from. */
  integration: IntegrationResolver
  fetch?: typeof globalThis.fetch
  now?: () => number
}

export type AccountsService = {
  getAll: (signal?: AbortSignal, options?: { fresh?: boolean }) => Promise<{ accounts: AccountUsage[] }>
}

function compareLabels(left: CredentialConnection, right: CredentialConnection): number {
  const a = left.label.toLowerCase()
  const b = right.label.toLowerCase()
  return a < b ? -1 : a > b ? 1 : 0
}

/** Only `credential` connections are Accounts; env entries are not. */
export function credentialConnections(connections: readonly unknown[]): CredentialConnection[] {
  const accounts: CredentialConnection[] = []
  for (const connection of connections) {
    if (typeof connection !== "object" || connection === null) continue
    const record = connection as Record<string, unknown>
    if (record.type !== "credential" || typeof record.id !== "string") continue
    accounts.push({
      id: record.id,
      label: typeof record.label === "string" && record.label.length > 0 ? record.label : record.id,
      connection,
    })
  }
  return accounts
}

export function createAccountsService(ctx: AccountsContext, options: AccountsServiceOptions): AccountsService {
  const cache = new Map<string, { usage: UsageWindows; at: number }>()
  const now = options.now ?? Date.now
  const doFetch = options.fetch ?? globalThis.fetch

  const list = async (integrationID: string): Promise<CredentialConnection[]> => {
    const response = await ctx.integration.get({ integrationID })
    return credentialConnections(response.data.connections ?? [])
  }

  const activeID = async (integrationID: string): Promise<string | undefined> => {
    const connection = await ctx.integration.connection.active(integrationID)
    const id = typeof connection === "object" && connection !== null ? (connection as { id?: unknown }).id : undefined
    return typeof id === "string" ? id : undefined
  }

  const load = async (
    credential: CredentialConnection,
    active: string | undefined,
    signal: AbortSignal | undefined,
    fresh: boolean,
  ): Promise<AccountUsage> => {
    const base = { credentialID: credential.id, label: credential.label, active: credential.id === active }
    const cached = cache.get(credential.id)
    if (!fresh && cached && now() - cached.at < CACHE_TTL_MS) {
      return { ...base, usage: cached.usage, fetchedAt: new Date(cached.at).toISOString() }
    }

    try {
      const resolved = resolveUsageCredential(await ctx.integration.connection.resolve(credential.connection))
      if (!resolved) throw new UsageError("no_credential", "OpenCode Go is not connected")
      const usage = await fetchUsage(resolved, { fetch: doFetch, signal })
      cache.set(credential.id, { usage, at: now() })
      return { ...base, usage, fetchedAt: new Date(now()).toISOString() }
    } catch (error) {
      if (signal?.aborted) throw error
      const enriched = error instanceof UsageError ? error : toUpstreamError(error)
      if (cached && now() - cached.at < STALE_MAX_AGE_MS) {
        return { ...base, usage: cached.usage, fetchedAt: new Date(cached.at).toISOString(), stale: true }
      }
      return { ...base, error: ERROR_TEXT[enriched.type] ?? enriched.message }
    }
  }

  return {
    async getAll(signal, getAllOptions) {
      const fresh = getAllOptions?.fresh === true
      const integrationID = await options.integration()
      const [active, credentials] = await Promise.all([activeID(integrationID), list(integrationID)])
      // Drop cache entries for credentials that no longer exist.
      const ids = new Set(credentials.map((credential) => credential.id))
      for (const key of cache.keys()) if (!ids.has(key)) cache.delete(key)
      // The dialog lists Accounts in the Settings picker's label order; duplicate
      // labels keep their stored order. One Account's failure must not hide the others.
      const ordered = [...credentials].sort(compareLabels)
      const accounts = await Promise.all(ordered.map((credential) => load(credential, active, signal, fresh)))
      return { accounts }
    },
  }
}
