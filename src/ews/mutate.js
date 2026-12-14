import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ERROR_CODES, ExchangeError, throwIfAborted } from '../errors.js'
import { assertFolderAllowed } from '../security/permissions.js'
import { fetchMailFolders, folderMapById, resolveFolder } from './folders.js'

const VALID_IMPORTANCE_VALUES = new Set(['low', 'normal', 'high'])
const MAX_CATEGORIES = 25
const MAX_CATEGORY_LEN = 64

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

  if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }
  if (typeof args.target_folder !== 'string' || !args.target_folder.trim()) {
    throw new ToolArgsError(['target_folder 参数必填且不能为空'])
  }

  // Target folder checked BEFORE any EWS call.
  const normalizedTarget = assertFolderAllowed(args.target_folder, state.access)

  const [rawItem, folders] = await Promise.all([
    ewsClient.getItem(args.email_id.trim(), signal),
    fetchMailFolders(ewsClient, signal),
  ])

  const sourceFolder = folderMapById(folders).get(String(rawItem.parentFolderId ?? ''))
  if (!sourceFolder) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认源邮件所在文件夹，已拒绝移动', {
      email_id: args.email_id.trim(),
    })
  }
  assertFolderAllowed(sourceFolder.path, state.access)

  const targetEntry = resolveFolder({ folders, targetPath: normalizedTarget })
  throwIfAborted(signal)
  await ewsClient.moveItem(args.email_id.trim(), targetEntry.id, signal)
  return { moved: true }
}

export async function markEmail({ ewsClient, state, args = {}, signal }) {
  throwIfAborted(signal)

  if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }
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

  const [rawItem, folders] = await Promise.all([
    ewsClient.getItem(args.email_id.trim(), signal),
    fetchMailFolders(ewsClient, signal),
  ])
  const folderEntry = folderMapById(folders).get(String(rawItem.parentFolderId ?? ''))
  if (!folderEntry) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认邮件所在文件夹，已拒绝标记', {
      email_id: args.email_id.trim(),
    })
  }
  assertFolderAllowed(folderEntry.path, state.access)

  throwIfAborted(signal)
  await ewsClient.markItem(
    args.email_id.trim(),
    {
      ...(hasRead ? { isRead: args.is_read } : {}),
      ...(hasFlagged ? { isFlagged: args.is_flagged } : {}),
      ...(hasCategories ? { categories } : {}),
      ...(hasImportance ? { importance } : {}),
    },
    signal,
  )
  return { updated: true }
}

export async function deleteEmail({ ewsClient, state, args = {}, signal }) {
  throwIfAborted(signal)

  if (typeof args.email_id !== 'string' || !args.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }

  // Hard security invariant: permanent deletion is ALWAYS denied before any EWS call.
  if (args.permanent === true) {
    throw new ExchangeError(
      ERROR_CODES.PERM_001,
      '不允许永久删除邮件，仅支持移至「已删除项目」以保留可恢复性',
      { email_id: args.email_id.trim(), permanent: true },
    )
  }

  if (state.access.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权删除邮件', {
      reason: 'emergency_lock',
    })
  }

  const [rawItem, folders] = await Promise.all([
    ewsClient.getItem(args.email_id.trim(), signal),
    fetchMailFolders(ewsClient, signal),
  ])
  const folderEntry = folderMapById(folders).get(String(rawItem.parentFolderId ?? ''))
  if (!folderEntry) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认邮件所在文件夹，已拒绝删除', {
      email_id: args.email_id.trim(),
    })
  }
  assertFolderAllowed(folderEntry.path, state.access)

  throwIfAborted(signal)
  await ewsClient.deleteItem(args.email_id.trim(), signal)
  return { deleted: true }
}
