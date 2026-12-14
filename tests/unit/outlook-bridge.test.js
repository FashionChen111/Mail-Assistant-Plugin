import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import vm from 'node:vm'
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { accessSync, constants as fsConstants, readFileSync, statSync, writeFileSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { OUTLOOK_BRIDGE_SCRIPT } from '../../src/outlook/bridge-script.js'
import { createOutlookClient } from '../../src/outlook/client.js'
import { encodeFolderId, encodeMessageId, parseMessageId } from '../../src/outlook/ids.js'
import { RESULT_START_MARKER, RESULT_END_MARKER } from '../../src/outlook/runner.js'
import { createExchangeTools, TOOL_NAMES } from '../../src/tools/index.js'
import { writeState } from '../../src/state.js'
import { runLocalBackup } from '../../src/backup/engine.js'

const ROOT = resolve(import.meta.dirname, '../..')

/**
 * Faithful offline JXA object-model double for Microsoft Outlook for Mac.
 * Executes the real OUTLOOK_BRIDGE_SCRIPT inside node:vm without ever
 * touching real macOS Outlook, real osascript, real mailboxes, or network.
 */
function createFakeOutlookEnvironment({
  running = true,
  defaultAccountId = 1,
  useDefaultAccountForReplies = false,
  supportsWhosePlainText = true,
  supportsNativeConversationId = true,
  accounts = [],
} = {}) {
  let nextLocalId = 50000
  const metrics = {
    folderEnumerations: 0,
    plainTextReads: 0,
    contentReads: 0,
    sourceReads: 0,
    plainTextReadsById: new Map(),
    contentReadsById: new Map(),
    replyToCalls: 0,
    moveCalls: 0,
    saveWithoutFileAttempts: 0,
    forbiddenSendCalls: 0,
    forbiddenPermanentDeleteCalls: 0,
    defaultAccountAccesses: 0,
    fileHandleOpens: 0,
    fileHandleCloses: 0,
  }

  const allAccounts = accounts.map((acc) => ({ ...acc }))
  const foldersById = new Map()
  const messagesById = new Map()

  for (const acc of allAccounts) {
    for (const f of acc.folders ?? []) {
      const folderRec = {
        ...f,
        accountId: f.accountId ?? acc.id,
        messages: [],
      }
      foldersById.set(folderRec.id, folderRec)
    }
  }
  for (const acc of allAccounts) {
    for (const m of acc.messages ?? []) {
      const msgRec = {
        className: m.className ?? (m.isDraft ? 'outgoing message' : 'incoming message'),
        wasSent: m.wasSent ?? (m.className === 'outgoing message' && !m.isDraft),
        isPartiallyDownloaded: Boolean(m.isPartiallyDownloaded),
        isRead: Boolean(m.isRead),
        isReadReceiptRequested: Boolean(m.isReadReceiptRequested),
        sendReadReceipt: m.sendReadReceipt ?? false,
        todoFlag: m.todoFlag ?? 'not flagged',
        priority: m.priority ?? 'priority normal',
        categories: (m.categories ?? []).map((c) => (typeof c === 'string' ? { name: c } : { ...c })),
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
        modificationDate: m.modificationDate ? new Date(m.modificationDate) : new Date('2026-12-01T00:00:00.000Z'),
        accountId: m.accountId ?? acc.id,
        folderId: m.folderId,
        id: m.id,
      }
      messagesById.set(msgRec.id, msgRec)
      const folderRec = foldersById.get(msgRec.folderId)
      if (folderRec) {
        folderRec.messages.push(msgRec)
      }
    }
  }

  function moveMessageRecord(msgId, newFolderId) {
    const msgRec = messagesById.get(msgId)
    const oldFolder = foldersById.get(msgRec.folderId)
    const newFolder = foldersById.get(newFolderId)
    if (oldFolder) {
      const idx = oldFolder.messages.indexOf(msgRec)
      if (idx >= 0) oldFolder.messages.splice(idx, 1)
    }
    msgRec.folderId = newFolderId
    if (newFolder) newFolder.messages.push(msgRec)
  }

  const allCategories = []
  function makeCategoryProxy(rec) {
    return { __kind: 'category', __rec: rec, name: () => rec.name }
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
    const fn = () => msgRec[fieldName].map((r) => makeRecipientProxy(r, msgRec[fieldName]))
    fn.push = (spec) => {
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
      fileSize: () => attRec.fileSize ?? (attRec.bytes ? attRec.bytes.byteLength : 0),
      save(opts = {}) {
        if (!opts || !opts.in) {
          metrics.saveWithoutFileAttempts += 1
          throw new Error('Error -1701: Missing required file parameter')
        }
        if (attRec.exportError) {
          throw new Error(attRec.exportError)
        }
        const targetPath = typeof opts.in === 'string' ? opts.in : String(opts.in.toString())
        const buf = Buffer.isBuffer(attRec.bytes) ? attRec.bytes : Buffer.from(attRec.bytes ?? '')
        writeFileSync(targetPath, buf)
      },
    }
  }

  function makeAttachmentCollection(msgRec) {
    const fn = () => msgRec.attachments.map((a) => makeAttachmentProxy(a, msgRec.attachments))
    fn.push = (spec) => {
      const fileArg = spec?.__props?.file
      const filePath = typeof fileArg === 'string' ? fileArg : String(fileArg?.toString?.() ?? '')
      let bytes = Buffer.alloc(0)
      try {
        bytes = readFileSync(filePath)
      } catch {
        try {
          bytes = Buffer.alloc(statSync(filePath).size)
        } catch {}
      }
      const rec = {
        name: basename(filePath) || 'file.bin',
        contentType: 'application/octet-stream',
        fileSize: bytes.byteLength,
        bytes,
      }
      msgRec.attachments.push(rec)
      return makeAttachmentProxy(rec, msgRec.attachments)
    }
    return fn
  }

  function makeMessageProxy(msgRec) {
    const proxy = {
      __kind: 'message',
      __rec: msgRec,
      id: () => msgRec.id,
      class: () => msgRec.className,
      wasSent: () => {
        if (msgRec.className !== 'outgoing message') {
          throw new Error('Error -1728: incoming message has no wasSent')
        }
        return Boolean(msgRec.wasSent)
      },
      account: () => makeAccountProxy(allAccounts.find((a) => a.id === msgRec.accountId)),
      folder: () => {
        const f = foldersById.get(msgRec.folderId)
        return f ? makeFolderProxy(f) : null
      },
      exchangeId: () => msgRec.exchangeId,
      isPartiallyDownloaded: () => Boolean(msgRec.isPartiallyDownloaded),
      isRead: () => Boolean(msgRec.isRead),
      isReadReceiptRequested: () => Boolean(msgRec.isReadReceiptRequested),
      sendReadReceipt: () => msgRec.sendReadReceipt,
      todoFlag: () => msgRec.todoFlag,
      priority: () => msgRec.priority,
      categories: () => (msgRec.categories ?? []).map(makeCategoryProxy),
      hasHtml: () => Boolean(msgRec.hasHtml),
      subject: () => msgRec.subject,
      plainTextContent: () => {
        metrics.plainTextReads += 1
        metrics.plainTextReadsById.set(msgRec.id, (metrics.plainTextReadsById.get(msgRec.id) ?? 0) + 1)
        return msgRec.plainTextContent
      },
      content: () => {
        metrics.contentReads += 1
        metrics.contentReadsById.set(msgRec.id, (metrics.contentReadsById.get(msgRec.id) ?? 0) + 1)
        return msgRec.content
      },
      headers: () => msgRec.headers,
      source: () => {
        metrics.sourceReads += 1
        return msgRec.source
      },
      conversationId: () => {
        if (!supportsNativeConversationId) throw new Error('Error -1728: unsupported')
        return msgRec.conversationId
      },
      threadId: () => {
        if (!supportsNativeConversationId) throw new Error('Error -1728: unsupported')
        return msgRec.threadId
      },
      localThreadGuid: () => {
        if (!supportsNativeConversationId) throw new Error('Error -1728: unsupported')
        return msgRec.localThreadGuid
      },
      sender: () => (msgRec.sender ? { ...msgRec.sender } : null),
      toRecipients: makeRecipientCollection(msgRec, 'toRecipients'),
      ccRecipients: makeRecipientCollection(msgRec, 'ccRecipients'),
      bccRecipients: makeRecipientCollection(msgRec, 'bccRecipients'),
      attachments: makeAttachmentCollection(msgRec),
      timeReceived: () => msgRec.timeReceived,
      timeSent: () => msgRec.timeSent,
      modificationDate: () => msgRec.modificationDate,
      save(opts) {
        if (!opts || !opts.in) {
          metrics.saveWithoutFileAttempts += 1
          throw new Error('Error -1701: A descriptor was not found (save requires file)')
        }
        const targetPath = typeof opts.in === 'string' ? opts.in : String(opts.in.toString())
        writeFileSync(targetPath, msgRec.source ?? '', 'utf8')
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

    return new Proxy(proxy, {
      set(target, prop, value) {
        if (prop === 'subject') { msgRec.subject = String(value ?? ''); return true }
        if (prop === 'content') { msgRec.content = String(value ?? ''); msgRec.hasHtml = true; return true }
        if (prop === 'plainTextContent') { msgRec.plainTextContent = String(value ?? ''); return true }
        if (prop === 'isRead') { msgRec.isRead = Boolean(value); return true }
        if (prop === 'sendReadReceipt') { msgRec.sendReadReceipt = Boolean(value); return true }
        if (prop === 'todoFlag') { msgRec.todoFlag = String(value); return true }
        if (prop === 'priority') { msgRec.priority = String(value); return true }
        if (prop === 'categories') {
          msgRec.categories = Array.isArray(value)
            ? Array.from(value, (c) => c?.__rec ?? { name: String(c?.name?.() ?? c ?? '') })
            : []
          return true
        }
        if (prop === 'account') {
          const nextAccId = value?.__rec?.id ?? value?.id?.()
          if (nextAccId !== undefined) msgRec.accountId = nextAccId
          return true
        }
        target[prop] = value
        return true
      },
    })
  }

  function matchesWhoseClause(msgRec, clause) {
    if (!clause || typeof clause !== 'object') return true
    if (Array.isArray(clause._and)) {
      return clause._and.every((sub) => matchesWhoseClause(msgRec, sub))
    }
    if (Array.isArray(clause._or)) {
      return clause._or.some((sub) => matchesWhoseClause(msgRec, sub))
    }
    for (const [key, cond] of Object.entries(clause)) {
      if (key === 'plainTextContent' && !supportsWhosePlainText) {
        throw new Error('Error -1700: plainTextContent whose unsupported')
      }
      if (key === 'conversationId' && !supportsNativeConversationId) {
        throw new Error('Error -1728: conversationId whose unsupported')
      }
      const val = msgRec[key]
      if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
        if ('_contains' in cond) {
          if (!String(val ?? '').toLowerCase().includes(String(cond._contains).toLowerCase())) return false
        } else if ('_greaterThanEquals' in cond) {
          const lhs = val instanceof Date ? val.getTime() : NaN
          const rhs = cond._greaterThanEquals instanceof Date ? cond._greaterThanEquals.getTime() : Number(cond._greaterThanEquals)
          if (!Number.isFinite(lhs) || lhs < rhs) return false
        } else if ('_lessThanEquals' in cond) {
          const lhs = val instanceof Date ? val.getTime() : NaN
          const rhs = cond._lessThanEquals instanceof Date ? cond._lessThanEquals.getTime() : Number(cond._lessThanEquals)
          if (!Number.isFinite(lhs) || lhs > rhs) return false
        } else if ('_equals' in cond) {
          if (val !== cond._equals) return false
        }
      } else {
        if (val !== cond) return false
      }
    }
    return true
  }

  function makeMessageCollection(getListFn) {
    const fn = () => getListFn().map(makeMessageProxy)
    fn.id = () => getListFn().map((m) => m.id)
    fn.isPartiallyDownloaded = () => getListFn().map((m) => Boolean(m.isPartiallyDownloaded))
    fn.timeReceived = () => getListFn().map((m) => m.timeReceived)
    fn.timeSent = () => getListFn().map((m) => m.timeSent)
    fn.modificationDate = () => getListFn().map((m) => m.modificationDate)
    fn.isRead = () => getListFn().map((m) => Boolean(m.isRead))
    fn.priority = () => getListFn().map((m) => m.priority)
    fn.subject = () => getListFn().map((m) => m.subject)
    fn.sender = () => getListFn().map((m) => (m.sender ? { ...m.sender } : null))
    fn.conversationId = () => {
      if (!supportsNativeConversationId) throw new Error('Error -1728: unsupported')
      return getListFn().map((m) => m.conversationId)
    }
    fn.threadId = () => {
      if (!supportsNativeConversationId) throw new Error('Error -1728: unsupported')
      return getListFn().map((m) => m.threadId)
    }
    fn.localThreadGuid = () => {
      if (!supportsNativeConversationId) throw new Error('Error -1728: unsupported')
      return getListFn().map((m) => m.localThreadGuid)
    }
    fn.byId = (localId) => {
      const found = getListFn().find((m) => m.id === Number(localId))
      if (!found) {
        const missing = () => { throw new Error(`Error -1728: Can't get message id ${localId}`) }
        missing.id = () => { throw new Error(`Error -1728: Can't get message id ${localId}`) }
        return missing
      }
      const proxy = makeMessageProxy(found)
      const callable = () => proxy
      return new Proxy(callable, {
        get(_t, prop) { return proxy[prop] },
        set(_t, prop, val) { proxy[prop] = val; return true },
      })
    }
    fn.whose = (clause) => {
      const list = getListFn()
      const filtered = list.filter((m) => matchesWhoseClause(m, clause))
      return makeMessageCollection(() => filtered)
    }
    return fn
  }

  function makeFolderProxy(folderRec) {
    const childFolders = () => {
      const out = []
      for (const f of foldersById.values()) {
        if (f.parentId === folderRec.id) out.push(makeFolderProxy(f))
      }
      return out
    }
    childFolders.push = (spec) => {
      const name = String(spec?.__props?.name ?? '').trim()
      const id = ++nextLocalId
      const newFolder = {
        id,
        accountId: folderRec.accountId,
        parentId: folderRec.id,
        name,
        messages: [],
      }
      foldersById.set(id, newFolder)
      return makeFolderProxy(newFolder)
    }
    return {
      __kind: 'folder',
      __rec: folderRec,
      id: () => folderRec.id,
      name: () => folderRec.name,
      unreadCount: () => (
        typeof folderRec.unreadCount === 'number'
          ? folderRec.unreadCount
          : folderRec.messages.filter((m) => !m.isRead).length
      ),
      account: () => makeAccountProxy(allAccounts.find((a) => a.id === folderRec.accountId)),
      container: () => {
        if (folderRec.parentId === null || folderRec.parentId === undefined) return null
        const parent = foldersById.get(folderRec.parentId)
        if (!parent) return { id: () => folderRec.parentId }
        return makeFolderProxy(parent)
      },
      mailFolders: childFolders,
      messages: makeMessageCollection(() => folderRec.messages),
    }
  }

  function makeAccountProxy(accRec) {
    if (!accRec) return null
    const special = (key) => {
      const fid = accRec.specialFolders?.[key]
      if (fid === null || fid === undefined) return null
      const f = foldersById.get(fid)
      return f ? makeFolderProxy(f) : null
    }
    const mailFoldersFn = () => {
      metrics.folderEnumerations += 1
      const out = []
      for (const f of foldersById.values()) {
        if (
          f.listedUnderAccountId === accRec.id ||
          (f.listedUnderAccountId === undefined && f.accountId === accRec.id && (f.parentId === accRec.rootFolderId || f.parentId === null || f.topLevel === true))
        ) {
          out.push(makeFolderProxy(f))
        }
      }
      return out
    }
    mailFoldersFn.byId = (localId) => {
      const f = foldersById.get(Number(localId))
      if (!f || f.accountId !== accRec.id) {
        return { id: () => { throw new Error(`Error -1728: Can't get mail folder id ${localId}`) } }
      }
      return makeFolderProxy(f)
    }
    return {
      __kind: 'account',
      __rec: accRec,
      id: () => accRec.id,
      name: () => accRec.name ?? accRec.email,
      emailAddress: () => accRec.email,
      exchangeType: () => accRec.exchangeType ?? 'primary account',
      rootFolder: () => (accRec.rootFolderId != null ? {
        id: () => accRec.rootFolderId,
        mailFolders: () => {
          const out = []
          for (const f of foldersById.values()) {
            if (f.accountId === accRec.id && f.parentId === accRec.rootFolderId) {
              out.push(makeFolderProxy(f))
            }
          }
          return out
        },
      } : null),
      inbox: () => special('inbox'),
      drafts: () => special('drafts'),
      sentItems: () => special('sentItems'),
      deletedItems: () => special('deletedItems'),
      junkMail: () => special('junkMail'),
      outbox: () => special('outbox'),
      mailFolders: mailFoldersFn,
    }
  }

  function makeOutlookApp() {
    const outgoingMessages = () => [...messagesById.values()]
      .filter((m) => m.className === 'outgoing message')
      .map(makeMessageProxy)

    outgoingMessages.push = (spec) => {
      const props = spec?.__props ?? {}
      const targetAccId = props.account?.__rec?.id ?? defaultAccountId
      const targetAcc = allAccounts.find((a) => a.id === targetAccId)
      const draftsId = targetAcc?.specialFolders?.drafts
      const draftsFolder = foldersById.get(draftsId)
      const id = ++nextLocalId
      const newRec = {
        id,
        accountId: targetAccId,
        folderId: draftsId,
        className: 'outgoing message',
        wasSent: false,
        isPartiallyDownloaded: false,
        isRead: true,
        isReadReceiptRequested: false,
        sendReadReceipt: false,
        todoFlag: 'not flagged',
        priority: 'priority normal',
        hasHtml: true,
        subject: String(props.subject ?? ''),
        content: String(props.content ?? ''),
        plainTextContent: String(props.plainTextContent ?? ''),
        headers: '',
        source: '',
        exchangeId: '',
        conversationId: null,
        threadId: null,
        localThreadGuid: '',
        sender: { name: targetAcc?.name ?? '', address: targetAcc?.email ?? '' },
        toRecipients: [],
        ccRecipients: [],
        bccRecipients: [],
        attachments: [],
        timeReceived: null,
        timeSent: null,
        modificationDate: new Date('2026-12-13T05:00:00.000Z'),
      }
      messagesById.set(id, newRec)
      if (draftsFolder) draftsFolder.messages.push(newRec)
      const liveProxy = makeMessageProxy(newRec)
      if (spec && typeof spec === 'object') {
        Object.assign(spec, liveProxy)
        spec.__rec = newRec
      }
      return liveProxy
    }

    const appMailFolders = () => [...foldersById.values()].map(makeFolderProxy)
    appMailFolders.byId = (localId) => {
      const f = foldersById.get(Number(localId))
      if (!f) return { id: () => { throw new Error(`Error -1728: Can't get mail folder ${localId}`) } }
      return makeFolderProxy(f)
    }

    const appMessages = makeMessageCollection(() => [...messagesById.values()])
    const categoriesCollection = () => allCategories.map(makeCategoryProxy)
    categoriesCollection.push = (spec) => {
      const rec = { name: String(spec?.__props?.name ?? '') }
      allCategories.push(rec)
      return makeCategoryProxy(rec)
    }

    return {
      running: () => running,
      exchangeAccounts: () => allAccounts.map(makeAccountProxy),
      defaultAccount: () => {
        metrics.defaultAccountAccesses += 1
        throw new Error('FORBIDDEN: defaultAccount must never be accessed')
      },
      inbox: () => {
        metrics.defaultAccountAccesses += 1
        throw new Error('FORBIDDEN: app.inbox() must never be accessed')
      },
      drafts: () => {
        metrics.defaultAccountAccesses += 1
        throw new Error('FORBIDDEN: app.drafts() must never be accessed')
      },
      deletedItems: () => {
        metrics.defaultAccountAccesses += 1
        throw new Error('FORBIDDEN: app.deletedItems() must never be accessed')
      },
      mailFolders: appMailFolders,
      messages: appMessages,
      outgoingMessages,
      categories: categoriesCollection,
      Category: (props) => ({ __kind: 'category_spec', __props: { ...props } }),
      MailFolder: (props) => ({ __kind: 'mail_folder_spec', __props: { ...props } }),
      OutgoingMessage: (props) => ({ __kind: 'outgoing_spec', __props: { ...props } }),
      ToRecipient: (props) => ({ __kind: 'to_spec', __props: { ...props } }),
      CcRecipient: (props) => ({ __kind: 'cc_spec', __props: { ...props } }),
      BccRecipient: (props) => ({ __kind: 'bcc_spec', __props: { ...props } }),
      Attachment: (props) => ({ __kind: 'attachment_spec', __props: { ...props } }),
      replyTo(origProxy, opts = {}) {
        metrics.replyToCalls += 1
        const origRec = origProxy?.__rec
        if (!origRec) throw new Error('Error -1728: missing original message')
        const assignedAccId = useDefaultAccountForReplies ? defaultAccountId : origRec.accountId
        const assignedAcc = allAccounts.find((a) => a.id === assignedAccId)
        const draftsId = assignedAcc?.specialFolders?.drafts
        const draftsFolder = foldersById.get(draftsId)
        const id = ++nextLocalId
        const replyAll = Boolean(opts.replyToAll)
        const origSubj = origRec.subject || ''
        const subj = /^re:/i.test(origSubj) ? origSubj : `RE: ${origSubj}`
        const toList = origRec.sender?.address ? [{ ...origRec.sender }] : []
        const ccList = replyAll
          ? [
              ...origRec.toRecipients.filter((r) => r.address.toLowerCase() !== (assignedAcc?.email ?? '').toLowerCase()),
              ...origRec.ccRecipients,
            ].map((r) => ({ ...r }))
          : []
        const quoted = origRec.content || `<div><p>${origRec.plainTextContent}</p></div>`
        const newRec = {
          id,
          accountId: assignedAccId,
          folderId: draftsId,
          className: 'outgoing message',
          wasSent: false,
          isPartiallyDownloaded: false,
          isRead: true,
          isReadReceiptRequested: false,
          sendReadReceipt: false,
          todoFlag: 'not flagged',
          priority: 'priority normal',
          hasHtml: true,
          subject: subj,
          content: `<html><body><div class="outlook-quote">${quoted}</div></body></html>`,
          plainTextContent: '',
          headers: '',
          source: '',
          exchangeId: '',
          conversationId: origRec.conversationId,
          threadId: origRec.threadId,
          localThreadGuid: origRec.localThreadGuid,
          sender: { name: assignedAcc?.name ?? '', address: assignedAcc?.email ?? '' },
          toRecipients: toList,
          ccRecipients: ccList,
          bccRecipients: [],
          attachments: [],
          timeReceived: null,
          timeSent: null,
          modificationDate: new Date('2026-12-13T05:05:00.000Z'),
          __openingWindow: opts.openingWindow,
          __replyAll: replyAll,
        }
        messagesById.set(id, newRec)
        if (draftsFolder) draftsFolder.messages.push(newRec)
        return makeMessageProxy(newRec)
      },
      forward(origProxy) {
        const origRec = origProxy?.__rec
        if (!origRec) throw new Error('Error -1728: missing original message')
        const assignedAccId = useDefaultAccountForReplies ? defaultAccountId : origRec.accountId
        const assignedAcc = allAccounts.find((a) => a.id === assignedAccId)
        const draftsId = assignedAcc?.specialFolders?.drafts
        const draftsFolder = foldersById.get(draftsId)
        const id = ++nextLocalId
        const origSubj = origRec.subject || ''
        const subj = /^fw(?:d)?:/i.test(origSubj) ? origSubj : `FW: ${origSubj}`
        const quoted = origRec.content || `<div><p>${origRec.plainTextContent}</p></div>`
        const newRec = {
          id,
          accountId: assignedAccId,
          folderId: draftsId,
          className: 'outgoing message',
          wasSent: false,
          isPartiallyDownloaded: false,
          isRead: true,
          isReadReceiptRequested: false,
          sendReadReceipt: false,
          todoFlag: 'not flagged',
          priority: 'priority normal',
          hasHtml: true,
          subject: subj,
          content: `<html><body><div class="outlook-forward-quote">${quoted}</div></body></html>`,
          plainTextContent: '',
          headers: '',
          source: '',
          exchangeId: '',
          conversationId: origRec.conversationId,
          threadId: origRec.threadId,
          localThreadGuid: origRec.localThreadGuid,
          sender: { name: assignedAcc?.name ?? '', address: assignedAcc?.email ?? '' },
          toRecipients: [],
          ccRecipients: [],
          bccRecipients: [],
          attachments: (origRec.attachments ?? []).map((a) => ({ ...a })),
          timeReceived: null,
          timeSent: null,
          modificationDate: new Date('2026-12-13T05:06:00.000Z'),
        }
        messagesById.set(id, newRec)
        if (draftsFolder) draftsFolder.messages.push(newRec)
        return makeMessageProxy(newRec)
      },
      move(msgProxy, opts = {}) {
        metrics.moveCalls += 1
        const msgRec = msgProxy?.__rec
        const targetFolderRec = opts?.to?.__rec
        if (!msgRec || !targetFolderRec) throw new Error('Error -1728: invalid move')
        moveMessageRecord(msgRec.id, targetFolderRec.id)
        return makeMessageProxy(msgRec)
      },
      delete(obj) {
        if (obj?.__kind === 'recipient' || obj?.__kind === 'attachment') {
          const idx = obj.__list.indexOf(obj.__rec)
          if (idx >= 0) obj.__list.splice(idx, 1)
          return
        }
        throw new Error('FORBIDDEN: delete must only be called on recipients or attachments, never messages')
      },
      send() {
        metrics.forbiddenSendCalls += 1
        throw new Error('FORBIDDEN: app.send must never be called')
      },
      permanentlyDelete() {
        metrics.forbiddenPermanentDeleteCalls += 1
        throw new Error('FORBIDDEN: app.permanentlyDelete must never be called')
      },
    }
  }

  function hasLoneSurrogate(str) {
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0
        if (next < 0xdc00 || next > 0xdfff) return true
        i += 1
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true
      }
    }
    return false
  }

  function makeObjCNil() {
    // In real macOS JXA, ObjC nil bridges as a truthy callable object whose .isNil() is true
    // and ObjC.unwrap(nilObj) is undefined.
    const nilObj = function objcNil() {}
    nilObj.__objcNil = true
    nilObj.isNil = () => true
    return nilObj
  }

  function makeObjCString(str) {
    const raw = String(str)
    return {
      __objcValue: raw,
      isNil: () => false,
      dataUsingEncoding(encoding) {
        assert.equal(encoding, 4)
        if (hasLoneSurrogate(raw)) return makeObjCNil()
        const buf = Buffer.from(raw, 'utf8')
        return {
          isNil: () => false,
          get length() {
            return String(buf.byteLength)
          },
          __buf: buf,
        }
      },
    }
  }

  function createVmRunner({
    maxOutputFileBytes = 105 * 1024 * 1024,
    failOpenFileHandle = false,
    failTruncateError = null,
    failWriteError = null,
    failCloseError = null,
  } = {}) {
    return {
      async invoke(payload, opts = {}) {
        const signal = opts.signal
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        }
        const tempDir = await mkdtemp(join(tmpdir(), 'dsh-outlook-vm-'))
        try {
          await chmod(tempDir, 0o700)
          const reqPath = join(tempDir, 'request.json')
          const outputPath = opts.expectOutputFile ? join(tempDir, 'payload.bin') : undefined
          if (outputPath && opts.precreateOutputFile) {
            await writeFile(outputPath, '', { mode: 0o600 })
            await chmod(outputPath, 0o600)
          }
          const wirePayload = outputPath ? { ...payload, outputPath } : { ...payload }
          await writeFile(reqPath, JSON.stringify(wirePayload), { mode: 0o600 })

          const envMap = { DSH_OUTLOOK_REQ_FILE: reqPath }
          const sandbox = {
            Application(name) {
              assert.equal(name, 'Microsoft Outlook')
              return makeOutlookApp()
            },
            Path(p) {
              return { toString: () => String(p) }
            },
            ObjC: {
              import() {},
              unwrap(v) {
                if (!v) return v
                if (v.__objcNil) return undefined
                if (Object.hasOwn(v, '__objcValue')) return v.__objcValue
                return v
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
                          return Object.hasOwn(envMap, k) ? makeObjCString(envMap[k]) : makeObjCNil()
                        },
                      }
                    },
                  }
                },
              },
              NSString: {
                stringWithContentsOfFileEncodingError(p) {
                  try {
                    return makeObjCString(readFileSync(String(p), 'utf8'))
                  } catch {
                    return makeObjCNil()
                  }
                },
                stringWithString(str) {
                  return makeObjCString(str)
                },
              },
              NSFileHandle: {
                fileHandleForWritingAtPath(p) {
                  if (failOpenFileHandle || typeof p !== 'string' || !p) {
                    return makeObjCNil()
                  }
                  try {
                    accessSync(p, fsConstants.W_OK)
                  } catch {
                    return makeObjCNil()
                  }
                  metrics.fileHandleOpens += 1
                  let closed = false
                  return {
                    isNil: () => false,
                    truncateFileAtOffset(offset) {
                      if (closed) throw new Error('NSFileHandleOperationException: closed')
                      if (failTruncateError) throw new Error(failTruncateError)
                      truncateSync(p, offset)
                    },
                    writeData(data) {
                      if (closed) throw new Error('NSFileHandleOperationException: closed')
                      if (failWriteError) throw new Error(failWriteError)
                      writeFileSync(p, data.__buf)
                    },
                    // Faithful JXA Foundation bridge: 0-arg ObjC -[NSFileHandle closeFile]
                    // triggers on property access and evaluates to undefined (NOT a function).
                    get closeFile() {
                      if (!closed) {
                        closed = true
                        metrics.fileHandleCloses += 1
                      }
                      if (failCloseError) throw new Error(failCloseError)
                      return undefined
                    },
                  }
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
            const { mapOutlookError } = await import('../../src/outlook/errors.js')
            throw mapOutlookError(parsed.error, { op: payload?.op })
          }
          if (!outputPath) {
            return { data: parsed.data }
          }
          await chmod(outputPath, 0o600).catch(() => {})
          const info = await stat(outputPath)
          if (info.size > (opts.maxOutputFileBytes ?? maxOutputFileBytes)) {
            const { mapOutlookError } = await import('../../src/outlook/errors.js')
            throw mapOutlookError({ code: opts.outputTooLargeCode || 'ATT_TOO_LARGE' })
          }
          const outputBuffer = await readFile(outputPath)
          return { data: parsed.data, outputBuffer }
        } finally {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {})
        }
      },
    }
  }

  return {
    metrics,
    foldersById,
    messagesById,
    allAccounts,
    moveMessageRecord,
    createVmRunner,
  }
}

