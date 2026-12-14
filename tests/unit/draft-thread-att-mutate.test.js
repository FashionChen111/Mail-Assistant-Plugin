import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, stat, writeFile, symlink, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'

import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ExchangeError, ERROR_CODES } from '../../src/errors.js'
import { saveDraft, replyDraft, forwardDraft, updateDraft, deleteDraft, prepareDraftAttachments } from '../../src/ews/draft.js'
import { getThread, sortThreadEmails } from '../../src/ews/thread.js'
import { sanitizeAttachmentName, downloadAttachment } from '../../src/ews/attachment.js'
import { moveEmail, markEmail, deleteEmail, MAX_BATCH_EMAIL_IDS } from '../../src/ews/mutate.js'

const RAW_FOLDERS = {
  rootId: 'root-1',
  folders: [
    { id: 'f-inbox', parentId: 'root-1', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-sent', parentId: 'root-1', name: '已发送', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-drafts', parentId: 'root-1', name: '草稿箱', folderClass: 'IPF.Note', isRootChild: true },
    { id: 'f-hr', parentId: 'root-1', name: '人事资料', folderClass: 'IPF.Note', isRootChild: true },
  ],
}

test('draft operations validate inputs, enrich in_reply_to headers, gracefully degrade when reply target is missing, and never send', async () => {
  const savedPayloads = []
  let updatedPatch = null
  let deletedId = null
  const ewsClient = {
    async findFolders() { return RAW_FOLDERS },
    async getItem(id) {
      if (id === 'orig-1') {
        return {
          id: 'orig-1',
          parentFolderId: 'f-inbox',
          messageId: '<msg-orig@support.com>',
          references: ['<msg-root@support.com>'],
        }
      }
      throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
    },
    async saveDraft(payload) {
      savedPayloads.push(payload)
      return { draftId: `draft-${savedPayloads.length}`, savedTime: '2026-11-24T10:00:00.000Z' }
    },
    async updateDraft(draftId, patch) {
      updatedPatch = { draftId, patch }
      return { draftId, savedTime: '2026-11-24T10:05:00.000Z' }
    },
    async deleteDraft(draftId) {
      deletedId = draftId
      return { deleted: true }
    },
  }
  const state = {
    access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
  }

  // Validation failures
  await assert.rejects(() => saveDraft({ ewsClient, state, args: { to: [], subject: 'Hi', body_text: 'x' } }))
  await assert.rejects(() => saveDraft({ ewsClient, state, args: { to: ['a@b.com'], subject: '   ', body_text: 'x' } }))

  // With existing in_reply_to -> adds In-Reply-To and References
  const d1 = await saveDraft({
    ewsClient,
    state,
    args: {
      to: ['support@google.com'],
      subject: 'Re: Widevine Issue #123',
      body_text: 'Gentle reminder...',
      in_reply_to: 'orig-1',
    },
  })
  assert.equal(d1.draft_id, 'draft-1')
  assert.equal(savedPayloads[0].inReplyToMessageId, '<msg-orig@support.com>')
  assert.equal(savedPayloads[0].referencesHeader, '<msg-root@support.com> <msg-orig@support.com>')

  // Missing in_reply_to -> gracefully degrades to ordinary draft without failing
  const d2 = await saveDraft({
    ewsClient,
    state,
    args: {
      to: ['support@google.com'],
      subject: 'Follow-up',
      body_text: 'Checking in...',
      in_reply_to: 'deleted-id',
    },
  })
  assert.equal(d2.draft_id, 'draft-2')
  assert.equal(savedPayloads[1].inReplyToMessageId, undefined)

  // Update only supplied fields
  const u = await updateDraft({ ewsClient, state, args: { draft_id: 'draft-1', subject: 'Updated subject' } })
  assert.equal(u.draft_id, 'draft-1')
  assert.deepEqual(updatedPatch.patch, { subject: 'Updated subject' })

  // Delete draft
  const del = await deleteDraft({ ewsClient, state, args: { draft_id: 'draft-1' } })
  assert.deepEqual(del, { deleted: true })
  assert.equal(deletedId, 'draft-1')
})

