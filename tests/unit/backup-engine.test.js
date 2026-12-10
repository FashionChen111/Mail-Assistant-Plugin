import test from 'node:test'
import assert from 'node:assert/strict'
import { access, chmod, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ERROR_CODES, ExchangeError, isAbortError } from '../../src/errors.js'
import { BACKUP_INDEX_FILENAME, loadBackupIndex } from '../../src/backup/index-store.js'
import { rangeToSinceIso, runLocalBackup } from '../../src/backup/engine.js'

const RAW_FOLDERS = {
  rootId: 'root-1',
  folders: [
    { id: 'f-inbox', parentId: 'root-1', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-sent', parentId: 'root-1', name: '已发送', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-proj', parentId: 'root-1', name: '认证项目', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-widevine', parentId: 'f-proj', name: 'Widevine', folderClass: 'IPF.Note', isRootChild: false },
    { id: 'f-hr', parentId: 'root-1', name: '人事资料', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-hr-pay', parentId: 'f-hr', name: '薪资', folderClass: 'IPF.Note', isRootChild: false },
    { id: 'f-cal', parentId: 'root-1', name: '日历', folderClass: 'IPF.Appointment', isRootChild: true },
  ],
}

function makeFakeBackupEws({ pagesByFolder = {}, mimesById = {}, folders = RAW_FOLDERS, onCall } = {}) {
  const calls = {
    findFolders: 0,
    listFolderItemsPage: [],
    getItemMime: [],
  }

  return {
    calls,
    async findFolders(signal) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      calls.findFolders += 1
      onCall?.('findFolders', {})
      return folders
    },
    async listFolderItemsPage(folderId, opts = {}, signal) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      calls.listFolderItemsPage.push({ folderId, opts })
      onCall?.('listFolderItemsPage', { folderId, opts })
      const folderPages = pagesByFolder[folderId] ?? []
      const offset = Number(opts.offset ?? 0)
      const match = folderPages.find((p) => p.offset === offset)
      if (match) {
        if (match.error) throw match.error
        return {
          items: match.items ?? [],
          moreAvailable: Boolean(match.moreAvailable),
          nextOffset: match.nextOffset ?? (offset + (match.items?.length ?? 0)),
          totalCount: match.totalCount ?? (match.items?.length ?? 0),
        }
      }
      return { items: [], moreAvailable: false, nextOffset: offset, totalCount: 0 }
    },
    async getItemMime(emailId, signal) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      calls.getItemMime.push(emailId)
      onCall?.('getItemMime', { emailId })
      const entry = mimesById[emailId]
      if (!entry) {
        throw new ExchangeError(ERROR_CODES.EMAIL_001, '邮件不存在', { email_id: emailId })
      }
      if (entry instanceof Error) {
        throw entry
      }
      if (typeof entry === 'function') {
        return entry(emailId, signal)
      }
      return entry
    },
  }
}

