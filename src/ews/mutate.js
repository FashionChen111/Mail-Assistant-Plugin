import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { assertFolderAllowed } from '../security/permissions.js'
import { fetchMailFolders, folderMapById, resolveFolder } from './folders.js'

export const MAX_BATCH_EMAIL_IDS = 50
const VALID_IMPORTANCE_VALUES = new Set(['low', 'normal', 'high'])
const MAX_CATEGORIES = 25
const MAX_CATEGORY_LEN = 64

export function resolveTargetEmailIds(args = {}) {
  const hasSingle = args.email_id !== undefined
  const hasBatch = args.email_ids !== undefined
  if (hasSingle && hasBatch) {
    throw new ToolArgsError(['email_id 和 email_ids 不能同时传入，请二选一'])
  }
  if (!hasSingle && !hasBatch) {
    throw new ToolArgsError(['email_id 和 email_ids 必须提供其中之一'])
  }
  if (hasSingle) {
    if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
      throw new ToolArgsError(['email_id 参数必填且不能为空'])
    }
    return { isBatch: false, ids: [args.email_id.trim()] }
  }
  if (!Array.isArray(args.email_ids)) {
    throw new ToolArgsError(['email_ids 必须为字符串数组'])
  }
  if (args.email_ids.length === 0) {
    throw new ToolArgsError(['email_ids 不能为空数组'])
  }
  if (args.email_ids.length > MAX_BATCH_EMAIL_IDS) {
    throw new ToolArgsError([`单次批量操作最多支持 ${MAX_BATCH_EMAIL_IDS} 封邮件`])
  }
  const ids = []
  const seen = new Set()
  for (const raw of args.email_ids) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new ToolArgsError(['email_ids 中的每个邮件 ID 都必须为非空字符串'])
    }
    const clean = raw.trim()
    if (!seen.has(clean)) {
      seen.add(clean)
      ids.push(clean)
    }
  }
  return { isBatch: true, ids }
}

async function resolveVerifiedSourceFolder({ ewsClient, folders, byId, state, emailId, actionLabel, signal }) {
  const rawItem = await ewsClient.getItem(emailId, signal)
  const sourceFolder = byId.get(String(rawItem.parentFolderId ?? ''))
  if (!sourceFolder) {
    throw new ExchangeError(ERROR_CODES.PERM_001, `无法确认源邮件所在文件夹，已拒绝${actionLabel}`, {
      email_id: emailId,
    })
  }
  assertFolderAllowed(sourceFolder.path, state.access)
  return { rawItem, sourceFolder, folders }
}

async function runBatchEmailOps({ ids, ewsClient, folders, state, actionLabel, opFn, signal }) {
  const byId = folderMapById(folders)
  const succeededIds = []
  const failed = []

  for (const id of ids) {
    throwIfAborted(signal)
    try {
      await resolveVerifiedSourceFolder({ ewsClient, folders, byId, state, emailId: id, actionLabel, signal })
      throwIfAborted(signal)
      await opFn(id)
      succeededIds.push(id)
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err
      failed.push({
        email_id: id,
        code: err instanceof ExchangeError ? err.code : ERROR_CODES.NET_001,
        message: err?.message || String(err),
      })
    }
  }

  return {
    allSucceeded: failed.length === 0 && succeededIds.length > 0,
    count: succeededIds.length,
    succeeded_ids: succeededIds,
    failed,
  }
}

export function validateImportance(val) {
  if (typeof val !== 'string') {
    throw new ToolArgsError(['importance 必须为 low、normal 或 high'])
  }
  const clean = val.trim().toLowerCase()
  if (!VALID_IMPORTANCE_VALUES.has(clean)) {
    throw new ToolArgsError(['importance 必须为 low、normal 或 high'])
  }
  return clean
}

export function validateCategories(val) {
  if (!Array.isArray(val)) {
    throw new ToolArgsError(['categories 必须为字符串数组'])
  }
  const out = []
  const seen = new Set()
  for (const item of val) {
    if (typeof item !== 'string') {
      throw new ToolArgsError(['categories 中的每一项都必须为字符串'])
    }
    if (/[\x00-\x1f\x7f]/.test(item)) {
      throw new ToolArgsError(['categories 名称不能包含控制字符'])
    }
    const clean = item.trim()
    if (!clean) continue
    if (clean.length > MAX_CATEGORY_LEN) {
      throw new ToolArgsError([`单个 category 名称长度不能超过 ${MAX_CATEGORY_LEN} 个字符`])
    }
    if (!seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  if (out.length > MAX_CATEGORIES) {
    throw new ToolArgsError([`单次最多设置 ${MAX_CATEGORIES} 个分类标签`])
  }
  return out
}

export async function moveEmail({ ewsClient, state, args = {}, signal }) {
  throwIfAborted(signal)

  const target = resolveTargetEmailIds(args)
  if (typeof args.target_folder !== 'string' || !args.target_folder.trim()) {
    throw new ToolArgsError(['target_folder 参数必填且不能为空'])
  }

  // Target folder checked BEFORE any EWS call.
  const normalizedTarget = assertFolderAllowed(args.target_folder, state.access)

  if (!target.isBatch) {
    const emailId = target.ids[0]
    const [rawItem, folders] = await Promise.all([
      ewsClient.getItem(emailId, signal),
      fetchMailFolders(ewsClient, signal),
    ])
    const sourceFolder = folderMapById(folders).get(String(rawItem.parentFolderId ?? ''))
    if (!sourceFolder) {
      throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认源邮件所在文件夹，已拒绝移动', {
        email_id: emailId,
      })
    }
    assertFolderAllowed(sourceFolder.path, state.access)
    const targetEntry = resolveFolder({ folders, targetPath: normalizedTarget })
    throwIfAborted(signal)
    await ewsClient.moveItem(emailId, targetEntry.id, signal)
    return { moved: true }
  }

  const folders = await fetchMailFolders(ewsClient, signal)
  const targetEntry = resolveFolder({ folders, targetPath: normalizedTarget })
  const batch = await runBatchEmailOps({
    ids: target.ids,
    ewsClient,
    folders,
    state,
    actionLabel: '移动',
    opFn: (id) => ewsClient.moveItem(id, targetEntry.id, signal),
    signal,
  })
  return {
    moved: batch.allSucceeded,
    count: batch.count,
    succeeded_ids: batch.succeeded_ids,
    failed: batch.failed,
  }
}

