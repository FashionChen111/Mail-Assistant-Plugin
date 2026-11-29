import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMailServer } from '../../adapters/codex/mcp.js'
import { runMailHook } from '../../adapters/codex/session-access.js'
import { createCodexStorage } from '../../adapters/codex/storage.js'
import { TOOL_NAMES } from '../../src/tools/index.js'
import { writeState } from '../../src/state.js'

const account = { serverUrl: 'https://exchange.example.test/EWS/Exchange.asmx', email: 'mail@example.test' }

function submit(dataDir, session_id, prompt, extra = {}) {
  return runMailHook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, ...extra }, dataDir)
}

function preCall(dataDir, session_id, tool_use_id, name, extra = {}) {
  return runMailHook({
    hook_event_name: 'PreToolUse', session_id, tool_use_id,
    tool_name: `mcp__mail_assistant_ews__${name}`, ...extra,
  }, dataDir)
}

test('Codex publishes the 15 EWS tools and requires the user activation and a host grant for each call', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mail-assistant-codex-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const storage = createCodexStorage(dataDir)
  await writeState(storage.statePath, { account, access: { mode: 'whitelist', folders: ['Inbox'] } })
  await storage.credentialContext(account).credentials.modifyRecord(null, () => ({ kind: 'api-key', key: 'fixture-password' }))

  let ewsRequests = 0
  const server = createMailServer({ dataDir, clientFactory: () => ({
    async findFolders() {
      ewsRequests++
      return [{ id: 'a', name: 'Inbox' }, { id: 'b', name: 'Private' }]
    },
  }) })
  const client = new Client({ name: 'codex-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  t.after(async () => {
    await client.close()
    await server.close()
  })

  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(({ name }) => name), TOOL_NAMES)
  assert.equal(tools.find(({ name }) => name === 'exchange_save_draft').annotations.readOnlyHint, false)
  assert.equal(Object.hasOwn(tools.find(({ name }) => name === 'exchange_download_attachment').inputSchema.properties, 'save_path'), false)

  const name = 'exchange_list_folders'
  const list = (callId, sessionId = 'thread-a', threadId = sessionId) => client.callTool({
    name, arguments: { readable_only: true }, _meta: { callId, sessionId, threadId },
  })
  await submit(dataDir, 'thread-a', 'user@mail.example @mail2')
  await submit(dataDir, 'thread-b', '@mail', { agent_id: 'delegated-thread', agent_type: 'worker' })
  for (const thread of ['thread-a', 'thread-b']) {
    await preCall(dataDir, thread, 'call-inactive', name)
    assert.equal((await list('call-inactive', thread)).isError, true)
  }
  assert.equal(ewsRequests, 0)

  const activation = await submit(dataDir, 'thread-a', '@mail 请列出可读文件夹')
  assert.match(activation.hookSpecificOutput.additionalContext, /Exchange EWS/)
  assert.equal((await list('call-without-hook')).isError, true)
  await preCall(dataDir, 'thread-a', 'call-child', name, { agent_id: 'delegated-thread' })
  assert.equal((await list('call-child', 'thread-a', 'delegated-thread')).isError, true)
  assert.equal((await list('call-child')).isError, true)

  await preCall(dataDir, 'thread-a', 'call-ok', name)
  assert.equal((await list('call-ok', 'thread-b')).isError, true)
  assert.equal((await list('call-ok', 'thread-a', 'forked-thread')).isError, true)
  assert.deepEqual((await list('call-ok')).structuredContent, { folders: [{ path: 'Inbox', name: 'Inbox', readable: true }] })
  assert.equal((await list('call-ok')).isError, true)
  assert.equal(ewsRequests, 1)

  await writeState(storage.statePath, { account, access: { emergencyLock: true } })
  await preCall(dataDir, 'thread-a', 'call-locked', name)
  const locked = await list('call-locked')
  assert.equal(locked.isError, true)
  assert.match(locked.content[0].text, /PERM_001/)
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