test('runLocalBackup respects whitelist/blacklist ACLs, writes 0600 hierarchy, never mutates server, and retains deleted server emails', async () => {
  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-acl-'))
  try {
    const emlPayload1 = Buffer.from('Subject: Q4 Launch\r\nMessage-ID: <m1@corp>\r\n\r\nHello Inbox\r\n', 'utf8')
    const emlPayload2 = Buffer.from('Subject: Widevine Cert\r\nMessage-ID: <m2@corp>\r\n\r\nHello Project\r\n', 'utf8')
    const emlPayloadHr = Buffer.from('Subject: Payroll\r\nMessage-ID: <hr@corp>\r\n\r\nSecret HR\r\n', 'utf8')

    let currentPages = {
      'f-inbox': [
        {
          offset: 0,
          items: [
            {
              id: 'id-1',
              parentFolderId: 'f-inbox',
              subject: 'Q4: Launch/Plan',
              receivedTime: '2026-12-10T08:30:00.000Z',
              internetMessageId: '<m1@corp>',
              size: emlPayload1.byteLength,
            },
          ],
          moreAvailable: false,
        },
      ],
      'f-widevine': [
        {
          offset: 0,
          items: [
            {
              id: 'id-2',
              parentFolderId: 'f-widevine',
              subject: 'Widevine Cert',
              receivedTime: '2026-11-05T12:00:00.000Z',
              internetMessageId: '<m2@corp>',
              size: emlPayload2.byteLength,
            },
          ],
          moreAvailable: false,
        },
      ],
      'f-hr': [
        {
          offset: 0,
          items: [
            {
              id: 'id-hr',
              parentFolderId: 'f-hr',
              subject: 'Payroll',
              receivedTime: '2026-12-01T00:00:00.000Z',
              internetMessageId: '<hr@corp>',
              size: emlPayloadHr.byteLength,
            },
          ],
          moreAvailable: false,
        },
      ],
      'f-hr-pay': [
        {
          offset: 0,
          items: [
            {
              id: 'id-hr-pay',
              parentFolderId: 'f-hr-pay',
              subject: 'Bonus',
              receivedTime: '2026-12-01T00:00:00.000Z',
              internetMessageId: '<hr2@corp>',
              size: 100,
            },
          ],
          moreAvailable: false,
        },
      ],
    }

    const ewsClient = makeFakeBackupEws({
      pagesByFolder: currentPages,
      mimesById: {
        'id-1': {
          id: 'id-1',
          parentFolderId: 'f-inbox',
          subject: 'Q4: Launch/Plan',
          receivedTime: '2026-12-10T08:30:00.000Z',
          internetMessageId: '<m1@corp>',
          size: emlPayload1.byteLength,
          mimeBuffer: emlPayload1,
        },
        'id-2': {
          id: 'id-2',
          parentFolderId: 'f-widevine',
          subject: 'Widevine Cert',
          receivedTime: '2026-11-05T12:00:00.000Z',
          internetMessageId: '<m2@corp>',
          size: emlPayload2.byteLength,
          mimeBuffer: emlPayload2,
        },
        'id-hr': {
          id: 'id-hr',
          mimeBuffer: emlPayloadHr,
        },
      },
    })

    // 1. Whitelist mode: only 收件箱 and 认证项目/Widevine permitted
    const whitelistResult = await runLocalBackup({
      ewsClient,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱', '认证项目/Widevine'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 50 * 1024 * 1024 },
      backupDir,
      range: 'all',
    })

    assert.equal(whitelistResult.outcome, 'ok')
    assert.equal(whitelistResult.savedCount, 2)
    assert.equal(whitelistResult.skippedCount, 0)
    assert.equal(whitelistResult.failedCount, 0)
    assert.equal(whitelistResult.totalBytes, emlPayload1.byteLength + emlPayload2.byteLength)
    assert.equal(whitelistResult.foldersScanned, 2)
    assert.deepEqual(whitelistResult.failures, [])
    assert.deepEqual(ewsClient.calls.getItemMime.sort(), ['id-1', 'id-2'])

    const loadedIndex = await loadBackupIndex(backupDir)
    assert.equal(loadedIndex.byEmailId.size, 2)
    const entry1 = loadedIndex.byEmailId.get('id-1')
    const entry2 = loadedIndex.byEmailId.get('id-2')
    assert.match(entry1.relativePath, /^收件箱\/2026-12\/2026-12-10_Q4_ Launch_Plan_[0-9a-f]{8}\.eml$/)
    assert.match(entry2.relativePath, /^认证项目\/Widevine\/2026-11\/2026-11-05_Widevine Cert_[0-9a-f]{8}\.eml$/)

    const file1Path = join(backupDir, entry1.relativePath)
    const file2Path = join(backupDir, entry2.relativePath)
    assert.deepEqual(await readFile(file1Path), emlPayload1)
    assert.deepEqual(await readFile(file2Path), emlPayload2)

    const file1Stat = await stat(file1Path)
    assert.equal(file1Stat.mode & 0o777, 0o600)
    const monthDirStat = await stat(join(backupDir, '收件箱', '2026-12'))
    assert.equal(monthDirStat.mode & 0o777, 0o700)
    const indexStat = await stat(join(backupDir, BACKUP_INDEX_FILENAME))
    assert.equal(indexStat.mode & 0o777, 0o600)

    // 2. Blacklist mode excluding 人事资料 (must also exclude descendant 人事资料/薪资)
    // Plus server deletion simulation: id-1 removed from 收件箱 on server -> local .eml MUST be retained!
    delete currentPages['f-inbox'][0].items
    currentPages['f-inbox'][0].items = []
    const ewsBlacklist = makeFakeBackupEws({
      pagesByFolder: currentPages,
      mimesById: {},
    })
    const blacklistResult = await runLocalBackup({
      ewsClient: ewsBlacklist,
      readLiveState: async () => ({
        access: { mode: 'blacklist', folders: ['人事资料'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 50 * 1024 * 1024 },
      backupDir,
      range: 'all',
    })
    assert.equal(blacklistResult.outcome, 'ok')
    assert.equal(blacklistResult.savedCount, 0)
    assert.equal(blacklistResult.skippedCount, 1) // id-2 in Widevine
    assert.equal(blacklistResult.foldersScanned, 4) // 收件箱, 已发送, 认证项目, 认证项目/Widevine (not 人事资料, 人事资料/薪资, 日历)
    assert.ok(!ewsBlacklist.calls.listFolderItemsPage.some((c) => c.folderId === 'f-hr' || c.folderId === 'f-hr-pay'))
    // Retention-only: id-1 file is still on disk even though server no longer has it
    await access(file1Path)
    await access(file2Path)
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})

test('runLocalBackup paginates multi-page folders and passes rangeToSinceIso accurately', async () => {
  const now = new Date('2026-12-10T10:00:00.000Z')
  assert.equal(rangeToSinceIso('all', now), undefined)
  assert.equal(rangeToSinceIso('90d', now), '2026-09-11T10:00:00.000Z')
  assert.equal(rangeToSinceIso('365d', now), '2025-12-10T10:00:00.000Z')

  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-page-'))
  try {
    const pagesByFolder = {
      'f-inbox': [
        {
          offset: 0,
          moreAvailable: true,
          nextOffset: 2,
          items: [
            { id: 'p1-a', parentFolderId: 'f-inbox', subject: 'Page 1 A', receivedTime: '2026-12-09T01:00:00.000Z', internetMessageId: '<p1a@corp>', size: 10 },
            { id: 'p1-b', parentFolderId: 'f-inbox', subject: 'Page 1 B', receivedTime: '2026-12-08T01:00:00.000Z', internetMessageId: '<p1b@corp>', size: 10 },
          ],
        },
        {
          offset: 2,
          moreAvailable: false,
          nextOffset: 3,
          items: [
            { id: 'p2-a', parentFolderId: 'f-inbox', subject: 'Page 2 A', receivedTime: '2026-12-07T01:00:00.000Z', internetMessageId: '<p2a@corp>', size: 10 },
          ],
        },
      ],
    }

    const ewsClient = makeFakeBackupEws({
      pagesByFolder,
      mimesById: {
        'p1-a': { id: 'p1-a', subject: 'Page 1 A', receivedTime: '2026-12-09T01:00:00.000Z', internetMessageId: '<p1a@corp>', mimeBuffer: Buffer.from('a') },
        'p1-b': { id: 'p1-b', subject: 'Page 1 B', receivedTime: '2026-12-08T01:00:00.000Z', internetMessageId: '<p1b@corp>', mimeBuffer: Buffer.from('b') },
        'p2-a': { id: 'p2-a', subject: 'Page 2 A', receivedTime: '2026-12-07T01:00:00.000Z', internetMessageId: '<p2a@corp>', mimeBuffer: Buffer.from('c') },
      },
    })

    const res90 = await runLocalBackup({
      ewsClient,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 1024 * 1024 },
      backupDir,
      range: '90d',
      now,
    })

    assert.equal(res90.outcome, 'ok')
    assert.equal(res90.savedCount, 3)
    assert.equal(ewsClient.calls.listFolderItemsPage.length, 2)
    assert.equal(ewsClient.calls.listFolderItemsPage[0].opts.offset, 0)
    assert.equal(ewsClient.calls.listFolderItemsPage[0].opts.sinceIso, '2026-09-11T10:00:00.000Z')
    assert.equal(ewsClient.calls.listFolderItemsPage[1].opts.offset, 2)
    assert.equal(ewsClient.calls.listFolderItemsPage[1].opts.sinceIso, '2026-09-11T10:00:00.000Z')

    // Also verify range='all' passes sinceIso: undefined
    const ewsAll = makeFakeBackupEws({ pagesByFolder, mimesById: {} })
    const resAll = await runLocalBackup({
      ewsClient: ewsAll,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 1024 * 1024 },
      backupDir,
      range: 'all',
      now,
    })
    assert.equal(resAll.skippedCount, 3)
    assert.equal(ewsAll.calls.listFolderItemsPage[0].opts.sinceIso, undefined)
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})

test('dual-key deduplication skips moved emails when local file exists and self-heals when deleted from disk (Review Focus #3)', async () => {
  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-dedupe-'))
  try {
    const emlA = Buffer.from('Message-ID: <Msg-A@Corp>\r\n\r\nBody A\r\n')
    const emlB = Buffer.from('Message-ID: <Msg-B@Corp>\r\n\r\nBody B\r\n')

    // Run 1: both A and B in 收件箱
    const ews1 = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            items: [
              { id: 'id-a1', parentFolderId: 'f-inbox', subject: 'Alpha', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<Msg-A@Corp>', size: emlA.byteLength },
              { id: 'id-b1', parentFolderId: 'f-inbox', subject: 'Beta', receivedTime: '2026-12-10T02:00:00.000Z', internetMessageId: '<Msg-B@Corp>', size: emlB.byteLength },
            ],
          },
        ],
      },
      mimesById: {
        'id-a1': { id: 'id-a1', subject: 'Alpha', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<Msg-A@Corp>', mimeBuffer: emlA },
        'id-b1': { id: 'id-b1', subject: 'Beta', receivedTime: '2026-12-10T02:00:00.000Z', internetMessageId: '<Msg-B@Corp>', mimeBuffer: emlB },
      },
    })

    const r1 = await runLocalBackup({
      ewsClient: ews1,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 1024 * 1024 },
      backupDir,
    })
    assert.equal(r1.savedCount, 2)

    const idx1 = await loadBackupIndex(backupDir)
    const fileAPath = join(backupDir, idx1.byEmailId.get('id-a1').relativePath)
    const fileBPath = join(backupDir, idx1.byEmailId.get('id-b1').relativePath)

    // Run 2: Email A moved to 已发送 -> new emailId 'id-a2', normalized internetMessageId '  <msg-a@corp> '
    const ews2 = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            items: [
              { id: 'id-b1', parentFolderId: 'f-inbox', subject: 'Beta', receivedTime: '2026-12-10T02:00:00.000Z', internetMessageId: '<Msg-B@Corp>', size: emlB.byteLength },
            ],
          },
        ],
        'f-sent': [
          {
            offset: 0,
            items: [
              { id: 'id-a2', parentFolderId: 'f-sent', subject: 'Alpha', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '  <msg-a@corp> ', size: emlA.byteLength },
            ],
          },
        ],
      },
      mimesById: {},
    })
    const r2 = await runLocalBackup({
      ewsClient: ews2,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 1024 * 1024 },
      backupDir,
    })
    assert.equal(r2.savedCount, 0)
    assert.equal(r2.skippedCount, 2)
    assert.equal(ews2.calls.getItemMime.length, 0)

    // Run 3: Delete local .eml file for Email A; Email B stays untouched -> A must be re-downloaded!
    await unlink(fileAPath)
    const ews3 = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            items: [
              { id: 'id-b1', parentFolderId: 'f-inbox', subject: 'Beta', receivedTime: '2026-12-10T02:00:00.000Z', internetMessageId: '<Msg-B@Corp>', size: emlB.byteLength },
            ],
          },
        ],
        'f-sent': [
          {
            offset: 0,
            items: [
              { id: 'id-a2', parentFolderId: 'f-sent', subject: 'Alpha', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<msg-a@corp>', size: emlA.byteLength },
            ],
          },
        ],
      },
      mimesById: {
        'id-a2': { id: 'id-a2', subject: 'Alpha', receivedTime: '2026-12-10T01:00:00.000Z', internetMessageId: '<msg-a@corp>', mimeBuffer: emlA },
      },
    })

    const r3 = await runLocalBackup({
      ewsClient: ews3,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 1024 * 1024 },
      backupDir,
    })
    assert.equal(r3.savedCount, 1)
    assert.equal(r3.skippedCount, 1)
    assert.deepEqual(ews3.calls.getItemMime, ['id-a2'])

    const idx3 = await loadBackupIndex(backupDir)
    const restoredPath = join(backupDir, idx3.byEmailId.get('id-a2').relativePath)
    assert.match(idx3.byEmailId.get('id-a2').relativePath, /^已发送\/2026-12\//)
    assert.deepEqual(await readFile(restoredPath), emlA)
    assert.deepEqual(await readFile(fileBPath), emlB)
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})

