import { join } from 'node:path'
import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { buildReadableEmlFilename, sanitizeFolderSegments, writeBufferAtomic0600 } from '../ews/export.js'
import { fetchMailFolders } from '../ews/folders.js'
import { isFolderAllowed } from '../security/permissions.js'
import { getBackupSourceFingerprint, validateBackupDir } from '../state.js'
import { loadBackupIndex, normalizeInternetMessageId } from './index-store.js'

const DEFAULT_MAX_EMAIL_EXPORT_BYTES = 50 * 1024 * 1024
const DEFAULT_PAGE_SIZE = 100
const MAX_FAILURE_ENTRIES = 20
const MAX_FAILURE_MESSAGE_LEN = 200
const MS_PER_DAY = 24 * 60 * 60 * 1000
const RANGE_DAYS = Object.freeze({
  '90d': 90,
  '365d': 365,
})

function resolveByteLimit(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function formatMonthSubdir(receivedTime) {
  if (receivedTime === undefined || receivedTime === null || receivedTime === '') {
    return 'undated'
  }
  const parsed = receivedTime instanceof Date ? receivedTime : new Date(receivedTime)
  if (Number.isNaN(parsed.getTime())) {
    return 'undated'
  }
  return parsed.toISOString().slice(0, 7)
}

function sanitizeFailureMessage(err) {
  const raw = typeof err?.message === 'string' && err.message.trim()
    ? err.message
    : String(err ?? 'Unknown error')
  const collapsed = raw.replace(/[\r\n\t]+/g, ' ').trim()
  if (!collapsed) return 'Unknown error'
  if (collapsed.length <= MAX_FAILURE_MESSAGE_LEN) return collapsed
  return `${collapsed.slice(0, MAX_FAILURE_MESSAGE_LEN - 1)}…`
}

function isFatalBackupError(err, signal) {
  if (isAbortError(err) || signal?.aborted) return true
  const code = err?.code
  if (code === ERROR_CODES.AUTH_001 || code === ERROR_CODES.PERM_001) return true
  const reason = err?.details?.reason
  return reason === 'invalid_source' || reason === 'unsupported_platform' || reason === 'source_changed'
}

async function assertLiveAccessPermitted(readLiveState, signal, expectedSourceFingerprint = null) {
  throwIfAborted(signal)
  if (typeof readLiveState !== 'function') {
    throw new ExchangeError(ERROR_CODES.PERM_001, '缺少实时权限读取函数，已拒绝执行本地备份', {
      reason: 'missing_policy',
    })
  }
  const liveState = await readLiveState()
  if (!liveState || typeof liveState !== 'object' || !liveState.access || typeof liveState.access !== 'object') {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法读取有效的权限策略，已拒绝执行本地备份', {
      reason: 'missing_policy',
    })
  }
  if (liveState.access.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，已中止本地备份', {
      reason: 'emergency_lock',
    })
  }
  const liveFingerprint = getBackupSourceFingerprint(liveState)
  if (expectedSourceFingerprint !== null && liveFingerprint !== expectedSourceFingerprint) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '检测到邮箱来源或账号配置已变更，已中止当前备份任务，请在新配置下重新备份', {
      reason: 'source_changed',
    })
  }
  return liveState
}

