import { describe, expect, it, vi } from "vitest"
import { LEGACY_INTEGRATION_ID, PROVIDER_ID, createIntegrationResolver } from "./provider"

describe("createIntegrationResolver", () => {
  it("follows the integration the opencode-go Provider reports", async () => {
    const get = vi.fn(async () => ({ data: { integrationID: "opencode" } }))
    const resolve = createIntegrationResolver({ provider: { get } })

    expect(await resolve()).toBe("opencode")
    expect(await resolve()).toBe("opencode")
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith({ providerID: PROVIDER_ID })
  })

  it("uses the legacy integration when the host reports no integrationID", async () => {
    const resolve = createIntegrationResolver({ provider: { get: async () => ({ data: {} }) } })
    expect(await resolve()).toBe(LEGACY_INTEGRATION_ID)
  })

  it("uses the legacy integration when the host has no Provider lookup", async () => {
    expect(await createIntegrationResolver({})()).toBe(LEGACY_INTEGRATION_ID)
  })

  it("does not cache a failed lookup and retries on the next call", async () => {
    let calls = 0
    const get = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error("boot in progress")
      return { data: { integrationID: "opencode" } }
    })
    const resolve = createIntegrationResolver({ provider: { get } })

    await expect(resolve()).rejects.toThrow("boot in progress")
    expect(await resolve()).toBe("opencode")
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("dedupes concurrent lookups", async () => {
    let release: (value: { data: { integrationID: string } }) => void = () => {}
    const pending = new Promise<{ data: { integrationID: string } }>((resolve) => {
      release = resolve
    })
    const get = vi.fn(() => pending)
    const resolve = createIntegrationResolver({ provider: { get } })

    const first = resolve()
    const second = resolve()
    release({ data: { integrationID: "opencode" } })
    expect(await Promise.all([first, second])).toEqual(["opencode", "opencode"])
    expect(get).toHaveBeenCalledTimes(1)
  })
})
