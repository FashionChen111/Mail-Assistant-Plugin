import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'

import ews from '../../dist/ews.cjs'
import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { createEwsClient } from '../../src/ews/connection.js'
import { createLocalIndexController } from '../../src/local-index/controller.js'
import {
  getThreadLocal,
  listFoldersLocal,
  listRecentEmailsLocal,
  readEmailLocal,
  searchEmailsLocal,
} from '../../src/local-index/query.js'
import { openLocalIndexStore, resolveLocalIndexDbPath } from '../../src/local-index/store.js'
import { syncLocalIndex } from '../../src/local-index/sync.js'
import { ROUTE_PATHS, registerExchangeRoutes } from '../../src/routes.js'
import { writeState } from '../../src/state.js'
import { createExchangeTools } from '../../src/tools/index.js'

const ROOT = resolve(import.meta.dirname, '../..')
const EWS_ACCOUNT = {
  source: 'ews',
  serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
  email: 'me@corp.com',
  domain: 'CORP',
  username: 'me',
}
const LIMITS = { maxSearchResults: 100, maxBodyChars: 20000 }
const SIGNAL = new AbortController().signal

function folder(id, parentId, name, folderClass = 'IPF.Note') {
  return { id, parentId, name, folderClass, isRootChild: parentId === 'root', unreadCount: 0, totalCount: 0 }
}

function detail(id, folderId, overrides = {}) {
  return {
    id,
    parentFolderId: folderId,
    conversationId: `conv-${id}`,
    messageId: `<${id}@corp.com>`,
    references: [],
    from: 'alice@corp.com',
    to: ['me@corp.com'],
    cc: [],
    subject: `Subject ${id}`,
    bodyText: `Body ${id}`,
    bodyHtml: null,
    receivedTime: '2026-12-10T10:00:00.000Z',
    sentTime: '2026-12-10T10:00:00.000Z',
    isRead: false,
    isFlagged: false,
    importance: 'normal',
    hasAttachments: false,
    attachments: [],
    categories: [],
    ...overrides,
  }
}

function makeState({ folders = ['收件箱'], enabled = true, lock = false } = {}) {
  return {
    account: { ...EWS_ACCOUNT },
    access: { mode: 'whitelist', folders, emergencyLock: lock },
    localIndex: { enabled },
  }
}

async function seedStore(statePath, account, folders, messages) {
  const store = await openLocalIndexStore({ statePath, account })
  for (const f of folders) store.upsertFolder(f)
  store.rebuildFolderPaths('root')
  store.upsertMessages(messages)
  store.setMeta('initial_sync_complete', '1')
  store.setMeta('last_sync_at', '2026-12-10T12:00:00.000Z')
  return store
}

function makeCreateDir() {
  return mkdtemp(join(tmpdir(), 'dsh-ex-local-index-'))
}

