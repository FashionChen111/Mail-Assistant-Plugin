import { ERROR_CODES, ExchangeError } from '../errors.js'
import { assertFolderAllowed, normalizeFolderPath } from '../security/permissions.js'
import { unsafeFolderMessage } from './errors.js'
import { encodeFolderId } from './ids.js'

const UNSAFE_NAME_RE = /[/\\\0\x00-\x1f\x7f]/

function toSafeIntOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

function isValidFolderSegmentName(rawName) {
  if (typeof rawName !== 'string') return false
  if (UNSAFE_NAME_RE.test(rawName)) return false
  const trimmed = rawName.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return false
  return true
}

export function buildValidatedOutlookFolderTree({
  accountId,
  rootFolderId = null,
  rawFolders = [],
  specialFolderIds = {},
} = {}) {
  const boundAccountId = toSafeIntOrNull(accountId)
  if (boundAccountId === null) {
    throw new ExchangeError(ERROR_CODES.AUTH_001, '本地 Outlook 账号标识无效')
  }
  const cleanRootLocalId = toSafeIntOrNull(rootFolderId)
  const rootId = encodeFolderId(boundAccountId, cleanRootLocalId ?? 0)

  const byLocalId = new Map()
  const unsafeByLocalId = new Map()
  const parentLocalIdByLocalId = new Map()

  const markUnsafe = (localId, reason) => {
    if (!unsafeByLocalId.has(localId)) {
      unsafeByLocalId.set(localId, { localId, reason })
    }
  }

  for (const raw of Array.isArray(rawFolders) ? rawFolders : []) {
    const localId = toSafeIntOrNull(raw?.localId ?? raw?.id)
    if (localId === null) continue
    if (cleanRootLocalId !== null && localId === cleanRootLocalId) continue

    const folderAccountId = toSafeIntOrNull(raw?.accountId)
    const parentLocalId = toSafeIntOrNull(raw?.parentLocalId ?? raw?.parentId)
    parentLocalIdByLocalId.set(localId, parentLocalId)

    if (folderAccountId !== boundAccountId) {
      markUnsafe(localId, 'cross_account')
      continue
    }

    const rawName = typeof raw?.name === 'string' ? raw.name : ''
    const unreadCount = toSafeIntOrNull(raw?.unreadCount)
    const totalCount = toSafeIntOrNull(raw?.totalCount)
    byLocalId.set(localId, {
      localId,
      parentLocalId,
      rawName,
      name: rawName.trim(),
      ...(unreadCount !== null ? { unreadCount } : {}),
      ...(totalCount !== null ? { totalCount } : {}),
    })

    if (!isValidFolderSegmentName(rawName)) {
      markUnsafe(localId, 'separator_ambiguity')
    }
  }

  const resolvedPathByLocalId = new Map()

  function resolveEntry(localId, visiting = new Set()) {
    if (unsafeByLocalId.has(localId)) {
      return { unsafeReason: unsafeByLocalId.get(localId).reason }
    }
    if (resolvedPathByLocalId.has(localId)) {
      return { path: resolvedPathByLocalId.get(localId) }
    }
    const entry = byLocalId.get(localId)
    if (!entry) {
      return { unsafeReason: 'unknown_parent' }
    }
    if (visiting.has(localId)) {
      markUnsafe(localId, 'cycle')
      return { unsafeReason: 'cycle' }
    }
    visiting.add(localId)

    const isRootChild =
      entry.parentLocalId === null ||
      (cleanRootLocalId !== null && entry.parentLocalId === cleanRootLocalId)

    if (isRootChild) {
      const path = normalizeFolderPath(entry.name)
      if (!path) {
        markUnsafe(localId, 'separator_ambiguity')
        visiting.delete(localId)
        return { unsafeReason: 'separator_ambiguity' }
      }
      resolvedPathByLocalId.set(localId, path)
      visiting.delete(localId)
      return { path }
    }

    if (unsafeByLocalId.has(entry.parentLocalId)) {
      const parentReason = unsafeByLocalId.get(entry.parentLocalId).reason
      markUnsafe(localId, parentReason)
      visiting.delete(localId)
      return { unsafeReason: parentReason }
    }

    if (!byLocalId.has(entry.parentLocalId)) {
      markUnsafe(localId, 'unknown_parent')
      visiting.delete(localId)
      return { unsafeReason: 'unknown_parent' }
    }

    const parentRes = resolveEntry(entry.parentLocalId, visiting)
    visiting.delete(localId)
    if (parentRes.unsafeReason) {
      markUnsafe(localId, parentRes.unsafeReason)
      return { unsafeReason: parentRes.unsafeReason }
    }

    const fullPath = normalizeFolderPath(`${parentRes.path}/${entry.name}`)
    if (!fullPath) {
      markUnsafe(localId, 'separator_ambiguity')
      return { unsafeReason: 'separator_ambiguity' }
    }
    resolvedPathByLocalId.set(localId, fullPath)
    return { path: fullPath }
  }

  for (const localId of byLocalId.keys()) {
    resolveEntry(localId)
  }

  // Detect duplicate normalized paths (case-insensitive) and reject duplicates + their descendants.
  const groupsByLowerPath = new Map()
  for (const [localId, path] of resolvedPathByLocalId.entries()) {
    if (unsafeByLocalId.has(localId)) continue
    const lower = path.toLowerCase()
    const bucket = groupsByLowerPath.get(lower)
    if (bucket) {
      bucket.push(localId)
    } else {
      groupsByLowerPath.set(lower, [localId])
    }
  }

  const duplicateIds = new Set()
  for (const ids of groupsByLowerPath.values()) {
    if (ids.length > 1) {
      for (const id of ids) {
        duplicateIds.add(id)
        markUnsafe(id, 'duplicate_path')
      }
    }
  }

  // Propagate duplicate_path to any descendants of duplicated folders.
  if (duplicateIds.size > 0) {
    for (const localId of byLocalId.keys()) {
      if (unsafeByLocalId.has(localId)) continue
      let cur = parentLocalIdByLocalId.get(localId) ?? null
      const seen = new Set([localId])
      while (cur !== null && !seen.has(cur)) {
        seen.add(cur)
        if (duplicateIds.has(cur)) {
          markUnsafe(localId, 'duplicate_path')
          break
        }
        cur = parentLocalIdByLocalId.get(cur) ?? null
      }
    }
  }

  const safeFolders = []
  const safeByLocalId = new Map()
  const safeById = new Map()
  const unsafeById = new Map()

  for (const [localId, info] of unsafeByLocalId.entries()) {
    const id = encodeFolderId(boundAccountId, localId)
    unsafeById.set(id, { id, localId, reason: info.reason })
  }

  for (const entry of byLocalId.values()) {
    if (unsafeByLocalId.has(entry.localId)) continue
    const path = resolvedPathByLocalId.get(entry.localId)
    if (!path) continue
    const id = encodeFolderId(boundAccountId, entry.localId)
    const isRootChild =
      entry.parentLocalId === null ||
      (cleanRootLocalId !== null && entry.parentLocalId === cleanRootLocalId)
    const parentId = isRootChild
      ? rootId
      : encodeFolderId(boundAccountId, entry.parentLocalId)

    const node = {
      id,
      parentId,
      localId: entry.localId,
      parentLocalId: entry.parentLocalId,
      name: entry.name,
      path,
      folderClass: 'IPF.Note',
      isRootChild,
      ...(entry.unreadCount !== undefined ? { unreadCount: entry.unreadCount } : {}),
      ...(entry.totalCount !== undefined ? { totalCount: entry.totalCount } : {}),
    }
    safeFolders.push(node)
    safeByLocalId.set(entry.localId, node)
    safeById.set(id, node)
  }

  const cleanSpecials = {
    inbox: toSafeIntOrNull(specialFolderIds?.inbox),
    drafts: toSafeIntOrNull(specialFolderIds?.drafts),
    sentItems: toSafeIntOrNull(specialFolderIds?.sentItems),
    deletedItems: toSafeIntOrNull(specialFolderIds?.deletedItems),
    junkMail: toSafeIntOrNull(specialFolderIds?.junkMail),
    outbox: toSafeIntOrNull(specialFolderIds?.outbox),
  }

  return {
    accountId: boundAccountId,
    rootFolderId: cleanRootLocalId,
    rootId,
    safeFolders,
    safeByLocalId,
    safeById,
    unsafeByLocalId,
    unsafeById,
    parentLocalIdByLocalId,
    specialFolderIds: cleanSpecials,
  }
}

