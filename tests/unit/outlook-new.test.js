import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import {
  MAIL_SOURCES,
  getAccountAccessKey,
  getActiveAccountIdentity,
  getBackupSourceFingerprint,
  normalizeState,
  validateLocalEmail,
  validateMailSource,
  writeState,
} from '../../src/state.js'
import { createMailClient } from '../../src/mail-client.js'
import { createNewOutlookClient, resolveHxStoreLocation } from '../../src/outlook-new/client.js'
import { createExchangeTools } from '../../src/tools/index.js'
import { ROUTE_PATHS, registerExchangeRoutes } from '../../src/routes.js'
import { buildFolderTree } from '../../src/ews/folders.js'

const ROOT = resolve(import.meta.dirname, '../..')
const NEW_ACCOUNT = { source: MAIL_SOURCES.OUTLOOK_NEW, localEmail: 'new.user@corp.test' }

function rawSummary(id, extra = {}) {
  return {
    id,
    parentFolderId: 'f-inbox',
    conversationId: 'conv-1',
    from: 'Alice <alice@corp.test>',
    to: ['new.user@corp.test'],
    cc: [],
    subject: 'New Outlook 测试邮件',
    bodyText: '第一封正文内容',
    bodyHtml: null,
    receivedTime: '2026-12-10T09:00:00.000Z',
    sentTime: '2026-12-10T09:00:00.000Z',
    isRead: false,
    isDraft: false,
    isFlagged: false,
    importance: 'normal',
    hasAttachments: false,
    attachments: [],
    messageId: '<m1@corp.test>',
    references: [],
    folderPath: '收件箱',
    ...extra,
  }
}

