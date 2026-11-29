import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { createSettingsServer } from '../../adapters/codex/settings.js'
import { createCodexStorage } from '../../adapters/codex/storage.js'
import { createActivityLogger, readActivityHistory } from '../../src/activity.js'
import { createAuditLogger } from '../../src/security/audit.js'

test('Codex settings and history require the local URL, isolate credentials, and clear visible activity', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mail-assistant-codex-settings-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const probeCalls = []
  const settings = await createSettingsServer({
    dataDir,
    browserScript: Buffer.from('/* built browser bundle */'),
    clientFactory(options) {
      probeCalls.push(options)
      return { findFolders: async () => [{ id: 'inbox', name: 'Inbox' }] }
    },
  })
  t.after(() => settings.close())
  const { url } = settings
  const request = (endpoint, init) => fetch(new URL(`dsh-exchange/api/${endpoint}`, url), init)
  const post = (endpoint, body, headers = {}) => request(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  })

  assert.match(await (await fetch(url)).text(), /settings\.js/)
  assert.equal((await fetch(new URL('/dsh-exchange/api/status', url))).status, 403)
  assert.equal((await request('status', { headers: { origin: 'https://other.example.test' } })).status, 403)
  assert.equal((await (await request('status')).json()).access.mode, 'whitelist')

  const account = { serverUrl: 'https://mail.example.test/EWS/Exchange.asmx', email: 'user@example.test' }
  const access = { mode: 'whitelist', folders: ['Inbox'] }
  const save = await post('save', { account, access, password: 'fixture-secret' })
  assert.equal(save.status, 200)
  assert.doesNotMatch(await save.text(), /fixture-secret/)
  assert.doesNotMatch(await readFile(join(dataDir, 'state.json'), 'utf8'), /fixture-secret/)
  assert.equal((await (await request('status')).json()).passwordSet, true)
  assert.deepEqual((await (await post('probe', account)).json()).folders, [{ path: 'Inbox', name: 'Inbox' }])
  assert.equal((await post('probe', { ...account, serverUrl: 'https://elsewhere.example.test/EWS/Exchange.asmx' })).status, 401)
  assert.equal(probeCalls.length, 1)
  assert.equal((await post('save', { access: { emergencyLock: true } }, { origin: 'https://other.example.test' })).status, 403)
  await post('save', { access: { emergencyLock: true } })
  await post('save', { access })
  assert.equal((await (await request('status')).json()).access.emergencyLock, true)

  const storage = createCodexStorage(dataDir)
  const activity = createActivityLogger(storage.activityPath, { serializeWrites: storage.serializeActivityWrites })
  const audit = createAuditLogger(join(dataDir, 'audit.jsonl'))
  const ts = new Date().toISOString()
  await Promise.all([
    activity.log({ ts, action: 'save_draft', summary: { subject: 'Fixture draft' } }),
    audit.log({ ts, action: 'save_draft' }),
  ])
  assert.match(await readFile(storage.activityPath, 'utf8'), /Fixture draft/)
  assert.equal((await (await request('history?category=draft')).json()).stats.total, 1)
  assert.equal((await post('history/clear', {})).status, 200)
  assert.equal((await (await request('history')).json()).total, 0)
  assert.match(await readFile(join(dataDir, 'audit.jsonl'), 'utf8'), /save_draft/)
  await activity.log({ action: 'list_folders' })
  assert.equal((await (await request('history')).json()).items[0].action, 'list_folders')
  const afterClear = await readFile(storage.activityPath, 'utf8')
  assert.doesNotMatch(afterClear, /Fixture draft/)
  const reset = await (await post('save', { reset: true })).json()
  assert.deepEqual(reset.state.access, { mode: 'whitelist', folders: [], emergencyLock: false })
})

test('an idle Codex setup session expires after the last authorized request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settings = await createSettingsServer({ browserScript: '', idleTimeoutMs: 60_000 })
  t.after(() => settings.close())

  t.mock.timers.tick(45_000)
  assert.match(await (await fetch(settings.url)).text(), /Mail Assistant/)
  t.mock.timers.tick(45_000)
  const rejected = await fetch(new URL('/', settings.url))
  assert.equal(rejected.status, 403)
  await rejected.text()
  t.mock.timers.tick(15_000)
  await assert.rejects(fetch(settings.url), { name: 'TypeError' })
})

test('separate Codex processes retain the newest activity without losing concurrent appends', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mail-assistant-codex-history-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const storage = createCodexStorage(dataDir)
  const write = promisify(execFile)
  const code = `
    import { createCodexStorage } from ${JSON.stringify(new URL('../../adapters/codex/storage.js', import.meta.url).href)};
    import { createActivityLogger } from ${JSON.stringify(new URL('../../src/activity.js', import.meta.url).href)};
    const storage = createCodexStorage(process.argv[1]);
    const activity = createActivityLogger(storage.activityPath, { serializeWrites: storage.serializeActivityWrites, maxEntries: 30, compactThreshold: 50 });
    for (let index = 0; index < 15; index++) {
      await activity.log({ action: 'list_folders', emailId: process.argv[2] + '-' + index });
    }
  `
  await Promise.all(['a', 'b', 'c', 'd'].map(id => write(process.execPath, ['--input-type=module', '-e', code, dataDir, id])))
  const rows = (await readFile(storage.activityPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(rows.length, 40)
  assert.equal(new Set(rows.map(row => row.emailId)).size, 40)
  const history = await readActivityHistory(storage)
  assert.deepEqual(history.items.map(row => row.emailId).sort(), rows.map(row => row.emailId).sort())
})
