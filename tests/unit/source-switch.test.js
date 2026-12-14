import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { isFolderAllowed } from '../../src/security/permissions.js'
import {
  MAIL_SOURCES,
  defaultState,
  getAccountAccessKey,
  getActiveAccountIdentity,
  getBackupSourceFingerprint,
  normalizeState,
  readState,
  validateLocalEmail,
  validateMailSource,
  writeState,
} from '../../src/state.js'
import {
  NON_RETRYABLE_NET_REASONS,
  assertLocalOutlookSupported,
  createMailClient,
  isLocalOutlookSupported,
  mapMailError,
  resolveMailClientConfig,
} from '../../src/mail-client.js'
import { TOOL_NAMES, createExchangeTools, registerExchangeTools } from '../../src/tools/index.js'
import { ROUTE_PATHS, registerExchangeRoutes } from '../../src/routes.js'
import { runLocalBackup } from '../../src/backup/engine.js'
import { createBackupController, readBackupStatus } from '../../src/backup/scheduler.js'
import { buildDistTree } from '../../scripts/build-dist.mjs'

const ROOT = resolve(import.meta.dirname, '../..')

function createMockReqRes({ method = 'GET', url = '', headers = {}, body = '' } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = headers
  req.resume = () => {}
  req[Symbol.asyncIterator] = async function* () {
    if (body) {
      yield Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
    }
  }

  let statusCode = 200
  const resHeaders = {}
  let responseBody = ''
  const res = {
    get statusCode() { return statusCode },
    set statusCode(v) { statusCode = v },
    setHeader(k, v) { resHeaders[k.toLowerCase()] = v },
    getHeader(k) { return resHeaders[k.toLowerCase()] },
    end(chunk = '') {
      if (chunk) responseBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    },
    _read() {
      return {
        statusCode,
        headers: resHeaders,
        text: responseBody,
        json: responseBody ? JSON.parse(responseBody) : null,
      }
    },
  }
  return { req, res }
}

async function waitUntil(predicate, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

function localDate(year, month, day, hour = 0, minute = 0, second = 0) {
  return new Date(year, month - 1, day, hour, minute, second, 0)
}

/**
 * Contract-faithful offline test double for src/outlook/client.js createOutlookClient({ email, timeoutMs, access }).
 * Implements the full createEwsClient method surface without touching real Outlook or network.
 */
function createOfflineOutlookDouble({
  expectedEmail = 'local.user@company.com',
  foldersOverride,
  onMethodCall,
} = {}) {
  const factoryCalls = []
  const methodCalls = []

  const factory = ({ email, timeoutMs, access } = {}) => {
    factoryCalls.push({ email, timeoutMs, access })
    if (expectedEmail && email !== expectedEmail) {
      throw new ExchangeError(
        ERROR_CODES.AUTH_001,
        `本地 Outlook 中未找到匹配邮箱「${email}」的 Exchange 账号`,
        { source: MAIL_SOURCES.OUTLOOK_LOCAL },
      )
    }

    const folders = foldersOverride ?? {
      rootId: 'outlook-root',
      folders: [
        { id: 'ol-inbox', parentId: 'outlook-root', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
        { id: 'ol-sent', parentId: 'outlook-root', name: '已发送', folderClass: 'IPF.Note', isRootChild: true },
        { id: 'ol-hr', parentId: 'outlook-root', name: '人事资料', folderClass: 'IPF.Note', isRootChild: true },
      ],
    }

    const email1 = {
      id: 'ol-msg-1',
      parentFolderId: 'ol-inbox',
      conversationId: 'ol-conv-1',
      messageId: '<ol-m1@company.com>',
      references: [],
      from: 'jira@company.com',
      to: [email],
      cc: [],
      subject: '[JIRA] (CERT-202) Widevine local sync check',
      bodyText: `Status: Open -> Blocked\nPriority: High\nAssignee: ${email}\nComment: Please submit local test plan by 2026-12-20.\nWidevine blocked on DRM check.`,
      bodyHtml: null,
      receivedTime: '2026-12-10T09:00:00.000Z',
      sentTime: '2026-12-10T09:00:00.000Z',
      isRead: false,
      isDraft: false,
      isFlagged: false,
      importance: 'high',
      hasAttachments: true,
      attachments: [
        { id: 'ol-att-1', name: 'local-report.txt', size: 12, content_type: 'text/plain', is_inline: false },
      ],
    }

    const hrEmail = {
      id: 'ol-msg-hr',
      parentFolderId: 'ol-hr',
      conversationId: 'ol-conv-hr',
      messageId: '<ol-hr@company.com>',
      references: [],
      from: 'hr@company.com',
      to: [email],
      cc: [],
      subject: 'CONFIDENTIAL HR LOCAL',
      bodyText: 'TOP SECRET HR BODY',
      bodyHtml: null,
      receivedTime: '2026-12-10T08:00:00.000Z',
      sentTime: '2026-12-10T08:00:00.000Z',
      isRead: false,
      isDraft: false,
      isFlagged: false,
      importance: 'normal',
      hasAttachments: false,
      attachments: [],
    }

    const record = async (name, args) => {
      methodCalls.push({ name, args, email })
      if (typeof onMethodCall === 'function') {
        return onMethodCall(name, args)
      }
      return undefined
    }

    return {
      async findFolders(signal, opts) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('findFolders', [opts])
        if (hook !== undefined) return hook
        return folders
      },
      async createFolder(parentFolderId, folderName, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('createFolder', [parentFolderId, folderName])
        if (hook !== undefined) return hook
        return { id: `ol-sub-${parentFolderId}`, name: folderName }
      },
      async findItems(folderId, filterOpts, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('findItems', [folderId, filterOpts])
        if (hook !== undefined) return hook
        if (folderId === 'ol-inbox') return { items: [email1], total: 1 }
        return { items: [], total: 0 }
      },
      async getItem(emailId, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('getItem', [emailId])
        if (hook !== undefined) return hook
        if (emailId === 'ol-msg-1') return email1
        if (emailId === 'ol-msg-hr') return hrEmail
        throw new ExchangeError(ERROR_CODES.EMAIL_001, '未找到指定邮件', { email_id: emailId })
      },
      async getItemExportMeta(emailId, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('getItemExportMeta', [emailId])
        if (hook !== undefined) return hook
        const item = emailId === 'ol-msg-1' ? email1 : (emailId === 'ol-msg-hr' ? hrEmail : null)
        if (!item) throw new ExchangeError(ERROR_CODES.EMAIL_001, '未找到指定邮件', { email_id: emailId })
        return {
          id: item.id,
          parentFolderId: item.parentFolderId,
          subject: item.subject,
          receivedTime: item.receivedTime,
          internetMessageId: item.messageId,
          size: 200,
          attachments: item.attachments,
        }
      },
      async getItemMime(emailId, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('getItemMime', [emailId])
        if (hook !== undefined) return hook
        if (emailId === 'ol-msg-1') {
          return {
            id: email1.id,
            parentFolderId: email1.parentFolderId,
            subject: email1.subject,
            receivedTime: email1.receivedTime,
            internetMessageId: email1.messageId,
            size: 200,
            mimeBuffer: Buffer.from(`Subject: ${email1.subject}\r\nMessage-ID: ${email1.messageId}\r\n\r\nLOCAL_MIME_BODY_PRIVATE`),
          }
        }
        throw new ExchangeError(ERROR_CODES.EMAIL_001, '未找到指定邮件', { email_id: emailId })
      },
      async listFolderItemsPage(folderId, opts = {}, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('listFolderItemsPage', [folderId, opts])
        if (hook !== undefined) return hook
        if (folderId === 'ol-inbox' && Number(opts.offset ?? 0) === 0) {
          return {
            items: [{
              id: email1.id,
              parentFolderId: email1.parentFolderId,
              subject: email1.subject,
              receivedTime: email1.receivedTime,
              internetMessageId: email1.messageId,
              size: 200,
            }],
            moreAvailable: false,
            nextOffset: 1,
            totalCount: 1,
          }
        }
        return { items: [], moreAvailable: false, nextOffset: Number(opts.offset ?? 0), totalCount: 0 }
      },
      async findConversationItems(conversationId, folderIds, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('findConversationItems', [conversationId, folderIds])
        if (hook !== undefined) return hook
        return conversationId === 'ol-conv-1' ? [email1] : []
      },
      async downloadAttachment(emailId, attachmentId, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('downloadAttachment', [emailId, attachmentId])
        if (hook !== undefined) return hook
        return {
          id: attachmentId,
          name: 'local-report.txt',
          size: 12,
          contentType: 'text/plain',
          isInline: false,
          buffer: Buffer.from('local-att-ok'),
        }
      },
      async saveDraft(payload, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('saveDraft', [payload])
        if (hook !== undefined) return hook
        return { draftId: 'ol-draft-1', savedTime: '2026-12-10T10:00:00.000Z' }
      },
      async createReplyDraft(payload, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('createReplyDraft', [payload])
        if (hook !== undefined) return hook
        return {
          draftId: 'ol-reply-draft-1',
          savedTime: '2026-12-10T10:05:00.000Z',
          subject: `RE: ${email1.subject}`,
          to: [email1.from],
          cc: [],
        }
      },
      async createForwardDraft(payload, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('createForwardDraft', [payload])
        if (hook !== undefined) return hook
        return {
          draftId: 'ol-forward-draft-1',
          savedTime: '2026-12-10T10:06:00.000Z',
          subject: `FW: ${email1.subject}`,
          to: payload.to ?? [],
          cc: payload.cc ?? [],
        }
      },
      async updateDraft(draftId, patch, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('updateDraft', [draftId, patch])
        if (hook !== undefined) return hook
        return { draftId, savedTime: '2026-12-10T10:10:00.000Z' }
      },
      async deleteDraft(draftId, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('deleteDraft', [draftId])
        if (hook !== undefined) return hook
        return { deleted: true }
      },
      async moveItem(emailId, targetFolderId, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('moveItem', [emailId, targetFolderId])
        if (hook !== undefined) return hook
        return { moved: true }
      },
      async markItem(emailId, flags, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('markItem', [emailId, flags])
        if (hook !== undefined) return hook
        return { updated: true }
      },
      async deleteItem(emailId, signal) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const hook = await record('deleteItem', [emailId])
        if (hook !== undefined) return hook
        return { deleted: true }
      },
    }
  }

  return { factory, factoryCalls, methodCalls }
}

