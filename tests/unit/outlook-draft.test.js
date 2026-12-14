import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { OUTLOOK_BRIDGE_SCRIPT } from '../../src/outlook/bridge-script.js'
import { createOutlookClient } from '../../src/outlook/client.js'
import { mapOutlookError } from '../../src/outlook/errors.js'
import { encodeMessageId, parseMessageId } from '../../src/outlook/ids.js'
import { RESULT_START_MARKER, RESULT_END_MARKER } from '../../src/outlook/runner.js'
import { saveDraft, replyDraft, updateDraft, deleteDraft } from '../../src/ews/draft.js'

const SDEF_PATH = '/Applications/Microsoft Outlook.app/Contents/Resources/Outlook.sdef'

function assertNoLeak(err, forbiddenTokens) {
  const blob = `${err?.message ?? ''}\n${JSON.stringify(err?.details ?? {})}`
  for (const tok of forbiddenTokens) {
    assert.equal(
      blob.includes(tok),
      false,
      `Expected error not to leak "${tok}", got: ${blob}`,
    )
  }
}

/**
 * Offline JXA fake Outlook focused on draft creation/recovery, function proxies,
 * multi-account isolation, replyTo behavior, and folder ACL enforcement.
 * Runs the real OUTLOOK_BRIDGE_SCRIPT inside node:vm without touching real Outlook.
 */
