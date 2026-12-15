import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { assertFolderAllowed, isFolderAllowed } from '../security/permissions.js'
import { fetchMailFolders, folderMapById } from './folders.js'
import { validateCategories, validateImportance } from './mutate.js'

export const MAX_DRAFT_ATTACHMENTS = 10
const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

function expandHomePath(rawPath) {
  if (rawPath === '~') return homedir()
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(homedir(), rawPath.slice(2))
  }
  return rawPath
}

function isInsideDir(targetRealPath, dirRealPath) {
  if (!dirRealPath) return false
  return targetRealPath === dirRealPath || targetRealPath.startsWith(`${dirRealPath}${sep}`)
}

export async function prepareDraftAttachments(
  filePaths,
  {
    maxAttachmentBytes = DEFAULT_MAX_ATTACHMENT_BYTES,
    forbiddenDirs = [],
    loadBase64 = true,
  } = {},
) {
  if (filePaths === undefined) return []
  if (!Array.isArray(filePaths)) {
    throw new ToolArgsError(['attachments 必须为文件路径字符串数组'])
  }
  if (filePaths.length === 0) return []
  if (filePaths.length > MAX_DRAFT_ATTACHMENTS) {
    throw new ExchangeError(ERROR_CODES.ATT_001, `单次最多添加 ${MAX_DRAFT_ATTACHMENTS} 个草稿附件`, {
      count: filePaths.length,
      max_count: MAX_DRAFT_ATTACHMENTS,
    })
  }

  const resolvedForbiddenDirs = []
  for (const dirPath of forbiddenDirs) {
    if (typeof dirPath !== 'string' || !dirPath.trim()) continue
    try {
      resolvedForbiddenDirs.push(await realpath(dirPath))
    } catch {
      resolvedForbiddenDirs.push(dirPath)
    }
  }

  const cap = Number.isFinite(Number(maxAttachmentBytes)) && Number(maxAttachmentBytes) > 0
    ? Math.trunc(Number(maxAttachmentBytes))
    : DEFAULT_MAX_ATTACHMENT_BYTES

  const candidates = []
  let totalBytes = 0

  for (const rawInput of filePaths) {
    if (typeof rawInput !== 'string' || !rawInput.trim()) {
      throw new ToolArgsError(['附件路径必须为非空字符串'])
    }
    const expanded = expandHomePath(rawInput.trim())
    if (expanded.includes('\0')) {
      throw new ExchangeError(ERROR_CODES.ATT_001, '附件路径包含非法空字节')
    }

    let realFilePath
    try {
      realFilePath = await realpath(expanded)
    } catch (err) {
      throw new ExchangeError(ERROR_CODES.ATT_001, `草稿附件不存在或无法访问：${basename(expanded)}`, {
        file: basename(expanded),
        code: err?.code,
      })
    }

    if (
      basename(realFilePath) === '.credentials.yaml' ||
      resolvedForbiddenDirs.some((d) => isInsideDir(realFilePath, d))
    ) {
      throw new ExchangeError(ERROR_CODES.PERM_001, '禁止将插件内部状态或宿主凭据文件添加为草稿附件', {
        file: basename(realFilePath),
      })
    }

    let st
    try {
      st = await stat(realFilePath)
    } catch (err) {
      throw new ExchangeError(ERROR_CODES.ATT_001, `无法读取草稿附件信息：${basename(realFilePath)}`, {
        file: basename(realFilePath),
        code: err?.code,
      })
    }
    if (!st.isFile()) {
      throw new ExchangeError(ERROR_CODES.ATT_001, `草稿附件必须是普通文件：${basename(realFilePath)}`, {
        file: basename(realFilePath),
      })
    }
    if (st.size > cap) {
      throw new ExchangeError(ERROR_CODES.ATT_001, `单个草稿附件大小 (${st.size} 字节) 超过上限 (${cap} 字节)`, {
        file: basename(realFilePath),
        size: st.size,
        limit_bytes: cap,
      })
    }
    totalBytes += st.size
    if (totalBytes > cap) {
      throw new ExchangeError(ERROR_CODES.ATT_001, `草稿附件总大小 (${totalBytes} 字节) 超过上限 (${cap} 字节)`, {
        total_size: totalBytes,
        limit_bytes: cap,
      })
    }

    candidates.push({
      name: basename(realFilePath),
      filePath: realFilePath,
      size: st.size,
    })
  }

  if (!loadBase64) return candidates

  const out = []
  for (const item of candidates) {
    const buf = await readFile(item.filePath)
    out.push({
      name: item.name,
      filePath: item.filePath,
      size: buf.byteLength,
      base64Content: buf.toString('base64'),
    })
  }
  return out
}