export async function markEmail({ ewsClient, state, args = {}, signal }) {
  throwIfAborted(signal)

  const target = resolveTargetEmailIds(args)
  const hasRead = typeof args.is_read === 'boolean'
  const hasFlagged = typeof args.is_flagged === 'boolean'
  const hasCategories = args.categories !== undefined
  const hasImportance = args.importance !== undefined
  if (!hasRead && !hasFlagged && !hasCategories && !hasImportance) {
    throw new ToolArgsError(['至少需要提供 is_read、is_flagged、categories 或 importance 中的一项'])
  }
  const categories = hasCategories ? validateCategories(args.categories) : undefined
  const importance = hasImportance ? validateImportance(args.importance) : undefined
  if (state.access.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权标记邮件', {
      reason: 'emergency_lock',
    })
  }

  const markPatch = {
    ...(hasRead ? { isRead: args.is_read } : {}),
    ...(hasFlagged ? { isFlagged: args.is_flagged } : {}),
    ...(hasCategories ? { categories } : {}),
    ...(hasImportance ? { importance } : {}),
  }

  if (!target.isBatch) {
    const emailId = target.ids[0]
    const [rawItem, folders] = await Promise.all([
      ewsClient.getItem(emailId, signal),
      fetchMailFolders(ewsClient, signal),
    ])
    const folderEntry = folderMapById(folders).get(String(rawItem.parentFolderId ?? ''))
    if (!folderEntry) {
      throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认邮件所在文件夹，已拒绝标记', {
        email_id: emailId,
      })
    }
    assertFolderAllowed(folderEntry.path, state.access)
    throwIfAborted(signal)
    await ewsClient.markItem(emailId, markPatch, signal)
    return { updated: true }
  }

  const folders = await fetchMailFolders(ewsClient, signal)
  const batch = await runBatchEmailOps({
    ids: target.ids,
    ewsClient,
    folders,
    state,
    actionLabel: '标记',
    opFn: (id) => ewsClient.markItem(id, markPatch, signal),
    signal,
  })
  return {
    updated: batch.allSucceeded,
    count: batch.count,
    succeeded_ids: batch.succeeded_ids,
    failed: batch.failed,
  }
}

export async function deleteEmail({ ewsClient, state, args = {}, signal }) {
  throwIfAborted(signal)

  // Hard security invariant: permanent deletion is ALWAYS denied before any EWS call.
  if (args.permanent === true) {
    throw new ExchangeError(
      ERROR_CODES.PERM_001,
      '不允许永久删除邮件，仅支持移至「已删除项目」以保留可恢复性',
      {
        ...(typeof args.email_id === 'string' && args.email_id.trim() ? { email_id: args.email_id.trim() } : {}),
        permanent: true,
      },
    )
  }

  const target = resolveTargetEmailIds(args)

  if (state.access.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权删除邮件', {
      reason: 'emergency_lock',
    })
  }

  if (!target.isBatch) {
    const emailId = target.ids[0]
    const [rawItem, folders] = await Promise.all([
      ewsClient.getItem(emailId, signal),
      fetchMailFolders(ewsClient, signal),
    ])
    const folderEntry = folderMapById(folders).get(String(rawItem.parentFolderId ?? ''))
    if (!folderEntry) {
      throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认邮件所在文件夹，已拒绝删除', {
        email_id: emailId,
      })
    }
    assertFolderAllowed(folderEntry.path, state.access)
    throwIfAborted(signal)
    await ewsClient.deleteItem(emailId, signal)
    return { deleted: true }
  }

  const folders = await fetchMailFolders(ewsClient, signal)
  const batch = await runBatchEmailOps({
    ids: target.ids,
    ewsClient,
    folders,
    state,
    actionLabel: '删除',
    opFn: (id) => ewsClient.deleteItem(id, signal),
    signal,
  })
  return {
    deleted: batch.allSucceeded,
    count: batch.count,
    succeeded_ids: batch.succeeded_ids,
    failed: batch.failed,
  }
}
