import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { ROUTE_PATHS } from '../../src/routes.js'
import { readState, writeState } from '../../src/state.js'
import {
  computeNextScheduledAt,
  computeScheduledSlot,
  createBackupController,
  readBackupStatus,
  writeBackupStatus,
} from '../../src/backup/scheduler.js'
import { createBackupHistoryLogger, readBackupHistory } from '../../src/backup/history.js'

function localDate(year, month, day, hour = 0, minute = 0, second = 0) {
  return new Date(year, month - 1, day, hour, minute, second, 0)
}

function makeFakeBackupEws({ pagesByFolder = {}, mimesById = {}, onFindFolders, onGetItemMime } = {}) {
  const calls = {
    findFolders: 0,
    listFolderItemsPage: 0,
    getItemMime: [],
  }
  return {
    calls,
    async findFolders(signal) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      calls.findFolders += 1
      if (onFindFolders) await onFindFolders(signal)
      return {
        rootId: 'root-1',
        folders: [
          { id: 'f-inbox', parentId: 'root-1', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
        ],
      }
    },
    async listFolderItemsPage(folderId, opts = {}, signal) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      calls.listFolderItemsPage += 1
      const pages = pagesByFolder[folderId] ?? []
      const match = pages.find((p) => p.offset === Number(opts.offset ?? 0))
      if (!match) return { items: [], moreAvailable: false, nextOffset: Number(opts.offset ?? 0), totalCount: 0 }
      if (match.error) throw match.error
      return {
        items: match.items ?? [],
        moreAvailable: Boolean(match.moreAvailable),
        nextOffset: match.nextOffset ?? (Number(opts.offset ?? 0) + (match.items?.length ?? 0)),
        totalCount: match.totalCount ?? (match.items?.length ?? 0),
      }
    },
    async getItemMime(emailId, signal) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      calls.getItemMime.push(emailId)
      if (onGetItemMime) return onGetItemMime(emailId, signal)
      const entry = mimesById[emailId]
      if (!entry) throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found', { email_id: emailId })
      if (entry instanceof Error) throw entry
      if (typeof entry === 'function') return entry(emailId, signal)
      return entry
    },
  }
}

