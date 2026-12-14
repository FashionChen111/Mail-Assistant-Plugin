import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { OUTLOOK_BRIDGE_SCRIPT } from '../../src/outlook/bridge-script.js'
import { mapOutlookError } from '../../src/outlook/errors.js'
import { parseFramedResponse } from '../../src/outlook/runner.js'

function makeObjCString(str) {
  return { __v: String(str), isNil: () => false }
}

function makeOsaError(message, errorNumber) {
  const err = new Error(message)
  if (typeof errorNumber === 'number') err.errorNumber = errorNumber
  return err
}

function runBridge(req, fakeApp) {
  const reqJson = JSON.stringify(req)
  const sandbox = {
    Application(name) {
      assert.equal(name, 'Microsoft Outlook')
      return fakeApp
    },
    ObjC: {
      import() {},
      unwrap(v) {
        return v && Object.hasOwn(v, '__v') ? v.__v : v
      },
    },
    $: {
      NSUTF8StringEncoding: 4,
      NSProcessInfo: {
        get processInfo() {
          return {
            isNil: () => false,
            get environment() {
              return {
                isNil: () => false,
                objectForKey(k) {
                  return k === 'DSH_OUTLOOK_REQ_FILE'
                    ? makeObjCString('/virtual/req.json')
                    : { isNil: () => true }
                },
              }
            },
          }
        },
      },
      NSString: {
        stringWithContentsOfFileEncodingError() {
          return makeObjCString(reqJson)
        },
      },
    },
    JSON,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    TypeError,
    isNaN,
    isFinite,
  }

  const stdout = String(vm.runInNewContext(OUTLOOK_BRIDGE_SCRIPT, sandbox))
  const parsed = parseFramedResponse(stdout)
  assert.ok(parsed, `Bridge did not emit framed JSON: ${stdout}`)
  return parsed
}

function runBridgeMapped(req, fakeApp) {
  const parsed = runBridge(req, fakeApp)
  if (!parsed.ok) {
    throw mapOutlookError(parsed.error, { op: req.op })
  }
  return parsed.data
}

function assertNoLeak(parsed, mappedErr, forbiddenTokens) {
  const rawFrame = JSON.stringify(parsed)
  const mappedText = `${mappedErr?.message ?? ''}\n${JSON.stringify(mappedErr?.details ?? {})}`
  for (const token of forbiddenTokens) {
    assert.equal(rawFrame.includes(token), false, `Bridge frame leaked "${token}": ${rawFrame}`)
    assert.equal(mappedText.includes(token), false, `Mapped error leaked "${token}": ${mappedText}`)
  }
}