function makeNewClientFake() {
  const calls = []
  const folders = [
    { id: 'f-inbox', parentId: 'root', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
  ]
  return {
    calls,
    folders,
    client: {
      async findFolders() {
        calls.push('findFolders')
        return { rootId: 'root', folders }
      },
      async searchAllItems(filter) {
        calls.push(['searchAllItems', filter])
        return { items: [rawSummary('ol:m:v1:41:101:301')], total: 1 }
      },
      async findItems() {
        calls.push('findItems')
        return { items: [rawSummary('ol:m:v1:41:101:301')], total: 1 }
      },
      async getItem(id) {
        calls.push(['getItem', id])
        return rawSummary(id, {
          attachments: [{ id: 'olnew-att:1:0', name: 'a.txt', size: 3, content_type: 'application/octet-stream', is_inline: false }],
        })
      },
      async findConversationItems(convId) {
        calls.push(['findConversationItems', convId])
        return [rawSummary('ol:m:v1:41:101:301')]
      },
    },
  }
}

function mockReqRes({ method = 'GET', body = '' } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.headers = body ? { 'content-type': 'application/json' } : {}
  req.resume = () => {}
  req[Symbol.asyncIterator] = async function* () {
    if (body) yield Buffer.from(body, 'utf8')
  }
  let statusCode = 200
  let text = ''
  const res = {
    get statusCode() { return statusCode },
    set statusCode(v) { statusCode = v },
    setHeader() {},
    end(chunk = '') { if (chunk) text += String(chunk) },
    _read() { return { statusCode, json: text ? JSON.parse(text) : null } },
  }
  return { req, res }
}

test('New Outlook source validates identity/ACL keys and stays local without EWS or password access', async () => {
  assert.equal(validateMailSource('outlook-new'), 'outlook-new')
  assert.deepEqual(
    getActiveAccountIdentity({ source: 'outlook-new', localEmail: 'a@b.com', email: 'ews@b.com' }),
    { source: 'outlook-new', userEmail: 'a@b.com', userName: '' },
  )
  assert.equal(getAccountAccessKey({ source: 'outlook-new', localEmail: 'A@B.com' }), 'outlook-new:a@b.com')
  assert.notEqual(
    getBackupSourceFingerprint({ account: { source: 'outlook-new', localEmail: 'a@b.com' } }),
    getBackupSourceFingerprint({ account: { source: 'outlook-local', localEmail: 'a@b.com' } }),
  )
  const normalized = normalizeState({ account: NEW_ACCOUNT })
  assert.equal(normalized.account.source, 'outlook-new')
  assert.equal(normalized.account.localEmail, 'new.user@corp.test')
  assert.throws(
    () => validateLocalEmail('bad', { required: true, source: 'outlook-new' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001 && err.details.source === 'outlook-new',
  )

  let ewsCalls = 0
  let passwordCalls = 0
  const fake = makeNewClientFake()
  const result = await createMailClient({
    ctx: { credentials: { readRecord() { throw new Error('no credentials') } } },
    env: { DSH_EXCHANGE_PASSWORD: 'should-not-read' },
    state: normalized,
    platform: 'darwin',
    ewsClientFactory() { ewsCalls += 1; throw new Error('EWS must not be used') },
    getPasswordFn: async () => { passwordCalls += 1; throw new Error('password must not be read') },
    outlookNewClientFactory: () => fake.client,
  })
  assert.equal(result.source, MAIL_SOURCES.OUTLOOK_NEW)
  assert.equal(result.email, 'new.user@corp.test')
  assert.equal(ewsCalls, 0)
  assert.equal(passwordCalls, 0)

  await assert.rejects(
    () => createMailClient({
      state: normalized,
      platform: 'linux',
      ewsClientFactory() { ewsCalls += 1 },
      outlookNewClientFactory: () => fake.client,
    }),
    (err) => err instanceof ExchangeError && err.details.reason === 'unsupported_platform' && err.details.source === 'outlook-new',
  )
  const oldLocal = await resolveHxStoreLocation({ env: { DSH_OUTLOOK_NEW_HXSTORE_PATH: '/tmp/custom/HxStore.hxd' } })
  assert.equal(oldLocal.storePath, '/tmp/custom/HxStore.hxd')
})

test('New Outlook client maps HxStore read-only records and rejects writes', async () => {
  const invocations = []
  const client = createNewOutlookClient({
    email: 'new.user@corp.test',
    access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    invokeFn: async (req) => {
      invocations.push(req)
      if (req.op === 'list_folders') {
        return {
          folders: [
            { id: 'ol:f:v1:41:101', name: '收件箱', path: '收件箱', allowed: true, total_count: 2, unread_count: 1 },
            { id: 'ol:f:v1:41:102', name: '项目A', path: '收件箱/项目A', allowed: true, total_count: 0 },
          ],
        }
      }
      if (req.op === 'find_items') {
        return {
          items: [{
            id: 'ol:m:v1:41:101:301',
            folder: '收件箱',
            folder_id: 'ol:f:v1:41:101',
            sender_name: 'Alice',
            sender_address: 'alice@corp.test',
            subject: '季度评审',
            body_text: '正文',
            preview: '正文',
            received_time: '2026-12-10T09:00:00Z',
            is_read: false,
            importance: 'normal',
            has_attachments: true,
            to: ['new.user@corp.test'],
            cc: [],
            attachments: [],
          }],
          total: 1,
        }
      }
      if (req.op === 'get_item') {
        return {
          item: {
            id: 'ol:m:v1:41:101:301',
            folder: '收件箱',
            folder_id: 'ol:f:v1:41:101',
            sender_name: 'Alice',
            sender_address: 'alice@corp.test',
            subject: '季度评审',
            body_text: '正文',
            body_html: '<p>正文</p>',
            preview: '正文',
            received_time: '2026-12-10T09:00:00Z',
            is_read: false,
            importance: 'normal',
            has_attachments: true,
            internet_message_id: '<m1@corp.test>',
            in_reply_to: '',
            attachments: [{ name: 'report.txt', size: 12, is_inline: false }],
            to: ['new.user@corp.test'],
            cc: [],
          },
        }
      }
      if (req.op === 'get_thread') {
        return {
          items: [{
            id: 'ol:m:v1:41:101:301',
            folder: '收件箱',
            folder_id: 'ol:f:v1:41:101',
            sender_name: 'Alice',
            sender_address: 'alice@corp.test',
            subject: '季度评审',
            body_text: '正文',
            preview: '正文',
            received_time: '2026-12-10T09:00:00Z',
            is_read: false,
            importance: 'normal',
            has_attachments: false,
            internet_message_id: '<m1@corp.test>',
            in_reply_to: '',
            attachments: [],
            to: [],
            cc: [],
          }],
        }
      }
      throw new Error(`unexpected op ${req.op}`)
    },
  })
  const folders = await client.findFolders(undefined, { includeCounts: true })
  assert.equal(folders.rootId, 'olnew-root')
  assert.equal(folders.folders[0].parentId, 'olnew-root')
  assert.equal(folders.folders[0].unreadCount, 1)
  assert.equal(folders.folders[1].parentId, 'ol:f:v1:41:101')
  assert.equal(folders.folders[1].isRootChild, false)

  const all = await client.searchAllItems({ query: '季度', limit: 10 })
  assert.equal(all.total, 1)
  assert.equal(all.items[0].from, 'Alice <alice@corp.test>')
  assert.equal(all.items[0].folderPath, '收件箱')
  const detail = await client.getItem(all.items[0].id)
  assert.equal(detail.bodyText, '正文')
  assert.equal(detail.attachments[0].name, 'report.txt')
  assert.equal(detail.hasAttachments, true)
  const thread = await client.findConversationItems(detail.conversationId, [], undefined)
  assert.equal(thread.length, 1)
  assert.equal(thread[0].parentFolderId, 'ol:f:v1:41:101')

  for (const method of ['createFolder', 'saveDraft', 'createReplyDraft', 'createForwardDraft', 'updateDraft', 'deleteDraft', 'moveItem', 'markItem', 'deleteItem', 'downloadAttachment', 'getItemExportMeta', 'getItemMime']) {
    await assert.rejects(
      () => client[method](),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'new_outlook_read_only',
      `${method} must be read-only blocked`,
    )
  }

  const locked = createNewOutlookClient({
    email: 'new.user@corp.test',
    access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: true },
    invokeFn: async () => { throw new Error('must not invoke bridge when locked') },
  })
  await assert.rejects(
    () => locked.findFolders(),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'emergency_lock',
  )

  // Real bridge spawn with a missing HxStore file fails closed with hxstore_not_found.
  const missing = createNewOutlookClient({
    email: 'new.user@corp.test',
    access: { mode: 'whitelist', folders: [], emergencyLock: false },
    storePath: '/nonexistent/HxStore.hxd',
    pythonPath: 'python3',
  })
  await assert.rejects(
    () => missing.findFolders(),
    (err) => err instanceof ExchangeError && err.details?.reason === 'hxstore_not_found',
  )
})

test('New Outlook bridge resolves HxView ParentView/RootView references into nested folder paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-hxstore-hierarchy-'))
  try {
    const storePath = join(dir, 'HxStore.hxd')
    const scriptPath = join(dir, 'make_hxstore.py')
    await writeFile(scriptPath, `
import struct, sys
sys.path.insert(0, 'scripts/research')
import test_hxstore_prototype as t

def g(seed):
    return (seed.to_bytes(4, 'little') * 4)

def view(key, parent_key, parent_guid, name, tag=0x4D8):
    shift = 8 if tag == 0x4D8 else 0
    obj = bytearray(t.make_object(0x4D, tag, key, fields_u32={32: parent_key, 1160 + shift: 0x7A}, utf16_slots={1088 + shift: name}))
    obj[4 + 12:4 + 28] = g(key)
    if parent_guid is not None:
        off = 4 + 0x318 + shift
        struct.pack_into('<HH', obj, off, 1, 0x4D)
        obj[off + 4:off + 20] = parent_guid
    return bytes(obj)

def root(key, account_key, root_guid):
    obj = bytearray(t.make_object(0x4A, 0x6CA, key, fields_u32={88: account_key}))
    obj[4 + 12:4 + 28] = g(key)
    off = 4 + 0x560
    struct.pack_into('<HH', obj, off, 1, 0x4D)
    obj[off + 4:off + 20] = root_guid
    return bytes(obj)

records = [
    t.make_account(41, 'new.user@corp.test'),
    root(10, 41, g(100)),
    view(100, 10, None, '信息存储顶部'),
    view(101, 10, g(100), '群发'),
    view(102, 10, g(101), '02-R&D'),
    view(103, 10, g(102), '项目A'),
]
with open(sys.argv[1], 'wb') as fh:
    fh.write(t.build_store_file([{'records': records, 'in_a': True, 'in_b': True}]))
`)
    execFileSync('python3', ['-B', scriptPath, storePath], { cwd: ROOT, stdio: 'pipe' })
    const client = createNewOutlookClient({
      email: 'new.user@corp.test',
      access: { mode: 'whitelist', folders: ['群发/02-R&D/项目A'], emergencyLock: false },
      storePath,
      pythonPath: 'python3',
    })
    const tree = buildFolderTree(await client.findFolders())
    assert.deepEqual(tree.map((f) => f.path), ['群发', '群发/02-R&D', '群发/02-R&D/项目A'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Tools run selected read-only calls in New Outlook mode and block all unsupported tools without EWS', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-outlook-new-tools-'))
  try {
    const statePath = join(dir, 'state.json')
    await writeState(statePath, {
      account: NEW_ACCOUNT,
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    })
    let ewsCalls = 0
    let passwordCalls = 0
    let factoryCalls = 0
    const fake = makeNewClientFake()
    const tools = createExchangeTools({
      ctx: { credentials: { readRecord() { passwordCalls += 1; throw new Error('no credentials') } } },
      config: { maxSearchResults: 100, maxAttachmentMb: 25, maxBodyChars: 20000, requestTimeoutSeconds: 30, requestTimeoutMs: 30000, explicitPrefix: '@mail' },
      statePath,
      auditPath: join(dir, 'audit.jsonl'),
      activityPath: join(dir, 'activity.jsonl'),
      env: {},
      clientFactory() { ewsCalls += 1; throw new Error('EWS must not be called in New Outlook mode') },
      outlookNewClientFactory() { factoryCalls += 1; return fake.client },
      getPasswordFn: async () => { passwordCalls += 1; throw new Error('password must not be read') },
      platform: 'darwin',
    })
    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    const exec = { signal: new AbortController().signal }

    const folders = await byName.get('exchange_list_folders').execute({}, exec)
    assert.equal(folders.folders[0].path, '收件箱')
    assert.equal(folders.folders[0].readable, true)

    const search = await byName.get('exchange_search_emails').execute({ query: '测试' }, exec)
    assert.equal(search.total, 1)
    assert.equal(search.emails[0].folder, '收件箱')
    assert.equal(fake.calls.some((c) => Array.isArray(c) && c[0] === 'searchAllItems'), true)

    const recent = await byName.get('exchange_list_recent_emails').execute({ days: 30 }, exec)
    assert.equal(recent.emails.length, 1)

    const read = await byName.get('exchange_read_email').execute({ email_id: 'ol:m:v1:41:101:301' }, exec)
    assert.equal(read.subject, 'New Outlook 测试邮件')
    assert.equal(read.attachments[0].name, 'a.txt')

    const thread = await byName.get('exchange_get_thread').execute({ email_id: 'ol:m:v1:41:101:301' }, exec)
    assert.equal(thread.emails.length, 1)

    await assert.rejects(
      () => byName.get('exchange_read_email').execute({ email_id: 'ol:m:v1:41:101:301', mark_as_read: true }, exec),
      (err) => err instanceof ExchangeError && err.details.reason === 'new_outlook_read_only',
    )
    for (const [name, args] of [
      ['exchange_create_folder', { parent_folder: '收件箱', folder_name: '子目录' }],
      ['exchange_save_draft', { to: ['peer@corp.test'], subject: 'x', body_text: 'y' }],
      ['exchange_reply_draft', { email_id: 'ol:m:v1:41:101:301', body_text: 'reply', reply_all: false }],
      ['exchange_forward_draft', { email_id: 'ol:m:v1:41:101:301', to: ['peer@corp.test'], body_text: 'fwd' }],
      ['exchange_update_draft', { draft_id: 'd1', subject: 'updated' }],
      ['exchange_delete_draft', { draft_id: 'd1' }],
      ['exchange_move_email', { email_id: 'ol:m:v1:41:101:301', target_folder: '收件箱' }],
      ['exchange_mark_email', { email_id: 'ol:m:v1:41:101:301', is_read: true }],
      ['exchange_delete_email', { email_id: 'ol:m:v1:41:101:301', permanent: false }],
      ['exchange_download_attachment', { email_id: 'ol:m:v1:41:101:301', attachment_id: 'olnew-att:1:0', save_path: dir }],
      ['exchange_save_email', { email_id: 'ol:m:v1:41:101:301', save_path: dir, include_attachments: false }],
    ]) {
      await assert.rejects(
        () => byName.get(name).execute(args, exec),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'new_outlook_read_only',
        `${name} must fail closed in New Outlook mode`,
      )
    }
    assert.equal(ewsCalls, 0)
    assert.equal(passwordCalls, 0)
    assert.equal(factoryCalls, 5)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HTTP routes accept New Outlook source without EWS credentials and reject .eml backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-outlook-new-routes-'))
  try {
    const statePath = join(dir, 'state.json')
    await writeState(statePath, { account: { source: MAIL_SOURCES.EWS }, access: { mode: 'blacklist', folders: [], emergencyLock: false } })
    const routes = new Map()
    const ctx = {
      webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
      connection: { requestRejection() { return undefined } },
      credentials: {
        async readRecord() { throw new Error('credentials must not be touched') },
        async describeRecord() { throw new Error('credentials must not be touched') },
      },
      effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } },
    }
    let ewsProbe = 0
    let passwordCalls = 0
    const fake = makeNewClientFake()
    registerExchangeRoutes(ctx, {
      statePath,
      config: { maxSearchResults: 100, maxAttachmentMb: 25, maxBodyChars: 20000, requestTimeoutSeconds: 30, requestTimeoutMs: 30000, explicitPrefix: '@mail' },
      env: {},
      platform: 'darwin',
      clientFactory() { ewsProbe += 1; throw new Error('EWS probe must not be called') },
      outlookNewClientFactory() { return fake.client },
      getPasswordFn: async () => { passwordCalls += 1; throw new Error('password must not be read') },
    })

    // Probe works in New Outlook mode with no EWS access.
    let { req, res } = mockReqRes({ method: 'POST', body: JSON.stringify({ source: 'outlook-new', localEmail: 'new.user@corp.test' }) })
    await routes.get(ROUTE_PATHS.probe).handler(req, res)
    const probed = res._read()
    assert.equal(probed.statusCode, 200)
    assert.equal(probed.json.source, 'outlook-new')
    assert.equal(probed.json.email, 'new.user@corp.test')
    assert.deepEqual(probed.json.folders, [{ path: '收件箱', name: '收件箱' }])

    // Save persists outlook-new without touching EWS fields/password/credentials.
    ;({ req, res } = mockReqRes({
      method: 'POST',
      body: JSON.stringify({
        account: { source: 'outlook-new', localEmail: 'new.user@corp.test' },
        access: { folders: ['收件箱'] },
        password: 'SHOULD_NOT_BE_WRITTEN',
      }),
    }))
    await routes.get(ROUTE_PATHS.save).handler(req, res)
    const saved = res._read()
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.json.state.account.source, 'outlook-new')
    assert.equal(saved.json.state.account.localEmail, 'new.user@corp.test')
    assert.equal(saved.json.passwordChecked, false)
    const diskRaw = await readFile(statePath, 'utf8')
    assert.doesNotMatch(diskRaw, /SHOULD_NOT_BE_WRITTEN/)

    // Folder loading (probe) is recorded in Agent activity history.
    ;({ req, res } = mockReqRes({ method: 'GET' }))
    await routes.get(ROUTE_PATHS.history).handler(req, res)
    const history = res._read().json
    assert.equal(history.items.some((item) => item.action === 'list_folders' && item.outcome === 'ok'), true)

    // Status exposes the new source and platform support.
    ;({ req, res } = mockReqRes({ method: 'GET' }))
    await routes.get(ROUTE_PATHS.status).handler(req, res)
    const status = res._read().json
    assert.equal(status.account.source, 'outlook-new')
    assert.equal(status.outlookLocalSupported, true)
    assert.equal(status.outlookNewSupported, true)

    // Backup is rejected even if schedule/manual start is requested.
    ;({ req, res } = mockReqRes({ method: 'POST', body: '{}' }))
    await routes.get(ROUTE_PATHS.backupStart).handler(req, res)
    const backup = res._read()
    assert.equal(backup.statusCode, 400)
    assert.match(backup.json.message, /新 Outlook/)

    // Index sync is EWS-only.
    ;({ req, res } = mockReqRes({ method: 'POST', body: '{}' }))
    await routes.get(ROUTE_PATHS.indexSync).handler(req, res)
    assert.equal(res._read().statusCode, 400)

    assert.equal(ewsProbe, 0)
    assert.equal(passwordCalls, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('client.js exposes New Outlook option, Old Outlook naming, distinguish guide, unavailable tool list, and omits EWS fields', async () => {
  const clientCode = await readFile(resolve(ROOT, 'client.js'), 'utf8')
  let loaded = null
  const fetchCalls = []
  const sandbox = {
    window: {
      __ModuleLoader__: { load(entry) { loaded = entry } },
      localStorage: { getItem() { return null }, setItem() {}, removeItem() {} },
    },
    localStorage: { getItem() { return null }, setItem() {}, removeItem() {} },
    fetch: async (url, opts) => {
      fetchCalls.push({ url, opts })
      if (url === 'dsh-exchange/api/save' && opts?.method === 'POST') {
        const body = JSON.parse(opts.body)
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              ok: true,
              state: {
                account: body.account,
                access: { mode: 'whitelist', folders: [], emergencyLock: false },
                backup: body.backup,
                localIndex: { enabled: false },
              },
              accessReset: true,
              backupStatus: { running: false },
              passwordChecked: false,
            })
          },
        }
      }
      return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, account: NEW_ACCOUNT, access: { mode: 'whitelist', folders: [], emergencyLock: false }, ui: {}, localIndex: { enabled: false } }) } }
    },
    console,
    setTimeout,
    clearTimeout,
    URL,
  }
  vm.runInNewContext(clientCode, sandbox, { filename: 'client.js' })
  const states = []
  const refs = []
  let stateIdx = 0
  let refIdx = 0
  const fakeReact = {
    createElement(type, props, ...children) { return { type, props, children } },
    useState(init) {
      const i = stateIdx++
      if (states.length <= i) states.push(typeof init === 'function' ? init() : init)
      return [states[i], (v) => { states[i] = typeof v === 'function' ? states[i] : v; if (typeof v === 'function') states[i] = v(states[i]) }]
    },
    useEffect() {},
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(init) {
      const i = refIdx++
      if (refs.length <= i) refs.push({ current: init })
      return refs[i]
    },
  }
  const plugin = loaded.factory((spec) => {
    if (spec === 'react') return fakeReact
    throw new Error(`Unexpected require: ${spec}`)
  })
  const slots = []
  const locales = {}
  plugin.apply({
    locale: {
      register(ns, dicts) { locales[ns] = dicts; return () => {} },
      bind(ns) { return (key) => locales[ns]?.zh?.[key] ?? key },
    },
    slots: {
      inject(_name, cb) { cb(); return () => {} },
      register(opts, component) { slots.push({ opts, component }); return () => {} },
    },
    inputTriggers: { registerSource() { return () => {} } },
    inject() { return () => {} },
    effect(fn) { fn(); return () => {} },
  })
  const entry = slots.find((r) => r.opts.name === 'settings.section' && r.opts.id === 'dsh-exchange')
  const zh = locales['dsh-exchange'].zh
  const en = locales['dsh-exchange'].en
  const collectNodes = (tree, pred, out = []) => {
    if (!tree || typeof tree !== 'object') return out
    if (pred(tree)) out.push(tree)
    if (Array.isArray(tree.children)) for (const c of tree.children) collectNodes(c, pred, out)
    return out.join ? out : out
  }
  const collectText = (tree, parts = []) => {
    if (typeof tree === 'string' || typeof tree === 'number') parts.push(String(tree))
    else if (tree && typeof tree === 'object' && Array.isArray(tree.children)) {
      for (const c of tree.children) collectText(c, parts)
    }
    return parts.join(' ')
  }
  const render = () => { stateIdx = 0; refIdx = 0; return entry.component({ t: (k) => zh[k] ?? k }) }
  render()
  states[0] = false // loading=false
  let tree = render()
  const newRadio = collectNodes(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-outlook-new')[0]
  assert.ok(newRadio)
  assert.equal(newRadio.props['aria-checked'], false)
  const oldRadio = collectNodes(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-outlook-local')[0]
  assert.match(collectText(oldRadio), /旧版 Outlook/)
  assert.match(en.sourceOutlookLocal, /Old Outlook/i)
  assert.match(en.sourceOutlookNew, /New Outlook/i)
  assert.match(en.outlookNewCanDo, /Can do/i)
  assert.match(en.outlookNewCannotDo, /Cannot do/i)
  assert.match(en.outlookVersionGuideTitle, /Old vs New Outlook/i)

  newRadio.props.onClick()
  tree = render()
  const activeNew = collectNodes(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-outlook-new')[0]
  assert.equal(activeNew.props['aria-checked'], true)
  assert.equal(collectNodes(tree, (n) => n.props?.id === 'dsh-ex-server-url').length, 0)
  assert.equal(collectNodes(tree, (n) => n.props?.id === 'dsh-ex-password').length, 0)
  const localEmailInput = collectNodes(tree, (n) => n.props?.id === 'dsh-ex-local-email')[0]
  assert.ok(localEmailInput)
  const notice = collectText(collectNodes(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-outlook-new-notice')[0])
  assert.match(notice, /不连接邮件服务器/)
  assert.match(notice, /可以：查看文件夹、搜索邮件/)
  assert.match(notice, /不可以：写草稿或回复\/转发/)
  assert.match(notice, /完全磁盘访问权限/)
  assert.doesNotMatch(notice, /exchange_/, 'UI should describe capabilities in plain language without tool names')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-new-outlook-unavailable-tools').length, 0)
  const guide = collectText(collectNodes(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-outlook-version-guide')[0])
  assert.match(guide, /还原到旧版 Outlook/)
  assert.match(guide, /新版 Outlook/)

  localEmailInput.props.onChange({ target: { value: 'new.user@corp.test' } })
  tree = render()
  const saveBtn = collectNodes(tree, (n) => n.type === 'button' && collectText(n) === '保存' && !n.props?.disabled)[0]
  assert.ok(saveBtn)
  await saveBtn.props.onClick()
  const saveCall = fetchCalls.find((c) => c.url === 'dsh-exchange/api/save')
  const body = JSON.parse(saveCall.opts.body)
  assert.deepEqual(body.account, { source: 'outlook-new', localEmail: 'new.user@corp.test' })
  assert.equal('password' in body, false)
})