function buildAttachmentOptions(limits) {
  const forbiddenDirs = []
  if (typeof limits?.dataDir === 'string' && limits.dataDir.trim()) {
    forbiddenDirs.push(limits.dataDir.trim())
  }
  return {
    maxAttachmentBytes: limits?.maxAttachmentBytes,
    forbiddenDirs,
  }
}

function cleanAttachmentIdList(list, fieldName) {
  if (list === undefined) return undefined
  if (!Array.isArray(list)) {
    throw new ToolArgsError([`${fieldName} 必须为字符串数组`])
  }
  const seen = new Set()
  const cleaned = []
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new ToolArgsError([`${fieldName} 中的每个附件 ID 都必须为非空字符串`])
    }
    const id = raw.trim()
    if (!seen.has(id)) {
      seen.add(id)
      cleaned.push(id)
    }
  }
  return cleaned
}

function cleanEmailList(list, fieldName, { required = false } = {}) {
  if (list === undefined) {
    if (required) throw new ToolArgsError([`${fieldName} 不能为空，至少需要一个收件人`])
    return undefined
  }
  if (!Array.isArray(list)) {
    throw new ToolArgsError([`${fieldName} 必须为字符串数组`])
  }
  const cleaned = list
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
  if (required && cleaned.length === 0) {
    throw new ToolArgsError([`${fieldName} 不能为空，至少需要一个收件人`])
  }
  return cleaned
}

async function resolveReplyHeaders({ ewsClient, state, inReplyToId, signal }) {
  if (typeof inReplyToId !== 'string' || !inReplyToId.trim()) {
    return {}
  }
  try {
    throwIfAborted(signal)
    const [orig, folders] = await Promise.all([
      ewsClient.getItem(inReplyToId.trim(), signal),
      fetchMailFolders(ewsClient, signal),
    ])
    const folderEntry = folderMapById(folders).get(String(orig.parentFolderId ?? ''))
    if (!folderEntry || !isFolderAllowed(folderEntry.path, state.access).allowed) {
      // Do not leak headers from a forbidden folder; degrade cleanly to an ordinary draft.
      return {}
    }
    const msgId = typeof orig.messageId === 'string' ? orig.messageId.trim() : ''
    if (!msgId) return {}
    const refs = []
    const seen = new Set()
    for (const ref of orig.references ?? []) {
      const clean = String(ref).trim()
      if (clean && !seen.has(clean)) {
        seen.add(clean)
        refs.push(clean)
      }
    }
    if (!seen.has(msgId)) refs.push(msgId)
    return {
      inReplyToMessageId: msgId,
      referencesHeader: refs.join(' '),
    }
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err
    // PRD 3.2.3: degrade gracefully when referenced email cannot be retrieved.
    return {}
  }
}

function assertNotLocked(state) {
  if (state.access.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权操作草稿', {
      reason: 'emergency_lock',
    })
  }
}

export async function saveDraft({ ewsClient, state, limits, args = {}, signal }) {
  throwIfAborted(signal)
  assertNotLocked(state)

  const to = cleanEmailList(args.to, 'to', { required: true })
  const cc = cleanEmailList(args.cc, 'cc') ?? []
  const bcc = cleanEmailList(args.bcc, 'bcc') ?? []

  if (typeof args.subject !== 'string' || !args.subject.trim()) {
    throw new ToolArgsError(['subject 不能为空'])
  }
  if (typeof args.body_text !== 'string') {
    throw new ToolArgsError(['body_text 必须为字符串'])
  }

  const importance = args.importance !== undefined ? validateImportance(args.importance) : undefined
  const categories = args.categories !== undefined ? validateCategories(args.categories) : undefined
  const attachments = args.attachments !== undefined
    ? await prepareDraftAttachments(args.attachments, buildAttachmentOptions(limits))
    : undefined

  const replyHeaders = await resolveReplyHeaders({
    ewsClient,
    state,
    inReplyToId: args.in_reply_to,
    signal,
  })

  throwIfAborted(signal)
  const saved = await ewsClient.saveDraft(
    {
      to,
      cc,
      bcc,
      subject: args.subject.trim(),
      bodyText: args.body_text,
      bodyHtml: typeof args.body_html === 'string' ? args.body_html : undefined,
      ...(importance !== undefined ? { importance } : {}),
      ...(categories !== undefined ? { categories } : {}),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...replyHeaders,
    },
    signal,
  )

  return {
    draft_id: String(saved.draftId ?? saved.draft_id ?? ''),
    saved_time: String(saved.savedTime ?? saved.saved_time ?? new Date().toISOString()),
  }
}

