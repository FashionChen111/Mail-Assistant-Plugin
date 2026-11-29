import { readFile } from 'node:fs/promises'
import { createSettingsServer } from './settings.js'

async function main() {
  const codex = process.argv[2] === '--codex'
  const browserScript = await readFile(new URL('settings-ui.js', import.meta.url))
  const { url } = await createSettingsServer({ browserScript, idleTimeoutMs: codex ? 30 * 60_000 : undefined })
  process.stdout.write(codex ? `${url}\n` : `在本机浏览器打开 Mail Assistant\n${url}\n完成后按 Ctrl+C 退出。\n`)
}

main().catch(() => {
  console.error('Unable to start Mail Assistant settings.')
  process.exitCode = 1
})