test('state source normalization defaults legacy configs to EWS and rejects invalid sources without falling back', async () => {
  const def = defaultState()
  assert.equal(def.account.source, MAIL_SOURCES.EWS)
  assert.equal(def.account.localEmail, '')

  // Historical config without source/localEmail defaults to EWS
  const legacy = normalizeState({
    version: '1.1.0',
    account: {
      serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
      email: 'alice@corp.com',
      domain: 'CORP',
      username: 'alice',
    },
  })
  assert.equal(legacy.account.source, MAIL_SOURCES.EWS)
  assert.equal(legacy.account.localEmail, '')
  assert.equal(legacy.account.serverUrl, 'https://exchange.corp.com/EWS/Exchange.asmx')

  // Valid outlook-local state works without EWS serverUrl and preserves EWS fields when present
  const localOnly = normalizeState({
    account: {
      source: MAIL_SOURCES.OUTLOOK_LOCAL,
      localEmail: '  alice.local@corp.com  ',
    },
  }, { requireValidHttps: true })
  assert.equal(localOnly.account.source, MAIL_SOURCES.OUTLOOK_LOCAL)
  assert.equal(localOnly.account.localEmail, 'alice.local@corp.com')
  assert.equal(localOnly.account.serverUrl, '')

  // Invalid source modes MUST throw and never silently fall back to EWS
  for (const invalid of ['', '  ', null, 'imap', 'EWS', 'outlook', 123, true, {}]) {
    assert.throws(
      () => validateMailSource(invalid),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'invalid_source',
      `validateMailSource must reject ${JSON.stringify(invalid)}`,
    )
    assert.throws(
      () => normalizeState({ account: { source: invalid } }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'invalid_source',
      `normalizeState must reject source=${JSON.stringify(invalid)}`,
    )
  }

  // Corrupted source in state.json fails closed on readState
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-bad-src-'))
  try {
    const statePath = join(dir, 'state.json')
    await writeFile(statePath, JSON.stringify({
      version: '1.1.0',
      account: { source: 'pop3', serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx' },
      access: { mode: 'blacklist', folders: [], emergencyLock: false },
    }), { mode: 0o600 })
    await assert.rejects(
      () => readState(statePath),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'invalid_source',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }

  // validateLocalEmail strictness
  assert.equal(validateLocalEmail('user.name+tag@sub.company.com', { required: true }), 'user.name+tag@sub.company.com')
  assert.equal(validateLocalEmail('', { required: false }), '')
  assert.throws(
    () => validateLocalEmail('   ', { required: true }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001 && err.details.reason === 'missing_local_email',
  )
  for (const badEmail of ['Alice', 'CORP\\alice', 'alice@localhost', 'a@b..com', 'a b@corp.com', 'Alice <a@corp.com>', 'a@b.com\n']) {
    assert.throws(
      () => validateLocalEmail(badEmail, { required: true }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001 && err.details.reason === 'invalid_local_email',
      `must reject invalid localEmail: ${JSON.stringify(badEmail)}`,
    )
  }

  // Active account identity switches cleanly between EWS and local Outlook
  assert.deepEqual(
    getActiveAccountIdentity({ source: 'outlook-local', email: 'ews@corp.com', username: 'ewsuser', localEmail: 'local@corp.com' }),
    { source: 'outlook-local', userEmail: 'local@corp.com', userName: '' },
  )
  assert.deepEqual(
    getActiveAccountIdentity({ source: 'ews', email: 'ews@corp.com', username: 'ewsuser', localEmail: 'local@corp.com' }),
    { source: 'ews', userEmail: 'ews@corp.com', userName: 'ewsuser' },
  )

  // Backup source fingerprint changes when source or active account changes, not when inactive fields change
  const fpEws1 = getBackupSourceFingerprint({ account: { source: 'ews', serverUrl: 'https://a/EWS/Exchange.asmx', username: 'u1', localEmail: 'x@a.com' } })
  const fpEws2 = getBackupSourceFingerprint({ account: { source: 'ews', serverUrl: 'https://a/EWS/Exchange.asmx', username: 'u1', localEmail: 'y@a.com' } })
  const fpLocal1 = getBackupSourceFingerprint({ account: { source: 'outlook-local', serverUrl: 'https://a/EWS/Exchange.asmx', username: 'u1', localEmail: 'x@a.com' } })
  const fpLocal2 = getBackupSourceFingerprint({ account: { source: 'outlook-local', serverUrl: 'https://b/EWS/Exchange.asmx', username: 'u2', localEmail: 'x@a.com' } })
  const fpLocal3 = getBackupSourceFingerprint({ account: { source: 'outlook-local', localEmail: 'other@a.com' } })
  assert.equal(fpEws1, fpEws2)
  assert.notEqual(fpEws1, fpLocal1)
  assert.equal(fpLocal1, fpLocal2)
  assert.notEqual(fpLocal1, fpLocal3)
})

test('createMailClient encapsulates EWS vs local Outlook selection, platform check, password isolation, and error mapping', async () => {
  assert.equal(isLocalOutlookSupported('darwin'), true)
  assert.equal(isLocalOutlookSupported('win32'), false)
  assert.equal(isLocalOutlookSupported('linux'), false)
  assert.throws(
    () => assertLocalOutlookSupported('win32'),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'unsupported_platform',
  )

  let ewsFactoryCalls = 0
  let passwordCalls = 0
  const throwingEwsFactory = () => {
    ewsFactoryCalls += 1
    throw new Error('EWS factory must NOT be called in local Outlook mode')
  }
  const throwingGetPassword = async () => {
    passwordCalls += 1
    throw new Error('Password service must NOT be accessed in local Outlook mode')
  }
  const outlookDouble = createOfflineOutlookDouble({ expectedEmail: 'local.user@company.com' })

  const state = normalizeState({
    account: {
      source: MAIL_SOURCES.OUTLOOK_LOCAL,
      localEmail: 'local.user@company.com',
      serverUrl: '',
    },
    access: {
      mode: 'whitelist',
      folders: ['收件箱'],
      emergencyLock: false,
    },
  })

  // 1. Local Outlook mode succeeds on macOS with zero EWS / password calls and passes cloned ACL snapshot
  const res = await createMailClient({
    ctx: { credentials: { readRecord() { throw new Error('must not touch credentials') } } },
    env: { DSH_EXCHANGE_PASSWORD: 'should-not-be-read' },
    state,
    timeoutMs: 12000,
    ewsClientFactory: throwingEwsFactory,
    outlookClientFactory: outlookDouble.factory,
    getPasswordFn: throwingGetPassword,
    platform: 'darwin',
  })
  assert.equal(res.source, MAIL_SOURCES.OUTLOOK_LOCAL)
  assert.equal(res.email, 'local.user@company.com')
  assert.equal(ewsFactoryCalls, 0)
  assert.equal(passwordCalls, 0)
  assert.equal(outlookDouble.factoryCalls.length, 1)
  assert.equal(outlookDouble.factoryCalls[0].email, 'local.user@company.com')
  assert.equal(outlookDouble.factoryCalls[0].timeoutMs, 12000)
  assert.deepEqual(outlookDouble.factoryCalls[0].access, {
    mode: 'whitelist',
    folders: ['收件箱'],
    emergencyLock: false,
  })
  // Mutating returned access snapshot does not mutate original state.access
  outlookDouble.factoryCalls[0].access.folders.push('MUTATED')
  assert.deepEqual(state.access.folders, ['收件箱'])

  // 2. Non-macOS fails clearly before invoking adapter or EWS
  await assert.rejects(
    () => createMailClient({
      state,
      ewsClientFactory: throwingEwsFactory,
      outlookClientFactory: outlookDouble.factory,
      getPasswordFn: throwingGetPassword,
      platform: 'linux',
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'unsupported_platform',
  )
  assert.equal(outlookDouble.factoryCalls.length, 1)
  assert.equal(ewsFactoryCalls, 0)

  // 3. Invalid source fails closed without calling EWS or Outlook
  await assert.rejects(
    () => resolveMailClientConfig({
      account: { source: 'unknown-mode', serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx' },
      getPasswordFn: throwingGetPassword,
      platform: 'darwin',
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.reason === 'invalid_source',
  )
  assert.equal(passwordCalls, 0)

  // 4. Local Outlook error mapping gives actionable Chinese messages without EWS/NTLM noise
  const autoDenied = mapMailError(new Error('execution error: Not authorized to send Apple events to Microsoft Outlook. (-1743)'), {
    source: MAIL_SOURCES.OUTLOOK_LOCAL,
  })
  assert.equal(autoDenied.code, ERROR_CODES.PERM_001)
  assert.equal(autoDenied.details.reason, 'outlook_automation_denied')
  assert.match(autoDenied.message, /自动化/)

  const localTimeout = mapMailError(Object.assign(new Error('Command timed out'), { code: 'ETIMEDOUT' }), {
    source: MAIL_SOURCES.OUTLOOK_LOCAL,
  })
  assert.equal(localTimeout.code, ERROR_CODES.NET_001)
  assert.match(localTimeout.message, /Outlook/)
  assert.doesNotMatch(localTimeout.message, /NTLM|EWS/i)

  const abortErr = new DOMException('cancelled', 'AbortError')
  assert.equal(mapMailError(abortErr, { source: MAIL_SOURCES.OUTLOOK_LOCAL }), abortErr)
})

test('all 16 exchange_* tools run over local Outlook with zero EWS/password access, enforce ACL/@mail/lock/draft/delete boundaries, and hot-switch modes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-17tools-local-'))
  try {
    const statePath = join(dir, 'state.json')
    const auditPath = join(dir, 'audit.jsonl')
    const activityPath = join(dir, 'activity.jsonl')

    await writeState(statePath, {
      version: '1.1.0',
      account: {
        source: MAIL_SOURCES.OUTLOOK_LOCAL,
        localEmail: 'local.user@company.com',
        // EWS fields preserved alongside, must NOT be used in local mode
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'other.ews@company.com',
        domain: 'CORP',
        username: 'other_ews',
      },
      access: {
        mode: 'whitelist',
        folders: ['收件箱', '已发送'],
        emergencyLock: false,
      },
    })

    let ewsCalls = 0
    let passwordCalls = 0
    const outlookDouble = createOfflineOutlookDouble({ expectedEmail: 'local.user@company.com' })

    const fakeEwsClient = {
      async findFolders() {
        ewsCalls += 1
        return {
          rootId: 'ews-root',
          folders: [{ id: 'ews-inbox', parentId: 'ews-root', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true }],
        }
      },
    }

    const tools = createExchangeTools({
      ctx: {
        credentials: {
          readRecord() {
            passwordCalls += 1
            throw new Error('must never touch credentials in local mode')
          },
        },
      },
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
      env: { DSH_EXCHANGE_PASSWORD: 'SHOULD_NOT_BE_READ_IN_LOCAL_MODE' },
      clientFactory: () => {
        ewsCalls += 1
        return fakeEwsClient
      },
      outlookClientFactory: outlookDouble.factory,
      getPasswordFn: async () => {
        passwordCalls += 1
        return 'ews-secret-pass'
      },
      platform: 'darwin',
      nowFn: () => new Date('2026-12-12T00:00:00.000Z'),
    })

    // @mail session gating remains intact for all 16 tools
    const registered = []
    const mockCtx = {
      tools: { register(def, opts) { registered.push({ def, opts }); return () => {} } },
      systemPrompt: { section() { return () => {} } },
    }
    const activeSession = { id: 's-on' }
    const inactiveSession = { id: 's-off' }
    registerExchangeTools(mockCtx, {
      tools,
      scope: { isSessionActivated: (s) => s === activeSession },
    })
    assert.equal(registered.length, 16)
    assert.equal(registered.every((r) => r.opts.when({ agent: { session: activeSession } }) === true), true)
    assert.equal(registered.every((r) => r.opts.when({ agent: { session: inactiveSession } }) === false), true)

    const byName = new Map(tools.map((t) => [t.name, t]))
    assert.equal(TOOL_NAMES.length, 16)
    const exec = { signal: new AbortController().signal }
    const saveDir = `${join(dir, 'saved-local-eml')}/`

    const calls = [
      ['exchange_list_folders', { readable_only: false }],
      ['exchange_create_folder', { parent_folder: '收件箱', folder_name: '2026-Q4' }],
      ['exchange_search_emails', { folder: '收件箱', query: 'Widevine' }],
      ['exchange_read_email', { email_id: 'ol-msg-1' }],
      ['exchange_list_recent_emails', { days: 7 }],
      ['exchange_save_draft', { to: ['partner@vendor.com'], subject: 'Local draft', body_text: 'Local body text' }],
      ['exchange_reply_draft', { email_id: 'ol-msg-1', body_text: 'Local reply text', reply_all: false }],
      ['exchange_forward_draft', { email_id: 'ol-msg-1', to: ['peer@vendor.com'], body_text: 'FYI local' }],
      ['exchange_update_draft', { draft_id: 'ol-draft-1', subject: 'Updated local draft' }],
      ['exchange_delete_draft', { draft_id: 'ol-draft-1' }],
      ['exchange_get_thread', { email_id: 'ol-msg-1' }],
      ['exchange_download_attachment', { email_id: 'ol-msg-1', attachment_id: 'ol-att-1', save_path: dir }],
      ['exchange_save_email', { email_id: 'ol-msg-1', save_path: saveDir, include_attachments: true }],
      ['exchange_move_email', { email_id: 'ol-msg-1', target_folder: '已发送' }],
      ['exchange_mark_email', { email_id: 'ol-msg-1', is_read: true, is_flagged: true }],
      ['exchange_delete_email', { email_id: 'ol-msg-1', permanent: false }],
    ]

    for (const [name, args] of calls) {
      const def = byName.get(name)
      assert.ok(def, `missing tool ${name}`)
      const value = await def.execute(args, exec)
      assert.ok(value && typeof value === 'object', `${name} must return object`)
      const blocks = def.output.render(args, value)
      assert.ok(Array.isArray(blocks) && blocks.length >= 1 && blocks[0].type === 'text')

      if (name === 'exchange_save_email') {
        assert.equal(value.attachments.length, 1)
        assert.equal(await readFile(value.attachments[0].file_path, 'utf8'), 'local-att-ok')
      }
    }

    // Zero EWS calls and zero password lookups across ALL 16 local calls!
    assert.equal(ewsCalls, 0)
    assert.equal(passwordCalls, 0)
    assert.equal(outlookDouble.factoryCalls.length, 16)

    // Restricted folder denied with PERM_001 (read, reply_draft, save_email, search)
    await assert.rejects(
      () => byName.get('exchange_search_emails').execute({ folder: '人事资料' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => byName.get('exchange_read_email').execute({ email_id: 'ol-msg-hr' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => byName.get('exchange_reply_draft').execute({ email_id: 'ol-msg-hr', body_text: 'blocked' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => byName.get('exchange_save_email').execute({ email_id: 'ol-msg-hr', save_path: dir }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )

    // Permanent deletion ALWAYS denied with PERM_001 before calling Outlook adapter
    const outlookCountBeforePermDel = outlookDouble.factoryCalls.length
    await assert.rejects(
      () => byName.get('exchange_delete_email').execute({ email_id: 'ol-msg-1', permanent: true }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    assert.equal(outlookDouble.factoryCalls.length, outlookCountBeforePermDel)

    // Audit & activity logs never leak secrets, bodies, or HR subjects
    const [auditRaw, activityRaw] = await Promise.all([
      readFile(auditPath, 'utf8'),
      readFile(activityPath, 'utf8'),
    ])
    assert.doesNotMatch(auditRaw, /SHOULD_NOT_BE_READ|LOCAL_MIME_BODY_PRIVATE|TOP SECRET HR BODY|CONFIDENTIAL HR LOCAL/)
    assert.doesNotMatch(activityRaw, /SHOULD_NOT_BE_READ|LOCAL_MIME_BODY_PRIVATE|TOP SECRET HR BODY|CONFIDENTIAL HR LOCAL/)

    // Global Emergency Lock blocks ALL 14 tools including exchange_list_folders BEFORE touching Outlook or EWS
    await writeState(statePath, {
      ...(await readState(statePath)),
      access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: true },
    })
    const outlookCountBeforeLock = outlookDouble.factoryCalls.length
    for (const [name, args] of calls) {
      await assert.rejects(
        () => byName.get(name).execute(args, exec),
        (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
        `Emergency Lock must deny ${name} in local Outlook mode`,
      )
    }
    assert.equal(outlookDouble.factoryCalls.length, outlookCountBeforeLock)
    assert.equal(ewsCalls, 0)
    assert.equal(passwordCalls, 0)

    // Hot switch to EWS -> next tool call immediately uses EWS without restarting
    await writeState(statePath, {
      ...(await readState(statePath)),
      account: {
        ...(await readState(statePath)).account,
        source: MAIL_SOURCES.EWS,
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    })
    const ewsFoldersRes = await byName.get('exchange_list_folders').execute({}, exec)
    assert.equal(ewsFoldersRes.folders.length, 1)
    assert.equal(ewsCalls, 2) // 1 clientFactory + 1 findFolders
    assert.equal(passwordCalls, 1)

    // Hot switch back to local Outlook -> next tool call immediately uses local Outlook again
    await writeState(statePath, {
      ...(await readState(statePath)),
      account: {
        ...(await readState(statePath)).account,
        source: MAIL_SOURCES.OUTLOOK_LOCAL,
      },
    })
    const localFoldersAgain = await byName.get('exchange_list_folders').execute({}, exec)
    assert.equal(localFoldersAgain.folders.length, 3)
    assert.equal(ewsCalls, 2)
    assert.equal(passwordCalls, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HTTP routes support EWS <-> local Outlook switching, preserve EWS credentials without touching password store in local mode, enforce platform/source validation, and stop running backup on source switch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-routes-dual-'))
  try {
    const statePath = join(dir, 'state.json')
    const routes = new Map()
    const credStore = new Map()
    let credAccessCount = 0
    let ewsProbeCount = 0
    let stopCalls = 0

    const ctx = {
      webServer: {
        register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
      },
      connection: { requestRejection() { return undefined } },
      credentials: {
        async readRecord(k) { credAccessCount += 1; return credStore.get(k) },
        async describeRecord(k) {
          credAccessCount += 1
          return { configured: credStore.has(k), kind: credStore.get(k)?.kind, writable: true }
        },
        async modifyRecord(k, mutate) {
          credAccessCount += 1
          const next = await mutate(credStore.get(k))
          if (next !== undefined) credStore.set(k, next)
          return next
        },
        async deleteRecord(k) { credAccessCount += 1; credStore.delete(k) },
      },
      effect(fn) { return fn() },
    }

    const outlookDouble = createOfflineOutlookDouble({ expectedEmail: 'alice.local@corp.com' })
    const fakeBackupController = {
      async getSnapshot() {
        return {
          running: false,
          trigger: null,
          phase: 'idle',
          currentFolder: '',
          processedCount: 0,
          savedCount: 0,
          skippedCount: 0,
          failedCount: 0,
          startedAt: null,
          lastRun: null,
          nextScheduledAt: null,
        }
      },
      stop() {
        stopCalls += 1
        return { ok: true, stopping: true }
      },
      dispose() {},
    }

    registerExchangeRoutes(ctx, {
      statePath,
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxEmailExportMb: 50,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
      },
      env: {},
      clientFactory: () => ({
        async findFolders() {
          ewsProbeCount += 1
          return {
            rootId: 'ews-r',
            folders: [{ id: 'e1', parentId: 'ews-r', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true }],
          }
        },
      }),
      outlookClientFactory: outlookDouble.factory,
      platform: 'darwin',
      backupController: fakeBackupController,
    })

    // 1. Save initial EWS configuration + password + whitelist ACL
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          account: {
            source: 'ews',
            serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
            email: 'alice@corp.com',
            domain: 'CORP',
            username: 'alice',
          },
          password: 'ews-super-secret-password',
          access: {
            mode: 'whitelist',
            folders: ['收件箱'],
            emergencyLock: false,
          },
        }),
      })
      await routes.get(ROUTE_PATHS.save).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.passwordSet, true)
      assert.equal(out.json.passwordChecked, true)
    }

    // 2. Probe local Outlook BEFORE saving -> zero EWS calls, zero credential access!
    credAccessCount = 0
    ewsProbeCount = 0
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: 'outlook-local',
          localEmail: 'alice.local@corp.com',
        }),
      })
      await routes.get(ROUTE_PATHS.probe).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.ok, true)
      assert.equal(out.json.source, 'outlook-local')
      assert.equal(out.json.email, 'alice.local@corp.com')
      assert.deepEqual(out.json.folders.map((f) => f.path), ['收件箱', '已发送', '人事资料'])
      assert.equal(ewsProbeCount, 0)
      assert.equal(credAccessCount, 0)
    }

    // 3. Save switch to local Outlook (even with empty EWS fields + clearPassword) -> preserves EWS fields + password, 0 credential calls, defaults to empty whitelist (deny all), stops any running backup!
    stopCalls = 0
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          account: {
            source: 'outlook-local',
            localEmail: 'alice.local@corp.com',
            // Acceptance repro: empty EWS strings in local save must NEVER corrupt EWS config!
            serverUrl: '',
            email: '',
            username: '',
            domain: '',
          },
          // Even if a buggy client sends clearPassword/password while saving local mode, EWS credentials stay untouched!
          password: 'must-not-overwrite-ews-pass',
          clearPassword: true,
        }),
      })
      await routes.get(ROUTE_PATHS.save).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.state.account.source, 'outlook-local')
      assert.equal(out.json.state.account.localEmail, 'alice.local@corp.com')
      assert.equal(out.json.state.account.serverUrl, 'https://exchange.corp.com/EWS/Exchange.asmx')
      assert.equal(out.json.state.account.email, 'alice@corp.com')
      assert.equal(out.json.state.account.domain, 'CORP')
      assert.equal(out.json.state.account.username, 'alice')
      assert.deepEqual(out.json.state.access, { mode: 'whitelist', folders: [], emergencyLock: false })
      assert.equal(out.json.reauthRequired, true)
      assert.equal(out.json.passwordChecked, false)
      assert.equal(credAccessCount, 0, 'saving local Outlook mode must NEVER touch credentials service')
      assert.equal(stopCalls, 1, 'switching source must stop any active backup immediately')
    }

    // 4. GET /api/status in local Outlook mode -> ZERO credential access!
    {
      const { req, res } = createMockReqRes({ method: 'GET', url: ROUTE_PATHS.status })
      await routes.get(ROUTE_PATHS.status).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.account.source, 'outlook-local')
      assert.equal(out.json.account.localEmail, 'alice.local@corp.com')
      assert.equal(out.json.account.serverUrl, 'https://exchange.corp.com/EWS/Exchange.asmx')
      assert.equal(out.json.outlookLocalSupported, true)
      assert.equal(out.json.passwordChecked, false)
      assert.equal(credAccessCount, 0, 'GET /status in local Outlook mode must NEVER touch credentials service')
    }

    // 5. GET /api/status?source=ews -> safely checks preserved EWS password status when UI switches back to EWS
    {
      const { req, res } = createMockReqRes({ method: 'GET', url: `${ROUTE_PATHS.status}?source=ews` })
      await routes.get(ROUTE_PATHS.status).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.passwordSet, true)
      assert.equal(out.json.passwordSource, 'credentials')
      assert.equal(out.json.passwordChecked, true)
    }

    // 6. Switch back to EWS and probe without re-sending password -> preserved password, localEmail, AND EWS ACL are restored!
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: { source: 'ews', localEmail: '' } }),
      })
      await routes.get(ROUTE_PATHS.save).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.state.account.source, 'ews')
      assert.equal(out.json.state.account.localEmail, 'alice.local@corp.com')
      assert.deepEqual(out.json.state.access, { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false })
      assert.equal(out.json.passwordSet, true)
    }
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'ews' }),
      })
      await routes.get(ROUTE_PATHS.probe).handler(req, res)
      assert.equal(res._read().statusCode, 200)
      assert.equal(ewsProbeCount, 1)
    }

    // 7. Invalid source rejected with 400 NET_001 on both probe and save (zero EWS calls!)
    for (const badSrc of ['', null, 'imap']) {
      {
        const { req, res } = createMockReqRes({
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ source: badSrc }),
        })
        await routes.get(ROUTE_PATHS.probe).handler(req, res)
        const out = res._read()
        assert.equal(out.statusCode, 400)
        assert.equal(out.json.error, 'NET_001')
        assert.equal(out.json.details.reason, 'invalid_source')
      }
      {
        const { req, res } = createMockReqRes({
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ account: { source: badSrc } }),
        })
        await routes.get(ROUTE_PATHS.save).handler(req, res)
        const out = res._read()
        assert.equal(out.statusCode, 400)
        assert.equal(out.json.error, 'NET_001')
        assert.equal(out.json.details.reason, 'invalid_source')
      }
    }
    assert.equal(ewsProbeCount, 1, 'invalid source must NEVER fall back to EWS')

    // 8. Unsupported non-macOS platform rejects local Outlook probe & save clearly with 400
    const winRoutes = new Map()
    const winCtx = {
      ...ctx,
      webServer: { register(r) { winRoutes.set(r.path, r); return () => {} } },
    }
    registerExchangeRoutes(winCtx, {
      statePath,
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxEmailExportMb: 50,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
      },
      env: {},
      outlookClientFactory: outlookDouble.factory,
      platform: 'win32',
    })
    {
      const { req, res } = createMockReqRes({ method: 'GET', url: ROUTE_PATHS.status })
      await winRoutes.get(ROUTE_PATHS.status).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.platform, 'win32')
      assert.equal(out.json.outlookLocalSupported, false)
    }
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'outlook-local', localEmail: 'alice.local@corp.com' }),
      })
      await winRoutes.get(ROUTE_PATHS.probe).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 400)
      assert.equal(out.json.details.reason, 'unsupported_platform')
    }
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: { source: 'outlook-local', localEmail: 'alice.local@corp.com' } }),
      })
      await winRoutes.get(ROUTE_PATHS.save).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 400)
      assert.equal(out.json.details.reason, 'unsupported_platform')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('manual and scheduled backups run in local Outlook mode with zero EWS/password calls, fail clearly on unsupported platform, and halt immediately on mid-run source/account switch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-backup-dual-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const backupHistoryPath = join(dir, 'backup-history.jsonl')
    const backupDir = join(dir, 'MailBackup')

    let ewsFactoryCalls = 0
    let passwordCalls = 0
    let now = localDate(2026, 12, 11, 2, 5)
    const outlookDouble = createOfflineOutlookDouble({ expectedEmail: 'local.backup@corp.com' })

    // 1. Local Outlook manual + scheduled backup succeeds with zero EWS & zero password calls
    await writeState(statePath, {
      account: {
        source: MAIL_SOURCES.OUTLOOK_LOCAL,
        localEmail: 'local.backup@corp.com',
        serverUrl: '',
      },
      access: {
        mode: 'whitelist',
        folders: ['收件箱'],
        emergencyLock: false,
      },
      backup: {
        dir: backupDir,
        range: 'all',
        schedule: 'daily',
        time: '02:00',
        scheduleUpdatedAt: localDate(2026, 12, 10, 10, 0).toISOString(),
      },
    })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      backupHistoryPath,
      clientFactory: () => {
        ewsFactoryCalls += 1
        throw new Error('EWS must NEVER be called during local Outlook backup')
      },
      outlookClientFactory: outlookDouble.factory,
      getPasswordFn: async () => {
        passwordCalls += 1
        throw new Error('Password store must NEVER be called during local Outlook backup')
      },
      platform: 'darwin',
      nowFn: () => now,
    })

    // Manual backup in local Outlook mode
    const manualRes = await controller.startManual()
    assert.deepEqual(manualRes, { accepted: true, statusCode: 202 })
    await waitUntil(async () => !(await controller.getSnapshot()).running)
    let st = await readBackupStatus(statusPath)
    assert.equal(st.lastOutcome, 'ok')
    assert.equal(st.savedCount, 1)
    assert.equal(ewsFactoryCalls, 0)
    assert.equal(passwordCalls, 0)
    assert.equal(outlookDouble.factoryCalls.length, 1)

    // Scheduled backup in local Outlook mode (deduplicates already backed-up email)
    const schedRes = await controller.tickScheduled()
    assert.equal(schedRes.triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastTrigger, 'scheduled')
    assert.equal(st.lastOutcome, 'ok')
    assert.equal(st.skippedCount, 1)
    assert.equal(st.lastScheduledSlot, '2026-12-11@02:00')
    assert.equal(ewsFactoryCalls, 0)
    assert.equal(passwordCalls, 0)
    assert.equal(outlookDouble.factoryCalls.length, 2)

    // 2. Non-macOS platform rejects both manual and scheduled local Outlook backups
    const winController = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      backupHistoryPath,
      clientFactory: () => { ewsFactoryCalls += 1; throw new Error('no ews') },
      outlookClientFactory: outlookDouble.factory,
      getPasswordFn: async () => { passwordCalls += 1; throw new Error('no pass') },
      platform: 'win32',
      nowFn: () => localDate(2026, 12, 12, 2, 5),
    })
    const winManual = await winController.startManual()
    assert.equal(winManual.accepted, false)
    assert.equal(winManual.statusCode, 400)
    assert.equal(winManual.details.reason, 'unsupported_platform')
    assert.deepEqual(await winController.tickScheduled(), { triggered: false, reason: 'unsupported_platform' })
    assert.equal(ewsFactoryCalls, 0)
    assert.equal(passwordCalls, 0)

    // 3. Mid-run source switch directly in runLocalBackup MUST fail with PERM_001 (source_changed) and never download under new ACL
    let liveState = normalizeState({
      account: { source: MAIL_SOURCES.EWS, serverUrl: 'https://ews.a/EWS/Exchange.asmx', username: 'alice' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    })
    let mimeDownloads = 0
    const midSwitchClient = {
      async findFolders() {
        return {
          rootId: 'r',
          folders: [
            { id: 'f1', parentId: 'r', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
            { id: 'f2', parentId: 'r', name: '机密目录', folderClass: 'IPF.Note', isRootChild: true },
          ],
        }
      },
      async listFolderItemsPage(folderId) {
        // Switch source + broaden ACL mid-run right after listing!
        liveState = normalizeState({
          account: { source: MAIL_SOURCES.OUTLOOK_LOCAL, localEmail: 'bob@corp.com' },
          access: { mode: 'blacklist', folders: [], emergencyLock: false },
        })
        return {
          items: [{ id: `item-${folderId}`, parentFolderId: folderId, subject: 'S', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<x@a>', size: 10 }],
          moreAvailable: false,
          nextOffset: 1,
          totalCount: 1,
        }
      },
      async getItemMime() {
        mimeDownloads += 1
        return { id: 'x', subject: 'S', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<x@a>', mimeBuffer: Buffer.from('eml') }
      },
    }
    await assert.rejects(
      () => runLocalBackup({
        ewsClient: midSwitchClient,
        readLiveState: async () => liveState,
        backupDir: join(dir, 'MidSwitchBackup'),
        range: 'all',
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'source_changed',
    )
    assert.equal(mimeDownloads, 0, 'old backup must NOT download items after source/account switched')

    // 4. End-to-end: running EWS backup is stopped immediately when POST /api/save switches to local Outlook, then new backup runs on local Outlook
    const e2eStatePath = join(dir, 'e2e-state.json')
    const e2eStatusPath = join(dir, 'e2e-status.json')
    const e2eBackupDir = join(dir, 'E2EBackup')
    await writeState(e2eStatePath, {
      account: { source: MAIL_SOURCES.EWS, serverUrl: 'https://ews.corp/EWS/Exchange.asmx', username: 'alice', email: 'alice@corp.com' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: e2eBackupDir, range: 'all', schedule: 'off' },
    })

    let enteredSlowEws
    const slowEwsStarted = new Promise((r) => { enteredSlowEws = r })
    let ewsDownloadCompleted = 0
    const e2eRoutes = new Map()
    const e2eOutlook = createOfflineOutlookDouble({ expectedEmail: 'local.after@corp.com' })
    const e2eCtx = {
      webServer: { register(r) { e2eRoutes.set(r.path, r); return () => {} } },
      connection: { requestRejection() { return undefined } },
      credentials: {
        async readRecord() { return { kind: 'api-key', key: 'ews-pass' } },
        async describeRecord() { return { configured: true, kind: 'api-key', writable: true } },
      },
      effect(fn) { return fn() },
    }
    const e2eController = createBackupController({
      ctx: e2eCtx,
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath: e2eStatePath,
      statusPath: e2eStatusPath,
      auditPath: join(dir, 'e2e-audit.jsonl'),
      backupHistoryPath: join(dir, 'e2e-bhist.jsonl'),
      clientFactory: () => ({
        async findFolders(signal) {
          enteredSlowEws()
          await new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
          return { rootId: 'r', folders: [] }
        },
        async listFolderItemsPage() { return { items: [], moreAvailable: false, nextOffset: 0, totalCount: 0 } },
        async getItemMime() { ewsDownloadCompleted += 1; return { mimeBuffer: Buffer.from('x') } },
      }),
      outlookClientFactory: e2eOutlook.factory,
      platform: 'darwin',
    })
    registerExchangeRoutes(e2eCtx, {
      statePath: e2eStatePath,
      auditPath: join(dir, 'e2e-audit.jsonl'),
      backupHistoryPath: join(dir, 'e2e-bhist.jsonl'),
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxEmailExportMb: 50,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
      },
      env: {},
      backupController: e2eController,
      outlookClientFactory: e2eOutlook.factory,
      platform: 'darwin',
    })

    const ewsStart = await e2eController.startManual()
    assert.equal(ewsStart.accepted, true)
    await slowEwsStarted

    // Switch source via POST /api/probe + POST /api/save with explicit authorization while EWS backup is running
    let switchProbeToken = ''
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: 'outlook-local',
          localEmail: 'local.after@corp.com',
        }),
      })
      await e2eRoutes.get(ROUTE_PATHS.probe).handler(req, res)
      const out = res._read()
      assert.equal(out.statusCode, 200)
      switchProbeToken = out.json.probeToken
      assert.ok(switchProbeToken)
    }
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          account: { source: 'outlook-local', localEmail: 'local.after@corp.com' },
          access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
          probeToken: switchProbeToken,
        }),
      })
      await e2eRoutes.get(ROUTE_PATHS.save).handler(req, res)
      assert.equal(res._read().statusCode, 200)
    }

    await waitUntil(async () => !(await e2eController.getSnapshot()).running)
    const stoppedStatus = await readBackupStatus(e2eStatusPath)
    assert.equal(stoppedStatus.lastOutcome, 'stopped')
    assert.equal(ewsDownloadCompleted, 0)

    // Subsequent backup immediately runs against Local Outlook
    const localStart = await e2eController.startManual()
    assert.equal(localStart.accepted, true)
    await waitUntil(async () => !(await e2eController.getSnapshot()).running)
    const localDoneStatus = await readBackupStatus(e2eStatusPath)
    assert.equal(localDoneStatus.lastOutcome, 'ok')
    assert.equal(localDoneStatus.savedCount, 1)
    assert.equal(e2eOutlook.factoryCalls.length, 2) // 1 probe + 1 backup
    assert.equal(e2eOutlook.factoryCalls[1].email, 'local.after@corp.com')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('client.js supports EWS <-> local Outlook switching, bilingual notices, refresh + switch back, unsupported platform error, and stale-probe race protection', async () => {
  const clientCode = await readFile(resolve(ROOT, 'client.js'), 'utf8')

  let serverState = {
    account: {
      source: 'ews',
      serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
      email: 'alice@corp.com',
      domain: 'CORP',
      username: 'alice@corp.com',
      localEmail: '',
    },
    access: {
      mode: 'blacklist',
      folders: ['机密目录'],
      emergencyLock: false,
    },
    accessPolicies: {
      'ews:https://exchange.corp.com/ews/exchange.asmx|corp|alice@corp.com': {
        mode: 'blacklist',
        folders: ['机密目录'],
      },
    },
    ui: { showSidebarEntry: true, lastSeenVersion: '2.3.1' },
    backup: {
      dir: '/Users/alice/Mail-Assistant-Backup',
      range: '90d',
      schedule: 'off',
      time: '02:00',
      dayOfWeek: 0,
    },
  }
  let serverPlatform = 'darwin'
  let serverOutlookSupported = true
  let deferredEwsProbeResolve = null
  let deferredLocalProbeResolve = null
  const fetchCalls = []

  const buildStatusResponse = (url) => {
    const wantsEwsPass = String(url).includes('source=ews')
    const checkPass = serverState.account.source === 'ews' || wantsEwsPass
    return {
      ok: true,
      version: '1.1.0',
      pluginVersion: '2.3.1',
      platform: serverPlatform,
      outlookLocalSupported: serverOutlookSupported,
      account: { ...serverState.account },
      access: { ...serverState.access, folders: [...serverState.access.folders] },
      accessPolicies: structuredClone(serverState.accessPolicies),
      activeAccountKey: getAccountAccessKey(serverState.account),
      ui: { ...serverState.ui },
      backup: { ...serverState.backup },
      defaultBackupDir: '/Users/alice/Mail-Assistant-Backup',
      backupStatus: { running: false, trigger: null, phase: 'idle', currentFolder: '', processedCount: 0, savedCount: 0, skippedCount: 0, failedCount: 0, startedAt: null, lastRun: null, nextScheduledAt: null },
      backupHistoryCount: 0,
      passwordSet: checkPass ? true : false,
      passwordSource: checkPass ? 'credentials' : 'none',
      passwordChecked: checkPass,
      limits: {
        max_search_results: 100,
        max_attachment_mb: 25,
        max_email_export_mb: 50,
        max_body_chars: 20000,
        request_timeout_seconds: 30,
        explicit_prefix: '@mail',
      },
    }
  }

  let loaded = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load(entry) { loaded = entry } },
      localStorage: { getItem() { return null }, setItem() {} },
    },
    localStorage: { getItem() { return null }, setItem() {} },
    fetch: async (url, opts = {}) => {
      const method = opts.method || 'GET'
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null
      fetchCalls.push({ url: String(url), method, body })

      if (String(url).startsWith('dsh-exchange/api/status') && method === 'GET') {
        return { ok: true, status: 200, async text() { return JSON.stringify(buildStatusResponse(url)) } }
      }
      if (String(url) === 'dsh-exchange/api/probe' && method === 'POST') {
        if (body?.source === 'ews' && deferredEwsProbeResolve === 'DEFER') {
          return new Promise((resolvePromise) => {
            deferredEwsProbeResolve = () => resolvePromise({
              ok: true,
              status: 200,
              async text() {
                return JSON.stringify({
                  ok: true,
                  source: 'ews',
                  folders: [
                    { path: '收件箱', name: '收件箱' },
                    { path: '旧EWS目录', name: '旧EWS目录' },
                  ],
                })
              },
            })
          })
        }
        if (body?.source === 'outlook-local') {
          if (body.localEmail === 'acct-a@corp.com' && deferredLocalProbeResolve === 'DEFER') {
            return new Promise((resolvePromise) => {
              deferredLocalProbeResolve = () => resolvePromise({
                ok: true,
                status: 200,
                async text() {
                  return JSON.stringify({
                    ok: true,
                    source: 'outlook-local',
                    email: 'acct-a@corp.com',
                    folders: [
                      { path: '收件箱', name: '收件箱' },
                      { path: '账号A专属目录', name: '账号A专属目录' },
                    ],
                  })
                },
              })
            })
          }
          return {
            ok: true,
            status: 200,
            async text() {
              return JSON.stringify({
                ok: true,
                source: 'outlook-local',
                email: body.localEmail,
                probeToken: `tok:${body.localEmail}`,
                accountKey: `outlook-local:${String(body.localEmail || '').trim().toLowerCase()}`,
                folders: body.localEmail === 'acct-b@corp.com'
                  ? [
                      { path: '收件箱', name: '收件箱' },
                      { path: '账号B专属目录', name: '账号B专属目录' },
                    ]
                  : [
                      { path: '收件箱', name: '收件箱' },
                      { path: '本地项目', name: '本地项目' },
                    ],
              })
            },
          }
        }
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              ok: true,
              source: 'ews',
              folders: [
                { path: '收件箱', name: '收件箱' },
                { path: 'EWS项目', name: 'EWS项目' },
              ],
            })
          },
        }
      }
      if (String(url) === 'dsh-exchange/api/save' && method === 'POST') {
        if (body?.account) {
          serverState = {
            ...serverState,
            account: { ...serverState.account, ...body.account },
          }
        }
        if (body?.access) {
          serverState = {
            ...serverState,
            access: { ...serverState.access, ...body.access },
          }
        }
        const savedKey = getAccountAccessKey(serverState.account)
        if (savedKey) {
          serverState = {
            ...serverState,
            accessPolicies: {
              ...serverState.accessPolicies,
              [savedKey]: { mode: serverState.access.mode, folders: [...serverState.access.folders] },
            },
          }
        }
        if (body?.backup) {
          serverState = {
            ...serverState,
            backup: { ...serverState.backup, ...body.backup },
          }
        }
        const checked = serverState.account.source === 'ews'
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              ok: true,
              state: serverState,
              backupStatus: { running: false, trigger: null, phase: 'idle', currentFolder: '', processedCount: 0, savedCount: 0, skippedCount: 0, failedCount: 0, startedAt: null, lastRun: null, nextScheduledAt: null },
              passwordSet: checked ? true : false,
              passwordSource: checked ? 'credentials' : 'none',
              passwordChecked: checked,
            })
          },
        }
      }
      if (String(url).startsWith('dsh-exchange/api/history')) {
        return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, items: [], total: 0, unfilteredTotal: 0, hasMore: false, stats: { total: 0, read: 0, draft: 0, search: 0, analyze: 0, modify: 0, denied: 0, error: 0 } }) } }
      }
      return { ok: false, status: 404, async text() { return '{}' } }
    },
    console,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
  }
  vm.runInNewContext(clientCode, sandbox, { filename: 'client.js' })

  const createPanelHarness = () => {
    const states = []
    const refs = []
    const effects = []
    const memos = []
    let stateIdx = 0
    let refIdx = 0
    let effectIdx = 0
    let memoIdx = 0
    const depsEqual = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
    const fakeReact = {
      createElement(type, props, ...children) { return { type, props, children } },
      useState(init) {
        const i = stateIdx++
        if (states.length <= i) states.push(typeof init === 'function' ? init() : init)
        return [states[i], (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v }]
      },
      useEffect(fn, deps) {
        const i = effectIdx++
        const prev = effects[i]
        const shouldRun = !prev || deps === undefined || !depsEqual(prev.deps, deps)
        effects[i] = { fn, deps, cleanup: prev?.cleanup, pending: shouldRun }
      },
      useCallback(fn, deps) {
        const i = memoIdx++
        const prev = memos[i]
        if (prev && deps !== undefined && depsEqual(prev.deps, deps)) return prev.val
        memos[i] = { deps, val: fn }
        return fn
      },
      useMemo(fn, deps) {
        const i = memoIdx++
        const prev = memos[i]
        if (prev && deps !== undefined && depsEqual(prev.deps, deps)) return prev.val
        const val = fn()
        memos[i] = { deps, val }
        return val
      },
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
    const registeredLocales = {}
    const slots = []
    const mockCtx = {
      get() { return undefined },
      locale: {
        register(ns, dicts) { registeredLocales[ns] = dicts; return () => {} },
        bind(ns) { return (k) => registeredLocales[ns]?.en?.[k] ?? k },
      },
      slots: {
        inject(_n, cb) { cb(); return () => {} },
        register(opts, comp) { slots.push({ opts, comp }); return () => {} },
      },
      inject() { return () => {} },
      effect(fn) { fn(); return () => {} },
    }
    plugin.apply(mockCtx)
    const makeT = (lang) => (key, vars) => {
      let s = registeredLocales['dsh-exchange'][lang][key] ?? key
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v))
      return s
    }
    const settingsEntry = slots.find((r) => r.opts.name === 'settings.section')
    const render = (tFn) => {
      stateIdx = 0; refIdx = 0; effectIdx = 0; memoIdx = 0
      const tree = settingsEntry.comp({ t: tFn })
      for (const eff of effects) {
        if (eff.pending) {
          eff.pending = false
          if (typeof eff.cleanup === 'function') eff.cleanup()
          eff.cleanup = eff.fn()
        }
      }
      return tree
    }
    return { plugin, enT: makeT('en'), zhT: makeT('zh'), render }
  }

  const collectNodes = (tree, pred, out = []) => {
    if (!tree || typeof tree !== 'object') return out
    if (pred(tree)) out.push(tree)
    if (Array.isArray(tree.children)) for (const c of tree.children) collectNodes(c, pred, out)
    return out
  }
  const collectText = (tree, parts = []) => {
    if (typeof tree === 'string' || typeof tree === 'number') parts.push(String(tree))
    else if (tree && typeof tree === 'object' && Array.isArray(tree.children)) {
      for (const c of tree.children) collectText(c, parts)
    }
    return parts.join(' ')
  }

  // Session 1: Start in EWS -> start slow EWS probe -> switch to Local Outlook -> verify late EWS probe discarded -> load local folders -> save
  const h1 = createPanelHarness()
  assert.equal(h1.plugin.__validateClientLocalEmail('alice@corp.com'), null)
  assert.equal(h1.plugin.__validateClientLocalEmail('not-email'), 'errInvalidLocalEmail')
  assert.equal(h1.plugin.__suggestInitialLocalEmail({ email: 'alice@corp.com', username: 'alice' }), 'alice@corp.com')
  assert.match(
    h1.plugin.__formatApiError({ error: 'PERM_001', message: 'macOS 拒绝授权', details: { source: 'outlook-local' } }, 403, h1.zhT),
    /macOS 拒绝授权/,
  )
  assert.match(
    h1.plugin.__formatApiError({ error: 'NET_001', details: { reason: 'unsupported_platform' } }, 400, h1.enT),
    /macOS/i,
  )

  h1.render(h1.zhT)
  await new Promise((r) => setTimeout(r, 20))
  const ewsTree = h1.render(h1.zhT)

  const ewsOpt = collectNodes(ewsTree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-ews')[0]
  const localOpt = collectNodes(ewsTree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-outlook-local')[0]
  assert.equal(ewsOpt.props['aria-checked'], true)
  assert.equal(localOpt.props['aria-checked'], false)

  // Start a slow EWS probe (will resolve LATE after switching to Local Outlook)
  deferredEwsProbeResolve = 'DEFER'
  const slowEwsProbePromise = collectNodes(ewsTree, (n) => n.props?.['data-testid'] === 'dsh-ex-probe-btn')[0].props.onClick()
  await new Promise((r) => setTimeout(r, 10))

  // Switch to Local Outlook while EWS probe is still in-flight!
  localOpt.props.onClick()
  const localTreeZh = h1.render(h1.zhT)
  const localTreeEn = h1.render(h1.enT)

  // EWS URL/password inputs hidden; local email pre-filled from EWS email; notices present in BOTH ZH & EN
  assert.equal(collectNodes(localTreeZh, (n) => n.props?.id === 'dsh-ex-server-url').length, 0)
  assert.equal(collectNodes(localTreeZh, (n) => n.props?.id === 'dsh-ex-password').length, 0)
  const localEmailInput = collectNodes(localTreeZh, (n) => n.props?.id === 'dsh-ex-local-email')[0]
  assert.equal(localEmailInput.props.value, 'alice@corp.com')

  const noticeZh = collectText(collectNodes(localTreeZh, (n) => n.props?.['data-testid'] === 'dsh-ex-outlook-notice')[0])
  assert.match(noticeZh, /自动化授权/)
  assert.match(noticeZh, /仅已同步内容/)
  assert.match(noticeZh, /客户端自行同步/)

  const noticeEn = collectText(collectNodes(localTreeEn, (n) => n.props?.['data-testid'] === 'dsh-ex-outlook-notice')[0])
  assert.match(noticeEn, /Automation permission/i)
  assert.match(noticeEn, /Synced content only/i)
  assert.match(noticeEn, /Client self-sync/i)

  // Unseen Local Outlook account MUST NOT inherit EWS blacklist ('机密目录'); defaults to empty whitelist with re-auth notice; Back Up Now disabled until saved
  assert.doesNotMatch(collectText(localTreeZh), /机密目录/, 'EWS ACL must NOT leak into unseen local Outlook account')
  assert.equal(collectNodes(localTreeZh, (n) => n.props?.['data-testid'] === 'dsh-ex-reauth-notice').length, 1, 're-auth notice must be shown on first switch')
  const whitelistRadioBeforeProbe = collectNodes(localTreeZh, (n) => n.type === 'input' && n.props?.name === 'dsh-ex-mode' && n.props?.value === 'whitelist')[0]
  const blacklistRadioBeforeProbe = collectNodes(localTreeZh, (n) => n.type === 'input' && n.props?.name === 'dsh-ex-mode' && n.props?.value === 'blacklist')[0]
  assert.equal(whitelistRadioBeforeProbe.props.checked, true, 'first switch must default to whitelist mode')
  assert.equal(blacklistRadioBeforeProbe.props.disabled, true, 'blacklist mode must stay disabled until new account folders are probed')
  assert.equal(collectNodes(localTreeZh, (n) => n.props?.['data-testid'] === 'dsh-ex-backup-start-btn')[0].props.disabled, true)

  // Load Local Outlook folders (Request #2 finishes FIRST)
  const localProbeBtn = collectNodes(localTreeZh, (n) => n.props?.['data-testid'] === 'dsh-ex-probe-btn')[0]
  assert.equal(localProbeBtn.props.disabled, false)
  await localProbeBtn.props.onClick()

  // Now resolve the LATE EWS probe (Request #1)!
  assert.equal(typeof deferredEwsProbeResolve, 'function')
  deferredEwsProbeResolve()
  await slowEwsProbePromise
  await new Promise((r) => setTimeout(r, 10))

  const afterLateTree = h1.render(h1.zhT)
  const afterLateText = collectText(afterLateTree)
  assert.match(afterLateText, /本地项目/, 'Local Outlook folders must remain loaded')
  assert.doesNotMatch(afterLateText, /旧EWS目录/, 'Late EWS probe response MUST be discarded after switching modes')

  // Probe success banner must guide the correct order: configure folders BELOW first, then click Save ABOVE
  const probeBannerZh = collectText(collectNodes(afterLateTree, (n) => n.props?.role === 'status' && /已从本地 Microsoft Outlook 加载/.test(collectText(n)))[0])
  assert.match(probeBannerZh, /先在下方「文件夹权限控制」/, 'probe hint must point users to the folder policy card below first')
  assert.match(probeBannerZh, /再点击上方「保存」/, 'probe hint must direct users to the Save button above afterwards')
  assert.doesNotMatch(probeBannerZh, /点击下方「保存」/, 'probe hint must not claim Save is below the banner')
  const probeHintEn = h1.enT('probeUnsavedHint')
  assert.match(probeHintEn, /Folder Access Policy" below/, 'EN probe hint must point to the folder policy card below first')
  assert.match(probeHintEn, /then click Save above/, 'EN probe hint must direct users to Save above afterwards')

  // Explicitly select '本地项目' after probing, then Save -> payload carries probeToken, explicit whitelist, and NO EWS fields/password
  const localProjectRow = collectNodes(afterLateTree, (n) => n.props?.role === 'listitem' && collectText(n).includes('本地项目'))[0]
  assert.ok(localProjectRow, 'probed local folder row must exist')
  const localProjectCb = collectNodes(localProjectRow, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0]
  assert.equal(localProjectCb.props.checked, false, 'probed folders on unseen account must start unchecked')
  localProjectCb.props.onChange({ target: { checked: true } })

  const afterSelectTree = h1.render(h1.zhT)
  const saveBtn = collectNodes(afterSelectTree, (n) => n.type === 'button' && collectText(n) === '保存')[0]
  assert.equal(saveBtn.props.disabled, false)
  await saveBtn.props.onClick()
  const localSaveCall = fetchCalls.filter((c) => c.url === 'dsh-exchange/api/save').pop()
  assert.deepEqual(localSaveCall.body.account, { source: 'outlook-local', localEmail: 'alice@corp.com' })
  assert.deepEqual(localSaveCall.body.access, { mode: 'whitelist', folders: ['本地项目'], emergencyLock: false })
  assert.equal(localSaveCall.body.probeToken, 'tok:alice@corp.com')
  assert.equal('password' in localSaveCall.body, false)
  assert.equal('clearPassword' in localSaveCall.body, false)

  // Back Up Now is enabled after saving in Local Outlook mode!
  const postLocalSaveTree = h1.render(h1.zhT)
  assert.equal(collectNodes(postLocalSaveTree, (n) => n.props?.['data-testid'] === 'dsh-ex-backup-start-btn')[0].props.disabled, false)

  // Verify account switch within Local Outlook purges stale folder tree, resets ACL to empty whitelist (NO carryover from alice@corp.com!), shows re-auth notice, and discards late probe response for previous account
  collectNodes(postLocalSaveTree, (n) => n.props?.id === 'dsh-ex-local-email')[0].props.onChange({ target: { value: 'acct-a@corp.com' } })
  const acctATree = h1.render(h1.zhT)
  assert.doesNotMatch(collectText(acctATree), /本地项目/, 'changing localEmail must immediately purge stale folder tree and previous account ACL')
  assert.equal(collectNodes(acctATree, (n) => n.props?.['data-testid'] === 'dsh-ex-reauth-notice').length, 1, 'changing localEmail to unseen account must prompt re-authorization')

  deferredLocalProbeResolve = 'DEFER'
  const slowAcctAProbe = collectNodes(acctATree, (n) => n.props?.['data-testid'] === 'dsh-ex-probe-btn')[0].props.onClick()
  await new Promise((r) => setTimeout(r, 10))
  // User edits localEmail to Account B while Account A probe is still in-flight, then loads Account B folders
  collectNodes(h1.render(h1.zhT), (n) => n.props?.id === 'dsh-ex-local-email')[0].props.onChange({ target: { value: 'acct-b@corp.com' } })
  const acctBTree = h1.render(h1.zhT)
  await collectNodes(acctBTree, (n) => n.props?.['data-testid'] === 'dsh-ex-probe-btn')[0].props.onClick()
  // Now Account A probe resolves LATE
  assert.equal(typeof deferredLocalProbeResolve, 'function')
  deferredLocalProbeResolve()
  await slowAcctAProbe
  await new Promise((r) => setTimeout(r, 10))
  const afterAcctBLateTree = h1.render(h1.zhT)
  assert.match(collectText(afterAcctBLateTree), /账号B专属目录/)
  assert.doesNotMatch(collectText(afterAcctBLateTree), /账号A专属目录/, 'late probe response from Account A must be discarded after switching to Account B')

  // Session 2: Simulate page refresh (fresh component mount loading saved local Outlook state)
  const h2 = createPanelHarness()
  h2.render(h2.zhT)
  await new Promise((r) => setTimeout(r, 20))
  const refreshedTree = h2.render(h2.zhT)
  assert.equal(collectNodes(refreshedTree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-outlook-local')[0].props['aria-checked'], true)
  assert.equal(collectNodes(refreshedTree, (n) => n.props?.id === 'dsh-ex-local-email')[0].props.value, 'alice@corp.com')
  assert.match(collectText(refreshedTree), /本地项目/, 'refreshed local Outlook view must show its saved whitelist folder')

  // Switch back to EWS -> preserved EWS fields + remembered EWS blacklist ACL reappear AND password status syncs via ?source=ews
  collectNodes(refreshedTree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-ews')[0].props.onClick()
  await new Promise((r) => setTimeout(r, 20))
  const switchedBackTree = h2.render(h2.zhT)
  assert.equal(collectNodes(switchedBackTree, (n) => n.props?.id === 'dsh-ex-server-url')[0].props.value, 'https://exchange.corp.com/EWS/Exchange.asmx')
  assert.equal(collectNodes(switchedBackTree, (n) => n.props?.id === 'dsh-ex-domain')[0].props.value, 'CORP')
  assert.equal(collectNodes(switchedBackTree, (n) => n.props?.id === 'dsh-ex-username')[0].props.value, 'alice@corp.com')
  assert.match(collectText(switchedBackTree), /机密目录/, 'switching back to EWS must restore EWS remembered ACL')
  assert.doesNotMatch(collectText(switchedBackTree), /本地项目/, 'Local Outlook ACL must not bleed into EWS view')
  assert.equal(
    collectNodes(switchedBackTree, (n) => n.type === 'input' && n.props?.name === 'dsh-ex-mode' && n.props?.value === 'blacklist')[0].props.checked,
    true,
    'switching back to EWS must restore EWS blacklist mode',
  )
  assert.ok(fetchCalls.some((c) => c.url === 'dsh-exchange/api/status?source=ews'))
  assert.match(collectText(switchedBackTree), /已设置（宿主凭据库）/)

  // Session 3: Unsupported non-macOS platform shows explicit error & disables Local Outlook save/probe/backup
  serverPlatform = 'win32'
  serverOutlookSupported = false
  serverState.account.source = 'ews'
  const h3 = createPanelHarness()
  h3.render(h3.zhT)
  await new Promise((r) => setTimeout(r, 20))
  const winEwsTree = h3.render(h3.zhT)
  collectNodes(winEwsTree, (n) => n.props?.['data-testid'] === 'dsh-ex-source-outlook-local')[0].props.onClick()
  const winLocalTree = h3.render(h3.zhT)
  assert.equal(collectNodes(winLocalTree, (n) => n.props?.['data-testid'] === 'dsh-ex-outlook-unsupported').length, 1)
  assert.equal(collectNodes(winLocalTree, (n) => n.props?.['data-testid'] === 'dsh-ex-probe-btn')[0].props.disabled, true)
  assert.equal(collectNodes(winLocalTree, (n) => n.type === 'button' && collectText(n) === '保存')[0].props.disabled, true)
  assert.equal(collectNodes(winLocalTree, (n) => n.props?.['data-testid'] === 'dsh-ex-backup-start-btn')[0].props.disabled, true)
})

test('buildDistTree packages src/mail-client.js and src/outlook/** without dev-time dynamic fallback', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-ex-dist-mailclient-'))
  try {
    await buildDistTree({ rootDir: ROOT, outDir })
    await stat(join(outDir, 'src/mail-client.js'))
    await stat(join(outDir, 'src/outlook/client.js'))
    await stat(join(outDir, 'client.js'))
    await stat(join(outDir, 'docs/DETAIL.md'))
    await stat(join(outDir, 'docs/DETAIL.zh.md'))
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }

  // Dev-time temporary dynamic fallback MUST be removed now that src/outlook/client.js is landed
  const mailClientSrc = await readFile(join(ROOT, 'src/mail-client.js'), 'utf8')
  assert.doesNotMatch(mailClientSrc, /loadDefaultOutlookClientFactory|outlook_adapter_unavailable|await import\(/)
  assert.equal(NON_RETRYABLE_NET_REASONS.has('outlook_adapter_unavailable'), false)

  // Offline contract verification: construct via default static createOutlookClient without invoking any Outlook/osascript call
  const res = await createMailClient({
    state: normalizeState({
      account: { source: MAIL_SOURCES.OUTLOOK_LOCAL, localEmail: 'contract.check@company.com' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
    }),
    timeoutMs: 15000,
    platform: 'darwin',
    ewsClientFactory: () => { throw new Error('EWS factory must not be called') },
    getPasswordFn: async () => { throw new Error('Password store must not be called') },
  })
  assert.equal(res.source, MAIL_SOURCES.OUTLOOK_LOCAL)
  assert.equal(res.email, 'contract.check@company.com')
  const expectedMethods = [
    'findFolders',
    'findItems',
    'getItem',
    'getItemExportMeta',
    'getItemMime',
    'listFolderItemsPage',
    'findConversationItems',
    'downloadAttachment',
    'saveDraft',
    'createReplyDraft',
    'updateDraft',
    'deleteDraft',
    'moveItem',
    'markItem',
    'deleteItem',
  ]
  for (const method of expectedMethods) {
    assert.equal(typeof res.client[method], 'function', `createOutlookClient must expose ${method}()`)
  }
})

test('per-account accessPolicies isolation, legacy state migration, and empty-whitelist deny-all across permissions, tools, and backup', async () => {
  // 1. Account identity keys distinguish sources, emails, servers, domains, and usernames
  assert.equal(getAccountAccessKey({ source: 'ews', serverUrl: '', email: '', domain: '', username: '' }), '')
  assert.equal(getAccountAccessKey({ source: 'outlook-local', localEmail: '' }), '')
  const ewsKey = getAccountAccessKey({
    source: 'ews',
    serverUrl: 'https://Exchange.Corp.com/EWS/Exchange.asmx',
    domain: 'CORP',
    username: 'Alice',
    email: 'alice@corp.com',
  })
  const ewsKeySamePrincipal = getAccountAccessKey({
    source: 'ews',
    serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
    domain: 'corp',
    username: 'alice',
    email: '',
  })
  const localKeyAlice = getAccountAccessKey({ source: 'outlook-local', localEmail: 'Alice@Corp.com' })
  const localKeyBob = getAccountAccessKey({ source: 'outlook-local', localEmail: 'bob@corp.com' })
  assert.equal(ewsKey, ewsKeySamePrincipal)
  assert.notEqual(ewsKey, localKeyAlice)
  assert.notEqual(localKeyAlice, localKeyBob)

  // 2. Legacy state.json without source/localEmail/accessPolicies migrates seamlessly and seeds EWS remembered policy
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-acl-legacy-'))
  try {
    const statePath = join(dir, 'state.json')
    await writeFile(statePath, JSON.stringify({
      version: '1.1.0',
      account: {
        serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
        email: 'alice@corp.com',
        domain: 'CORP',
        username: 'alice',
      },
      access: {
        mode: 'blacklist',
        folders: ['人事资料'],
        emergencyLock: false,
      },
    }), { mode: 0o600 })

    const legacy = await readState(statePath)
    assert.equal(legacy.account.source, 'ews')
    assert.equal(legacy.access.mode, 'blacklist')
    assert.deepEqual(legacy.access.folders, ['人事资料'])
    assert.deepEqual(legacy.accessPolicies[ewsKey], { mode: 'blacklist', folders: ['人事资料'] })

    // 3. Empty whitelist strictly denies ALL folders at permission layer, tool layer, and backup layer
    const emptyWhitelist = { mode: 'whitelist', folders: [], emergencyLock: false }
    for (const path of ['收件箱', '已发送', 'Inbox', 'Projects/Widevine']) {
      assert.deepEqual(isFolderAllowed(path, emptyWhitelist), { allowed: false, reason: 'not_in_whitelist' })
    }

    await writeState(statePath, {
      account: { source: MAIL_SOURCES.OUTLOOK_LOCAL, localEmail: 'new.user@corp.com' },
      access: emptyWhitelist,
    })
    const outlookDouble = createOfflineOutlookDouble({ expectedEmail: 'new.user@corp.com' })
    const tools = createExchangeTools({
      ctx: {},
      config: {
        maxSearchResults: 50,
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
      auditPath: join(dir, 'audit.jsonl'),
      activityPath: join(dir, 'activity.jsonl'),
      outlookClientFactory: outlookDouble.factory,
      platform: 'darwin',
    })
    const byName = new Map(tools.map((t) => [t.name, t]))
    const exec = { signal: new AbortController().signal }

    const listed = await byName.get('exchange_list_folders').execute({ readable_only: true }, exec)
    assert.deepEqual(listed.folders, [], 'empty whitelist must mark zero folders readable')
    const allSearch = await byName.get('exchange_search_emails').execute({}, exec)
    assert.deepEqual(allSearch, { emails: [], total: 0 })
    await assert.rejects(
      () => byName.get('exchange_search_emails').execute({ folder: '收件箱' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => byName.get('exchange_read_email').execute({ email_id: 'ol-msg-1' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    const backupRes = await runLocalBackup({
      ewsClient: outlookDouble.factory({ email: 'new.user@corp.com', access: emptyWhitelist }),
      readLiveState: () => readState(statePath),
      backupDir: join(dir, 'EmptyWhitelistBackup'),
      range: 'all',
    })
    assert.equal(backupRes.savedCount, 0, 'empty whitelist must back up zero emails')
    assert.equal(backupRes.foldersScanned, 0)

    // Real createOutlookClient with offline fake runner MUST also deny access under empty whitelist
    const { createOutlookClient } = await import('../../src/outlook/client.js')
    const realOutlookWithFakeRunner = createOutlookClient({
      email: 'new.user@corp.com',
      access: emptyWhitelist,
      runner: {
        async invoke(payload) {
          if (payload.op === 'listFolders') {
            return {
              data: {
                accountId: 1,
                rootFolderId: 0,
                rawFolders: [
                  { localId: 10, accountId: 1, parentLocalId: 0, name: '收件箱' },
                ],
                specialFolderIds: { inbox: 10 },
              },
            }
          }
          throw new Error(`Unexpected runner op ${payload.op} when empty whitelist should fail closed`)
        },
      },
    })
    const realFolders = await realOutlookWithFakeRunner.findFolders()
    assert.equal(realFolders.folders.length, 1)
    await assert.rejects(
      () => realOutlookWithFakeRunner.findItems(realFolders.folders[0].id, {}),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001 && err.details.reason === 'not_in_whitelist',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HTTP routes strictly isolate local/EWS account fields, block silent ACL/blacklist carryover across source or identity switches, allow probed explicit authorization, and keep global emergencyLock', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-routes-acl-iso-'))
  try {
    const statePath = join(dir, 'state.json')
    const routes = new Map()
    const credStore = new Map()
    let credAccessCount = 0

    const ctx = {
      webServer: { register(r) { routes.set(r.path, r); return () => routes.delete(r.path) } },
      connection: { requestRejection() { return undefined } },
      credentials: {
        async readRecord(k) { credAccessCount += 1; return credStore.get(k) },
        async describeRecord(k) {
          credAccessCount += 1
          return { configured: credStore.has(k), kind: credStore.get(k)?.kind, writable: true }
        },
        async modifyRecord(k, mutate) {
          credAccessCount += 1
          const next = await mutate(credStore.get(k))
          if (next !== undefined) credStore.set(k, next)
          return next
        },
        async deleteRecord(k) { credAccessCount += 1; credStore.delete(k) },
      },
      effect(fn) { return fn() },
    }

    const folderMapByLocalEmail = {
      'alice.local@corp.com': [
        { id: 'a1', parentId: 'r', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
        { id: 'a2', parentId: 'r', name: '本地项目A', folderClass: 'IPF.Note', isRootChild: true },
        { id: 'a3', parentId: 'r', name: '私密', folderClass: 'IPF.Note', isRootChild: true },
      ],
      'bob.local@corp.com': [
        { id: 'b1', parentId: 'r', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
        { id: 'b2', parentId: 'r', name: '本地项目B', folderClass: 'IPF.Note', isRootChild: true },
      ],
    }

    registerExchangeRoutes(ctx, {
      statePath,
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxEmailExportMb: 50,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
      },
      env: {},
      clientFactory: () => ({
        async findFolders() {
          return {
            rootId: 'ews-r',
            folders: [
              { id: 'e1', parentId: 'ews-r', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
              { id: 'e2', parentId: 'ews-r', name: 'EWS机密', folderClass: 'IPF.Note', isRootChild: true },
            ],
          }
        },
      }),
      outlookClientFactory: ({ email }) => ({
        async findFolders() {
          const folders = folderMapByLocalEmail[email]
          if (!folders) {
            throw new ExchangeError(ERROR_CODES.AUTH_001, `未找到 ${email}`)
          }
          return { rootId: 'r', folders }
        },
      }),
      platform: 'darwin',
    })

    const post = async (path, payload) => {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      await routes.get(path).handler(req, res)
      return res._read()
    }
    const get = async (url) => {
      const { req, res } = createMockReqRes({ method: 'GET', url })
      await routes.get(ROUTE_PATHS.status).handler(req, res)
      return res._read()
    }

    // 0. Fresh install (no state.json yet): saving local Outlook directly WITHOUT probing must default to empty whitelist (NEVER inherit defaultState() blacklist!)
    {
      const freshOut = await post(ROUTE_PATHS.save, {
        account: { source: 'outlook-local', localEmail: 'alice.local@corp.com' },
        access: { mode: 'blacklist', folders: [], emergencyLock: false },
      })
      assert.equal(freshOut.statusCode, 200)
      assert.deepEqual(freshOut.json.state.access, { mode: 'whitelist', folders: [], emergencyLock: false })
      assert.equal(freshOut.json.accessReset, true)
      // Remove fresh file so Step 1 below starts clean as EWS
      await rm(statePath, { force: true })
    }

    // 1. Setup EWS with BLACKLIST (most dangerous to leak!) + password
    {
      const out = await post(ROUTE_PATHS.save, {
        account: {
          source: 'ews',
          serverUrl: 'https://ews.corp.com/EWS/Exchange.asmx',
          email: 'alice@corp.com',
          domain: 'CORP',
          username: 'alice',
        },
        password: 'ews-secret-password',
        access: { mode: 'blacklist', folders: ['EWS机密'], emergencyLock: false },
      })
      assert.equal(out.statusCode, 200)
      assert.deepEqual(out.json.state.access, { mode: 'blacklist', folders: ['EWS机密'], emergencyLock: false })
    }

    // 2. Acceptance Repro #1 + #2: Save local mode WITH empty EWS fields AND carried-over EWS blacklist (without probe)
    //    MUST NOT overwrite EWS fields/credentials, MUST NOT carry over blacklist -> forces empty whitelist!
    credAccessCount = 0
    {
      const out = await post(ROUTE_PATHS.save, {
        account: {
          source: 'outlook-local',
          localEmail: 'alice.local@corp.com',
          serverUrl: '',
          email: '',
          username: '',
          domain: '',
        },
        access: { mode: 'blacklist', folders: ['EWS机密'], emergencyLock: false },
        password: 'evil-overwrite',
        clearPassword: true,
      })
      assert.equal(out.statusCode, 200)
      assert.equal(credAccessCount, 0)
      assert.equal(out.json.state.account.source, 'outlook-local')
      assert.equal(out.json.state.account.localEmail, 'alice.local@corp.com')
      // EWS fields completely intact!
      assert.equal(out.json.state.account.serverUrl, 'https://ews.corp.com/EWS/Exchange.asmx')
      assert.equal(out.json.state.account.email, 'alice@corp.com')
      assert.equal(out.json.state.account.username, 'alice')
      assert.equal(out.json.state.account.domain, 'CORP')
      // Active ACL forced to empty whitelist (deny all)!
      assert.deepEqual(out.json.state.access, { mode: 'whitelist', folders: [], emergencyLock: false })
      assert.equal(out.json.accessReset, true)
      assert.equal(out.json.reauthRequired, true)
    }

    // Also verify invalid/non-empty EWS fields in local save are completely ignored (never written or failing EWS URL check)
    {
      const out = await post(ROUTE_PATHS.save, {
        account: {
          source: 'outlook-local',
          localEmail: 'alice.local@corp.com',
          serverUrl: 'http://evil.invalid/EWS/Exchange.asmx',
          username: 'hijacked',
        },
      })
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.state.account.serverUrl, 'https://ews.corp.com/EWS/Exchange.asmx')
      assert.equal(out.json.state.account.username, 'alice')
      assert.equal(credAccessCount, 0)
    }

    // 3. Switch back to EWS (even with localEmail: '') -> preserves localEmail AND restores EWS blacklist!
    {
      const out = await post(ROUTE_PATHS.save, {
        account: { source: 'ews', localEmail: '' },
      })
      assert.equal(out.statusCode, 200)
      assert.equal(out.json.state.account.source, 'ews')
      assert.equal(out.json.state.account.localEmail, 'alice.local@corp.com')
      assert.deepEqual(out.json.state.access, { mode: 'blacklist', folders: ['EWS机密'], emergencyLock: false })
      assert.equal(out.json.passwordSet, true)
    }

    // 4. Probe alice.local@corp.com, then explicitly authorize ['本地项目A'] in the same switch form -> ALLOWED!
    const probeAlice = await post(ROUTE_PATHS.probe, {
      source: 'outlook-local',
      localEmail: 'alice.local@corp.com',
    })
    assert.equal(probeAlice.statusCode, 200)
    assert.ok(probeAlice.json.probeToken)

    // Forged folder NOT in probed tree must be rejected with 403 PERM_001
    {
      const badFolderSave = await post(ROUTE_PATHS.save, {
        account: { source: 'outlook-local', localEmail: 'alice.local@corp.com' },
        access: { mode: 'whitelist', folders: ['EWS机密'], emergencyLock: false },
        probeToken: probeAlice.json.probeToken,
      })
      assert.equal(badFolderSave.statusCode, 403)
      assert.equal(badFolderSave.json.error, ERROR_CODES.PERM_001)
    }

    // Valid probed folder succeeds!
    {
      const okSave = await post(ROUTE_PATHS.save, {
        account: { source: 'outlook-local', localEmail: 'alice.local@corp.com' },
        access: { mode: 'whitelist', folders: ['收件箱', '本地项目A'], emergencyLock: false },
        probeToken: probeAlice.json.probeToken,
      })
      assert.equal(okSave.statusCode, 200)
      assert.deepEqual(okSave.json.state.access, { mode: 'whitelist', folders: ['收件箱', '本地项目A'], emergencyLock: false })
      assert.equal(okSave.json.accessReset, false)
    }

    // 5. Switch localEmail from alice.local@corp.com to bob.local@corp.com WITHOUT probing bob (even carrying alice's access OR alice's probeToken!)
    //    MUST NOT carry over alice's '收件箱' or blacklist -> defaults to empty whitelist!
    {
      const probeAlice2 = await post(ROUTE_PATHS.probe, {
        source: 'outlook-local',
        localEmail: 'alice.local@corp.com',
      })
      const switchBob = await post(ROUTE_PATHS.save, {
        account: { source: 'outlook-local', localEmail: 'bob.local@corp.com' },
        access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
        probeToken: probeAlice2.json.probeToken, // wrong account!
      })
      assert.equal(switchBob.statusCode, 200)
      assert.equal(switchBob.json.state.account.localEmail, 'bob.local@corp.com')
      assert.deepEqual(switchBob.json.state.access, { mode: 'whitelist', folders: [], emergencyLock: false })
      assert.equal(switchBob.json.accessReset, true)
    }

    // 6. Probe bob.local@corp.com and explicitly authorize ['本地项目B'] -> succeeds!
    //    Switch back to alice.local@corp.com -> restores ['收件箱', '本地项目A']!
    //    Switch back to bob.local@corp.com -> restores ['本地项目B']!
    {
      const probeBob = await post(ROUTE_PATHS.probe, {
        source: 'outlook-local',
        localEmail: 'bob.local@corp.com',
      })
      assert.equal(probeBob.statusCode, 200)
      const saveBob = await post(ROUTE_PATHS.save, {
        account: { source: 'outlook-local', localEmail: 'bob.local@corp.com' },
        access: { mode: 'whitelist', folders: ['本地项目B'], emergencyLock: false },
        probeToken: probeBob.json.probeToken,
      })
      assert.equal(saveBob.statusCode, 200)
      assert.deepEqual(saveBob.json.state.access.folders, ['本地项目B'])

      const backToAlice = await post(ROUTE_PATHS.save, {
        account: { source: 'outlook-local', localEmail: 'alice.local@corp.com' },
      })
      assert.equal(backToAlice.statusCode, 200)
      assert.deepEqual(backToAlice.json.state.access, { mode: 'whitelist', folders: ['收件箱', '本地项目A'], emergencyLock: false })

      const backToBob = await post(ROUTE_PATHS.save, {
        account: { source: 'outlook-local', localEmail: 'bob.local@corp.com' },
      })
      assert.equal(backToBob.statusCode, 200)
      assert.deepEqual(backToBob.json.state.access, { mode: 'whitelist', folders: ['本地项目B'], emergencyLock: false })
    }

    // 7. Global emergencyLock persists across source switches & account changes; reset: true only resets active account & turns off lock
    {
      const lockRes = await post(ROUTE_PATHS.save, { access: { emergencyLock: true } })
      assert.equal(lockRes.statusCode, 200)
      assert.equal(lockRes.json.state.access.emergencyLock, true)

      // Switch to EWS while locked -> EWS ACL restored, emergencyLock STILL true!
      const swEwsLocked = await post(ROUTE_PATHS.save, { account: { source: 'ews' } })
      assert.equal(swEwsLocked.statusCode, 200)
      assert.equal(swEwsLocked.json.state.access.emergencyLock, true)
      assert.equal(swEwsLocked.json.state.access.mode, 'blacklist')
      assert.deepEqual(swEwsLocked.json.state.access.folders, ['EWS机密'])

      // Change EWS username to a brand-new EWS account without probing -> defaults to empty whitelist AND keeps lock true!
      const swEwsNewUser = await post(ROUTE_PATHS.save, {
        account: { source: 'ews', username: 'charlie', email: 'charlie@corp.com' },
        access: { mode: 'blacklist', folders: ['EWS机密'] },
      })
      assert.equal(swEwsNewUser.statusCode, 200)
      assert.deepEqual(swEwsNewUser.json.state.access, { mode: 'whitelist', folders: [], emergencyLock: true })
      assert.equal(swEwsNewUser.json.accessReset, true)

      // Reset on charlie resets charlie & unlocks globally, while preserving alice EWS & alice/bob local remembered policies
      const resetRes = await post(ROUTE_PATHS.save, { reset: true })
      assert.equal(resetRes.statusCode, 200)
      assert.deepEqual(resetRes.json.state.access, { mode: 'blacklist', folders: [], emergencyLock: false })
      const statusOut = await get(ROUTE_PATHS.status)
      assert.deepEqual(statusOut.json.accessPolicies['outlook-local:alice.local@corp.com'], { mode: 'whitelist', folders: ['收件箱', '本地项目A'] })
      assert.deepEqual(statusOut.json.accessPolicies['outlook-local:bob.local@corp.com'], { mode: 'whitelist', folders: ['本地项目B'] })
      assert.deepEqual(statusOut.json.accessPolicies['ews:https://ews.corp.com/ews/exchange.asmx|corp|alice'], { mode: 'blacklist', folders: ['EWS机密'] })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('client.js wired directly to real registerExchangeRoutes keeps UI consistent across switch, re-auth, probe, save, refresh, and global emergencyLock', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-ui-e2e-routes-'))
  try {
    const statePath = join(dir, 'state.json')
    const routes = new Map()
    const credStore = new Map()

    const ctx = {
      webServer: { register(r) { routes.set(r.path, r); return () => routes.delete(r.path) } },
      connection: { requestRejection() { return undefined } },
      credentials: {
        async readRecord(k) { return credStore.get(k) },
        async describeRecord(k) { return { configured: credStore.has(k), kind: credStore.get(k)?.kind, writable: true } },
        async modifyRecord(k, mutate) {
          const next = await mutate(credStore.get(k))
          if (next !== undefined) credStore.set(k, next)
          return next
        },
        async deleteRecord(k) { credStore.delete(k) },
      },
      effect(fn) { return fn() },
    }

    registerExchangeRoutes(ctx, {
      statePath,
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxEmailExportMb: 50,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
      },
      env: {},
      clientFactory: () => ({
        async findFolders() {
          return {
            rootId: 'er',
            folders: [
              { id: 'e1', parentId: 'er', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
              { id: 'e2', parentId: 'er', name: 'EWS秘密', folderClass: 'IPF.Note', isRootChild: true },
            ],
          }
        },
      }),
      outlookClientFactory: ({ email }) => ({
        async findFolders() {
          return {
            rootId: 'or',
            folders: email === 'bob@corp.com'
              ? [
                  { id: 'b1', parentId: 'or', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
                  { id: 'b2', parentId: 'or', name: 'Bob专属', folderClass: 'IPF.Note', isRootChild: true },
                ]
              : [
                  { id: 'a1', parentId: 'or', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
                  { id: 'a2', parentId: 'or', name: 'Alice本地', folderClass: 'IPF.Note', isRootChild: true },
                ],
          }
        },
      }),
      platform: 'darwin',
    })

    // Seed initial EWS config + password + blacklist ACL via real save route
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          account: {
            source: 'ews',
            serverUrl: 'https://ews.corp.com/EWS/Exchange.asmx',
            email: 'alice@corp.com',
            domain: 'CORP',
            username: 'alice@corp.com',
          },
          password: 'ews-password-123',
          access: { mode: 'blacklist', folders: ['EWS秘密'], emergencyLock: false },
          ui: { lastSeenVersion: '2.3.1' },
        }),
      })
      await routes.get(ROUTE_PATHS.save).handler(req, res)
      assert.equal(res._read().statusCode, 200)
    }

    const clientCode = await readFile(resolve(ROOT, 'client.js'), 'utf8')
    let loaded = null
    const sandbox = {
      window: {
        __ModuleLoader__: { load(entry) { loaded = entry } },
        localStorage: { getItem() { return null }, setItem() {} },
      },
      localStorage: { getItem() { return null }, setItem() {} },
      fetch: async (rawUrl, opts = {}) => {
        const urlStr = String(rawUrl)
        const normalizedUrl = urlStr.startsWith('/') ? urlStr : `/${urlStr}`
        const pathname = normalizedUrl.split('?')[0]
        const route = routes.get(pathname)
        if (!route) return { ok: false, status: 404, async text() { return '{}' } }
        const { req, res } = createMockReqRes({
          method: opts.method || 'GET',
          url: normalizedUrl,
          headers: opts.headers || {},
          body: typeof opts.body === 'string' ? opts.body : '',
        })
        await route.handler(req, res)
        const out = res._read()
        return {
          ok: out.statusCode >= 200 && out.statusCode < 300,
          status: out.statusCode,
          async text() { return out.text },
        }
      },
      console,
      setTimeout,
      clearTimeout,
      URL,
      URLSearchParams,
    }
    vm.runInNewContext(clientCode, sandbox, { filename: 'client.js' })

    const mountPanel = () => {
      const states = []
      const refs = []
      const effects = []
      const memos = []
      let si = 0; let ri = 0; let ei = 0; let mi = 0
      const depsEq = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
      const fakeReact = {
        createElement(type, props, ...children) { return { type, props, children } },
        useState(init) {
          const i = si++
          if (states.length <= i) states.push(typeof init === 'function' ? init() : init)
          return [states[i], (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v }]
        },
        useEffect(fn, deps) {
          const i = ei++
          const prev = effects[i]
          const run = !prev || deps === undefined || !depsEq(prev.deps, deps)
          effects[i] = { fn, deps, cleanup: prev?.cleanup, pending: run }
        },
        useCallback(fn, deps) {
          const i = mi++
          const prev = memos[i]
          if (prev && deps !== undefined && depsEq(prev.deps, deps)) return prev.val
          memos[i] = { deps, val: fn }
          return fn
        },
        useMemo(fn, deps) {
          const i = mi++
          const prev = memos[i]
          if (prev && deps !== undefined && depsEq(prev.deps, deps)) return prev.val
          const val = fn()
          memos[i] = { deps, val }
          return val
        },
        useRef(init) {
          const i = ri++
          if (refs.length <= i) refs.push({ current: init })
          return refs[i]
        },
      }
      const plugin = loaded.factory((s) => { if (s === 'react') return fakeReact; throw new Error(s) })
      const dicts = {}
      const slots = []
      plugin.apply({
        get() { return undefined },
        locale: { register(ns, d) { dicts[ns] = d; return () => {} }, bind() { return (k) => k } },
        slots: { inject(_n, cb) { cb(); return () => {} }, register(opts, comp) { slots.push({ opts, comp }); return () => {} } },
        inject() { return () => {} },
        effect(fn) { fn(); return () => {} },
      })
      const zhT = (key, vars) => {
        let s = dicts['dsh-exchange'].zh[key] ?? key
        if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v))
        return s
      }
      const comp = slots.find((s) => s.opts.name === 'settings.section').comp
      return () => {
        si = 0; ri = 0; ei = 0; mi = 0
        const tree = comp({ t: zhT })
        for (const eff of effects) {
          if (eff.pending) {
            eff.pending = false
            if (typeof eff.cleanup === 'function') eff.cleanup()
            eff.cleanup = eff.fn()
          }
        }
        return tree
      }
    }

    const collectNodes = (tree, pred, out = []) => {
      if (!tree || typeof tree !== 'object') return out
      if (pred(tree)) out.push(tree)
      if (Array.isArray(tree.children)) for (const c of tree.children) collectNodes(c, pred, out)
      return out
    }
    const collectText = (tree, parts = []) => {
      if (typeof tree === 'string' || typeof tree === 'number') parts.push(String(tree))
      else if (tree && typeof tree === 'object' && Array.isArray(tree.children)) {
        for (const c of tree.children) collectText(c, parts)
      }
      return parts.join(' ')
    }

    // 1. Load initial EWS state -> switch to Local Outlook -> save WITHOUT probing -> disk MUST have empty whitelist & intact EWS fields
    const render1 = mountPanel()
    render1()
    await new Promise((r) => setTimeout(r, 20))
    const t1 = render1()
    assert.match(collectText(t1), /EWS秘密/)

    collectNodes(t1, (n) => n.props?.['data-testid'] === 'dsh-ex-source-outlook-local')[0].props.onClick()
    const tLocalUnprobed = render1()
    assert.equal(collectNodes(tLocalUnprobed, (n) => n.props?.['data-testid'] === 'dsh-ex-reauth-notice').length, 1)
    assert.doesNotMatch(collectText(tLocalUnprobed), /EWS秘密/)

    // Save without probing -> saved on disk as empty whitelist, EWS untouched
    await collectNodes(tLocalUnprobed, (n) => n.type === 'button' && collectText(n) === '保存')[0].props.onClick()
    const diskAfterUnprobed = await readState(statePath)
    assert.equal(diskAfterUnprobed.account.source, 'outlook-local')
    assert.equal(diskAfterUnprobed.account.localEmail, 'alice@corp.com')
    assert.equal(diskAfterUnprobed.account.serverUrl, 'https://ews.corp.com/EWS/Exchange.asmx')
    assert.deepEqual(diskAfterUnprobed.access, { mode: 'whitelist', folders: [], emergencyLock: false })

    // 2. Refresh UI -> sees empty whitelist & re-auth reminder, probes & explicitly authorizes 'Alice本地', then saves!
    const render2 = mountPanel()
    render2()
    await new Promise((r) => setTimeout(r, 20))
    const tRefreshed = render2()
    assert.equal(collectNodes(tRefreshed, (n) => n.props?.['data-testid'] === 'dsh-ex-reauth-notice').length, 1)
    await collectNodes(tRefreshed, (n) => n.props?.['data-testid'] === 'dsh-ex-probe-btn')[0].props.onClick()
    const tProbed = render2()
    const aliceFolderRow = collectNodes(tProbed, (n) => n.props?.role === 'listitem' && collectText(n).includes('Alice本地'))[0]
    collectNodes(aliceFolderRow, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
    const tChecked = render2()
    await collectNodes(tChecked, (n) => n.type === 'button' && collectText(n) === '保存')[0].props.onClick()
    const diskAfterAliceAuth = await readState(statePath)
    assert.deepEqual(diskAfterAliceAuth.access, { mode: 'whitelist', folders: ['Alice本地'], emergencyLock: false })

    // 3. Switch localEmail to bob@corp.com in same panel -> resets to empty whitelist, probes bob, explicitly selects 'Bob专属', saves!
    const tPostAlice = render2()
    collectNodes(tPostAlice, (n) => n.props?.id === 'dsh-ex-local-email')[0].props.onChange({ target: { value: 'bob@corp.com' } })
    const tBobUnprobed = render2()
    assert.doesNotMatch(collectText(tBobUnprobed), /Alice本地/)
    assert.equal(collectNodes(tBobUnprobed, (n) => n.props?.['data-testid'] === 'dsh-ex-reauth-notice').length, 1)
    await collectNodes(tBobUnprobed, (n) => n.props?.['data-testid'] === 'dsh-ex-probe-btn')[0].props.onClick()
    const tBobProbed = render2()
    const bobRow = collectNodes(tBobProbed, (n) => n.props?.role === 'listitem' && collectText(n).includes('Bob专属'))[0]
    collectNodes(bobRow, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
    const tBobChecked = render2()
    await collectNodes(tBobChecked, (n) => n.type === 'button' && collectText(n) === '保存')[0].props.onClick()
    const diskAfterBob = await readState(statePath)
    assert.equal(diskAfterBob.account.localEmail, 'bob@corp.com')
    assert.deepEqual(diskAfterBob.access, { mode: 'whitelist', folders: ['Bob专属'], emergencyLock: false })

    // 4. Enable global Emergency Lock, switch back to EWS & save -> restores EWS blacklist ['EWS秘密'], preserves localEmail='bob@corp.com', keeps Emergency Lock true!
    const tPostBob = render2()
    await collectNodes(tPostBob, (n) => n.type === 'button' && collectText(n) === '立即紧急锁定')[0].props.onClick()
    const tLocked = render2()
    collectNodes(tLocked, (n) => n.props?.['data-testid'] === 'dsh-ex-source-ews')[0].props.onClick()
    await new Promise((r) => setTimeout(r, 20))
    const tBackEws = render2()
    assert.match(collectText(tBackEws), /EWS秘密/)
    assert.doesNotMatch(collectText(tBackEws), /Bob专属/)
    await collectNodes(tBackEws, (n) => n.type === 'button' && collectText(n) === '保存')[0].props.onClick()

    const diskFinal = await readState(statePath)
    assert.equal(diskFinal.account.source, 'ews')
    assert.equal(diskFinal.account.localEmail, 'bob@corp.com')
    assert.deepEqual(diskFinal.access, { mode: 'blacklist', folders: ['EWS秘密'], emergencyLock: true })
    assert.deepEqual(diskFinal.accessPolicies['outlook-local:alice@corp.com'], { mode: 'whitelist', folders: ['Alice本地'] })
    assert.deepEqual(diskFinal.accessPolicies['outlook-local:bob@corp.com'], { mode: 'whitelist', folders: ['Bob专属'] })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