test('replyDraft validates inputs, enforces emergency lock and folder ACL, rejects replying to drafts, and passes reply overrides cleanly', async () => {
  let ewsCalls = 0
  const replyPayloads = []
  const ewsClient = {
    async findFolders() {
      ewsCalls += 1
      return RAW_FOLDERS
    },
    async getItem(id) {
      ewsCalls += 1
      if (id === 'orig-1') {
        return {
          id: 'orig-1',
          parentFolderId: 'f-inbox',
          isDraft: false,
          subject: 'Widevine Issue #123',
          from: 'support@google.com',
        }
      }
      if (id === 'hr-1') {
        return { id: 'hr-1', parentFolderId: 'f-hr', isDraft: false, subject: 'Confidential' }
      }
      if (id === 'unknown-folder-1') {
        return { id: 'unknown-folder-1', parentFolderId: 'f-missing', isDraft: false, subject: 'Orphan' }
      }
      if (id === 'draft-item-1') {
        return { id: 'draft-item-1', parentFolderId: 'f-drafts', isDraft: true, subject: 'Unsent draft' }
      }
      throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
    },
    async createReplyDraft(payload) {
      ewsCalls += 1
      replyPayloads.push(payload)
      return {
        draftId: `reply-draft-${replyPayloads.length}`,
        savedTime: '2026-12-02T10:00:00.000Z',
        subject: payload.subject ?? 'RE: Widevine Issue #123',
        to: payload.to ?? ['support@google.com'],
        cc: payload.cc ?? (payload.replyAll ? ['team@company.com'] : []),
      }
    },
  }
  const state = {
    access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
  }
  const lockedState = {
    access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: true },
  }

  // Input validation + emergency lock -> 0 EWS calls
  ewsCalls = 0
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: '   ', body_text: 'Hi' } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'orig-1', body_text: '   ' } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'orig-1', body_text: 'Hi', to: [] } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'orig-1', body_text: 'Hi', subject: '  ' } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'orig-1', body_text: 'Hi', reply_all: 'yes' } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => replyDraft({ ewsClient, state: lockedState, args: { email_id: 'orig-1', body_text: 'Hi' } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(ewsCalls, 0)

  // Missing original email -> EMAIL_001, 0 createReplyDraft calls (no silent downgrade)
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'missing-id', body_text: 'Hi' } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.EMAIL_001,
  )
  assert.equal(replyPayloads.length, 0)

  // Restricted folder & unknown folder -> PERM_001, 0 createReplyDraft calls
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'hr-1', body_text: 'Hi' } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'unknown-folder-1', body_text: 'Hi' } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(replyPayloads.length, 0)

  // Replying to an unsent draft -> ToolArgsError, 0 createReplyDraft calls
  await assert.rejects(
    () => replyDraft({ ewsClient, state, args: { email_id: 'draft-item-1', body_text: 'Hi' } }),
    (err) => err instanceof ToolArgsError,
  )
  assert.equal(replyPayloads.length, 0)

  // Default Reply (reply_all omitted -> false, no overrides passed)
  const r1 = await replyDraft({
    ewsClient,
    state,
    args: { email_id: ' orig-1 ', body_text: 'Thanks, we will check.' },
  })
  assert.deepEqual(r1, {
    draft_id: 'reply-draft-1',
    saved_time: '2026-12-02T10:00:00.000Z',
    reply_all: false,
    replied_to_email_id: 'orig-1',
    subject: 'RE: Widevine Issue #123',
    to: ['support@google.com'],
    cc: [],
  })
  assert.equal(replyPayloads[0].emailId, 'orig-1')
  assert.equal(replyPayloads[0].replyAll, false)
  assert.equal('to' in replyPayloads[0], false)
  assert.equal('cc' in replyPayloads[0], false)
  assert.equal('bcc' in replyPayloads[0], false)
  assert.equal('subject' in replyPayloads[0], false)

  // Empty body_text allowed when non-empty body_html is provided + Reply All with overrides
  const r2 = await replyDraft({
    ewsClient,
    state,
    args: {
      email_id: 'orig-1',
      body_text: '',
      body_html: '<p>Reply HTML</p>',
      reply_all: true,
      to: ['support@google.com', 'lead@company.com'],
      cc: [],
      bcc: ['audit@company.com'],
      subject: 'RE: Custom Widevine Thread',
    },
  })
  assert.deepEqual(r2, {
    draft_id: 'reply-draft-2',
    saved_time: '2026-12-02T10:00:00.000Z',
    reply_all: true,
    replied_to_email_id: 'orig-1',
    subject: 'RE: Custom Widevine Thread',
    to: ['support@google.com', 'lead@company.com'],
    cc: [],
  })
  assert.deepEqual(replyPayloads[1], {
    emailId: 'orig-1',
    replyAll: true,
    bodyText: '',
    bodyHtml: '<p>Reply HTML</p>',
    to: ['support@google.com', 'lead@company.com'],
    cc: [],
    bcc: ['audit@company.com'],
    subject: 'RE: Custom Widevine Thread',
  })
})

