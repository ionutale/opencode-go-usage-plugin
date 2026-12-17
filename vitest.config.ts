import { defineConfig } from "vitest/config"

// The tests cover pure logic and the Psychoscript GUI loaded through a fake
// host, so they run in Node with no DOM environment.
export default defineConfig({ test: { environment: "node" } })
