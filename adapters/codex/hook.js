import { runMailHook } from './session-access.js'
import { mailDataDir } from './storage.js'

async function main() {
  process.stdin.setEncoding('utf8')
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  const result = await runMailHook(JSON.parse(input), mailDataDir())
  if (result) process.stdout.write(`${JSON.stringify(result)}\n`)
}

main().catch(() => {
  console.error('Unable to verify Mail Assistant session access.')
  process.exitCode = 1
})