test('getThread reconstructs 10-email thread in chronological + References order, deduplicates, and rejects entire thread if any member is forbidden', async () => {
  // Build 10 emails in scrambled order + 1 duplicate Message-ID
  const rawThread = []
  for (let i = 1; i <= 10; i++) {
    rawThread.push({
      id: `m-${i}`,
      parentFolderId: i % 2 === 0 ? 'f-sent' : 'f-inbox',
      conversationId: 'conv-10',
      messageId: `<m${i}@corp>`,
      references: i === 1 ? [] : [`<m${i - 1}@corp>`],
      from: i % 2 === 0 ? 'me@corp.com' : 'support@apple.com',
      to: ['team@corp.com'],
      cc: [],
      subject: 'AirPlay2 Thread',
      bodyText: `Message #${i}`,
      bodyHtml: null,
      sentTime: `2026-11-${String(10 + i).padStart(2, '0')}T10:00:00.000Z`,
      receivedTime: `2026-11-${String(10 + i).padStart(2, '0')}T10:00:05.000Z`,
      isRead: true,
      hasAttachments: false,
      attachments: [],
    })
  }
  const scrambled = [...rawThread].reverse()
  scrambled.push({ ...rawThread[4], id: 'm-5-dup' }) // duplicate Message-ID

  const ewsClient = {
    async findFolders() { return RAW_FOLDERS },
    async getItem() { return rawThread[3] },
    async findConversationItems() { return scrambled },
  }
  const allowedState = {
    access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
  }

  const res = await getThread({
    ewsClient,
    state: allowedState,
    limits: { maxBodyChars: 20000 },
    args: { email_id: 'm-4' },
  })
  assert.equal(res.emails.length, 10)
  assert.deepEqual(
    res.emails.map((e) => e.message_id),
    Array.from({ length: 10 }, (_, idx) => `<m${idx + 1}@corp>`),
  )

  // Review Focus #2: if ONE member is in forbidden folder, entire thread rejected with PERM_001
  const mixedThread = [...rawThread.slice(0, 9), { ...rawThread[9], parentFolderId: 'f-hr' }]
  const mixedClient = {
    async findFolders() { return RAW_FOLDERS },
    async getItem() { return rawThread[0] },
    async findConversationItems() { return mixedThread },
  }
  await assert.rejects(
    () => getThread({ ewsClient: mixedClient, state: allowedState, limits: { maxBodyChars: 20000 }, args: { email_id: 'm-1' } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )

  // Out-of-order clock skew corrected by References chain
  const skewed = sortThreadEmails([
    { id: 'child', message_id: '<c@x>', references: ['<p@x>'], sent_time: '2026-11-20T09:00:00.000Z', received_time: '2026-11-20T09:00:00.000Z' },
    { id: 'parent', message_id: '<p@x>', references: [], sent_time: '2026-11-20T09:00:10.000Z', received_time: '2026-11-20T09:00:10.000Z' },
  ])
  assert.deepEqual(skewed.map((e) => e.id), ['parent', 'child'])
})

test('downloadAttachment enforces 25 MiB exact boundary, sanitizes hostile names, and returns base64 only <= 1 MiB', async () => {
  // Hostile filenames (Review Focus #3)
  assert.equal(sanitizeAttachmentName('../../.bashrc', 'a1'), '.bashrc')
  assert.equal(sanitizeAttachmentName('C:\\Windows\\System32\\evil.exe', 'a2'), 'evil.exe')
  assert.equal(sanitizeAttachmentName('foo/bar/build.log', 'a3'), 'build.log')
  assert.equal(sanitizeAttachmentName('..', 'a4'), 'attachment-a4')
  assert.equal(sanitizeAttachmentName('', 'a5'), 'attachment-a5')

  const MAX_25_MB = 25 * 1024 * 1024
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-att-'))
  try {
    let downloadCalls = 0
    const makeClient = (metaSize, actualBuffer) => ({
      async findFolders() { return RAW_FOLDERS },
      async getItem() {
        return {
          id: 'e1',
          parentFolderId: 'f-inbox',
          attachments: [{ id: 'att-1', name: '../../report.log', size: metaSize, content_type: 'text/plain', is_inline: false }],
        }
      },
      async downloadAttachment() {
        downloadCalls++
        return { id: 'att-1', name: '../../report.log', size: actualBuffer.byteLength, contentType: 'text/plain', buffer: actualBuffer }
      },
    })
    const state = { access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: false } }
    const limits = { maxAttachmentBytes: MAX_25_MB }

    // 1. Metadata > 25 MiB (25 MiB + 1 byte) -> ATT_001 BEFORE calling downloadAttachment
    downloadCalls = 0
    await assert.rejects(
      () => downloadAttachment({
        ewsClient: makeClient(MAX_25_MB + 1, Buffer.alloc(0)),
        state,
        limits,
        args: { email_id: 'e1', attachment_id: 'att-1', save_path: dir },
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )
    assert.equal(downloadCalls, 0)

    // 2. Lying metadata (says 100 bytes, actual buffer is 25 MiB + 1) -> ATT_001 BEFORE writing disk
    const overBuf = Buffer.alloc(MAX_25_MB + 1)
    await assert.rejects(
      () => downloadAttachment({
        ewsClient: makeClient(100, overBuf),
        state,
        limits,
        args: { email_id: 'e1', attachment_id: 'att-1', save_path: dir },
      }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )
    await assert.rejects(() => stat(join(dir, 'report.log')))

    // 3. Exactly 25 MiB -> allowed, NO content_base64 (> 1 MiB)
    const exact25 = Buffer.alloc(MAX_25_MB, 0x61)
    const res25 = await downloadAttachment({
      ewsClient: makeClient(MAX_25_MB, exact25),
      state,
      limits,
      args: { email_id: 'e1', attachment_id: 'att-1', save_path: dir },
    })
    assert.equal(basename(res25.file_path), 'report.log')
    assert.equal(res25.file_path, join(dir, 'report.log'))
    assert.equal(res25.size, MAX_25_MB)
    assert.equal('content_base64' in res25, false)

    // 4. Small file (<= 1 MiB) -> includes content_base64 and writes exact bytes
    const smallBuf = Buffer.from('hello log\n', 'utf8')
    const resSmall = await downloadAttachment({
      ewsClient: makeClient(smallBuf.byteLength, smallBuf),
      state,
      limits,
      args: { email_id: 'e1', attachment_id: 'att-1', save_path: join(dir, 'small.log') },
    })
    assert.equal(resSmall.size, smallBuf.byteLength)
    assert.equal(resSmall.content_base64, smallBuf.toString('base64'))
    assert.equal(await readFile(resSmall.file_path, 'utf8'), 'hello log\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('mutate operations enforce target+source permissions on move, require mark fields, and unconditionally deny permanent delete', async () => {
  let ewsCalls = 0
  const ewsClient = {
    async findFolders() { ewsCalls++; return RAW_FOLDERS },
    async getItem(id) {
      ewsCalls++
      return { id, parentFolderId: id === 'hr-mail' ? 'f-hr' : 'f-inbox' }
    },
    async moveItem() { ewsCalls++; return { moved: true } },
    async markItem() { ewsCalls++; return { updated: true } },
    async deleteItem() { ewsCalls++; return { deleted: true } },
  }
  const state = {
    access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
  }

  // Permanent delete -> PERM_001 with ZERO EWS calls
  ewsCalls = 0
  await assert.rejects(
    () => deleteEmail({ ewsClient, state, args: { email_id: 'e1', permanent: true } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(ewsCalls, 0)

  // Move to forbidden target -> PERM_001 with ZERO EWS calls
  ewsCalls = 0
  await assert.rejects(
    () => moveEmail({ ewsClient, state, args: { email_id: 'e1', target_folder: '人事资料' } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(ewsCalls, 0)

  // Move from forbidden source -> PERM_001
  await assert.rejects(
    () => moveEmail({ ewsClient, state, args: { email_id: 'hr-mail', target_folder: '收件箱' } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )

  // Valid move, mark, soft delete
  assert.deepEqual(await moveEmail({ ewsClient, state, args: { email_id: 'e1', target_folder: '已发送' } }), { moved: true })
  assert.deepEqual(await markEmail({ ewsClient, state, args: { email_id: 'e1', is_read: true, is_flagged: true } }), { updated: true })
  await assert.rejects(() => markEmail({ ewsClient, state, args: { email_id: 'e1' } }))
  assert.deepEqual(await deleteEmail({ ewsClient, state, args: { email_id: 'e1', permanent: false } }), { deleted: true })
})

test('prepareDraftAttachments enforces file safety, symlink/credentials boundary, count/size caps, and passes attachments through draft operations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-draft-att-'))
  try {
    const dshHome = join(dir, 'dsh-home')
    const dataDir = join(dshHome, 'dsh-exchange')
    await mkdir(dataDir, { recursive: true })
    const secretState = join(dataDir, 'state.json')
    const secretCreds = join(dshHome, '.credentials.yaml')
    await writeFile(secretState, '{"secret":true}', 'utf8')
    await writeFile(secretCreds, 'token: supersecret', 'utf8')

    const linkToState = join(dir, 'leak-state.json')
    const linkToCreds = join(dir, 'leak-creds.yaml')
    await symlink(secretState, linkToState)
    await symlink(secretCreds, linkToCreds)

    const sampleA = join(dir, 'report.txt')
    const sampleB = join(dir, 'notes.md')
    await writeFile(sampleA, 'hello attachment', 'utf8')
    await writeFile(sampleB, 'second file', 'utf8')

    // Symlink into dataDir or .credentials.yaml -> PERM_001
    await assert.rejects(
      () => prepareDraftAttachments([linkToState], { forbiddenDirs: [dataDir] }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => prepareDraftAttachments([linkToCreds], { forbiddenDirs: [dataDir] }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )

    // Directory, missing file, >10 files, single/cumulative oversized -> ATT_001
    await assert.rejects(
      () => prepareDraftAttachments([dir]),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )
    await assert.rejects(
      () => prepareDraftAttachments([join(dir, 'nonexistent.txt')]),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )
    await assert.rejects(
      () => prepareDraftAttachments(Array.from({ length: 11 }, () => sampleA)),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )
    await assert.rejects(
      () => prepareDraftAttachments([sampleA, sampleB], { maxAttachmentBytes: 20 }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )

    const prepared = await prepareDraftAttachments([sampleA, sampleB], {
      maxAttachmentBytes: 1024,
      forbiddenDirs: [dataDir],
    })
    assert.equal(prepared.length, 2)
    assert.equal(prepared[0].name, 'report.txt')
    assert.equal(prepared[0].size, 16)
    assert.equal(prepared[0].base64Content, Buffer.from('hello attachment').toString('base64'))

    // Pass attachments through saveDraft, replyDraft, and updateDraft (add & remove)
    const savedCalls = []
    const replyCalls = []
    const updateCalls = []
    const ewsClient = {
      async findFolders() { return RAW_FOLDERS },
      async getItem(id) {
        return { id, parentFolderId: 'f-inbox', isDraft: false, messageId: '<m@c>', references: [] }
      },
      async saveDraft(payload) { savedCalls.push(payload); return { draftId: 'd-att-1', savedTime: '2026-12-14T00:00:00Z' } },
      async createReplyDraft(payload) { replyCalls.push(payload); return { draftId: 'd-att-2', savedTime: '2026-12-14T00:00:00Z', subject: 'RE: Hi', to: ['a@b.com'], cc: [] } },
      async updateDraft(draftId, patch) { updateCalls.push({ draftId, patch }); return { draftId, savedTime: '2026-12-14T00:00:00Z' } },
    }
    const state = { access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false } }
    const limits = { maxAttachmentBytes: 1024, dataDir }

    await saveDraft({ ewsClient, state, limits, args: { to: ['a@b.com'], subject: 'With att', body_text: 'Body', attachments: [sampleA] } })
    assert.equal(savedCalls[0].attachments.length, 1)
    assert.equal(savedCalls[0].attachments[0].name, 'report.txt')

    await replyDraft({ ewsClient, state, limits, args: { email_id: 'orig-1', body_text: 'Reply', attachments: [sampleB] } })
    assert.equal(replyCalls[0].attachments.length, 1)
    assert.equal(replyCalls[0].attachments[0].name, 'notes.md')

    await updateDraft({
      ewsClient,
      state,
      limits,
      args: { draft_id: 'd-att-1', add_attachments: [sampleB], remove_attachment_ids: ['att-old-1'] },
    })
    assert.equal(updateCalls[0].patch.addAttachments.length, 1)
    assert.equal(updateCalls[0].patch.addAttachments[0].name, 'notes.md')
    assert.deepEqual(updateCalls[0].patch.removeAttachmentIds, ['att-old-1'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('forwardDraft validates inputs, enforces emergency lock and folder ACL, rejects forwarding drafts, and supports optional body + attachments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-fwd-'))
  try {
    const extraFile = join(dir, 'extra.txt')
    await writeFile(extraFile, 'extra forward info', 'utf8')

    let ewsCalls = 0
    const forwardPayloads = []
    const ewsClient = {
      async findFolders() { ewsCalls += 1; return RAW_FOLDERS },
      async getItem(id) {
        ewsCalls += 1
        if (id === 'orig-1') {
          return { id: 'orig-1', parentFolderId: 'f-inbox', isDraft: false, subject: 'Vendor Spec' }
        }
        if (id === 'hr-1') {
          return { id: 'hr-1', parentFolderId: 'f-hr', isDraft: false, subject: 'Secret HR' }
        }
        if (id === 'draft-item-1') {
          return { id: 'draft-item-1', parentFolderId: 'f-drafts', isDraft: true, subject: 'Unsent' }
        }
        throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
      },
      async createForwardDraft(payload) {
        ewsCalls += 1
        forwardPayloads.push(payload)
        return {
          draftId: `fwd-draft-${forwardPayloads.length}`,
          savedTime: '2026-12-14T01:00:00.000Z',
          subject: payload.subject ?? 'FW: Vendor Spec',
          to: payload.to,
          cc: payload.cc ?? [],
        }
      },
    }
    const state = {
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false },
    }
    const lockedState = {
      access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: true },
    }

    // Validation & emergencyLock -> 0 EWS calls
    ewsCalls = 0
    await assert.rejects(
      () => forwardDraft({ ewsClient, state, args: { email_id: ' ', to: ['a@b.com'] } }),
      (err) => err instanceof ToolArgsError,
    )
    await assert.rejects(
      () => forwardDraft({ ewsClient, state, args: { email_id: 'orig-1', to: [] } }),
      (err) => err instanceof ToolArgsError,
    )
    await assert.rejects(
      () => forwardDraft({ ewsClient, state, args: { email_id: 'orig-1', to: ['a@b.com'], subject: '  ' } }),
      (err) => err instanceof ToolArgsError,
    )
    await assert.rejects(
      () => forwardDraft({ ewsClient, state: lockedState, args: { email_id: 'orig-1', to: ['a@b.com'] } }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    assert.equal(ewsCalls, 0)

    // Restricted folder & draft source rejected without createForwardDraft
    await assert.rejects(
      () => forwardDraft({ ewsClient, state, args: { email_id: 'hr-1', to: ['a@b.com'] } }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => forwardDraft({ ewsClient, state, args: { email_id: 'draft-item-1', to: ['a@b.com'] } }),
      (err) => err instanceof ToolArgsError,
    )
    assert.equal(forwardPayloads.length, 0)

    // Forward without intro body_text succeeds
    const f1 = await forwardDraft({
      ewsClient,
      state,
      args: { email_id: 'orig-1', to: ['colleague@company.com'] },
    })
    assert.deepEqual(f1, {
      draft_id: 'fwd-draft-1',
      saved_time: '2026-12-14T01:00:00.000Z',
      forwarded_from_email_id: 'orig-1',
      subject: 'FW: Vendor Spec',
      to: ['colleague@company.com'],
      cc: [],
    })
    assert.equal(forwardPayloads[0].bodyText, '')

    // Forward with intro text, cc/bcc, subject override, and extra attachment
    const f2 = await forwardDraft({
      ewsClient,
      state,
      limits: { maxAttachmentBytes: 4096, dataDir: join(dir, 'dsh-exchange') },
      args: {
        email_id: 'orig-1',
        to: ['colleague@company.com'],
        cc: ['lead@company.com'],
        bcc: ['audit@company.com'],
        subject: 'FW: Action Needed - Vendor Spec',
        body_text: 'FYI, please check.',
        attachments: [extraFile],
      },
    })
    assert.equal(f2.draft_id, 'fwd-draft-2')
    assert.equal(forwardPayloads[1].attachments.length, 1)
    assert.equal(forwardPayloads[1].attachments[0].name, 'extra.txt')
    assert.deepEqual(forwardPayloads[1].bcc, ['audit@company.com'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('markEmail and draft operations validate and pass categories and importance cleanly', async () => {
  const markCalls = []
  const draftCalls = []
  const ewsClient = {
    async findFolders() { return RAW_FOLDERS },
    async getItem(id) {
      return { id, parentFolderId: 'f-inbox', isDraft: false, messageId: '<m@c>', references: [] }
    },
    async markItem(id, flags) { markCalls.push({ id, flags }); return { updated: true } },
    async saveDraft(payload) { draftCalls.push({ op: 'save', payload }); return { draftId: 'd-1', savedTime: '2026-12-14T00:00:00Z' } },
    async createReplyDraft(payload) { draftCalls.push({ op: 'reply', payload }); return { draftId: 'd-2', savedTime: '2026-12-14T00:00:00Z', subject: 'RE: x', to: ['a@b.com'], cc: [] } },
    async createForwardDraft(payload) { draftCalls.push({ op: 'forward', payload }); return { draftId: 'd-3', savedTime: '2026-12-14T00:00:00Z', subject: 'FW: x', to: ['a@b.com'], cc: [] } },
    async updateDraft(id, patch) { draftCalls.push({ op: 'update', id, patch }); return { draftId: id, savedTime: '2026-12-14T00:00:00Z' } },
  }
  const state = { access: { mode: 'whitelist', folders: ['收件箱', '草稿箱'], emergencyLock: false } }

  // Invalid importance or categories -> ToolArgsError before calling ewsClient
  await assert.rejects(
    () => markEmail({ ewsClient, state, args: { email_id: 'e1', importance: 'urgent' } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => markEmail({ ewsClient, state, args: { email_id: 'e1', categories: ['bad\nname'] } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => markEmail({ ewsClient, state, args: { email_id: 'e1', categories: 'NotArray' } }),
    (err) => err instanceof ToolArgsError,
  )
  assert.equal(markCalls.length, 0)

  // Valid mark with categories + importance only (no is_read / is_flagged), and clearing categories: []
  await markEmail({
    ewsClient,
    state,
    args: { email_id: 'e1', categories: [' Widevine ', 'Urgent', 'Widevine', '  '], importance: 'HIGH' },
  })
  assert.deepEqual(markCalls[0], {
    id: 'e1',
    flags: { categories: ['Widevine', 'Urgent'], importance: 'high' },
  })

  await markEmail({ ewsClient, state, args: { email_id: 'e1', categories: [] } })
  assert.deepEqual(markCalls[1], { id: 'e1', flags: { categories: [] } })

  // Draft operations accept importance & categories
  await saveDraft({
    ewsClient,
    state,
    args: { to: ['a@b.com'], subject: 'Hi', body_text: 'Body', importance: 'high', categories: ['ProjectA'] },
  })
  assert.equal(draftCalls[0].payload.importance, 'high')
  assert.deepEqual(draftCalls[0].payload.categories, ['ProjectA'])

  await replyDraft({
    ewsClient,
    state,
    args: { email_id: 'e1', body_text: 'Reply', importance: 'low', categories: ['FollowUp'] },
  })
  assert.equal(draftCalls[1].payload.importance, 'low')
  assert.deepEqual(draftCalls[1].payload.categories, ['FollowUp'])

  await forwardDraft({
    ewsClient,
    state,
    args: { email_id: 'e1', to: ['b@b.com'], importance: 'normal', categories: ['Shared'] },
  })
  assert.equal(draftCalls[2].payload.importance, 'normal')
  assert.deepEqual(draftCalls[2].payload.categories, ['Shared'])

  await updateDraft({
    ewsClient,
    state,
    args: { draft_id: 'd-1', importance: 'high', categories: [] },
  })
  assert.equal(draftCalls[3].patch.importance, 'high')
  assert.deepEqual(draftCalls[3].patch.categories, [])
})

test('batch email_ids support on moveEmail, markEmail, and deleteEmail with dedup, 50-item cap, partial ACL isolation, and permanent guard', async () => {
  assert.equal(MAX_BATCH_EMAIL_IDS, 50)
  let ewsCalls = 0
  const movedIds = []
  const markedIds = []
  const deletedIds = []

  const ewsClient = {
    async findFolders() { ewsCalls += 1; return RAW_FOLDERS },
    async getItem(id) {
      ewsCalls += 1
      if (id === 'missing-id') {
        throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
      }
      return { id, parentFolderId: id === 'hr-mail' ? 'f-hr' : 'f-inbox' }
    },
    async moveItem(id) { ewsCalls += 1; movedIds.push(id); return { moved: true } },
    async markItem(id) { ewsCalls += 1; markedIds.push(id); return { updated: true } },
    async deleteItem(id) { ewsCalls += 1; deletedIds.push(id); return { deleted: true } },
  }
  const state = {
    access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
  }

  // Mutual exclusion, empty array, >50 limit -> ToolArgsError with 0 EWS calls
  ewsCalls = 0
  await assert.rejects(
    () => moveEmail({ ewsClient, state, args: { email_id: 'e1', email_ids: ['e2'], target_folder: '已发送' } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => markEmail({ ewsClient, state, args: { is_read: true } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => deleteEmail({ ewsClient, state, args: { email_ids: [] } }),
    (err) => err instanceof ToolArgsError,
  )
  await assert.rejects(
    () => markEmail({
      ewsClient,
      state,
      args: { email_ids: Array.from({ length: 51 }, (_, i) => `m-${i}`), is_read: true },
    }),
    (err) => err instanceof ToolArgsError,
  )
  // Permanent delete with batch email_ids -> PERM_001 with ZERO EWS calls
  await assert.rejects(
    () => deleteEmail({ ewsClient, state, args: { email_ids: ['e1', 'e2'], permanent: true } }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
  )
  assert.equal(ewsCalls, 0)

  // Batch move with deduplication and partial failure (hr-mail PERM_001 + missing-id EMAIL_001)
  const batchMove = await moveEmail({
    ewsClient,
    state,
    args: { email_ids: ['e1', 'e1', 'hr-mail', 'missing-id', 'e2'], target_folder: '已发送' },
  })
  assert.equal(batchMove.moved, false)
  assert.equal(batchMove.count, 2)
  assert.deepEqual(batchMove.succeeded_ids, ['e1', 'e2'])
  assert.deepEqual(movedIds, ['e1', 'e2'])
  assert.equal(batchMove.failed.length, 2)
  assert.deepEqual(batchMove.failed.map((f) => [f.email_id, f.code]), [
    ['hr-mail', ERROR_CODES.PERM_001],
    ['missing-id', ERROR_CODES.EMAIL_001],
  ])

  // Batch mark all succeed -> updated: true
  const batchMark = await markEmail({
    ewsClient,
    state,
    args: { email_ids: ['e1', ' e2 ', 'e1'], is_read: true, categories: ['Processed'] },
  })
  assert.deepEqual(batchMark, {
    updated: true,
    count: 2,
    succeeded_ids: ['e1', 'e2'],
    failed: [],
  })
  assert.deepEqual(markedIds, ['e1', 'e2'])

  // Batch delete all succeed -> deleted: true
  const batchDel = await deleteEmail({
    ewsClient,
    state,
    args: { email_ids: ['e1', 'e2'], permanent: false },
  })
  assert.deepEqual(batchDel, {
    deleted: true,
    count: 2,
    succeeded_ids: ['e1', 'e2'],
    failed: [],
  })
  assert.deepEqual(deletedIds, ['e1', 'e2'])
})
