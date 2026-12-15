import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ERROR_CODES, ExchangeError, throwIfAborted } from '../errors.js'
import { resolveFolder } from '../ews/folders.js'
import {
  clampLimit,
  formatEmailDetail,
  htmlToText,
  isAllFoldersSpec,
  makeSnippet,
  validateDateString,
} from '../ews/search.js'
import { sortThreadEmails } from '../ews/thread.js'
import { assertFolderAllowed, isFolderAllowed } from '../security/permissions.js'
import { MAIL_SOURCES, getAccountAccessKey } from '../state.js'
import { openLocalIndexStore, rowToItem } from './store.js'

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function rowToSummary(row) {
  return {
    id: String(row.id ?? ''),
    from: String(row.from_addr ?? ''),
    subject: String(row.subject ?? ''),
    snippet: row.snippet || makeSnippet(
      String(row.body_text ?? '').trim().length > 0
        ? String(row.body_text)
        : htmlToText(row.body_html ?? ''),
      200,
    ),
    received_time: String(row.received_time ?? ''),
    is_read: Boolean(row.is_read),
    has_attachments: Boolean(row.has_attachments),
    categories: parseJsonArray(row.categories_json).map(String).filter(Boolean),
    folder: String(row.folder_path ?? ''),
  }
}

function allowedFolderIdsFromStore(store, state) {
  const folders = store.getFolders().filter((folder) => folder.path)
  const ids = []
  for (const folder of folders) {
    if (isFolderAllowed(folder.path, state.access).allowed) ids.push(folder.id)
  }
  return ids
}

function assertIndexAccess(state) {
  if (state.access?.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
      reason: 'emergency_lock',
    })
  }
}

export async function runLocalIndexQuery({ statePath, state, signal, handler }) {
  if (!state?.localIndex?.enabled) return undefined
  if (state.account?.source !== MAIL_SOURCES.EWS) return undefined
  if (!getAccountAccessKey(state.account)) return undefined
  throwIfAborted(signal)
  let store = null
  try {
    store = await openLocalIndexStore({ statePath, account: state.account, create: false })
  } catch {
    return undefined
  }
  if (!store) return undefined
  try {
    if (!store.isInitialSyncComplete()) return undefined
    return await handler(store)
  } finally {
    try { store.close() } catch {}
  }
}

export function listFoldersLocal({ store, state, readableOnly = false, includeCounts = false }) {
  assertIndexAccess(state)
  const folders = store.getFolders().filter((folder) => folder.path)
  const counts = includeCounts ? store.getFolderCounts() : null
  const result = []
  for (const folder of folders) {
    const readable = isFolderAllowed(folder.path, state.access).allowed
    if (readableOnly && !readable) continue
    const item = {
      path: folder.path,
      name: folder.name,
      readable,
    }
    if (includeCounts && readable) {
      const entry = counts.get(folder.id)
      item.unread_count = entry ? entry.unread : 0
      item.total_count = entry ? entry.total : 0
    }
    result.push(item)
  }
  return { folders: result }
}

function resolveIndexFolder({ store, targetPath }) {
  const folders = store.getFolders().filter((folder) => folder.path)
  return resolveFolder({
    folders: folders.map((folder) => ({ id: folder.id, path: folder.path, name: folder.name })),
    targetPath,
  })
}

export function searchEmailsLocal({ store, state, limits, args = {}, signal, now = new Date() }) {
  throwIfAborted(signal)
  assertIndexAccess(state)

  const allFolders = isAllFoldersSpec(args.folder)
  let targetFolder = null
  if (!allFolders) {
    if (typeof args.folder !== 'string' || !args.folder.trim()) {
      throw new ToolArgsError(['folder 参数必须为有效文件夹路径（或留空/"*" 以搜索全部有权限目录）'])
    }
    const allowedPath = assertFolderAllowed(args.folder, state.access)
    targetFolder = resolveIndexFolder({ store, targetPath: allowedPath })
  }

  let sinceIso
  let untilIso
  if (args.days !== undefined && args.days !== null) {
    const days = Math.trunc(Number(args.days))
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      throw new ToolArgsError(['days 必须为 1–3650 之间的整数'])
    }
    sinceIso = new Date(now.getTime() - days * 86400 * 1000).toISOString()
  } else {
    if (args.date_from !== undefined && args.date_from !== '') {
      const df = validateDateString(args.date_from, 'date_from')
      sinceIso = `${df}T00:00:00.000Z`
    }
    if (args.date_to !== undefined && args.date_to !== '') {
      const dt = validateDateString(args.date_to, 'date_to')
      untilIso = `${dt}T23:59:59.999Z`
    }
  }

  const limit = clampLimit(args.limit, limits.maxSearchResults, 20)
  if (allFolders && state.access.mode === 'whitelist' && (!Array.isArray(state.access.folders) || state.access.folders.length === 0)) {
    return { emails: [], total: 0 }
  }
  const allowedFolderIds = allowedFolderIdsFromStore(store, state)
  if (allowedFolderIds.length === 0) {
    return { emails: [], total: 0 }
  }
  const result = store.searchMessages({
    allowedFolderIds,
    folderId: targetFolder ? targetFolder.id : null,
    query: args.query,
    from: args.from,
    to: args.to,
    cc: args.cc,
    subject: args.subject,
    sinceIso,
    untilIso,
    unreadOnly: Boolean(args.unread_only),
    importantOnly: Boolean(args.important_only),
    hasAttachments: args.has_attachments === true,
    limit,
  })
  const emails = result.rows.map(rowToSummary)
  return {
    emails,
    total: args.has_attachments === true ? emails.length : result.total,
  }
}

