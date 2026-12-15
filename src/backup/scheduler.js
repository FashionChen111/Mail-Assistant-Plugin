import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { ERROR_CODES, ExchangeError, isAbortError } from '../errors.js'
import { createEwsClient, mapEwsError } from '../ews/connection.js'
import {
  NON_RETRYABLE_NET_REASONS,
  createMailClient,
  mapMailError,
  resolveMailClientConfig,
} from '../mail-client.js'
import { createAuditLogger } from '../security/audit.js'
import {
  MAIL_SOURCES,
  defaultBackupDir,
  getBackupSourceFingerprint,
  getPassword,
  readState,
  validateBackupDir,
} from '../state.js'
import { runLocalBackup } from './engine.js'
import { createBackupHistoryLogger } from './history.js'

const DEFAULT_STARTUP_DELAY_MS = 15000
const DEFAULT_TICK_INTERVAL_MS = 60000
const DEFAULT_MAX_EMAIL_EXPORT_BYTES = 50 * 1024 * 1024
const DEFAULT_REQUEST_TIMEOUT_MS = 30000
const RETRY_DELAY_MS = 15 * 60 * 1000
const MAX_SCHEDULED_RETRIES = 2
const MAX_FAILURE_ENTRIES = 20
const MAX_MESSAGE_LEN = 200
const MS_PER_DAY = 24 * 60 * 60 * 1000

const VALID_SCHEDULES = new Set(['off', 'every_6h', 'daily', 'weekly'])
const VALID_TRIGGERS = new Set(['manual', 'scheduled'])
const VALID_OUTCOMES = new Set(['ok', 'partial', 'stopped', 'error', 'denied'])
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

const statusPathQueues = new Map()

function enqueueStatusWrite(filePath, fn) {
  const key = resolve(filePath)
  const prev = statusPathQueues.get(key) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  const settled = next.catch(() => {})
  statusPathQueues.set(key, settled)
  settled.finally(() => {
    if (statusPathQueues.get(key) === settled) {
      statusPathQueues.delete(key)
    }
  })
  return next
}

function toValidDate(input, fallback = new Date()) {
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? new Date(fallback.getTime()) : new Date(input.getTime())
  }
  if (input !== undefined && input !== null && input !== '') {
    const parsed = new Date(input)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date(fallback.getTime())
}

function nonNegInt(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0
}

function sanitizeSingleLine(value, maxLen = MAX_MESSAGE_LEN) {
  if (value === null || value === undefined) return ''
  const collapsed = String(value).replace(/[\r\n\t]+/g, ' ').trim()
  if (!collapsed) return ''
  if (collapsed.length <= maxLen) return collapsed
  return `${collapsed.slice(0, Math.max(1, maxLen - 1))}…`
}

function sanitizeFailures(rawFailures) {
  if (!Array.isArray(rawFailures)) return []
  const out = []
  for (const item of rawFailures) {
    if (out.length >= MAX_FAILURE_ENTRIES) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    out.push({
      emailId: sanitizeSingleLine(item.emailId ?? '', 200),
      folder: sanitizeSingleLine(item.folder ?? '', 200),
      code: sanitizeSingleLine(item.code ?? 'ERROR', 64) || 'ERROR',
      message: sanitizeSingleLine(item.message ?? 'Unknown error', MAX_MESSAGE_LEN) || 'Unknown error',
    })
  }
  return out
}

function parseScheduleConfig(backupCfg) {
  const raw = backupCfg && typeof backupCfg === 'object' ? backupCfg : {}
  const schedule = VALID_SCHEDULES.has(raw.schedule) ? raw.schedule : 'off'
  const timeRaw = typeof raw.time === 'string' ? raw.time.trim() : ''
  const match = timeRaw.match(TIME_RE)
  const hours = match ? Number(match[1]) : 2
  const minutes = match ? Number(match[2]) : 0

  const dayCandidate = (typeof raw.dayOfWeek === 'number'
    || (typeof raw.dayOfWeek === 'string' && raw.dayOfWeek.trim() !== ''))
    ? Number(raw.dayOfWeek)
    : NaN
  const dayOfWeek = Number.isInteger(dayCandidate) && dayCandidate >= 0 && dayCandidate <= 6
    ? dayCandidate
    : 0

  const scheduleUpdatedAt = typeof raw.scheduleUpdatedAt === 'string' ? raw.scheduleUpdatedAt.trim().slice(0, 64) : ''
  const updatedAtMs = scheduleUpdatedAt ? Date.parse(scheduleUpdatedAt) : NaN

  return {
    schedule,
    hours,
    minutes,
    dayOfWeek,
    scheduleUpdatedAt,
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : NaN,
  }
}