export async function replyDraft({ ewsClient, state, limits, args = {}, signal }) {
  throwIfAborted(signal)
  assertNotLocked(state)

  if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }
  if (typeof args.body_text !== 'string') {
    throw new ToolArgsError(['body_text 必须为字符串'])
  }
  if (args.body_html !== undefined && typeof args.body_html !== 'string') {
    throw new ToolArgsError(['body_html 必须为字符串'])
  }
  const bodyHtml = typeof args.body_html === 'string' && args.body_html.trim().length > 0
    ? args.body_html
    : undefined
  if (!args.body_text.trim() && !bodyHtml) {
    throw new ToolArgsError(['body_text 和 body_html 不能同时为空'])
  }
  if (args.reply_all !== undefined && typeof args.reply_all !== 'boolean') {
    throw new ToolArgsError(['reply_all 必须为布尔值'])
  }

  const emailId = args.email_id.trim()
  const replyAll = Boolean(args.reply_all)
  const payload = {
    emailId,
    replyAll,
    bodyText: args.body_text,
  }
  if (bodyHtml !== undefined) payload.bodyHtml = bodyHtml
  if (args.to !== undefined) payload.to = cleanEmailList(args.to, 'to', { required: true })
  if (args.cc !== undefined) payload.cc = cleanEmailList(args.cc, 'cc')
  if (args.bcc !== undefined) payload.bcc = cleanEmailList(args.bcc, 'bcc')
  if (args.subject !== undefined) {
    if (typeof args.subject !== 'string' || !args.subject.trim()) {
      throw new ToolArgsError(['subject 不能为空'])
    }
    payload.subject = args.subject.trim()
  }
  if (args.importance !== undefined) payload.importance = validateImportance(args.importance)
  if (args.categories !== undefined) payload.categories = validateCategories(args.categories)
  if (args.attachments !== undefined) {
    const attachments = await prepareDraftAttachments(args.attachments, buildAttachmentOptions(limits))
    if (attachments.length > 0) payload.attachments = attachments
  }

  await assertOriginalEmailForDraft({
    ewsClient,
    state,
    emailId,
    draftRejectMessage: '不能对草稿邮件创建回复，请改用 exchange_update_draft 或选择已收到/已发送的邮件',
    signal,
  })

  throwIfAborted(signal)
  const saved = await ewsClient.createReplyDraft(payload, signal)

  return {
    draft_id: String(saved.draftId ?? saved.draft_id ?? ''),
    saved_time: String(saved.savedTime ?? saved.saved_time ?? new Date().toISOString()),
    reply_all: replyAll,
    replied_to_email_id: emailId,
    subject: String(saved.subject ?? ''),
    to: Array.isArray(saved.to) ? saved.to.map(String) : [],
    cc: Array.isArray(saved.cc) ? saved.cc.map(String) : [],
  }
}

async function assertOriginalEmailForDraft({ ewsClient, state, emailId, draftRejectMessage, signal }) {
  const [orig, folders] = await Promise.all([
    ewsClient.getItem(emailId, signal),
    fetchMailFolders(ewsClient, signal),
  ])
  const folderEntry = folderMapById(folders).get(String(orig.parentFolderId ?? ''))
  if (!folderEntry) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认原邮件所在文件夹，出于安全策略已拒绝操作', {
      email_id: emailId,
    })
  }
  assertFolderAllowed(folderEntry.path, state.access)

  if (orig.isDraft === true) {
    throw new ToolArgsError([draftRejectMessage])
  }
  return orig
}

