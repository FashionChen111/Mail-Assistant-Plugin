import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, readdir, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runMailCommand } from '../../adapters/codex/cli.js'
import { runMailHook } from '../../adapters/codex/session-access.js'
import { createCodexStorage } from '../../adapters/codex/storage.js'
import { TOOL_NAMES } from '../../src/tools/index.js'
import { writeState } from '../../src/state.js'

const account = { serverUrl: 'https://exchange.example.test/EWS/Exchange.asmx', email: 'mail@example.test' }
const cliPath = '/tmp/Codex plugins/Mail Assistant/mail.mjs'

function submit(dataDir, session_id, prompt, extra = {}) {
  return runMailHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, ...extra }, dataDir, cliPath)
}

function preCall(dataDir, session_id, command, extra = {}) {
  return runMailHook({
    hook_event_name: 'PreToolUse', session_id, tool_name: 'Bash', tool_use_id: 'call-1', tool_input: { command }, ...extra,
  }, dataDir, cliPath)
}

test('Codex mail commands require user activation and a one-time grant for the exact arguments', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mail-assistant-codex-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const storage = createCodexStorage(dataDir)
  await writeState(storage.statePath, { account, access: { mode: 'whitelist', folders: ['Inbox'] } })
  await storage.credentialContext(account).credentials.modifyRecord(null, () => ({ kind: 'api-key', key: 'fixture-password' }))

  let ewsRequests = 0
  const run = (argv, context = {}) => runMailCommand(argv, {
    dataDir, threadId: 'thread-a', callId: 'call-1', ...context,
    clientFactory: () => ({
      async findFolders() {
        ewsRequests++
        return [{ id: 'a', name: 'Inbox' }, { id: 'b', name: 'Private' }]
      },
    }),
  })
  const { exitCode, output: { tools } } = await run(['--describe'])
  assert.equal(exitCode, 0)
  assert.deepEqual(tools.map(({ name }) => name), TOOL_NAMES)
  assert.equal(Object.hasOwn(tools.find(({ name }) => name === 'exchange_download_attachment').inputSchema.properties, 'save_path'), false)

  const name = 'exchange_list_folders'
  const payload = '{"readable_only":true}'
  const command = `node '${cliPath}' ${name} '${payload}'`
  const decision = async (thread, input = command, extra) => (await preCall(dataDir, thread, input, extra))?.hookSpecificOutput
  async function issue(input = command) {
    const grant = await decision('thread-a', input)
    assert.equal(grant.permissionDecision, 'allow')
    assert.ok(grant.updatedInput.command.startsWith(`${input} `))
    return grant.updatedInput.command.slice(input.length + 1)
  }

  assert.equal(await submit(dataDir, 'thread-a', 'user@mail.example @mail2'), undefined)
  assert.equal(await submit(dataDir, 'thread-b', '@mail', { agent_id: 'delegated-thread', agent_type: 'worker' }), undefined)
  for (const thread of ['thread-a', 'thread-b']) {
    assert.equal((await decision(thread)).permissionDecision, 'deny')
  }

  const activation = await submit(dataDir, 'thread-a', '@mail 请列出可读文件夹')
  assert.ok(activation.hookSpecificOutput.additionalContext.includes(cliPath))
  assert.ok((await submit(dataDir, 'thread-a', '继续')).hookSpecificOutput)
  assert.equal((await decision('forked-thread')).permissionDecision, 'deny')
  assert.equal((await decision('thread-a', command, { agent_id: 'child' })).permissionDecision, 'deny')
  assert.equal((await decision('thread-a', command, { agent_type: 'worker' })).permissionDecision, 'deny')
  assert.equal(await decision('thread-a', 'echo unrelated'), undefined)
  assert.equal((await decision('thread-a', command, { tool_use_id: undefined }))?.updatedInput, undefined)
  for (const malformed of [`${command}; echo extra`, `${command}\n`, `${command} token`, `node '${cliPath}' ${name} '[]'`]) {
    assert.equal((await decision('thread-a', malformed))?.updatedInput, undefined)
  }

  const token = await issue()
  assert.equal((await run([name, payload])).output.error, 'PERM_001')
  assert.equal((await run([name, payload, token], { threadId: 'forked-thread' })).output.error, 'PERM_001')
  assert.equal((await run([name, payload, token], { callId: 'call-2' })).output.error, 'PERM_001')
  assert.equal((await run([name, '{"readable_only":false}', token])).output.error, 'PERM_001')
  assert.equal((await run(['exchange_list_recent_emails', payload, token])).output.error, 'PERM_001')
  assert.equal(ewsRequests, 0)
  const concurrent = await Promise.all([run([name, payload, token]), run([name, payload, token])])
  assert.deepEqual(concurrent.map(result => result.exitCode).sort(), [0, 1])
  assert.deepEqual(concurrent.find(result => result.exitCode === 0).output.result, {
    folders: [{ path: 'Inbox', name: 'Inbox', readable: true }],
  })
  assert.equal(concurrent.find(result => result.exitCode === 1).output.error, 'PERM_001')
  assert.equal(ewsRequests, 1)

  const expired = await issue()
  const grantDir = join(dataDir, 'session-access', 'command-grants')
  await t.test('a sandboxed data directory produces an actionable error', { skip: !process.getuid || process.getuid() === 0 }, async () => {
    await chmod(grantDir, 0o500)
    try {
      const { exitCode, output } = await run([name, payload, expired])
      assert.equal(exitCode, 1)
      assert.equal(output.error, 'LOCAL_ACCESS_REQUIRED')
      assert.equal(output.data_dir, dataDir)
      assert.equal(ewsRequests, 1)
    } finally {
      await chmod(grantDir, 0o700)
    }
  })
  const [grant] = await readdir(grantDir)
  const oldTime = new Date(Date.now() - 16 * 60_000)
  await utimes(join(grantDir, grant), oldTime, oldTime)
  assert.equal((await run([name, payload, expired])).output.error, 'PERM_001')

  const attachment = 'exchange_download_attachment'
  const unsafeArgs = '{"email_id":"fixture","attachment_id":"file","save_path":"/tmp"}'
  const unsafeToken = await issue(`node '${cliPath}' ${attachment} '${unsafeArgs}'`)
  assert.match((await run([attachment, unsafeArgs, unsafeToken])).output.message, /save_path/)
  await t.test('a misspelled query field is rejected before an EWS request', async () => {
    const typo = '{"read_only":true}'
    const typoToken = await issue(`node '${cliPath}' ${name} '${typo}'`)
    assert.equal((await run([name, typo, typoToken])).output.error, 'INVALID_ARGS')
    assert.equal(ewsRequests, 1)
  })
  assert.ok(activation.hookSpecificOutput.additionalContext.includes(dataDir))
  await writeState(storage.statePath, { account, access: { emergencyLock: true } })
  assert.equal((await run([name, payload, await issue()])).output.error, 'PERM_001')
  assert.equal(ewsRequests, 1)
  assert.doesNotMatch(await readFile(storage.auditPath, 'utf8'), /fixture-password/)
})

test('Codex credentials are scoped to the exact account and separate from the folder policy', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mail-assistant-codex-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const storage = createCodexStorage(dataDir)
  assert.deepEqual(storage.initialState().access, { mode: 'whitelist', folders: [], emergencyLock: false })
  const { credentials } = storage.credentialContext(account)
  await credentials.modifyRecord(null, () => ({ kind: 'api-key', key: 'only-this-account' }))
  assert.equal((await credentials.readRecord()).key, 'only-this-account')
  assert.equal(await storage.credentialContext({ ...account, serverUrl: 'https://other.example.test' }).credentials.readRecord(), undefined)
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(dataDir, 'credentials'))).mode & 0o777, 0o700)
  }
  await credentials.deleteRecord()
  assert.equal(await credentials.readRecord(), undefined)
})