async function waitUntil(predicate, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

test('computeScheduledSlot and computeNextScheduledAt handle off, every_6h, daily, and weekly in local time', () => {
  const nowMorning = localDate(2026, 12, 10, 9, 30) // Thu Dec 10 2026 09:30 local
  assert.equal(computeScheduledSlot({ schedule: 'off' }, nowMorning), null)
  assert.equal(computeNextScheduledAt({ schedule: 'off' }, nowMorning), null)

  // every_6h: slots 00:00, 06:00, 12:00, 18:00 local
  const slot6h = computeScheduledSlot({ schedule: 'every_6h' }, nowMorning)
  assert.equal(slot6h.slotKey, '2026-12-10-H06')
  assert.equal(slot6h.slotTime.getTime(), localDate(2026, 12, 10, 6, 0).getTime())
  assert.equal(computeNextScheduledAt({ schedule: 'every_6h' }, nowMorning), localDate(2026, 12, 10, 12, 0).toISOString())

  const slotMidnight = computeScheduledSlot({ schedule: 'every_6h' }, localDate(2026, 12, 10, 0, 0))
  assert.equal(slotMidnight.slotKey, '2026-12-10-H00')
  assert.equal(
    computeNextScheduledAt({ schedule: 'every_6h' }, localDate(2026, 12, 10, 19, 15)),
    localDate(2026, 12, 11, 0, 0).toISOString(),
  )

  // daily at HH:MM
  const dailyBefore = computeScheduledSlot({ schedule: 'daily', time: '10:15' }, nowMorning)
  assert.equal(dailyBefore.slotKey, '2026-12-09@10:15')
  assert.equal(dailyBefore.slotTime.getTime(), localDate(2026, 12, 9, 10, 15).getTime())
  assert.equal(
    computeNextScheduledAt({ schedule: 'daily', time: '10:15' }, nowMorning),
    localDate(2026, 12, 10, 10, 15).toISOString(),
  )

  const dailyAfter = computeScheduledSlot({ schedule: 'daily', time: '02:00' }, nowMorning)
  assert.equal(dailyAfter.slotKey, '2026-12-10@02:00')
  assert.equal(dailyAfter.slotTime.getTime(), localDate(2026, 12, 10, 2, 0).getTime())
  assert.equal(
    computeNextScheduledAt({ schedule: 'daily', time: '02:00' }, nowMorning),
    localDate(2026, 12, 11, 2, 0).toISOString(),
  )

  // weekly at dayOfWeek + HH:MM (Dec 10 2026 is Thursday = dayOfWeek 4)
  const weeklySameDayAfter = computeScheduledSlot({ schedule: 'weekly', dayOfWeek: 4, time: '08:00' }, nowMorning)
  assert.equal(weeklySameDayAfter.slotTime.getTime(), localDate(2026, 12, 10, 8, 0).getTime())
  assert.match(weeklySameDayAfter.slotKey, /^2026-W\d{2}-4@08:00$/)
  assert.equal(
    computeNextScheduledAt({ schedule: 'weekly', dayOfWeek: 4, time: '08:00' }, nowMorning),
    localDate(2026, 12, 17, 8, 0).toISOString(),
  )

  const weeklySameDayBefore = computeScheduledSlot({ schedule: 'weekly', dayOfWeek: 4, time: '11:00' }, nowMorning)
  assert.equal(weeklySameDayBefore.slotTime.getTime(), localDate(2026, 12, 3, 11, 0).getTime())
  assert.equal(
    computeNextScheduledAt({ schedule: 'weekly', dayOfWeek: 4, time: '11:00' }, nowMorning),
    localDate(2026, 12, 10, 11, 0).toISOString(),
  )

  const weeklySunday = computeScheduledSlot({ schedule: 'weekly', dayOfWeek: 0, time: '02:00' }, nowMorning)
  assert.equal(weeklySunday.slotTime.getTime(), localDate(2026, 12, 6, 2, 0).getTime())
  assert.equal(
    computeNextScheduledAt({ schedule: 'weekly', dayOfWeek: 0, time: '02:00' }, nowMorning),
    localDate(2026, 12, 13, 2, 0).toISOString(),
  )
})

test('scheduleUpdatedAt guard, startup missed-window catch-up, and NET_001 vs AUTH_001/PERM_001/stop slot rules (Review Focus #5)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-rf5-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const backupDir = join(dir, 'MailBackup')

    const makeEmail = (id) => ({
      id,
      parentFolderId: 'f-inbox',
      subject: `Msg ${id}`,
      receivedTime: '2026-12-10T01:00:00.000Z',
      internetMessageId: `<${id}@corp>`,
      size: 16,
    })

    let now = localDate(2026, 12, 10, 14, 1)
    let ewsImpl = makeFakeBackupEws()

    const writeConfiguredState = (backupOverrides = {}, accessOverrides = {}) => writeState(statePath, {
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
        domain: 'CORP',
        username: 'me',
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false, ...accessOverrides },
      backup: {
        dir: backupDir,
        range: 'all',
        schedule: 'daily',
        time: '02:00',
        dayOfWeek: 0,
        scheduleUpdatedAt: localDate(2026, 12, 10, 14, 0).toISOString(),
        ...backupOverrides,
      },
    })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      clientFactory: () => ewsImpl,
      getPasswordFn: async () => 'secret-pass',
      nowFn: () => now,
    })

    // 1. Editing daily 02:00 at 14:00 -> tick at 14:01 must NOT trigger past 02:00 slot
    await writeConfiguredState()
    const rEdit = await controller.tickScheduled()
    assert.equal(rEdit.triggered, false)
    assert.equal(ewsImpl.calls.findFolders, 0)

    // Next day 02:00 arrives -> triggers and consumes 2026-12-11
    now = localDate(2026, 12, 11, 2, 1)
    ewsImpl = makeFakeBackupEws({
      pagesByFolder: { 'f-inbox': [{ offset: 0, items: [makeEmail('e1')] }] },
      mimesById: { e1: { id: 'e1', subject: 'Msg e1', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<e1@corp>', mimeBuffer: Buffer.from('eml-1') } },
    })
    const rNextDay = await controller.tickScheduled()
    assert.equal(rNextDay.triggered, true)
    let st = await readBackupStatus(statusPath)
    assert.equal(st.lastScheduledSlot, '2026-12-11@02:00')
    assert.equal(st.lastOutcome, 'ok')
    assert.equal(st.savedCount, 1)

    // 2. Missed-window startup catch-up: scheduleUpdatedAt yesterday, lastScheduledSlot older than today (2026-12-12), DSH launches at 09:30
    now = localDate(2026, 12, 12, 9, 30)
    const rCatchUp = await controller.tickScheduled()
    assert.equal(rCatchUp.triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastScheduledSlot, '2026-12-12@02:00')

    // Second tick in same slot does NOT re-run
    const rRepeat = await controller.tickScheduled()
    assert.equal(rRepeat.triggered, false)

    // 3. Transient NET_001 -> bounded retry up to 2 (15 min apart), then consumes slot on 3rd failure
    now = localDate(2026, 12, 13, 2, 0)
    ewsImpl = makeFakeBackupEws({
      onFindFolders: async () => {
        throw new ExchangeError(ERROR_CODES.NET_001, 'VPN not connected')
      },
    })
    const netAttempt1 = await controller.tickScheduled()
    assert.equal(netAttempt1.triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastOutcome, 'error')
    assert.equal(st.lastErrorCode, ERROR_CODES.NET_001)
    assert.equal(st.retrySlot, '2026-12-13@02:00')
    assert.equal(st.retryCount, 1)
    assert.equal(st.nextRetryAt, localDate(2026, 12, 13, 2, 15).toISOString())
    assert.equal(st.lastScheduledSlot, '2026-12-12@02:00') // not consumed yet!

    // Tick at +5m must wait
    now = localDate(2026, 12, 13, 2, 5)
    assert.equal((await controller.tickScheduled()).triggered, false)

    // Tick at +15m runs Retry #1 -> fails NET_001 -> retryCount=2, nextRetryAt=+15m
    now = localDate(2026, 12, 13, 2, 15)
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.retryCount, 2)
    assert.equal(st.nextRetryAt, localDate(2026, 12, 13, 2, 30).toISOString())
    assert.equal(st.lastScheduledSlot, '2026-12-12@02:00')

    // Tick at +30m runs Retry #2 -> fails NET_001 -> retries exhausted -> consumes slot
    now = localDate(2026, 12, 13, 2, 30)
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastScheduledSlot, '2026-12-13@02:00')
    assert.equal(st.nextRetryAt, '')
    assert.equal((await controller.tickScheduled()).triggered, false)

    // 4. AUTH_001 immediately consumes slot (never retries)
    now = localDate(2026, 12, 14, 2, 0)
    ewsImpl = makeFakeBackupEws({
      onFindFolders: async () => {
        throw new ExchangeError(ERROR_CODES.AUTH_001, 'Invalid password')
      },
    })
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastOutcome, 'error')
    assert.equal(st.lastErrorCode, ERROR_CODES.AUTH_001)
    assert.equal(st.lastScheduledSlot, '2026-12-14@02:00')
    assert.equal(st.retryCount, 0)
    assert.equal(st.nextRetryAt, '')
    now = localDate(2026, 12, 14, 2, 20)
    assert.equal((await controller.tickScheduled()).triggered, false)

    // 5. PERM_001 (mid-run emergencyLock) immediately consumes slot (never retries)
    now = localDate(2026, 12, 15, 2, 0)
    ewsImpl = makeFakeBackupEws({
      onFindFolders: async () => {
        await writeConfiguredState({}, { emergencyLock: true })
      },
    })
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastOutcome, 'denied')
    assert.equal(st.lastErrorCode, ERROR_CODES.PERM_001)
    assert.equal(st.lastScheduledSlot, '2026-12-15@02:00')
    assert.equal(st.retryCount, 0)

    // Unlock and verify 2026-12-15 stays consumed; also pre-flight emergencyLock skips tick cleanly
    await writeConfiguredState({}, { emergencyLock: true })
    now = localDate(2026, 12, 16, 2, 0)
    assert.equal((await controller.tickScheduled()).triggered, false)

    // 6. User stop() during scheduled run immediately consumes slot and persists lastOutcome='stopped'
    await writeConfiguredState({}, { emergencyLock: false })
    let releaseFind
    const findEntered = new Promise((r) => { releaseFind = r })
    ewsImpl = makeFakeBackupEws({
      onFindFolders: async (signal) => {
        releaseFind()
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      },
    })
    const schedPromise = controller.tickScheduled()
    await findEntered
    assert.deepEqual(controller.stop(), { ok: true, stopping: true })
    const stopTickRes = await schedPromise
    assert.equal(stopTickRes.triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastOutcome, 'stopped')
    assert.equal(st.lastScheduledSlot, '2026-12-16@02:00')
    assert.equal(st.retryCount, 0)
    now = localDate(2026, 12, 16, 2, 20)
    assert.equal((await controller.tickScheduled()).triggered, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('single-flight mutex, startManual validation codes, live snapshot progress, and stop()', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-mutex-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const backupDir = join(dir, 'MailBackup')
    let password = ''

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      clientFactory: () => activeEws,
      getPasswordFn: async () => password,
      nowFn: () => localDate(2026, 12, 10, 10, 0),
    })

    // Live snapshot before any run has lastRun: null
    const initialSnap = await controller.getSnapshot()
    assert.equal(initialSnap.running, false)
    assert.equal(initialSnap.phase, 'idle')
    assert.equal(initialSnap.lastRun, null)

    // Missing serverUrl -> 401
    await writeState(statePath, {
      account: { serverUrl: '' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: backupDir, schedule: 'daily', time: '02:00', scheduleUpdatedAt: localDate(2026, 12, 9, 0, 0).toISOString() },
    })
    assert.equal((await controller.startManual()).statusCode, 401)
    assert.equal((await controller.tickScheduled()).triggered, false)

    // Missing password -> 401
    await writeState(statePath, {
      account: { serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx', email: 'me@company.com' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: backupDir, schedule: 'daily', time: '02:00', scheduleUpdatedAt: localDate(2026, 12, 9, 0, 0).toISOString() },
    })
    assert.equal((await controller.startManual()).statusCode, 401)
    assert.equal((await controller.tickScheduled()).triggered, false)

    // emergencyLock -> 403
    password = 'secret'
    await writeState(statePath, {
      account: { serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx', email: 'me@company.com' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: true },
      backup: { dir: backupDir },
    })
    assert.equal((await controller.startManual()).statusCode, 403)

    // Invalid root backupDir -> 400 (simulate via raw state.json edit)
    await writeFile(statePath, JSON.stringify({
      version: '1.1.0',
      account: { serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx', email: 'me@company.com' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: '/' },
    }), { mode: 0o600 })
    let activeEws = makeFakeBackupEws()
    assert.equal((await controller.startManual()).statusCode, 400)

    // Valid startManual -> returns 202 immediately while run blocks on EWS
    await writeState(statePath, {
      account: { serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx', email: 'me@company.com' },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: {
        dir: backupDir,
        schedule: 'daily',
        time: '02:00',
        scheduleUpdatedAt: localDate(2026, 12, 9, 0, 0).toISOString(),
      },
    })

    let resolveMime
    let mimeStartedResolve
    const mimeStarted = new Promise((r) => { mimeStartedResolve = r })
    const mimeBarrier = new Promise((r) => { resolveMime = r })
    activeEws = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [{
          offset: 0,
          items: [{ id: 'm1', parentFolderId: 'f-inbox', subject: 'Hello', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<m1@corp>', size: 10 }],
        }],
      },
      onGetItemMime: async (id) => {
        mimeStartedResolve()
        await mimeBarrier
        return { id, subject: 'Hello', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<m1@corp>', mimeBuffer: Buffer.from('raw-eml') }
      },
    })

    assert.deepEqual(controller.stop(), { ok: true, stopping: false })

    const startRes = await controller.startManual()
    assert.deepEqual(startRes, { accepted: true, statusCode: 202 })
    await mimeStarted

    // Live snapshot shows running progress
    const liveSnap = await controller.getSnapshot()
    assert.equal(liveSnap.running, true)
    assert.equal(liveSnap.trigger, 'manual')
    assert.equal(liveSnap.phase, 'downloading')
    assert.equal(liveSnap.currentFolder, '收件箱')
    assert.ok(liveSnap.startedAt)
    assert.ok(liveSnap.nextScheduledAt)

    // Concurrent startManual -> 409; concurrent tickScheduled -> already_running
    const secondStart = await controller.startManual()
    assert.equal(secondStart.accepted, false)
    assert.equal(secondStart.statusCode, 409)
    assert.deepEqual(await controller.tickScheduled(), { triggered: false, reason: 'already_running' })

    // Release EWS and await completion
    resolveMime()
    await waitUntil(async () => !(await controller.getSnapshot()).running)

    const doneSnap = await controller.getSnapshot()
    assert.equal(doneSnap.running, false)
    assert.equal(doneSnap.lastRun.lastTrigger, 'manual')
    assert.equal(doneSnap.lastRun.lastOutcome, 'ok')
    assert.equal(doneSnap.lastRun.savedCount, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('backup runs log action local_backup to audit.jsonl and 0600 backup-status.json without writing activity.jsonl', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-audit-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const activityPath = join(dir, 'activity.jsonl')
    const backupDir = join(dir, 'MailBackup')

    await writeState(statePath, {
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
        domain: 'CORP',
        username: 'me',
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: backupDir, schedule: 'off' },
    })

    const ews = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [{
          offset: 0,
          items: [{ id: 'sec-1', parentFolderId: 'f-inbox', subject: 'TopSecret', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<sec1@corp>', size: 32 }],
        }],
      },
      mimesById: {
        'sec-1': {
          id: 'sec-1',
          subject: 'TopSecret',
          receivedTime: '2026-12-10T01:00:00.000Z',
          internetMessageId: '<sec1@corp>',
          mimeBuffer: Buffer.from('Subject: TopSecret\r\n\r\nPRIVATE_MIME_BODY_DO_NOT_LEAK'),
        },
      },
    })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      clientFactory: () => ews,
      getPasswordFn: async () => 'SUPER_SECRET_PASSWORD',
    })

    const started = await controller.startManual()
    assert.equal(started.accepted, true)
    await waitUntil(async () => !(await controller.getSnapshot()).running)

    // backup-status.json exists with 0600 mode and zero secret/body leaks
    const statusStat = await stat(statusPath)
    assert.equal(statusStat.mode & 0o777, 0o600)
    const statusRaw = await readFile(statusPath, 'utf8')
    assert.doesNotMatch(statusRaw, /SUPER_SECRET_PASSWORD|PRIVATE_MIME_BODY_DO_NOT_LEAK/)

    // audit.jsonl contains action: 'local_backup' with 0600 mode and zero leaks
    const auditStat = await stat(auditPath)
    assert.equal(auditStat.mode & 0o777, 0o600)
    const auditRaw = await readFile(auditPath, 'utf8')
    assert.doesNotMatch(auditRaw, /SUPER_SECRET_PASSWORD|PRIVATE_MIME_BODY_DO_NOT_LEAK/)
    const auditLines = auditRaw.trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(auditLines.length, 1)
    assert.equal(auditLines[0].action, 'local_backup')
    assert.equal(auditLines[0].outcome, 'ok')
    assert.equal(auditLines[0].count, 1)

    // activity.jsonl must NOT be created
    await assert.rejects(() => access(activityPath), { code: 'ENOENT' })

    // Corrupt backup-status.json falls back cleanly instead of crashing
    await writeFile(statusPath, '{corrupt json', { mode: 0o600 })
    const recovered = await readBackupStatus(statusPath)
    assert.equal(recovered.lastOutcome, '')
    assert.equal(recovered.savedCount, 0)

    // writeBackupStatus writes 0600 atomically
    await writeBackupStatus(statusPath, { lastOutcome: 'ok', savedCount: 3 })
    assert.equal((await stat(statusPath)).mode & 0o777, 0o600)
    assert.equal((await readBackupStatus(statusPath)).savedCount, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('index.js preserves headless compatibility and mounts shared backupController + scheduler in web carrier with effect disposal', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-index-'))
  try {
    const entry = await import('../../index.js')
    assert.deepEqual(entry.inject, ['tools', 'sessionProjections', 'systemPrompt'])

    // 1. Headless apply(ctx) without webServer must NOT start scheduler timers
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
    const headlessCtx = {
      tools: { register() { return () => {} } },
      sessionProjections: { register() { return { stateOf() { return false }, dispose() {} } } },
      systemPrompt: { section() { return () => {} } },
      effect(fn) { return fn() },
      inject() {}, // webServer/connection/credentials never become ready
    }
    await entry.apply(headlessCtx, { data_dir: join(dir, 'headless') })
    // Even advancing past 15s + 60s creates no backup-status.json or audit.jsonl
    t.mock.timers.tick(80000)
    await assert.rejects(() => access(join(dir, 'headless', 'backup-status.json')), { code: 'ENOENT' })
    t.mock.timers.reset()

    // 2. Web carrier apply(ctx) with webServer + connection + credentials mounts routes + scheduler sharing controller & disposes on teardown
    const statePath = join(dir, 'web', 'state.json')
    await writeState(statePath, {
      account: { serverUrl: '' },
      access: { mode: 'blacklist', folders: [], emergencyLock: false },
      backup: { dir: join(dir, 'web-backup'), schedule: 'off' },
    })

    const routes = new Map()
    const effects = []
    const origSetTimeout = globalThis.setTimeout
    const origSetInterval = globalThis.setInterval
    const origClearTimeout = globalThis.clearTimeout
    const origClearInterval = globalThis.clearInterval
    const createdTimers = []
    const clearedTimers = []
    globalThis.setTimeout = (...args) => {
      const handle = origSetTimeout(...args)
      createdTimers.push({ type: 'timeout', delay: args[1], handle })
      return handle
    }
    globalThis.setInterval = (...args) => {
      const handle = origSetInterval(...args)
      createdTimers.push({ type: 'interval', delay: args[1], handle })
      return handle
    }
    globalThis.clearTimeout = (handle) => {
      clearedTimers.push(handle)
      return origClearTimeout(handle)
    }
    globalThis.clearInterval = (handle) => {
      clearedTimers.push(handle)
      return origClearInterval(handle)
    }

    try {
      const webCtx = {
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        connection: { requestRejection() { return undefined } },
        credentials: { async readRecord() { return undefined } },
        effect(fn) {
          const d = fn()
          if (typeof d === 'function') effects.push(d)
          return d
        },
      }
      const rootCtx = {
        tools: { register() { return () => {} } },
        sessionProjections: { register() { return { stateOf() { return false }, dispose() {} } } },
        systemPrompt: { section() { return () => {} } },
        effect(fn) {
          const d = fn()
          if (typeof d === 'function') effects.push(d)
          return d
        },
        inject(deps, cb) {
          assert.deepEqual(deps, ['webServer', 'connection', 'credentials'])
          cb(webCtx)
        },
      }

      await entry.apply(rootCtx, { data_dir: join(dir, 'web') })
      assert.equal(routes.has(ROUTE_PATHS.status), true)
      assert.ok(createdTimers.some((x) => x.type === 'timeout' && x.delay === 15000))
      assert.ok(createdTimers.some((x) => x.type === 'interval' && x.delay === 60000))

      // Teardown disposes both scheduler timers and routes
      for (const dispose of effects.splice(0)) dispose()
      for (const tInfo of createdTimers) {
        assert.ok(clearedTimers.includes(tInfo.handle), `expected ${tInfo.type} timer to be cleared on effect teardown`)
      }
      assert.equal(routes.size, 0)

      // 3. Fallback else-if (ctx.webServer) branch when ctx.inject is absent also mounts scheduler + disposes via ctx.effect
      createdTimers.length = 0
      clearedTimers.length = 0
      const fallbackEffects = []
      const fallbackRoutes = new Map()
      const fallbackCtx = {
        tools: { register() { return () => {} } },
        sessionProjections: { register() { return { stateOf() { return false }, dispose() {} } } },
        systemPrompt: { section() { return () => {} } },
        webServer: {
          register(route) {
            fallbackRoutes.set(route.path, route)
            return () => fallbackRoutes.delete(route.path)
          },
        },
        connection: { requestRejection() { return undefined } },
        credentials: { async readRecord() { return undefined } },
        effect(fn) {
          const d = fn()
          if (typeof d === 'function') fallbackEffects.push(d)
          return d
        },
      }
      await entry.apply(fallbackCtx, { data_dir: join(dir, 'fallback') })
      assert.equal(fallbackRoutes.has(ROUTE_PATHS.status), true)
      assert.ok(createdTimers.some((x) => x.type === 'timeout' && x.delay === 15000))
      assert.ok(createdTimers.some((x) => x.type === 'interval' && x.delay === 60000))
      for (const dispose of fallbackEffects.splice(0)) dispose()
      for (const tInfo of createdTimers) {
        assert.ok(clearedTimers.includes(tInfo.handle))
      }
    } finally {
      globalThis.setTimeout = origSetTimeout
      globalThis.setInterval = origSetInterval
      globalThis.clearTimeout = origClearTimeout
      globalThis.clearInterval = origClearInterval
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('startScheduler runs startup/interval ticks, NET_001 recovery clears retry state, startManual rejects during scheduled run, and dispose aborts active job', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-timers-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const backupDir = join(dir, 'MailBackup')

    await writeState(statePath, {
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: backupDir, schedule: 'off' },
    })

    let now = localDate(2026, 12, 10, 8, 0)
    let shouldFailNet = true
    let blockFindFolders = false
    let findBlockedResolve = null
    const findBlockedEntered = new Promise((r) => { findBlockedResolve = r })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      startupDelayMs: 15,
      tickIntervalMs: 25,
      getPasswordFn: async () => 'secret-pass',
      nowFn: () => now,
      clientFactory: () => makeFakeBackupEws({
        onFindFolders: async (signal) => {
          if (blockFindFolders) {
            findBlockedResolve?.()
            await new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            })
          }
          if (shouldFailNet) {
            throw new ExchangeError(ERROR_CODES.NET_001, 'Temporary VPN outage')
          }
        },
        pagesByFolder: {
          'f-inbox': [{
            offset: 0,
            items: [{ id: 't1', parentFolderId: 'f-inbox', subject: 'Recovered', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<t1@corp>', size: 12 }],
          }],
        },
        mimesById: {
          t1: { id: 't1', subject: 'Recovered', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<t1@corp>', mimeBuffer: Buffer.from('ok') },
        },
      }),
    })

    let stopSched = null
    let runningTick = null
    try {
      // schedule: off -> tickScheduled returns schedule_off
      assert.deepEqual(await controller.tickScheduled(), { triggered: false, reason: 'schedule_off' })

      // Enable every_6h with scheduleUpdatedAt at 05:00 -> 06:00 slot is due; startup timer fires and fails NET_001
      await writeState(statePath, {
        account: {
          serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
          email: 'me@company.com',
        },
        access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
        backup: {
          dir: backupDir,
          schedule: 'every_6h',
          scheduleUpdatedAt: localDate(2026, 12, 10, 5, 0).toISOString(),
        },
      })

      stopSched = controller.startScheduler()
      await waitUntil(async () => (await readBackupStatus(statusPath)).retryCount === 1)
      let st = await readBackupStatus(statusPath)
      assert.equal(st.retrySlot, '2026-12-10-H06')
      assert.equal(st.retryCount, 1)

      // Advance virtual clock +15min and let network recover -> interval timer picks up retry #1 and clears retry state
      now = localDate(2026, 12, 10, 8, 15)
      shouldFailNet = false
      await waitUntil(async () => {
        const status = await readBackupStatus(statusPath)
        if (status.lastScheduledSlot !== '2026-12-10-H06') return false
        return !(await controller.getSnapshot()).running
      })
      stopSched()
      stopSched = null

      st = await readBackupStatus(statusPath)
      assert.equal(st.lastOutcome, 'ok')
      assert.equal(st.retryCount, 0)
      assert.equal(st.retrySlot, '')
      assert.equal(st.nextRetryAt, '')

      // Next slot opens (12:00) -> scheduled run blocks on EWS, startManual() returns 409, dispose() aborts it cleanly
      now = localDate(2026, 12, 10, 12, 1)
      blockFindFolders = true

      const h12TimeoutMs = 2000
      const h12Deadline = Date.now() + h12TimeoutMs
      const maxAlreadyRunningRetries = 200
      let alreadyRunningRetries = 0
      while (true) {
        const remainingMs = h12Deadline - Date.now()
        if (remainingMs <= 0) {
          assert.fail(`Timed out after ${h12TimeoutMs}ms waiting for H12 scheduled tick to enter findFolders`)
        }

        const tickPromise = controller.tickScheduled()
        let raceTimer = null
        const raceResult = await Promise.race([
          findBlockedEntered.then(() => ({ kind: 'entered' })),
          tickPromise.then(
            (value) => ({ kind: 'settled', value }),
            (error) => ({ kind: 'rejected', error }),
          ),
          new Promise((resolve) => {
            raceTimer = setTimeout(() => resolve({ kind: 'timeout' }), remainingMs)
            raceTimer.unref?.()
          }),
        ]).finally(() => {
          if (raceTimer !== null) clearTimeout(raceTimer)
        })

        if (raceResult.kind === 'entered') {
          runningTick = tickPromise
          break
        }
        if (raceResult.kind === 'rejected') {
          throw raceResult.error
        }
        if (raceResult.kind === 'timeout') {
          runningTick = tickPromise
          assert.fail(`Timed out after ${h12TimeoutMs}ms waiting for H12 scheduled tick to enter findFolders`)
        }
        if (raceResult.value?.triggered === false && raceResult.value?.reason === 'already_running') {
          alreadyRunningRetries += 1
          const waitMs = Math.min(10, h12Deadline - Date.now())
          if (alreadyRunningRetries > maxAlreadyRunningRetries || waitMs <= 0) {
            assert.fail(`H12 scheduled tick remained already_running after ${alreadyRunningRetries} retries`)
          }
          await new Promise((r) => setTimeout(r, waitMs))
          continue
        }
        assert.fail(`H12 scheduled tick settled before entering findFolders: ${JSON.stringify(raceResult.value)}`)
      }

      const manualDuringScheduled = await controller.startManual()
      assert.equal(manualDuringScheduled.accepted, false)
      assert.equal(manualDuringScheduled.statusCode, 409)

      controller.dispose()
      let settleTimer = null
      const tickSettled = await Promise.race([
        runningTick.then(() => true),
        new Promise((resolve) => {
          settleTimer = setTimeout(() => resolve(false), 2000)
          settleTimer.unref?.()
        }),
      ]).finally(() => {
        if (settleTimer !== null) clearTimeout(settleTimer)
      })
      assert.equal(tickSettled, true, 'expected disposed scheduled tick to settle')
      runningTick = null
      await waitUntil(async () => !(await controller.getSnapshot()).running)

      st = await readBackupStatus(statusPath)
      assert.equal(st.lastOutcome, 'stopped')
      assert.equal(st.lastScheduledSlot, '2026-12-10-H12')
      assert.equal((await controller.startManual()).statusCode, 409)
      assert.deepEqual(await controller.tickScheduled(), { triggered: false, reason: 'disposed' })
    } finally {
      stopSched?.()
      controller.dispose()
      if (runningTick) {
        let cleanupTimer = null
        try {
          await Promise.race([
            runningTick.catch(() => {}),
            new Promise((resolve) => {
              cleanupTimer = setTimeout(resolve, 1000)
              cleanupTimer.unref?.()
            }),
          ])
        } finally {
          if (cleanupTimer !== null) clearTimeout(cleanupTimer)
        }
      }
      await waitUntil(async () => !(await controller.getSnapshot()).running, { timeoutMs: 1000 }).catch(() => {})
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Cordis Context activates plugin cleanly and disposes scheduler timers and routes on fork.dispose()', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-cordis-'))
  const origSetTimeout = globalThis.setTimeout
  const origSetInterval = globalThis.setInterval
  const origClearTimeout = globalThis.clearTimeout
  const origClearInterval = globalThis.clearInterval
  const createdTimers = []
  const clearedTimers = []

  try {
    const entry = await import('../../index.js')
    const registeredRoutes = new Map()
    const registeredTools = []

    const ctx = new Context()
    ctx.provide('tools', {
      register(def) {
        registeredTools.push(def.name)
        return () => {}
      },
    })
    ctx.provide('sessionProjections', {
      register() {
        return { stateOf() { return false }, dispose() {} }
      },
    })
    ctx.provide('systemPrompt', {
      section() { return () => {} },
    })
    ctx.provide('webServer', {
      register(route) {
        registeredRoutes.set(route.path, route)
        return () => { registeredRoutes.delete(route.path) }
      },
    })
    ctx.provide('connection', {
      requestRejection() { return undefined },
    })
    ctx.provide('credentials', {
      async readRecord() { return undefined },
      async describeRecord() { return { configured: false, writable: true } },
    })

    globalThis.setTimeout = (...args) => {
      const handle = origSetTimeout(...args)
      if (args[1] === 15000) createdTimers.push(handle)
      return handle
    }
    globalThis.setInterval = (...args) => {
      const handle = origSetInterval(...args)
      if (args[1] === 60000) createdTimers.push(handle)
      return handle
    }
    globalThis.clearTimeout = (handle) => {
      clearedTimers.push(handle)
      return origClearTimeout(handle)
    }
    globalThis.clearInterval = (handle) => {
      clearedTimers.push(handle)
      return origClearInterval(handle)
    }

    const fork = ctx.plugin(entry, { data_dir: dir })
    await waitUntil(() => registeredRoutes.has(ROUTE_PATHS.status) && createdTimers.length === 3)
    assert.equal(registeredTools.length, 16)
    assert.equal(registeredRoutes.size, 14)

    await fork.dispose()
    for (const h of createdTimers) {
      assert.ok(clearedTimers.includes(h), 'expected Cordis fork.dispose() to clear backup scheduler timer')
    }
    assert.equal(registeredRoutes.size, 0)
  } finally {
    globalThis.setTimeout = origSetTimeout
    globalThis.setInterval = origSetInterval
    globalThis.clearTimeout = origClearTimeout
    globalThis.clearInterval = origClearInterval
    await rm(dir, { recursive: true, force: true })
  }
})

test('getSnapshot re-reads backup-status.json when active run finishes during snapshot await (stale lastRun race)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-race-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const backupDir = join(dir, 'MailBackup')

    await writeState(statePath, {
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: backupDir, schedule: 'off' },
    })

    // Seed pre-run backup-status.json
    await writeBackupStatus(statusPath, {
      lastRunAt: '2026-12-09T02:00:00.000Z',
      lastTrigger: 'manual',
      lastOutcome: 'error',
      lastErrorCode: ERROR_CODES.NET_001,
      lastErrorMessage: 'Old error',
      savedCount: 0,
    })

    let mimeStartedResolve
    let mimeBarrierResolve
    const mimeStarted = new Promise((r) => { mimeStartedResolve = r })
    const mimeBarrier = new Promise((r) => { mimeBarrierResolve = r })

    let holdSnapshotStateRead = false
    let snapshotStateEnteredResolve
    let snapshotStateReleaseResolve
    const snapshotStateEntered = new Promise((r) => { snapshotStateEnteredResolve = r })
    const snapshotStateRelease = new Promise((r) => { snapshotStateReleaseResolve = r })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      readStateFn: async (p) => {
        if (holdSnapshotStateRead) {
          holdSnapshotStateRead = false
          snapshotStateEnteredResolve()
          await snapshotStateRelease
        }
        return readState(p)
      },
      getPasswordFn: async () => 'secret-pass',
      nowFn: () => localDate(2026, 12, 10, 11, 0),
      clientFactory: () => makeFakeBackupEws({
        pagesByFolder: {
          'f-inbox': [{
            offset: 0,
            items: [{ id: 'r1', parentFolderId: 'f-inbox', subject: 'Race', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<r1@corp>', size: 12 }],
          }],
        },
        onGetItemMime: async (id) => {
          mimeStartedResolve()
          await mimeBarrier
          return { id, subject: 'Race', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<r1@corp>', mimeBuffer: Buffer.from('race-eml') }
        },
      }),
    })

    const withTimeout = (promise, label, ms = 2000) => Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms)),
    ])

    try {
      assert.equal((await controller.startManual()).accepted, true)
      await withTimeout(mimeStarted, 'mimeStarted')

      // Start getSnapshot() while activeRun is running, pausing its state read inside Promise.all
      holdSnapshotStateRead = true
      const snapPromise = controller.getSnapshot()
      await withTimeout(snapshotStateEntered, 'snapshotStateEntered')

      // Let activeRun finish writing new backup-status.json and clear activeRun = null before releasing snapshot
      mimeBarrierResolve()
      await waitUntil(async () => (await controller.tickScheduled()).reason === 'schedule_off')

      snapshotStateReleaseResolve()
      const snap = await withTimeout(snapPromise, 'snapPromise')
      assert.equal(snap.running, false)
      assert.ok(snap.lastRun)
      assert.equal(snap.lastRun.lastOutcome, 'ok')
      assert.equal(snap.lastRun.savedCount, 1)
      assert.equal(snap.lastRun.lastRunAt, localDate(2026, 12, 10, 11, 0).toISOString())
    } finally {
      mimeBarrierResolve?.()
      snapshotStateReleaseResolve?.()
      controller.dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('same-day schedule edit after earlier slot ran or exhausted retries triggers new slot cleanly and preserves legacy status compat', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-sameday-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const backupDir = join(dir, 'MailBackup')

    const makeEmail = (id) => ({
      id,
      parentFolderId: 'f-inbox',
      subject: `Msg ${id}`,
      receivedTime: '2026-12-10T01:00:00.000Z',
      internetMessageId: `<${id}@corp>`,
      size: 16,
    })

    let now = localDate(2026, 12, 10, 2, 0)
    let ewsImpl = makeFakeBackupEws({
      pagesByFolder: { 'f-inbox': [{ offset: 0, items: [makeEmail('d1')] }] },
      mimesById: { d1: { id: 'd1', subject: 'Msg d1', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<d1@corp>', mimeBuffer: Buffer.from('eml-d1') } },
    })

    const writeSched = (backupOverrides) => writeState(statePath, {
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: {
        dir: backupDir,
        range: 'all',
        schedule: 'daily',
        time: '02:00',
        dayOfWeek: 4,
        scheduleUpdatedAt: localDate(2026, 12, 9, 10, 0).toISOString(),
        ...backupOverrides,
      },
    })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      clientFactory: () => ewsImpl,
      getPasswordFn: async () => 'secret-pass',
      nowFn: () => now,
    })

    // 1. Daily 02:00 runs at 02:00
    await writeSched()
    assert.equal((await controller.tickScheduled()).triggered, true)
    let st = await readBackupStatus(statusPath)
    assert.equal(st.lastScheduledSlot, '2026-12-10@02:00')
    assert.equal(st.savedCount, 1)

    // User edits schedule at 14:00 from 02:00 -> 15:00
    now = localDate(2026, 12, 10, 14, 0)
    await writeSched({
      time: '15:00',
      scheduleUpdatedAt: localDate(2026, 12, 10, 14, 0).toISOString(),
    })

    // At 14:05 -> must NOT run yesterday's 15:00
    now = localDate(2026, 12, 10, 14, 5)
    assert.deepEqual(await controller.tickScheduled(), { triggered: false, reason: 'before_schedule_update' })

    // At 15:00 -> MUST run 2026-12-10@15:00 even though 2026-12-10@02:00 already ran!
    now = localDate(2026, 12, 10, 15, 0)
    ewsImpl = makeFakeBackupEws({
      pagesByFolder: { 'f-inbox': [{ offset: 0, items: [makeEmail('d2')] }] },
      mimesById: { d2: { id: 'd2', subject: 'Msg d2', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<d2@corp>', mimeBuffer: Buffer.from('eml-d2') } },
    })
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastScheduledSlot, '2026-12-10@15:00')
    assert.equal(st.lastScheduledUpdatedAt, localDate(2026, 12, 10, 14, 0).toISOString())
    assert.equal((await controller.tickScheduled()).reason, 'already_ran_slot')

    // 2. Same-day edit after 02:00 exhausted NET_001 retries resets retryCount cleanly for 15:00
    now = localDate(2026, 12, 11, 2, 0)
    await writeSched({
      time: '02:00',
      scheduleUpdatedAt: localDate(2026, 12, 10, 20, 0).toISOString(),
    })
    ewsImpl = makeFakeBackupEws({
      onFindFolders: async () => {
        throw new ExchangeError(ERROR_CODES.NET_001, 'VPN down')
      },
    })
    assert.equal((await controller.tickScheduled()).triggered, true)
    now = localDate(2026, 12, 11, 2, 15)
    assert.equal((await controller.tickScheduled()).triggered, true)
    now = localDate(2026, 12, 11, 2, 30)
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.lastScheduledSlot, '2026-12-11@02:00')
    assert.equal(st.retryCount, 2)

    // Edit at 14:00 to 15:00; at 15:00 NET_001 happens -> must run AND start retryCount at 1 (not blocked by 2)
    await writeSched({
      time: '15:00',
      scheduleUpdatedAt: localDate(2026, 12, 11, 14, 0).toISOString(),
    })
    now = localDate(2026, 12, 11, 15, 0)
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.equal(st.retrySlot, '2026-12-11@15:00')
    assert.equal(st.retryCount, 1)
    assert.equal(st.nextRetryAt, localDate(2026, 12, 11, 15, 15).toISOString())

    // 3. Weekly same-day edit (Thu Dec 17 2026: 02:00 -> 15:00)
    now = localDate(2026, 12, 17, 2, 0)
    await writeSched({
      schedule: 'weekly',
      dayOfWeek: 4,
      time: '02:00',
      scheduleUpdatedAt: localDate(2026, 12, 16, 10, 0).toISOString(),
    })
    ewsImpl = makeFakeBackupEws()
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.match(st.lastScheduledSlot, /^2026-W\d{2}-4@02:00$/)

    await writeSched({
      schedule: 'weekly',
      dayOfWeek: 4,
      time: '15:00',
      scheduleUpdatedAt: localDate(2026, 12, 17, 14, 0).toISOString(),
    })
    now = localDate(2026, 12, 17, 15, 0)
    assert.equal((await controller.tickScheduled()).triggered, true)
    st = await readBackupStatus(statusPath)
    assert.match(st.lastScheduledSlot, /^2026-W\d{2}-4@15:00$/)

    // 4. Backward compatibility with legacy backup-status.json lacking @HH:MM and lastScheduledUpdatedAt
    await writeSched({
      schedule: 'daily',
      time: '02:00',
      scheduleUpdatedAt: localDate(2026, 12, 18, 0, 0).toISOString(),
    })
    await writeFile(statusPath, JSON.stringify({
      lastRunAt: localDate(2026, 12, 19, 2, 0, 5).toISOString(),
      lastTrigger: 'scheduled',
      lastOutcome: 'ok',
      lastScheduledSlot: '2026-12-19',
    }), { mode: 0o600 })
    now = localDate(2026, 12, 19, 10, 0)
    assert.deepEqual(await controller.tickScheduled(), { triggered: false, reason: 'already_ran_slot' })

    // If user subsequently edits schedule after legacy run (14:00 -> 15:00), it supersedes legacy slot
    await writeSched({
      schedule: 'daily',
      time: '15:00',
      scheduleUpdatedAt: localDate(2026, 12, 19, 14, 0).toISOString(),
    })
    now = localDate(2026, 12, 19, 15, 0)
    assert.equal((await controller.tickScheduled()).triggered, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createBackupController appends full runs to backup-history.jsonl (incl. foldersScanned, range, PERM_001 denied) and clear() preserves schedule slots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-hist-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const activityPath = join(dir, 'activity.jsonl')
    const backupHistoryPath = join(dir, 'backup-history.jsonl')
    const backupDir = join(dir, 'backups')

    let now = localDate(2026, 12, 11, 2, 0)
    await writeState(statePath, {
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
        domain: 'CORP',
        username: 'me',
      },
      access: { mode: 'blacklist', folders: [], emergencyLock: false },
      backup: {
        dir: backupDir,
        range: '90d',
        schedule: 'daily',
        time: '02:00',
        dayOfWeek: 0,
        scheduleUpdatedAt: localDate(2026, 12, 10, 10, 0).toISOString(),
      },
    })

    const mimeBuf = Buffer.from('From: a@corp\r\nSubject: First\r\n\r\nhello')
    let ewsImpl = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [{
          offset: 0,
          items: [{
            id: 'm1',
            parentFolderId: 'f-inbox',
            subject: 'First message',
            receivedTime: '2026-12-10T12:00:00.000Z',
            internetMessageId: '<m1@corp>',
            size: mimeBuf.byteLength,
          }],
        }],
      },
      mimesById: {
        m1: {
          id: 'm1',
          parentFolderId: 'f-inbox',
          subject: 'First message',
          receivedTime: '2026-12-10T12:00:00.000Z',
          internetMessageId: '<m1@corp>',
          size: mimeBuf.byteLength,
          mimeBuffer: mimeBuf,
        },
      },
    })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      backupHistoryPath,
      clientFactory: () => ewsImpl,
      getPasswordFn: async () => 'secret',
      nowFn: () => now,
    })

    // 1. Scheduled run succeeds
    assert.equal((await controller.tickScheduled()).triggered, true)

    // 2. Manual run with mid-run emergencyLock -> PERM_001 -> outcome: 'denied'
    now = localDate(2026, 12, 11, 3, 0)
    ewsImpl = makeFakeBackupEws({
      onFindFolders: async () => {
        const cur = await readState(statePath)
        await writeState(statePath, {
          ...cur,
          access: { ...cur.access, emergencyLock: true },
        })
      },
    })
    const startRes = await controller.startManual()
    assert.equal(startRes.accepted, true)
    // Wait until run settles
    for (let i = 0; i < 50; i++) {
      if (!(await controller.getSnapshot()).running) break
      await new Promise((r) => setTimeout(r, 10))
    }

    // backup-history.jsonl exists with 0600 mode and 2 distinct runs; activity.jsonl still absent
    assert.equal((await stat(backupHistoryPath)).mode & 0o777, 0o600)
    await assert.rejects(() => access(activityPath), /ENOENT/)

    const hist = await readBackupHistory({ backupHistoryPath, auditPath })
    assert.equal(hist.total, 2)
    assert.equal(hist.items[0].trigger, 'manual')
    assert.equal(hist.items[0].outcome, 'denied')
    assert.equal(hist.items[0].errorCode, ERROR_CODES.PERM_001)
    assert.equal(hist.items[0].range, '90d')
    assert.equal(hist.items[0].backupDir, backupDir)
    assert.equal(hist.items[0].source, 'backup')

    assert.equal(hist.items[1].trigger, 'scheduled')
    assert.equal(hist.items[1].outcome, 'ok')
    assert.equal(hist.items[1].savedCount, 1)
    assert.equal(hist.items[1].foldersScanned, 1)
    assert.equal(hist.items[1].range, '90d')
    assert.equal(hist.items[1].backupDir, backupDir)
    assert.equal(hist.items[1].source, 'backup')

    // Clearing backup history must NOT disturb backup-status.json or cause duplicate scheduled run in same slot
    const statusBeforeClear = await readBackupStatus(statusPath)
    assert.equal(statusBeforeClear.lastScheduledSlot, '2026-12-11@02:00')
    await createBackupHistoryLogger(backupHistoryPath, { auditPath }).clear()
    assert.equal((await readBackupHistory({ backupHistoryPath, auditPath })).total, 0)
    const statusAfterClear = await readBackupStatus(statusPath)
    assert.deepEqual(statusAfterClear, statusBeforeClear)

    // Unlock and re-tick on same day -> must still see already_ran_slot
    const cur = await readState(statePath)
    await writeState(statePath, { ...cur, access: { ...cur.access, emergencyLock: false } })
    now = localDate(2026, 12, 11, 4, 0)
    assert.deepEqual(await controller.tickScheduled(), { triggered: false, reason: 'already_ran_slot' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createBackupController records foldersScanned in backup-history.jsonl when a run is stopped mid-folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sched-stop-folders-'))
  try {
    const statePath = join(dir, 'state.json')
    const statusPath = join(dir, 'backup-status.json')
    const auditPath = join(dir, 'audit.jsonl')
    const backupHistoryPath = join(dir, 'backup-history.jsonl')
    const backupDir = join(dir, 'backups')

    await writeState(statePath, {
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
        domain: 'CORP',
        username: 'me',
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      backup: { dir: backupDir, range: 'all', schedule: 'off' },
    })

    let enteredMimeResolve = null
    const enteredMime = new Promise((r) => { enteredMimeResolve = r })

    const ews = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [{
          offset: 0,
          items: [{
            id: 'm-stop',
            parentFolderId: 'f-inbox',
            subject: 'In progress',
            receivedTime: '2026-12-10T01:00:00.000Z',
            internetMessageId: '<m-stop@corp>',
            size: 64,
          }],
        }],
      },
      onGetItemMime: async (_emailId, signal) => {
        enteredMimeResolve?.()
        await new Promise((_, reject) => {
          if (signal?.aborted) {
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
            return
          }
          signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true })
        })
      },
    })

    const controller = createBackupController({
      ctx: {},
      config: { maxEmailExportBytes: 50 * 1024 * 1024, requestTimeoutMs: 5000 },
      statePath,
      statusPath,
      auditPath,
      backupHistoryPath,
      clientFactory: () => ews,
      getPasswordFn: async () => 'secret',
    })

    const started = await controller.startManual()
    assert.equal(started.accepted, true)
    await enteredMime
    const stopRes = await controller.stop()
    assert.equal(stopRes.stopping, true)
    await waitUntil(async () => !(await controller.getSnapshot()).running)

    const hist = await readBackupHistory({ backupHistoryPath, auditPath })
    assert.equal(hist.total, 1)
    assert.equal(hist.items[0].outcome, 'stopped')
    assert.equal(hist.items[0].foldersScanned, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
