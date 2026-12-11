import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  MAX_BACKUP_HISTORY_ENTRIES,
  formatBackupHistoryRecord,
  createBackupHistoryLogger,
  readBackupHistory,
} from '../../src/backup/history.js'
import { createAuditLogger } from '../../src/security/audit.js'

test('formatBackupHistoryRecord enforces strict metadata allowlist, caps failures at 20, and strips secrets/bodies', () => {
  assert.equal(MAX_BACKUP_HISTORY_ENTRIES, 200)

  const rawFailures = Array.from({ length: 25 }, (_, i) => ({
    emailId: `mail-${i}`,
    folder: `收件箱/子目录-${i}`,
    code: 'ATT_001',
    message: `line1\nline2\t${'x'.repeat(250)}`,
    body_text: 'FAILURE_SECRET_BODY',
    password: 'FAILURE_SECRET_PASSWORD',
  }))

  const rec = formatBackupHistoryRecord({
    ts: '2026-12-11T02:00:42.000Z',
    startedAt: '2026-12-11T02:00:00.000Z',
    elapsedMs: 42123.6,
    trigger: 'scheduled',
    outcome: 'partial',
    errorCode: 'PARTIAL',
    errorMessage: '1 item skipped\nfor size',
    range: '90d',
    backupDir: '/Users/alice/Mail-Assistant-Backup',
    savedCount: 18,
    skippedCount: 120,
    failedCount: 25,
    totalBytes: 14_200_000,
    foldersScanned: 6,
    failures: rawFailures,
    password: 'TOP_SECRET_PASSWORD',
    body_text: 'CONFIDENTIAL_BODY',
    mimeBuffer: 'RAW_MIME_SECRET',
    subject: 'CONFIDENTIAL_SUBJECT',
    content_base64: 'U0VDUkVUX0JBU0U2NA==',
  })

  assert.equal(rec.ts, '2026-12-11T02:00:42.000Z')
  assert.equal(rec.startedAt, '2026-12-11T02:00:00.000Z')
  assert.equal(rec.elapsedMs, 42124)
  assert.equal(rec.trigger, 'scheduled')
  assert.equal(rec.outcome, 'partial')
  assert.equal(rec.errorCode, 'PARTIAL')
  assert.equal(rec.errorMessage, '1 item skipped for size')
  assert.equal(rec.range, '90d')
  assert.equal(rec.backupDir, '/Users/alice/Mail-Assistant-Backup')
  assert.equal(rec.savedCount, 18)
  assert.equal(rec.skippedCount, 120)
  assert.equal(rec.failedCount, 25)
  assert.equal(rec.totalBytes, 14_200_000)
  assert.equal(rec.foldersScanned, 6)
  assert.equal(rec.source, 'backup')
  assert.equal(rec.failures.length, 20)
  assert.equal(rec.failures[0].emailId, 'mail-0')
  assert.equal(rec.failures[0].folder, '收件箱/子目录-0')
  assert.equal(rec.failures[0].code, 'ATT_001')
  assert.ok(rec.failures[0].message.length <= 200)
  assert.equal(rec.failures[0].message.includes('\n'), false)

  const serialized = JSON.stringify(rec)
  assert.doesNotMatch(
    serialized,
    /TOP_SECRET_PASSWORD|CONFIDENTIAL_BODY|RAW_MIME_SECRET|CONFIDENTIAL_SUBJECT|U0VDUkVUX0JBU0U2NA==|FAILURE_SECRET_BODY|FAILURE_SECRET_PASSWORD/,
  )
})

