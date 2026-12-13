import { randomBytes } from 'node:crypto'
import { appendFile, chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export const MAX_BACKUP_HISTORY_ENTRIES = 200
const DEFAULT_COMPACT_EXTRA = 50
const MAX_MESSAGE_LEN = 200
const MAX_DIR_LEN = 1024
const MAX_FAILURE_ENTRIES = 20
const VALID_TRIGGERS = new Set(['manual', 'scheduled', ''])
const VALID_OUTCOMES = new Set(['ok', 'partial', 'stopped', 'error', 'denied'])
const VALID_RANGES = new Set(['all', '90d', '365d', ''])

// Shared per-path write queue so logger instances (scheduler + routes) serialize cleanly.
const pathQueues = new Map()

function enqueuePathWrite(filePath, fn) {
  const key = resolve(filePath)
  const prev = pathQueues.get(key) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  const settled = next.catch(() => {})
  pathQueues.set(key, settled)
  settled.finally(() => {
    if (pathQueues.get(key) === settled) {
      pathQueues.delete(key)
    }
  })
  return next
}

function cleanSingleLine(value, maxLen = MAX_MESSAGE_LEN) {
  if (value === null || value === undefined) return ''
  const text = String(value).replace(/[\r\n\t]+/g, ' ').trim()
  if (!text) return ''
  if (text.length <= maxLen) return text
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`
}

function nonNegInt(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.trunc(n)
}

function isValidIsoTimestamp(ts) {
  return typeof ts === 'string' && ts.length > 0 && Number.isFinite(Date.parse(ts))
}

function parseEpoch(ts) {
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? ms : 0
}

function sanitizeFailures(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (out.length >= MAX_FAILURE_ENTRIES) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    out.push({
      emailId: cleanSingleLine(item.emailId ?? '', 200),
      folder: cleanSingleLine(item.folder ?? '', 200),
      code: cleanSingleLine(item.code ?? 'INTERNAL_ERROR', 64) || 'INTERNAL_ERROR',
      message: cleanSingleLine(item.message ?? '', MAX_MESSAGE_LEN),
    })
  }
  return out
}

export function formatBackupHistoryRecord(entry = {}) {
  const src = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {}
  const ts = isValidIsoTimestamp(src.ts) ? src.ts.trim() : new Date().toISOString()
  const startedAtRaw = typeof src.startedAt === 'string' ? src.startedAt.trim().slice(0, 64) : ''
  const startedAt = isValidIsoTimestamp(startedAtRaw) ? startedAtRaw : ''
  const trigger = VALID_TRIGGERS.has(src.trigger) ? src.trigger : ''
  const outcome = VALID_OUTCOMES.has(src.outcome) ? src.outcome : 'error'
  const errorCodeClean = cleanSingleLine(src.errorCode, 64)
  const range = VALID_RANGES.has(src.range) ? src.range : ''
  const backupDir = typeof src.backupDir === 'string' ? src.backupDir.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_DIR_LEN) : ''

  return {
    id: typeof src.id === 'string' && src.id.trim()
      ? src.id.trim().slice(0, 128)
      : `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`,
    ts,
    startedAt,
    elapsedMs: Number.isFinite(Number(src.elapsedMs)) ? Math.max(0, Math.round(Number(src.elapsedMs))) : 0,
    trigger,
    outcome,
    errorCode: errorCodeClean || null,
    errorMessage: cleanSingleLine(src.errorMessage ?? '', MAX_MESSAGE_LEN),
    range,
    backupDir,
    savedCount: nonNegInt(src.savedCount),
    skippedCount: nonNegInt(src.skippedCount),
    failedCount: nonNegInt(src.failedCount),
    totalBytes: nonNegInt(src.totalBytes),
    foldersScanned: nonNegInt(src.foldersScanned),
    failures: sanitizeFailures(src.failures),
    source: src.source === 'audit' ? 'audit' : 'backup',
  }
}

async function ensureParentDir(filePath) {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => {})
}

async function atomicWriteFile0600(filePath, content) {
  await ensureParentDir(filePath)
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmpPath, 0o600).catch(() => {})
    await rename(tmpPath, filePath)
    await chmod(filePath, 0o600).catch(() => {})
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

function parseJsonlSafe(raw) {
  const rows = []
  if (!raw) return rows
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        rows.push(parsed)
      }
    } catch {
      // Skip truncated/corrupt JSONL lines gracefully.
    }
  }
  return rows
}

async function readTextIfExists(filePath) {
  if (!filePath) return ''
  try {
    return await readFile(filePath, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return ''
    throw err
  }
}

function mapAuditOutcome(row) {
  if (row.outcome === 'denied') return 'denied'
  if (row.code === 'ABORTED') return 'stopped'
  if (row.code === 'PARTIAL') return 'partial'
  if (row.outcome === 'ok') return 'ok'
  return 'error'
}

function buildSearchHaystack(rec) {
  const parts = [
    rec.backupDir,
    rec.range,
    rec.trigger,
    rec.outcome,
    rec.errorCode,
    rec.errorMessage,
  ]
  if (Array.isArray(rec.failures)) {
    for (const f of rec.failures) {
      if (f?.folder) parts.push(f.folder)
      if (f?.code) parts.push(f.code)
      if (f?.message) parts.push(f.message)
    }
  }
  return parts.filter(Boolean).join(' ').toLowerCase()
}

export function createBackupHistoryLogger(
  backupHistoryPath,
  {
    auditPath = null,
    maxEntries = MAX_BACKUP_HISTORY_ENTRIES,
    compactThreshold = maxEntries + DEFAULT_COMPACT_EXTRA,
  } = {},
) {
  const effectiveMax = Math.max(1, Math.trunc(Number(maxEntries) || MAX_BACKUP_HISTORY_ENTRIES))
  const effectiveThreshold = Math.max(
    effectiveMax + 1,
    Math.trunc(Number(compactThreshold) || effectiveMax + DEFAULT_COMPACT_EXTRA),
  )
  let writesSinceCompactCheck = 0

  async function maybeCompact() {
    const raw = await readTextIfExists(backupHistoryPath)
    const rows = parseJsonlSafe(raw)
    let clearedAt = null
    const records = []
    for (const row of rows) {
      if (row._meta === 'cleared' && isValidIsoTimestamp(row.clearedAt)) {
        if (!clearedAt || parseEpoch(row.clearedAt) > parseEpoch(clearedAt)) {
          clearedAt = row.clearedAt
        }
        records.length = 0
      } else if (isValidIsoTimestamp(row.ts) && VALID_OUTCOMES.has(row.outcome)) {
        records.push(row)
      }
    }
    if (records.length < effectiveThreshold) return
    const kept = records.slice(-effectiveMax)
    const lines = []
    if (clearedAt) {
      lines.push(JSON.stringify({ _meta: 'cleared', clearedAt }))
    }
    for (const r of kept) {
      lines.push(JSON.stringify(r))
    }
    await atomicWriteFile0600(backupHistoryPath, `${lines.join('\n')}\n`)
  }

  return {
    path: backupHistoryPath,
    async log(entry) {
      const formatted = formatBackupHistoryRecord(entry)
      await enqueuePathWrite(backupHistoryPath, async () => {
        await ensureParentDir(backupHistoryPath)
        await appendFile(backupHistoryPath, `${JSON.stringify(formatted)}\n`, { encoding: 'utf8', mode: 0o600 })
        await chmod(backupHistoryPath, 0o600).catch(() => {})
        writesSinceCompactCheck += 1
        if (writesSinceCompactCheck >= Math.min(20, effectiveThreshold - effectiveMax)) {
          writesSinceCompactCheck = 0
          await maybeCompact()
        }
      })
      return formatted
    },
    async clear(nowIso) {
      const explicitNow = isValidIsoTimestamp(nowIso) ? nowIso : null
      let clearedAt = explicitNow ?? ''
      await enqueuePathWrite(backupHistoryPath, async () => {
        if (explicitNow) {
          clearedAt = explicitNow
        } else {
          let maxEpoch = Date.now()
          const [prevHistoryRaw, auditRaw] = await Promise.all([
            readTextIfExists(backupHistoryPath),
            readTextIfExists(auditPath),
          ])
          for (const row of parseJsonlSafe(prevHistoryRaw)) {
            if (row._meta === 'cleared' && isValidIsoTimestamp(row.clearedAt)) {
              const ep = parseEpoch(row.clearedAt)
              if (ep > maxEpoch) maxEpoch = ep
            } else if (isValidIsoTimestamp(row.ts)) {
              const ep = parseEpoch(row.ts)
              if (ep > maxEpoch) maxEpoch = ep
            }
          }
          for (const row of parseJsonlSafe(auditRaw)) {
            if (row.action === 'local_backup' && isValidIsoTimestamp(row.ts)) {
              const ep = parseEpoch(row.ts)
              if (ep > maxEpoch) maxEpoch = ep
            }
          }
          clearedAt = new Date(maxEpoch).toISOString()
        }
        writesSinceCompactCheck = 0
        await atomicWriteFile0600(backupHistoryPath, `${JSON.stringify({ _meta: 'cleared', clearedAt })}\n`)
      })
      return { clearedAt }
    },
  }
}

export async function readBackupHistory({
  backupHistoryPath,
  auditPath,
  limit = 50,
  offset = 0,
  filter = 'all',
  q = '',
  maxEntries = MAX_BACKUP_HISTORY_ENTRIES,
} = {}) {
  const effectiveMax = Math.max(1, Math.trunc(Number(maxEntries) || MAX_BACKUP_HISTORY_ENTRIES))
  const [historyRaw, auditRaw] = await Promise.all([
    readTextIfExists(backupHistoryPath),
    readTextIfExists(auditPath),
  ])

  let clearedAt = null
  const visibleHistory = []
  for (const row of parseJsonlSafe(historyRaw)) {
    if (row._meta === 'cleared' && isValidIsoTimestamp(row.clearedAt)) {
      if (!clearedAt || parseEpoch(row.clearedAt) > parseEpoch(clearedAt)) {
        clearedAt = row.clearedAt
      }
      visibleHistory.length = 0
    } else if (isValidIsoTimestamp(row.ts) && VALID_OUTCOMES.has(row.outcome)) {
      visibleHistory.push(formatBackupHistoryRecord({ ...row, source: 'backup' }))
    }
  }

  const clearedEpoch = clearedAt ? parseEpoch(clearedAt) : null
  const seenTs = new Set(visibleHistory.map((r) => r.ts))
  const merged = [...visibleHistory]

  let auditRowIdx = 0
  for (const row of parseJsonlSafe(auditRaw)) {
    auditRowIdx += 1
    if (row.action !== 'local_backup' || !isValidIsoTimestamp(row.ts)) continue
    const ts = row.ts.trim()
    if (clearedEpoch !== null && parseEpoch(ts) <= clearedEpoch) continue
    if (seenTs.has(ts)) continue
    seenTs.add(ts)
    merged.push(
      formatBackupHistoryRecord({
        id: `audit-backup-${ts}-${auditRowIdx}`,
        ts,
        startedAt: '',
        elapsedMs: row.elapsedMs,
        trigger: '',
        outcome: mapAuditOutcome(row),
        errorCode: row.code ?? null,
        errorMessage: '',
        range: '',
        backupDir: '',
        savedCount: row.count ?? 0,
        skippedCount: 0,
        failedCount: 0,
        totalBytes: 0,
        foldersScanned: 0,
        failures: [],
        source: 'audit',
      }),
    )
  }

  const indexed = merged.map((item, idx) => ({ item, idx, epoch: parseEpoch(item.ts) }))
  indexed.sort((a, b) => {
    if (b.epoch !== a.epoch) return b.epoch - a.epoch
    return b.idx - a.idx
  })
  const allItems = indexed.slice(0, effectiveMax).map((x) => x.item)

  const stats = {
    totalRuns: allItems.length,
    totalSaved: 0,
    totalBytes: 0,
    issueRuns: 0,
    manualRuns: 0,
    scheduledRuns: 0,
  }
  for (const item of allItems) {
    stats.totalSaved += item.savedCount
    stats.totalBytes += item.totalBytes
    if (item.outcome === 'partial' || item.outcome === 'error' || item.outcome === 'denied') {
      stats.issueRuns += 1
    }
    if (item.trigger === 'manual') stats.manualRuns += 1
    else if (item.trigger === 'scheduled') stats.scheduledRuns += 1
  }

  const normFilter = String(filter || 'all').trim().toLowerCase()
  const needle = String(q || '').trim().toLowerCase()

  const filtered = allItems.filter((item) => {
    if (normFilter && normFilter !== 'all') {
      if (normFilter === 'manual') {
        if (item.trigger !== 'manual') return false
      } else if (normFilter === 'scheduled') {
        if (item.trigger !== 'scheduled') return false
      } else if (normFilter === 'ok') {
        if (item.outcome !== 'ok') return false
      } else if (normFilter === 'partial') {
        if (item.outcome !== 'partial') return false
      } else if (normFilter === 'failed') {
        if (item.outcome !== 'error' && item.outcome !== 'denied' && item.outcome !== 'stopped') return false
      }
    }
    if (needle && !buildSearchHaystack(item).includes(needle)) {
      return false
    }
    return true
  })

  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)))
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
  const page = filtered.slice(safeOffset, safeOffset + safeLimit)

  return {
    items: page,
    total: filtered.length,
    unfilteredTotal: allItems.length,
    hasMore: safeOffset + page.length < filtered.length,
    stats,
  }
}