export async function forwardDraft({ ewsClient, state, limits, args = {}, signal }) {
  throwIfAborted(signal)
  assertNotLocked(state)

  if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }
  const to = cleanEmailList(args.to, 'to', { required: true })
  if (args.body_text !== undefined && typeof args.body_text !== 'string') {
    throw new ToolArgsError(['body_text 必须为字符串'])
  }
  if (args.body_html !== undefined && typeof args.body_html !== 'string') {
    throw new ToolArgsError(['body_html 必须为字符串'])
  }
  const bodyText = typeof args.body_text === 'string' ? args.body_text : ''
  const bodyHtml = typeof args.body_html === 'string' && args.body_html.trim().length > 0
    ? args.body_html
    : undefined

  const emailId = args.email_id.trim()
  const payload = {
    emailId,
    to,
    bodyText,
  }
  if (bodyHtml !== undefined) payload.bodyHtml = bodyHtml
  if (args.cc !== undefined) payload.cc = cleanEmailList(args.cc, 'cc')
  if (args.bcc !== undefined) payload.bcc = cleanEmailList(args.bcc, 'bcc')
  if (args.subject !== undefined) {
    if (typeof args.subject !== 'string' || !args.subject.trim()) {
      throw new ToolArgsError(['subject 不能为空'])
    }
    payload.subject = args.subject.trim()
  }
  if (args.importance !== undefined) payload.importance = validateImportance(args.importance)
  if (args.categories !== undefined) payload.categories = validateCategories(args.categories)
  if (args.attachments !== undefined) {
    const attachments = await prepareDraftAttachments(args.attachments, buildAttachmentOptions(limits))
    if (attachments.length > 0) payload.attachments = attachments
  }

  await assertOriginalEmailForDraft({
    ewsClient,
    state,
    emailId,
    draftRejectMessage: '不能对草稿邮件创建转发，请改用 exchange_update_draft 或选择已收到/已发送的邮件',
    signal,
  })

  throwIfAborted(signal)
  const saved = await ewsClient.createForwardDraft(payload, signal)

  return {
    draft_id: String(saved.draftId ?? saved.draft_id ?? ''),
    saved_time: String(saved.savedTime ?? saved.saved_time ?? new Date().toISOString()),
    forwarded_from_email_id: emailId,
    subject: String(saved.subject ?? ''),
    to: Array.isArray(saved.to) ? saved.to.map(String) : [...to],
    cc: Array.isArray(saved.cc) ? saved.cc.map(String) : [...(payload.cc ?? [])],
  }
}

export async function updateDraft({ ewsClient, state, limits, args = {}, signal }) {
  throwIfAborted(signal)
  assertNotLocked(state)

  if (typeof args.draft_id !== 'string' || !args.draft_id.trim()) {
    throw new ToolArgsError(['draft_id 参数必填且不能为空'])
  }

  const patch = {}
  if (args.to !== undefined) patch.to = cleanEmailList(args.to, 'to', { required: true })
  if (args.cc !== undefined) patch.cc = cleanEmailList(args.cc, 'cc')
  if (args.bcc !== undefined) patch.bcc = cleanEmailList(args.bcc, 'bcc')
  if (args.subject !== undefined) {
    if (typeof args.subject !== 'string' || !args.subject.trim()) {
      throw new ToolArgsError(['subject 不能为空'])
    }
    patch.subject = args.subject.trim()
  }
  if (args.body_text !== undefined) {
    if (typeof args.body_text !== 'string') {
      throw new ToolArgsError(['body_text 必须为字符串'])
    }
    patch.bodyText = args.body_text
  }
  if (args.body_html !== undefined) {
    patch.bodyHtml = typeof args.body_html === 'string' ? args.body_html : undefined
  }
  if (args.in_reply_to !== undefined) {
    Object.assign(
      patch,
      await resolveReplyHeaders({ ewsClient, state, inReplyToId: args.in_reply_to, signal }),
    )
  }
  if (args.importance !== undefined) patch.importance = validateImportance(args.importance)
  if (args.categories !== undefined) patch.categories = validateCategories(args.categories)
  if (args.add_attachments !== undefined) {
    const addAtts = await prepareDraftAttachments(args.add_attachments, buildAttachmentOptions(limits))
    if (addAtts.length > 0) patch.addAttachments = addAtts
  }
  if (args.remove_attachment_ids !== undefined) {
    const removeIds = cleanAttachmentIdList(args.remove_attachment_ids, 'remove_attachment_ids')
    if (removeIds && removeIds.length > 0) patch.removeAttachmentIds = removeIds
  }

  if (Object.keys(patch).length === 0) {
    throw new ToolArgsError(['至少需要传入一个待更新的草稿字段'])
  }

  throwIfAborted(signal)
  const updated = await ewsClient.updateDraft(args.draft_id.trim(), patch, signal)
  return {
    draft_id: String(updated.draftId ?? updated.draft_id ?? args.draft_id.trim()),
    saved_time: String(updated.savedTime ?? updated.saved_time ?? new Date().toISOString()),
  }
}

export async function deleteDraft({ ewsClient, state, args = {}, signal }) {
  throwIfAborted(signal)
  assertNotLocked(state)

  if (typeof args.draft_id !== 'string' || !args.draft_id.trim()) {
    throw new ToolArgsError(['draft_id 参数必填且不能为空'])
  }

  throwIfAborted(signal)
  await ewsClient.deleteDraft(args.draft_id.trim(), signal)
  return { deleted: true }
}