function formatLocalYmd(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function formatIsoWeekSlotKey(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const isoDay = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - isoDay)
  const isoYear = d.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const weekNo = Math.ceil((((d - yearStart) / MS_PER_DAY) + 1) / 7)
  const ww = String(weekNo).padStart(2, '0')
  return `${isoYear}-W${ww}-${date.getDay()}`
}

function formatHhMm(hours, minutes) {
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

/**
 * Compute the most recent local-clock scheduled slot at or before `now`.
 */
export function computeScheduledSlot(backupCfg, now = new Date()) {
  const cfg = parseScheduleConfig(backupCfg)
  if (cfg.schedule === 'off') return null

  const ref = toValidDate(now, new Date())
  const year = ref.getFullYear()
  const month = ref.getMonth()
  const date = ref.getDate()

  if (cfg.schedule === 'every_6h') {
    const slotHour = Math.floor(ref.getHours() / 6) * 6
    const slotTime = new Date(year, month, date, slotHour, 0, 0, 0)
    const slotKey = `${formatLocalYmd(slotTime)}-H${String(slotHour).padStart(2, '0')}`
    return { slotKey, slotTime }
  }

  const hhmm = formatHhMm(cfg.hours, cfg.minutes)

  if (cfg.schedule === 'daily') {
    const todaySlot = new Date(year, month, date, cfg.hours, cfg.minutes, 0, 0)
    const slotTime = todaySlot.getTime() <= ref.getTime()
      ? todaySlot
      : new Date(year, month, date - 1, cfg.hours, cfg.minutes, 0, 0)
    return { slotKey: `${formatLocalYmd(slotTime)}@${hhmm}`, slotTime }
  }

  // weekly
  const daysSince = (ref.getDay() - cfg.dayOfWeek + 7) % 7
  const candidate = new Date(year, month, date - daysSince, cfg.hours, cfg.minutes, 0, 0)
  const slotTime = candidate.getTime() <= ref.getTime()
    ? candidate
    : new Date(year, month, date - daysSince - 7, cfg.hours, cfg.minutes, 0, 0)
  return { slotKey: `${formatIsoWeekSlotKey(slotTime)}@${hhmm}`, slotTime }
}

/**
 * Compute the next upcoming scheduled timestamp (ISO string) strictly after `now`
 * (and at or after `scheduleUpdatedAt` when configured).
 */
export function computeNextScheduledAt(backupCfg, now = new Date()) {
  const cfg = parseScheduleConfig(backupCfg)
  if (cfg.schedule === 'off') return null

  const current = toValidDate(now, new Date())
  const ref = (Number.isFinite(cfg.updatedAtMs) && cfg.updatedAtMs > current.getTime())
    ? new Date(cfg.updatedAtMs - 1)
    : current

  const year = ref.getFullYear()
  const month = ref.getMonth()
  const date = ref.getDate()

  if (cfg.schedule === 'every_6h') {
    let slotHour = Math.floor(ref.getHours() / 6) * 6 + 6
    let candidate = new Date(year, month, date, slotHour, 0, 0, 0)
    while (candidate.getTime() <= ref.getTime()) {
      slotHour += 6
      candidate = new Date(year, month, date, slotHour, 0, 0, 0)
    }
    return candidate.toISOString()
  }

  if (cfg.schedule === 'daily') {
    let dayOffset = 0
    let candidate = new Date(year, month, date, cfg.hours, cfg.minutes, 0, 0)
    while (candidate.getTime() <= ref.getTime()) {
      dayOffset += 1
      candidate = new Date(year, month, date + dayOffset, cfg.hours, cfg.minutes, 0, 0)
    }
    return candidate.toISOString()
  }

  // weekly
  const daysUntil = (cfg.dayOfWeek - ref.getDay() + 7) % 7
  let weekOffset = 0
  let candidate = new Date(year, month, date + daysUntil, cfg.hours, cfg.minutes, 0, 0)
  while (candidate.getTime() <= ref.getTime()) {
    weekOffset += 1
    candidate = new Date(year, month, date + daysUntil + weekOffset * 7, cfg.hours, cfg.minutes, 0, 0)
  }
  return candidate.toISOString()
}

export function defaultBackupStatus() {
  return {
    lastRunAt: '',
    lastTrigger: '',
    lastOutcome: '',
    lastErrorCode: null,
    lastErrorMessage: '',
    savedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    totalBytes: 0,
    backupDir: '',
    failures: [],
    lastScheduledSlot: '',
    lastScheduledUpdatedAt: '',
    retrySlot: '',
    retryUpdatedAt: '',
    retryCount: 0,
    nextRetryAt: '',
  }
}

export function normalizeBackupStatus(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const lastRunAtRaw = typeof src.lastRunAt === 'string' ? src.lastRunAt.trim().slice(0, 64) : ''
  const lastRunAt = lastRunAtRaw && Number.isFinite(Date.parse(lastRunAtRaw)) ? lastRunAtRaw : ''
  const nextRetryAtRaw = typeof src.nextRetryAt === 'string' ? src.nextRetryAt.trim().slice(0, 64) : ''
  const nextRetryAt = nextRetryAtRaw && Number.isFinite(Date.parse(nextRetryAtRaw)) ? nextRetryAtRaw : ''

  return {
    lastRunAt,
    lastTrigger: VALID_TRIGGERS.has(src.lastTrigger) ? src.lastTrigger : '',
    lastOutcome: VALID_OUTCOMES.has(src.lastOutcome) ? src.lastOutcome : '',
    lastErrorCode: typeof src.lastErrorCode === 'string' && src.lastErrorCode.trim()
      ? sanitizeSingleLine(src.lastErrorCode, 64)
      : null,
    lastErrorMessage: sanitizeSingleLine(src.lastErrorMessage ?? '', MAX_MESSAGE_LEN),
    savedCount: nonNegInt(src.savedCount),
    skippedCount: nonNegInt(src.skippedCount),
    failedCount: nonNegInt(src.failedCount),
    totalBytes: nonNegInt(src.totalBytes),
    backupDir: typeof src.backupDir === 'string' ? src.backupDir.trim().slice(0, 1024) : '',
    failures: sanitizeFailures(src.failures),
    lastScheduledSlot: typeof src.lastScheduledSlot === 'string' ? src.lastScheduledSlot.trim().slice(0, 64) : '',
    lastScheduledUpdatedAt: typeof src.lastScheduledUpdatedAt === 'string'
      ? src.lastScheduledUpdatedAt.trim().slice(0, 64)
      : '',
    retrySlot: typeof src.retrySlot === 'string' ? src.retrySlot.trim().slice(0, 64) : '',
    retryUpdatedAt: typeof src.retryUpdatedAt === 'string'
      ? src.retryUpdatedAt.trim().slice(0, 64)
      : '',
    retryCount: nonNegInt(src.retryCount),
    nextRetryAt,
  }
}

export async function readBackupStatus(statusPath) {
  let rawText = ''
  try {
    rawText = await readFile(statusPath, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return defaultBackupStatus()
    }
    throw err
  }

  try {
    const parsed = JSON.parse(rawText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultBackupStatus()
    }
    return normalizeBackupStatus(parsed)
  } catch {
    return defaultBackupStatus()
  }
}

export async function writeBackupStatus(statusPath, nextStatus) {
  const normalized = normalizeBackupStatus(nextStatus)
  await enqueueStatusWrite(statusPath, async () => {
    const dir = dirname(statusPath)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700).catch(() => {})

    const tmpPath = `${statusPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    const payload = `${JSON.stringify(normalized, null, 2)}\n`
    try {
      await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
      await chmod(tmpPath, 0o600)
      await rename(tmpPath, statusPath)
      await chmod(statusPath, 0o600)
    } catch (err) {
      await unlink(tmpPath).catch(() => {})
      throw err
    }
  })
  return normalizeBackupStatus(normalized)
}

function buildLastRunSummary(status) {
  if (!status.lastRunAt && !status.lastOutcome) {
    return null
  }
  return {
    ...status,
    failures: status.failures.map((f) => ({ ...f })),
  }
}

function resolveDelayMs(value, fallback, min = 0) {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(min, Math.trunc(n)) : fallback
}

function slotMatchesRecorded(recordedSlot, recordedUpdatedAt, slotKey, scheduleUpdatedAt, updatedAtMs, lastRunMs) {
  if (!recordedSlot) return false
  if (recordedUpdatedAt && scheduleUpdatedAt && recordedUpdatedAt !== scheduleUpdatedAt) {
    return false
  }
  if (!recordedUpdatedAt && Number.isFinite(updatedAtMs) && Number.isFinite(lastRunMs) && updatedAtMs > lastRunMs) {
    return false
  }
  if (recordedSlot === slotKey) {
    return true
  }
  // Backward compatibility with status files written before daily/weekly slot keys included @HH:MM.
  if (!recordedUpdatedAt && !recordedSlot.includes('@') && slotKey.startsWith(`${recordedSlot}@`)) {
    return true
  }
  return false
}

/**
 * Create a single-flight local backup controller and in-process scheduler.
 */
export function createBackupController({
  ctx,
  config,
  statePath,
  statusPath = join(dirname(statePath), 'backup-status.json'),
  auditPath = join(dirname(statePath), 'audit.jsonl'),
  backupHistoryPath = join(dirname(statusPath), 'backup-history.jsonl'),
  env = process.env,
  clientFactory = createEwsClient,
  outlookClientFactory,
  outlookNewClientFactory,
  platform = process.platform,
  readStateFn = readState,
  getPasswordFn = getPassword,
  nowFn = () => new Date(),
  startupDelayMs = DEFAULT_STARTUP_DELAY_MS,
  tickIntervalMs = DEFAULT_TICK_INTERVAL_MS,
} = {}) {
  const resolvedMaxEmailExportBytes = Number.isFinite(Number(config?.maxEmailExportBytes))
    ? Number(config.maxEmailExportBytes)
    : DEFAULT_MAX_EMAIL_EXPORT_BYTES
  const resolvedTimeoutMs = Number.isFinite(Number(config?.requestTimeoutMs))
    ? Number(config.requestTimeoutMs)
    : DEFAULT_REQUEST_TIMEOUT_MS
  const safeStartupDelayMs = resolveDelayMs(startupDelayMs, DEFAULT_STARTUP_DELAY_MS, 0)
  const safeTickIntervalMs = resolveDelayMs(tickIntervalMs, DEFAULT_TICK_INTERVAL_MS, 1)

  const auditLogger = createAuditLogger(auditPath)
  const resolvedBackupHistoryPath = backupHistoryPath || join(dirname(statusPath), 'backup-history.jsonl')
  const backupHistoryLogger = createBackupHistoryLogger(resolvedBackupHistoryPath, { auditPath })

  let activeRun = null
  let tickInFlight = null
  let disposed = false
  let startupTimer = null
  let intervalTimer = null
  let schedulerActive = false

  function getNow() {
    return toValidDate(nowFn(), new Date())
  }

  async function safeReadStateForSnapshot() {
    try {
      return await readStateFn(statePath)
    } catch {
      return null
    }
  }

  const safeGetPassword = async (targetCtx, targetEnv) => {
    try {
      return await getPasswordFn(targetCtx, targetEnv)
    } catch {
      return undefined
    }
  }

  function launchRun({
    trigger,
    slotKey = '',
    scheduleUpdatedAt = '',
    scheduleUpdatedAtMs = NaN,
    backupDir,
    range,
    state,
    resolvedConfig,
    startDate,
  }) {
    const abortController = new AbortController()
    const expectedSourceFingerprint = getBackupSourceFingerprint(state)
    const runState = {
      trigger,
      startedAt: startDate.toISOString(),
      startMs: startDate.getTime(),
      abortController,
      phase: 'scanning',
      currentFolder: '',
      processedCount: 0,
      savedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      totalBytes: 0,
      foldersScanned: 0,
      stopping: false,
      source: resolvedConfig.source,
      sourceFingerprint: expectedSourceFingerprint,
    }
    activeRun = runState

    const runPromise = (async () => {
      let lastOutcome = 'error'
      let lastErrorCode = null
      let lastErrorMessage = ''
      let lastErrorReason = ''
      let failures = []
      let auditOutcome = 'error'
      let auditCode = null

      try {
        const { client: mailClient } = await createMailClient({
          ctx,
          env,
          state,
          submittedPassword: resolvedConfig.password,
          timeoutMs: resolvedTimeoutMs,
          ewsClientFactory: clientFactory,
          outlookClientFactory,
          outlookNewClientFactory,
          getPasswordFn: safeGetPassword,
          platform,
        })

        const result = await runLocalBackup({
          ewsClient: mailClient,
          readLiveState: () => readStateFn(statePath),
          expectedSourceFingerprint,
          limits: { maxEmailExportBytes: resolvedMaxEmailExportBytes },
          backupDir,
          range,
          signal: abortController.signal,
          now: startDate,
          onProgress(evt) {
            if (activeRun !== runState || !evt || typeof evt !== 'object') return
            runState.phase = runState.stopping ? 'stopping' : String(evt.phase || 'scanning')
            runState.currentFolder = String(evt.currentFolder || '')
            runState.processedCount = nonNegInt(evt.processedCount)
            runState.savedCount = nonNegInt(evt.savedCount)
            runState.skippedCount = nonNegInt(evt.skippedCount)
            runState.failedCount = nonNegInt(evt.failedCount)
            runState.totalBytes = nonNegInt(evt.totalBytes)
            runState.foldersScanned = nonNegInt(evt.foldersScanned)
          },
        })

        lastOutcome = result?.outcome === 'partial' ? 'partial' : 'ok'
        runState.savedCount = nonNegInt(result?.savedCount)
        runState.skippedCount = nonNegInt(result?.skippedCount)
        runState.failedCount = nonNegInt(result?.failedCount)
        runState.totalBytes = nonNegInt(result?.totalBytes)
        runState.foldersScanned = nonNegInt(result?.foldersScanned)
        runState.processedCount = runState.savedCount + runState.skippedCount + runState.failedCount
        failures = sanitizeFailures(result?.failures)
        auditOutcome = 'ok'
        auditCode = lastOutcome === 'partial' ? 'PARTIAL' : null
      } catch (err) {
        if (isAbortError(err) || abortController.signal.aborted) {
          lastOutcome = 'stopped'
          lastErrorCode = null
          lastErrorMessage = ''
          lastErrorReason = ''
          auditOutcome = 'error'
          auditCode = 'ABORTED'
        } else {
          const mapped = mapMailError(err, { source: resolvedConfig.source })
          lastErrorCode = typeof mapped?.code === 'string' && mapped.code.trim()
            ? mapped.code.trim().slice(0, 64)
            : 'INTERNAL_ERROR'
          lastErrorReason = typeof mapped?.details?.reason === 'string' ? mapped.details.reason : ''
          lastOutcome = lastErrorCode === ERROR_CODES.PERM_001 ? 'denied' : 'error'
          lastErrorMessage = sanitizeSingleLine(mapped?.message || err?.message || '本地备份失败')
          auditOutcome = lastErrorCode === ERROR_CODES.PERM_001 ? 'denied' : 'error'
          auditCode = lastErrorCode
        }
      } finally {
        const finishDate = getNow()
        const elapsedMs = Math.max(0, finishDate.getTime() - runState.startMs)
        try {
          const prev = await readBackupStatus(statusPath)
          const prevLastRunMs = prev.lastRunAt ? Date.parse(prev.lastRunAt) : NaN
          const nextStatus = {
            lastRunAt: finishDate.toISOString(),
            lastTrigger: trigger,
            lastOutcome,
            lastErrorCode,
            lastErrorMessage,
            savedCount: runState.savedCount,
            skippedCount: runState.skippedCount,
            failedCount: runState.failedCount,
            totalBytes: runState.totalBytes,
            backupDir,
            failures,
            lastScheduledSlot: prev.lastScheduledSlot,
            lastScheduledUpdatedAt: prev.lastScheduledUpdatedAt,
            retrySlot: prev.retrySlot,
            retryUpdatedAt: prev.retryUpdatedAt,
            retryCount: prev.retryCount,
            nextRetryAt: prev.nextRetryAt,
          }

          if (trigger === 'scheduled' && slotKey) {
            if (lastOutcome === 'ok' || lastOutcome === 'partial' || lastOutcome === 'stopped') {
              nextStatus.lastScheduledSlot = slotKey
              nextStatus.lastScheduledUpdatedAt = scheduleUpdatedAt
              nextStatus.retrySlot = ''
              nextStatus.retryUpdatedAt = ''
              nextStatus.retryCount = 0
              nextStatus.nextRetryAt = ''
            } else if (lastErrorCode === ERROR_CODES.NET_001 && !NON_RETRYABLE_NET_REASONS.has(lastErrorReason)) {
              const prevRetries = slotMatchesRecorded(
                prev.retrySlot,
                prev.retryUpdatedAt,
                slotKey,
                scheduleUpdatedAt,
                scheduleUpdatedAtMs,
                prevLastRunMs,
              )
                ? prev.retryCount
                : 0
              if (prevRetries < MAX_SCHEDULED_RETRIES) {
                nextStatus.retrySlot = slotKey
                nextStatus.retryUpdatedAt = scheduleUpdatedAt
                nextStatus.retryCount = prevRetries + 1
                nextStatus.nextRetryAt = new Date(finishDate.getTime() + RETRY_DELAY_MS).toISOString()
              } else {
                nextStatus.lastScheduledSlot = slotKey
                nextStatus.lastScheduledUpdatedAt = scheduleUpdatedAt
                nextStatus.retrySlot = slotKey
                nextStatus.retryUpdatedAt = scheduleUpdatedAt
                nextStatus.retryCount = prevRetries
                nextStatus.nextRetryAt = ''
              }
            } else {
              nextStatus.lastScheduledSlot = slotKey
              nextStatus.lastScheduledUpdatedAt = scheduleUpdatedAt
              nextStatus.retrySlot = ''
              nextStatus.retryUpdatedAt = ''
              nextStatus.retryCount = 0
              nextStatus.nextRetryAt = ''
            }
          }

          await writeBackupStatus(statusPath, nextStatus)
        } catch {
          // Keep mutex release guaranteed even if status file write fails.
        }

        try {
          await auditLogger.log({
            ts: finishDate.toISOString(),
            action: 'local_backup',
            folder: null,
            emailId: null,
            outcome: auditOutcome,
            code: auditCode,
            count: runState.savedCount,
            elapsedMs,
          })
        } catch {
          // Keep background runner resilient on audit write errors.
        }

        try {
          await backupHistoryLogger.log({
            ts: finishDate.toISOString(),
            startedAt: runState.startedAt,
            elapsedMs,
            trigger,
            outcome: lastOutcome,
            errorCode: lastErrorCode,
            errorMessage: lastErrorMessage,
            range,
            backupDir,
            savedCount: runState.savedCount,
            skippedCount: runState.skippedCount,
            failedCount: runState.failedCount,
            totalBytes: runState.totalBytes,
            foldersScanned: runState.foldersScanned,
            failures,
          })
        } catch {
          // Keep background runner resilient on backup history write errors.
        }

        if (activeRun === runState) {
          activeRun = null
        }
      }

      return { lastOutcome }
    })()

    return runPromise
  }

  function clearTimers() {
    if (startupTimer !== null) {
      clearTimeout(startupTimer)
      startupTimer = null
    }
    if (intervalTimer !== null) {
      clearInterval(intervalTimer)
      intervalTimer = null
    }
    schedulerActive = false
  }

  async function tickScheduled() {
    if (disposed) {
      return { triggered: false, reason: 'disposed' }
    }
    if (activeRun || tickInFlight) {
      return { triggered: false, reason: 'already_running' }
    }

    const runPromise = (async () => {
      const now = getNow()
      const nowMs = now.getTime()

      let state
      try {
        state = await readStateFn(statePath)
      } catch (err) {
        return { triggered: false, reason: err?.code || 'state_error' }
      }

      if (state.access?.emergencyLock === true) {
        return { triggered: false, reason: 'emergency_lock' }
      }
      if (state.account?.source === MAIL_SOURCES.OUTLOOK_NEW) {
        return { triggered: false, reason: 'new_outlook_unsupported' }
      }

      const backupCfg = state.backup
      if (!backupCfg || backupCfg.schedule === 'off') {
        return { triggered: false, reason: 'schedule_off' }
      }

      const parsedCfg = parseScheduleConfig(backupCfg)
      const slot = computeScheduledSlot(backupCfg, now)
      if (!slot) {
        return { triggered: false, reason: 'schedule_off' }
      }

      if (Number.isFinite(parsedCfg.updatedAtMs) && slot.slotTime.getTime() < parsedCfg.updatedAtMs) {
        return { triggered: false, reason: 'before_schedule_update' }
      }

      let resolvedConfig
      try {
        resolvedConfig = await resolveMailClientConfig({
          ctx,
          env,
          account: state.account,
          getPasswordFn: safeGetPassword,
          platform,
        })
      } catch (err) {
        const reason = err?.details?.reason
        if (reason === 'unsupported_platform' || reason === 'invalid_source') {
          return { triggered: false, reason }
        }
        if (err?.code === ERROR_CODES.AUTH_001) {
          return { triggered: false, reason: reason || 'missing_credentials' }
        }
        return { triggered: false, reason: reason || err?.code || 'missing_credentials' }
      }

      let backupDir
      try {
        backupDir = validateBackupDir(backupCfg.dir || defaultBackupDir())
      } catch {
        return { triggered: false, reason: 'invalid_backup_dir' }
      }

      const status = await readBackupStatus(statusPath)
      const lastRunMs = status.lastRunAt ? Date.parse(status.lastRunAt) : NaN
      if (
        slotMatchesRecorded(
          status.lastScheduledSlot,
          status.lastScheduledUpdatedAt,
          slot.slotKey,
          parsedCfg.scheduleUpdatedAt,
          parsedCfg.updatedAtMs,
          lastRunMs,
        )
      ) {
        return { triggered: false, reason: 'already_ran_slot' }
      }

      if (
        slotMatchesRecorded(
          status.retrySlot,
          status.retryUpdatedAt,
          slot.slotKey,
          parsedCfg.scheduleUpdatedAt,
          parsedCfg.updatedAtMs,
          lastRunMs,
        ) &&
        status.nextRetryAt
      ) {
        const retryAtMs = Date.parse(status.nextRetryAt)
        if (Number.isFinite(retryAtMs) && nowMs < retryAtMs) {
          return { triggered: false, reason: 'retry_backoff' }
        }
      }

      if (disposed) {
        return { triggered: false, reason: 'disposed' }
      }
      if (activeRun) {
        return { triggered: false, reason: 'already_running' }
      }

      await launchRun({
        trigger: 'scheduled',
        slotKey: slot.slotKey,
        scheduleUpdatedAt: parsedCfg.scheduleUpdatedAt,
        scheduleUpdatedAtMs: parsedCfg.updatedAtMs,
        backupDir,
        range: backupCfg.range || 'all',
        state,
        resolvedConfig,
        startDate: now,
      })

      return { triggered: true }
    })()

    tickInFlight = runPromise
    try {
      return await runPromise
    } finally {
      if (tickInFlight === runPromise) {
        tickInFlight = null
      }
    }
  }

  return {
    async getSnapshot() {
      const runAtStart = activeRun
      let [status, state] = await Promise.all([
        readBackupStatus(statusPath),
        safeReadStateForSnapshot(),
      ])
      if (runAtStart && activeRun !== runAtStart) {
        status = await readBackupStatus(statusPath)
      }
      const now = getNow()
      const nextScheduledAt = state ? computeNextScheduledAt(state.backup, now) : null
      const lastRun = buildLastRunSummary(status)

      if (activeRun) {
        return {
          running: true,
          trigger: activeRun.trigger,
          phase: activeRun.phase,
          currentFolder: activeRun.currentFolder,
          processedCount: activeRun.processedCount,
          savedCount: activeRun.savedCount,
          skippedCount: activeRun.skippedCount,
          failedCount: activeRun.failedCount,
          startedAt: activeRun.startedAt,
          lastRun,
          nextScheduledAt,
        }
      }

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
        lastRun,
        nextScheduledAt,
      }
    },

    async startManual() {
      if (disposed) {
        return {
          accepted: false,
          statusCode: 409,
          error: 'CONTROLLER_DISPOSED',
          message: '本地备份控制器已停止',
        }
      }
      if (activeRun) {
        return {
          accepted: false,
          statusCode: 409,
          error: 'BACKUP_IN_PROGRESS',
          message: '本地备份正在进行中，请稍候',
        }
      }

      let state
      try {
        state = await readStateFn(statePath)
      } catch (err) {
        if (err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001) {
          return { accepted: false, statusCode: 403, error: err.code, message: err.message }
        }
        if (err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details?.backupDir !== undefined) {
          return { accepted: false, statusCode: 400, error: err.code, message: err.message }
        }
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        return { accepted: false, statusCode: 400, error: mapped.code, message: mapped.message }
      }

      if (state.access?.emergencyLock === true) {
        return {
          accepted: false,
          statusCode: 403,
          error: ERROR_CODES.PERM_001,
          message: '邮箱访问已处于紧急锁定状态，已拒绝启动本地备份',
        }
      }
      if (state.account?.source === MAIL_SOURCES.OUTLOOK_NEW) {
        return {
          accepted: false,
          statusCode: 400,
          error: ERROR_CODES.NET_001,
          message: '新 Outlook 模式仅支持本地只读浏览，不支持 .eml 本地备份（本地缓存不含原始 MIME 内容）',
          details: { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'new_outlook_backup_unsupported' },
        }
      }

      let resolvedConfig
      try {
        resolvedConfig = await resolveMailClientConfig({
          ctx,
          env,
          account: state.account,
          getPasswordFn: safeGetPassword,
          platform,
          missingPasswordMessage: '未配置 Exchange 密码，请先保存密码或设置 DSH_EXCHANGE_PASSWORD',
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        const statusCode = mapped.code === ERROR_CODES.AUTH_001
          ? 401
          : mapped.code === ERROR_CODES.PERM_001
            ? 403
            : 400
        return {
          accepted: false,
          statusCode,
          error: mapped.code,
          message: mapped.message,
          details: mapped.details,
        }
      }

      let backupDir
      try {
        backupDir = validateBackupDir(state.backup?.dir || defaultBackupDir())
      } catch (err) {
        return {
          accepted: false,
          statusCode: 400,
          error: ERROR_CODES.NET_001,
          message: err?.message || '本地备份目录无效',
        }
      }

      if (disposed) {
        return {
          accepted: false,
          statusCode: 409,
          error: 'CONTROLLER_DISPOSED',
          message: '本地备份控制器已停止',
        }
      }
      if (activeRun) {
        return {
          accepted: false,
          statusCode: 409,
          error: 'BACKUP_IN_PROGRESS',
          message: '本地备份正在进行中，请稍候',
        }
      }

      const startDate = getNow()
      launchRun({
        trigger: 'manual',
        backupDir,
        range: state.backup?.range || 'all',
        state,
        resolvedConfig,
        startDate,
      })

      return { accepted: true, statusCode: 202 }
    },

    stop() {
      if (!activeRun) {
        return { ok: true, stopping: false }
      }
      activeRun.stopping = true
      activeRun.phase = 'stopping'
      activeRun.abortController.abort(new DOMException('Backup stopped by user', 'AbortError'))
      return { ok: true, stopping: true }
    },

    tickScheduled,

    startScheduler() {
      if (disposed) return () => {}
      if (schedulerActive) return clearTimers

      schedulerActive = true
      startupTimer = setTimeout(() => {
        startupTimer = null
        if (!disposed) {
          void tickScheduled()
        }
      }, safeStartupDelayMs)
      startupTimer.unref?.()

      intervalTimer = setInterval(() => {
        if (!disposed) {
          void tickScheduled()
        }
      }, safeTickIntervalMs)
      intervalTimer.unref?.()

      return clearTimers
    },

    dispose() {
      disposed = true
      clearTimers()
      if (activeRun) {
        activeRun.stopping = true
        activeRun.phase = 'stopping'
        activeRun.abortController.abort(new DOMException('Backup controller disposed', 'AbortError'))
      }
    },
  }
}