test('bindTargetAccount preserves -1743/-1708/-600/-1712 OSA errors with zero leakage instead of misreporting ACCOUNT_NOT_FOUND', () => {
  const secrets = ['alice@corp.example', '/Users/secret/mail', 'QA_CONFIDENTIAL_TOKEN']

  // 1. -1743 macOS automation permission denied via errorNumber + sensitive text
  const tccApp = {
    running: () => true,
    exchangeAccounts() {
      throw makeOsaError(
        'Not authorized to send Apple events to Microsoft Outlook for alice@corp.example /Users/secret/mail QA_CONFIDENTIAL_TOKEN',
        -1743,
      )
    },
  }
  const tccRaw = runBridge({ op: 'listFolders', accountEmail: 'alice@corp.example' }, tccApp)
  assert.equal(tccRaw.ok, false)
  const tccErr = mapOutlookError(tccRaw.error, { op: 'listFolders' })
  assert.equal(tccErr instanceof ExchangeError, true)
  assert.equal(tccErr.code, ERROR_CODES.PERM_001)
  assert.equal(tccErr.details.category, 'automation_permission')
  assert.equal(tccErr.details.osaCode, -1743)
  assertNoLeak(tccRaw, tccErr, secrets)

  // 2. -1708 New Outlook / event not handled (both via errorNumber and Error -1708 message)
  for (const errObj of [
    makeOsaError('Message not understood for alice@corp.example QA_CONFIDENTIAL_TOKEN', -1708),
    new Error('Error -1708: AppleEvent handler failed /Users/secret/mail QA_CONFIDENTIAL_TOKEN'),
  ]) {
    const newOutlookApp = {
      running: () => true,
      exchangeAccounts() {
        throw errObj
      },
    }
    const raw = runBridge({ op: 'listFolders', accountEmail: 'alice@corp.example' }, newOutlookApp)
    assert.equal(raw.ok, false)
    const mapped = mapOutlookError(raw.error, { op: 'listFolders' })
    assert.equal(mapped.code, ERROR_CODES.NET_001)
    assert.equal(mapped.details.category, 'unsupported_outlook_mode')
    assert.equal(mapped.details.osaCode, -1708)
    assertNoLeak(raw, mapped, secrets)
  }

  // 3. -600 (not running) & -1712 (timeout) on exchangeAccounts()
  const quitRaw = runBridge(
    { op: 'listFolders', accountEmail: 'alice@corp.example' },
    { running: () => true, exchangeAccounts() { throw makeOsaError('Application isn\'t running', -600) } },
  )
  const quitErr = mapOutlookError(quitRaw.error, { op: 'listFolders' })
  assert.equal(quitErr.code, ERROR_CODES.NET_001)
  assert.equal(quitErr.details.category, 'outlook_not_running')
  assert.equal(quitErr.details.osaCode, -600)

  const timeoutRaw = runBridge(
    { op: 'listFolders', accountEmail: 'alice@corp.example' },
    { running: () => true, exchangeAccounts() { throw makeOsaError('AppleEvent timed out', -1712) } },
  )
  const timeoutErr = mapOutlookError(timeoutRaw.error, { op: 'listFolders' })
  assert.equal(timeoutErr.code, ERROR_CODES.NET_001)
  assert.equal(timeoutErr.details.category, 'timeout')
  assert.equal(timeoutErr.details.osaCode, -1712)

  // 4. Fatal -1743 thrown when reading acc.emailAddress() is also preserved (not misreported as ACCOUNT_NOT_FOUND)
  const addrTccRaw = runBridge(
    { op: 'listFolders', accountEmail: 'alice@corp.example' },
    {
      running: () => true,
      exchangeAccounts: () => [{
        emailAddress() {
          throw makeOsaError('Not authorized to send Apple events for alice@corp.example', -1743)
        },
      }],
    },
  )
  const addrTccErr = mapOutlookError(addrTccRaw.error, { op: 'listFolders' })
  assert.equal(addrTccErr.code, ERROR_CODES.PERM_001)
  assert.equal(addrTccErr.details.osaCode, -1743)
  assertNoLeak(addrTccRaw, addrTccErr, ['alice@corp.example'])

  // 5. Genuine empty account list still reports ACCOUNT_NOT_FOUND (AUTH_001)
  assert.throws(
    () => runBridgeMapped(
      { op: 'listFolders', accountEmail: 'alice@corp.example' },
      { running: () => true, exchangeAccounts: () => [] },
    ),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001 && err.details.category === 'account_not_found',
  )
})