function makeRichWorkFixture(overrides = {}) {
  const rawMime1 = [
    'From: Jira Bot <jira@company.com>',
    'To: alice@company.com, team@company.com',
    'Cc: lead@company.com',
    'Subject: [JIRA] (CERT-101) AirPlay2 delay issue',
    'Message-ID: <cert-101-m1@company.com>',
    'Thread-Index: AQHthreadIndexRoot000000000001AAAA',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Status: Open -> Blocked',
    'Priority: High',
    'Assignee: alice@company.com',
    'Comment: Please submit fix plan by 2026-12-15.',
    'Audio sync blocked on firmware.',
  ].join('\r\n')

  const rawMime2 = [
    'From: alice@company.com',
    'To: jira@company.com',
    'Subject: RE: [JIRA] (CERT-101) AirPlay2 delay issue',
    'Message-ID: <cert-101-m2@company.com>',
    'In-Reply-To: <cert-101-m1@company.com>',
    'References: <cert-101-m1@company.com>',
    'Thread-Index: AQHthreadIndexRoot000000000001BBBB',
    '',
    'We reproduced the AirPlay2 issue and are preparing the fix.',
  ].join('\r\n')

  const rawMime3 = [
    'From: partner@vendor.com',
    'To: alice@company.com',
    'Subject: Widevine L1 weekly sync',
    'Message-ID: <wv-1@vendor.com>',
    '',
    'Widevine test logs uploaded. Please review by tomorrow.',
  ].join('\r\n')

  return createFakeOutlookEnvironment({
    defaultAccountId: 1,
    useDefaultAccountForReplies: true,
    ...overrides,
    accounts: [
      {
        id: 1,
        name: 'Default Personal',
        email: 'other@company.com',
        rootFolderId: 100,
        specialFolders: { inbox: 101, drafts: 102, sentItems: 103, deletedItems: 104 },
        folders: [
          { id: 101, parentId: 100, name: '收件箱' },
          { id: 102, parentId: 100, name: '草稿箱' },
          { id: 103, parentId: 100, name: '已发送' },
          { id: 104, parentId: 100, name: '已删除项目' },
        ],
        messages: [
          {
            id: 9001,
            folderId: 101,
            exchangeId: 'EX-OTHER-9001',
            subject: 'OTHER ACCOUNT SECRET',
            plainTextContent: 'DO NOT ACCESS OTHER ACCOUNT',
            sender: { name: 'Other', address: 'secret@other.com' },
            timeReceived: '2026-12-12T10:00:00.000Z',
          },
        ],
      },
      {
        id: 2,
        name: 'Work Exchange',
        email: 'alice@company.com',
        rootFolderId: 200,
        specialFolders: { inbox: 201, drafts: 202, sentItems: 203, deletedItems: 204 },
        folders: [
          { id: 201, parentId: 200, name: '收件箱' },
          { id: 202, parentId: 200, name: '草稿箱' },
          { id: 203, parentId: 200, name: '已发送' },
          { id: 204, parentId: 200, name: '已删除项目' },
          { id: 2041, parentId: 204, name: '旧回收' },
          { id: 205, parentId: 200, name: '认证项目' },
          { id: 206, parentId: 205, name: 'Widevine' },
          { id: 207, parentId: 200, name: '人事资料' },
          // Unsafe folders that must be excluded & fail closed:
          { id: 250, parentId: 200, name: 'Bad/Slash' },
          { id: 251, parentId: 9999, name: 'UnknownParentFolder', topLevel: true },
          { id: 252, parentId: 200, name: 'DupFolder' },
          { id: 253, parentId: 200, name: 'dupfolder' },
        ],
        messages: [
          {
            id: 1001,
            folderId: 201,
            exchangeId: 'EX-1001',
            conversationId: 700,
            subject: '[JIRA] (CERT-101) AirPlay2 delay issue',
            plainTextContent: 'Status: Open -> Blocked\nPriority: High\nAssignee: alice@company.com\nComment: Please submit fix plan by 2026-12-15.\nAudio sync blocked on firmware.',
            content: '<html><body><p>Status: Open -&gt; Blocked</p><img src="cid:logo+1(a).png@01D"/><p>Audio sync blocked on firmware.</p></body></html>',
            hasHtml: true,
            headers: rawMime1.split('\r\n\r\n')[0],
            source: rawMime1,
            sender: { name: 'Jira Bot', address: 'jira@company.com' },
            toRecipients: [{ name: 'Alice', address: 'alice@company.com' }, { name: 'Team', address: 'team@company.com' }],
            ccRecipients: [{ name: 'Lead', address: 'lead@company.com' }],
            attachments: [
              { name: 'logo+1(a).png', contentType: 'image/png', bytes: Buffer.from('PNGDATA') },
              { name: 'report.txt', contentType: 'text/plain', bytes: Buffer.from('hello world') },
            ],
            timeReceived: '2026-12-12T10:00:00.000Z',
            timeSent: '2026-12-12T09:59:55.000Z',
            isRead: false,
            isReadReceiptRequested: true,
            priority: 'priority high',
          },
          {
            id: 1002,
            folderId: 203,
            className: 'outgoing message',
            wasSent: true,
            exchangeId: 'EX-1002',
            conversationId: 700,
            subject: 'RE: [JIRA] (CERT-101) AirPlay2 delay issue',
            plainTextContent: 'We reproduced the AirPlay2 issue and are preparing the fix.',
            content: '<p>We reproduced the AirPlay2 issue and are preparing the fix.</p>',
            hasHtml: true,
            headers: rawMime2.split('\r\n\r\n')[0],
            source: rawMime2,
            sender: { name: 'Alice', address: 'alice@company.com' },
            toRecipients: [{ name: 'Jira Bot', address: 'jira@company.com' }],
            timeReceived: null, // Sent folder email with only timeSent
            timeSent: '2026-12-12T11:00:00.000Z',
            isRead: true,
            priority: 'priority normal',
          },
          {
            id: 1003,
            folderId: 206,
            exchangeId: 'EX-1003',
            conversationId: 701,
            subject: 'Widevine L1 weekly sync',
            plainTextContent: 'Widevine test logs uploaded. Please review by tomorrow.',
            headers: rawMime3.split('\r\n\r\n')[0],
            source: rawMime3,
            sender: { name: 'Partner', address: 'partner@vendor.com' },
            toRecipients: [{ name: 'Alice', address: 'alice@company.com' }],
            timeReceived: '2026-12-11T08:00:00.000Z',
            timeSent: '2026-12-11T07:59:00.000Z',
            isRead: true,
            priority: 'priority normal',
          },
          {
            id: 1004,
            folderId: 201,
            exchangeId: 'EX-1004-PARTIAL',
            isPartiallyDownloaded: true,
            subject: 'Partially cached header only',
            plainTextContent: '',
            sender: { name: 'Notice', address: 'notice@company.com' },
            timeReceived: '2026-12-12T12:00:00.000Z',
            isRead: false,
            priority: 'priority normal',
          },
          {
            id: 1005,
            folderId: 207, // Restricted HR folder
            exchangeId: 'EX-1005-HR',
            conversationId: 702,
            subject: 'CONFIDENTIAL SALARY LETTER',
            plainTextContent: 'TOP SECRET COMPENSATION',
            headers: 'Message-ID: <hr-1@company.com>\r\n',
            source: 'Subject: CONFIDENTIAL SALARY LETTER\r\n\r\nTOP SECRET COMPENSATION',
            sender: { name: 'HR', address: 'hr-secret@company.com' },
            toRecipients: [{ name: 'Alice', address: 'alice@company.com' }],
            timeReceived: '2026-12-12T09:00:00.000Z',
            isRead: false,
            priority: 'priority normal',
          },
          {
            id: 1006,
            folderId: 204, // Already inside Deleted Items
            exchangeId: 'EX-1006-TRASH',
            subject: 'Already deleted item',
            plainTextContent: 'in trash',
            timeReceived: '2026-12-10T09:00:00.000Z',
            isRead: true,
          },
          {
            id: 1007,
            folderId: 2041, // Inside subfolder of Deleted Items
            exchangeId: 'EX-1007-SUBTRASH',
            subject: 'Subfolder in trash',
            plainTextContent: 'in subtrash',
            timeReceived: '2026-12-10T08:00:00.000Z',
            isRead: true,
          },
          {
            id: 1008,
            folderId: 250, // Inside separator-ambiguous folder Bad/Slash
            exchangeId: 'EX-1008-UNSAFE',
            subject: 'Inside slash folder',
            plainTextContent: 'unsafe folder content',
            timeReceived: '2026-12-12T07:00:00.000Z',
            isRead: true,
          },
        ],
      },
    ],
  })
}

