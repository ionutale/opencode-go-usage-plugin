import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { resolveUsageCredential, type UsageCredential } from "../src/credential"
import { UsageError, createUsageService } from "../src/service"
import { formatUsageRows } from "../src/usage"

function stateHome(): string {
  return process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state")
}

async function readActiveCredentialFromServer(): Promise<UsageCredential | undefined> {
  try {
    const raw = await readFile(join(stateHome(), "opencode", "service.json"), "utf8")
    const service = JSON.parse(raw) as { url?: unknown; password?: unknown }
    if (typeof service.url !== "string" || typeof service.password !== "string") return undefined
    const auth = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`
    const api = async (path: string): Promise<any> => {
      const response = await fetch(service.url + path, { headers: { Authorization: auth } })
      if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}`)
      return response.json()
    }
    const provider = await api("/api/provider/opencode-go")
    const integrationID = provider?.data?.integrationID
    if (typeof integrationID !== "string" || integrationID.length === 0) return undefined
    const credentials = await api("/api/credential")
    const active = Array.isArray(credentials?.data)
      ? credentials.data.find((entry: any) => entry?.integrationID === integrationID && entry?.active === true)
      : undefined
    return resolveUsageCredential(active?.value)
  } catch {
    return undefined
  }
}

async function readKeyFromAuthFile(): Promise<UsageCredential | undefined> {
  const dataHome = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share")
  try {
    const raw = await readFile(join(dataHome, "opencode", "auth.json"), "utf8")
    const auth = JSON.parse(raw) as Record<string, { key?: unknown } | undefined>
    const key = auth["opencode-go"]?.key
    return typeof key === "string" && key.length > 0 ? { kind: "key", secret: key } : undefined
  } catch {
    return undefined
  }
}

async function resolveCredential(): Promise<UsageCredential | undefined> {
  const envKey = process.env.OPENCODE_API_KEY
  if (envKey) return { kind: "key", secret: envKey }
  return (await readActiveCredentialFromServer()) ?? (await readKeyFromAuthFile())
}

const credential = await resolveCredential()

if (!credential) {
  console.error("No OpenCode Go Account credential found.")
  console.error("Start OpenCode with an OpenCode Go Account, or set OPENCODE_API_KEY.")
  process.exit(1)
}

const service = createUsageService({ resolveCredential: async () => credential })

try {
  const result = await service.get()
  console.log("OpenCode Go usage")
  console.log(formatUsageRows(result, Date.now()).join("\n"))
  if (result.stale) console.log("(stale: showing the last successful fetch)")
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`${error.type}: ${error.message}`)
  } else {
    console.error(error)
  }
  process.exit(1)
}