export function isDescendantFolderId(tree, candidateLocalId, ancestorLocalId) {
  const target = toSafeIntOrNull(candidateLocalId)
  const ancestor = toSafeIntOrNull(ancestorLocalId)
  if (target === null || ancestor === null) return false
  if (target === ancestor) return true
  const seen = new Set([target])
  let cur = tree?.parentLocalIdByLocalId?.get(target) ?? null
  while (cur !== null && !seen.has(cur)) {
    if (cur === ancestor) return true
    seen.add(cur)
    cur = tree?.parentLocalIdByLocalId?.get(cur) ?? null
  }
  return false
}

export function assertOutlookFolderAccess(tree, folderLocalId, access, context = {}) {
  if (access && typeof access === 'object' && access.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
      ...context,
      reason: 'emergency_lock',
    })
  }
  const localId = toSafeIntOrNull(folderLocalId)
  if (localId === null) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认邮件或目标所属文件夹，出于安全策略已拒绝访问', {
      ...context,
      reason: 'unknown_folder',
    })
  }
  const unsafe = tree?.unsafeByLocalId?.get(localId)
  if (unsafe) {
    throw new ExchangeError(ERROR_CODES.PERM_001, unsafeFolderMessage(unsafe.reason), {
      ...context,
      reason: unsafe.reason,
    })
  }
  const safe = tree?.safeByLocalId?.get(localId)
  if (!safe) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认邮件或目标所属文件夹，出于安全策略已拒绝访问', {
      ...context,
      reason: 'unknown_folder',
    })
  }
  if (access && typeof access === 'object') {
    assertFolderAllowed(safe.path, access)
  }
  return safe
}
