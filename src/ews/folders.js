import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ERROR_CODES, ExchangeError, throwIfAborted } from '../errors.js'
import { assertFolderAllowed, isFolderAllowed, normalizeFolderPath } from '../security/permissions.js'

const INVALID_FOLDER_NAME_RE = /[/\\\0\x00-\x1f\x7f]/
const MAX_FOLDER_NAME_LEN = 128

const NON_MAIL_CLASS_PREFIXES = [
  'IPF.Appointment',
  'IPF.Contact',
  'IPF.Task',
  'IPF.Journal',
  'IPF.StickyNote',
  'IPF.Configuration',
  'IPF.Files',
]

export function isMailFolder(raw) {
  const cls = typeof raw?.folderClass === 'string' ? raw.folderClass.trim() : ''
  if (!cls) return true
  if (cls === 'IPF.Note' || cls.startsWith('IPF.Note.')) return true
  for (const prefix of NON_MAIL_CLASS_PREFIXES) {
    if (cls === prefix || cls.startsWith(`${prefix}.`)) return false
  }
  return false
}

export function buildFolderTree(rawResult) {
  const rootId = rawResult && !Array.isArray(rawResult) ? String(rawResult.rootId ?? '') : ''
  const rawList = Array.isArray(rawResult) ? rawResult : (rawResult?.folders ?? [])

  const byId = new Map()
  for (const raw of rawList) {
    if (!raw?.id || !raw?.name) continue
    byId.set(String(raw.id), {
      id: String(raw.id),
      parentId: String(raw.parentId ?? ''),
      name: String(raw.name).trim(),
      folderClass: String(raw.folderClass ?? ''),
      isRootChild: Boolean(raw.isRootChild),
      unreadCount: Number.isFinite(Number(raw.unreadCount)) && Number(raw.unreadCount) >= 0
        ? Math.trunc(Number(raw.unreadCount))
        : undefined,
      totalCount: Number.isFinite(Number(raw.totalCount)) && Number(raw.totalCount) >= 0
        ? Math.trunc(Number(raw.totalCount))
        : undefined,
    })
  }

  const pathCache = new Map()
  function computePath(id, visiting = new Set()) {
    if (pathCache.has(id)) return pathCache.get(id)
    const entry = byId.get(id)
    if (!entry) return ''
    if (visiting.has(id)) return entry.name
    visiting.add(id)

    let path = entry.name
    if (!entry.isRootChild && entry.parentId && entry.parentId !== rootId && byId.has(entry.parentId)) {
      const parentPath = computePath(entry.parentId, visiting)
      if (parentPath) {
        path = `${parentPath}/${entry.name}`
      }
    }
    const normalized = normalizeFolderPath(path)
    pathCache.set(id, normalized)
    return normalized
  }

  const result = []
  for (const entry of byId.values()) {
    if (!isMailFolder(entry)) continue
    const path = computePath(entry.id)
    if (!path) continue
    result.push({
      id: entry.id,
      parentId: entry.parentId,
      name: entry.name,
      path,
      ...(entry.unreadCount !== undefined ? { unreadCount: entry.unreadCount } : {}),
      ...(entry.totalCount !== undefined ? { totalCount: entry.totalCount } : {}),
    })
  }
  return result
}

export function folderMapById(folders) {
  const map = new Map()
  for (const f of folders) {
    map.set(f.id, f)
  }
  return map
}

export async function fetchMailFolders(ewsClient, signal, opts) {
  throwIfAborted(signal)
  const raw = opts ? await ewsClient.findFolders(signal, opts) : await ewsClient.findFolders(signal)
  return buildFolderTree(raw)
}

export async function listFolders({ ewsClient, state, readableOnly = false, includeCounts = false, signal }) {
  throwIfAborted(signal)
  const tree = await fetchMailFolders(ewsClient, signal, includeCounts ? { includeCounts: true } : undefined)
  const folders = []
  for (const f of tree) {
    const readable = isFolderAllowed(f.path, state.access).allowed
    if (readableOnly && !readable) continue
    const item = {
      path: f.path,
      name: f.name,
      readable,
    }
    if (includeCounts && readable) {
      item.unread_count = typeof f.unreadCount === 'number' ? f.unreadCount : 0
      item.total_count = typeof f.totalCount === 'number' ? f.totalCount : 0
    }
    folders.push(item)
  }
  return { folders }
}