test('per-item failures are isolated, capped at 20 metadata-only entries, and return partial outcome', async () => {
  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-partial-'))
  try {
    const items = []
    const mimesById = {}

    // Item 1: pre-download oversized (ATT_001 before getItemMime)
    items.push({ id: 'over-pre', parentFolderId: 'f-inbox', subject: 'Too Big Pre', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<pre@corp>', size: 2048 })
    // Item 2: post-download under-reported oversized (ATT_001 after getItemMime)
    items.push({ id: 'over-post', parentFolderId: 'f-inbox', subject: 'Too Big Post', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<post@corp>', size: 100 })
    mimesById['over-post'] = { id: 'over-post', subject: 'Too Big Post', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<post@corp>', mimeBuffer: Buffer.alloc(2048, 0x41) }
    // Items 3..25: missing item EMAIL_001 (23 more failures => 25 total failures)
    for (let i = 1; i <= 23; i += 1) {
      const id = `miss-${i}`
      items.push({ id, parentFolderId: 'f-inbox', subject: `Miss ${i}`, receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: `<miss-${i}@corp>`, size: 10 })
      mimesById[id] = new ExchangeError(ERROR_CODES.EMAIL_001, `Item ${i}\nSecretLine`, { rawBody: 'SECRET_BODY' })
    }
    // Item 26: valid email still succeeds!
    const validBuf = Buffer.from('Subject: Survivor\r\n\r\nOK\r\n')
    items.push({ id: 'ok-1', parentFolderId: 'f-inbox', subject: 'Survivor', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<ok1@corp>', size: validBuf.byteLength })
    mimesById['ok-1'] = { id: 'ok-1', subject: 'Survivor', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<ok1@corp>', mimeBuffer: validBuf }

    const ewsClient = makeFakeBackupEws({
      pagesByFolder: { 'f-inbox': [{ offset: 0, items }] },
      mimesById,
    })

    const res = await runLocalBackup({
      ewsClient,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 1024 },
      backupDir,
    })

    assert.equal(res.outcome, 'partial')
    assert.equal(res.savedCount, 1)
    assert.equal(res.failedCount, 25)
    assert.equal(res.failures.length, 20)
    assert.ok(!ewsClient.calls.getItemMime.includes('over-pre'))
    assert.ok(ewsClient.calls.getItemMime.includes('over-post'))
    assert.equal(res.failures[0].emailId, 'over-pre')
    assert.equal(res.failures[0].folder, '收件箱')
    assert.equal(res.failures[0].code, ERROR_CODES.ATT_001)
    assert.equal(res.failures[1].emailId, 'over-post')
    assert.equal(res.failures[1].code, ERROR_CODES.ATT_001)

    for (const f of res.failures) {
      assert.deepEqual(Object.keys(f).sort(), ['code', 'emailId', 'folder', 'message'])
      assert.ok(!f.message.includes('\n'))
      assert.ok(!JSON.stringify(f).includes('SECRET_BODY'))
    }
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})

test('emergencyLock mid-run, corrupt JSONL lines, path traversal index entries, AbortController, and AUTH_001 (Review Focus #4)', async () => {
  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-ctrl-'))
  try {
    // 1. Corrupt/truncated JSONL lines & path traversal entry in index are skipped gracefully
    const outsideFile = join(tmpdir(), `dsh-outside-${Date.now()}.eml`)
    await writeFile(outsideFile, 'outside', { mode: 0o600 })
    try {
      const validRel = '收件箱/2026-12/2026-12-10_Valid_11112222.eml'
      const indexPath = join(backupDir, BACKUP_INDEX_FILENAME)
      await writeFile(
        indexPath,
        [
          '',
          '{corrupt truncated line',
          '[1, 2, 3]',
          JSON.stringify({ emailId: 'evil-1', internetMessageId: '<evil1@corp>', relativePath: '../../etc/passwd' }),
          JSON.stringify({ emailId: 'evil-2', internetMessageId: '<evil2@corp>', relativePath: outsideFile }),
          JSON.stringify({ emailId: 'valid-0', internetMessageId: '<Valid0@Corp>', relativePath: validRel, size: 5 }),
          '{"emailId":"half"',
        ].join('\n'),
        { mode: 0o600 },
      )

      const idx = await loadBackupIndex(backupDir)
      assert.equal(idx.byEmailId.has('evil-1'), false)
      assert.equal(idx.byEmailId.has('evil-2'), false)
      assert.equal(idx.byEmailId.has('valid-0'), true)
      assert.equal(idx.byMessageId.has('<valid0@corp>'), true)
      assert.equal(await idx.hasBackedUpFile('evil-2', '<evil2@corp>'), false)
      // valid-0 file does not exist on disk yet -> false
      assert.equal(await idx.hasBackedUpFile('valid-0', '<valid0@corp>'), false)
    } finally {
      await rm(outsideFile, { force: true })
    }

    // Fresh subdir for lock/abort/auth tests
    const runDir = join(backupDir, 'run')

    // 2. Toggling emergencyLock: true mid-run halts before next page with PERM_001 while preserving page 1 files
    let emergencyLock = false
    const buf1 = Buffer.from('Message-ID: <lock1@corp>\r\n\r\n1')
    const buf2 = Buffer.from('Message-ID: <lock2@corp>\r\n\r\n2')
    const lockEws = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            moreAvailable: true,
            nextOffset: 1,
            items: [
              { id: 'lock-1', parentFolderId: 'f-inbox', subject: 'Lock 1', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock1@corp>', size: buf1.byteLength },
            ],
          },
          {
            offset: 1,
            moreAvailable: false,
            items: [
              { id: 'lock-2', parentFolderId: 'f-inbox', subject: 'Lock 2', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock2@corp>', size: buf2.byteLength },
            ],
          },
        ],
      },
      mimesById: {
        'lock-1': () => {
          emergencyLock = true // toggled mid-run!
          return { id: 'lock-1', subject: 'Lock 1', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock1@corp>', mimeBuffer: buf1 }
        },
        'lock-2': { id: 'lock-2', subject: 'Lock 2', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock2@corp>', mimeBuffer: buf2 },
      },
    })

    await assert.rejects(
      () => runLocalBackup({
        ewsClient: lockEws,
        readLiveState: async () => ({
          access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock },
        }),
        limits: { maxEmailExportBytes: 1024 * 1024 },
        backupDir: runDir,
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    assert.deepEqual(lockEws.calls.getItemMime, ['lock-1'])
    const idxAfterLock = await loadBackupIndex(runDir)
    assert.equal(idxAfterLock.byEmailId.has('lock-1'), true)
    assert.equal(idxAfterLock.byEmailId.has('lock-2'), false)
    assert.deepEqual(await readFile(join(runDir, idxAfterLock.byEmailId.get('lock-1').relativePath)), buf1)

    // 3. AbortController: pre-aborted makes 0 EWS calls; mid-run abort throws raw AbortError, keeps already-saved files intact, and next run resumes
    const preAc = new AbortController()
    preAc.abort()
    const preAbortEws = makeFakeBackupEws()
    await assert.rejects(
      () => runLocalBackup({
        ewsClient: preAbortEws,
        readLiveState: async () => ({
          access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
        }),
        limits: { maxEmailExportBytes: 1024 * 1024 },
        backupDir: runDir,
        signal: preAc.signal,
      }),
      (err) => isAbortError(err),
    )
    assert.equal(preAbortEws.calls.findFolders, 0)

    const ac = new AbortController()
    const buf3 = Buffer.from('Message-ID: <lock3@corp>\r\n\r\n3')
    const progressEvents = []
    const abortEws = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            moreAvailable: false,
            items: [
              { id: 'lock-1', parentFolderId: 'f-inbox', subject: 'Lock 1', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock1@corp>', size: buf1.byteLength },
              { id: 'lock-2', parentFolderId: 'f-inbox', subject: 'Lock 2', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock2@corp>', size: buf2.byteLength },
              { id: 'lock-3', parentFolderId: 'f-inbox', subject: 'Lock 3', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock3@corp>', size: buf3.byteLength },
            ],
          },
        ],
      },
      mimesById: {
        'lock-2': { id: 'lock-2', subject: 'Lock 2', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock2@corp>', mimeBuffer: buf2 },
        'lock-3': { id: 'lock-3', subject: 'Lock 3', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock3@corp>', mimeBuffer: buf3 },
      },
    })

    await assert.rejects(
      () => runLocalBackup({
        ewsClient: abortEws,
        readLiveState: async () => ({
          access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
        }),
        limits: { maxEmailExportBytes: 1024 * 1024 },
        backupDir: runDir,
        signal: ac.signal,
        onProgress(evt) {
          progressEvents.push(evt)
          if (evt.savedCount === 1) {
            ac.abort()
          }
        },
      }),
      (err) => isAbortError(err),
    )
    assert.deepEqual(abortEws.calls.getItemMime, ['lock-2']) // lock-1 skipped, lock-3 aborted before call
    assert.ok(progressEvents.some((e) => e.phase === 'downloading' && e.savedCount === 1))

    // Resume after abort: lock-1 and lock-2 skipped, only lock-3 downloaded
    const resumeEws = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            moreAvailable: false,
            items: [
              { id: 'lock-1', parentFolderId: 'f-inbox', subject: 'Lock 1', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock1@corp>', size: buf1.byteLength },
              { id: 'lock-2', parentFolderId: 'f-inbox', subject: 'Lock 2', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock2@corp>', size: buf2.byteLength },
              { id: 'lock-3', parentFolderId: 'f-inbox', subject: 'Lock 3', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock3@corp>', size: buf3.byteLength },
            ],
          },
        ],
      },
      mimesById: {
        'lock-3': { id: 'lock-3', subject: 'Lock 3', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<lock3@corp>', mimeBuffer: buf3 },
      },
    })
    const resumed = await runLocalBackup({
      ewsClient: resumeEws,
      readLiveState: async () => ({
        access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
      }),
      limits: { maxEmailExportBytes: 1024 * 1024 },
      backupDir: runDir,
    })
    assert.equal(resumed.outcome, 'ok')
    assert.equal(resumed.savedCount, 1)
    assert.equal(resumed.skippedCount, 2)
    assert.deepEqual(resumeEws.calls.getItemMime, ['lock-3'])

    // 4. AUTH_001 aborts immediately without continuing to later items/folders
    const authEws = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            items: [
              { id: 'auth-fail', parentFolderId: 'f-inbox', subject: 'Auth Fail', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<af@corp>', size: 10 },
              { id: 'after-auth', parentFolderId: 'f-inbox', subject: 'After Auth', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<aa@corp>', size: 10 },
            ],
          },
        ],
      },
      mimesById: {
        'auth-fail': new ExchangeError(ERROR_CODES.AUTH_001, 'Auth expired'),
        'after-auth': { id: 'after-auth', mimeBuffer: Buffer.from('ok') },
      },
    })
    await assert.rejects(
      () => runLocalBackup({
        ewsClient: authEws,
        readLiveState: async () => ({
          access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
        }),
        limits: { maxEmailExportBytes: 1024 * 1024 },
        backupDir: runDir,
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
    )
    assert.deepEqual(authEws.calls.getItemMime, ['auth-fail'])
    assert.equal(authEws.calls.listFolderItemsPage.length, 1)
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})

test('live ACL revocation mid-run, empty internetMessageId isolation, symlink containment, and initial lock fail-closed', async () => {
  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-edge-'))
  try {
    // 1. Initial emergencyLock=true fails closed with 0 EWS calls
    const lockedEws = makeFakeBackupEws()
    await assert.rejects(
      () => runLocalBackup({
        ewsClient: lockedEws,
        readLiveState: async () => ({
          access: { mode: 'blacklist', folders: [], emergencyLock: true },
        }),
        backupDir,
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    assert.equal(lockedEws.calls.findFolders, 0)

    // 2. Rejects filesystem root as backupDir
    await assert.rejects(
      () => runLocalBackup({
        ewsClient: lockedEws,
        readLiveState: async () => ({
          access: { mode: 'blacklist', folders: [], emergencyLock: false },
        }),
        backupDir: '/',
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
    )

    // 3. Live ACL update mid-run blacklists 已发送 before scanning it, and empty internetMessageId items do not collide
    let denySent = false
    const bufNoMsg1 = Buffer.from('No message id 1')
    const bufNoMsg2 = Buffer.from('No message id 2')
    const aclEws = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            items: [
              { id: 'nomsg-1', parentFolderId: 'f-inbox', subject: 'NoMsg 1', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '', size: bufNoMsg1.byteLength },
              { id: 'nomsg-2', parentFolderId: 'f-inbox', subject: 'NoMsg 2', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '', size: bufNoMsg2.byteLength },
            ],
          },
        ],
        'f-sent': [
          {
            offset: 0,
            items: [
              { id: 'sent-1', parentFolderId: 'f-sent', subject: 'Should Skip Folder', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<s1@corp>', size: 10 },
            ],
          },
        ],
      },
      mimesById: {
        'nomsg-1': () => {
          denySent = true
          return { id: 'nomsg-1', subject: 'NoMsg 1', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '', mimeBuffer: bufNoMsg1 }
        },
        'nomsg-2': { id: 'nomsg-2', subject: 'NoMsg 2', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '', mimeBuffer: bufNoMsg2 },
        'sent-1': { id: 'sent-1', mimeBuffer: Buffer.from('should not download') },
      },
    })

    const res = await runLocalBackup({
      ewsClient: aclEws,
      readLiveState: async () => ({
        access: {
          mode: 'whitelist',
          folders: denySent ? ['收件箱'] : ['收件箱', '已发送'],
          emergencyLock: false,
        },
      }),
      backupDir,
    })
    assert.equal(res.outcome, 'ok')
    assert.equal(res.savedCount, 2)
    assert.equal(res.foldersScanned, 1)
    assert.ok(!aclEws.calls.listFolderItemsPage.some((c) => c.folderId === 'f-sent'))

    // 4. Symlink inside backupDir pointing outside fails containment check in hasBackedUpFile
    const outsideTarget = join(tmpdir(), `dsh-sym-target-${Date.now()}.eml`)
    await writeFile(outsideTarget, 'outside secret', { mode: 0o600 })
    try {
      const linkRel = 'sym-escape.eml'
      await symlink(outsideTarget, join(backupDir, linkRel))
      const idx = await loadBackupIndex(backupDir)
      await idx.append({
        emailId: 'sym-1',
        internetMessageId: '<sym1@corp>',
        relativePath: linkRel,
        size: 14,
      })
      assert.equal(await idx.hasBackedUpFile('sym-1', '<sym1@corp>'), false)
    } finally {
      await rm(outsideTarget, { force: true })
    }
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})

test('runLocalBackup throws AbortError before emitting done when aborted on final item or empty scan', async () => {
  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-final-abort-'))
  try {
    // 1. Abort triggered inside onProgress on the last (and only) item
    const acFinal = new AbortController()
    const buf = Buffer.from('Message-ID: <final@corp>\r\n\r\nFinal item\r\n')
    const phases = []
    const ewsFinal = makeFakeBackupEws({
      pagesByFolder: {
        'f-inbox': [
          {
            offset: 0,
            moreAvailable: false,
            items: [
              { id: 'final-1', parentFolderId: 'f-inbox', subject: 'Final', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<final@corp>', size: buf.byteLength },
            ],
          },
        ],
      },
      mimesById: {
        'final-1': { id: 'final-1', subject: 'Final', receivedTime: '2026-12-10T00:00:00.000Z', internetMessageId: '<final@corp>', mimeBuffer: buf },
      },
    })

    await assert.rejects(
      () => runLocalBackup({
        ewsClient: ewsFinal,
        readLiveState: async () => ({
          access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false },
        }),
        backupDir,
        signal: acFinal.signal,
        onProgress(evt) {
          phases.push(evt.phase)
          if (evt.savedCount === 1) {
            acFinal.abort()
          }
        },
      }),
      (err) => isAbortError(err),
    )
    assert.ok(!phases.includes('done'))

    // 2. Abort triggered during fetchMailFolders when mock returns empty folders without throwing
    const acEmpty = new AbortController()
    const emptyPhases = []
    const ewsEmptyAfterAbort = {
      async findFolders() {
        acEmpty.abort()
        return { rootId: 'root-1', folders: [] }
      },
      async listFolderItemsPage() {
        throw new Error('should not be called')
      },
      async getItemMime() {
        throw new Error('should not be called')
      },
    }

    await assert.rejects(
      () => runLocalBackup({
        ewsClient: ewsEmptyAfterAbort,
        readLiveState: async () => ({
          access: { mode: 'blacklist', folders: [], emergencyLock: false },
        }),
        backupDir,
        signal: acEmpty.signal,
        onProgress(evt) {
          emptyPhases.push(evt.phase)
        },
      }),
      (err) => isAbortError(err),
    )
    assert.ok(!emptyPhases.includes('done'))
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})

test('loadBackupIndex repairs missing trailing newline before first append and preserves pre-existing backupDir permissions', async () => {
  const backupDir = await mkdtemp(join(tmpdir(), 'dsh-backup-index-eof-'))
  try {
    await chmod(backupDir, 0o755)
    const indexPath = join(backupDir, BACKUP_INDEX_FILENAME)
    await writeFile(
      indexPath,
      `${JSON.stringify({
        emailId: 'prior-1',
        internetMessageId: '<prior1@corp>',
        relativePath: '收件箱/2026-12/prior.eml',
        size: 12,
      })}\n{"emailId":"truncated-crash"`,
      { mode: 0o600 },
    )

    const idx = await loadBackupIndex(backupDir)
    assert.equal(idx.byEmailId.has('prior-1'), true)

    // Appending concurrently after truncated EOF line must separate cleanly with a single leading newline
    await Promise.all([
      idx.append({
        emailId: 'post-1',
        internetMessageId: '<post1@corp>',
        relativePath: '收件箱/2026-12/post1.eml',
        size: 20,
      }),
      idx.append({
        emailId: 'post-2',
        internetMessageId: '<post2@corp>',
        relativePath: '收件箱/2026-12/post2.eml',
        size: 30,
      }),
    ])

    const rawAfter = await readFile(indexPath, 'utf8')
    assert.ok(rawAfter.endsWith('\n'))
    const lines = rawAfter.split('\n').filter(Boolean)
    assert.equal(lines.length, 4)

    const reloaded = await loadBackupIndex(backupDir)
    assert.equal(reloaded.byEmailId.has('prior-1'), true)
    assert.equal(reloaded.byEmailId.has('post-1'), true)
    assert.equal(reloaded.byEmailId.has('post-2'), true)
    assert.equal(reloaded.byMessageId.has('<post1@corp>'), true)
    assert.equal(reloaded.byMessageId.has('<post2@corp>'), true)

    // Pre-existing directory permissions must NOT be forcefully chmodded to 0700, while index stays 0600
    assert.equal((await stat(backupDir)).mode & 0o777, 0o755)
    assert.equal((await stat(indexPath)).mode & 0o777, 0o600)
  } finally {
    await rm(backupDir, { recursive: true, force: true })
  }
})
