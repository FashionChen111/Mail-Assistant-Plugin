import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { isFolderAllowed } from '../security/permissions.js'
import { OUTLOOK_BRIDGE_SCRIPT } from './bridge-script.js'
import { mapOutlookError } from './errors.js'
import { assertOutlookFolderAccess, buildValidatedOutlookFolderTree, isDescendantFolderId } from './folders.js'
import {
  encodeAttachmentId,
  encodeConversationId,
  encodeFolderId,
  encodeMessageId,
  parseAttachmentId,
  parseConversationId,
  parseEmailAddressInput,
  parseFolderId,
  parseMessageId,
  plainTextToHtml,
} from './ids.js'
import { createOsascriptRunner } from './runner.js'

const EMAIL_FORMAT_RE = /^[^\s@<>"'\x00-\x1f\x7f]+@[^\s@<>"'\x00-\x1f\x7f]+\.[^\s@<>"'\x00-\x1f\x7f]+$/
const DEFAULT_FOLDER_CACHE_TTL_MS = 30_000
const DEFAULT_MAX_MIME_BYTES = 105 * 1024 * 1024
const DEFAULT_MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024

function validateBoundEmail(rawEmail) {
  const clean = typeof rawEmail === 'string' ? rawEmail.trim() : ''
  if (!clean) {
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      '未配置本地 Outlook 绑定的 Exchange 邮箱地址，请在 Mail Assistant 设置页填写完整邮箱地址',
    )
  }
  if (!EMAIL_FORMAT_RE.test(clean)) {
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      '本地 Outlook 绑定的 Exchange 邮箱地址格式无效，请填写完整邮箱地址（如 user@company.com）',
    )
  }
  return clean
}

function snapshotAccess(access) {
  if (!access || typeof access !== 'object') return null
  return Object.freeze({
    mode: access.mode === 'whitelist' ? 'whitelist' : 'blacklist',
    folders: Object.freeze(Array.isArray(access.folders) ? access.folders.map(String) : []),
    emergencyLock: Boolean(access.emergencyLock),
  })
}

function raceWithSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
  }
  return new Promise((resolve, reject) => {
    function onAbort() {
      reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

function mapRawSummary(raw) {
  const id = encodeMessageId({
    accountId: raw.accountId,
    folderLocalId: raw.folderLocalId,
    messageLocalId: raw.messageLocalId,
    exchangeId: raw.exchangeId,
  })
  const parentFolderId = encodeFolderId(raw.accountId, raw.folderLocalId)
  const conv = raw.nativeConv ?? {}
  const conversationId = encodeConversationId({
    accountId: raw.accountId,
    cid: conv.cid,
    tid: conv.tid,
    guid: conv.guid,
    tidx: conv.tidx,
    mid: conv.mid ?? raw.messageId ?? '',
    refs: conv.refs ?? raw.references ?? [],
    subj: conv.subj ?? raw.subject ?? '',
  })

  return {
    id,
    parentFolderId,
    conversationId,
    from: String(raw.from ?? ''),
    to: Array.isArray(raw.to) ? raw.to.map(String) : [],
    cc: Array.isArray(raw.cc) ? raw.cc.map(String) : [],
    subject: String(raw.subject ?? ''),
    bodyText: String(raw.bodyText ?? ''),
    bodyHtml: raw.bodyHtml === null || raw.bodyHtml === undefined ? null : String(raw.bodyHtml),
    receivedTime: String(raw.receivedTime ?? new Date(0).toISOString()),
    sentTime: String(raw.sentTime ?? raw.receivedTime ?? new Date(0).toISOString()),
    isRead: Boolean(raw.isRead),
    isDraft: Boolean(raw.isDraft),
    isFlagged: Boolean(raw.isFlagged),
    importance: raw.importance === 'high' || raw.importance === 'low' ? raw.importance : 'normal',
    categories: Array.isArray(raw.categories) ? raw.categories.map((c) => String(c)).filter(Boolean) : [],
    hasAttachments: Boolean(raw.hasAttachments),
  }
}

function mapRawAttachmentsList(rawAtts) {
  if (!Array.isArray(rawAtts)) return []
  return rawAtts.map((att, idx) => {
    const index = Number.isSafeInteger(att?.index) ? att.index : idx
    const name = String(att?.name ?? '')
    const contentType = String(att?.contentType ?? att?.content_type ?? 'application/octet-stream')
    const size = Math.max(0, Math.trunc(Number(att?.size ?? 0)))
    return {
      id: encodeAttachmentId(index, name, contentType, size),
      name,
      size,
      content_type: contentType,
      is_inline: Boolean(att?.isInline ?? att?.is_inline),
    }
  })
}

function mapRawDetail(raw) {
  const base = mapRawSummary(raw)
  const attachments = mapRawAttachmentsList(raw.attachments)
  return {
    ...base,
    hasAttachments: attachments.length > 0 || base.hasAttachments,
    messageId: String(raw.messageId ?? ''),
    references: Array.isArray(raw.references) ? raw.references.map(String) : [],
    attachments,
  }
}

function mapRawExportHeader(raw) {
  const sizeNum = Number(raw?.size ?? 0)
  return {
    id: encodeMessageId({
      accountId: raw.accountId,
      folderLocalId: raw.folderLocalId,
      messageLocalId: raw.messageLocalId,
      exchangeId: raw.exchangeId,
    }),
    parentFolderId: encodeFolderId(raw.accountId, raw.folderLocalId),
    subject: String(raw.subject ?? ''),
    receivedTime: String(raw.receivedTime ?? new Date(0).toISOString()),
    internetMessageId: String(raw.internetMessageId ?? ''),
    size: Number.isFinite(sizeNum) && sizeNum >= 0 ? Math.trunc(sizeNum) : 0,
  }
}

function parseIsoMs(iso) {
  if (typeof iso !== 'string' || !iso.trim()) return null
  const ms = Date.parse(iso.trim())
  return Number.isNaN(ms) ? null : ms
}

function computeFolderPermissionLists(tree, access) {
  const unsafeFolderLocalIds = [...tree.unsafeByLocalId.keys()]
  const allowedFolderLocalIds = []
  const deniedFolderLocalIds = []

  for (const folder of tree.safeFolders) {
    if (!access || isFolderAllowed(folder.path, access).allowed) {
      allowedFolderLocalIds.push(folder.localId)
    } else {
      deniedFolderLocalIds.push(folder.localId)
    }
  }

  return {
    unsafeFolderLocalIds,
    allowedFolderLocalIds,
    deniedFolderLocalIds,
  }
}

function computeDeletedItemsTreeIds(tree) {
  const delId = tree?.specialFolderIds?.deletedItems
  if (delId === null || delId === undefined) return []
  const out = new Set([delId])
  for (const localId of tree.parentLocalIdByLocalId.keys()) {
    if (isDescendantFolderId(tree, localId, delId)) {
      out.add(localId)
    }
  }
  return [...out]
}

export function createOutlookClient(options = {}) {
  const accountEmail = validateBoundEmail(options.email)
  const access = snapshotAccess(options.access)
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Math.trunc(Number(options.timeoutMs))
    : 30_000
  const folderCacheTtlMs = Number.isFinite(Number(options.folderCacheTtlMs)) && Number(options.folderCacheTtlMs) >= 0
    ? Math.trunc(Number(options.folderCacheTtlMs))
    : DEFAULT_FOLDER_CACHE_TTL_MS
  const maxMimeBytes = Number.isFinite(Number(options.maxMimeBytes)) && Number(options.maxMimeBytes) > 0
    ? Math.trunc(Number(options.maxMimeBytes))
    : DEFAULT_MAX_MIME_BYTES
  const maxAttachmentBytes = Number.isFinite(Number(options.maxAttachmentBytes)) && Number(options.maxAttachmentBytes) > 0
    ? Math.trunc(Number(options.maxAttachmentBytes))
    : DEFAULT_MAX_ATTACHMENT_BYTES
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now()

  const runner = options.runner ?? createOsascriptRunner({
    bridgeScript: OUTLOOK_BRIDGE_SCRIPT,
    timeoutMs,
    platform: options.platform,
    osascriptPath: options.osascriptPath,
    spawnFn: options.spawnFn,
    env: options.env,
    maxStdoutBytes: options.maxStdoutBytes,
    maxStderrBytes: options.maxStderrBytes,
    maxOutputFileBytes: maxMimeBytes,
  })

  let cachedTree = null
  let cachedTreeAt = 0
  let inflightFolderFetch = null

  function assertNotEmergencyLocked() {
    if (access?.emergencyLock === true) {
      throw mapOutlookError({ code: 'EMERGENCY_LOCK' })
    }
  }

  async function getFolderTree(signal, { forceRefresh = false } = {}) {
    throwIfAborted(signal)
    if (!forceRefresh && cachedTree && (nowFn() - cachedTreeAt) < folderCacheTtlMs) {
      return cachedTree
    }

    if (!forceRefresh && inflightFolderFetch) {
      inflightFolderFetch.waiters += 1
      const entry = inflightFolderFetch
      const onWaiterAbort = () => {
        entry.waiters = Math.max(0, entry.waiters - 1)
        if (entry.waiters === 0) {
          entry.ac.abort(signal?.reason)
        }
      }
      signal?.addEventListener('abort', onWaiterAbort, { once: true })
      try {
        return await raceWithSignal(entry.promise, signal)
      } finally {
        signal?.removeEventListener('abort', onWaiterAbort)
        if (!signal?.aborted) {
          entry.waiters = Math.max(0, entry.waiters - 1)
        }
      }
    }

    const ac = new AbortController()
    const entry = { ac, waiters: 1, promise: null }
    const onAbort = () => {
      entry.waiters = Math.max(0, entry.waiters - 1)
      if (entry.waiters === 0) {
        ac.abort(signal?.reason)
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    entry.promise = (async () => {
      try {
        const { data } = await runner.invoke(
          { op: 'listFolders', accountEmail },
          { signal: ac.signal },
        )
        const tree = buildValidatedOutlookFolderTree({
          accountId: data.accountId,
          rootFolderId: data.rootFolderId,
          rawFolders: data.rawFolders,
          specialFolderIds: data.specialFolderIds,
        })
        cachedTree = tree
        cachedTreeAt = nowFn()
        return tree
      } finally {
        if (inflightFolderFetch === entry) {
          inflightFolderFetch = null
        }
      }
    })()

    if (!forceRefresh) {
      inflightFolderFetch = entry
    }

    try {
      return await raceWithSignal(entry.promise, signal)
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (!signal?.aborted) {
        entry.waiters = Math.max(0, entry.waiters - 1)
      }
    }
  }

  function parseAndVerifyFolderId(folderId, tree) {
    const parsed = parseFolderId(folderId)
    if (!parsed) {
      throw mapOutlookError({ code: 'INVALID_ID' }, { folderId: String(folderId ?? '') })
    }
    if (parsed.accountId !== tree.accountId) {
      throw mapOutlookError({ code: 'CROSS_ACCOUNT' })
    }
    return parsed
  }

  function parseAndVerifyMessageId(emailId, tree) {
    const parsed = parseMessageId(emailId)
    if (!parsed) {
      throw mapOutlookError({ code: 'INVALID_ID' }, { email_id: String(emailId ?? '') })
    }
    if (parsed.accountId !== tree.accountId) {
      throw mapOutlookError({ code: 'CROSS_ACCOUNT' })
    }
    return parsed
  }

  function assertDraftsFolderAuthorized(tree) {
    const draftsLocalId = tree?.specialFolderIds?.drafts
    if (draftsLocalId === null || draftsLocalId === undefined) {
      throw mapOutlookError({ code: 'DRAFTS_MISSING' })
    }
    return assertOutlookFolderAccess(tree, draftsLocalId, access)
  }

  async function invokeItemOpWithRelocationCheck(buildPayload, invokeOpts, signal, { enforceAccess = true } = {}) {
    let tree = await getFolderTree(signal)
    let perms = computeFolderPermissionLists(tree, enforceAccess ? access : null)
    let result = await runner.invoke(buildPayload(tree, perms), { ...invokeOpts, signal })
    if (result.data && typeof result.data.relocatedFolderLocalId === 'number') {
      // Refresh folder tree once and validate the live folder before allowing a single re-read.
      tree = await getFolderTree(signal, { forceRefresh: true })
      assertOutlookFolderAccess(tree, result.data.relocatedFolderLocalId, enforceAccess ? access : null)
      perms = computeFolderPermissionLists(tree, enforceAccess ? access : null)
      result = await runner.invoke(buildPayload(tree, perms), { ...invokeOpts, signal })
      if (result.data && typeof result.data.relocatedFolderLocalId === 'number') {
        assertOutlookFolderAccess(tree, result.data.relocatedFolderLocalId, enforceAccess ? access : null)
        throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
      }
    }
    return { tree, result }
  }

  return {
    async findFolders(signal, opts = {}) {
      if (opts && opts.includeCounts) {
        assertNotEmergencyLocked()
        throwIfAborted(signal)
        const { data } = await runner.invoke(
          { op: 'listFolders', accountEmail, includeCounts: true },
          { signal },
        )
        const tree = buildValidatedOutlookFolderTree({
          accountId: data.accountId,
          rootFolderId: data.rootFolderId,
          rawFolders: data.rawFolders,
          specialFolderIds: data.specialFolderIds,
        })
        return {
          rootId: tree.rootId,
          folders: tree.safeFolders.map((f) => ({
            id: f.id,
            parentId: f.parentId,
            name: f.name,
            folderClass: f.folderClass,
            isRootChild: f.isRootChild,
            ...(typeof f.unreadCount === 'number' ? { unreadCount: f.unreadCount } : {}),
            ...(typeof f.totalCount === 'number' ? { totalCount: f.totalCount } : {}),
          })),
        }
      }
      const tree = await getFolderTree(signal)
      return {
        rootId: tree.rootId,
        folders: tree.safeFolders.map((f) => ({
          id: f.id,
          parentId: f.parentId,
          name: f.name,
          folderClass: f.folderClass,
          isRootChild: f.isRootChild,
        })),
      }
    },

    async createFolder(parentFolderId, folderName, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      let tree = await getFolderTree(signal)
      const parsedParent = parseAndVerifyFolderId(parentFolderId, tree)
      assertOutlookFolderAccess(tree, parsedParent.folderLocalId, access)
      let perms = computeFolderPermissionLists(tree, access)

      const wire = {
        op: 'createFolder',
        accountEmail,
        parentFolderLocalId: parsedParent.folderLocalId,
        folderName: String(folderName ?? ''),
        ...perms,
      }
      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        tree = await getFolderTree(signal, { forceRefresh: true })
        assertOutlookFolderAccess(tree, data.relocatedFolderLocalId, access)
        perms = computeFolderPermissionLists(tree, access)
        const retryRes = await runner.invoke({ ...wire, ...perms }, { signal })
        data = retryRes.data
        if (data && typeof data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }

      cachedTree = null
      return {
        id: encodeFolderId(data.accountId, data.folderLocalId),
        name: String(data.name ?? folderName),
      }
    },

    async findItems(folderId, filterOpts = {}, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      const parsedFolder = parseAndVerifyFolderId(folderId, tree)
      assertOutlookFolderAccess(tree, parsedFolder.folderLocalId, access)

      const limit = Math.max(1, Math.trunc(Number(filterOpts.limit ?? 20)))
      let data
      try {
        ({ data } = await runner.invoke(
          {
            op: 'findItems',
            accountEmail,
            folderLocalId: parsedFolder.folderLocalId,
            filter: {
              query: typeof filterOpts.query === 'string' && filterOpts.query.trim() ? filterOpts.query.trim() : undefined,
              from: typeof filterOpts.from === 'string' && filterOpts.from.trim() ? filterOpts.from.trim() : undefined,
              to: typeof filterOpts.to === 'string' && filterOpts.to.trim() ? filterOpts.to.trim() : undefined,
              cc: typeof filterOpts.cc === 'string' && filterOpts.cc.trim() ? filterOpts.cc.trim() : undefined,
              subject: typeof filterOpts.subject === 'string' && filterOpts.subject.trim() ? filterOpts.subject.trim() : undefined,
              sinceMs: parseIsoMs(filterOpts.sinceIso),
              untilMs: parseIsoMs(filterOpts.untilIso),
              unreadOnly: Boolean(filterOpts.unreadOnly),
              importantOnly: Boolean(filterOpts.importantOnly),
              unreadOrImportant: Boolean(filterOpts.unreadOrImportant),
              hasAttachments: filterOpts.hasAttachments === true,
              includeSnippet: filterOpts.includeSnippet !== false,
              limit,
            },
          },
          { signal },
        ))
      } catch (err) {
        if (err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001) {
          cachedTree = null
        }
        throw err
      }

      const rawItems = Array.isArray(data?.items) ? data.items : []
      return {
        items: rawItems.map(mapRawSummary),
        total: Number.isFinite(Number(data?.total)) ? Number(data.total) : rawItems.length,
      }
    },

    async getItem(emailId, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree0 = await getFolderTree(signal)
      const parsed = parseAndVerifyMessageId(emailId, tree0)

      const { result } = await invokeItemOpWithRelocationCheck(
        (_tree, perms) => ({
          op: 'getItem',
          accountEmail,
          folderLocalId: parsed.folderLocalId,
          messageLocalId: parsed.messageLocalId,
          expectedExchangeIdHash: parsed.exchangeIdHash,
          ...perms,
        }),
        {},
        signal,
        { enforceAccess: true },
      )
      return mapRawDetail(result.data)
    },

    async getItemExportMeta(emailId, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree0 = await getFolderTree(signal)
      const parsed = parseAndVerifyMessageId(emailId, tree0)

      const { result } = await invokeItemOpWithRelocationCheck(
        (_tree, perms) => ({
          op: 'getItemExportMeta',
          accountEmail,
          folderLocalId: parsed.folderLocalId,
          messageLocalId: parsed.messageLocalId,
          expectedExchangeIdHash: parsed.exchangeIdHash,
          ...perms,
        }),
        {},
        signal,
        { enforceAccess: true },
      )

      return {
        ...mapRawExportHeader(result.data),
        attachments: mapRawAttachmentsList(result.data.attachments),
      }
    },

    async getItemMime(emailId, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree0 = await getFolderTree(signal)
      const parsed = parseAndVerifyMessageId(emailId, tree0)

      const { result } = await invokeItemOpWithRelocationCheck(
        (_tree, perms) => ({
          op: 'getItemMime',
          accountEmail,
          folderLocalId: parsed.folderLocalId,
          messageLocalId: parsed.messageLocalId,
          expectedExchangeIdHash: parsed.exchangeIdHash,
          maxBytes: maxMimeBytes,
          ...perms,
        }),
        {
          expectOutputFile: true,
          precreateOutputFile: true,
          maxOutputFileBytes: maxMimeBytes,
          outputTooLargeCode: 'MIME_TOO_LARGE',
          missingOutputCode: 'EMPTY_MIME',
        },
        signal,
        { enforceAccess: true },
      )

      const mimeBuffer = result.outputBuffer
      if (!Buffer.isBuffer(mimeBuffer) || mimeBuffer.byteLength === 0) {
        throw mapOutlookError({ code: 'EMPTY_MIME' }, { email_id: emailId })
      }
      return {
        ...mapRawExportHeader(result.data),
        size: mimeBuffer.byteLength,
        mimeBuffer,
      }
    },

    async listFolderItemsPage(folderId, opts = {}, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      const parsedFolder = parseAndVerifyFolderId(folderId, tree)
      assertOutlookFolderAccess(tree, parsedFolder.folderLocalId, access)

      const safeOpts = opts && typeof opts === 'object' ? opts : {}
      const offsetNum = Number(safeOpts.offset)
      const pageSizeNum = Number(safeOpts.pageSize)
      const safeOffset = Number.isFinite(offsetNum) ? Math.max(0, Math.trunc(offsetNum)) : 0
      const safePageSize = Number.isFinite(pageSizeNum) && pageSizeNum >= 1 ? Math.trunc(pageSizeNum) : 100

      const { data } = await runner.invoke(
        {
          op: 'listFolderItemsPage',
          accountEmail,
          folderLocalId: parsedFolder.folderLocalId,
          offset: safeOffset,
          pageSize: safePageSize,
          sinceMs: parseIsoMs(safeOpts.sinceIso),
        },
        { signal },
      )

      const rawItems = Array.isArray(data?.items) ? data.items : []
      const items = rawItems.map(mapRawExportHeader)
      const nextOffsetNum = Number(data?.nextOffset)
      const totalNum = Number(data?.totalCount)

      return {
        items,
        moreAvailable: Boolean(data?.moreAvailable),
        nextOffset: Number.isFinite(nextOffsetNum) ? nextOffsetNum : (safeOffset + items.length),
        totalCount: Number.isFinite(totalNum) ? totalNum : items.length,
      }
    },

    async findConversationItems(conversationId, _folderIds, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      const parsedConv = parseConversationId(conversationId)
      if (!parsedConv) {
        throw mapOutlookError({ code: 'INVALID_ID' })
      }
      if (parsedConv.accountId !== tree.accountId) {
        throw mapOutlookError({ code: 'CROSS_ACCOUNT' })
      }

      const perms = computeFolderPermissionLists(tree, access)
      const { data } = await runner.invoke(
        {
          op: 'findConversationItems',
          accountEmail,
          conv: parsedConv,
          unsafeFolderLocalIds: perms.unsafeFolderLocalIds,
          allowedFolderLocalIds: access ? perms.allowedFolderLocalIds : null,
        },
        { signal },
      )

      const rawItems = Array.isArray(data?.items) ? data.items : []
      const details = []
      const seen = new Set()
      for (const raw of rawItems) {
        // Double-check every returned member's folder against tree + ACL snapshot
        assertOutlookFolderAccess(tree, raw.folderLocalId, access)
        const detail = mapRawDetail(raw)
        if (!detail.id || seen.has(detail.id)) continue
        seen.add(detail.id)
        details.push(detail)
      }
      return details
    },

    async downloadAttachment(emailId, attachmentId, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree0 = await getFolderTree(signal)
      const parsedMsg = parseAndVerifyMessageId(emailId, tree0)
      const parsedAtt = parseAttachmentId(attachmentId)
      if (!parsedAtt) {
        throw mapOutlookError({ code: 'ATT_NOT_FOUND' }, { email_id: emailId, attachment_id: attachmentId })
      }

      const { result } = await invokeItemOpWithRelocationCheck(
        (_tree, perms) => ({
          op: 'downloadAttachment',
          accountEmail,
          folderLocalId: parsedMsg.folderLocalId,
          messageLocalId: parsedMsg.messageLocalId,
          expectedExchangeIdHash: parsedMsg.exchangeIdHash,
          attachmentIndex: parsedAtt.index,
          attachmentFingerprint: parsedAtt.fingerprint,
          maxBytes: maxAttachmentBytes,
          ...perms,
        }),
        {
          expectOutputFile: true,
          precreateOutputFile: false,
          maxOutputFileBytes: maxAttachmentBytes,
          outputTooLargeCode: 'ATT_TOO_LARGE',
          missingOutputCode: 'ATT_EXPORT_FAILED',
        },
        signal,
        { enforceAccess: true },
      )

      const buffer = result.outputBuffer
      const meta = result.data
      return {
        id: encodeAttachmentId(meta.index, meta.name, meta.contentType, meta.size),
        name: String(meta.name ?? ''),
        size: buffer.byteLength,
        contentType: String(meta.contentType ?? 'application/octet-stream'),
        isInline: Boolean(meta.isInline),
        buffer,
      }
    },

    // Write operations NEVER auto-retry on timeout or failure to prevent duplicate drafts/mutations.
    async saveDraft(payload = {}, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      assertDraftsFolderAuthorized(tree)
      const perms = computeFolderPermissionLists(tree, access)

      // Outlook.sdef exposes message.headers as read-only (access="r") with no writable In-Reply-To/References properties;
      // inReplyToMessageId/referencesHeader degrade cleanly to a standalone draft (use createReplyDraft for native threading).
      const contentHtml = typeof payload.bodyHtml === 'string' && payload.bodyHtml.trim().length > 0
        ? payload.bodyHtml
        : plainTextToHtml(payload.bodyText ?? '')

      const wire = {
        op: 'saveDraft',
        accountEmail,
        subject: String(payload.subject ?? ''),
        contentHtml,
        to: Array.isArray(payload.to) ? payload.to.map(parseEmailAddressInput) : [],
        cc: Array.isArray(payload.cc) ? payload.cc.map(parseEmailAddressInput) : [],
        bcc: Array.isArray(payload.bcc) ? payload.bcc.map(parseEmailAddressInput) : [],
        ...(payload.importance !== undefined ? { importance: payload.importance } : {}),
        ...(Array.isArray(payload.categories) ? { categories: payload.categories } : {}),
        ...(Array.isArray(payload.attachments) && payload.attachments.length > 0
          ? { attachmentPaths: payload.attachments.map((a) => String(a?.filePath ?? '')).filter(Boolean) }
          : {}),
        ...perms,
      }

      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        assertDraftsFolderAuthorized(freshTree)
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke({ ...wire, ...freshPerms }, { signal })
        data = retryRes.data
        if (data && typeof data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }

      return {
        draftId: encodeMessageId({
          accountId: data.accountId,
          folderLocalId: data.folderLocalId,
          messageLocalId: data.messageLocalId,
          exchangeId: data.exchangeId,
        }),
        savedTime: new Date().toISOString(),
      }
    },

    async createReplyDraft(payload = {}, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      assertDraftsFolderAuthorized(tree)
      const parsed = parseAndVerifyMessageId(payload.emailId, tree)
      const perms = computeFolderPermissionLists(tree, access)

      const prefixHtml = typeof payload.bodyHtml === 'string' && payload.bodyHtml.trim().length > 0
        ? payload.bodyHtml
        : plainTextToHtml(payload.bodyText ?? '')

      const wire = {
        op: 'createReplyDraft',
        accountEmail,
        folderLocalId: parsed.folderLocalId,
        messageLocalId: parsed.messageLocalId,
        expectedExchangeIdHash: parsed.exchangeIdHash,
        replyAll: Boolean(payload.replyAll),
        prefixHtml,
        ...perms,
      }
      if (payload.subject !== undefined) wire.subject = String(payload.subject)
      if (payload.to !== undefined) wire.to = payload.to.map(parseEmailAddressInput)
      if (payload.cc !== undefined) wire.cc = payload.cc.map(parseEmailAddressInput)
      if (payload.bcc !== undefined) wire.bcc = payload.bcc.map(parseEmailAddressInput)
      if (payload.importance !== undefined) wire.importance = payload.importance
      if (Array.isArray(payload.categories)) wire.categories = payload.categories
      if (Array.isArray(payload.attachments) && payload.attachments.length > 0) {
        wire.attachmentPaths = payload.attachments.map((a) => String(a?.filePath ?? '')).filter(Boolean)
      }

      // No automatic retry on write! If original or Drafts relocated, fail closed via fresh ACL check (only re-invoke if first call did zero mutation).
      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        assertDraftsFolderAuthorized(freshTree)
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke({ ...wire, ...freshPerms }, { signal })
        data = retryRes.data
        if (data && typeof data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }

      return {
        draftId: encodeMessageId({
          accountId: data.accountId,
          folderLocalId: data.folderLocalId,
          messageLocalId: data.messageLocalId,
          exchangeId: data.exchangeId,
        }),
        savedTime: new Date().toISOString(),
        subject: String(data.subject ?? ''),
        to: Array.isArray(data.to) ? data.to.map(String) : [],
        cc: Array.isArray(data.cc) ? data.cc.map(String) : [],
      }
    },

    async createForwardDraft(payload = {}, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      assertDraftsFolderAuthorized(tree)
      const parsed = parseAndVerifyMessageId(payload.emailId, tree)
      const perms = computeFolderPermissionLists(tree, access)

      const hasPrefix =
        (typeof payload.bodyHtml === 'string' && payload.bodyHtml.trim().length > 0) ||
        (typeof payload.bodyText === 'string' && payload.bodyText.length > 0)
      const prefixHtml = hasPrefix
        ? (typeof payload.bodyHtml === 'string' && payload.bodyHtml.trim().length > 0
            ? payload.bodyHtml
            : plainTextToHtml(payload.bodyText ?? ''))
        : ''

      const wire = {
        op: 'createForwardDraft',
        accountEmail,
        folderLocalId: parsed.folderLocalId,
        messageLocalId: parsed.messageLocalId,
        expectedExchangeIdHash: parsed.exchangeIdHash,
        to: Array.isArray(payload.to) ? payload.to.map(parseEmailAddressInput) : [],
        prefixHtml,
        ...perms,
      }
      if (payload.subject !== undefined) wire.subject = String(payload.subject)
      if (payload.cc !== undefined) wire.cc = payload.cc.map(parseEmailAddressInput)
      if (payload.bcc !== undefined) wire.bcc = payload.bcc.map(parseEmailAddressInput)
      if (payload.importance !== undefined) wire.importance = payload.importance
      if (Array.isArray(payload.categories)) wire.categories = payload.categories
      if (Array.isArray(payload.attachments) && payload.attachments.length > 0) {
        wire.attachmentPaths = payload.attachments.map((a) => String(a?.filePath ?? '')).filter(Boolean)
      }

      // No automatic retry on write! If original or Drafts relocated, fail closed via fresh ACL check (only re-invoke if first call did zero mutation).
      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        assertDraftsFolderAuthorized(freshTree)
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke({ ...wire, ...freshPerms }, { signal })
        data = retryRes.data
        if (data && typeof data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }

      return {
        draftId: encodeMessageId({
          accountId: data.accountId,
          folderLocalId: data.folderLocalId,
          messageLocalId: data.messageLocalId,
          exchangeId: data.exchangeId,
        }),
        savedTime: new Date().toISOString(),
        subject: String(data.subject ?? ''),
        to: Array.isArray(data.to) ? data.to.map(String) : [],
        cc: Array.isArray(data.cc) ? data.cc.map(String) : [],
      }
    },

    async updateDraft(draftId, patch = {}, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      assertDraftsFolderAuthorized(tree)
      const parsed = parseAndVerifyMessageId(draftId, tree)
      const perms = computeFolderPermissionLists(tree, access)

      const wirePatch = {}
      if (patch.subject !== undefined) wirePatch.subject = String(patch.subject)
      if (patch.to !== undefined) wirePatch.to = patch.to.map(parseEmailAddressInput)
      if (patch.cc !== undefined) wirePatch.cc = patch.cc.map(parseEmailAddressInput)
      if (patch.bcc !== undefined) wirePatch.bcc = patch.bcc.map(parseEmailAddressInput)
      if (patch.bodyHtml !== undefined) {
        wirePatch.contentHtml = String(patch.bodyHtml)
      } else if (patch.bodyText !== undefined) {
        wirePatch.plainText = String(patch.bodyText)
        wirePatch.fallbackHtml = plainTextToHtml(patch.bodyText)
      }
      if (patch.importance !== undefined) wirePatch.importance = patch.importance
      if (Array.isArray(patch.categories)) wirePatch.categories = patch.categories
      if (Array.isArray(patch.addAttachments) && patch.addAttachments.length > 0) {
        wirePatch.addAttachmentPaths = patch.addAttachments.map((a) => String(a?.filePath ?? '')).filter(Boolean)
      }
      if (Array.isArray(patch.removeAttachmentIds) && patch.removeAttachmentIds.length > 0) {
        wirePatch.removeAttachmentSpecs = patch.removeAttachmentIds.map((id) => {
          const attParsed = parseAttachmentId(id)
          if (!attParsed) {
            throw mapOutlookError({ code: 'ATT_NOT_FOUND' }, { op: 'updateDraft', attachment_id: String(id ?? '') })
          }
          return attParsed
        })
      }

      const wire = {
        op: 'updateDraft',
        accountEmail,
        folderLocalId: parsed.folderLocalId,
        messageLocalId: parsed.messageLocalId,
        expectedExchangeIdHash: parsed.exchangeIdHash,
        patch: wirePatch,
        ...perms,
      }

      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        assertDraftsFolderAuthorized(freshTree)
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke({ ...wire, ...freshPerms }, { signal })
        data = retryRes.data
        if (data && typeof data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }

      return {
        draftId: encodeMessageId({
          accountId: data.accountId,
          folderLocalId: data.folderLocalId,
          messageLocalId: data.messageLocalId,
          exchangeId: data.exchangeId,
        }),
        savedTime: new Date().toISOString(),
      }
    },

    async deleteDraft(draftId, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      assertDraftsFolderAuthorized(tree)
      const parsed = parseAndVerifyMessageId(draftId, tree)
      const perms = computeFolderPermissionLists(tree, access)
      const deletedItemsTreeIds = computeDeletedItemsTreeIds(tree)

      const wire = {
        op: 'deleteDraft',
        accountEmail,
        folderLocalId: parsed.folderLocalId,
        messageLocalId: parsed.messageLocalId,
        expectedExchangeIdHash: parsed.exchangeIdHash,
        deletedItemsTreeIds,
        ...perms,
      }

      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        assertDraftsFolderAuthorized(freshTree)
        const freshDelTree = computeDeletedItemsTreeIds(freshTree)
        if (freshDelTree.includes(data.relocatedFolderLocalId)) {
          throw mapOutlookError({ code: 'ALREADY_IN_DELETED_ITEMS' })
        }
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke(
          { ...wire, deletedItemsTreeIds: freshDelTree, ...freshPerms },
          { signal },
        )
        if (retryRes.data && typeof retryRes.data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }
      return { deleted: true }
    },

    async moveItem(emailId, targetFolderId, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      const parsedMsg = parseAndVerifyMessageId(emailId, tree)
      const parsedTarget = parseAndVerifyFolderId(targetFolderId, tree)
      assertOutlookFolderAccess(tree, parsedTarget.folderLocalId, access)
      const perms = computeFolderPermissionLists(tree, access)

      const wire = {
        op: 'moveItem',
        accountEmail,
        folderLocalId: parsedMsg.folderLocalId,
        messageLocalId: parsedMsg.messageLocalId,
        expectedExchangeIdHash: parsedMsg.exchangeIdHash,
        targetFolderLocalId: parsedTarget.folderLocalId,
        ...perms,
      }

      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        assertOutlookFolderAccess(freshTree, parsedTarget.folderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke({ ...wire, ...freshPerms }, { signal })
        if (retryRes.data && typeof retryRes.data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }
      return { moved: true }
    },

    async markItem(emailId, { isRead, isFlagged, categories, importance } = {}, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      const parsedMsg = parseAndVerifyMessageId(emailId, tree)
      const perms = computeFolderPermissionLists(tree, access)

      const wire = {
        op: 'markItem',
        accountEmail,
        folderLocalId: parsedMsg.folderLocalId,
        messageLocalId: parsedMsg.messageLocalId,
        expectedExchangeIdHash: parsedMsg.exchangeIdHash,
        ...(typeof isRead === 'boolean' ? { isRead } : {}),
        ...(typeof isFlagged === 'boolean' ? { isFlagged } : {}),
        ...(importance !== undefined ? { importance } : {}),
        ...(Array.isArray(categories) ? { categories } : {}),
        ...perms,
      }

      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke({ ...wire, ...freshPerms }, { signal })
        if (retryRes.data && typeof retryRes.data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }
      return { updated: true }
    },

    async deleteItem(emailId, signal) {
      assertNotEmergencyLocked()
      throwIfAborted(signal)
      const tree = await getFolderTree(signal)
      const parsedMsg = parseAndVerifyMessageId(emailId, tree)
      const perms = computeFolderPermissionLists(tree, access)
      const deletedItemsTreeIds = computeDeletedItemsTreeIds(tree)

      const wire = {
        op: 'deleteItem',
        accountEmail,
        folderLocalId: parsedMsg.folderLocalId,
        messageLocalId: parsedMsg.messageLocalId,
        expectedExchangeIdHash: parsedMsg.exchangeIdHash,
        deletedItemsTreeIds,
        ...perms,
      }

      let { data } = await runner.invoke(wire, { signal })
      if (data && typeof data.relocatedFolderLocalId === 'number') {
        const freshTree = await getFolderTree(signal, { forceRefresh: true })
        const freshDelTree = computeDeletedItemsTreeIds(freshTree)
        if (freshDelTree.includes(data.relocatedFolderLocalId)) {
          throw mapOutlookError({ code: 'ALREADY_IN_DELETED_ITEMS' })
        }
        assertOutlookFolderAccess(freshTree, data.relocatedFolderLocalId, access)
        const freshPerms = computeFolderPermissionLists(freshTree, access)
        const retryRes = await runner.invoke(
          { ...wire, deletedItemsTreeIds: freshDelTree, ...freshPerms },
          { signal },
        )
        if (retryRes.data && typeof retryRes.data.relocatedFolderLocalId === 'number') {
          throw mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'unknown_folder' })
        }
      }
      return { deleted: true }
    },
  }
}

export { mapOutlookError }