async function backupSingleItem({
  item,
  folderPath,
  safeFolderSegments,
  resolvedBackupDir,
  index,
  ewsClient,
  readLiveState,
  expectedSourceFingerprint = null,
  maxExportBytes,
  signal,
  onDownloading,
}) {
  const emailId = String(item?.id ?? '').trim()
  const itemMessageId = typeof item?.internetMessageId === 'string' ? item.internetMessageId.trim() : ''
  if (!emailId) {
    throw new ExchangeError(ERROR_CODES.EMAIL_001, '邮件条目缺少有效的 emailId')
  }

  if (await index.hasBackedUpFile(emailId, itemMessageId)) {
    return { status: 'skipped', bytes: 0 }
  }

  // Re-check live emergencyLock, active source/account identity, and folder ACL before downloading unindexed MIME.
  const liveState = await assertLiveAccessPermitted(readLiveState, signal, expectedSourceFingerprint)
  if (!isFolderAllowed(folderPath, liveState.access).allowed) {
    return { status: 'revoked', bytes: 0 }
  }

  const declaredSize = Number(item?.size ?? 0)
  if (Number.isFinite(declaredSize) && declaredSize > maxExportBytes) {
    throw new ExchangeError(
      ERROR_CODES.ATT_001,
      `邮件大小 (${declaredSize} 字节) 超过备份导出上限 (${maxExportBytes} 字节)`,
      { email_id: emailId, size: declaredSize, limit_bytes: maxExportBytes },
    )
  }

  onDownloading?.()
  const mimeRes = await ewsClient.getItemMime(emailId, signal)
  throwIfAborted(signal)

  const mimeBuffer = Buffer.isBuffer(mimeRes?.mimeBuffer)
    ? mimeRes.mimeBuffer
    : Buffer.from(mimeRes?.mimeBuffer ?? '')

  if (mimeBuffer.byteLength === 0) {
    throw new ExchangeError(ERROR_CODES.EMAIL_001, '邮件不包含可导出的原始 MIME 内容', {
      email_id: emailId,
    })
  }
  if (mimeBuffer.byteLength > maxExportBytes) {
    throw new ExchangeError(
      ERROR_CODES.ATT_001,
      `邮件实际大小 (${mimeBuffer.byteLength} 字节) 超过备份导出上限 (${maxExportBytes} 字节)`,
      { email_id: emailId, size: mimeBuffer.byteLength, limit_bytes: maxExportBytes },
    )
  }

  const subject = String(mimeRes?.subject || item?.subject || '')
  const receivedTime = mimeRes?.receivedTime || item?.receivedTime
  const resolvedMessageId = normalizeInternetMessageId(mimeRes?.internetMessageId || itemMessageId)
  const hashSeed = resolvedMessageId || emailId
  const monthSubdir = formatMonthSubdir(receivedTime)
  const fileName = buildReadableEmlFilename({
    subject,
    receivedTime,
    hashSeed,
    includeHash: true,
  })
  const relSegments = [...safeFolderSegments, monthSubdir, fileName]
  const relativePath = relSegments.join('/')
  const targetPath = join(resolvedBackupDir, ...relSegments)

  await writeBufferAtomic0600(targetPath, mimeBuffer)
  await index.append({
    emailId,
    internetMessageId: resolvedMessageId,
    relativePath,
    size: mimeBuffer.byteLength,
    receivedTime: typeof receivedTime === 'string'
      ? receivedTime
      : (receivedTime instanceof Date && !Number.isNaN(receivedTime.getTime()) ? receivedTime.toISOString() : ''),
    backedUpAt: new Date().toISOString(),
  })

  return { status: 'saved', bytes: mimeBuffer.byteLength }
}

/**
 * Convert backup lookback range ('90d' | '365d' | 'all') to an ISO lower-bound timestamp.
 */
export function rangeToSinceIso(range = 'all', now = new Date()) {
  const days = Object.hasOwn(RANGE_DAYS, range) ? RANGE_DAYS[range] : 0
  if (!days) return undefined
  const baseDate = now instanceof Date ? now : new Date(now)
  const baseMs = Number.isNaN(baseDate.getTime()) ? Date.now() : baseDate.getTime()
  return new Date(baseMs - days * MS_PER_DAY).toISOString()
}

/**
 * Run a retention-only local `.eml` backup across all Exchange folders permitted by `state.access`.
 */
