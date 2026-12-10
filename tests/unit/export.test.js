import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import ews from '../../dist/ews.cjs'
import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { createEwsClient } from '../../src/ews/connection.js'
import {
  sanitizeFilenameSegment,
  sanitizeFolderSegments,
  buildReadableEmlFilename,
  writeBufferAtomic0600,
  exportEmailMime,
} from '../../src/ews/export.js'

const RAW_FOLDERS = {
  rootId: 'root-1',
  folders: [
    { id: 'f-inbox', parentId: 'root-1', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-sent', parentId: 'root-1', name: '已发送', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-hr', parentId: 'root-1', name: '人事资料', folderClass: 'IPF.Note', isRootChild: true },
  ],
}

const DEFAULT_STATE = {
  access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
}

const DEFAULT_LIMITS = {
  maxEmailExportBytes: 50 * 1024 * 1024,
  maxAttachmentBytes: 25 * 1024 * 1024,
}

test('sanitizeFilenameSegment, sanitizeFolderSegments, and buildReadableEmlFilename neutralize hostile paths and names (Review Focus #1)', () => {
  // Path traversal & illegal characters
  const trav = sanitizeFilenameSegment('../../etc/passwd')
  assert.ok(!trav.includes('/') && !trav.includes('\\') && !trav.includes('..'))
  assert.equal(sanitizeFilenameSegment('../'), 'untitled')
  assert.equal(sanitizeFilenameSegment('../../..'), 'untitled')
  assert.equal(sanitizeFilenameSegment('<>:"/\\|?*'), 'untitled')

  const mixedIllegal = sanitizeFilenameSegment('Q1<Report>: "Alpha"/Beta\\Gamma|Delta?Eta*Zeta')
  assert.doesNotMatch(mixedIllegal, /[<>:"/\\|?*]/)

  // Windows reserved device names (bare and with extension, case-insensitive)
  assert.equal(sanitizeFilenameSegment('CON'), '_CON')
  assert.equal(sanitizeFilenameSegment('con'), '_con')
  assert.equal(sanitizeFilenameSegment('NUL.txt'), '_NUL.txt')
  assert.equal(sanitizeFilenameSegment('prn.eml'), '_prn.eml')
  assert.equal(sanitizeFilenameSegment('COM1'), '_COM1')
  assert.equal(sanitizeFilenameSegment('lpt9.log'), '_lpt9.log')

  // Control chars, whitespace, trailing dots/spaces
  assert.equal(sanitizeFilenameSegment('hello\x00\x07\n\tworld\x7f'), 'hello world')
  assert.equal(sanitizeFilenameSegment('draft report. . .  '), 'draft report')
  assert.equal(sanitizeFilenameSegment('   '), 'untitled')
  assert.equal(sanitizeFilenameSegment(null, 'fallback-name'), 'fallback-name')

  // 300-char CJK subject & surrogate pair safety
  const cjk300 = '邮件主题测试'.repeat(50) // 300 CJK chars
  const truncatedCjk = sanitizeFilenameSegment(cjk300, 'untitled', 80)
  assert.equal(Array.from(truncatedCjk).length, 80)

  const emoji = '🚀'.repeat(100)
  const truncatedEmoji = sanitizeFilenameSegment(emoji, 'untitled', 10)
  assert.equal(Array.from(truncatedEmoji).length, 10)
  assert.equal(truncatedEmoji, '🚀'.repeat(10))

  // Folder segment sanitization
  assert.deepEqual(sanitizeFolderSegments('认证项目/Widevine'), ['认证项目', 'Widevine'])
  const hostileFolders = sanitizeFolderSegments('../../CON/NUL.txt/a<b:c>/trailing. ./..')
  assert.deepEqual(hostileFolders, ['_CON', '_NUL.txt', 'a_b_c_', 'trailing'])
  assert.deepEqual(sanitizeFolderSegments(''), [])

  // buildReadableEmlFilename formatting, fallback, hash, and Linux-safe UTF-8 byte cap
  const plainName = buildReadableEmlFilename({
    subject: 'CON',
    receivedTime: '2026-12-10T08:15:30.000Z',
    hashSeed: '<msg-1@corp>',
    includeHash: false,
  })
  assert.equal(plainName, '2026-12-10__CON.eml')
  assert.ok(plainName.endsWith('.eml'))

  const hashedName = buildReadableEmlFilename({
    subject: '../../NUL.txt<>:"/\\|?*',
    receivedTime: '2026-12-10T23:59:59.000Z',
    hashSeed: '<msg-1@corp>',
    includeHash: true,
  })
  assert.match(hashedName, /^2026-12-10_.*_[0-9a-f]{8}\.eml$/)
  assert.doesNotMatch(hashedName, /[<>:"/\\|?*\x00-\x1f\x7f]/)
  assert.ok(!hashedName.includes('..'))

  const undated = buildReadableEmlFilename({
    subject: '',
    receivedTime: 'not-a-date',
    includeHash: false,
  })
  assert.equal(undated, 'undated_untitled.eml')

  const longCjkFilename = buildReadableEmlFilename({
    subject: cjk300,
    receivedTime: '2026-12-10T01:00:00.000Z',
    hashSeed: 'seed-1',
    includeHash: true,
  })
  assert.ok(longCjkFilename.endsWith('.eml'))
  assert.ok(Buffer.byteLength(longCjkFilename, 'utf8') <= 255)
})

test('exportEmailMime enforces pre-download and post-download size limits and rejects empty MIME without writing files (Review Focus #2)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-eml-limit-'))
  try {
    const cap = 1024
    const limits = { maxEmailExportBytes: cap, maxAttachmentBytes: 512 }
    let getMimeCalls = 0

    const makeClient = ({ metaSize, mimeBuffer }) => ({
      async findFolders() { return RAW_FOLDERS },
      async getItemExportMeta() {
        return {
          id: 'e1',
          parentFolderId: 'f-inbox',
          subject: 'Limit Check',
          receivedTime: '2026-12-10T01:00:00.000Z',
          internetMessageId: '<e1@corp>',
          size: metaSize,
          attachments: [],
        }
      },
      async getItemMime() {
        getMimeCalls += 1
        return {
          id: 'e1',
          parentFolderId: 'f-inbox',
          subject: 'Limit Check',
          receivedTime: '2026-12-10T01:00:00.000Z',
          internetMessageId: '<e1@corp>',
          size: metaSize,
          mimeBuffer,
        }
      },
    })

    // 1. Pre-download declared size > cap (cap + 1) -> ATT_001 BEFORE calling getItemMime
    getMimeCalls = 0
    await assert.rejects(
      () => exportEmailMime({
        ewsClient: makeClient({ metaSize: cap + 1, mimeBuffer: Buffer.from('x') }),
        state: DEFAULT_STATE,
        limits,
        args: { email_id: 'e1', save_path: join(dir, 'pre-over.eml') },
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )
    assert.equal(getMimeCalls, 0)
    await assert.rejects(() => stat(join(dir, 'pre-over.eml')))

    // 2. Post-download under-reported metadata (metaSize=100, mimeBuffer=cap+1) -> ATT_001, no file written
    getMimeCalls = 0
    await assert.rejects(
      () => exportEmailMime({
        ewsClient: makeClient({ metaSize: 100, mimeBuffer: Buffer.alloc(cap + 1, 0x41) }),
        state: DEFAULT_STATE,
        limits,
        args: { email_id: 'e1', save_path: join(dir, 'post-over.eml') },
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )
    assert.equal(getMimeCalls, 1)
    await assert.rejects(() => stat(join(dir, 'post-over.eml')))

    // 3. Empty mimeBuffer -> EMAIL_001, no 0-byte file written
    await assert.rejects(
      () => exportEmailMime({
        ewsClient: makeClient({ metaSize: 0, mimeBuffer: Buffer.alloc(0) }),
        state: DEFAULT_STATE,
        limits,
        args: { email_id: 'e1', save_path: join(dir, 'empty.eml') },
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
    )
    await assert.rejects(() => stat(join(dir, 'empty.eml')))

    // 4. Exact boundary (cap bytes) -> succeeds
    const exactBuf = Buffer.alloc(cap, 0x42)
    const okRes = await exportEmailMime({
      ewsClient: makeClient({ metaSize: cap, mimeBuffer: exactBuf }),
      state: DEFAULT_STATE,
      limits,
      args: { email_id: 'e1', save_path: join(dir, 'exact.eml') },
    })
    assert.equal(okRes.size, cap)
    assert.equal((await readFile(okRes.file_path)).byteLength, cap)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('exportEmailMime enforces emergencyLock and folder ACL (PERM_001) before calling getItemMime', async () => {
  let metaCalls = 0
  let mimeCalls = 0
  const ewsClient = {
    async findFolders() { return RAW_FOLDERS },
    async getItemExportMeta(id) {
      metaCalls += 1
      return {
        id,
        parentFolderId: id === 'hr-1' ? 'f-hr' : (id === 'orphan-1' ? 'f-unknown' : 'f-inbox'),
        subject: 'Restricted',
        receivedTime: '2026-12-10T01:00:00.000Z',
        internetMessageId: `<${id}@corp>`,
        size: 128,
        attachments: [],
      }
    },
    async getItemMime() {
      mimeCalls += 1
      return { mimeBuffer: Buffer.from('Subject: Secret\r\n\r\nBody') }
    },
  }

  // 1. emergencyLock -> PERM_001 with 0 EWS calls
  await assert.rejects(
    () => exportEmailMime({
      ewsClient,
      state: { access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: true } },
      limits: DEFAULT_LIMITS,
      args: { email_id: 'inbox-1' },
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(metaCalls, 0)
  assert.equal(mimeCalls, 0)

  // 2. Folder denied by whitelist -> PERM_001, never calls getItemMime
  await assert.rejects(
    () => exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: DEFAULT_LIMITS,
      args: { email_id: 'hr-1' },
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(mimeCalls, 0)

  // 3. Folder denied by blacklist -> PERM_001, never calls getItemMime
  await assert.rejects(
    () => exportEmailMime({
      ewsClient,
      state: { access: { mode: 'blacklist', folders: ['人事资料'], emergencyLock: false } },
      limits: DEFAULT_LIMITS,
      args: { email_id: 'hr-1' },
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(mimeCalls, 0)

  // 4. Unknown parentFolderId -> PERM_001, never calls getItemMime
  await assert.rejects(
    () => exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: DEFAULT_LIMITS,
      args: { email_id: 'orphan-1' },
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(mimeCalls, 0)
})

test('exportEmailMime handles save_path variants (omitted, directory, trailing slash, explicit file), writes 0600 atomically, and omits attachment keys when falsy', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-ex-eml-paths-'))
  const tempDirsToClean = []
  try {
    const rawMime = Buffer.from('From: a@corp.com\r\nSubject: Q4 Plan\r\n\r\nHello MIME\r\n', 'utf8')
    const ewsClient = {
      async findFolders() { return RAW_FOLDERS },
      async getItemExportMeta() {
        return {
          id: 'e-ok',
          parentFolderId: 'f-inbox',
          subject: 'Q4 Plan: Final/Review?',
          receivedTime: '2026-12-10T09:00:00.000Z',
          internetMessageId: '<q4@corp.com>',
          size: rawMime.byteLength,
          attachments: [
            { id: 'att-1', name: 'deck.pdf', size: 10, content_type: 'application/pdf', is_inline: false },
          ],
        }
      },
      async getItemMime() {
        return {
          id: 'e-ok',
          parentFolderId: 'f-inbox',
          subject: 'Q4 Plan: Final/Review?',
          receivedTime: '2026-12-10T09:00:00.000Z',
          internetMessageId: '<q4@corp.com>',
          size: rawMime.byteLength,
          mimeBuffer: rawMime,
        }
      },
    }

    // 1. Omitted save_path -> creates dsh-exchange-eml-* temp dir, omits attachments & skipped_attachments
    const resTemp = await exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: DEFAULT_LIMITS,
      args: { email_id: 'e-ok' },
    })
    tempDirsToClean.push(dirname(resTemp.file_path))
    assert.match(basename(dirname(resTemp.file_path)), /^dsh-exchange-eml-/)
    assert.ok(resTemp.file_name.startsWith('2026-12-10_Q4 Plan'))
    assert.ok(resTemp.file_name.endsWith('.eml'))
    assert.equal(resTemp.size, rawMime.byteLength)
    assert.equal(resTemp.subject, 'Q4 Plan: Final/Review?')
    assert.equal(resTemp.folder, '收件箱')
    assert.equal(resTemp.content_type, 'message/rfc822')
    assert.equal('attachments' in resTemp, false)
    assert.equal('skipped_attachments' in resTemp, false)
    assert.equal((await stat(resTemp.file_path)).mode & 0o777, 0o600)
    assert.deepEqual(await readFile(resTemp.file_path), rawMime)

    // 2. Existing directory -> writes readable .eml inside directory
    const existingDir = join(workDir, 'existing')
    await writeBufferAtomic0600(join(existingDir, 'placeholder.txt'), Buffer.from('ok'))
    const resExistingDir = await exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: DEFAULT_LIMITS,
      args: { email_id: 'e-ok', save_path: existingDir, include_attachments: false },
    })
    assert.equal(dirname(resExistingDir.file_path), existingDir)
    assert.ok(resExistingDir.file_name.endsWith('.eml'))
    assert.equal('attachments' in resExistingDir, false)
    assert.equal('skipped_attachments' in resExistingDir, false)
    assert.equal((await stat(resExistingDir.file_path)).mode & 0o777, 0o600)

    // 3. Non-existent directory with trailing slash -> creates dir & writes .eml inside
    const trailingDir = `${join(workDir, 'new-dir', 'sub')}/`
    const resTrailing = await exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: DEFAULT_LIMITS,
      args: { email_id: 'e-ok', save_path: trailingDir },
    })
    assert.equal(dirname(resTrailing.file_path), join(workDir, 'new-dir', 'sub'))
    assert.ok(resTrailing.file_name.endsWith('.eml'))
    assert.deepEqual(await readFile(resTrailing.file_path), rawMime)

    // 4. Explicit file path (nested parent dirs created) + falsy include_attachments (null / 0)
    const explicitPath = join(workDir, 'deep', 'nested', 'custom-export.eml')
    const resExplicit = await exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: DEFAULT_LIMITS,
      args: { email_id: 'e-ok', save_path: explicitPath, include_attachments: null },
    })
    assert.equal(resExplicit.file_path, explicitPath)
    assert.equal(resExplicit.file_name, 'custom-export.eml')
    assert.equal('attachments' in resExplicit, false)
    assert.equal('skipped_attachments' in resExplicit, false)
    assert.equal((await stat(explicitPath)).mode & 0o777, 0o600)
    assert.deepEqual(await readFile(explicitPath), rawMime)
  } finally {
    await rm(workDir, { recursive: true, force: true })
    for (const d of tempDirsToClean) {
      await rm(d, { recursive: true, force: true })
    }
  }
})

test('exportEmailMime with include_attachments: true saves eligible non-inline attachments best-effort, deduplicates collisions, and isolates per-attachment failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-eml-att-'))
  try {
    const rawMime = Buffer.from('Subject: With Attachments\r\n\r\nBody', 'utf8')
    const maxAttachmentBytes = 100
    const downloadedIds = []

    const ewsClient = {
      async findFolders() { return RAW_FOLDERS },
      async getItemExportMeta(id) {
        if (id === 'no-att') {
          return {
            id: 'no-att',
            parentFolderId: 'f-inbox',
            subject: 'No Attachments',
            receivedTime: '2026-12-10T10:00:00.000Z',
            internetMessageId: '<no-att@corp>',
            size: rawMime.byteLength,
            attachments: [
              { id: 'inline-only', name: 'sig.png', size: 10, content_type: 'image/png', is_inline: true },
            ],
          }
        }
        return {
          id: 'with-att',
          parentFolderId: 'f-inbox',
          subject: 'With Attachments',
          receivedTime: '2026-12-10T10:00:00.000Z',
          internetMessageId: '<with-att@corp>',
          size: rawMime.byteLength,
          attachments: [
            { id: 'att-inline', name: 'logo.png', size: 20, content_type: 'image/png', is_inline: true },
            { id: 'att-ok-1', name: 'report.pdf', size: 12, content_type: 'application/pdf', is_inline: false },
            { id: 'att-ok-2', name: 'report.pdf', size: 14, content_type: 'application/pdf', is_inline: false },
            { id: 'att-hostile', name: '../../NUL.txt', size: 8, content_type: 'text/plain', is_inline: false },
            { id: 'att-pre-big', name: 'huge.zip', size: 101, content_type: 'application/zip', is_inline: false },
            { id: 'att-lie-big', name: 'tricky.bin', size: 10, content_type: 'application/octet-stream', is_inline: false },
            { id: 'att-nested', name: 'Forwarded Email', size: 50, content_type: 'message/rfc822', is_inline: false },
          ],
        }
      },
      async getItemMime(id) {
        return {
          id,
          parentFolderId: 'f-inbox',
          subject: id === 'no-att' ? 'No Attachments' : 'With Attachments',
          receivedTime: '2026-12-10T10:00:00.000Z',
          internetMessageId: `<${id}@corp>`,
          size: rawMime.byteLength,
          mimeBuffer: rawMime,
        }
      },
      async downloadAttachment(_emailId, attachmentId) {
        downloadedIds.push(attachmentId)
        if (attachmentId === 'att-ok-1') {
          return { id: 'att-ok-1', name: 'report.pdf', size: 12, contentType: 'application/pdf', buffer: Buffer.from('PDF-1-BYTES!') }
        }
        if (attachmentId === 'att-ok-2') {
          return { id: 'att-ok-2', name: 'report.pdf', size: 14, contentType: 'application/pdf', buffer: Buffer.from('PDF-2-CONTENT!') }
        }
        if (attachmentId === 'att-hostile') {
          return { id: 'att-hostile', name: '../../NUL.txt', size: 8, contentType: 'text/plain', buffer: Buffer.from('safe-txt') }
        }
        if (attachmentId === 'att-lie-big') {
          return { id: 'att-lie-big', name: 'tricky.bin', size: 150, contentType: 'application/octet-stream', buffer: Buffer.alloc(150, 0x78) }
        }
        if (attachmentId === 'att-nested') {
          throw new ExchangeError(ERROR_CODES.ATT_001, '暂不支持下载此嵌套邮件附件 (ItemAttachment)')
        }
        throw new Error(`unexpected download ${attachmentId}`)
      },
    }

    // 1. Pre-flight ruling: include_attachments === true ALWAYS returns both arrays even when empty
    const emptyRes = await exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: { maxEmailExportBytes: 1024, maxAttachmentBytes },
      args: { email_id: 'no-att', save_path: join(dir, 'empty-att.eml'), include_attachments: true },
    })
    assert.deepEqual(emptyRes.attachments, [])
    assert.deepEqual(emptyRes.skipped_attachments, [])
    assert.equal(downloadedIds.length, 0)

    // 2. Mixed eligible + collision + hostile + oversized + ItemAttachment failure
    const outDir = join(dir, 'mixed')
    const mixedRes = await exportEmailMime({
      ewsClient,
      state: DEFAULT_STATE,
      limits: { maxEmailExportBytes: 1024, maxAttachmentBytes },
      args: { email_id: 'with-att', save_path: `${outDir}/`, include_attachments: true },
    })

    // Inline and pre-oversized attachments must NOT trigger downloadAttachment
    assert.equal(downloadedIds.includes('att-inline'), false)
    assert.equal(downloadedIds.includes('att-pre-big'), false)

    assert.equal(mixedRes.attachments.length, 3)
    assert.deepEqual(
      mixedRes.attachments.map((a) => ({ id: a.attachment_id, name: a.file_name, size: a.size })),
      [
        { id: 'att-ok-1', name: 'report.pdf', size: 12 },
        { id: 'att-ok-2', name: 'report (2).pdf', size: 14 },
        { id: 'att-hostile', name: '_NUL.txt', size: 8 },
      ],
    )
    for (const att of mixedRes.attachments) {
      assert.equal(dirname(att.file_path), outDir)
      assert.equal((await stat(att.file_path)).mode & 0o777, 0o600)
    }
    assert.equal(await readFile(join(outDir, 'report.pdf'), 'utf8'), 'PDF-1-BYTES!')
    assert.equal(await readFile(join(outDir, 'report (2).pdf'), 'utf8'), 'PDF-2-CONTENT!')
    assert.equal(await readFile(join(outDir, '_NUL.txt'), 'utf8'), 'safe-txt')

    // Under-reported oversized attachment must NOT be written to disk
    await assert.rejects(() => stat(join(outDir, 'tricky.bin')))

    assert.equal(mixedRes.skipped_attachments.length, 3)
    assert.deepEqual(
      mixedRes.skipped_attachments.map((s) => ({ id: s.attachment_id, name: s.name, code: s.code })),
      [
        { id: 'att-pre-big', name: 'huge.zip', code: ERROR_CODES.ATT_001 },
        { id: 'att-lie-big', name: 'tricky.bin', code: ERROR_CODES.ATT_001 },
        { id: 'att-nested', name: 'Forwarded Email', code: ERROR_CODES.ATT_001 },
      ],
    )
    for (const skipped of mixedRes.skipped_attachments) {
      assert.equal(typeof skipped.reason, 'string')
      assert.ok(skipped.reason.length > 0)
    }

    // 3. AbortError during attachment download is NOT swallowed into skipped_attachments
    const ac = new AbortController()
    const abortErr = new DOMException('cancelled', 'AbortError')
    const abortClient = {
      ...ewsClient,
      async downloadAttachment() {
        ac.abort(abortErr)
        throw abortErr
      },
    }
    await assert.rejects(
      () => exportEmailMime({
        ewsClient: abortClient,
        state: DEFAULT_STATE,
        limits: { maxEmailExportBytes: 1024, maxAttachmentBytes },
        args: { email_id: 'with-att', save_path: join(dir, 'abort-att.eml'), include_attachments: true },
        signal: ac.signal,
      }),
      (err) => err === abortErr,
    )

    // 3b. AUTH_001 and PERM_001 during attachment download are rethrown immediately (not swallowed)
    for (const fatalCode of [ERROR_CODES.AUTH_001, ERROR_CODES.PERM_001]) {
      const fatalDownloadCalls = []
      const fatalClient = {
        ...ewsClient,
        async downloadAttachment(_emailId, attId) {
          fatalDownloadCalls.push(attId)
          throw new ExchangeError(fatalCode, `Fatal ${fatalCode}`)
        },
      }
      await assert.rejects(
        () => exportEmailMime({
          ewsClient: fatalClient,
          state: DEFAULT_STATE,
          limits: { maxEmailExportBytes: 1024, maxAttachmentBytes },
          args: { email_id: 'with-att', save_path: join(dir, `fatal-${fatalCode}.eml`), include_attachments: true },
        }),
        (err) => err instanceof ExchangeError && err.code === fatalCode,
      )
      assert.deepEqual(fatalDownloadCalls, ['att-ok-1'])
    }
    // 4. Attachment sharing the exact exported .eml filename does not overwrite the .eml file
    const sameNameRes = await exportEmailMime({
      ewsClient: {
        ...ewsClient,
        async getItemExportMeta() {
          return {
            id: 'same-name',
            parentFolderId: 'f-inbox',
            subject: 'Same Name',
            receivedTime: '2026-12-10T10:00:00.000Z',
            internetMessageId: '<same@corp>',
            size: rawMime.byteLength,
            attachments: [
              { id: 'att-eml', name: 'same.eml', size: 7, content_type: 'message/rfc822', is_inline: false },
            ],
          }
        },
        async downloadAttachment() {
          return { id: 'att-eml', name: 'same.eml', size: 7, contentType: 'message/rfc822', buffer: Buffer.from('att-eml') }
        },
      },
      state: DEFAULT_STATE,
      limits: { maxEmailExportBytes: 1024, maxAttachmentBytes },
      args: { email_id: 'same-name', save_path: join(dir, 'same.eml'), include_attachments: true },
    })
    assert.equal(sameNameRes.file_name, 'same.eml')
    assert.equal(sameNameRes.attachments[0].file_name, 'same (2).eml')
    assert.deepEqual(await readFile(join(dir, 'same.eml')), rawMime)
    assert.equal(await readFile(join(dir, 'same (2).eml'), 'utf8'), 'att-eml')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createEwsClient exposes getItemExportMeta, getItemMime, and listFolderItemsPage using ews-javascript-api schemas', async () => {
  const originalXhr = ews.XhrApi.prototype.xhr
  const requests = []
  const rawMime = 'From: sender@corp.com\r\nSubject: Wire MIME\r\n\r\nHello'

  function soapWrap(bodyXml) {
    return `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${bodyXml}</s:Body></s:Envelope>`
  }

  ews.XhrApi.prototype.xhr = async (opt) => {
    const body = String(opt?.data ?? '')
    requests.push(body)

    if (body.includes('GetItem')) {
      if (body.includes('item:MimeContent')) {
        if (body.includes('Id="empty-mime"')) {
          return {
            status: 200,
            getAllResponseHeaders: () => '',
            responseText: soapWrap(`
              <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
                <m:ResponseMessages>
                  <m:GetItemResponseMessage ResponseClass="Success">
                    <m:ResponseCode>NoError</m:ResponseCode>
                    <m:Items>
                      <t:Message>
                        <t:ItemId Id="empty-mime" ChangeKey="ck1"/>
                        <t:ParentFolderId Id="f-inbox" ChangeKey="ckf"/>
                        <t:Subject>Empty</t:Subject>
                        <t:DateTimeReceived>2026-12-10T01:00:00Z</t:DateTimeReceived>
                        <t:Size>0</t:Size>
                        <t:MimeContent CharacterSet="UTF-8">   </t:MimeContent>
                      </t:Message>
                    </m:Items>
                  </m:GetItemResponseMessage>
                </m:ResponseMessages>
              </m:GetItemResponse>
            `),
          }
        }
        return {
          status: 200,
          getAllResponseHeaders: () => '',
          responseText: soapWrap(`
            <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
              <m:ResponseMessages>
                <m:GetItemResponseMessage ResponseClass="Success">
                  <m:ResponseCode>NoError</m:ResponseCode>
                  <m:Items>
                    <t:Message>
                      <t:ItemId Id="m-1" ChangeKey="ck1"/>
                      <t:ParentFolderId Id="f-inbox" ChangeKey="ckf"/>
                      <t:Subject>Wire MIME</t:Subject>
                      <t:DateTimeReceived>2026-12-10T01:00:00Z</t:DateTimeReceived>
                      <t:Size>${rawMime.length}</t:Size>
                      <t:MimeContent CharacterSet="UTF-8">${Buffer.from(rawMime, 'utf8').toString('base64')}</t:MimeContent>
                      <t:InternetMessageId>&lt;m1@corp.com&gt;</t:InternetMessageId>
                    </t:Message>
                  </m:Items>
                </m:GetItemResponseMessage>
              </m:ResponseMessages>
            </m:GetItemResponse>
          `),
        }
      }

      return {
        status: 200,
        getAllResponseHeaders: () => '',
        responseText: soapWrap(`
          <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:GetItemResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:Items>
                  <t:Message>
                    <t:ItemId Id="m-1" ChangeKey="ck1"/>
                    <t:ParentFolderId Id="f-inbox" ChangeKey="ckf"/>
                    <t:Subject>Wire MIME</t:Subject>
                    <t:DateTimeReceived>2026-12-10T01:00:00Z</t:DateTimeReceived>
                    <t:Size>512</t:Size>
                    <t:Attachments>
                      <t:FileAttachment>
                        <t:AttachmentId Id="att-1"/>
                        <t:Name>spec.pdf</t:Name>
                        <t:ContentType>application/pdf</t:ContentType>
                        <t:Size>256</t:Size>
                        <t:IsInline>false</t:IsInline>
                      </t:FileAttachment>
                    </t:Attachments>
                    <t:InternetMessageId>&lt;m1@corp.com&gt;</t:InternetMessageId>
                  </t:Message>
                </m:Items>
              </m:GetItemResponseMessage>
            </m:ResponseMessages>
          </m:GetItemResponse>
        `),
      }
    }

    if (body.includes('FindItem')) {
      const hasRestriction = body.includes('<m:Restriction>')
      return {
        status: 200,
        getAllResponseHeaders: () => '',
        responseText: soapWrap(`
          <m:FindItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
            <m:ResponseMessages>
              <m:FindItemResponseMessage ResponseClass="Success">
                <m:ResponseCode>NoError</m:ResponseCode>
                <m:RootFolder IndexedPagingOffset="2" TotalItemsInView="3" IncludesLastItemInRange="${hasRestriction ? 'true' : 'false'}">
                  <t:Items>
                    <t:Message>
                      <t:ItemId Id="p1" ChangeKey="ck1"/>
                      <t:ParentFolderId Id="f-inbox" ChangeKey="ckf"/>
                      <t:Subject>Page Item 1</t:Subject>
                      <t:DateTimeReceived>2026-12-10T02:00:00Z</t:DateTimeReceived>
                      <t:Size>200</t:Size>
                      <t:InternetMessageId>&lt;p1@corp.com&gt;</t:InternetMessageId>
                    </t:Message>
                  </t:Items>
                </m:RootFolder>
              </m:FindItemResponseMessage>
            </m:ResponseMessages>
          </m:FindItemResponse>
        `),
      }
    }

    throw new Error(`Unexpected SOAP request: ${body}`)
  }

  try {
    const client = createEwsClient({
      serverUrl: 'https://exchange.corp.com/EWS/Exchange.asmx',
      email: 'alice@corp.com',
      password: 'secret',
      retryDelaysMs: [1],
    })

    const meta = await client.getItemExportMeta('m-1')
    assert.deepEqual(meta, {
      id: 'm-1',
      parentFolderId: 'f-inbox',
      subject: 'Wire MIME',
      receivedTime: '2026-12-10T01:00:00.000Z',
      internetMessageId: '<m1@corp.com>',
      size: 512,
      attachments: [
        { id: 'att-1', name: 'spec.pdf', size: 256, content_type: 'application/pdf', is_inline: false },
      ],
    })
    assert.doesNotMatch(requests[0], /item:MimeContent/)

    const mime = await client.getItemMime('m-1')
    assert.equal(mime.id, 'm-1')
    assert.equal(mime.parentFolderId, 'f-inbox')
    assert.equal(mime.subject, 'Wire MIME')
    assert.equal(mime.internetMessageId, '<m1@corp.com>')
    assert.equal(mime.size, rawMime.length)
    assert.equal(mime.mimeBuffer.toString('utf8'), rawMime)

    await assert.rejects(
      () => client.getItemMime('empty-mime'),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
    )

    const page1 = await client.listFolderItemsPage('f-inbox', { offset: 0, pageSize: 1 })
    assert.equal(page1.moreAvailable, true)
    assert.equal(page1.nextOffset, 2)
    assert.equal(page1.totalCount, 3)
    assert.deepEqual(page1.items, [
      {
        id: 'p1',
        parentFolderId: 'f-inbox',
        subject: 'Page Item 1',
        receivedTime: '2026-12-10T02:00:00.000Z',
        internetMessageId: '<p1@corp.com>',
        size: 200,
      },
    ])
    assert.doesNotMatch(requests[3], /<m:Restriction>/)

    const pageFiltered = await client.listFolderItemsPage('f-inbox', {
      offset: 2,
      pageSize: 50,
      sinceIso: '2026-12-01T00:00:00.000Z',
    })
    assert.equal(pageFiltered.moreAvailable, false)
    assert.equal(pageFiltered.nextOffset, 3)
    assert.match(requests[4], /<m:Restriction>/)
    assert.match(requests[4], /IsGreaterThanOrEqualTo/)
  } finally {
    ews.XhrApi.prototype.xhr = originalXhr
  }
})
