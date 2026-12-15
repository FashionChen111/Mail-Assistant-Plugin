import { ERROR_CODES, ExchangeError, isAbortError } from '../errors.js'
import { createEwsClient } from '../ews/connection.js'
import { createMailClient, mapMailError } from '../mail-client.js'
import {
  MAIL_SOURCES,
  getAccountAccessKey,
  getBackupSourceFingerprint,
  getPassword,
  readState,
} from '../state.js'
import { openLocalIndexStore } from './store.js'
import { syncLocalIndex } from './sync.js'

const DEFAULT_STARTUP_DELAY_MS = 15000
const DEFAULT_SYNC_INTERVAL_MS = 5 * 60 * 1000
const DEFAULT_STALE_MS = 60 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 30000

function fingerprintState(state) {
  const access = state?.access && typeof state.access === 'object' ? state.access : {}
  return JSON.stringify({
    account: getBackupSourceFingerprint(state),
    enabled: state?.localIndex?.enabled === true,
    access: {
      mode: access.mode === 'whitelist' ? 'whitelist' : 'blacklist',
      folders: Array.isArray(access.folders) ? access.folders : [],
      emergencyLock: Boolean(access.emergencyLock),
    },
  })
}

function abortError(message) {
  return new DOMException(message, 'AbortError')
}

function toDate(input) {
  const date = input instanceof Date ? new Date(input.getTime()) : new Date(input)
  return Number.isNaN(date.getTime()) ? new Date() : date
}

/**
 * Single-flight background controller for EWS incremental local-index sync.
 */