function createDraftFakeOutlook({
  accounts = null,
  defaultAccountId = 1,
  useFunctionProxies = false,
  pushBehavior = 'normal', // 'normal' | 'return_count' | 'return_count_stale_spec' | 'throw_10000_after_persist' | 'throw_10000_no_persist' | 'throw_10000_two_matching' | 'throw_10000_wrong_subject' | 'throw_10000_wrong_account' | 'throw_10000_already_sent' | 'throw_10000_incoming' | 'throw_10000_has_recipient' | 'throw_10000_plus_unrelated' | 'throw_1743' | 'throw_600' | 'throw_1708' | 'throw_1712' | 'throw_128' | 'throw_unknown_after_persist' | 'return_preexisting_id'
  draftsIdSnapshotThrows = false,
  byIdMissesNewDrafts = false,
  recipientPushError = null,
  recipientPushFailAt = 0,
  replyUseDefaultAccount = false,
  replyAccountAssignIgnored = false,
  replyInitialFolderId = undefined,
  replyMoveBehavior = 'normal', // 'normal' | 'undefined_keep_id' | 'undefined_stale_new_id' | 'undefined_stale_no_new_draft' | 'undefined_stale_two_matching' | 'undefined_stale_wrong_conversation' | 'undefined_stale_subject_only' | 'undefined_stale_wrong_quote' | 'undefined_stale_wrong_account' | 'undefined_stale_already_sent' | 'undefined_stale_incoming' | 'undefined_stale_plus_unrelated'
  replyMoveFails = false,
  replyMoveLeavesWrongFolder = false,
  replyThrows = null,
  replyOverrideThrows = null,
  saveAssignWrongAccountInitially = false,
  saveAccountAssignIgnored = false,
  saveMoveFails = false,
  reportedDraftClassName = null,
} = {}) {
  let nextLocalId = 60000
  let recipientPushCount = 0
  const metrics = {
    pushCalls: 0,
    replyToCalls: 0,
    replyToLastOpts: null,
    moveCalls: 0,
    deleteCalls: 0,
    headersWriteAttempts: 0,
    forbiddenSendCalls: 0,
    forbiddenPermanentDeleteCalls: 0,
    saveWithoutFileAttempts: 0,
    defaultAccountAccesses: 0,
  }

  const baseAccounts = accounts ?? [
    {
      id: 1,
      name: 'Personal Exchange',
      email: 'personal@example.test',
      rootFolderId: 100,
      specialFolders: { inbox: 101, drafts: 102, sentItems: 103, deletedItems: 104 },
      folders: [
        { id: 101, parentId: 100, name: '收件箱' },
        { id: 102, parentId: 100, name: '草稿箱' },
        { id: 103, parentId: 100, name: '已发送' },
        { id: 104, parentId: 100, name: '已删除项目' },
      ],
      messages: [],
    },
    {
      id: 2,
      name: 'Work Exchange',
      email: 'work@example.test',
      rootFolderId: 200,
      specialFolders: { inbox: 201, drafts: 202, sentItems: 203, deletedItems: 204 },
      folders: [
        { id: 201, parentId: 200, name: '收件箱' },
        { id: 202, parentId: 200, name: '草稿箱' },
        { id: 203, parentId: 200, name: '已发送' },
        { id: 204, parentId: 200, name: '已删除项目' },
        { id: 207, parentId: 200, name: '人事资料' },
      ],
      messages: [
        {
          id: 2001,
          folderId: 201,
          className: 'incoming message',
          wasSent: false,
          exchangeId: 'EX-INBOX-2001',
          subject: 'Original Thread Subject',
          plainTextContent: 'Please check this.',
          content: '<html><body><p>Please check this.</p></body></html>',
          hasHtml: true,
          headers: 'Message-ID: <orig-2001@example.test>\r\nReferences: <root-2000@example.test>\r\n',
          sender: { name: 'Sender', address: 'sender@partner.test' },
          toRecipients: [{ name: 'Work', address: 'work@example.test' }, { name: 'Peer', address: 'peer@example.test' }],
          ccRecipients: [{ name: 'Lead', address: 'lead@example.test' }],
          timeReceived: '2026-12-12T10:00:00.000Z',
        },
        {
          id: 2002,
          folderId: 202,
          className: 'outgoing message',
          wasSent: false,
          exchangeId: 'EX-OLD-DRAFT-2002',
          subject: 'Existing Same Subject',
          plainTextContent: 'Old body',
          content: '<div>Old body</div>',
          hasHtml: true,
          sender: { name: 'Work', address: 'work@example.test' },
          toRecipients: [],
          ccRecipients: [],
          bccRecipients: [],
          modificationDate: '2026-12-10T09:00:00.000Z',
        },
      ],
    },
  ]

  const allAccounts = baseAccounts.map((acc) => ({ ...acc }))
  const foldersById = new Map()
  const messagesById = new Map()

  for (const acc of allAccounts) {
    for (const f of acc.folders ?? []) {
      foldersById.set(f.id, { ...f, accountId: f.accountId ?? acc.id, messages: [] })
    }
  }
  for (const acc of allAccounts) {
    for (const m of acc.messages ?? []) {
      const rec = {
        className: m.className ?? 'incoming message',
        wasSent: Boolean(m.wasSent),
        isPartiallyDownloaded: Boolean(m.isPartiallyDownloaded),
        isRead: Boolean(m.isRead),
        isReadReceiptRequested: false,
        sendReadReceipt: false,
        todoFlag: 'not flagged',
        priority: 'priority normal',
        hasHtml: m.hasHtml ?? Boolean(m.content),
        subject: m.subject ?? '',
        plainTextContent: m.plainTextContent ?? '',
        content: m.content ?? '',
        headers: m.headers ?? '',
        source: m.source ?? '',
        exchangeId: m.exchangeId ?? '',
        conversationId: m.conversationId ?? null,
        threadId: m.threadId ?? null,
        localThreadGuid: m.localThreadGuid ?? '',
        sender: m.sender ?? { name: '', address: '' },
        toRecipients: (m.toRecipients ?? []).map((r) => ({ ...r })),
        ccRecipients: (m.ccRecipients ?? []).map((r) => ({ ...r })),
        bccRecipients: (m.bccRecipients ?? []).map((r) => ({ ...r })),
        attachments: (m.attachments ?? []).map((a) => ({ ...a })),
        timeReceived: m.timeReceived ? new Date(m.timeReceived) : null,
        timeSent: m.timeSent ? new Date(m.timeSent) : null,
        modificationDate: m.modificationDate ? new Date(m.modificationDate) : new Date('2026-12-12T00:00:00.000Z'),
        accountId: m.accountId ?? acc.id,
        folderId: m.folderId,
        id: m.id,
        __isNewDraft: false,
      }
      messagesById.set(rec.id, rec)
      foldersById.get(rec.folderId)?.messages.push(rec)
    }
  }

  function addMessageRecord(partial) {
    const id = partial.id ?? ++nextLocalId
    const rec = {
      className: partial.className ?? 'outgoing message',
      wasSent: Boolean(partial.wasSent),
      isPartiallyDownloaded: false,
      isRead: true,
      isReadReceiptRequested: false,
      sendReadReceipt: false,
      todoFlag: 'not flagged',
      priority: 'priority normal',
      hasHtml: true,
      subject: String(partial.subject ?? ''),
      plainTextContent: String(partial.plainTextContent ?? ''),
      content: String(partial.content ?? ''),
      headers: String(partial.headers ?? ''),
      source: '',
      exchangeId: String(partial.exchangeId ?? ''),
      conversationId: partial.conversationId ?? null,
      threadId: partial.threadId ?? null,
      localThreadGuid: partial.localThreadGuid ?? '',
      sender: partial.sender ?? { name: '', address: '' },
      toRecipients: (partial.toRecipients ?? []).map((r) => ({ ...r })),
      ccRecipients: (partial.ccRecipients ?? []).map((r) => ({ ...r })),
      bccRecipients: (partial.bccRecipients ?? []).map((r) => ({ ...r })),
      attachments: (partial.attachments ?? []).map((a) => ({ ...a })),
      timeReceived: partial.timeReceived ?? null,
      timeSent: partial.timeSent ?? null,
      modificationDate: new Date('2026-12-13T05:00:00.000Z'),
      accountId: partial.accountId,
      folderId: partial.folderId,
      id,
      __isNewDraft: Boolean(partial.__isNewDraft),
    }
    messagesById.set(id, rec)
    foldersById.get(rec.folderId)?.messages.push(rec)
    return rec
  }

  function moveMessageRecord(msgId, newFolderId) {
    const rec = messagesById.get(msgId)
    const oldFolder = foldersById.get(rec.folderId)
    const newFolder = foldersById.get(newFolderId)
    if (oldFolder) {
      const idx = oldFolder.messages.indexOf(rec)
      if (idx >= 0) oldFolder.messages.splice(idx, 1)
    }
    rec.folderId = newFolderId
    if (newFolder) newFolder.messages.push(rec)
  }

  function makeOsaError(message, errorNumber) {
    const err = new Error(message)
    if (typeof errorNumber === 'number') err.errorNumber = errorNumber
    return err
  }

  function wrapMaybeFunctionProxy(obj) {
    if (!useFunctionProxies) return obj
    const fn = function jxaObjectSpecifier() {
      return wrapped
    }
    const wrapped = new Proxy(fn, {
      get(_t, prop) {
        if (prop in obj) return obj[prop]
        return undefined
      },
      set(_t, prop, value) {
        obj[prop] = value
        return true
      },
    })
    return wrapped
  }

  function makeRecipientProxy(rec, listRef) {
    return {
      __kind: 'recipient',
      __rec: rec,
      __list: listRef,
      emailAddress: () => ({ name: rec.name ?? '', address: rec.address ?? '' }),
    }
  }

  function makeRecipientCollection(msgRec, fieldName) {
    const fn = () => {
      if (msgRec.__staleAfterMove) {
        throw makeOsaError(`Can't get recipients of outgoing message id ${msgRec.id}.`, -1728)
      }
      return msgRec[fieldName].map((r) => makeRecipientProxy(r, msgRec[fieldName]))
    }
    fn.push = (spec) => {
      if (msgRec.__staleAfterMove) {
        throw makeOsaError(`Can't add recipient to outgoing message id ${msgRec.id}.`, -1728)
      }
      recipientPushCount += 1
      if (recipientPushError && recipientPushCount > recipientPushFailAt) {
        throw recipientPushError
      }
      const addr = spec?.__props?.emailAddress ?? spec?.emailAddress ?? {}
      msgRec[fieldName].push({
        name: String(addr.name ?? ''),
        address: String(addr.address ?? ''),
      })
      return msgRec[fieldName].length
    }
    return fn
  }

  function makeAttachmentProxy(attRec, listRef) {
    return {
      __kind: 'attachment',
      __rec: attRec,
      __list: listRef,
      name: () => attRec.name,
      contentType: () => attRec.contentType ?? 'application/octet-stream',
      fileSize: () => attRec.fileSize ?? 0,
    }
  }

  function makeAttachmentCollection(msgRec) {
    const fn = () => {
      assertAliveCheck(msgRec)
      return msgRec.attachments.map((a) => makeAttachmentProxy(a, msgRec.attachments))
    }
    fn.push = (spec) => {
      assertAliveCheck(msgRec)
      const fileArg = spec?.__props?.file
      const filePath = typeof fileArg === 'string' ? fileArg : String(fileArg?.toString?.() ?? '')
      let fileSize = 0
      try {
        fileSize = statSync(filePath).size
      } catch {}
      const rec = {
        name: basename(filePath) || 'file.bin',
        contentType: 'application/octet-stream',
        fileSize,
        filePath,
      }
      msgRec.attachments.push(rec)
      return makeAttachmentProxy(rec, msgRec.attachments)
    }
    return fn
  }

  function assertAliveCheck(msgRec) {
    if (msgRec.__staleAfterMove) {
      throw makeOsaError(`Can't get outgoing message id ${msgRec.id}.`, -1728)
    }
  }

  function makeMessageProxy(msgRec) {
    const assertAlive = () => assertAliveCheck(msgRec)
    const base = {
      __kind: 'message',
      __rec: msgRec,
      id: () => { assertAlive(); return msgRec.id },
      class: () => {
        assertAlive()
        return msgRec.__isNewDraft && reportedDraftClassName !== null ? reportedDraftClassName : msgRec.className
      },
      wasSent: () => {
        assertAlive()
        if (msgRec.className !== 'outgoing message' && msgRec.className !== 'outgoingMessage') {
          throw makeOsaError('Can\'t get was sent of incoming message', -1728)
        }
        return Boolean(msgRec.wasSent)
      },
      account: () => { assertAlive(); return makeAccountProxy(allAccounts.find((a) => a.id === msgRec.accountId)) },
      folder: () => {
        assertAlive()
        const f = foldersById.get(msgRec.folderId)
        return f ? makeFolderProxy(f) : null
      },
      exchangeId: () => { assertAlive(); return msgRec.exchangeId },
      isPartiallyDownloaded: () => { assertAlive(); return Boolean(msgRec.isPartiallyDownloaded) },
      isRead: () => { assertAlive(); return Boolean(msgRec.isRead) },
      isReadReceiptRequested: () => { assertAlive(); return false },
      todoFlag: () => { assertAlive(); return msgRec.todoFlag },
      priority: () => { assertAlive(); return msgRec.priority },
      hasHtml: () => { assertAlive(); return Boolean(msgRec.hasHtml) },
      subject: () => { assertAlive(); return msgRec.subject },
      plainTextContent: () => { assertAlive(); return msgRec.plainTextContent },
      content: () => { assertAlive(); return msgRec.content },
      headers: () => { assertAlive(); return msgRec.headers },
      source: () => { assertAlive(); return msgRec.source },
      conversationId: () => { assertAlive(); return msgRec.conversationId },
      threadId: () => { assertAlive(); return msgRec.threadId },
      localThreadGuid: () => { assertAlive(); return msgRec.localThreadGuid },
      sender: () => { assertAlive(); return msgRec.sender ? { ...msgRec.sender } : null },
      toRecipients: makeRecipientCollection(msgRec, 'toRecipients'),
      ccRecipients: makeRecipientCollection(msgRec, 'ccRecipients'),
      bccRecipients: makeRecipientCollection(msgRec, 'bccRecipients'),
      attachments: makeAttachmentCollection(msgRec),
      timeReceived: () => { assertAlive(); return msgRec.timeReceived },
      timeSent: () => { assertAlive(); return msgRec.timeSent },
      modificationDate: () => { assertAlive(); return msgRec.modificationDate },
      save() {
        metrics.saveWithoutFileAttempts += 1
        throw makeOsaError('Missing required file parameter', -1701)
      },
      send() {
        metrics.forbiddenSendCalls += 1
        throw new Error('FORBIDDEN: send must never be called')
      },
      permanentlyDelete() {
        metrics.forbiddenPermanentDeleteCalls += 1
        throw new Error('FORBIDDEN: permanentlyDelete must never be called')
      },
    }

    const proxy = new Proxy(base, {
      set(target, prop, value) {
        if (prop === 'headers') {
          metrics.headersWriteAttempts += 1
          throw makeOsaError('Can\'t set headers (read-only property)', -10006)
        }
        if (prop === 'subject') {
          if (replyOverrideThrows && msgRec.__isReplyDraft) throw replyOverrideThrows
          msgRec.subject = String(value ?? '')
          return true
        }
        if (prop === 'content') {
          if (replyOverrideThrows && msgRec.__isReplyDraft && replyOverrideThrows.__stage === 'content') {
            throw replyOverrideThrows
          }
          msgRec.content = String(value ?? '')
          msgRec.hasHtml = true
          return true
        }
        if (prop === 'plainTextContent') { msgRec.plainTextContent = String(value ?? ''); return true }
        if (prop === 'account') {
          if (msgRec.__isReplyDraft && replyAccountAssignIgnored) return true
          if (!msgRec.__isReplyDraft && saveAccountAssignIgnored) return true
          const nextAccId = value?.__rec?.id ?? value?.id?.()
          if (nextAccId !== undefined) msgRec.accountId = nextAccId
          return true
        }
        target[prop] = value
        return true
      },
    })

    return wrapMaybeFunctionProxy(proxy)
  }

  function makeMessageCollection(getListFn, { isDraftsCollection = false } = {}) {
    const fn = () => {
      if (isDraftsCollection && draftsIdSnapshotThrows) {
        throw makeOsaError('Drafts folder enumeration failed', -10000)
      }
      return getListFn().map(makeMessageProxy)
    }
    fn.id = () => {
      if (isDraftsCollection && draftsIdSnapshotThrows) {
        throw makeOsaError('Drafts id batch read failed', -10000)
      }
      return getListFn().map((m) => m.id)
    }
    fn.byId = (localId) => {
      const found = getListFn().find((m) => m.id === Number(localId))
      if (!found || (isDraftsCollection && byIdMissesNewDrafts && found.__isNewDraft)) {
        const missing = () => { throw makeOsaError(`Can't get message id ${localId}`, -1728) }
        missing.id = () => { throw makeOsaError(`Can't get message id ${localId}`, -1728) }
        return missing
      }
      const proxy = makeMessageProxy(found)
      const callable = () => proxy
      return new Proxy(callable, {
        get(_t, prop) { return proxy[prop] },
        set(_t, prop, val) { proxy[prop] = val; return true },
      })
    }
    return fn
  }

  function makeFolderProxy(folderRec) {
    const isDrafts = allAccounts.some((a) => a.specialFolders?.drafts === folderRec.id)
    const obj = {
      __kind: 'folder',
      __rec: folderRec,
      id: () => folderRec.id,
      name: () => folderRec.name,
      account: () => makeAccountProxy(allAccounts.find((a) => a.id === folderRec.accountId)),
      container: () => {
        if (folderRec.parentId === null || folderRec.parentId === undefined) return null
        const parent = foldersById.get(folderRec.parentId)
        return parent ? makeFolderProxy(parent) : { id: () => folderRec.parentId }
      },
      mailFolders: () => [...foldersById.values()]
        .filter((f) => f.parentId === folderRec.id)
        .map(makeFolderProxy),
      messages: makeMessageCollection(() => folderRec.messages, { isDraftsCollection: isDrafts }),
    }
    return wrapMaybeFunctionProxy(obj)
  }

  function makeAccountProxy(accRec) {
    if (!accRec) return null
    const special = (key) => {
      const fid = accRec.specialFolders?.[key]
      if (fid === null || fid === undefined) return null
      const f = foldersById.get(fid)
      return f ? makeFolderProxy(f) : null
    }
    const mailFoldersFn = () => [...foldersById.values()]
      .filter((f) => f.accountId === accRec.id && (f.parentId === accRec.rootFolderId || f.parentId === null))
      .map(makeFolderProxy)
    mailFoldersFn.byId = (localId) => {
      const f = foldersById.get(Number(localId))
      if (!f || f.accountId !== accRec.id) {
        return { id: () => { throw makeOsaError(`Can't get mail folder ${localId}`, -1728) } }
      }
      return makeFolderProxy(f)
    }
    const obj = {
      __kind: 'account',
      __rec: accRec,
      id: () => accRec.id,
      name: () => accRec.name ?? accRec.email,
      emailAddress: () => accRec.email,
      rootFolder: () => (accRec.rootFolderId != null ? {
        id: () => accRec.rootFolderId,
        mailFolders: () => [...foldersById.values()]
          .filter((f) => f.accountId === accRec.id && f.parentId === accRec.rootFolderId)
          .map(makeFolderProxy),
      } : null),
      inbox: () => special('inbox'),
      drafts: () => special('drafts'),
      sentItems: () => special('sentItems'),
      deletedItems: () => special('deletedItems'),
      junkMail: () => special('junkMail'),
      outbox: () => special('outbox'),
      mailFolders: mailFoldersFn,
    }
    return wrapMaybeFunctionProxy(obj)
  }

  function makeOutlookApp() {
    const outgoingMessages = () => [...messagesById.values()]
      .filter((m) => m.className === 'outgoing message')
      .map(makeMessageProxy)

    outgoingMessages.push = (spec) => {
      metrics.pushCalls += 1
      const props = spec?.__props ?? {}
      const reqAccId = props.account?.__rec?.id ?? props.account?.id?.() ?? defaultAccountId
      const targetAccId = saveAssignWrongAccountInitially ? defaultAccountId : reqAccId
      const targetAcc = allAccounts.find((a) => a.id === targetAccId)
      const draftsId = targetAcc?.specialFolders?.drafts

      const persistOne = (overrides = {}) => addMessageRecord({
        accountId: overrides.accountId ?? targetAccId,
        folderId: overrides.folderId ?? draftsId,
        className: overrides.className ?? 'outgoing message',
        wasSent: overrides.wasSent ?? false,
        subject: overrides.subject ?? String(props.subject ?? ''),
        content: overrides.content ?? String(props.content ?? ''),
        sender: { name: targetAcc?.name ?? '', address: targetAcc?.email ?? '' },
        toRecipients: overrides.toRecipients ?? [],
        __isNewDraft: true,
      })

      switch (pushBehavior) {
        case 'throw_1743':
          throw makeOsaError('Not authorized to send Apple events to Microsoft Outlook.', -1743)
        case 'throw_600':
          throw makeOsaError('Application isn\'t running.', -600)
        case 'throw_1708':
          throw makeOsaError('Microsoft Outlook got an error: doesn\'t understand the make message.', -1708)
        case 'throw_1712':
          throw makeOsaError('AppleEvent timed out.', -1712)
        case 'throw_128':
          throw makeOsaError('User canceled.', -128)
        case 'throw_10000_no_persist':
          throw makeOsaError(`Error: AppleEvent handler failed for "${props.subject}"`, -10000)
        case 'throw_10000_after_persist':
          persistOne()
          throw makeOsaError(`Error: AppleEvent handler failed for "${props.subject}"`, -10000)
        case 'throw_10000_two_matching':
          persistOne()
          persistOne()
          throw makeOsaError('AppleEvent handler failed.', -10000)
        case 'throw_10000_wrong_subject':
          persistOne({ subject: 'Completely Different Synced Subject' })
          throw makeOsaError('AppleEvent handler failed.', -10000)
        case 'throw_10000_wrong_account':
          persistOne({ accountId: 1, folderId: draftsId })
          throw makeOsaError('AppleEvent handler failed.', -10000)
        case 'throw_10000_already_sent':
          persistOne({ wasSent: true })
          throw makeOsaError('AppleEvent handler failed.', -10000)
        case 'throw_10000_incoming':
          persistOne({ className: 'incoming message', wasSent: false })
          throw makeOsaError('AppleEvent handler failed.', -10000)
        case 'throw_10000_has_recipient':
          persistOne({ toRecipients: [{ name: 'Preexisting', address: 'already@example.test' }] })
          throw makeOsaError('AppleEvent handler failed.', -10000)
        case 'throw_10000_plus_unrelated':
          persistOne({ subject: 'Unrelated Synced Draft', toRecipients: [{ name: 'Other', address: 'other@example.test' }] })
          persistOne()
          throw makeOsaError('AppleEvent handler failed.', -10000)
        case 'throw_unknown_after_persist':
          persistOne()
          throw makeOsaError(`Unexpected internal failure for secret ${props.subject}`, -2700)
        case 'return_preexisting_id': {
          const oldRec = messagesById.get(2002)
          return makeMessageProxy(oldRec)
        }
        case 'return_count': {
          const rec = persistOne()
          const liveProxy = makeMessageProxy(rec)
          if (spec && (typeof spec === 'object' || typeof spec === 'function')) {
            spec.__boundProxy = liveProxy
          }
          return messagesById.size
        }
        case 'return_count_stale_spec': {
          persistOne()
          // Neither return value nor spec exposes id()
          return messagesById.size
        }
        case 'normal':
        default: {
          const rec = persistOne()
          const liveProxy = makeMessageProxy(rec)
          if (spec && (typeof spec === 'object' || typeof spec === 'function')) {
            spec.__boundProxy = liveProxy
          }
          return liveProxy
        }
      }
    }

    const appMailFolders = () => [...foldersById.values()].map(makeFolderProxy)
    appMailFolders.byId = (localId) => {
      const f = foldersById.get(Number(localId))
      if (!f) return { id: () => { throw makeOsaError(`Can't get mail folder ${localId}`, -1728) } }
      return makeFolderProxy(f)
    }

    return {
      running: () => true,
      exchangeAccounts: () => allAccounts.map(makeAccountProxy),
      defaultAccount: () => {
        metrics.defaultAccountAccesses += 1
        throw new Error('FORBIDDEN: defaultAccount must never be accessed')
      },
      inbox: () => { metrics.defaultAccountAccesses += 1; throw new Error('FORBIDDEN') },
      drafts: () => { metrics.defaultAccountAccesses += 1; throw new Error('FORBIDDEN') },
      deletedItems: () => { metrics.defaultAccountAccesses += 1; throw new Error('FORBIDDEN') },
      mailFolders: appMailFolders,
      messages: makeMessageCollection(() => [...messagesById.values()]),
      outgoingMessages,
      OutgoingMessage: (props) => {
        const specObj = { __kind: 'outgoing_spec', __props: { ...props }, __boundProxy: null }
        if (!useFunctionProxies) {
          return new Proxy(specObj, {
            get(target, prop) {
              if (target.__boundProxy && prop in target.__boundProxy) {
                return target.__boundProxy[prop]
              }
              return target[prop]
            },
            set(target, prop, val) {
              if (target.__boundProxy && prop !== '__boundProxy') {
                target.__boundProxy[prop] = val
                return true
              }
              target[prop] = val
              return true
            },
          })
        }
        const fnSpec = function jxaOutgoingSpec() {
          return specObj.__boundProxy || fnSpec
        }
        return new Proxy(fnSpec, {
          get(_t, prop) {
            if (specObj.__boundProxy && prop in specObj.__boundProxy) {
              return specObj.__boundProxy[prop]
            }
            return specObj[prop]
          },
          set(_t, prop, val) {
            if (specObj.__boundProxy && prop !== '__boundProxy') {
              specObj.__boundProxy[prop] = val
              return true
            }
            specObj[prop] = val
            return true
          },
        })
      },
      ToRecipient: (props) => ({ __kind: 'to_spec', __props: { ...props } }),
      CcRecipient: (props) => ({ __kind: 'cc_spec', __props: { ...props } }),
      BccRecipient: (props) => ({ __kind: 'bcc_spec', __props: { ...props } }),
      Attachment: (props) => ({ __kind: 'attachment_spec', __props: { ...props } }),
      replyTo(origProxy, opts = {}) {
        metrics.replyToCalls += 1
        metrics.replyToLastOpts = { ...opts }
        if (replyThrows) throw replyThrows
        const origRec = origProxy?.__rec ?? messagesById.get(origProxy?.id?.())
        if (!origRec) throw makeOsaError('missing original message', -1728)
        const assignedAccId = replyUseDefaultAccount ? defaultAccountId : origRec.accountId
        const assignedAcc = allAccounts.find((a) => a.id === assignedAccId)
        const draftsId = assignedAcc?.specialFolders?.drafts
        const replyAll = Boolean(opts.replyToAll)
        const subj = /^re:/i.test(origRec.subject) ? origRec.subject : `RE: ${origRec.subject}`
        const initialFolderId = replyInitialFolderId !== undefined ? replyInitialFolderId : draftsId
        const rec = addMessageRecord({
          accountId: assignedAccId,
          folderId: initialFolderId,
          className: 'outgoing message',
          wasSent: false,
          subject: subj,
          content: `<html><body><div class="quote">${origRec.content}</div></body></html>`,
          conversationId: origRec.conversationId ?? null,
          threadId: origRec.threadId ?? null,
          localThreadGuid: origRec.localThreadGuid ?? '',
          sender: { name: assignedAcc?.name ?? '', address: assignedAcc?.email ?? '' },
          toRecipients: origRec.sender?.address ? [{ ...origRec.sender }] : [],
          ccRecipients: replyAll
            ? [
                ...origRec.toRecipients.filter((r) => r.address.toLowerCase() !== (assignedAcc?.email ?? '').toLowerCase()),
                ...origRec.ccRecipients,
              ]
            : [],
          __isNewDraft: true,
        })
        rec.__isReplyDraft = true
        return makeMessageProxy(rec)
      },
      forward(origProxy, opts = {}) {
        metrics.forwardCalls = (metrics.forwardCalls || 0) + 1
        const origRec = origProxy?.__rec ?? messagesById.get(origProxy?.id?.())
        if (!origRec) throw makeOsaError('missing original message', -1728)
        const assignedAccId = replyUseDefaultAccount ? defaultAccountId : origRec.accountId
        const assignedAcc = allAccounts.find((a) => a.id === assignedAccId)
        const draftsId = assignedAcc?.specialFolders?.drafts
        const subj = /^fw(?:d)?:/i.test(origRec.subject) ? origRec.subject : `FW: ${origRec.subject}`
        const initialFolderId = replyInitialFolderId !== undefined ? replyInitialFolderId : draftsId
        const rec = addMessageRecord({
          accountId: assignedAccId,
          folderId: initialFolderId,
          className: 'outgoing message',
          wasSent: false,
          subject: subj,
          content: `<html><body><div class="forward-quote">${origRec.content}</div></body></html>`,
          conversationId: origRec.conversationId ?? null,
          threadId: origRec.threadId ?? null,
          localThreadGuid: origRec.localThreadGuid ?? '',
          sender: { name: assignedAcc?.name ?? '', address: assignedAcc?.email ?? '' },
          toRecipients: [],
          ccRecipients: [],
          bccRecipients: [],
          attachments: (origRec.attachments ?? []).map((a) => ({ ...a })),
          __isNewDraft: true,
        })
        rec.__isReplyDraft = true
        return makeMessageProxy(rec)
      },
      move(msgProxy, opts = {}) {
        metrics.moveCalls += 1
        const msgRec = msgProxy?.__rec ?? messagesById.get(msgProxy?.id?.())
        const targetFolderRec = opts?.to?.__rec ?? foldersById.get(opts?.to?.id?.())
        if (!msgRec || !targetFolderRec) throw makeOsaError('invalid move', -1728)
        if (msgRec.__isReplyDraft && replyMoveFails) {
          throw makeOsaError('Move failed on reply draft', -10000)
        }
        if (!msgRec.__isReplyDraft && saveMoveFails) {
          throw makeOsaError('Move failed on saved draft', -10000)
        }
        if (msgRec.__isReplyDraft && replyMoveLeavesWrongFolder) {
          return makeMessageProxy(msgRec)
        }
        if (msgRec.__isReplyDraft && replyMoveBehavior === 'undefined_keep_id') {
          moveMessageRecord(msgRec.id, targetFolderRec.id)
          return undefined
        }
        if (msgRec.__isReplyDraft && replyMoveBehavior.startsWith('undefined_stale_')) {
          const oldFolder = foldersById.get(msgRec.folderId)
          if (oldFolder) {
            const idx = oldFolder.messages.indexOf(msgRec)
            if (idx >= 0) oldFolder.messages.splice(idx, 1)
          }
          messagesById.delete(msgRec.id)
          msgRec.__staleAfterMove = true

          const createMovedCopy = (overrides = {}) => {
            const copy = addMessageRecord({
              accountId: overrides.accountId ?? targetFolderRec.accountId,
              folderId: overrides.folderId ?? targetFolderRec.id,
              className: overrides.className ?? 'outgoingMessage',
              wasSent: overrides.wasSent ?? false,
              exchangeId: overrides.exchangeId ?? '',
              subject: overrides.subject ?? msgRec.subject,
              content: overrides.content ?? msgRec.content,
              plainTextContent: overrides.plainTextContent ?? msgRec.plainTextContent,
              conversationId: 'conversationId' in overrides ? overrides.conversationId : msgRec.conversationId,
              threadId: 'threadId' in overrides ? overrides.threadId : null,
              localThreadGuid: 'localThreadGuid' in overrides ? overrides.localThreadGuid : '',
              sender: msgRec.sender ? { ...msgRec.sender } : { name: '', address: '' },
              toRecipients: overrides.toRecipients ?? msgRec.toRecipients,
              ccRecipients: overrides.ccRecipients ?? msgRec.ccRecipients,
              bccRecipients: overrides.bccRecipients ?? msgRec.bccRecipients,
              __isNewDraft: true,
            })
            copy.__isReplyDraft = true
            return copy
          }

          switch (replyMoveBehavior) {
            case 'undefined_stale_new_id':
              createMovedCopy()
              break
            case 'undefined_stale_no_new_draft':
              break
            case 'undefined_stale_two_matching':
              createMovedCopy()
              createMovedCopy()
              break
            case 'undefined_stale_wrong_conversation':
              createMovedCopy({ conversationId: (msgRec.conversationId ?? 700) + 999 })
              break
            case 'undefined_stale_subject_only':
              createMovedCopy({
                conversationId: null,
                content: '<html><body><p>Completely unrelated draft body</p></body></html>',
                toRecipients: [{ name: 'Other', address: 'other@partner.test' }],
              })
              break
            case 'undefined_stale_wrong_quote':
              createMovedCopy({ content: '<html><body><p>Different body in same thread</p></body></html>' })
              break
            case 'undefined_stale_wrong_account':
              createMovedCopy({ accountId: 1 })
              break
            case 'undefined_stale_already_sent':
              createMovedCopy({ wasSent: true })
              break
            case 'undefined_stale_incoming':
              createMovedCopy({ className: 'incoming message', wasSent: false })
              break
            case 'undefined_stale_plus_unrelated':
              createMovedCopy({
                conversationId: (msgRec.conversationId ?? 700) + 123,
                content: '<html><body><p>Unrelated concurrent draft</p></body></html>',
                toRecipients: [{ name: 'Unrelated', address: 'unrelated@partner.test' }],
              })
              createMovedCopy()
              break
            default:
              createMovedCopy()
              break
          }
          return undefined
        }
        moveMessageRecord(msgRec.id, targetFolderRec.id)
        return makeMessageProxy(msgRec)
      },
      delete(obj) {
        metrics.deleteCalls += 1
        if (obj?.__kind === 'recipient' || obj?.__kind === 'attachment') {
          const idx = obj.__list.indexOf(obj.__rec)
          if (idx >= 0) obj.__list.splice(idx, 1)
          return
        }
        throw new Error('FORBIDDEN: delete must only be called on recipients or attachments, never messages')
      },
      send() {
        metrics.forbiddenSendCalls += 1
        throw new Error('FORBIDDEN: send must never be called')
      },
      permanentlyDelete() {
        metrics.forbiddenPermanentDeleteCalls += 1
        throw new Error('FORBIDDEN: permanentlyDelete must never be called')
      },
    }
  }

  function createVmRunner() {
    let invokeCount = 0
    const invokedOps = []
    return {
      get invokeCount() { return invokeCount },
      invokedOps,
      async invoke(payload, opts = {}) {
        invokeCount += 1
        invokedOps.push(payload?.op)
        const signal = opts.signal
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        }
        const tempDir = await mkdtemp(join(tmpdir(), 'dsh-outlook-draft-vm-'))
        try {
          await chmod(tempDir, 0o700)
          const reqPath = join(tempDir, 'request.json')
          await writeFile(reqPath, JSON.stringify(payload), { mode: 0o600 })
          const envMap = { DSH_OUTLOOK_REQ_FILE: reqPath }
          const sandbox = {
            Application(name) {
              assert.equal(name, 'Microsoft Outlook')
              return makeOutlookApp()
            },
            Path(p) {
              return { __kind: 'Path', toString() { return String(p) } }
            },
            ObjC: {
              import() {},
              unwrap(v) { return v },
            },
            $: {
              NSUTF8StringEncoding: 4,
              NSProcessInfo: {
                processInfo: {
                  environment: {
                    objectForKey(k) { return envMap[k] ?? null },
                  },
                },
              },
              NSString: {
                stringWithContentsOfFileEncodingError(p) {
                  return readFileSync(p, 'utf8')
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
            Set,
            Map,
            Error,
            TypeError,
            parseInt,
            parseFloat,
            isNaN,
            isFinite,
          }
          const stdout = String(vm.runInNewContext(OUTLOOK_BRIDGE_SCRIPT, sandbox))
          const startIdx = stdout.lastIndexOf(RESULT_START_MARKER)
          const endIdx = stdout.indexOf(RESULT_END_MARKER, startIdx + RESULT_START_MARKER.length)
          assert.ok(startIdx !== -1 && endIdx !== -1, `Bridge script did not emit framed response: ${stdout}`)
          const parsed = JSON.parse(stdout.slice(startIdx + RESULT_START_MARKER.length, endIdx).trim())
          if (!parsed.ok) {
            throw mapOutlookError(parsed.error, { op: payload?.op })
          }
          return { data: parsed.data }
        } finally {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {})
        }
      },
    }
  }

  return { metrics, foldersById, messagesById, allAccounts, createVmRunner }
}

test('saveDraft recovers uniquely persisted draft when outgoingMessages.push throws -10000, attaches recipients on real object, and preserves same-subject old drafts', async () => {
  for (const useFunctionProxies of [false, true]) {
    for (const byIdMissesNewDrafts of [false, true]) {
      const env = createDraftFakeOutlook({
        useFunctionProxies,
        byIdMissesNewDrafts,
        pushBehavior: 'throw_10000_after_persist',
      })
      const runner = env.createVmRunner()
      const client = createOutlookClient({
        email: 'work@example.test',
        access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
        runner,
      })

      const saved = await client.saveDraft({
        subject: 'Existing Same Subject', // Intentionally collides with pre-existing old draft id=2002!
        bodyText: 'New draft body',
        to: ['Alice <alice@partner.test>'],
        cc: ['cc@partner.test'],
        bcc: ['bcc@partner.test'],
      })

      assert.equal(env.metrics.pushCalls, 1, 'must NEVER retry push automatically')
      assert.equal(env.metrics.forbiddenSendCalls, 0)
      assert.equal(env.metrics.saveWithoutFileAttempts, 0)
      assert.equal(env.metrics.defaultAccountAccesses, 0)

      const parsed = parseMessageId(saved.draftId)
      assert.equal(parsed.accountId, 2)
      assert.equal(parsed.folderLocalId, 202)
      assert.notEqual(parsed.messageLocalId, 2002, 'must NEVER select or mutate pre-existing same-subject draft')

      const newRec = env.messagesById.get(parsed.messageLocalId)
      assert.ok(newRec)
      assert.equal(newRec.accountId, 2)
      assert.equal(newRec.folderId, 202)
      assert.equal(newRec.subject, 'Existing Same Subject')
      assert.deepEqual(newRec.toRecipients, [{ name: 'Alice', address: 'alice@partner.test' }])
      assert.deepEqual(newRec.ccRecipients, [{ name: '', address: 'cc@partner.test' }])
      assert.deepEqual(newRec.bccRecipients, [{ name: '', address: 'bcc@partner.test' }])

      // Pre-existing old draft with identical subject must remain untouched!
      const oldRec = env.messagesById.get(2002)
      assert.deepEqual(oldRec.toRecipients, [])
      assert.deepEqual(oldRec.ccRecipients, [])
      assert.deepEqual(oldRec.bccRecipients, [])
      assert.equal(oldRec.content, '<div>Old body</div>')
    }
  }
})

test('saveDraft handles JXA function proxies and numeric push returns, validating ownership before adding recipients', async () => {
  // 1. push returns JXA function proxy directly
  {
    const env = createDraftFakeOutlook({ useFunctionProxies: true, pushBehavior: 'normal' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'blacklist', folders: ['人事资料'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    const res = await client.saveDraft({
      subject: 'Function Proxy Direct',
      bodyText: 'Body text',
      to: ['one@partner.test'],
    })
    const parsed = parseMessageId(res.draftId)
    assert.equal(parsed.accountId, 2)
    assert.equal(parsed.folderLocalId, 202)
    assert.deepEqual(env.messagesById.get(parsed.messageLocalId).toRecipients.map((r) => r.address), ['one@partner.test'])
  }

  // 2. push returns numeric length while draftSpec is a JXA function proxy
  {
    const env = createDraftFakeOutlook({ useFunctionProxies: true, pushBehavior: 'return_count' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'blacklist', folders: [], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    const res = await client.saveDraft({
      subject: 'Numeric Return Spec Proxy',
      bodyText: 'Body text',
      to: ['two@partner.test'],
    })
    const parsed = parseMessageId(res.draftId)
    assert.equal(parsed.accountId, 2)
    assert.equal(parsed.folderLocalId, 202)
    assert.deepEqual(env.messagesById.get(parsed.messageLocalId).toRecipients.map((r) => r.address), ['two@partner.test'])
  }

  // 3. push returns numeric length and spec exposes no id() -> recovers unique new draft from Drafts diff
  {
    const env = createDraftFakeOutlook({ useFunctionProxies: true, pushBehavior: 'return_count_stale_spec' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'blacklist', folders: [], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    const res = await client.saveDraft({
      subject: 'Numeric Return Diff Fallback',
      bodyText: 'Body text',
      to: ['three@partner.test'],
    })
    const parsed = parseMessageId(res.draftId)
    assert.equal(parsed.accountId, 2)
    assert.equal(parsed.folderLocalId, 202)
    assert.deepEqual(env.messagesById.get(parsed.messageLocalId).toRecipients.map((r) => r.address), ['three@partner.test'])
  }

  // 4. push succeeds but returns a PRE-EXISTING draft ID -> must fail closed and NOT overwrite old draft!
  {
    const env = createDraftFakeOutlook({ useFunctionProxies: true, pushBehavior: 'return_preexisting_id' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'blacklist', folders: [], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({
        subject: 'Existing Same Subject',
        bodyText: 'Must not touch old draft',
        to: ['victim@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /不要|切勿.*重试/)
        assertNoLeak(err, ['Existing Same Subject', 'victim@partner.test', 'Must not touch'])
        return true
      },
    )
    assert.deepEqual(env.messagesById.get(2002).toRecipients, [])
  }

  // 5. push initially lands in wrong account (defaultAccount), rebinds & moves, and fails if rebind doesn't stick
  {
    const envSticky = createDraftFakeOutlook({
      pushBehavior: 'normal',
      saveAssignWrongAccountInitially: true,
      saveAccountAssignIgnored: true,
    })
    const clientSticky = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'blacklist', folders: [], emergencyLock: false },
      runner: envSticky.createVmRunner(),
    })
    await assert.rejects(
      () => clientSticky.saveDraft({
        subject: 'Account Mismatch Secret',
        bodyText: 'Secret body',
        to: ['secret@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_partial')
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /切勿直接重试|不要直接重试/)
        assertNoLeak(err, ['Account Mismatch Secret', 'Secret body', 'secret@partner.test'])
        return true
      },
    )
  }
})

test('saveDraft refuses ambiguous, unverified, mid-way failed, or non-recoverable errors with actionable Chinese check-Drafts warning and zero leaks', async () => {
  // 1. -10000 with 0 new drafts (even with identical-subject old draft 2002) -> fails safely, old draft untouched!
  {
    const env = createDraftFakeOutlook({ pushBehavior: 'throw_10000_no_persist' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({
        subject: 'Existing Same Subject',
        bodyText: 'TOP_SECRET_BODY_1',
        to: ['alice@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.osaCode, -10000)
        assert.equal(err.details.category, 'draft_create_failed')
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /切勿直接重试|不要直接重试/)
        assertNoLeak(err, ['Existing Same Subject', 'TOP_SECRET_BODY_1', 'alice@partner.test'])
        return true
      },
    )
    assert.equal(env.metrics.pushCalls, 1)
    assert.deepEqual(env.messagesById.get(2002).toRecipients, [])
  }

  // 2. -10000 with 2 matching new drafts -> AMBIGUOUS, neither draft modified!
  {
    const env = createDraftFakeOutlook({ pushBehavior: 'throw_10000_two_matching' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({
        subject: 'Ambiguous Secret Subject',
        bodyText: 'Secret body',
        to: ['alice@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_ambiguous')
        assert.equal(err.details.osaCode, -10000)
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /切勿直接重试|不要直接重试/)
        assertNoLeak(err, ['Ambiguous Secret Subject', 'alice@partner.test'])
        return true
      },
    )
    const newDrafts = [...env.messagesById.values()].filter((m) => m.__isNewDraft)
    assert.equal(newDrafts.length, 2)
    assert.deepEqual(newDrafts[0].toRecipients, [])
    assert.deepEqual(newDrafts[1].toRecipients, [])
  }

  // 3. -10000 with 1 new record failing subject / account / wasSent / incoming / recipient-count verification
  for (const behavior of [
    'throw_10000_wrong_subject',
    'throw_10000_wrong_account',
    'throw_10000_already_sent',
    'throw_10000_incoming',
    'throw_10000_has_recipient',
  ]) {
    const env = createDraftFakeOutlook({ pushBehavior: behavior })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({
        subject: 'Strict Verification Subject',
        bodyText: 'Body',
        to: ['should-not-add@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_ambiguous', `failed for ${behavior}`)
        assert.match(err.message, /草稿箱/)
        assertNoLeak(err, ['Strict Verification Subject', 'should-not-add@partner.test'])
        return true
      },
    )
    const newDraft = [...env.messagesById.values()].find((m) => m.__isNewDraft)
    assert.ok(newDraft)
    assert.equal(
      newDraft.toRecipients.some((r) => r.address === 'should-not-add@partner.test'),
      false,
      `${behavior} must not attach recipients to unverified message`,
    )
  }

  // 4. -10000 with 1 unrelated synced draft + 1 uniquely verified new draft -> recovers ONLY the matching draft
  {
    const env = createDraftFakeOutlook({ pushBehavior: 'throw_10000_plus_unrelated' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    const res = await client.saveDraft({
      subject: 'Unique Match Alongside Sync',
      bodyText: 'Body',
      to: ['target@partner.test'],
    })
    const parsed = parseMessageId(res.draftId)
    const matched = env.messagesById.get(parsed.messageLocalId)
    assert.equal(matched.subject, 'Unique Match Alongside Sync')
    assert.deepEqual(matched.toRecipients.map((r) => r.address), ['target@partner.test'])
    const unrelated = [...env.messagesById.values()].find((m) => m.subject === 'Unrelated Synced Draft')
    assert.deepEqual(unrelated.toRecipients.map((r) => r.address), ['other@example.test'])
  }

  // 5. -10000 when pre-push snapshot fails -> cannot safely diff, fails with DRAFT_CREATE_AMBIGUOUS
  {
    const env = createDraftFakeOutlook({
      pushBehavior: 'throw_10000_after_persist',
      draftsIdSnapshotThrows: true,
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({
        subject: 'No Snapshot Subject',
        bodyText: 'Body',
        to: ['target@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_ambiguous')
        assert.match(err.message, /草稿箱/)
        return true
      },
    )
  }

  // 6. Mid-way recipient failure after recovery -> DRAFT_CREATE_PARTIAL, warns user to check Drafts, does not delete/retry
  {
    const env = createDraftFakeOutlook({
      pushBehavior: 'throw_10000_after_persist',
      recipientPushFailAt: 1, // 1st recipient succeeds, 2nd fails
      recipientPushError: Object.assign(new Error('Recipient push failed for SECRET_ADDR (-10000)'), { errorNumber: -10000 }),
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({
        subject: 'Midway Fail Subject',
        bodyText: 'Secret body',
        to: ['first@partner.test', 'second@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_partial')
        assert.equal(err.details.reason, 'recipients_failed')
        assert.equal(err.details.osaCode, -10000)
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /切勿直接重试|不要直接重试/)
        assertNoLeak(err, ['SECRET_ADDR', 'Midway Fail Subject', 'first@partner.test', 'second@partner.test'])
        return true
      },
    )
    assert.equal(env.metrics.pushCalls, 1)
    assert.equal(env.metrics.deleteCalls, 0)
  }

  // 7. Unknown non--10000 push error -> NEVER assumes success even if a record appeared
  {
    const env = createDraftFakeOutlook({ pushBehavior: 'throw_unknown_after_persist' })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({
        subject: 'UNKNOWN_ERR_SECRET_SUBJECT',
        bodyText: 'Body',
        to: ['must-not-add@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_failed')
        assert.equal(err.details.osaCode, -2700)
        assert.match(err.message, /草稿箱/)
        assertNoLeak(err, ['UNKNOWN_ERR_SECRET_SUBJECT', 'must-not-add@partner.test'])
        return true
      },
    )
    const created = [...env.messagesById.values()].find((m) => m.__isNewDraft)
    assert.deepEqual(created.toRecipients, [], 'must not add recipients on unknown non--10000 push error')
  }

  // 8. Hard refusal errors on push preserve exact error semantics (TCC -> PERM_001, -600, -1708, -1712, -128)
  const hardCases = [
    { behavior: 'throw_1743', code: ERROR_CODES.PERM_001, category: 'automation_permission', osaCode: -1743 },
    { behavior: 'throw_600', code: ERROR_CODES.NET_001, category: 'outlook_not_running', osaCode: -600 },
    { behavior: 'throw_1708', code: ERROR_CODES.NET_001, category: 'unsupported_outlook_mode', osaCode: -1708 },
    { behavior: 'throw_1712', code: ERROR_CODES.NET_001, category: 'timeout', osaCode: -1712 },
    { behavior: 'throw_128', code: ERROR_CODES.NET_001, category: 'canceled', osaCode: -128 },
  ]
  for (const hc of hardCases) {
    const env = createDraftFakeOutlook({ pushBehavior: hc.behavior })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.saveDraft({ subject: 'Hard Refusal', bodyText: 'Body', to: ['a@partner.test'] }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, hc.code, `wrong code for ${hc.behavior}`)
        assert.equal(err.details.category, hc.category, `wrong category for ${hc.behavior}`)
        assert.equal(err.details.osaCode, hc.osaCode, `wrong osaCode for ${hc.behavior}`)
        if (hc.behavior === 'throw_1712') {
          assert.match(err.message, /草稿箱/)
        }
        return true
      },
    )
  }
})

test('local Outlook draft write operations strictly enforce emergency lock and Drafts folder ACL (whitelist, blacklist, English Drafts, unsafe folder, bridge defense-in-depth)', async () => {
  const origInboxId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 2001, exchangeId: 'EX-INBOX-2001' })
  const oldDraftId = encodeMessageId({ accountId: 2, folderLocalId: 202, messageLocalId: 2002, exchangeId: 'EX-OLD-DRAFT-2002' })

  // 1. Whitelist allows Inbox ONLY (Drafts NOT whitelisted) -> all 4 draft writes denied with PERM_001 & ZERO write invocations!
  {
    const env = createDraftFakeOutlook()
    const runner = env.createVmRunner()
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      runner,
    })

    for (const runOp of [
      () => client.saveDraft({ subject: 'Blocked', bodyText: 'B', to: ['a@partner.test'] }),
      () => client.createReplyDraft({ emailId: origInboxId, bodyText: 'Blocked reply' }),
      () => client.updateDraft(oldDraftId, { subject: 'Blocked edit' }),
      () => client.deleteDraft(oldDraftId),
    ]) {
      await assert.rejects(
        runOp,
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
    }
    assert.deepEqual(runner.invokedOps, ['listFolders'], 'denied Drafts ACL must block before invoking any write bridge op')
    assert.equal(env.metrics.pushCalls, 0)
    assert.equal(env.metrics.replyToCalls, 0)
    assert.equal(env.metrics.moveCalls, 0)
    assert.equal(env.messagesById.get(2002).subject, 'Existing Same Subject')
    assert.equal(env.messagesById.get(2002).folderId, 202)
  }

  // 2. Blacklist explicitly blocks Drafts -> all 4 draft writes denied with PERM_001 & ZERO write invocations!
  {
    const env = createDraftFakeOutlook()
    const runner = env.createVmRunner()
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'blacklist', folders: ['草稿箱'], emergencyLock: false },
      runner,
    })

    for (const runOp of [
      () => client.saveDraft({ subject: 'Blocked', bodyText: 'B', to: ['a@partner.test'] }),
      () => client.createReplyDraft({ emailId: origInboxId, bodyText: 'Blocked reply' }),
      () => client.updateDraft(oldDraftId, { subject: 'Blocked edit' }),
      () => client.deleteDraft(oldDraftId),
    ]) {
      await assert.rejects(
        runOp,
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
      )
    }
    assert.deepEqual(runner.invokedOps, ['listFolders'])
    assert.equal(env.metrics.pushCalls, 0)
    assert.equal(env.metrics.replyToCalls, 0)
  }

  // 3. Emergency lock -> all 4 draft writes denied with PERM_001 & ZERO bridge calls (not even listFolders)!
  {
    const env = createDraftFakeOutlook()
    const runner = env.createVmRunner()
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: true },
      runner,
    })

    for (const runOp of [
      () => client.saveDraft({ subject: 'Locked', bodyText: 'B', to: ['a@partner.test'] }),
      () => client.createReplyDraft({ emailId: origInboxId, bodyText: 'Locked reply' }),
      () => client.updateDraft(oldDraftId, { subject: 'Locked edit' }),
      () => client.deleteDraft(oldDraftId),
    ]) {
      await assert.rejects(
        runOp,
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'emergency_lock',
      )
    }
    assert.equal(runner.invokeCount, 0)
  }

  // 4. English Drafts folder name ('Drafts'): denied under whitelist ['Inbox'], allowed under ['Inbox', 'Drafts']
  {
    const englishAccounts = [
      {
        id: 2,
        name: 'Work EN',
        email: 'work@example.test',
        rootFolderId: 200,
        specialFolders: { inbox: 201, drafts: 202, sentItems: 203, deletedItems: 204 },
        folders: [
          { id: 201, parentId: 200, name: 'Inbox' },
          { id: 202, parentId: 200, name: 'Drafts' },
          { id: 203, parentId: 200, name: 'Sent Items' },
          { id: 204, parentId: 200, name: 'Deleted Items' },
        ],
        messages: [],
      },
    ]
    const envEn = createDraftFakeOutlook({ accounts: englishAccounts })
    const deniedEn = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['Inbox'], emergencyLock: false },
      runner: envEn.createVmRunner(),
    })
    await assert.rejects(
      () => deniedEn.saveDraft({ subject: 'EN Blocked', bodyText: 'B', to: ['a@partner.test'] }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    const allowedEn = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['Inbox', 'Drafts'], emergencyLock: false },
      runner: envEn.createVmRunner(),
    })
    const okEn = await allowedEn.saveDraft({ subject: 'EN Allowed', bodyText: 'B', to: ['a@partner.test'] })
    assert.ok(okEn.draftId.startsWith('ol:m:v1:2:202:'))
  }

  // 5. Bridge defense-in-depth: direct bridge calls with deniedFolderLocalIds=[202] reject all 4 ops with ZERO mutations
  {
    const env = createDraftFakeOutlook()
    const runner = env.createVmRunner()
    for (const payload of [
      { op: 'saveDraft', accountEmail: 'work@example.test', subject: 'X', contentHtml: '<div/>', to: [], cc: [], bcc: [], deniedFolderLocalIds: [202] },
      { op: 'createReplyDraft', accountEmail: 'work@example.test', folderLocalId: 201, messageLocalId: 2001, replyAll: false, prefixHtml: '<div/>', allowedFolderLocalIds: [201], deniedFolderLocalIds: [202] },
      { op: 'updateDraft', accountEmail: 'work@example.test', folderLocalId: 202, messageLocalId: 2002, patch: { subject: 'Hack' }, deniedFolderLocalIds: [202] },
      { op: 'deleteDraft', accountEmail: 'work@example.test', folderLocalId: 202, messageLocalId: 2002, deletedItemsTreeIds: [204], deniedFolderLocalIds: [202] },
    ]) {
      await assert.rejects(
        () => runner.invoke(payload),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'folder_denied',
      )
    }
    assert.equal(env.metrics.pushCalls, 0)
    assert.equal(env.metrics.replyToCalls, 0)
    assert.equal(env.metrics.moveCalls, 0)
    assert.equal(env.messagesById.get(2002).subject, 'Existing Same Subject')
  }

  // 6. Full tool-layer draft helpers (saveDraft/replyDraft/updateDraft/deleteDraft from src/ews/draft.js) enforce Drafts ACL on local Outlook client!
  {
    const env = createDraftFakeOutlook()
    const deniedAccess = { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false }
    const client = createOutlookClient({
      email: 'work@example.test',
      access: deniedAccess,
      runner: env.createVmRunner(),
    })
    const state = { access: deniedAccess }
    await assert.rejects(
      () => saveDraft({ ewsClient: client, state, args: { to: ['a@partner.test'], subject: 'S', body_text: 'B' } }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => replyDraft({ ewsClient: client, state, args: { email_id: origInboxId, body_text: 'R' } }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => updateDraft({ ewsClient: client, state, args: { draft_id: oldDraftId, subject: 'U' } }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => deleteDraft({ ewsClient: client, state, args: { draft_id: oldDraftId } }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
  }
})

test('createReplyDraft uses native Outlook.sdef replyTo without sending, rebinds away from default account, and fails closed if account/folder rebind fails', async () => {
  const origInboxId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 2001, exchangeId: 'EX-INBOX-2001' })

  // 1. Happy path with JXA function proxies + Outlook initially assigning defaultAccount(1) -> rebound to bound account(2) and Drafts(202)
  {
    const env = createDraftFakeOutlook({
      useFunctionProxies: true,
      replyUseDefaultAccount: true,
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    const res = await client.createReplyDraft({
      emailId: origInboxId,
      replyAll: true,
      bodyText: 'Replying safely.',
    })
    assert.equal(env.metrics.replyToCalls, 1)
    assert.deepEqual(env.metrics.replyToLastOpts, { openingWindow: false, replyToAll: true })
    assert.equal(env.metrics.forbiddenSendCalls, 0)
    assert.equal(env.metrics.defaultAccountAccesses, 0)
    const parsed = parseMessageId(res.draftId)
    assert.equal(parsed.accountId, 2)
    assert.equal(parsed.folderLocalId, 202)
    const rec = env.messagesById.get(parsed.messageLocalId)
    assert.equal(rec.accountId, 2)
    assert.equal(rec.folderId, 202)
    assert.equal(rec.wasSent, false)
    assert.match(rec.content, /Replying safely\./)
    assert.match(rec.content, /Please check this\./)
  }

  // 2. Account rebind ignored by Outlook (stays stuck on defaultAccount 1) -> MUST fail closed, never claim success on account 2!
  {
    const env = createDraftFakeOutlook({
      useFunctionProxies: true,
      replyUseDefaultAccount: true,
      replyAccountAssignIgnored: true,
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({ emailId: origInboxId, replyAll: false, bodyText: 'Secret reply text' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_partial')
        assert.equal(err.details.reason, 'account_mismatch')
        assert.match(err.message, /草稿箱/)
        assertNoLeak(err, ['Secret reply text', 'Original Thread Subject'])
        return true
      },
    )
    assert.equal(env.metrics.forbiddenSendCalls, 0)
  }

  // 3. Move to target Drafts fails or leaves draft in wrong account's Drafts -> MUST fail closed!
  for (const opts of [{ replyMoveFails: true }, { replyMoveLeavesWrongFolder: true }]) {
    const env = createDraftFakeOutlook({
      useFunctionProxies: true,
      replyUseDefaultAccount: true,
      ...opts,
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({ emailId: origInboxId, replyAll: false, bodyText: 'Reply body' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_partial')
        assert.equal(err.details.reason, 'folder_mismatch')
        assert.match(err.message, /草稿箱/)
        return true
      },
    )
  }

  // 4. Mid-way override failure after replyTo created draft -> DRAFT_CREATE_PARTIAL with check-Drafts warning, no retry
  {
    const env = createDraftFakeOutlook({
      replyOverrideThrows: Object.assign(new Error('Override failed for SECRET_SUBJ (-10000)'), { errorNumber: -10000 }),
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({
        emailId: origInboxId,
        replyAll: false,
        bodyText: 'Reply body',
        subject: 'SECRET_SUBJ',
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_partial')
        assert.equal(err.details.reason, 'override_failed')
        assert.equal(err.details.osaCode, -10000)
        assert.match(err.message, /草稿箱/)
        assertNoLeak(err, ['SECRET_SUBJ'])
        return true
      },
    )
    assert.equal(env.metrics.replyToCalls, 1)
  }
})

test('saveDraft with in_reply_to degrades cleanly without attempting to write read-only Outlook headers, and Outlook.sdef matches dictionary expectations', async () => {
  const env = createDraftFakeOutlook({ pushBehavior: 'throw_10000_after_persist' })
  const access = { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false }
  const client = createOutlookClient({
    email: 'work@example.test',
    access,
    runner: env.createVmRunner(),
  })
  const origInboxId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 2001, exchangeId: 'EX-INBOX-2001' })

  const saved = await saveDraft({
    ewsClient: client,
    state: { access },
    args: {
      to: ['sender@partner.test'],
      subject: 'Re: Original Thread Subject',
      body_text: 'Standalone draft with in_reply_to',
      in_reply_to: origInboxId,
    },
  })
  assert.ok(saved.draft_id.startsWith('ol:m:v1:2:202:'))
  assert.equal(env.metrics.headersWriteAttempts, 0, 'must never attempt to write read-only message.headers')
  assert.equal(env.metrics.forbiddenSendCalls, 0)

  // Verify static Outlook.sdef (when present on macOS) confirms reply to command & read-only headers
  let sdefText = null
  try {
    sdefText = await readFile(SDEF_PATH, 'utf8')
  } catch {
    sdefText = null
  }
  if (sdefText) {
    assert.match(sdefText, /<property name="headers" code="pMHd"[^>]*access="r"/)
    assert.match(sdefText, /<command name="reply to" code="OEMamRpl"/)
    assert.match(sdefText, /<parameter name="opening window" code="ropw"[\s\S]*?<cocoa key="openingWindow"/)
    assert.match(sdefText, /<parameter name="reply to all" code="rpal"[\s\S]*?<cocoa key="replyToAll"/)
  }
})

test('mapOutlookError distinguishes -10000 from -1708 New Outlook and maps draft creation errors cleanly without leaks', () => {
  // -10000 with "AppleEvent handler failed" MUST NOT be misclassified as -1708 unsupported_outlook_mode!
  const err10000 = mapOutlookError(
    { message: 'execution error: Microsoft Outlook got an error: AppleEvent handler failed for SECRET_SUBJ. (-10000)' },
    { op: 'saveDraft' },
  )
  assert.equal(err10000 instanceof ExchangeError, true)
  assert.equal(err10000.code, ERROR_CODES.NET_001)
  assert.notEqual(err10000.details.category, 'unsupported_outlook_mode')
  assert.equal(err10000.details.osaCode, -10000)
  assertNoLeak(err10000, ['SECRET_SUBJ'])

  // -1708 remains unsupported_outlook_mode
  const err1708 = mapOutlookError(
    { message: 'execution error: Microsoft Outlook got an error: AppleEvent handler failed. (-1708)' },
    { op: 'listFolders' },
  )
  assert.equal(err1708.code, ERROR_CODES.NET_001)
  assert.equal(err1708.details.category, 'unsupported_outlook_mode')
  assert.equal(err1708.details.osaCode, -1708)

  // Structured draft creation error codes drop arbitrary reasons & raw text
  for (const [bridgeCode, expectedCategory] of [
    ['DRAFT_CREATE_AMBIGUOUS', 'draft_create_ambiguous'],
    ['DRAFT_CREATE_PARTIAL', 'draft_create_partial'],
    ['DRAFT_CREATE_FAILED', 'draft_create_failed'],
  ]) {
    const mapped = mapOutlookError(
      { code: bridgeCode, reason: 'UNTRUSTED_SECRET_REASON', message: 'Secret body QA_LEAK (-10000)' },
      { op: 'saveDraft' },
    )
    assert.equal(mapped.code, ERROR_CODES.NET_001)
    assert.equal(mapped.details.category, expectedCategory)
    assert.equal(mapped.details.osaCode, -10000)
    assert.equal(mapped.details.reason, undefined)
    assert.match(mapped.message, /草稿箱/)
    assert.match(mapped.message, /切勿直接重试/)
    assertNoLeak(mapped, ['UNTRUSTED_SECRET_REASON', 'QA_LEAK'])
  }

  // TIMEOUT during draft creation keeps category:'timeout' and warns to check Drafts
  const draftTimeout = mapOutlookError({ code: 'TIMEOUT' }, { op: 'saveDraft' })
  assert.equal(draftTimeout.code, ERROR_CODES.NET_001)
  assert.equal(draftTimeout.details.category, 'timeout')
  assert.match(draftTimeout.message, /草稿箱/)
  assert.match(draftTimeout.message, /切勿直接重试/)
})

test('saveDraft recovers from -10000 when Drafts starts empty, when class() reports generic message with wasSent=false, and rejects unsafe Drafts folder even without access snapshot', async () => {
  // 1. Drafts folder starts completely empty AND Outlook reports generic class 'message' (still wasSent() === false)
  const emptyAccounts = [
    {
      id: 2,
      name: 'Work Empty',
      email: 'work@example.test',
      rootFolderId: 200,
      specialFolders: { inbox: 201, drafts: 202, sentItems: 203, deletedItems: 204 },
      folders: [
        { id: 201, parentId: 200, name: '收件箱' },
        { id: 202, parentId: 200, name: '草稿箱' },
        { id: 203, parentId: 200, name: '已发送' },
        { id: 204, parentId: 200, name: '已删除项目' },
      ],
      messages: [],
    },
  ]
  const envEmpty = createDraftFakeOutlook({
    accounts: emptyAccounts,
    useFunctionProxies: true,
    pushBehavior: 'throw_10000_after_persist',
    reportedDraftClassName: 'message',
  })
  const clientEmpty = createOutlookClient({
    email: 'work@example.test',
    access: { mode: 'whitelist', folders: ['草稿箱'], emergencyLock: false },
    runner: envEmpty.createVmRunner(),
  })
  const res = await clientEmpty.saveDraft({
    subject: 'First Draft In Empty Folder',
    bodyText: 'Hello from empty Drafts',
    to: ['first@partner.test'],
  })
  const parsed = parseMessageId(res.draftId)
  assert.equal(parsed.accountId, 2)
  assert.equal(parsed.folderLocalId, 202)
  assert.deepEqual(envEmpty.messagesById.get(parsed.messageLocalId).toRecipients.map((r) => r.address), ['first@partner.test'])

  // 2. Unsafe Drafts folder (duplicate folder path '草稿箱') rejected with PERM_001 even when access snapshot is omitted!
  const dupDraftsAccounts = [
    {
      id: 2,
      name: 'Dup Drafts',
      email: 'work@example.test',
      rootFolderId: 200,
      specialFolders: { inbox: 201, drafts: 202, sentItems: 203, deletedItems: 204 },
      folders: [
        { id: 201, parentId: 200, name: '收件箱' },
        { id: 202, parentId: 200, name: '草稿箱' },
        { id: 299, parentId: 200, name: '草稿箱' },
        { id: 203, parentId: 200, name: '已发送' },
        { id: 204, parentId: 200, name: '已删除项目' },
      ],
      messages: [],
    },
  ]
  const envDup = createDraftFakeOutlook({ accounts: dupDraftsAccounts })
  const dupRunner = envDup.createVmRunner()
  const dupClient = createOutlookClient({
    email: 'work@example.test',
    runner: dupRunner,
  })
  await assert.rejects(
    () => dupClient.saveDraft({ subject: 'Unsafe Drafts', bodyText: 'B', to: ['a@partner.test'] }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'duplicate_path',
  )
  assert.equal(envDup.metrics.pushCalls, 0)
})

function buildSelfToSelfAccounts({ conversationId = 777, threadId = 555, bodyHtml = '<html><body><p>Original self-sent body.</p></body></html>' } = {}) {
  return [
    {
      id: 1,
      name: 'Personal Exchange',
      email: 'personal@example.test',
      rootFolderId: 100,
      specialFolders: { inbox: 101, drafts: 102, sentItems: 103, deletedItems: 104 },
      folders: [
        { id: 101, parentId: 100, name: '收件箱' },
        { id: 102, parentId: 100, name: '草稿箱' },
        { id: 103, parentId: 100, name: '已发送' },
        { id: 104, parentId: 100, name: '已删除项目' },
      ],
      messages: [],
    },
    {
      id: 2,
      name: 'Work Exchange',
      email: 'work@example.test',
      rootFolderId: 200,
      specialFolders: { inbox: 201, drafts: 202, sentItems: 203, deletedItems: 204 },
      folders: [
        { id: 201, parentId: 200, name: '收件箱' },
        { id: 202, parentId: 200, name: '草稿箱' },
        { id: 203, parentId: 200, name: '已发送' },
        { id: 204, parentId: 200, name: '已删除项目' },
      ],
      messages: [
        {
          id: 2101,
          folderId: 201,
          className: 'incoming message',
          isRead: true,
          wasSent: false,
          exchangeId: 'EX-SELF-2101',
          conversationId,
          threadId,
          subject: 'Self Note Thread',
          plainTextContent: bodyHtml ? 'Original self-sent body.' : '',
          content: bodyHtml,
          hasHtml: Boolean(bodyHtml),
          sender: { name: 'Work', address: 'work@example.test' },
          toRecipients: [{ name: 'Work', address: 'work@example.test' }],
          ccRecipients: [],
          timeReceived: '2026-12-12T10:00:00.000Z',
        },
        {
          // Pre-existing old reply draft in Drafts with IDENTICAL subject, conversationId, quote, and recipients!
          id: 2102,
          folderId: 202,
          className: 'outgoingMessage',
          wasSent: false,
          exchangeId: '',
          conversationId,
          subject: 'RE: Self Note Thread',
          content: `<html><body><div class="quote">${bodyHtml}</div></body></html>`,
          hasHtml: true,
          sender: { name: 'Work', address: 'work@example.test' },
          toRecipients: [{ name: 'Work', address: 'work@example.test' }],
          ccRecipients: [],
          bccRecipients: [],
          modificationDate: '2026-12-12T11:00:00.000Z',
        },
      ],
    },
  ]
}

test('createReplyDraft recovers uniquely persisted moved reply when app.move returns undefined and invalidates old proxy (-1728), preserving quote and original-ID paths', async () => {
  const selfInboxId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 2101, exchangeId: 'EX-SELF-2101' })

  // 1. Exact macOS Outlook repro: self-to-self read Inbox mail, replyTo returns target-account JXA function proxy outside Drafts,
  //    app.move returns undefined, old proxy throws -1728, new outgoingMessage with different ID & empty exchangeId appears in Drafts.
  for (const byIdMissesNewDrafts of [false, true]) {
    for (const initialFolder of [null, 201]) {
      const env = createDraftFakeOutlook({
        accounts: buildSelfToSelfAccounts(),
        useFunctionProxies: true,
        byIdMissesNewDrafts,
        replyInitialFolderId: initialFolder,
        replyMoveBehavior: 'undefined_stale_new_id',
      })
      const client = createOutlookClient({
        email: 'work@example.test',
        access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
        runner: env.createVmRunner(),
      })

      const res = await client.createReplyDraft({
        emailId: selfInboxId,
        replyAll: false,
        bodyText: 'Prepended reply body.',
        cc: ['observer@partner.test'],
      })

      assert.equal(env.metrics.replyToCalls, 1, 'must NEVER retry replyTo')
      assert.equal(env.metrics.moveCalls, 1, 'must NEVER retry move')
      assert.equal(env.metrics.forbiddenSendCalls, 0)
      assert.equal(env.metrics.defaultAccountAccesses, 0)

      const parsed = parseMessageId(res.draftId)
      assert.equal(parsed.accountId, 2)
      assert.equal(parsed.folderLocalId, 202)
      assert.notEqual(parsed.messageLocalId, 2102, 'must NEVER mutate pre-existing identical draft')

      const newRec = env.messagesById.get(parsed.messageLocalId)
      assert.ok(newRec)
      assert.equal(newRec.className, 'outgoingMessage')
      assert.equal(newRec.wasSent, false)
      assert.equal(newRec.accountId, 2)
      assert.equal(newRec.folderId, 202)
      assert.equal(newRec.conversationId, 777)
      assert.equal(newRec.exchangeId, '')
      assert.match(newRec.content, /Prepended reply body\./)
      assert.match(newRec.content, /Original self-sent body\./)
      assert.deepEqual(res.to, ['work@example.test'])
      assert.deepEqual(res.cc, ['observer@partner.test'])

      // Pre-existing identical old draft must remain untouched
      const oldRec = env.messagesById.get(2102)
      assert.doesNotMatch(oldRec.content, /Prepended reply body\./)
      assert.deepEqual(oldRec.ccRecipients, [])
    }
  }

  // 2. Concurrent unrelated new draft in Drafts alongside the real moved reply -> selects ONLY the matching reply
  {
    const env = createDraftFakeOutlook({
      accounts: buildSelfToSelfAccounts(),
      useFunctionProxies: true,
      replyInitialFolderId: null,
      replyMoveBehavior: 'undefined_stale_plus_unrelated',
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    const res = await client.createReplyDraft({
      emailId: selfInboxId,
      replyAll: false,
      bodyText: 'Targeted prepend.',
    })
    const parsed = parseMessageId(res.draftId)
    const matched = env.messagesById.get(parsed.messageLocalId)
    assert.equal(matched.conversationId, 777)
    assert.match(matched.content, /Targeted prepend\./)
    assert.match(matched.content, /Original self-sent body\./)

    const unrelated = [...env.messagesById.values()].find((m) => /Unrelated concurrent draft/.test(m.content))
    assert.ok(unrelated)
    assert.doesNotMatch(unrelated.content, /Targeted prepend\./)
  }

  // 3. Preserves original-ID-still-valid path when app.move returns undefined without invalidating old proxy
  {
    const env = createDraftFakeOutlook({
      accounts: buildSelfToSelfAccounts(),
      useFunctionProxies: true,
      replyInitialFolderId: 201,
      replyMoveBehavior: 'undefined_keep_id',
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    const res = await client.createReplyDraft({
      emailId: selfInboxId,
      replyAll: false,
      bodyText: 'Same ID still valid.',
    })
    assert.equal(env.metrics.replyToCalls, 1)
    assert.equal(env.metrics.moveCalls, 1)
    const parsed = parseMessageId(res.draftId)
    assert.equal(parsed.accountId, 2)
    assert.equal(parsed.folderLocalId, 202)
    assert.equal(parsed.messageLocalId, 60001)
    const rec = env.messagesById.get(60001)
    assert.match(rec.content, /Same ID still valid\./)
    assert.match(rec.content, /Original self-sent body\./)
  }
})

test('createReplyDraft fails closed on ambiguous, subject-only, or unverified post-move drafts without mutating candidates or retrying', async () => {
  const selfInboxId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 2101, exchangeId: 'EX-SELF-2101' })

  // 1. Two matching new drafts -> DRAFT_CREATE_AMBIGUOUS (multiple_new_drafts), neither modified
  {
    const env = createDraftFakeOutlook({
      accounts: buildSelfToSelfAccounts(),
      useFunctionProxies: true,
      replyInitialFolderId: null,
      replyMoveBehavior: 'undefined_stale_two_matching',
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({ emailId: selfInboxId, replyAll: false, bodyText: 'SECRET_REPLY_AMBIG' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_ambiguous')
        assert.equal(err.details.reason, 'multiple_new_drafts')
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /切勿直接重试|不要直接重试/)
        assertNoLeak(err, ['SECRET_REPLY_AMBIG', 'Self Note Thread'])
        return true
      },
    )
    assert.equal(env.metrics.replyToCalls, 1)
    assert.equal(env.metrics.moveCalls, 1)
    assert.equal(env.metrics.forbiddenSendCalls, 0)
    const newDrafts = [...env.messagesById.values()].filter((m) => m.__isNewDraft)
    assert.equal(newDrafts.length, 2)
    assert.doesNotMatch(newDrafts[0].content, /SECRET_REPLY_AMBIG/)
    assert.doesNotMatch(newDrafts[1].content, /SECRET_REPLY_AMBIG/)
  }

  // 2. Unverified new records (wrong conv, subject-only, wrong quote, wrong account, already sent, incoming) -> refused & untouched
  for (const behavior of [
    'undefined_stale_wrong_conversation',
    'undefined_stale_subject_only',
    'undefined_stale_wrong_quote',
    'undefined_stale_wrong_account',
    'undefined_stale_already_sent',
    'undefined_stale_incoming',
  ]) {
    const env = createDraftFakeOutlook({
      accounts: buildSelfToSelfAccounts(),
      useFunctionProxies: true,
      replyInitialFolderId: null,
      replyMoveBehavior: behavior,
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({
        emailId: selfInboxId,
        replyAll: false,
        bodyText: 'SECRET_MUST_NOT_WRITE',
        to: ['override@partner.test'],
      }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_ambiguous', `wrong category for ${behavior}`)
        assert.equal(err.details.reason, 'unverified_new_draft', `wrong reason for ${behavior}`)
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /切勿直接重试|不要直接重试/)
        assertNoLeak(err, ['SECRET_MUST_NOT_WRITE', 'override@partner.test', 'Self Note Thread'])
        return true
      },
    )
    assert.equal(env.metrics.replyToCalls, 1)
    assert.equal(env.metrics.moveCalls, 1)
    for (const m of env.messagesById.values()) {
      assert.doesNotMatch(m.content, /SECRET_MUST_NOT_WRITE/, `${behavior} must not mutate any message`)
    }
  }

  // 3. No new draft appeared after move invalidated old ref -> DRAFT_CREATE_PARTIAL (folder_mismatch), old draft untouched
  {
    const env = createDraftFakeOutlook({
      accounts: buildSelfToSelfAccounts(),
      useFunctionProxies: true,
      replyInitialFolderId: null,
      replyMoveBehavior: 'undefined_stale_no_new_draft',
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({ emailId: selfInboxId, replyAll: false, bodyText: 'SECRET_NO_NEW' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_partial')
        assert.equal(err.details.reason, 'folder_mismatch')
        assert.match(err.message, /草稿箱/)
        assert.match(err.message, /切勿直接重试|不要直接重试/)
        assertNoLeak(err, ['SECRET_NO_NEW'])
        return true
      },
    )
    assert.doesNotMatch(env.messagesById.get(2102).content, /SECRET_NO_NEW/)
  }

  // 4. Drafts ID snapshot unavailable before move -> DRAFT_CREATE_AMBIGUOUS (snapshot_unavailable), candidate untouched
  {
    const env = createDraftFakeOutlook({
      accounts: buildSelfToSelfAccounts(),
      useFunctionProxies: true,
      draftsIdSnapshotThrows: true,
      replyInitialFolderId: null,
      replyMoveBehavior: 'undefined_stale_new_id',
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({ emailId: selfInboxId, replyAll: false, bodyText: 'SECRET_NO_SNAP' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_ambiguous')
        assert.equal(err.details.reason, 'snapshot_unavailable')
        assert.match(err.message, /草稿箱/)
        assertNoLeak(err, ['SECRET_NO_SNAP'])
        return true
      },
    )
    for (const m of env.messagesById.values()) {
      assert.doesNotMatch(m.content, /SECRET_NO_SNAP/)
    }
  }

  // 5. Subject-only match MUST still be rejected even when original email lacks conversationId/threadId and body
  {
    const noThreadAccounts = buildSelfToSelfAccounts({ conversationId: null, threadId: null, bodyHtml: '' })
    noThreadAccounts[1].messages[0].sender = { name: '', address: '' }
    const env = createDraftFakeOutlook({
      accounts: noThreadAccounts,
      useFunctionProxies: true,
      replyInitialFolderId: null,
      replyMoveBehavior: 'undefined_stale_new_id',
    })
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => client.createReplyDraft({ emailId: selfInboxId, replyAll: false, bodyText: 'SECRET_SUBJ_ONLY' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.category, 'draft_create_ambiguous')
        assert.equal(err.details.reason, 'unverified_new_draft')
        assert.match(err.message, /草稿箱/)
        return true
      },
    )
    for (const m of env.messagesById.values()) {
      assert.doesNotMatch(m.content, /SECRET_SUBJ_ONLY/)
    }
  }
})

test('Outlook local drafts support adding and removing local file attachments on saveDraft, replyDraft, and updateDraft', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-outlook-draft-att-'))
  try {
    const f1 = join(dir, 'spec.txt')
    const f2 = join(dir, 'patch.log')
    await writeFile(f1, 'spec content', 'utf8')
    await writeFile(f2, 'patch log data', 'utf8')

    const env = createDraftFakeOutlook()
    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })

    // 1. saveDraft with attachments -> attaches filePath without putting base64 in request.json
    const sRes = await client.saveDraft({
      to: ['partner@example.test'],
      subject: 'Draft with attachment',
      bodyText: 'See attached.',
      attachments: [{ name: 'spec.txt', filePath: f1, size: 12, base64Content: 'c3BlYyBjb250ZW50' }],
    })
    const savedLocalId = parseMessageId(sRes.draftId).messageLocalId
    const savedRec = env.messagesById.get(savedLocalId)
    assert.equal(savedRec.attachments.length, 1)
    assert.equal(savedRec.attachments[0].name, 'spec.txt')
    assert.equal(savedRec.attachments[0].filePath, f1)

    // 2. getItem returns encoded attachment_id, updateDraft removes f1 and adds f2
    const detail1 = await client.getItem(sRes.draftId)
    assert.equal(detail1.attachments.length, 1)
    const oldAttId = detail1.attachments[0].id

    await client.updateDraft(sRes.draftId, {
      addAttachments: [{ name: 'patch.log', filePath: f2, size: 14 }],
      removeAttachmentIds: [oldAttId],
    })
    assert.equal(savedRec.attachments.length, 1)
    assert.equal(savedRec.attachments[0].name, 'patch.log')

    // 3. createReplyDraft with attachment
    const origId = encodeMessageId({
      accountId: 2,
      folderLocalId: 201,
      messageLocalId: 2001,
      exchangeId: 'EX-INBOX-2001',
    })
    const rRes = await client.createReplyDraft({
      emailId: origId,
      replyAll: false,
      bodyText: 'Reply with log',
      attachments: [{ name: 'patch.log', filePath: f2, size: 14 }],
    })
    const replyRec = env.messagesById.get(parseMessageId(rRes.draftId).messageLocalId)
    assert.equal(replyRec.attachments.length, 1)
    assert.equal(replyRec.attachments[0].name, 'patch.log')

    // 4. Removing non-existent attachment throws EMAIL_001
    await assert.rejects(
      () => client.updateDraft(sRes.draftId, { removeAttachmentIds: ['att:9:deadbeef1234'] }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Outlook createForwardDraft preserves original attachments and quote, attaches extra files, enforces Drafts ACL, and rejects drafts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-outlook-fwd-'))
  try {
    const extraPath = join(dir, 'extra-note.txt')
    await writeFile(extraPath, 'extra forward note', 'utf8')

    const env = createDraftFakeOutlook()
    // Seed an attachment on original inbox email 2001
    env.messagesById.get(2001).attachments.push({
      name: 'orig-log.zip',
      contentType: 'application/zip',
      fileSize: 2048,
    })

    const client = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })

    const origId = encodeMessageId({
      accountId: 2,
      folderLocalId: 201,
      messageLocalId: 2001,
      exchangeId: 'EX-INBOX-2001',
    })
    const fwdRes = await client.createForwardDraft({
      emailId: origId,
      to: ['partner@example.test'],
      cc: ['lead@example.test'],
      bodyText: 'Forwarding original log with extra note.',
      attachments: [{ name: 'extra-note.txt', filePath: extraPath, size: 18 }],
    })
    const fwdLocalId = parseMessageId(fwdRes.draftId).messageLocalId
    const fwdRec = env.messagesById.get(fwdLocalId)
    assert.equal(fwdRec.folderId, 202)
    assert.equal(fwdRec.accountId, 2)
    assert.equal(fwdRec.wasSent, false)
    assert.equal(fwdRec.subject, 'FW: Original Thread Subject')
    assert.deepEqual(fwdRes.to, ['partner@example.test'])
    assert.deepEqual(fwdRes.cc, ['lead@example.test'])
    assert.match(fwdRec.content, /Forwarding original log with extra note\./)
    assert.match(fwdRec.content, /Please check this\./)
    assert.deepEqual(
      fwdRec.attachments.map((a) => a.name),
      ['orig-log.zip', 'extra-note.txt'],
    )
    assert.equal(env.metrics.forbiddenSendCalls, 0)

    // Reject forwarding an existing draft with PERM_001
    const draftId = encodeMessageId({
      accountId: 2,
      folderLocalId: 202,
      messageLocalId: 2002,
      exchangeId: 'EX-OLD-DRAFT-2002',
    })
    await assert.rejects(
      () => client.createForwardDraft({ emailId: draftId, to: ['partner@example.test'] }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )

    // Reject when Drafts folder is not authorized
    const noDraftsClient = createOutlookClient({
      email: 'work@example.test',
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      runner: env.createVmRunner(),
    })
    await assert.rejects(
      () => noDraftsClient.createForwardDraft({ emailId: origId, to: ['partner@example.test'] }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