export function listRecentEmailsLocal({ store, state, limits, args = {}, signal, now = new Date() }) {
  throwIfAborted(signal)
  assertIndexAccess(state)

  const days = args.days === undefined || args.days === null ? 7 : Math.trunc(Number(args.days))
  if (!Number.isFinite(days) || days < 1 || days > 90) {
    throw new ToolArgsError(['days 必须为 1–90 之间的整数'])
  }
  const limit = clampLimit(args.limit, limits.maxSearchResults, 20)
  const sinceIso = new Date(now.getTime() - days * 86400 * 1000).toISOString()
  const allowedFolderIds = allowedFolderIdsFromStore(store, state)
  const rows = store.listRecentMessages({
    allowedFolderIds,
    sinceIso,
    unreadOnly: Boolean(args.unread_only),
    importantOnly: Boolean(args.important_only),
    unreadOrImportant: Boolean(args.unread_or_important),
    limit,
  })
  return {
    emails: rows.map(rowToSummary),
  }
}

export async function readEmailLocal({ store, state, limits, args = {}, signal, getClient }) {
  throwIfAborted(signal)
  if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }
  assertIndexAccess(state)

  const row = store.getMessageWithFolder(args.email_id.trim())
  if (!row) return null
  const folderPath = String(row.folder_path ?? '')
  if (!folderPath) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认该邮件当前所属文件夹，出于安全策略已拒绝读取', {
      email_id: args.email_id.trim(),
    })
  }
  assertFolderAllowed(folderPath, state.access)

  const detail = formatEmailDetail(rowToItem(row), folderPath, limits.maxBodyChars)
  if (args.mark_as_read === true && !detail.is_read) {
    throwIfAborted(signal)
    if (typeof getClient !== 'function') {
      throw new ExchangeError(ERROR_CODES.NET_001, '标记已读需要连接 Exchange 服务器')
    }
    const ewsClient = await getClient()
    throwIfAborted(signal)
    await ewsClient.markItem(detail.id, { isRead: true }, signal)
    store.setMessageRead(detail.id, true)
    detail.is_read = true
  }
  return detail
}

export function getThreadLocal({ store, state, limits, args = {}, signal }) {
  throwIfAborted(signal)
  if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }
  assertIndexAccess(state)

  const anchorRow = store.getMessageWithFolder(args.email_id.trim())
  if (!anchorRow) return null

  let rows = anchorRow.conversation_id
    ? store.getConversationRows(anchorRow.conversation_id)
    : [anchorRow]
  if (!rows.some((row) => row.id === anchorRow.id)) {
    rows = [...rows, anchorRow]
  }

  const deduped = []
  const seenKeys = new Set()
  for (const row of rows) {
    const folderPath = String(row.folder_path ?? '')
    if (!folderPath) {
      throw new ExchangeError(ERROR_CODES.PERM_001, '线程中包含未知或受限目录中的邮件，整条线程拒绝访问', {
        email_id: String(row.id ?? ''),
      })
    }
    assertFolderAllowed(folderPath, state.access)

    const dedupKey = row.message_id && String(row.message_id).trim()
      ? `mid:${String(row.message_id).trim()}`
      : `id:${String(row.id ?? '')}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)

    const detail = formatEmailDetail(rowToItem(row), folderPath, limits.maxBodyChars)
    detail._sent_time = row.sent_time || row.received_time || detail.received_time
    deduped.push(detail)
  }

  const sorted = sortThreadEmails(
    deduped.map((detail) => ({ ...detail, sent_time: detail._sent_time })),
  ).map(({ _sent_time, sent_time, ...clean }) => clean)

  return { emails: sorted }
}