export async function runLocalBackup({
  ewsClient,
  readLiveState,
  expectedSourceFingerprint = null,
  limits,
  backupDir,
  range = 'all',
  pageSize = DEFAULT_PAGE_SIZE,
  signal,
  now = new Date(),
  onProgress,
} = {}) {
  throwIfAborted(signal)
  if (
    !ewsClient ||
    typeof ewsClient.findFolders !== 'function' ||
    typeof ewsClient.listFolderItemsPage !== 'function' ||
    typeof ewsClient.getItemMime !== 'function'
  ) {
    throw new ExchangeError(ERROR_CODES.NET_001, '邮箱客户端不可用，无法执行本地备份')
  }

  const resolvedBackupDir = validateBackupDir(backupDir)
  let liveState = await assertLiveAccessPermitted(readLiveState, signal, expectedSourceFingerprint)
  const lockedSourceFingerprint = expectedSourceFingerprint ?? getBackupSourceFingerprint(liveState)

  const index = await loadBackupIndex(resolvedBackupDir)
  const sinceIso = rangeToSinceIso(range, now)
  const maxExportBytes = resolveByteLimit(limits?.maxEmailExportBytes, DEFAULT_MAX_EMAIL_EXPORT_BYTES)
  const safePageSize = Number.isFinite(Number(pageSize)) && Number(pageSize) >= 1
    ? Math.min(500, Math.trunc(Number(pageSize)))
    : DEFAULT_PAGE_SIZE

  let savedCount = 0
  let skippedCount = 0
  let failedCount = 0
  let totalBytes = 0
  let foldersScanned = 0
  const failures = []

  const emitProgress = (phase, currentFolder = '') => {
    if (typeof onProgress !== 'function') return
    onProgress({
      phase,
      currentFolder,
      processedCount: savedCount + skippedCount + failedCount,
      savedCount,
      skippedCount,
      failedCount,
      totalBytes,
      foldersScanned,
    })
  }

  const recordFailure = (emailId, folderPath, err) => {
    failedCount += 1
    if (failures.length < MAX_FAILURE_ENTRIES) {
      failures.push({
        emailId: String(emailId ?? '').slice(0, 200),
        folder: String(folderPath ?? '').slice(0, 200),
        code: typeof err?.code === 'string' && err.code.trim() ? err.code.trim().slice(0, 64) : 'ERROR',
        message: sanitizeFailureMessage(err),
      })
    }
  }

  emitProgress('scanning', '')
  throwIfAborted(signal)
  const folders = await fetchMailFolders(ewsClient, signal)

  for (const folder of folders) {
    liveState = await assertLiveAccessPermitted(readLiveState, signal, lockedSourceFingerprint)
    if (!isFolderAllowed(folder.path, liveState.access).allowed) {
      continue
    }

    foldersScanned += 1
    emitProgress('scanning', folder.path)

    const folderSegments = sanitizeFolderSegments(folder.path)
    const safeFolderSegments = folderSegments.length > 0 ? folderSegments : ['folder']

    let offset = 0
    while (true) {
      if (offset > 0) {
        liveState = await assertLiveAccessPermitted(readLiveState, signal, lockedSourceFingerprint)
        if (!isFolderAllowed(folder.path, liveState.access).allowed) {
          break
        }
      }

      let page
      try {
        page = await ewsClient.listFolderItemsPage(
          folder.id,
          { offset, pageSize: safePageSize, sinceIso },
          signal,
        )
      } catch (err) {
        if (isAbortError(err)) throw err
        throwIfAborted(signal)
        if (err?.code === ERROR_CODES.EMAIL_001) {
          recordFailure('', folder.path, err)
          emitProgress('scanning', folder.path)
          break
        }
        throw err
      }

      const items = Array.isArray(page?.items) ? page.items : []
      let folderAccessRevoked = false

      for (const item of items) {
        throwIfAborted(signal)
        const emailId = String(item?.id ?? '').trim()

        try {
          const outcome = await backupSingleItem({
            item,
            folderPath: folder.path,
            safeFolderSegments,
            resolvedBackupDir,
            index,
            ewsClient,
            readLiveState,
            expectedSourceFingerprint: lockedSourceFingerprint,
            maxExportBytes,
            signal,
            onDownloading: () => emitProgress('downloading', folder.path),
          })

          if (outcome.status === 'revoked') {
            folderAccessRevoked = true
            break
          }
          if (outcome.status === 'skipped') {
            skippedCount += 1
            emitProgress('scanning', folder.path)
            continue
          }

          savedCount += 1
          totalBytes += outcome.bytes
          emitProgress('downloading', folder.path)
        } catch (err) {
          if (isAbortError(err)) throw err
          throwIfAborted(signal)
          if (isFatalBackupError(err, signal)) {
            throw err
          }
          recordFailure(emailId, folder.path, err)
          emitProgress('downloading', folder.path)
        }
      }

      if (folderAccessRevoked) {
        break
      }

      const candidateNext = Number(page?.nextOffset)
      const nextOffset = Number.isFinite(candidateNext) && candidateNext > offset
        ? candidateNext
        : offset + items.length

      if (!page?.moreAvailable || items.length === 0 || nextOffset <= offset) {
        break
      }
      offset = nextOffset
    }
  }

  throwIfAborted(signal)
  emitProgress('done', '')
  return {
    outcome: failedCount > 0 ? 'partial' : 'ok',
    savedCount,
    skippedCount,
    failedCount,
    totalBytes,
    foldersScanned,
    failures,
  }
}
