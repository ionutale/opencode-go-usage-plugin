import { USAGE_ENDPOINT, USER_AGENT } from "./usage"

export type CredentialKind = "oauth" | "key"

/** The material one usage read needs from an Account's integration credential. */
export type UsageCredential = {
  kind: CredentialKind
  /** OAuth access token or API key. */
  secret: string
  metadata?: Record<string, unknown>
}

export type UsageRequest = {
  url: string
  headers: Record<string, string>
}

const DEFAULT_SERVER = "https://opencode.ai/console"
const CONSOLE_HOST_ALIAS = /^https:\/\/console\.opencode\.ai(?=\/|$)/i

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * Resolves a stored integration credential (`Credential.Value`) into the
 * material a usage read needs. Accepts the OAuth shape `{ type: "oauth",
 * access, metadata }`, the key shape `{ type: "key", key, metadata }`, and the
 * older bare-string/key-ish test shapes.
 */
export function resolveUsageCredential(value: unknown): UsageCredential | undefined {
  if (typeof value === "string" && value.length > 0) return { kind: "key", secret: value }
  const record = recordOf(value)
  if (!record) return undefined
  const metadata = recordOf(record.metadata)

  if (record.type === "oauth") {
    return typeof record.access === "string" && record.access.length > 0
      ? { kind: "oauth", secret: record.access, metadata }
      : undefined
  }
  if (record.type === "external") return undefined

  for (const candidate of [record.key, record.apiKey, record.value]) {
    if (typeof candidate === "string" && candidate.length > 0) {
      return { kind: "key", secret: candidate, metadata }
    }
  }
  if (typeof record.access === "string" && record.access.length > 0) {
    return { kind: "oauth", secret: record.access, metadata }
  }
  return undefined
}

/**
 * The usage endpoint origin for a Console credential. OpenCode's own usage
 * read uses the Console server's origin; older credentials stored the retired
 * `console.opencode.ai` host, which maps onto the default Console host.
 */
export function usageOrigin(metadata?: Record<string, unknown>): string {
  const raw = typeof metadata?.server === "string" && metadata.server.length > 0 ? metadata.server : DEFAULT_SERVER
  const normalized = raw.replace(CONSOLE_HOST_ALIAS, DEFAULT_SERVER)
  try {
    return new URL(normalized).origin
  } catch {
    return new URL(USAGE_ENDPOINT).origin
  }
}

/** URL and headers for one Account's Go usage read. */
export function usageRequest(credential: UsageCredential): UsageRequest {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${credential.secret}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  }
  const orgID = credential.metadata?.orgID
  if (typeof orgID === "string" && orgID.length > 0) headers["x-opencode-org-id"] = orgID
  return { url: `${usageOrigin(credential.metadata)}/zen/go/v1/usage`, headers }
}

/** Cache identity for the active-usage service; changes when the Account or token changes. */
export function credentialCacheKey(credential: UsageCredential): string {
  const orgID = typeof credential.metadata?.orgID === "string" ? credential.metadata.orgID : ""
  const server = typeof credential.metadata?.server === "string" ? credential.metadata.server : ""
  return `${credential.kind}:${credential.secret}:${orgID}:${server}`
}