test('LocalIndexStore isolates accounts, enforces 0700/0600 permissions, and supports FTS trigram + short LIKE search', async () => {
  const dir = await makeCreateDir()
  try {
    const statePath = join(dir, 'state.json')
    const accountA = { ...EWS_ACCOUNT }
    const accountB = { ...EWS_ACCOUNT, email: 'other@corp.com', username: 'other' }
    const resolvedA = resolveLocalIndexDbPath({ statePath, account: accountA })
    const resolvedB = resolveLocalIndexDbPath({ statePath, account: accountB })
    assert.ok(resolvedA && resolvedB)
    assert.notEqual(resolvedA.dbPath, resolvedB.dbPath)
    assert.equal(resolveLocalIndexDbPath({ statePath, account: { source: 'outlook-local', localEmail: 'a@b.com' } }), null)

    const store = await openLocalIndexStore({ statePath, account: accountA })
    try {
      assert.equal((await stat(join(dir, 'local-index'))).mode & 0o777, 0o700)
      assert.equal((await stat(resolvedA.dbPath)).mode & 0o777, 0o600)
      const folders = [
        folder('f-inbox', 'root', '收件箱'),
        folder('f-proj', 'root', '项目组'),
        folder('f-old', 'root', '归档'),
      ]
      for (const f of folders) store.upsertFolder(f)
      const tree = store.rebuildFolderPaths('root')
      assert.deepEqual(tree.map((f) => f.path).sort(), ['归档', '收件箱', '项目组'].sort())

      store.upsertMessages([
        detail('m1', 'f-inbox', {
          subject: '认证项目 进度更新',
          bodyText: '本周完成 Widevine 认证材料',
          receivedTime: '2026-12-12T08:00:00.000Z',
          importance: 'high',
          hasAttachments: true,
          categories: ['认证', '重要'],
        }),
        detail('m2', 'f-proj', {
          subject: '会议纪要',
          bodyText: '讨论项目预算',
          from: 'bob@corp.com',
          receivedTime: '2026-12-11T08:00:00.000Z',
        }),
        detail('m3', 'f-old', {
          subject: '旧邮件',
          bodyText: '历史归档内容',
          isRead: true,
          receivedTime: '2026-01-01T08:00:00.000Z',
        }),
      ])

      const allowed = ['f-inbox', 'f-proj', 'f-old']
      const long = store.searchMessages({ allowedFolderIds: allowed, query: '认证项目' })
      assert.deepEqual(long.rows.map((r) => r.id), ['m1'])
      const short = store.searchMessages({ allowedFolderIds: allowed, query: '项目' })
      assert.deepEqual(short.rows.map((r) => r.id), ['m1', 'm2'])
      assert.equal(short.total, 2)

      const filtered = store.searchMessages({
        allowedFolderIds: allowed,
        subject: '会议',
        from: 'BOB',
        unreadOnly: true,
        sinceIso: '2026-12-01T00:00:00.000Z',
        untilIso: '2026-12-31T23:59:59.999Z',
      })
      assert.deepEqual(filtered.rows.map((r) => r.id), ['m2'])

      const attachmentsOnly = store.searchMessages({ allowedFolderIds: allowed, hasAttachments: true })
      assert.deepEqual(attachmentsOnly.rows.map((r) => r.id), ['m1'])
      assert.equal(attachmentsOnly.rows[0].snippet, '本周完成 Widevine 认证材料')

      const importantOnly = store.searchMessages({ allowedFolderIds: allowed, importantOnly: true })
      assert.deepEqual(importantOnly.rows.map((r) => r.id), ['m1'])

      // Limit + total and hostile quote in query must not break FTS.
      const limited = store.searchMessages({ allowedFolderIds: allowed, limit: 1 })
      assert.equal(limited.rows.length, 1)
      assert.equal(limited.total, 3)
      const odd = store.searchMessages({ allowedFolderIds: allowed, query: 'a"b' })
      assert.equal(odd.rows.length, 0)

      // Update + read flag sync FTS triggers.
      store.setMessageRead('m2', true)
      assert.equal(store.getMessageWithFolder('m2').is_read, 1)
      store.deleteMessages(['m3'])
      assert.equal(store.getMessageCount(), 2)
      assert.deepEqual(store.searchMessages({ allowedFolderIds: allowed, query: '历史归档' }).rows, [])
    } finally {
      store.close()
    }

    // Different account has a separate empty database; account A data persists across reopen.
    const storeB = await openLocalIndexStore({ statePath, account: accountB })
    assert.equal(storeB.getMessageCount(), 0)
    storeB.close()
    const reopened = await openLocalIndexStore({ statePath, account: accountA })
    assert.equal(reopened.getMessageCount(), 2)
    reopened.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Local index queries enforce live ACLs, folder counts, detail truncation, mark-as-read, and all-or-nothing threads', async () => {
  const dir = await makeCreateDir()
  try {
    const statePath = join(dir, 'state.json')
    const folders = [
      folder('f-inbox', 'root', '收件箱'),
      folder('f-sent', 'root', '已发送'),
      folder('f-hr', 'root', '人事资料'),
    ]
    const messages = [
      detail('m1', 'f-inbox', {
        conversationId: 'conv-thread',
        messageId: '<m1@corp.com>',
        receivedTime: '2026-12-10T10:00:00.000Z',
        sentTime: '2026-12-10T10:00:00.000Z',
        bodyText: '长正文 '.repeat(50),
      }),
      detail('m2', 'f-sent', {
        conversationId: 'conv-thread',
        messageId: '<m2@corp.com>',
        receivedTime: '2026-12-10T11:00:00.000Z',
        sentTime: '2026-12-10T11:00:00.000Z',
      }),
      detail('m3', 'f-hr', {
        conversationId: 'conv-hr',
        messageId: '<m3@corp.com>',
        receivedTime: '2026-12-10T12:00:00.000Z',
        subject: '薪资机密',
      }),
      detail('m4', 'f-hr', { subject: '员工档案' }),
    ]
    const store = await seedStore(statePath, EWS_ACCOUNT, folders, messages)
    try {
      const state = makeState({ folders: ['收件箱', '已发送'] })

      const listed = listFoldersLocal({ store, state, includeCounts: true })
      assert.deepEqual(listed.folders.map((f) => [f.path, f.readable]), [
        ['收件箱', true],
        ['已发送', true],
        ['人事资料', false],
      ])
      assert.equal(listed.folders[0].unread_count, 1)
      assert.equal(listed.folders[2].unread_count, undefined)

      const all = searchEmailsLocal({ store, state, limits: LIMITS, args: {} })
      assert.deepEqual(all.emails.map((e) => e.id), ['m2', 'm1'])
      assert.equal(all.total, 2)
      assert.throws(
        () => searchEmailsLocal({ store, state, limits: LIMITS, args: { folder: '人事资料' } }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
      await assert.rejects(
        () => readEmailLocal({ store, state, limits: LIMITS, args: { email_id: 'm3' } }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
      // Missing email returns null so callers can fall back to live EWS.
      assert.equal(await readEmailLocal({ store, state, limits: LIMITS, args: { email_id: 'missing' } }), null)

      const thread = getThreadLocal({ store, state, limits: LIMITS, args: { email_id: 'm1' } })
      assert.deepEqual(thread.emails.map((e) => e.id), ['m1', 'm2'])
      // Thread with an indexed member in a restricted folder rejects the whole thread
      // even when the anchor itself is allowed.
      store.upsertMessages([
        detail('m3b', 'f-hr', {
          conversationId: 'conv-thread',
          messageId: '<m3b@corp.com>',
          receivedTime: '2026-12-10T13:00:00.000Z',
          subject: '回复：机密',
        }),
      ])
      assert.throws(
        () => getThreadLocal({ store, state, limits: LIMITS, args: { email_id: 'm1' } }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
      store.deleteMessages(['m3b'])
      assert.deepEqual(
        getThreadLocal({ store, state, limits: LIMITS, args: { email_id: 'm1' } }).emails.map((e) => e.id),
        ['m1', 'm2'],
      )
      assert.throws(
        () => getThreadLocal({ store, state: makeState({ folders: ['收件箱'] }), limits: LIMITS, args: { email_id: 'm1' } }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )

      const restrictedState = makeState({ folders: ['收件箱'] })
      assert.throws(
        () => getThreadLocal({ store, state: restrictedState, limits: LIMITS, args: { email_id: 'm1' } }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
      const onlyInbox = searchEmailsLocal({ store, state: restrictedState, limits: LIMITS, args: {} })
      assert.deepEqual(onlyInbox.emails.map((e) => e.id), ['m1'])

      const detailRes = await readEmailLocal({
        store,
        state: restrictedState,
        limits: { maxSearchResults: 100, maxBodyChars: 10 },
        args: { email_id: 'm1' },
      })
      assert.equal(detailRes.body_chars, '长正文 '.repeat(50).length)
      assert.equal(detailRes.body_truncated, true)
      assert.equal(detailRes.body_text.length, 10)

      let marked = null
      const markedRes = await readEmailLocal({
        store,
        state: restrictedState,
        limits: LIMITS,
        args: { email_id: 'm1', mark_as_read: true },
        getClient: async () => ({
          async markItem(id, payload) { marked = { id, payload } },
        }),
      })
      assert.deepEqual(marked, { id: 'm1', payload: { isRead: true } })
      assert.equal(markedRes.is_read, true)
      assert.equal(store.getMessageWithFolder('m1').is_read, 1)

      const lockedState = makeState({ folders: ['收件箱'], lock: true })
      for (const fn of [
        () => listFoldersLocal({ store, state: lockedState }),
        () => searchEmailsLocal({ store, state: lockedState, limits: LIMITS, args: {} }),
        () => listRecentEmailsLocal({ store, state: lockedState, limits: LIMITS, args: {} }),
        () => getThreadLocal({ store, state: lockedState, limits: LIMITS, args: { email_id: 'm1' } }),
      ]) {
        assert.throws(fn, (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001)
      }
      await assert.rejects(
        () => readEmailLocal({ store, state: lockedState, limits: LIMITS, args: { email_id: 'm1' } }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
      const recent = listRecentEmailsLocal({
        store,
        state: makeState({ folders: ['收件箱', '已发送'] }),
        limits: LIMITS,
        args: { days: 30, limit: 10 },
        now: new Date('2026-12-13T00:00:00.000Z'),
      })
      assert.deepEqual(recent.emails.map((e) => e.id), ['m2', 'm1'])
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('syncLocalIndex paginates changes, tracks sync states, prunes unauthorized folders, and recovers invalid sync state', async () => {
  const dir = await makeCreateDir()
  try {
    const statePath = join(dir, 'state.json')
    const baseFolders = [
      folder('f-inbox', 'root', '收件箱'),
      folder('f-sub', 'f-inbox', '子目录', 'IPF.Note'),
      folder('f-sent', 'root', '已发送'),
      folder('f-hr', 'root', '人事资料'),
      folder('f-cal', 'root', '日历', 'IPF.Appointment'),
    ]
    const calls = { hierarchyStates: [], itemCalls: [], detailCalls: [] }
    let hierarchyPhase = 0
    let itemPhase = 0
    const fakeClient = {
      async getRootFolderId() { return 'root' },
      async syncFolderHierarchy(syncState) {
        calls.hierarchyStates.push(syncState)
        hierarchyPhase += 1
        if (hierarchyPhase === 1) {
          return { changes: baseFolders.map((f) => ({ type: 'create', folder: { ...f, isRootChild: undefined } })), syncState: 'h1', moreChangesAvailable: false }
        }
        return { changes: [], syncState: 'h2', moreChangesAvailable: false }
      },
      async syncFolderItems(folderId, syncState) {
        calls.itemCalls.push({ folderId, syncState })
        if (folderId === 'f-inbox') {
          if (!syncState) {
            return {
              changes: [{ type: 'create', id: 'm1' }, { type: 'create', id: 'm2' }],
              syncState: 'i1',
              moreChangesAvailable: true,
            }
          }
          if (syncState === 'i1') {
            return {
              changes: [
                { type: 'readFlag', id: 'm2', isRead: true },
                { type: 'delete', id: 'm1' },
                { type: 'create', id: 'm3' },
              ],
              syncState: 'i2',
              moreChangesAvailable: false,
            }
          }
          return { changes: [{ type: 'create', id: 'm4' }], syncState: 'i3', moreChangesAvailable: false }
        }
        if (folderId === 'f-sub') {
          return { changes: [{ type: 'create', id: 's1' }], syncState: 'sub1', moreChangesAvailable: false }
        }
        if (folderId === 'f-sent') {
          return { changes: [{ type: 'create', id: 'sent1' }], syncState: 'sent1', moreChangesAvailable: false }
        }
        return { changes: [], syncState: 'other', moreChangesAvailable: false }
      },
      async getItemsDetails(ids) {
        calls.detailCalls.push([...ids])
        const map = {
          m1: detail('m1', 'f-inbox', { subject: '认证项目 一' }),
          m2: detail('m2', 'f-inbox', { subject: '认证项目 二' }),
          m3: detail('m3', 'f-inbox', { subject: '认证项目 三' }),
          m4: detail('m4', 'f-inbox', { subject: '认证项目 四' }),
          s1: detail('s1', 'f-sub', { subject: '子目录邮件' }),
          sent1: detail('sent1', 'f-sent', { subject: '已发送邮件' }),
        }
        return ids.map((id) => map[id]).filter(Boolean)
      },
    }

    const store = await openLocalIndexStore({ statePath, account: EWS_ACCOUNT })
    try {
      const state = makeState({ folders: ['收件箱', '收件箱/子目录', '已发送'] })
      const result = await syncLocalIndex({ store, state, ewsClient: fakeClient, signal: SIGNAL })
      assert.equal(result.folderCount, 3)
      assert.equal(result.messageCount, 4) // m2, m3, s1, sent1
      assert.equal(store.isInitialSyncComplete(), true)
      assert.equal(store.getMeta('hierarchy_sync_state'), 'h1')
      assert.equal(store.getFolderSyncState('f-inbox'), 'i2')
      assert.equal(store.getFolderSyncState('f-sub'), 'sub1')
      assert.equal(store.getFolderSyncState('f-sent'), 'sent1')
      // Restricted and non-mail folders are never item-synced.
      assert.equal(calls.itemCalls.some((c) => c.folderId === 'f-hr' || c.folderId === 'f-cal'), false)
      assert.equal(store.getMessageWithFolder('m1'), null)
      assert.equal(store.getMessageWithFolder('m2').is_read, 1)
      assert.deepEqual(
        calls.itemCalls.filter((c) => c.folderId === 'f-inbox').map((c) => c.syncState),
        [null, 'i1'],
      )

      // Incremental second sync resumes from stored states and obeys ACL pruning.
      calls.itemCalls.length = 0
      state.access.folders = ['收件箱']
      await syncLocalIndex({ store, state, ewsClient: fakeClient, signal: SIGNAL })
      assert.deepEqual(calls.hierarchyStates, [null, 'h1'])
      assert.deepEqual(calls.itemCalls.map((c) => [c.folderId, c.syncState]), [['f-inbox', 'i2']])
      assert.equal(store.getMessageWithFolder('s1'), null)
      assert.equal(store.getMessageWithFolder('sent1'), null)
      assert.equal(store.getFolderSyncState('f-sent'), '')
      assert.equal(store.getMessageWithFolder('m4')?.subject, '认证项目 四')

      // Re-authorizing a pruned folder starts from null sync state (full resync).
      calls.itemCalls.length = 0
      state.access.folders = ['收件箱', '已发送']
      await syncLocalIndex({ store, state, ewsClient: fakeClient, signal: SIGNAL })
      assert.equal(calls.itemCalls.some((c) => c.folderId === 'f-sent' && c.syncState === null), true)

      // Invalid sync state resets the folder cache and retries with null state.
      store.setFolderSyncState('f-sent', 'expired-state', '')
      store.upsertMessages([detail('stale', 'f-sent', { subject: 'stale' })])
      const invalidClient = {
        ...fakeClient,
        async syncFolderHierarchy() {
          return { changes: [], syncState: 'h2', moreChangesAvailable: false }
        },
        async syncFolderItems(folderId, syncState) {
          calls.itemCalls.push({ folderId, syncState })
          if (folderId === 'f-sent' && syncState === 'expired-state') {
            throw new ExchangeError(ERROR_CODES.EMAIL_001, 'invalid sync state', { reason: 'invalid_sync_state' })
          }
          if (folderId === 'f-sent') return { changes: [{ type: 'create', id: 'sent1' }], syncState: 'fresh', moreChangesAvailable: false }
          return { changes: [], syncState: syncState || 'x', moreChangesAvailable: false }
        },
      }
      calls.itemCalls.length = 0
      await syncLocalIndex({ store, state, ewsClient: invalidClient, signal: SIGNAL })
      assert.equal(store.getMessageWithFolder('stale'), null)
      assert.equal(store.getMessageWithFolder('sent1')?.subject, '已发送邮件')
      assert.deepEqual(
        calls.itemCalls.filter((c) => c.folderId === 'f-sent').map((c) => c.syncState),
        ['expired-state', null],
      )

      // Emergency lock blocks any sync.
      await assert.rejects(
        () => syncLocalIndex({ store, state: makeState({ lock: true }), ewsClient: fakeClient, signal: SIGNAL }),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createEwsClient sync methods parse SyncFolderHierarchy / SyncFolderItems / BindToItems and map invalid sync state', async () => {
  const originalXhr = ews.XhrApi.prototype.xhr
  const requests = []
  const soapWrap = (bodyXml) => `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${bodyXml}</s:Body></s:Envelope>`
  ews.XhrApi.prototype.xhr = async (opt) => {
    const body = String(opt?.data ?? '')
    requests.push(body)
    if (body.includes('<m:GetFolder>')) {
      return {
        status: 200,
        getAllResponseHeaders: () => '',
        responseText: soapWrap(`
          <m:GetFolderResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:GetFolderResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>
                <m:Folders><t:Folder><t:FolderId Id="root-1"/></t:Folder></m:Folders>
              </m:GetFolderResponseMessage>
            </m:ResponseMessages>
          </m:GetFolderResponse>
        `),
      }
    }
    if (body.includes('<m:SyncFolderHierarchy>')) {
      return {
        status: 200,
        getAllResponseHeaders: () => '',
        responseText: soapWrap(`
          <m:SyncFolderHierarchyResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:SyncFolderHierarchyResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:SyncState>h-state-1</m:SyncState>
                <m:IncludesLastFolderInRange>true</m:IncludesLastFolderInRange>
                <m:Changes>
                  <t:Create><t:Folder><t:FolderId Id="f-inbox" ChangeKey="ckf1"/><t:ParentFolderId Id="root-1" ChangeKey="ckr"/><t:DisplayName>收件箱</t:DisplayName><t:FolderClass>IPF.Note</t:FolderClass><t:TotalCount>2</t:TotalCount><t:UnreadCount>1</t:UnreadCount></t:Folder></t:Create>
                  <t:Delete><t:FolderId Id="f-old" ChangeKey="ckf3"/></t:Delete>
                </m:Changes>
              </m:SyncFolderHierarchyResponseMessage>
            </m:ResponseMessages>
          </m:SyncFolderHierarchyResponse>
        `),
      }
    }
    if (body.includes('<m:SyncFolderItems>')) {
      if (body.includes('bad-state')) {
        return {
          status: 200,
          getAllResponseHeaders: () => '',
          responseText: soapWrap(`
            <m:SyncFolderItemsResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
              <m:ResponseMessages>
                <m:SyncFolderItemsResponseMessage ResponseClass="Error">
                  <m:MessageText>Invalid sync state</m:MessageText>
                  <m:ResponseCode>ErrorInvalidSyncStateData</m:ResponseCode>
                  <m:DescriptiveLinkKey>0</m:DescriptiveLinkKey>
                </m:SyncFolderItemsResponseMessage>
              </m:ResponseMessages>
            </m:SyncFolderItemsResponse>
          `),
        }
      }
      return {
        status: 200,
        getAllResponseHeaders: () => '',
        responseText: soapWrap(`
          <m:SyncFolderItemsResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:SyncFolderItemsResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:SyncState>i-state-1</m:SyncState>
                <m:IncludesLastItemInRange>false</m:IncludesLastItemInRange>
                <m:Changes>
                  <t:Create><t:Message><t:ItemId Id="m1" ChangeKey="ck1"/><t:ParentFolderId Id="f-inbox" ChangeKey="ckf1"/></t:Message></t:Create>
                  <t:Update><t:Message><t:ItemId Id="m2" ChangeKey="ck2"/></t:Message></t:Update>
                  <t:Delete><t:ItemId Id="m3" ChangeKey="ck3"/></t:Delete>
                  <t:ReadFlagChange><t:ItemId Id="m4" ChangeKey="ck4"/><t:IsRead>true</t:IsRead></t:ReadFlagChange>
                </m:Changes>
              </m:SyncFolderItemsResponseMessage>
            </m:ResponseMessages>
          </m:SyncFolderItemsResponse>
        `),
      }
    }
    if (body.includes('<m:GetItem>')) {
      return {
        status: 200,
        getAllResponseHeaders: () => '',
        responseText: soapWrap(`
          <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:GetItemResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:Items>
                  <t:Message>
                    <t:ItemId Id="m1" ChangeKey="ck1"/>
                    <t:ParentFolderId Id="f-inbox" ChangeKey="ckf1"/>
                    <t:Subject>认证项目进度</t:Subject>
                    <t:DateTimeReceived>2026-12-10T01:00:00Z</t:DateTimeReceived>
                    <t:IsRead>false</t:IsRead>
                    <t:Body BodyType="HTML">&lt;p&gt;正文 Widevine 认证&lt;/p&gt;</t:Body>
                    <t:InternetMessageId>&lt;m1@corp.com&gt;</t:InternetMessageId>
                    <t:ConversationId Id="conv-1"/>
                    <t:From><t:Mailbox><t:EmailAddress>alice@corp.com</t:EmailAddress></t:Mailbox></t:From>
                  </t:Message>
                </m:Items>
              </m:GetItemResponseMessage>
            </m:ResponseMessages>
          </m:GetItemResponse>
        `),
      }
    }
    throw new Error(`Unexpected SOAP request: ${body.slice(0, 120)}`)
  }
  try {
    const client = createEwsClient({
      serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
      email: 'me@corp.com',
      password: 'secret',
      retryDelaysMs: [1],
    })
    assert.equal(await client.getRootFolderId(), 'root-1')
    assert.deepEqual(await client.syncFolderHierarchy(null), {
      changes: [
        {
          type: 'create',
          folder: { id: 'f-inbox', parentId: 'root-1', name: '收件箱', folderClass: 'IPF.Note', unreadCount: 1, totalCount: 2 },
        },
        { type: 'delete', id: 'f-old' },
      ],
      syncState: 'h-state-1',
      moreChangesAvailable: false,
    })
    assert.deepEqual(await client.syncFolderItems('f-inbox', null), {
      changes: [
        { type: 'create', id: 'm1' },
        { type: 'update', id: 'm2' },
        { type: 'delete', id: 'm3' },
        { type: 'readFlag', id: 'm4', isRead: true },
      ],
      syncState: 'i-state-1',
      moreChangesAvailable: true,
    })
    const details = await client.getItemsDetails(['m1', 'm1'])
    assert.equal(details.length, 1)
    assert.equal(details[0].id, 'm1')
    assert.equal(details[0].subject, '认证项目进度')
    assert.equal(details[0].from, 'alice@corp.com')
    assert.equal(details[0].bodyHtml, '<p>正文 Widevine 认证</p>')
    assert.equal(details[0].parentFolderId, 'f-inbox')
    await client.syncFolderItems('f-inbox', 'i-state-1')
    const sy = requests.filter((r) => r.includes('<m:SyncFolderItems>'))
    assert.match(sy[0], /<m:MaxChangesReturned>512<\/m:MaxChangesReturned>/)
    assert.doesNotMatch(sy[0], /SyncState/)
    assert.match(sy[sy.length - 1], /i-state-1/)

    await assert.rejects(
      () => client.syncFolderItems('f-inbox', 'bad-state'),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001 && err.details?.reason === 'invalid_sync_state',
    )
  } finally {
    ews.XhrApi.prototype.xhr = originalXhr
  }
})

test('LocalIndexController runs single-flight background sync, records snapshot, and aborts on state change', async () => {
  const dir = await makeCreateDir()
  try {
    const statePath = join(dir, 'state.json')
    await writeState(statePath, {
      account: EWS_ACCOUNT,
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      localIndex: { enabled: true },
    })
    const readStateFn = async () => {
      return (await import('../../src/state.js')).readState(statePath)
    }
    const fakeClient = {
      async getRootFolderId() { return 'root' },
      async syncFolderHierarchy() {
        return {
          changes: [{ type: 'create', folder: folder('f-inbox', 'root', '收件箱') }],
          syncState: 'h1',
          moreChangesAvailable: false,
        }
      },
      async syncFolderItems() {
        return {
          changes: [{ type: 'create', id: 'm1' }],
          syncState: 'i1',
          moreChangesAvailable: false,
        }
      },
      async getItemsDetails(ids) {
        return ids.map((id) => detail(id, 'f-inbox', { subject: '本地索引邮件' }))
      },
    }
    const controller = createLocalIndexController({
      ctx: {},
      config: { requestTimeoutMs: 30000 },
      statePath,
      readStateFn,
      clientFactory: () => fakeClient,
      getPasswordFn: async () => 'secret',
    })
    try {
      const snapshotBefore = await controller.getSnapshot()
      assert.equal(snapshotBefore.enabled, true)
      assert.equal(snapshotBefore.running, false)
      assert.equal(snapshotBefore.initialSyncComplete, false)

      const first = controller.trigger({ trigger: 'manual' })
      assert.equal(first.triggered, true)
      const second = controller.trigger({ trigger: 'manual' })
      assert.equal(second.triggered, false)
      assert.equal(second.reason, 'already_running')
      const result = await first.promise
      assert.equal(result.outcome, 'ok')
      // Drain the queued follow-up run triggered by the second trigger.
      await controller.syncNow({ trigger: 'drain' })

      const snapshot = await controller.getSnapshot()
      assert.equal(snapshot.initialSyncComplete, true)
      assert.equal(snapshot.messageCount, 1)
      assert.ok(snapshot.lastSyncAt)
      assert.equal(snapshot.lastError, null)

      // Identity/state change during sync aborts the run without marking completion.
      const otherStatePath = join(dir, 'state-other.json')
      await writeState(otherStatePath, {
        account: { ...EWS_ACCOUNT, email: 'other@corp.com', username: 'other' },
        access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
        localIndex: { enabled: true },
      })
      let syncCalls = 0
      const slowClient = {
        async getRootFolderId() { return 'root' },
        async syncFolderHierarchy() {
          syncCalls += 1
          return { changes: [{ type: 'create', folder: folder('f-inbox', 'root', '收件箱') }], syncState: 'h1', moreChangesAvailable: false }
        },
        async syncFolderItems() { return { changes: [], syncState: 'i1', moreChangesAvailable: false } },
        async getItemsDetails() { return [] },
      }
      const abortingController = createLocalIndexController({
        ctx: {},
        config: { requestTimeoutMs: 30000 },
        statePath: otherStatePath,
        readStateFn: async () => {
          const { readState } = await import('../../src/state.js')
          const current = await readState(otherStatePath)
          if (syncCalls > 0) return { ...current, account: { ...current.account, email: 'switched@corp.com' } }
          return current
        },
        clientFactory: () => slowClient,
        getPasswordFn: async () => 'secret',
      })
      const abortRes = await abortingController.syncNow({ trigger: 'manual' })
      assert.equal(abortRes.outcome, 'stopped')
      abortingController.dispose()
    } finally {
      controller.dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Tools serve reads from a ready local index, enforce ACLs, fall back when unsynced, and trigger sync after writes', async () => {
  const dir = await makeCreateDir()
  try {
    const statePath = join(dir, 'state.json')
    const auditPath = join(dir, 'audit.jsonl')
    const baseState = {
      account: EWS_ACCOUNT,
      access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
      localIndex: { enabled: true },
    }
    await writeState(statePath, baseState)

    const folders = [
      folder('f-inbox', 'root', '收件箱'),
      folder('f-sent', 'root', '已发送'),
      folder('f-hr', 'root', '人事资料'),
    ]
    const store = await openLocalIndexStore({ statePath, account: EWS_ACCOUNT })
    for (const f of folders) store.upsertFolder(f)
    store.rebuildFolderPaths('root')
    store.upsertMessages([
      detail('m1', 'f-inbox', { subject: '认证项目 本地索引', bodyText: '本地正文', conversationId: 'conv-1' }),
      detail('m2', 'f-sent', { subject: 'RE: 认证项目', bodyText: 'Sent body', conversationId: 'conv-1', messageId: '<m2@corp.com>' }),
      detail('m3', 'f-hr', { subject: '机密', conversationId: 'conv-hr' }),
    ])
    store.setMeta('initial_sync_complete', '1')
    store.close()

    const liveCalls = []
    const fakeClient = {
      async findFolders() {
        liveCalls.push('findFolders')
        return { rootId: 'root', folders }
      },
      async findItems() {
        liveCalls.push('findItems')
        return {
          items: [detail('live-1', 'f-inbox', { subject: '来自实时 EWS' })],
          total: 1,
        }
      },
      async getItem(id) {
        liveCalls.push(`getItem:${id}`)
        if (id === 'live-1') return detail('live-1', 'f-inbox', { subject: '来自实时 EWS' })
        if (id === 'm1') return detail('m1', 'f-inbox', { subject: '认证项目 本地索引', conversationId: 'conv-1' })
        throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
      },
      async findConversationItems() {
        liveCalls.push('findConversationItems')
        return [detail('live-1', 'f-inbox')]
      },
      async markItem(id, payload) {
        liveCalls.push(`markItem:${id}:${payload.isRead}`)
        return { updated: true }
      },
      async moveItem() {
        liveCalls.push('moveItem')
        return { moved: true }
      },
    }
    const syncTriggers = []
    const localIndexController = {
      trigger(opts) { syncTriggers.push(opts?.trigger || 'auto') },
      triggerStale() { syncTriggers.push('stale') },
    }
    const tools = createExchangeTools({
      ctx: {},
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxAttachmentBytes: 25 * 1024 * 1024,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
        dataDir: dir,
      },
      statePath,
      auditPath,
      clientFactory: () => fakeClient,
      getPasswordFn: async () => 'secret',
      localIndexController,
    })
    const byName = new Map(tools.map((t) => [t.name, t]))
    const exec = { signal: SIGNAL }

    const search = await byName.get('exchange_search_emails').execute({ query: '认证项目' }, exec)
    assert.deepEqual(search.emails.map((e) => e.id), ['m1', 'm2'])
    assert.equal(liveCalls.includes('findItems'), false)
    assert.equal(syncTriggers.includes('stale'), true)

    await assert.rejects(
      () => byName.get('exchange_search_emails').execute({ folder: '人事资料' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )

    const read = await byName.get('exchange_read_email').execute({ email_id: 'm1', mark_as_read: true }, exec)
    assert.equal(read.subject, '认证项目 本地索引')
    assert.equal(read.is_read, true)
    assert.equal(liveCalls.includes('markItem:m1:true'), true)

    const thread = await byName.get('exchange_get_thread').execute({ email_id: 'm1' }, exec)
    assert.deepEqual(thread.emails.map((e) => e.id), ['m1', 'm2'])

    // Tighten ACL in state.json: query-time ACL rejects thread containing restricted member and filters search.
    await writeState(statePath, { ...baseState, access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false } })
    await assert.rejects(
      () => byName.get('exchange_get_thread').execute({ email_id: 'm1' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    const restrictedSearch = await byName.get('exchange_search_emails').execute({ query: '认证项目' }, exec)
    assert.deepEqual(restrictedSearch.emails.map((e) => e.id), ['m1'])

    // Write tool triggers an incremental sync.
    syncTriggers.length = 0
    await byName.get('exchange_mark_email').execute({ email_id: 'm1', is_read: true }, exec)
    assert.equal(syncTriggers.includes('after_write'), true)

    // Unsynced/missing message falls back to live EWS.
    const liveRead = await byName.get('exchange_read_email').execute({ email_id: 'live-1' }, exec)
    assert.equal(liveRead.subject, '来自实时 EWS')
    assert.equal(liveCalls.includes('getItem:live-1'), true)

    // Disabled local index keeps the regular live path even when a DB exists.
    await writeState(statePath, { ...baseState, localIndex: { enabled: false } })
    liveCalls.length = 0
    const liveSearch = await byName.get('exchange_search_emails').execute({ query: 'x' }, exec)
    assert.deepEqual(liveSearch.emails.map((e) => e.id), ['live-1'])
    assert.equal(liveCalls.includes('findItems'), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HTTP routes expose localIndex status, persist the toggle, and guard manual sync', async () => {
  const dir = await makeCreateDir()
  try {
    const statePath = join(dir, 'state.json')
    await writeState(statePath, {
      account: EWS_ACCOUNT,
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    })
    const routes = new Map()
    const ctx = {
      webServer: {
        register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
      },
      connection: { requestRejection() { return undefined } },
      credentials: {
        async readRecord() { return undefined },
        async describeRecord() { return { configured: false, writable: true } },
      },
      effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } },
    }
    const triggerCalls = []
    let snapshot = { enabled: false, supported: true, available: true, running: false, phase: 'idle', lastSyncAt: '', initialSyncComplete: false, messageCount: 0, folderCount: 0, lastError: null }
    const localIndexController = {
      trigger(opts) {
        triggerCalls.push(opts?.trigger || 'auto')
        return { triggered: true }
      },
      getSnapshot: async () => snapshot,
    }
    registerExchangeRoutes(ctx, {
      statePath,
      config: { maxSearchResults: 100, maxAttachmentMb: 25, maxBodyChars: 20000, requestTimeoutSeconds: 30, requestTimeoutMs: 30000, explicitPrefix: '@mail' },
      env: {},
      clientFactory: () => ({ async findFolders() { return { rootId: 'r', folders: [] } } }),
      localIndexController,
    })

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

    let { req, res } = mockReqRes({ method: 'GET' })
    await routes.get(ROUTE_PATHS.status).handler(req, res)
    assert.equal(res._read().json.ok, true)
    assert.deepEqual(res._read().json.localIndex, snapshot)

    assert.equal(routes.has(ROUTE_PATHS.indexStatus), true)
    assert.equal(routes.has(ROUTE_PATHS.indexSync), true)

    // Sync before enabling → 400.
    ;({ req, res } = mockReqRes({ method: 'POST', body: '{}' }))
    await routes.get(ROUTE_PATHS.indexSync).handler(req, res)
    assert.equal(res._read().statusCode, 400)

    // Enable via save → persists localIndex and triggers initial sync.
    ;({ req, res } = mockReqRes({ method: 'POST', body: JSON.stringify({ localIndex: { enabled: true } }) }))
    await routes.get(ROUTE_PATHS.save).handler(req, res)
    const saved = res._read()
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.json.state.localIndex.enabled, true)
    assert.equal(triggerCalls.includes('settings'), true)

    // Unrelated UI save preserves localIndex.
    ;({ req, res } = mockReqRes({ method: 'POST', body: JSON.stringify({ ui: { showSidebarEntry: false } }) }))
    await routes.get(ROUTE_PATHS.save).handler(req, res)
    assert.equal(res._read().json.state.localIndex.enabled, true)

    // Manual sync is accepted when enabled.
    snapshot = { ...snapshot, enabled: true }
    triggerCalls.length = 0
    ;({ req, res } = mockReqRes({ method: 'POST', body: '{}' }))
    await routes.get(ROUTE_PATHS.indexSync).handler(req, res)
    const started = res._read()
    assert.equal(started.statusCode, 202)
    assert.equal(started.json.accepted, true)
    assert.equal(triggerCalls.includes('manual'), true)

    // Emergency lock blocks manual sync with 403 PERM_001.
    await writeState(statePath, {
      account: EWS_ACCOUNT,
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: true },
      localIndex: { enabled: true },
    })
    ;({ req, res } = mockReqRes({ method: 'POST', body: '{}' }))
    await routes.get(ROUTE_PATHS.indexSync).handler(req, res)
    const locked = res._read()
    assert.equal(locked.statusCode, 403)
    assert.equal(locked.json.error, ERROR_CODES.PERM_001)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('client.js renders the Local Index (Preview) card and posts the toggle to /save', async () => {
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
      if (url === 'dsh-exchange/api/status') {
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              ok: true,
              account: EWS_ACCOUNT,
              access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
              ui: { showSidebarEntry: true, lastSeenVersion: '' },
              localIndex: {
                enabled: false,
                supported: true,
                available: true,
                running: false,
                phase: 'idle',
                lastSyncAt: '',
                initialSyncComplete: false,
                messageCount: 0,
                folderCount: 0,
                lastError: null,
              },
            })
          },
        }
      }
      if (url === 'dsh-exchange/api/save' && opts?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({ ok: true, state: { localIndex: { enabled: true } }, accessReset: false })
          },
        }
      }
      return { ok: false, status: 404, async text() { return '{}' } }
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
      return [states[i], (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v }]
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

  const slotRegistrations = []
  const registeredLocales = {}
  const mockCtx = {
    locale: {
      register(ns, dicts) { registeredLocales[ns] = dicts; return () => {} },
      bind(ns) { return (key) => registeredLocales[ns]?.en?.[key] ?? key },
    },
    slots: {
      inject(_name, cb) { cb(); return () => {} },
      register(opts, component) { slotRegistrations.push({ opts, component }); return () => {} },
    },
    inputTriggers: { registerSource() { return () => {} } },
    inject() { return () => {} },
    effect(fn) { fn(); return () => {} },
  }
  plugin.apply(mockCtx)
  const settingsReg = slotRegistrations.find((r) => r.opts.name === 'settings.section' && r.opts.id === 'dsh-exchange')
  assert.ok(settingsReg)
  const enDict = registeredLocales['dsh-exchange'].en
  const zhDict = registeredLocales['dsh-exchange'].zh
  assert.ok(enDict.sectionLocalIndex && zhDict.sectionLocalIndex)

  const renderPanel = () => {
    stateIdx = 0
    refIdx = 0
    return settingsReg.component({ t: (k) => zhDict[k] ?? k })
  }
  const findNode = (tree, pred) => {
    if (!tree || typeof tree !== 'object') return null
    if (pred(tree)) return tree
    if (Array.isArray(tree.children)) {
      for (const child of tree.children) {
        const hit = findNode(child, pred)
        if (hit) return hit
      }
    }
    return null
  }

  renderPanel()
  states[0] = false
  const tree = renderPanel()
  assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-local-index-card'))
  const toggleBtn = findNode(tree, (n) => n.props?.['data-testid'] === 'dsh-ex-local-index-toggle')
  assert.ok(toggleBtn)

  await toggleBtn.props.onClick()
  const saveCall = fetchCalls.find((c) => c.url === 'dsh-exchange/api/save')
  assert.ok(saveCall)
  assert.deepEqual(JSON.parse(saveCall.opts.body), { localIndex: { enabled: true } })
})