function buildMinimalFolderApp({ messages, whoseHandler, baseIdHandler }) {
  const stats = { whoseCalls: 0, baseIdCalls: 0 }

  function makeMsgObj(m) {
    return {
      id: () => m.id,
      class: () => m.className ?? 'incoming message',
      wasSent: () => {
        if ((m.className ?? 'incoming message') !== 'outgoing message') {
          throw new Error('Error -1728: no wasSent')
        }
        return Boolean(m.wasSent)
      },
      account: () => accObj,
      folder: () => inboxFolder,
      exchangeId: () => m.exchangeId ?? `EX-${m.id}`,
      isPartiallyDownloaded: () => Boolean(m.isPartiallyDownloaded),
      isRead: () => Boolean(m.isRead),
      todoFlag: () => 'not flagged',
      priority: () => m.priority ?? 'priority normal',
      hasHtml: () => false,
      subject: () => m.subject ?? '',
      plainTextContent: () => m.plainTextContent ?? '',
      content: () => '',
      headers: () => `Message-ID: <m-${m.id}@corp.example>\r\n`,
      sender: () => m.sender ?? { name: 'Sender', address: 'sender@corp.example' },
      toRecipients: () => [],
      ccRecipients: () => [],
      attachments: () => [],
      timeReceived: () => m.timeReceived ?? null,
      timeSent: () => m.timeSent ?? null,
      modificationDate: () => m.modificationDate ?? new Date('2026-12-10T00:00:00.000Z'),
      conversationId: () => null,
      threadId: () => null,
      localThreadGuid: () => '',
    }
  }

  function makeCollection(list, customIdFn) {
    const col = () => list.map(makeMsgObj)
    col.id = () => (customIdFn ? customIdFn(list) : list.map((m) => m.id))
    col.isPartiallyDownloaded = () => list.map((m) => Boolean(m.isPartiallyDownloaded))
    col.timeReceived = () => list.map((m) => m.timeReceived ?? null)
    col.timeSent = () => list.map((m) => m.timeSent ?? null)
    col.modificationDate = () => list.map((m) => m.modificationDate ?? new Date('2026-12-10T00:00:00.000Z'))
    col.isRead = () => list.map((m) => Boolean(m.isRead))
    col.priority = () => list.map((m) => m.priority ?? 'priority normal')
    col.subject = () => list.map((m) => m.subject ?? '')
    col.sender = () => list.map((m) => m.sender ?? { name: 'Sender', address: 'sender@corp.example' })
    col.byId = (id) => {
      const found = list.find((m) => m.id === Number(id))
      return found ? makeMsgObj(found) : null
    }
    col.whose = (clause) => {
      stats.whoseCalls += 1
      return whoseHandler(clause, list, makeCollection)
    }
    return col
  }

  const baseMessages = makeCollection(messages, (list) => {
    stats.baseIdCalls += 1
    return baseIdHandler ? baseIdHandler(list) : list.map((m) => m.id)
  })

  const inboxFolder = {
    id: () => 201,
    name: () => '收件箱',
    account: () => accObj,
    messages: baseMessages,
  }
  const draftsFolder = { id: () => 202, name: () => '草稿箱', account: () => accObj, messages: makeCollection([]) }
  const sentFolder = { id: () => 203, name: () => '已发送', account: () => accObj, messages: makeCollection([]) }
  const mailFolders = () => [inboxFolder, draftsFolder, sentFolder]
  mailFolders.byId = (id) => (Number(id) === 201 ? inboxFolder : null)

  const accObj = {
    id: () => 2,
    emailAddress: () => 'alice@corp.example',
    drafts: () => draftsFolder,
    sentItems: () => sentFolder,
    mailFolders,
  }

  return {
    stats,
    app: {
      running: () => true,
      exchangeAccounts: () => [accObj],
      mailFolders: { byId: mailFolders.byId },
      messages: baseMessages,
    },
  }
}

