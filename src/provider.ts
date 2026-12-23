/** The Provider whose quota this plugin reads, and whose Accounts it can activate. */
export const PROVIDER_ID = "opencode-go"

/** The integration older OpenCode versions bound to the OpenCode Go Provider. */
export const LEGACY_INTEGRATION_ID = "opencode-go"

/** Minimal shape of the Provider lookup the plugin needs. */
export type ProviderLookup = {
  provider?: {
    get?: (input: { providerID: string }) => Promise<{ data?: { integrationID?: unknown } }>
  }
}

export type IntegrationResolver = () => Promise<string>

/**
 * The integration the OpenCode Go Provider reads its Accounts from.
 *
 * OpenCode 2.6 binds the Provider to `opencode`, whose credentials are the
 * Accounts in Settings. Older hosts report no `integrationID` (or have no
 * Provider lookup); they keep the legacy `opencode-go` integration.
 */
export function createIntegrationResolver(ctx: ProviderLookup): IntegrationResolver {
  let resolved: string | undefined
  let pending: Promise<string> | undefined

  const lookup = async (): Promise<string> => {
    if (typeof ctx.provider?.get !== "function") {
      resolved = LEGACY_INTEGRATION_ID
      return resolved
    }
    // A failed lookup is not cached: the next call retries after boot settles.
    const response = await ctx.provider.get({ providerID: PROVIDER_ID })
    const integrationID = response?.data?.integrationID
    resolved = typeof integrationID === "string" && integrationID.length > 0 ? integrationID : LEGACY_INTEGRATION_ID
    return resolved
  }

  return () => {
    if (resolved) return Promise.resolve(resolved)
    pending ??= lookup().finally(() => {
      pending = undefined
    })
    return pending
  }
}