function validateNewFolderName(rawName) {
  if (typeof rawName !== 'string') {
    throw new ToolArgsError(['folder_name 参数必填且必须为字符串'])
  }
  if (INVALID_FOLDER_NAME_RE.test(rawName)) {
    throw new ToolArgsError(['folder_name 不能包含路径分隔符（/、\\）或控制字符'])
  }
  const trimmed = rawName.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    throw new ToolArgsError(['folder_name 不能为空，且不能为 "." 或 ".."'])
  }
  if (trimmed.length > MAX_FOLDER_NAME_LEN) {
    throw new ToolArgsError([`folder_name 长度不能超过 ${MAX_FOLDER_NAME_LEN} 个字符`])
  }
  return trimmed
}

export async function createFolder({ ewsClient, state, args = {}, signal }) {
  throwIfAborted(signal)

  if (state.access.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权创建文件夹', {
      reason: 'emergency_lock',
    })
  }
  if (typeof args.parent_folder !== 'string' || !args.parent_folder.trim()) {
    throw new ToolArgsError(['parent_folder 参数必填且不能为空'])
  }
  const cleanName = validateNewFolderName(args.folder_name)

  const normalizedParent = assertFolderAllowed(args.parent_folder, state.access)
  const newPath = normalizeFolderPath(`${normalizedParent}/${cleanName}`)
  if (!newPath) {
    throw new ToolArgsError(['无效的目标文件夹路径'])
  }
  if (state.access.mode === 'blacklist' && !isFolderAllowed(newPath, state.access).allowed) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '目标子文件夹路径命中黑名单策略，已拒绝创建', {
      folder: newPath,
    })
  }

  const folders = await fetchMailFolders(ewsClient, signal)
  const parentEntry = resolveFolder({ folders, targetPath: normalizedParent })
  const newLower = newPath.toLowerCase()
  if (folders.some((f) => f.path.toLowerCase() === newLower)) {
    throw new ExchangeError(ERROR_CODES.EMAIL_001, `文件夹「${newPath}」已存在`, {
      folder: newPath,
    })
  }

  throwIfAborted(signal)
  await ewsClient.createFolder(parentEntry.id, cleanName, signal)

  const readable = isFolderAllowed(newPath, state.access).allowed
  return {
    path: newPath,
    name: cleanName,
    readable,
    ...(readable
      ? {}
      : {
          authorization_hint: '当前为白名单模式（子目录不自动继承权限），如需读写该新建文件夹，请在 Mail Assistant 设置页勾选授权并保存。',
        }),
  }
}

function findCandidatePaths(folders, targetPath) {
  const lower = targetPath.toLowerCase()
  const lastSeg = lower.split('/').pop() || lower
  const scored = []
  for (const f of folders) {
    const pLower = f.path.toLowerCase()
    const nLower = f.name.toLowerCase()
    let score = 0
    if (pLower === lower) score = 100
    else if (nLower === lastSeg) score = 80
    else if (pLower.includes(lower) || lower.includes(pLower)) score = 60
    else if (pLower.includes(lastSeg) || nLower.includes(lastSeg)) score = 40
    if (score > 0) scored.push({ path: f.path, score })
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  return scored.slice(0, 5).map((s) => s.path)
}

export function resolveFolder({ folders, targetPath }) {
  const normalized = normalizeFolderPath(targetPath)
  if (!normalized) {
    throw new ExchangeError(ERROR_CODES.EMAIL_001, '文件夹路径不能为空', { folder: String(targetPath ?? ''), candidates: [] })
  }
  const exact = folders.filter((f) => f.path === normalized)
  if (exact.length === 1) {
    return exact[0]
  }
  if (exact.length > 1) {
    throw new ExchangeError(ERROR_CODES.PERM_001, `文件夹路径存在歧义，匹配到 ${exact.length} 个同名目录`, {
      folder: normalized,
      candidates: exact.map((f) => f.path),
    })
  }

  // Case-insensitive exact fallback if unique
  const lower = normalized.toLowerCase()
  const ciExact = folders.filter((f) => f.path.toLowerCase() === lower)
  if (ciExact.length === 1) {
    return ciExact[0]
  }
  if (ciExact.length > 1) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '文件夹路径存在大小写歧义', {
      folder: normalized,
      candidates: ciExact.map((f) => f.path),
    })
  }

  const candidates = findCandidatePaths(folders, normalized)
  throw new ExchangeError(ERROR_CODES.EMAIL_001, `未找到文件夹「${normalized}」`, {
    folder: normalized,
    candidates,
  })
}