test('applyNarrowWhose falls back on lazy .id() probe errors, preserves filtering, distinguishes empty results, and never swallows fatal/enumeration errors', () => {
  const sampleMessages = [
    {
      id: 1,
      subject: 'Urgent Alpha',
      isRead: false,
      priority: 'priority high',
      isPartiallyDownloaded: false,
      timeReceived: new Date('2026-12-12T10:00:00.000Z'),
    },
    {
      id: 2,
      subject: 'Urgent Alpha (already read)',
      isRead: true,
      priority: 'priority high',
      isPartiallyDownloaded: false,
      timeReceived: new Date('2026-12-12T11:00:00.000Z'),
    },
    {
      id: 3,
      subject: 'Urgent Alpha (too old)',
      isRead: false,
      priority: 'priority high',
      isPartiallyDownloaded: false,
      timeReceived: new Date('2026-12-01T00:00:00.000Z'),
    },
    {
      id: 4,
      subject: 'Urgent Alpha (partial)',
      isRead: false,
      priority: 'priority high',
      isPartiallyDownloaded: true,
      timeReceived: new Date('2026-12-12T12:00:00.000Z'),
    },
    {
      id: 5,
      subject: 'Other Beta',
      isRead: false,
      priority: 'priority normal',
      isPartiallyDownloaded: false,
      timeReceived: new Date('2026-12-12T13:00:00.000Z'),
    },
  ]

  const filter = {
    subject: 'Alpha',
    unreadOnly: true,
    sinceMs: Date.parse('2026-12-10T00:00:00.000Z'),
    untilMs: Date.parse('2026-12-13T00:00:00.000Z'),
    limit: 20,
    includeSnippet: false,
  }

  // 1. Full whose fails lazily in .id() (-1700), scalar whose succeeds -> falls back to scalar and JS still filters date + partial!
  const scalarFallback = buildMinimalFolderApp({
    messages: sampleMessages,
    whoseHandler(clause, list, makeCollection) {
      if ('_and' in clause || 'isPartiallyDownloaded' in clause || 'timeReceived' in clause) {
        return makeCollection([], () => {
          throw makeOsaError('Error -1700: unsupported full whose predicate', -1700)
        })
      }
      const matched = list.filter(
        (m) => m.subject.toLowerCase().includes(String(clause.subject._contains).toLowerCase()) && m.isRead === clause.isRead,
      )
      return makeCollection(matched)
    },
  })
  const resScalar = runBridgeMapped(
    { op: 'findItems', accountEmail: 'alice@corp.example', folderLocalId: 201, filter },
    scalarFallback.app,
  )
  assert.deepEqual(resScalar.items.map((x) => x.messageLocalId), [1])
  assert.equal(scalarFallback.stats.whoseCalls, 2)
  assert.equal(scalarFallback.stats.baseIdCalls, 0)

  // 2. Both full and scalar whose fail lazily in .id() (-1700) -> falls back to base and ALL filters still apply (findItems & listFolderItemsPage)!
  const baseFallback = buildMinimalFolderApp({
    messages: sampleMessages,
    whoseHandler(_clause, _list, makeCollection) {
      return makeCollection([], () => {
        throw makeOsaError('Error -1700: whose unsupported', -1700)
      })
    },
  })
  const resBase = runBridgeMapped(
    { op: 'findItems', accountEmail: 'alice@corp.example', folderLocalId: 201, filter },
    baseFallback.app,
  )
  assert.deepEqual(resBase.items.map((x) => x.messageLocalId), [1])
  assert.equal(baseFallback.stats.baseIdCalls, 1)

  const pageFallback = buildMinimalFolderApp({
    messages: sampleMessages,
    whoseHandler(_clause, _list, makeCollection) {
      return makeCollection([], () => {
        throw makeOsaError('Error -10000: AppleEvent handler failed', -10000)
      })
    },
  })
  const resPage = runBridgeMapped(
    {
      op: 'listFolderItemsPage',
      accountEmail: 'alice@corp.example',
      folderLocalId: 201,
      offset: 0,
      pageSize: 10,
      sinceMs: Date.parse('2026-12-10T00:00:00.000Z'),
    },
    pageFallback.app,
  )
  // Excludes id=3 (too old) and id=4 (partially downloaded)
  assert.deepEqual(resPage.items.map((x) => x.messageLocalId), [5, 2, 1])
  assert.equal(pageFallback.stats.baseIdCalls, 1)

  // 3. Normal empty whose result ([]) returns 0 items WITHOUT falling back to base.id()
  const normalEmpty = buildMinimalFolderApp({
    messages: sampleMessages,
    whoseHandler(_clause, _list, makeCollection) {
      return makeCollection([], () => [])
    },
  })
  const resEmpty = runBridgeMapped(
    { op: 'findItems', accountEmail: 'alice@corp.example', folderLocalId: 201, filter },
    normalEmpty.app,
  )
  assert.deepEqual(resEmpty, { items: [], total: 0 })
  assert.equal(normalEmpty.stats.whoseCalls, 1)
  assert.equal(normalEmpty.stats.baseIdCalls, 0)

  // 4. Fatal -1743 or -1708 during .id() probe is NEVER swallowed and NEVER falls back to base
  for (const [osaCode, expectedCode, expectedCategory] of [
    [-1743, ERROR_CODES.PERM_001, 'automation_permission'],
    [-1708, ERROR_CODES.NET_001, 'unsupported_outlook_mode'],
  ]) {
    const fatalProbe = buildMinimalFolderApp({
      messages: sampleMessages,
      whoseHandler(_clause, _list, makeCollection) {
        return makeCollection([], () => {
          throw makeOsaError(`Fatal OSA failure QA_SECRET_SUBJ (${osaCode})`, osaCode)
        })
      },
    })
    const raw = runBridge(
      { op: 'findItems', accountEmail: 'alice@corp.example', folderLocalId: 201, filter },
      fatalProbe.app,
    )
    assert.equal(raw.ok, false)
    const mapped = mapOutlookError(raw.error, { op: 'findItems' })
    assert.equal(mapped.code, expectedCode)
    assert.equal(mapped.details.category, expectedCategory)
    assert.equal(mapped.details.osaCode, osaCode)
    assertNoLeak(raw, mapped, ['QA_SECRET_SUBJ'])
    assert.equal(fatalProbe.stats.whoseCalls, 1)
    assert.equal(fatalProbe.stats.baseIdCalls, 0)
  }

  // 5. Enumeration failure on base.id() throws error instead of silently reporting 0 messages
  const enumFail = buildMinimalFolderApp({
    messages: sampleMessages,
    whoseHandler(_clause, _list, makeCollection) {
      return makeCollection([], () => {
        throw makeOsaError('Error -1700: whose unsupported', -1700)
      })
    },
    baseIdHandler() {
      throw makeOsaError('Cannot enumerate folder QA_SECRET_FOLDER (-10000)', -10000)
    },
  })
  const rawEnumFail = runBridge(
    { op: 'findItems', accountEmail: 'alice@corp.example', folderLocalId: 201, filter },
    enumFail.app,
  )
  assert.equal(rawEnumFail.ok, false)
  const mappedEnumFail = mapOutlookError(rawEnumFail.error, { op: 'findItems' })
  assert.equal(mappedEnumFail.code, ERROR_CODES.NET_001)
  assert.equal(mappedEnumFail.details.osaCode, -10000)
  assertNoLeak(rawEnumFail, mappedEnumFail, ['QA_SECRET_FOLDER'])

  // 6. base.id() returning non-array (null) also fails closed instead of misreporting 0 messages
  const nullEnum = buildMinimalFolderApp({
    messages: sampleMessages,
    whoseHandler(_clause, _list, makeCollection) {
      return makeCollection([], () => {
        throw makeOsaError('Error -1700: whose unsupported', -1700)
      })
    },
    baseIdHandler: () => null,
  })
  assert.throws(
    () => runBridgeMapped(
      { op: 'findItems', accountEmail: 'alice@corp.example', folderLocalId: 201, filter },
      nullEnum.app,
    ),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
  )
})

