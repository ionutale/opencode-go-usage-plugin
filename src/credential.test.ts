import { describe, expect, it } from "vitest"
import { credentialCacheKey, resolveUsageCredential, usageOrigin, usageRequest } from "./credential"

describe("resolveUsageCredential", () => {
  it("reads an OAuth credential's access token and metadata", () => {
    const credential = resolveUsageCredential({
      type: "oauth",
      methodID: "device",
      access: "access-token",
      refresh: "refresh-token",
      expires: 1_800_000_000_000,
      metadata: { orgID: "org_1", server: "https://opencode.ai/console" },
    })
    expect(credential).toEqual({
      kind: "oauth",
      secret: "access-token",
      metadata: { orgID: "org_1", server: "https://opencode.ai/console" },
    })
  })

  it("reads a key credential's key and metadata", () => {
    expect(resolveUsageCredential({ type: "key", key: "oc_sk_1", metadata: { orgID: "org_1" } })).toEqual({
      kind: "key",
      secret: "oc_sk_1",
      metadata: { orgID: "org_1" },
    })
  })

  it("accepts bare strings and older key-ish shapes", () => {
    expect(resolveUsageCredential("oc_sk")).toEqual({ kind: "key", secret: "oc_sk" })
    expect(resolveUsageCredential({ type: "api", key: "oc_sk" })).toEqual({ kind: "key", secret: "oc_sk" })
    expect(resolveUsageCredential({ apiKey: "oc_sk" })).toEqual({ kind: "key", secret: "oc_sk" })
    expect(resolveUsageCredential({ value: "oc_sk" })).toEqual({ kind: "key", secret: "oc_sk" })
  })

  it("rejects missing, empty, and external credentials", () => {
    expect(resolveUsageCredential(undefined)).toBeUndefined()
    expect(resolveUsageCredential({})).toBeUndefined()
    expect(resolveUsageCredential({ key: "" })).toBeUndefined()
    expect(resolveUsageCredential({ type: "oauth", access: "" })).toBeUndefined()
    expect(resolveUsageCredential({ type: "oauth" })).toBeUndefined()
    expect(resolveUsageCredential({ type: "external", metadata: {} })).toBeUndefined()
  })
})

describe("usageRequest", () => {
  it("uses the default endpoint and bearer token without an org header for legacy keys", () => {
    const request = usageRequest({ kind: "key", secret: "oc_sk" })
    expect(request.url).toBe("https://opencode.ai/zen/go/v1/usage")
    expect(request.headers).toEqual({
      Authorization: "Bearer oc_sk",
      Accept: "application/json",
      "User-Agent": "opencode-go-usage-plugin",
    })
  })

  it("sends the OAuth access token and workspace org header", () => {
    const request = usageRequest({
      kind: "oauth",
      secret: "access-token",
      metadata: { orgID: "org_01MAHSC", server: "https://opencode.ai/console" },
    })
    expect(request.url).toBe("https://opencode.ai/zen/go/v1/usage")
    expect(request.headers.Authorization).toBe("Bearer access-token")
    expect(request.headers["x-opencode-org-id"]).toBe("org_01MAHSC")
  })

  it("uses the Console server's origin for a custom server", () => {
    const request = usageRequest({
      kind: "oauth",
      secret: "access-token",
      metadata: { orgID: "wrk_1", server: "https://console.example.com/api/console" },
    })
    expect(request.url).toBe("https://console.example.com/zen/go/v1/usage")
  })

  it("maps the retired console host to the default Console host", () => {
    const request = usageRequest({
      kind: "oauth",
      secret: "access-token",
      metadata: { orgID: "org_1", server: "https://console.opencode.ai" },
    })
    expect(request.url).toBe("https://opencode.ai/zen/go/v1/usage")
    expect(usageOrigin({ server: "https://console.opencode.ai/workspace" })).toBe("https://opencode.ai")
  })

  it("falls back to the default origin for an invalid server", () => {
    expect(usageOrigin({ server: "not a url" })).toBe("https://opencode.ai")
  })

  it("sends an org header whenever metadata carries one", () => {
    const request = usageRequest({ kind: "key", secret: "oc_sk", metadata: { orgID: "org_1" } })
    expect(request.headers["x-opencode-org-id"]).toBe("org_1")
  })
})

describe("credentialCacheKey", () => {
  it("changes when the credential, workspace, or server changes", () => {
    const base = { kind: "oauth" as const, secret: "token", metadata: { orgID: "org_1", server: "a" } }
    expect(credentialCacheKey(base)).toBe(credentialCacheKey({ ...base, metadata: { ...base.metadata } }))
    expect(credentialCacheKey(base)).not.toBe(credentialCacheKey({ ...base, secret: "other" }))
    expect(credentialCacheKey(base)).not.toBe(credentialCacheKey({ ...base, kind: "key" }))
    expect(credentialCacheKey(base)).not.toBe(credentialCacheKey({ ...base, metadata: { orgID: "org_2", server: "a" } }))
  })
})