test('createOutlookClient validates email, binds exact account, rejects ambiguous/missing/not-running Outlook, and caches folders single-flight', async () => {
  assert.throws(
    () => createOutlookClient({ email: '' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
  )
  assert.throws(
    () => createOutlookClient({ email: 'not-an-email' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
  )

  const env = makeRichWorkFixture()
  const client = createOutlookClient({
    email: 'ALICE@company.com',
    timeoutMs: 10000,
    access: { mode: 'blacklist', folders: ['人事资料'], emergencyLock: false },
    runner: env.createVmRunner(),
  })

  // Concurrent calls coalesce into 1 folder enumeration; unsafe folders excluded!
  const [f1, f2] = await Promise.all([client.findFolders(), client.findFolders()])
  assert.equal(env.metrics.folderEnumerations, 1)
  assert.equal(env.metrics.defaultAccountAccesses, 0)
  const names = f1.folders.map((f) => f.name)
  assert.ok(names.includes('收件箱'))
  assert.ok(names.includes('Widevine'))
  assert.ok(!names.includes('Bad/Slash'))
  assert.ok(!names.includes('UnknownParentFolder'))
  assert.ok(!names.includes('DupFolder'))
  assert.ok(!names.includes('dupfolder'))
  assert.equal(f2.folders.length, f1.folders.length)

  // Missing account -> AUTH_001
  const missingClient = createOutlookClient({ email: 'nobody@company.com', runner: env.createVmRunner() })
  await assert.rejects(
    () => missingClient.findFolders(),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
  )

  // Duplicate Exchange account with identical email -> AUTH_001
  const dupEnv = createFakeOutlookEnvironment({
    accounts: [
      { id: 1, email: 'dup@company.com', rootFolderId: 10, folders: [] },
      { id: 2, email: 'DUP@company.com', rootFolderId: 20, folders: [] },
    ],
  })
  const dupClient = createOutlookClient({ email: 'dup@company.com', runner: dupEnv.createVmRunner() })
  await assert.rejects(
    () => dupClient.findFolders(),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
  )

  // Outlook not running -> NET_001
  const stoppedEnv = createFakeOutlookEnvironment({ running: false, accounts: [] })
  const stoppedClient = createOutlookClient({ email: 'alice@company.com', runner: stoppedEnv.createVmRunner() })
  await assert.rejects(
    () => stoppedClient.findFolders(),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.category === 'outlook_not_running',
  )
})

test('adapter rejects cross-account, unsafe folders, restricted folders, partial downloads, live relocation, and emergency lock', async () => {
  const env = makeRichWorkFixture()
  const access = { mode: 'whitelist', folders: ['收件箱', '已发送', '认证项目/Widevine'], emergencyLock: false }
  const client = createOutlookClient({
    email: 'alice@company.com',
    access,
    runner: env.createVmRunner(),
  })

  // 1. Cross-account IDs rejected immediately with PERM_001
  const otherFolderId = encodeFolderId(1, 101)
  const otherMsgId = encodeMessageId({ accountId: 1, folderLocalId: 101, messageLocalId: 9001, exchangeId: 'EX-OTHER-9001' })
  await assert.rejects(
    () => client.findItems(otherFolderId, {}),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  await assert.rejects(
    () => client.getItem(otherMsgId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )

  // 2. Unsafe folder (separator ambiguity / unknown parent / duplicate path) rejected with PERM_001
  for (const unsafeLocalId of [250, 251, 252, 253]) {
    await assert.rejects(
      () => client.findItems(encodeFolderId(2, unsafeLocalId), {}),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
  }
  const unsafeMsgId = encodeMessageId({ accountId: 2, folderLocalId: 250, messageLocalId: 1008, exchangeId: 'EX-1008-UNSAFE' })
  await assert.rejects(
    () => client.getItem(unsafeMsgId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )

  // 3. Restricted HR folder rejected with PERM_001 without reading body
  const hrMsgId = encodeMessageId({ accountId: 2, folderLocalId: 207, messageLocalId: 1005, exchangeId: 'EX-1005-HR' })
  await assert.rejects(
    () => client.getItem(hrMsgId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(env.metrics.plainTextReadsById.get(1005) ?? 0, 0)
  assert.equal(env.metrics.contentReadsById.get(1005) ?? 0, 0)

  // 4. Partially downloaded message excluded from findItems/listFolderItemsPage and rejected on getItem/getItemMime/getItemExportMeta
  const inboxId = encodeFolderId(2, 201)
  const listed = await client.findItems(inboxId, { limit: 20 })
  assert.equal(listed.items.length, 1)
  assert.equal(parseMessageId(listed.items[0].id).messageLocalId, 1001)

  const partialId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 1004, exchangeId: 'EX-1004-PARTIAL' })
  await assert.rejects(
    () => client.getItem(partialId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001 && err.details.partially_downloaded === true,
  )
  await assert.rejects(
    () => client.getItemMime(partialId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
  )
  await assert.rejects(
    () => client.getItemExportMeta(partialId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
  )

  // 5. Live relocation of allowed email into restricted HR folder -> fails closed with PERM_001 without reading body!
  const origInboxId = listed.items[0].id
  env.moveMessageRecord(1001, 207) // Moved into HR after ID was obtained
  const readsBeforeReloc = env.metrics.plainTextReadsById.get(1001) ?? 0
  await assert.rejects(
    () => client.getItem(origInboxId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(env.metrics.plainTextReadsById.get(1001) ?? 0, readsBeforeReloc)

  // 6. Emergency lock rejects before any bridge invocation
  let invoked = 0
  const lockedClient = createOutlookClient({
    email: 'alice@company.com',
    access: { mode: 'blacklist', folders: [], emergencyLock: true },
    runner: {
      async invoke() {
        invoked += 1
        throw new Error('should not invoke under emergency lock')
      },
    },
  })
  await assert.rejects(
    () => lockedClient.findItems(inboxId, {}),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  await assert.rejects(
    () => lockedClient.saveDraft({ to: ['a@b.com'], subject: 'x', bodyText: 'y' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(invoked, 0)
})

test('large mailbox (2000 messages) avoids O(N) body extraction on search, query, and backup pagination', async () => {
  const bulkMessages = []
  const baseMs = Date.parse('2026-12-12T00:00:00.000Z')
  for (let i = 1; i <= 2000; i += 1) {
    bulkMessages.push({
      id: 10000 + i,
      folderId: 201,
      exchangeId: `EX-BULK-${i}`,
      subject: i === 1995 ? 'Special Widevine Target' : `Routine update #${i}`,
      plainTextContent: i === 1990 ? 'Contains secret keyword MAGIC_TOKEN_42 inside body' : `Body text for message ${i}`,
      headers: `Message-ID: <bulk-${i}@company.com>\r\n`,
      sender: { name: `User ${i}`, address: i % 100 === 0 ? 'vip@company.com' : `u${i}@company.com` },
      toRecipients: [{ name: 'Alice', address: 'alice@company.com' }],
      ccRecipients: i === 1995 ? [{ name: 'PM', address: 'pm@company.com' }] : [],
      attachments: i === 1995 ? [{ name: 'spec.pdf', contentType: 'application/pdf', bytes: Buffer.from('PDF') }] : [],
      timeReceived: new Date(baseMs + i * 60_000).toISOString(),
      isRead: i % 2 === 0,
      priority: i === 1995 ? 'priority high' : 'priority normal',
    })
  }

  const env = createFakeOutlookEnvironment({
    supportsWhosePlainText: true,
    accounts: [
      {
        id: 2,
        email: 'alice@company.com',
        rootFolderId: 200,
        specialFolders: { inbox: 201, drafts: 202, sentItems: 203, deletedItems: 204 },
        folders: [
          { id: 201, parentId: 200, name: '收件箱' },
          { id: 202, parentId: 200, name: '草稿箱' },
          { id: 203, parentId: 200, name: '已发送' },
          { id: 204, parentId: 200, name: '已删除项目' },
        ],
        messages: bulkMessages,
      },
    ],
  })

  const client = createOutlookClient({
    email: 'alice@company.com',
    access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    runner: env.createVmRunner(),
  })
  const inboxId = encodeFolderId(2, 201)

  // 1. Recent search (limit: 15) on 2000 messages -> reads <= 15 bodies!
  const recent = await client.findItems(inboxId, { limit: 15 })
  assert.equal(recent.items.length, 15)
  assert.equal(recent.total, 2000)
  assert.equal(parseMessageId(recent.items[0].id).messageLocalId, 12000) // newest first
  assert.ok(env.metrics.plainTextReads <= 15, `expected <= 15 body reads, got ${env.metrics.plainTextReads}`)
  assert.equal(env.metrics.sourceReads, 0)

  // 2. Native body query search on 2000 messages -> matches 1 message, reads ONLY 1 body!
  const beforeQueryReads = env.metrics.plainTextReads
  const queryRes = await client.findItems(inboxId, { query: 'MAGIC_TOKEN_42', limit: 10 })
  assert.equal(queryRes.items.length, 1)
  assert.equal(parseMessageId(queryRes.items[0].id).messageLocalId, 11990)
  assert.ok(env.metrics.plainTextReads - beforeQueryReads <= 2, 'native whose query must not scan 2000 bodies')

  // 3. Combined cc + hasAttachments + importantOnly filter
  const combo = await client.findItems(inboxId, { cc: 'pm@company.com', hasAttachments: true, importantOnly: true, limit: 10 })
  assert.equal(combo.items.length, 1)
  assert.equal(combo.items[0].subject, 'Special Widevine Target')

  // 4. Backup pagination on 2000 messages reads ZERO bodies and ZERO sources!
  const beforePageBodyReads = env.metrics.plainTextReads
  const page1 = await client.listFolderItemsPage(inboxId, { offset: 0, pageSize: 25 })
  assert.equal(page1.items.length, 25)
  assert.equal(page1.totalCount, 2000)
  assert.equal(page1.moreAvailable, true)
  assert.equal(page1.nextOffset, 25)
  assert.equal(env.metrics.plainTextReads, beforePageBodyReads)
  assert.equal(env.metrics.sourceReads, 0)
})

test('thread reconstruction supports native conversationId, header-based fallback, and rejects entire thread if any member is restricted or unsafe', async () => {
  // 1. Header-based fallback (supportsNativeConversationId: false) with unrelated same-subject email excluded
  const envFallback = makeRichWorkFixture({ supportsNativeConversationId: false })
  // Add an unrelated email with the same normalized subject but disjoint Message-ID / Thread-Index
  envFallback.foldersById.get(201).messages.push({
    id: 1099,
    accountId: 2,
    folderId: 201,
    className: 'incoming message',
    wasSent: false,
    isPartiallyDownloaded: false,
    isRead: true,
    todoFlag: 'not flagged',
    priority: 'priority normal',
    hasHtml: false,
    subject: 'Re: [JIRA] (CERT-101) AirPlay2 delay issue',
    plainTextContent: 'Unrelated thread with similar subject',
    content: '',
    headers: 'Message-ID: <unrelated-999@other.org>\r\nThread-Index: AQHdifferentRoot99999999999999AAAA\r\n',
    source: '',
    exchangeId: 'EX-UNRELATED',
    sender: { name: 'Other', address: 'other@other.org' },
    toRecipients: [],
    ccRecipients: [],
    bccRecipients: [],
    attachments: [],
    timeReceived: new Date('2026-12-12T13:00:00.000Z'),
    timeSent: new Date('2026-12-12T13:00:00.000Z'),
    modificationDate: new Date('2026-12-12T13:00:00.000Z'),
  })
  envFallback.messagesById.set(1099, envFallback.foldersById.get(201).messages.at(-1))

  const clientFallback = createOutlookClient({
    email: 'alice@company.com',
    access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
    runner: envFallback.createVmRunner(),
  })
  const anchorId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 1001, exchangeId: 'EX-1001' })
  const anchor = await clientFallback.getItem(anchorId)
  const members = await clientFallback.findConversationItems(anchor.conversationId)
  assert.deepEqual(
    members.map((m) => m.messageId).sort(),
    ['<cert-101-m1@company.com>', '<cert-101-m2@company.com>'],
  )

  // 2. All-or-nothing security: add a 3rd reply in RESTRICTED HR folder -> whole thread rejected with PERM_001 without reading HR body!
  const hrReplyRec = {
    id: 1100,
    accountId: 2,
    folderId: 207, // HR restricted
    className: 'incoming message',
    wasSent: false,
    isPartiallyDownloaded: false,
    isRead: false,
    todoFlag: 'not flagged',
    priority: 'priority normal',
    hasHtml: false,
    subject: 'RE: [JIRA] (CERT-101) AirPlay2 delay issue',
    plainTextContent: 'HR RESTRICTED REPLY SECRET',
    content: '',
    headers: 'Message-ID: <cert-101-m3-hr@company.com>\r\nReferences: <cert-101-m2@company.com>\r\n',
    source: '',
    exchangeId: 'EX-HR-THREAD',
    conversationId: 700,
    sender: { name: 'HR', address: 'hr@company.com' },
    toRecipients: [],
    ccRecipients: [],
    bccRecipients: [],
    attachments: [],
    timeReceived: new Date('2026-12-12T14:00:00.000Z'),
    timeSent: new Date('2026-12-12T14:00:00.000Z'),
    modificationDate: new Date('2026-12-12T14:00:00.000Z'),
  }
  envFallback.foldersById.get(207).messages.push(hrReplyRec)
  envFallback.messagesById.set(1100, hrReplyRec)

  await assert.rejects(
    () => clientFallback.findConversationItems(anchor.conversationId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(envFallback.metrics.plainTextReadsById.get(1100) ?? 0, 0)
  assert.equal(envFallback.metrics.contentReadsById.get(1100) ?? 0, 0)
})

test('drafts, native reply/reply-all, updates, mark, move, recoverable delete, and no-retry-on-write guarantees', async () => {
  const env = makeRichWorkFixture({ useDefaultAccountForReplies: true })
  const client = createOutlookClient({
    email: 'alice@company.com',
    access: { mode: 'blacklist', folders: ['人事资料'], emergencyLock: false },
    runner: env.createVmRunner(),
  })

  // 1. saveDraft creates draft without exchangeId and WITHOUT calling .save() (-1701 trap)
  const created = await client.saveDraft({
    to: ['Support <support@apple.com>'],
    cc: ['pm@company.com'],
    bcc: ['audit@company.com'],
    subject: 'Draft Follow-up',
    bodyText: 'Hello <Team> & "All"\nLine 2',
  })
  assert.equal(env.metrics.saveWithoutFileAttempts, 0)
  assert.equal(env.metrics.forbiddenSendCalls, 0)
  const parsedDraft = parseMessageId(created.draftId)
  assert.equal(parsedDraft.accountId, 2)
  assert.equal(parsedDraft.folderLocalId, 202)
  assert.equal(parsedDraft.exchangeIdHash, '') // brand-new draft has no Exchange ID yet

  // 2. updateDraft works BEFORE exchangeId syncs, AND ALSO AFTER Outlook syncs an exchangeId!
  const u1 = await client.updateDraft(created.draftId, { subject: 'Updated Before Sync' })
  assert.equal(env.messagesById.get(parsedDraft.messageLocalId).subject, 'Updated Before Sync')
  assert.equal(parseMessageId(u1.draftId).messageLocalId, parsedDraft.messageLocalId)

  // Simulate Outlook syncing Exchange ID onto the draft later
  env.messagesById.get(parsedDraft.messageLocalId).exchangeId = 'EX-SYNCED-DRAFT-99'
  const u2 = await client.updateDraft(created.draftId, {
    to: ['new@apple.com'],
    cc: [],
    bodyText: 'Updated body',
  })
  assert.ok(parseMessageId(u2.draftId).exchangeIdHash.length === 16)
  assert.deepEqual(env.messagesById.get(parsedDraft.messageLocalId).toRecipients.map((r) => r.address), ['new@apple.com'])
  assert.deepEqual(env.messagesById.get(parsedDraft.messageLocalId).ccRecipients, [])

  // 3. updateDraft / deleteDraft reject non-drafts (received or sent) with PERM_001
  const inboxMsgId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 1001, exchangeId: 'EX-1001' })
  const sentMsgId = encodeMessageId({ accountId: 2, folderLocalId: 203, messageLocalId: 1002, exchangeId: 'EX-1002' })
  await assert.rejects(
    () => client.updateDraft(inboxMsgId, { subject: 'Hack' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  await assert.rejects(
    () => client.deleteDraft(sentMsgId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )

  // 4. Native createReplyDraft (Reply All) overrides Outlook's defaultAccount preference, preserves quote, clears Cc when cc:[]
  const replyRes = await client.createReplyDraft({
    emailId: inboxMsgId,
    replyAll: true,
    bodyText: 'Got it, fixing now.',
    cc: [],
    bcc: ['audit@company.com'],
  })
  const replyLocalId = parseMessageId(replyRes.draftId).messageLocalId
  const replyRec = env.messagesById.get(replyLocalId)
  assert.equal(replyRec.accountId, 2) // Rebound from defaultAccount(1) to targetAccount(2)!
  assert.equal(replyRec.folderId, 202) // Stored in targetAccount's Drafts!
  assert.equal(replyRec.__openingWindow, false)
  assert.equal(replyRec.__replyAll, true)
  assert.match(replyRec.content, /Got it, fixing now\./)
  assert.match(replyRec.content, /outlook-quote/)
  assert.deepEqual(replyRes.to, ['jira@company.com'])
  assert.deepEqual(replyRes.cc, [])
  assert.deepEqual(replyRec.bccRecipients.map((r) => r.address), ['audit@company.com'])

  // 5. Replying to a draft is rejected
  await assert.rejects(
    () => client.createReplyDraft({ emailId: u2.draftId, bodyText: 'nope' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )

  // 6. deleteDraft moves draft to targetAccount.deletedItems()
  await client.deleteDraft(u2.draftId)
  assert.equal(env.messagesById.get(parsedDraft.messageLocalId).folderId, 204)

  // 7. markItem marks read without sending read receipt + toggles todoFlag + sets/clears categories & importance
  await client.markItem(inboxMsgId, { isRead: true, isFlagged: true, importance: 'high', categories: ['Widevine', 'Urgent'] })
  assert.equal(env.messagesById.get(1001).isRead, true)
  assert.equal(env.messagesById.get(1001).sendReadReceipt, false)
  assert.equal(env.messagesById.get(1001).todoFlag, 'not completed')
  assert.equal(env.messagesById.get(1001).priority, 'priority high')
  assert.deepEqual(env.messagesById.get(1001).categories.map((c) => c.name), ['Widevine', 'Urgent'])

  const detailWithCats = await client.getItem(inboxMsgId)
  assert.deepEqual(detailWithCats.categories, ['Widevine', 'Urgent'])
  assert.equal(detailWithCats.importance, 'high')

  await client.markItem(inboxMsgId, { isFlagged: false, categories: [], importance: 'low' })
  assert.equal(env.messagesById.get(1001).todoFlag, 'not flagged')
  assert.equal(env.messagesById.get(1001).priority, 'priority low')
  assert.deepEqual(env.messagesById.get(1001).categories, [])

  // 7b. findFolders({ includeCounts: true }) & createFolder in Outlook JXA
  const counted = await client.findFolders(undefined, { includeCounts: true })
  const inboxRaw = counted.folders.find((f) => f.name === '收件箱')
  assert.equal(inboxRaw.unreadCount, 1)
  assert.equal(inboxRaw.totalCount, 2)

  const inboxFid = encodeFolderId(2, 201)
  const createdSub = await client.createFolder(inboxFid, '2026-Q4')
  assert.equal(createdSub.name, '2026-Q4')
  assert.ok(createdSub.id.startsWith('ol:f:v1:2:'))
  await assert.rejects(
    () => client.createFolder(inboxFid, '2026-q4'),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
  )

  // 8. deleteItem rejects messages ALREADY in Deleted Items or its subfolder with PERM_001!
  const inTrashId = encodeMessageId({ accountId: 2, folderLocalId: 204, messageLocalId: 1006, exchangeId: 'EX-1006-TRASH' })
  const inSubTrashId = encodeMessageId({ accountId: 2, folderLocalId: 2041, messageLocalId: 1007, exchangeId: 'EX-1007-SUBTRASH' })
  await assert.rejects(
    () => client.deleteItem(inTrashId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'already_in_deleted_items',
  )
  await assert.rejects(
    () => client.deleteItem(inSubTrashId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'already_in_deleted_items',
  )

  // 9. deleteItem on normal email moves to Deleted Items, never calls permanentlyDelete
  await client.deleteItem(inboxMsgId)
  assert.equal(env.messagesById.get(1001).folderId, 204)
  assert.equal(env.metrics.forbiddenPermanentDeleteCalls, 0)
  assert.equal(env.metrics.forbiddenSendCalls, 0)
  assert.equal(env.metrics.saveWithoutFileAttempts, 0)

  // 10. Write operations NEVER retry automatically on timeout!
  const writeOps = [
    (c) => c.saveDraft({ to: ['a@b.com'], subject: 'S', bodyText: 'B' }),
    (c) => c.createReplyDraft({ emailId: sentMsgId, bodyText: 'R' }),
    (c) => c.updateDraft(replyRes.draftId, { subject: 'S2' }),
    (c) => c.deleteDraft(replyRes.draftId),
    (c) => c.moveItem(sentMsgId, encodeFolderId(2, 206)),
    (c) => c.markItem(sentMsgId, { isRead: false }),
    (c) => c.deleteItem(sentMsgId),
  ]
  for (const runOp of writeOps) {
    let writeInvokeCount = 0
    const vmRunner = env.createVmRunner()
    const timeoutOnWriteClient = createOutlookClient({
      email: 'alice@company.com',
      runner: {
        async invoke(payload, opts) {
          if (payload.op === 'listFolders') return vmRunner.invoke(payload, opts)
          writeInvokeCount += 1
          throw new ExchangeError(ERROR_CODES.NET_001, '本地 Microsoft Outlook 响应超时', { category: 'timeout' })
        },
      },
    })
    await assert.rejects(
      () => runOp(timeoutOnWriteClient),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.category === 'timeout',
    )
    assert.equal(writeInvokeCount, 1, 'write operation must NEVER auto-retry on timeout')
  }
})

test('all 16 exchange_* tools AND runLocalBackup execute end-to-end through createOutlookClient and the real JXA bridge script', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-outlook-e2e-'))
  try {
    const env = makeRichWorkFixture()
    const statePath = join(dir, 'state.json')
    const auditPath = join(dir, 'audit.jsonl')
    const activityPath = join(dir, 'activity.jsonl')
    const access = { mode: 'whitelist', folders: ['收件箱', '草稿箱', '已发送', '认证项目/Widevine'], emergencyLock: false }

    await writeState(statePath, {
      version: '1.1.0',
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'alice@company.com',
        domain: 'CORP',
        username: 'alice',
      },
      access,
    })

    const vmRunner = env.createVmRunner()
    const tools = createExchangeTools({
      ctx: {},
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxAttachmentBytes: 25 * 1024 * 1024,
        maxEmailExportMb: 50,
        maxEmailExportBytes: 50 * 1024 * 1024,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
        dataDir: dir,
      },
      statePath,
      auditPath,
      activityPath,
      clientFactory: () => createOutlookClient({
        email: 'alice@company.com',
        timeoutMs: 10000,
        access,
        runner: vmRunner,
      }),
      getPasswordFn: async () => 'unused-in-outlook-mode',
      nowFn: () => new Date('2026-12-13T00:00:00.000Z'),
    })

    assert.equal(tools.length, 16)
    const byName = new Map(tools.map((t) => [t.name, t]))
    const exec = { signal: new AbortController().signal }

    // 1. exchange_list_folders (with counts on readable folders only) & exchange_create_folder
    const foldersRes = await byName.get('exchange_list_folders').execute({ readable_only: false, include_counts: true }, exec)
    const inboxFolderRes = foldersRes.folders.find((f) => f.path === '收件箱')
    const hrFolderRes = foldersRes.folders.find((f) => f.path === '人事资料')
    assert.ok(inboxFolderRes && inboxFolderRes.readable === true && typeof inboxFolderRes.unread_count === 'number')
    assert.ok(hrFolderRes && hrFolderRes.readable === false && !('unread_count' in hrFolderRes) && !('total_count' in hrFolderRes))

    const createdFolderRes = await byName.get('exchange_create_folder').execute({
      parent_folder: '认证项目/Widevine',
      folder_name: '2026-Q4',
    }, exec)
    assert.equal(createdFolderRes.path, '认证项目/Widevine/2026-Q4')
    assert.equal(createdFolderRes.readable, false)
    assert.ok(createdFolderRes.authorization_hint)

    // 2. exchange_search_emails (all permitted folders '*' + filters)
    const searchRes = await byName.get('exchange_search_emails').execute({ query: 'AirPlay2', has_attachments: true }, exec)
    assert.equal(searchRes.emails.length, 1)
    const targetEmailId = searchRes.emails[0].id

    // 3. exchange_read_email (detects inline cid: image vs regular attachment!)
    const detail = await byName.get('exchange_read_email').execute({ email_id: targetEmailId, mark_as_read: false }, exec)
    assert.equal(detail.folder, '收件箱')
    assert.equal(detail.attachments.length, 2)
    const inlineAtt = detail.attachments.find((a) => a.name === 'logo+1(a).png')
    const fileAtt = detail.attachments.find((a) => a.name === 'report.txt')
    assert.equal(inlineAtt.is_inline, true)
    assert.equal(fileAtt.is_inline, false)

    // 4. exchange_list_recent_emails
    const recentRes = await byName.get('exchange_list_recent_emails').execute({ days: 7, limit: 10 }, exec)
    assert.equal(recentRes.emails.length, 3)

    // 5. exchange_get_thread (before leaving an unwhitelisted reply draft in 草稿箱)
    const threadRes = await byName.get('exchange_get_thread').execute({ email_id: targetEmailId }, exec)
    assert.equal(threadRes.emails.length, 2)
    assert.equal(threadRes.emails[0].message_id, '<cert-101-m1@company.com>')
    assert.equal(threadRes.emails[1].message_id, '<cert-101-m2@company.com>')

    // 6. exchange_save_draft
    const savedDraft = await byName.get('exchange_save_draft').execute({
      to: ['support@apple.com'],
      subject: 'Outlook Mode Draft',
      body_text: 'Draft body',
      importance: 'high',
      categories: ['Cert'],
    }, exec)
    assert.ok(savedDraft.draft_id.startsWith('ol:m:v1:'))
    const draftDetail = await byName.get('exchange_read_email').execute({ email_id: savedDraft.draft_id, mark_as_read: false }, exec)
    assert.deepEqual(draftDetail.categories, ['Cert'])

    // 7. exchange_reply_draft
    const replyDraftRes = await byName.get('exchange_reply_draft').execute({
      email_id: targetEmailId,
      body_text: 'Thanks, we are checking.',
      reply_all: true,
    }, exec)
    assert.equal(replyDraftRes.reply_all, true)
    assert.match(replyDraftRes.subject, /AirPlay2/)

    // 7b. exchange_forward_draft
    const fwdDraftRes = await byName.get('exchange_forward_draft').execute({
      email_id: targetEmailId,
      to: ['partner@vendor.com'],
      body_text: 'FYI attached.',
    }, exec)
    assert.match(fwdDraftRes.subject, /^FW: /)
    assert.deepEqual(fwdDraftRes.to, ['partner@vendor.com'])

    // 8. exchange_update_draft
    const updatedDraft = await byName.get('exchange_update_draft').execute({
      draft_id: savedDraft.draft_id,
      subject: 'Outlook Mode Draft v2',
    }, exec)
    assert.ok(updatedDraft.draft_id)

    // 9. exchange_delete_draft (delete test drafts so thread remains in whitelisted folders & backup count stays clean)
    const deletedDraft = await byName.get('exchange_delete_draft').execute({ draft_id: updatedDraft.draft_id }, exec)
    assert.deepEqual(deletedDraft, { deleted: true })
    await byName.get('exchange_delete_draft').execute({ draft_id: replyDraftRes.draft_id }, exec)
    await byName.get('exchange_delete_draft').execute({ draft_id: fwdDraftRes.draft_id }, exec)
    // Remove deleted reply/forward drafts from Deleted Items so the thread stays within whitelisted folders (Deleted Items is not whitelisted)
    const delFolder = env.foldersById.get(204)
    const replyLocalId = parseMessageId(replyDraftRes.draft_id).messageLocalId
    const fwdLocalId = parseMessageId(fwdDraftRes.draft_id).messageLocalId
    delFolder.messages = delFolder.messages.filter((m) => m.id !== replyLocalId && m.id !== fwdLocalId)

    // 13. exchange_download_attachment
    const attOutDir = join(dir, 'att-out')
    const dlRes = await byName.get('exchange_download_attachment').execute({
      email_id: targetEmailId,
      attachment_id: fileAtt.id,
      save_path: `${attOutDir}/`,
    }, exec)
    assert.equal(dlRes.size, 11)
    assert.equal(Buffer.from(dlRes.content_base64, 'base64').toString('utf8'), 'hello world')

    // 14. exchange_save_email (with include_attachments: true -> skips inline logo+1(a).png, saves report.txt!)
    const emlOutDir = `${join(dir, 'eml-out')}/`
    const saveEmailRes = await byName.get('exchange_save_email').execute({
      email_id: targetEmailId,
      save_path: emlOutDir,
      include_attachments: true,
    }, exec)
    assert.equal(saveEmailRes.content_type, 'message/rfc822')
    assert.equal(saveEmailRes.attachments.length, 1)
    assert.equal(saveEmailRes.attachments[0].file_name, 'report.txt')
    assert.equal(await readFile(saveEmailRes.attachments[0].file_path, 'utf8'), 'hello world')
    assert.match(await readFile(saveEmailRes.file_path, 'utf8'), /Audio sync blocked/)

    // 15. exchange_mark_email
    const markRes = await byName.get('exchange_mark_email').execute({
      email_id: targetEmailId,
      is_read: true,
      is_flagged: true,
    }, exec)
    assert.deepEqual(markRes, { updated: true })

    // 16. exchange_move_email
    const moveRes = await byName.get('exchange_move_email').execute({
      email_id: targetEmailId,
      target_folder: '认证项目/Widevine',
    }, exec)
    assert.deepEqual(moveRes, { moved: true })

    // 17. exchange_delete_email (permanent: true rejected with PERM_001; permanent: false moves to Deleted Items)
    await assert.rejects(
      () => byName.get('exchange_delete_email').execute({ email_id: targetEmailId, permanent: true }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    const delRes = await byName.get('exchange_delete_email').execute({ email_id: targetEmailId, permanent: false }, exec)
    assert.deepEqual(delRes, { deleted: true })
    assert.equal(env.messagesById.get(1001).folderId, 204)

    // Bonus: Verify runLocalBackup end-to-end with pagination + dual-key dedup!
    const backupDir = join(dir, 'local-backup')
    const backupClient = createOutlookClient({
      email: 'alice@company.com',
      access,
      runner: vmRunner,
    })
    const b1 = await runLocalBackup({
      ewsClient: backupClient,
      readLiveState: async () => ({ access }),
      limits: { maxEmailExportBytes: 50 * 1024 * 1024 },
      backupDir,
      range: '90d',
      pageSize: 1,
      now: new Date('2026-12-13T00:00:00.000Z'),
    })
    assert.equal(b1.outcome, 'ok')
    assert.equal(b1.savedCount, 2) // 1002 in Sent Items + 1003 in Widevine (1001 was moved to Deleted Items above)
    assert.equal(b1.failedCount, 0)

    const b2 = await runLocalBackup({
      ewsClient: backupClient,
      readLiveState: async () => ({ access }),
      limits: { maxEmailExportBytes: 50 * 1024 * 1024 },
      backupDir,
      range: '90d',
      pageSize: 1,
      now: new Date('2026-12-13T00:00:00.000Z'),
    })
    assert.equal(b2.savedCount, 0)
    assert.equal(b2.skippedCount, 2)

    // Verify all 16 TOOL_NAMES covered and zero forbidden calls
    assert.equal(TOOL_NAMES.length, 16)
    assert.equal(env.metrics.forbiddenSendCalls, 0)
    assert.equal(env.metrics.forbiddenPermanentDeleteCalls, 0)
    assert.equal(env.metrics.saveWithoutFileAttempts, 0)
    assert.equal(env.metrics.defaultAccountAccesses, 0)
    assert.ok(env.metrics.fileHandleOpens >= 3, 'save_email and backup must open precreated NSFileHandle')
    assert.equal(env.metrics.fileHandleCloses, env.metrics.fileHandleOpens)

    // Audit/activity files must never leak body text
    const auditRaw = await readFile(auditPath, 'utf8')
    assert.doesNotMatch(auditRaw, /Audio sync blocked|Draft body|TOP SECRET/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('static safety audit on src/outlook/** and SHA-256 parity between Node crypto and JXA bridge script', async () => {
  const outlookDir = resolve(ROOT, 'src/outlook')
  const entries = (await readdir(outlookDir)).filter((f) => f.endsWith('.js')).sort()
  assert.ok(entries.includes('client.js'))
  assert.ok(entries.includes('bridge-script.js'))
  assert.ok(entries.includes('runner.js'))
  assert.ok(entries.includes('folders.js'))
  assert.ok(entries.includes('ids.js'))
  assert.ok(entries.includes('errors.js'))

  const forbiddenPatterns = [
    /permanentlyDelete/i,
    /permanently\s+delete/i,
    /SendAndSaveCopy/,
    /\.(?:Send|send)\s*\(/,
    /workingOffline/i,
    /\.defaultAccount\b/,
    /\.onMyComputer\b/,
    /shell\s*:\s*true/,
    /Outlook\.sqlite/i,
    /UBF8T346G9\.Office/i,
    /child_process['"].*\bexec\b/,
  ]

  for (const file of entries) {
    const src = await readFile(join(outlookDir, file), 'utf8')
    for (const pattern of forbiddenPatterns) {
      assert.doesNotMatch(src, pattern, `${file} must not match forbidden safety pattern ${pattern}`)
    }
  }

  // Verify JXA embedded sha256Hex matches Node crypto.createHash('sha256') across ASCII, CJK, emoji, empty, and multi-block strings
  const shaMatch = OUTLOOK_BRIDGE_SCRIPT.match(/function utf8Bytes[\s\S]*?function sha256Hex[\s\S]*?\n  \}/)
  assert.ok(shaMatch, 'sha256Hex implementation must exist in OUTLOOK_BRIDGE_SCRIPT')
  const fn = vm.runInNewContext(`(function () { ${shaMatch[0]}; return sha256Hex; })()`, {})
  const vectors = [
    '',
    'abc',
    'AAMkADExMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Njc4OTA=',
    '中文邮件附件名称|application/pdf|123456',
    '🚀🔥'.repeat(40),
    'x'.repeat(200),
  ]
  for (const input of vectors) {
    assert.equal(fn(input), createHash('sha256').update(input, 'utf8').digest('hex'))
  }
})

test('covers fallback body query (whose unsupported), unsafe/partial thread members, lying attachment size cap, and client without access snapshot', async () => {
  // 1. Body query fallback when Outlook rejects plainTextContent whose (both plain text & HTML-only body)
  const envNoWhose = makeRichWorkFixture({ supportsWhosePlainText: false })
  envNoWhose.foldersById.get(201).messages.push({
    id: 1201,
    accountId: 2,
    folderId: 201,
    className: 'incoming message',
    wasSent: false,
    isPartiallyDownloaded: false,
    isRead: true,
    todoFlag: 'not flagged',
    priority: 'priority normal',
    hasHtml: true,
    subject: 'HTML Only Notice',
    plainTextContent: '',
    content: '<div>Contains FALLBACK_HTML_TOKEN_99 inside html</div>',
    headers: 'Message-ID: <html-only@company.com>\r\n',
    source: '',
    exchangeId: 'EX-HTML-ONLY',
    sender: { name: 'Bot', address: 'bot@company.com' },
    toRecipients: [],
    ccRecipients: [],
    bccRecipients: [],
    attachments: [],
    timeReceived: new Date('2026-12-12T15:00:00.000Z'),
    timeSent: new Date('2026-12-12T15:00:00.000Z'),
    modificationDate: new Date('2026-12-12T15:00:00.000Z'),
  })
  envNoWhose.messagesById.set(1201, envNoWhose.foldersById.get(201).messages.at(-1))

  const noWhoseClient = createOutlookClient({
    email: 'alice@company.com',
    access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    runner: envNoWhose.createVmRunner(),
  })
  const inboxId = encodeFolderId(2, 201)
  const plainFallback = await noWhoseClient.findItems(inboxId, { query: 'firmware', limit: 10 })
  assert.equal(plainFallback.items.length, 1)
  assert.equal(parseMessageId(plainFallback.items[0].id).messageLocalId, 1001)

  const htmlFallback = await noWhoseClient.findItems(inboxId, { query: 'FALLBACK_HTML_TOKEN_99', limit: 10 })
  assert.equal(htmlFallback.items.length, 1)
  assert.equal(parseMessageId(htmlFallback.items[0].id).messageLocalId, 1201)

  // 2. Thread member inside an UNSAFE folder (separator ambiguity Bad/Slash) -> rejected with PERM_001 even without access snapshot!
  const envUnsafeThread = makeRichWorkFixture()
  envUnsafeThread.messagesById.get(1008).conversationId = 700 // link Bad/Slash email into conversation 700
  const noAccessClient = createOutlookClient({
    email: 'alice@company.com',
    runner: envUnsafeThread.createVmRunner(),
  })
  const anchor1 = await noAccessClient.getItem(encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 1001, exchangeId: 'EX-1001' }))
  await assert.rejects(
    () => noAccessClient.findConversationItems(anchor1.conversationId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  // Direct access to unsafe folder still rejected even when access snapshot is omitted
  await assert.rejects(
    () => noAccessClient.findItems(encodeFolderId(2, 250), {}),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )

  // 3. Partially downloaded member inside an ALLOWED folder in thread -> EMAIL_001 (never fakes empty body)
  const envPartialThread = makeRichWorkFixture()
  envPartialThread.messagesById.get(1004).conversationId = 700 // partial message in Inbox linked to conv 700
  const partialThreadClient = createOutlookClient({
    email: 'alice@company.com',
    access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
    runner: envPartialThread.createVmRunner(),
  })
  const anchor2 = await partialThreadClient.getItem(encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 1001, exchangeId: 'EX-1001' }))
  await assert.rejects(
    () => partialThreadClient.findConversationItems(anchor2.conversationId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001 && err.details.partially_downloaded === true,
  )

  // 4. Attachment export error + lying fileSize exceeding maxAttachmentBytes -> ATT_001
  const envAtt = makeRichWorkFixture()
  envAtt.messagesById.get(1001).attachments.push(
    { name: 'broken-nested.eml', contentType: 'message/rfc822', fileSize: 50, exportError: 'Cannot save item attachment' },
    { name: 'lying-huge.bin', contentType: 'application/octet-stream', fileSize: 8, bytes: Buffer.alloc(64, 0x41) },
  )
  const attClient = createOutlookClient({
    email: 'alice@company.com',
    access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    maxAttachmentBytes: 32,
    runner: envAtt.createVmRunner({ maxOutputFileBytes: 32 }),
  })
  const itemWithAtts = await attClient.getItem(encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 1001, exchangeId: 'EX-1001' }))
  const brokenAtt = itemWithAtts.attachments.find((a) => a.name === 'broken-nested.eml')
  const lyingAtt = itemWithAtts.attachments.find((a) => a.name === 'lying-huge.bin')

  await assert.rejects(
    () => attClient.downloadAttachment(itemWithAtts.id, brokenAtt.id),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
  )
  await assert.rejects(
    () => attClient.downloadAttachment(itemWithAtts.id, lyingAtt.id),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
  )
})

test('getItemMime closes NSFileHandle via property access on truncate/write/close errors and handles ObjC nil / size limits cleanly', async () => {
  const emailId = encodeMessageId({ accountId: 2, folderLocalId: 201, messageLocalId: 1001, exchangeId: 'EX-1001' })
  const access = { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false }

  // 1. truncateFileAtOffset throws -> handle still closed in finally
  const envTrunc = makeRichWorkFixture()
  const truncClient = createOutlookClient({
    email: 'alice@company.com',
    access,
    runner: envTrunc.createVmRunner({ failTruncateError: 'simulated truncate failure' }),
  })
  await assert.rejects(
    () => truncClient.getItemMime(emailId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
  )
  assert.equal(envTrunc.metrics.fileHandleOpens, 1)
  assert.equal(envTrunc.metrics.fileHandleCloses, 1)

  // 2. writeData throws -> handle still closed in finally
  const envWrite = makeRichWorkFixture()
  const writeClient = createOutlookClient({
    email: 'alice@company.com',
    access,
    runner: envWrite.createVmRunner({ failWriteError: 'simulated disk full' }),
  })
  await assert.rejects(
    () => writeClient.getItemMime(emailId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
  )
  assert.equal(envWrite.metrics.fileHandleOpens, 1)
  assert.equal(envWrite.metrics.fileHandleCloses, 1)

  // 3. closeFile getter throws after writeData succeeds -> surfaces error cleanly
  const envClose = makeRichWorkFixture()
  const closeClient = createOutlookClient({
    email: 'alice@company.com',
    access,
    runner: envClose.createVmRunner({ failCloseError: 'simulated close failure' }),
  })
  await assert.rejects(
    () => closeClient.getItemMime(emailId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
  )
  assert.equal(envClose.metrics.fileHandleOpens, 1)
  assert.equal(envClose.metrics.fileHandleCloses, 1)

  // 4. ObjC nil returned by fileHandleForWritingAtPath -> fails closed without opening a handle
  const envNil = makeRichWorkFixture()
  const nilClient = createOutlookClient({
    email: 'alice@company.com',
    access,
    runner: envNil.createVmRunner({ failOpenFileHandle: true }),
  })
  await assert.rejects(
    () => nilClient.getItemMime(emailId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
  )
  assert.equal(envNil.metrics.fileHandleOpens, 0)
  assert.equal(envNil.metrics.fileHandleCloses, 0)

  // 5. MIME exceeding maxMimeBytes -> ATT_001 before opening file handle
  const envLimit = makeRichWorkFixture()
  const limitClient = createOutlookClient({
    email: 'alice@company.com',
    access,
    maxMimeBytes: 16,
    runner: envLimit.createVmRunner(),
  })
  await assert.rejects(
    () => limitClient.getItemMime(emailId),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001 && err.details.reason === 'mime_too_large',
  )
  assert.equal(envLimit.metrics.fileHandleOpens, 0)
  assert.equal(envLimit.metrics.fileHandleCloses, 0)
})