function buildMarkApp({
  folderId = 201,
  className = 'incoming message',
  wasSent = false,
  isReadInitial = false,
  readReceiptRequested = () => false,
  sendReadReceiptGetter,
  sendReadReceiptSetter,
}) {
  const state = {
    isRead: isReadInitial,
    todoFlag: 'not flagged',
    priority: 'priority normal',
    categories: [],
    sendReadReceipt: true,
    ops: [],
  }
  const categoriesStore = []
  const makeCatProxy = (rec) => ({ __kind: 'category', __rec: rec, name: () => rec.name })

  const inboxFolder = { id: () => 201, account: () => accObj, messages: { byId: (id) => (folderId === 201 && Number(id) === 1001 ? msgProxy : null) } }
  const draftsFolder = { id: () => 202, account: () => accObj, messages: { byId: (id) => (folderId === 202 && Number(id) === 1001 ? msgProxy : null) } }
  const sentFolder = { id: () => 203, account: () => accObj, messages: { byId: (id) => (folderId === 203 && Number(id) === 1001 ? msgProxy : null) } }
  const foldersById = { 201: inboxFolder, 202: draftsFolder, 203: sentFolder }
  const mailFolders = () => [inboxFolder, draftsFolder, sentFolder]
  mailFolders.byId = (id) => foldersById[Number(id)] ?? null

  const accObj = {
    id: () => 2,
    emailAddress: () => 'alice@corp.example',
    drafts: () => draftsFolder,
    mailFolders,
  }

  const baseMsg = {
    id: () => 1001,
    class: () => (typeof className === 'function' ? className() : className),
    wasSent: () => {
      if (typeof wasSent === 'function') return wasSent()
      if (className !== 'outgoing message') throw new Error('Error -1728: no wasSent')
      return wasSent
    },
    account: () => accObj,
    folder: () => foldersById[folderId],
    exchangeId: () => 'EX-1001',
    isRead: () => state.isRead,
    isReadReceiptRequested: readReceiptRequested,
    priority: () => state.priority,
    categories: () => state.categories.map(makeCatProxy),
  }
  if (sendReadReceiptGetter) {
    baseMsg.sendReadReceipt = () => sendReadReceiptGetter(state)
  }

  const msgProxy = new Proxy(baseMsg, {
    set(target, prop, value) {
      if (prop === 'sendReadReceipt') {
        state.ops.push(`set:sendReadReceipt=${value}`)
        if (sendReadReceiptSetter) {
          return sendReadReceiptSetter(value, state)
        }
        state.sendReadReceipt = Boolean(value)
        return true
      }
      if (prop === 'isRead') {
        state.ops.push(`set:isRead=${value}`)
        state.isRead = Boolean(value)
        return true
      }
      if (prop === 'todoFlag') {
        state.ops.push(`set:todoFlag=${value}`)
        state.todoFlag = String(value)
        return true
      }
      if (prop === 'priority') {
        state.ops.push(`set:priority=${value}`)
        state.priority = String(value)
        return true
      }
      if (prop === 'categories') {
        state.ops.push(`set:categories=${Array.isArray(value) ? value.map((c) => c.__rec?.name ?? c.name?.()).join(',') : ''}`)
        state.categories = Array.isArray(value) ? value.map((c) => c.__rec ?? { name: String(c) }) : []
        return true
      }
      target[prop] = value
      return true
    },
  })

  const categoriesCollection = () => categoriesStore.map(makeCatProxy)
  categoriesCollection.push = (spec) => {
    const rec = { name: String(spec?.__props?.name ?? '') }
    categoriesStore.push(rec)
    return makeCatProxy(rec)
  }

  return {
    state,
    app: {
      running: () => true,
      exchangeAccounts: () => [accObj],
      mailFolders: { byId: mailFolders.byId },
      messages: { byId: (id) => (Number(id) === 1001 ? msgProxy : null) },
      categories: categoriesCollection,
      Category: (props) => ({ __kind: 'category_spec', __props: { ...props } }),
    },
  }
}