test('createBackupHistoryLogger writes 0600 JSONL, serializes concurrent logs, and compacts at rolling cap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-bhist-'))
  try {
    const subDir = join(dir, 'nested')
    const historyPath = join(subDir, 'backup-history.jsonl')
    const logger = createBackupHistoryLogger(historyPath, { maxEntries: 12, compactThreshold: 16 })

    await Promise.all(
      Array.from({ length: 22 }, (_, i) =>
        logger.log({
          ts: new Date(Date.UTC(2026, 11, 1, 2, 0, i)).toISOString(),
          startedAt: new Date(Date.UTC(2026, 11, 1, 1, 59, i)).toISOString(),
          elapsedMs: 1000 + i,
          trigger: i % 2 === 0 ? 'manual' : 'scheduled',
          outcome: 'ok',
          range: 'all',
          backupDir: '/tmp/backups',
          savedCount: i + 1,
          skippedCount: 10,
          failedCount: 0,
          totalBytes: 1024 * (i + 1),
          foldersScanned: 3,
        }),
      ),
    )

    const fileStat = await stat(historyPath)
    assert.equal(fileStat.mode & 0o777, 0o600)
    const dirStat = await stat(subDir)
    assert.equal(dirStat.mode & 0o777, 0o700)

    const rawLines = (await readFile(historyPath, 'utf8')).trim().split('\n')
    assert.ok(rawLines.length <= 16, `expected compaction near cap, got ${rawLines.length}`)
    for (const line of rawLines) {
      assert.doesNotThrow(() => JSON.parse(line))
    }

    const page = await readBackupHistory({ backupHistoryPath: historyPath, limit: 50, maxEntries: 12 })
    assert.equal(page.total, 12)
    assert.equal(page.unfilteredTotal, 12)
    assert.equal(page.items[0].savedCount, 22)
    assert.equal(page.items[11].savedCount, 11)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readBackupHistory handles ENOENT, corrupt lines, legacy audit.jsonl merge, deduplication, filtering, search, and pagination', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-bhist-merge-'))
  try {
    const historyPath = join(dir, 'backup-history.jsonl')
    const auditPath = join(dir, 'audit.jsonl')

    // ENOENT returns clean empty result
    const empty = await readBackupHistory({ backupHistoryPath: historyPath, auditPath })
    assert.deepEqual(empty, {
      items: [],
      total: 0,
      unfilteredTotal: 0,
      hasMore: false,
      stats: {
        totalRuns: 0,
        totalSaved: 0,
        totalBytes: 0,
        issueRuns: 0,
        manualRuns: 0,
        scheduledRuns: 0,
      },
    })

    const audit = createAuditLogger(auditPath)
    const logger = createBackupHistoryLogger(historyPath, { auditPath })

    // Legacy audit-only local_backup records (all outcome mappings) + non-backup audit action that MUST be ignored
    await audit.log({ ts: '2026-12-10T01:00:00.000Z', action: 'read_email', folder: '收件箱', emailId: 'e1', outcome: 'ok', elapsedMs: 12 })
    await audit.log({ ts: '2026-12-10T02:00:00.000Z', action: 'local_backup', outcome: 'ok', code: null, count: 5, elapsedMs: 1200 })
    await audit.log({ ts: '2026-12-10T03:00:00.000Z', action: 'local_backup', outcome: 'ok', code: 'PARTIAL', count: 4, elapsedMs: 1800 })
    await audit.log({ ts: '2026-12-10T04:00:00.000Z', action: 'local_backup', outcome: 'error', code: 'ABORTED', count: 2, elapsedMs: 900 })
    await audit.log({ ts: '2026-12-10T05:00:00.000Z', action: 'local_backup', outcome: 'denied', code: 'PERM_001', count: 0, elapsedMs: 25 })
    await audit.log({ ts: '2026-12-10T06:00:00.000Z', action: 'local_backup', outcome: 'error', code: 'NET_001', count: 0, elapsedMs: 500 })

    // Shared ts written to BOTH audit.jsonl and backup-history.jsonl -> must deduplicate keeping source: 'backup'
    const sharedTs = '2026-12-10T07:00:00.000Z'
    await audit.log({ ts: sharedTs, action: 'local_backup', outcome: 'ok', code: 'PARTIAL', count: 10, elapsedMs: 3200 })
    await logger.log({
      ts: sharedTs,
      startedAt: '2026-12-10T06:59:56.800Z',
      elapsedMs: 3200,
      trigger: 'scheduled',
      outcome: 'partial',
      errorCode: 'PARTIAL',
      errorMessage: '',
      range: '90d',
      backupDir: '/Users/alice/Mail-Backup-Work',
      savedCount: 10,
      skippedCount: 40,
      failedCount: 1,
      totalBytes: 5000,
      foldersScanned: 4,
      failures: [{ emailId: 'big-1', folder: '认证项目/Widevine', code: 'ATT_001', message: 'Exceeds 50 MiB' }],
    })

    await logger.log({
      ts: '2026-12-10T08:00:00.000Z',
      startedAt: '2026-12-10T07:59:58.000Z',
      elapsedMs: 2000,
      trigger: 'manual',
      outcome: 'ok',
      range: '365d',
      backupDir: '/Users/alice/Mail-Backup-Personal',
      savedCount: 7,
      skippedCount: 2,
      failedCount: 0,
      totalBytes: 2500,
      foldersScanned: 2,
    })

    // Append corrupt/truncated lines + missing ts row
    await appendFile(historyPath, '{truncated json\n{"trigger":"manual","outcome":"ok"}\n', 'utf8')
    await appendFile(auditPath, '{corrupt audit\n{"action":"local_backup","outcome":"ok"}\n', 'utf8')

    const all = await readBackupHistory({ backupHistoryPath: historyPath, auditPath, limit: 50 })
    // 5 audit-only local_backup + 2 rich backup-history entries (sharedTs deduped) = 7 total
    assert.equal(all.total, 7)
    assert.equal(all.unfilteredTotal, 7)
    assert.equal(all.hasMore, false)

    // Verify newest-first order and deduplication
    assert.equal(all.items[0].ts, '2026-12-10T08:00:00.000Z')
    assert.equal(all.items[0].source, 'backup')
    assert.equal(all.items[1].ts, sharedTs)
    assert.equal(all.items[1].source, 'backup')
    assert.equal(all.items[1].backupDir, '/Users/alice/Mail-Backup-Work')

    // Verify legacy audit outcome mapping & trigger === ''
    const byTs = new Map(all.items.map((x) => [x.ts, x]))
    assert.equal(byTs.get('2026-12-10T02:00:00.000Z').outcome, 'ok')
    assert.equal(byTs.get('2026-12-10T02:00:00.000Z').savedCount, 5)
    assert.equal(byTs.get('2026-12-10T02:00:00.000Z').trigger, '')
    assert.equal(byTs.get('2026-12-10T03:00:00.000Z').outcome, 'partial')
    assert.equal(byTs.get('2026-12-10T04:00:00.000Z').outcome, 'stopped')
    assert.equal(byTs.get('2026-12-10T05:00:00.000Z').outcome, 'denied')
    assert.equal(byTs.get('2026-12-10T06:00:00.000Z').outcome, 'error')

    // Aggregate stats: totalRuns=7, totalSaved=5+4+2+0+0+10+7=28, totalBytes=7500, issueRuns=partial(2)+denied(1)+error(1)=4, manual=1, scheduled=1
    assert.deepEqual(all.stats, {
      totalRuns: 7,
      totalSaved: 28,
      totalBytes: 7500,
      issueRuns: 4,
      manualRuns: 1,
      scheduledRuns: 1,
    })

    // Filters
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, filter: 'manual' })).total, 1)
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, filter: 'scheduled' })).total, 1)
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, filter: 'ok' })).total, 2)
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, filter: 'partial' })).total, 2)
    // failed filter matches error + denied + stopped = 3
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, filter: 'failed' })).total, 3)

    // Case-insensitive search across backupDir, range, errorCode, and failures metadata
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, q: 'widevine' })).total, 1)
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, q: 'att_001' })).total, 1)
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, q: 'personal' })).total, 1)
    assert.equal((await readBackupHistory({ backupHistoryPath: historyPath, auditPath, q: 'perm_001' })).total, 1)

    // Pagination
    const p1 = await readBackupHistory({ backupHistoryPath: historyPath, auditPath, limit: 3, offset: 0 })
    assert.equal(p1.items.length, 3)
    assert.equal(p1.total, 7)
    assert.equal(p1.hasMore, true)
    const p2 = await readBackupHistory({ backupHistoryPath: historyPath, auditPath, limit: 3, offset: 6 })
    assert.equal(p2.items.length, 1)
    assert.equal(p2.hasMore, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('clear() hides backup-history and audit local_backup entries under clock skew, prevents cap resurrection, and preserves audit.jsonl', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-bhist-clear-'))
  try {
    const historyPath = join(dir, 'backup-history.jsonl')
    const auditPath = join(dir, 'audit.jsonl')
    const audit = createAuditLogger(auditPath)
    const logger = createBackupHistoryLogger(historyPath, { auditPath, maxEntries: 8, compactThreshold: 12 })

    // Write 14 shared runs -> compacted to <= 8; older audit rows must NOT resurrect past rolling cap
    for (let i = 0; i < 14; i++) {
      const ts = new Date(Date.UTC(2026, 11, 10, 1, 0, i)).toISOString()
      await audit.log({ ts, action: 'local_backup', outcome: 'ok', count: i, elapsedMs: 100 })
      await logger.log({
        ts,
        elapsedMs: 100,
        trigger: 'scheduled',
        outcome: 'ok',
        range: 'all',
        backupDir: '/tmp/b',
        savedCount: i,
        skippedCount: 0,
        failedCount: 0,
        totalBytes: 512,
        foldersScanned: 1,
      })
    }

    const capped = await readBackupHistory({ backupHistoryPath: historyPath, auditPath, limit: 50, maxEntries: 8 })
    assert.equal(capped.total, 8)
    assert.equal(capped.items.every((x) => x.source === 'backup'), true, 'compacted audit entries must not resurrect past maxEntries')

    // Add future-skewed audit entry, then clear()
    await audit.log({ ts: '2099-01-01T00:00:00.000Z', action: 'local_backup', outcome: 'ok', count: 1, elapsedMs: 50 })
    const auditBeforeClear = await readFile(auditPath, 'utf8')

    const { clearedAt } = await logger.clear()
    assert.ok(Date.parse(clearedAt) >= Date.parse('2099-01-01T00:00:00.000Z'))
    assert.equal((await stat(historyPath)).mode & 0o777, 0o600)

    const afterClear = await readBackupHistory({ backupHistoryPath: historyPath, auditPath })
    assert.equal(afterClear.total, 0)
    assert.equal(afterClear.stats.totalRuns, 0)

    // Underlying audit.jsonl must remain 100% untouched
    assert.equal(await readFile(auditPath, 'utf8'), auditBeforeClear)

    // Subsequent entry appended AFTER clear() with an earlier (NTP-corrected) clock timestamp must remain visible
    await logger.log({
      ts: '2026-12-11T08:00:00.000Z',
      elapsedMs: 300,
      trigger: 'manual',
      outcome: 'ok',
      range: '90d',
      backupDir: '/tmp/post-clear',
      savedCount: 3,
      skippedCount: 1,
      failedCount: 0,
      totalBytes: 900,
      foldersScanned: 2,
    })

    const afterPostClear = await readBackupHistory({ backupHistoryPath: historyPath, auditPath })
    assert.equal(afterPostClear.total, 1)
    assert.equal(afterPostClear.items[0].backupDir, '/tmp/post-clear')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