export function createLocalIndexController({
  ctx,
  config,
  statePath,
  env = process.env,
  clientFactory = createEwsClient,
  getPasswordFn = getPassword,
  platform = process.platform,
  readStateFn = readState,
  nowFn = () => new Date(),
  startupDelayMs = DEFAULT_STARTUP_DELAY_MS,
  syncIntervalMs = DEFAULT_SYNC_INTERVAL_MS,
} = {}) {
  const timeoutMs = Number.isFinite(Number(config?.requestTimeoutMs))
    ? Number(config.requestTimeoutMs)
    : DEFAULT_REQUEST_TIMEOUT_MS
  const safeIntervalMs = Number.isFinite(Number(syncIntervalMs)) && Number(syncIntervalMs) > 0
    ? Math.trunc(Number(syncIntervalMs))
    : DEFAULT_SYNC_INTERVAL_MS
  const safeStartupDelayMs = Number.isFinite(Number(startupDelayMs)) && Number(startupDelayMs) >= 0
    ? Math.trunc(Number(startupDelayMs))
    : DEFAULT_STARTUP_DELAY_MS

  let activeRun = null
  let pending = false
  let disposed = false
  let startupTimer = null
  let intervalTimer = null
  let schedulerActive = false
  let lastResult = null
  let lastAttemptMs = 0
  let sqliteAvailable = null

  const getNow = () => toDate(nowFn())
  const currentNowMs = () => getNow().getTime()

  async function probeSqlite() {
    if (sqliteAvailable !== null) return sqliteAvailable
    try {
      await import('node:sqlite')
      sqliteAvailable = true
    } catch {
      sqliteAvailable = false
    }
    return sqliteAvailable
  }

  function finishRun(run) {
    if (activeRun === run) activeRun = null
    if (pending && !disposed) {
      pending = false
      queueMicrotask(() => {
        if (!disposed) void trigger({ trigger: 'queued' })
      })
    }
  }

  async function runSync(run, triggerName, state) {
    const startedAt = run.startedAt
    const fingerprint = fingerprintState(state)
    const { abortController } = run
    let store = null
    try {
      const { client: ewsClient } = await createMailClient({
        ctx,
        env,
        state,
        timeoutMs,
        ewsClientFactory: clientFactory,
        getPasswordFn,
        platform,
      })
      if (abortController.signal.aborted) throw abortController.signal.reason ?? abortError('Local index sync aborted')
      run.phase = 'syncing'
      store = await openLocalIndexStore({ statePath, account: state.account })
      if (!store) {
        throw new ExchangeError(ERROR_CODES.PERM_001, '当前账号不支持本地索引', { reason: 'index_account_unavailable' })
      }
      const result = await syncLocalIndex({
        store,
        state,
        ewsClient,
        signal: abortController.signal,
        now: startedAt,
        checkState: async () => {
          if (disposed || abortController.signal.aborted) throw abortController.signal.reason ?? abortError('Local index sync aborted')
          const live = await readStateFn(statePath)
          if (fingerprintState(live) !== fingerprint) throw abortError('Local index state changed')
        },
        onProgress(progress) {
          run.progress = progress
        },
      })
      lastResult = {
        outcome: 'ok',
        code: null,
        message: '',
        at: startedAt.toISOString(),
        folderCount: result.folderCount,
        messageCount: result.messageCount,
      }
      return lastResult
    } catch (err) {
      if (isAbortError(err) || abortController.signal.aborted) {
        lastResult = {
          outcome: 'stopped',
          code: null,
          message: '',
          at: startedAt.toISOString(),
        }
        return lastResult
      }
      const mapped = err instanceof ExchangeError
        ? err
        : mapMailError(err, { source: MAIL_SOURCES.EWS })
      if (store) {
        try { store.setMeta('last_sync_error', String(mapped.message ?? '').slice(0, 500)) } catch {}
      }
      lastResult = {
        outcome: 'error',
        code: mapped.code || 'SYNC_ERROR',
        message: mapped.message || String(err),
        at: startedAt.toISOString(),
      }
      return lastResult
    } finally {
      try { store?.close() } catch {}
      finishRun(run)
    }
  }

  function trigger({ trigger: triggerName = 'auto' } = {}) {
    if (disposed) return { triggered: false, reason: 'disposed' }
    if (activeRun) {
      pending = true
      return { triggered: false, reason: 'already_running' }
    }
    lastAttemptMs = currentNowMs()
    const run = {
      startedAt: getNow(),
      trigger: triggerName,
      phase: 'connecting',
      abortController: new AbortController(),
      progress: null,
    }
    activeRun = run
    const promise = (async () => {
      let state
      try {
        state = await readStateFn(statePath)
      } catch (err) {
        lastResult = {
          outcome: 'error',
          code: err instanceof ExchangeError ? err.code : 'STATE_ERROR',
          message: err?.message || String(err),
          at: run.startedAt.toISOString(),
        }
        finishRun(run)
        return lastResult
      }
      if (disposed || !state.localIndex?.enabled || state.account?.source !== MAIL_SOURCES.EWS || state.access?.emergencyLock) {
        lastResult = {
          outcome: 'skipped',
          code: null,
          message: '',
          at: run.startedAt.toISOString(),
        }
        finishRun(run)
        return lastResult
      }
      return runSync(run, triggerName, state)
    })()
    run.promise = promise
    return { triggered: true, promise }
  }

  async function syncNow(options = {}) {
    const result = trigger(options)
    if (result.promise) return result.promise
    if (result.reason === 'already_running') {
      pending = false
      return activeRun?.promise ?? lastResult
    }
    return lastResult
  }

  async function triggerStale({ maxAgeMs = DEFAULT_STALE_MS } = {}) {
    if (disposed || activeRun) return { triggered: false, reason: 'busy' }
    if (lastAttemptMs > 0 && currentNowMs() - lastAttemptMs < maxAgeMs) {
      return { triggered: false, reason: 'fresh' }
    }
    let state
    try {
      state = await readStateFn(statePath)
    } catch {
      return { triggered: false, reason: 'state_error' }
    }
    if (!state.localIndex?.enabled || state.account?.source !== MAIL_SOURCES.EWS || state.access?.emergencyLock) {
      return { triggered: false, reason: 'disabled' }
    }
    return trigger({ trigger: 'auto' })
  }

  async function getSnapshot(stateOverride) {
    let state = stateOverride
    if (!state) {
      try {
        state = await readStateFn(statePath)
      } catch {
        state = null
      }
    }
    const enabled = state?.localIndex?.enabled === true
    const source = state?.account?.source || ''
    const accountKey = state ? getAccountAccessKey(state.account) : ''
    const available = await probeSqlite()
    const snapshot = {
      enabled,
      supported: source === MAIL_SOURCES.EWS && Boolean(accountKey),
      available,
      running: Boolean(activeRun),
      phase: activeRun ? (activeRun.phase || 'syncing') : (lastResult?.outcome === 'error' ? 'error' : 'idle'),
      lastSyncAt: '',
      initialSyncComplete: false,
      messageCount: 0,
      folderCount: 0,
      lastError: !available
        ? { code: 'UNAVAILABLE', message: '当前 Node.js 运行环境不支持内置 node:sqlite', at: '' }
        : (lastResult?.outcome === 'error'
          ? { code: lastResult.code, message: lastResult.message, at: lastResult.at }
          : null),
    }
    if (!available) return snapshot
    if (state && source === MAIL_SOURCES.EWS && accountKey) {
      let store = null
      try {
        store = await openLocalIndexStore({ statePath, account: state.account, create: false })
        if (store) {
          snapshot.lastSyncAt = store.getMeta('last_sync_at') || ''
          snapshot.initialSyncComplete = store.isInitialSyncComplete()
          snapshot.messageCount = store.getMessageCount()
          snapshot.folderCount = store.getFolderCount()
          if (!snapshot.lastError) {
            const storedError = store.getMeta('last_sync_error') || ''
            if (storedError) {
              snapshot.lastError = { code: 'SYNC_ERROR', message: storedError, at: snapshot.lastSyncAt || '' }
            }
          }
        }
      } catch {
        snapshot.available = false
      } finally {
        try { store?.close() } catch {}
      }
    }
    return snapshot
  }

  function clearTimers() {
    if (startupTimer) {
      clearTimeout(startupTimer)
      startupTimer = null
    }
    if (intervalTimer) {
      clearInterval(intervalTimer)
      intervalTimer = null
    }
  }

  function stop() {
    if (!activeRun) return { ok: true, stopping: false }
    activeRun.abortController.abort(abortError('Local index sync stopped'))
    return { ok: true, stopping: true }
  }

  function startScheduler() {
    if (disposed) return () => {}
    if (schedulerActive) return clearTimers
    schedulerActive = true
    startupTimer = setTimeout(() => {
      startupTimer = null
      if (!disposed) void triggerStale({ maxAgeMs: 0 })
    }, safeStartupDelayMs)
    startupTimer.unref?.()
    intervalTimer = setInterval(() => {
      if (!disposed) void triggerStale({ maxAgeMs: safeIntervalMs })
    }, safeIntervalMs)
    intervalTimer.unref?.()
    return clearTimers
  }

  function dispose() {
    disposed = true
    clearTimers()
    if (activeRun) {
      activeRun.abortController.abort(abortError('Local index controller disposed'))
    }
  }

  return {
    trigger,
    syncNow,
    triggerStale,
    getSnapshot,
    stop,
    startScheduler,
    dispose,
  }
}
