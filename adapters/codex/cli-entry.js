import { runMailCommand } from './cli.js'

const controller = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => controller.abort())
}

const { exitCode, output } = await runMailCommand(process.argv.slice(2), {
  threadId: process.env.CODEX_THREAD_ID,
  callId: process.env.CODEX_TOOL_CALL_ID,
  signal: controller.signal,
})
process.stdout.write(`${JSON.stringify(output)}\n`)
process.exitCode = exitCode
