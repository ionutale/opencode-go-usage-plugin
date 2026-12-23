import { Plugin } from "@opencode/plugin"
import { createAccountsService, type AccountsContext } from "./accounts"
import { resolveUsageCredential } from "./credential"
import { failover } from "./failover"
import { createIntegrationResolver, type ProviderLookup } from "./provider"
import { GoUsage } from "./rpc"
import { UsageError, createUsageService } from "./service"
import { ERROR_TEXT } from "./usage"

export default Plugin.define({
  id: "opencode-go-usage",
  async setup(ctx) {
    // OpenCode 2.6 binds the OpenCode Go Provider to the `opencode` integration
    // (the Accounts in Settings); older versions used `opencode-go`.
    const resolveIntegration = createIntegrationResolver(ctx as unknown as ProviderLookup)

    const service = createUsageService({
      resolveCredential: async () => {
        const integrationID = await resolveIntegration()
        const connection = await ctx.integration.connection.active(integrationID)
        if (!connection) return undefined
        return resolveUsageCredential(await ctx.integration.connection.resolve(connection))
      },
    })
    const accounts = createAccountsService(ctx as unknown as AccountsContext, { integration: resolveIntegration })

    await ctx.rpc.register(GoUsage, {
      get: async (_input, context) => {
        try {
          return await service.get(context.signal)
        } catch (error) {
          if (error instanceof UsageError) {
            return context.error(error.type, ERROR_TEXT[error.type] ?? error.message, { message: error.message })
          }
          throw error
        }
      },
      getAll: async (input, context) => {
        try {
          return await accounts.getAll(context.signal, {
            fresh: (input as { fresh?: boolean } | undefined)?.fresh === true,
          })
        } catch {
          return context.error("upstream", ERROR_TEXT.upstream, { message: ERROR_TEXT.upstream })
        }
      },
    })

    // The display always loads. Failover is opt-in so a usage-only install
    // never changes the global active credential.
    const failoverEnabled = (ctx.options as { failover?: boolean }).failover === true
    let failoverCleanup: (() => void | Promise<void>) | undefined
    if (failoverEnabled) {
      failoverCleanup = (await failover.setup(ctx)) ?? undefined
    }

    return async () => {
      await failoverCleanup?.()
    }
  },
})