test('handleMarkItem never marks read when disabling requested read receipt fails or receipt state is unidentifiable on non-drafts, while allowing verified unsent drafts', () => {
  const baseReq = {
    op: 'markItem',
    accountEmail: 'alice@corp.example',
    folderLocalId: 201,
    messageLocalId: 1001,
    allowedFolderLocalIds: [201, 202, 203],
  }

  // 1. Requested read receipt + sendReadReceipt=false throws -> MUST abort, must NOT set isRead, todoFlag, priority, or categories
  const failSet = buildMarkApp({
    readReceiptRequested: () => true,
    sendReadReceiptSetter() {
      throw makeOsaError('Error -10003: property sendReadReceipt is not modifiable', -10003)
    },
  })
  assert.throws(
    () => runBridgeMapped({ ...baseReq, isRead: true, isFlagged: true, importance: 'high', categories: ['Urgent'] }, failSet.app),
    (err) => err instanceof ExchangeError,
  )
  assert.equal(failSet.state.isRead, false)
  assert.equal(failSet.state.todoFlag, 'not flagged')
  assert.equal(failSet.state.priority, 'priority normal')
  assert.deepEqual(failSet.state.categories, [])

  // 2. Requested read receipt + setter silently fails (readback still true) -> MUST abort without marking read
  const stickyReceipt = buildMarkApp({
    readReceiptRequested: () => true,
    sendReadReceiptSetter() {
      // Simulates Outlook ignoring the write without throwing
      return true
    },
    sendReadReceiptGetter: () => true,
  })
  assert.throws(
    () => runBridgeMapped({ ...baseReq, isRead: true }, stickyReceipt.app),
    (err) =>
      err instanceof ExchangeError &&
      err.code === ERROR_CODES.PERM_001 &&
      err.details.reason === 'read_receipt_guard_failed' &&
      /未标记/.test(err.message) &&
      /已读/.test(err.message),
  )
  assert.equal(stickyReceipt.state.isRead, false)

  // 2b. Requested read receipt + setter succeeds without throwing, but readback is undefined -> MUST abort without marking read
  const unreadableReceipt = buildMarkApp({
    readReceiptRequested: () => true,
    sendReadReceiptSetter() {
      return true
    },
    // No sendReadReceiptGetter -> propVal reads back as undefined
  })
  const rawUnreadable = runBridge({ ...baseReq, isRead: true, isFlagged: true }, unreadableReceipt.app)
  assert.equal(rawUnreadable.ok, false)
  assert.equal(rawUnreadable.error.code, 'READ_RECEIPT_GUARD_FAILED')
  const mappedUnreadable = mapOutlookError(rawUnreadable.error, { op: 'markItem' })
  assert.equal(mappedUnreadable instanceof ExchangeError, true)
  assert.equal(mappedUnreadable.code, ERROR_CODES.PERM_001)
  assert.equal(mappedUnreadable.details.reason, 'read_receipt_guard_failed')
  assert.match(mappedUnreadable.message, /已读回执/)
  assert.match(mappedUnreadable.message, /未标记/)
  assert.equal(unreadableReceipt.state.isRead, false)
  assert.equal(unreadableReceipt.state.todoFlag, 'not flagged')

  // 2c. Direct mapOutlookError zero-leakage check for READ_RECEIPT_GUARD_FAILED
  const mappedLeaky = mapOutlookError(
    {
      code: 'READ_RECEIPT_GUARD_FAILED',
      reason: 'QA_SECRET_REASON /Users/secret/mail',
      message: 'Failed on alice@corp.example QA_SECRET_BODY (-10003)',
    },
    { op: 'markItem' },
  )
  assert.equal(mappedLeaky.code, ERROR_CODES.PERM_001)
  assert.equal(mappedLeaky.details.reason, 'read_receipt_guard_failed')
  assert.match(mappedLeaky.message, /未标记/)
  assertNoLeak({ ok: false }, mappedLeaky, ['QA_SECRET_REASON', 'QA_SECRET_BODY', '/Users/secret/mail', 'alice@corp.example'])

  // 3. Requested read receipt + sendReadReceipt=false succeeds AND readback confirms false -> marks read AFTER disabling
  const confirmedDisable = buildMarkApp({
    readReceiptRequested: () => true,
    sendReadReceiptGetter: (s) => s.sendReadReceipt,
  })
  const okRes = runBridgeMapped({ ...baseReq, isRead: true, isFlagged: true }, confirmedDisable.app)
  assert.deepEqual(okRes, { updated: true })
  assert.equal(confirmedDisable.state.sendReadReceipt, false)
  assert.equal(confirmedDisable.state.isRead, true)
  assert.equal(confirmedDisable.state.todoFlag, 'not completed')
  assert.deepEqual(confirmedDisable.state.ops.slice(0, 2), ['set:sendReadReceipt=false', 'set:isRead=true'])

  // 4. Unidentifiable read receipt (throws -1728 or returns null) on incoming message -> fails closed, does NOT mark read
  for (const probe of [
    () => { throw makeOsaError('Error -1728: missing property isReadReceiptRequested', -1728) },
    () => null,
  ]) {
    const incomingUnknown = buildMarkApp({
      folderId: 201,
      className: 'incoming message',
      readReceiptRequested: probe,
    })
    assert.throws(
      () => runBridgeMapped({ ...baseReq, isRead: true }, incomingUnknown.app),
      (err) => err instanceof ExchangeError,
    )
    assert.equal(incomingUnknown.state.isRead, false)
  }

  // 5. Unidentifiable read receipt on sent outgoing message (wasSent=true) or unknown-class item in Drafts -> fails closed!
  const sentUnknown = buildMarkApp({
    folderId: 203,
    className: 'outgoing message',
    wasSent: true,
    readReceiptRequested: () => { throw makeOsaError('Error -1728: no property', -1728) },
  })
  assert.throws(
    () => runBridgeMapped({ ...baseReq, folderLocalId: 203, isRead: true }, sentUnknown.app),
    (err) => err instanceof ExchangeError,
  )
  assert.equal(sentUnknown.state.isRead, false)

  const mysteryInDrafts = buildMarkApp({
    folderId: 202,
    className: () => { throw new Error('Error -1728: unknown class') },
    readReceiptRequested: () => { throw makeOsaError('Error -1728: no property', -1728) },
  })
  assert.throws(
    () => runBridgeMapped({ ...baseReq, folderLocalId: 202, isRead: true }, mysteryInDrafts.app),
    (err) => err instanceof ExchangeError,
  )
  assert.equal(mysteryInDrafts.state.isRead, false)

  // 6. Verified unsent draft in Drafts folder without isReadReceiptRequested (-1728 or null) -> allowed!
  for (const probe of [
    () => { throw makeOsaError('Error -1728: draft has no isReadReceiptRequested', -1728) },
    () => null,
  ]) {
    const unsentDraft = buildMarkApp({
      folderId: 202,
      className: 'outgoing message',
      wasSent: false,
      readReceiptRequested: probe,
    })
    const draftRes = runBridgeMapped({ ...baseReq, folderLocalId: 202, isRead: true }, unsentDraft.app)
    assert.deepEqual(draftRes, { updated: true })
    assert.equal(unsentDraft.state.isRead, true)
  }

  // 7. Fatal -1743 while checking isReadReceiptRequested on a draft still propagates PERM_001 with zero leakage
  const draftTcc = buildMarkApp({
    folderId: 202,
    className: 'outgoing message',
    wasSent: false,
    readReceiptRequested: () => { throw makeOsaError('Not authorized QA_DRAFT_SECRET (-1743)', -1743) },
  })
  const rawDraftTcc = runBridge({ ...baseReq, folderLocalId: 202, isRead: true }, draftTcc.app)
  assert.equal(rawDraftTcc.ok, false)
  const mappedDraftTcc = mapOutlookError(rawDraftTcc.error, { op: 'markItem' })
  assert.equal(mappedDraftTcc.code, ERROR_CODES.PERM_001)
  assert.equal(mappedDraftTcc.details.osaCode, -1743)
  assertNoLeak(rawDraftTcc, mappedDraftTcc, ['QA_DRAFT_SECRET'])
  assert.equal(draftTcc.state.isRead, false)

  // 8. Marking unread (isRead=false) or flagging only does NOT require read-receipt check
  const markUnread = buildMarkApp({
    isReadInitial: true,
    readReceiptRequested: () => { throw new Error('Error -1728: unavailable') },
  })
  assert.deepEqual(runBridgeMapped({ ...baseReq, isRead: false, isFlagged: true }, markUnread.app), { updated: true })
  assert.equal(markUnread.state.isRead, false)
  assert.equal(markUnread.state.todoFlag, 'not completed')
})
