import { join } from 'node:path'
import { createBackupController } from './src/backup/scheduler.js'
import { Config, resolveConfig } from './src/config.js'
import { createLocalIndexController } from './src/local-index/controller.js'
import { registerExchangeRoutes } from './src/routes.js'
import { createSessionScope } from './src/scope.js'
import { createExchangeTools, registerExchangeTools } from './src/tools/index.js'

export const name = 'dsh-exchange'
export const inject = ['tools', 'sessionProjections', 'systemPrompt']
export { Config }

export async function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const statePath = join(config.dataDir, 'state.json')
  const statusPath = join(config.dataDir, 'backup-status.json')
  const backupHistoryPath = join(config.dataDir, 'backup-history.jsonl')
  const auditPath = join(config.dataDir, 'audit.jsonl')
  const activityPath = join(config.dataDir, 'activity.jsonl')

  const scope = await createSessionScope(ctx, { explicitPrefix: config.explicitPrefix })
  const localIndexController = createLocalIndexController({ ctx, config, statePath })
  const tools = createExchangeTools({
    ctx,
    config,
    statePath,
    auditPath,
    activityPath,
    localIndexController,
  })

  const disposeTools = registerExchangeTools(ctx, { tools, scope })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      disposeTools()
      localIndexController.dispose()
      void scope.dispose()
    }, 'dsh-exchange: tools and scope')
  }

  const mountWebCarrier = (webCtx) => {
    const backupController = createBackupController({
      ctx: webCtx,
      config,
      statePath,
      statusPath,
      auditPath,
      backupHistoryPath,
    })
    const stopScheduler = backupController.startScheduler()
    const stopLocalIndexScheduler = localIndexController.startScheduler()
    const disposeRoutes = registerExchangeRoutes(webCtx, {
      statePath,
      auditPath,
      activityPath,
      backupHistoryPath,
      config,
      backupController,
      localIndexController,
    })
    const cleanup = () => {
      stopScheduler()
      stopLocalIndexScheduler()
      backupController.dispose()
      localIndexController.dispose()
      if (typeof disposeRoutes === 'function') {
        disposeRoutes()
      }
    }
    if (typeof webCtx?.effect === 'function') {
      webCtx.effect(() => cleanup, 'dsh-exchange: backup scheduler and web routes')
    } else if (typeof ctx?.effect === 'function') {
      ctx.effect(() => cleanup, 'dsh-exchange: backup scheduler and web routes')
    }
  }

  // Optional web carrier routes & backup scheduler (skipped cleanly in headless/ACP profiles without webServer).
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer', 'connection', 'credentials'], mountWebCarrier)
  } else if (ctx.webServer) {
    mountWebCarrier(ctx)
  }
}
