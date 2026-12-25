import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'

import { ExchangeError, ERROR_CODES } from '../../src/errors.js'
import { writeState } from '../../src/state.js'
import { TOOL_NAMES, EXCHANGE_SYSTEM_PROMPT, createExchangeTools, registerExchangeTools } from '../../src/tools/index.js'

const EXPECTED_16_TOOLS = [
  'exchange_list_folders',
  'exchange_create_folder',
  'exchange_search_emails',
  'exchange_read_email',
  'exchange_list_recent_emails',
  'exchange_save_draft',
  'exchange_reply_draft',
  'exchange_forward_draft',
  'exchange_update_draft',
  'exchange_delete_draft',
  'exchange_get_thread',
  'exchange_download_attachment',
  'exchange_save_email',
  'exchange_move_email',
  'exchange_mark_email',
  'exchange_delete_email',
]

function makeFakeEwsClient() {
  const folders = {
    rootId: 'root',
    folders: [
      { id: 'f-inbox', parentId: 'root', name: '收件箱', folderClass: 'IPF.Note', isRootChild: true },
      { id: 'f-sent', parentId: 'root', name: '已发送', folderClass: 'IPF.Note', isRootChild: true },
      { id: 'f-hr', parentId: 'root', name: '人事资料', folderClass: 'IPF.Note', isRootChild: true },
    ],
  }
  const email1 = {
    id: 'email-1',
    parentFolderId: 'f-inbox',
    conversationId: 'conv-1',
    messageId: '<m1@corp>',
    references: [],
    from: 'jira@company.com',
    to: ['me@company.com'],
    cc: [],
    subject: '[JIRA] (CERT-101) AirPlay2 delay issue',
    bodyText: 'Status: Open -> Blocked\nPriority: High\nAssignee: me@company.com\nComment: Please submit fix plan by 2026-11-26.\nAudio sync blocked.',
    bodyHtml: null,
    receivedTime: '2026-11-24T10:00:00.000Z',
    sentTime: '2026-11-24T10:00:00.000Z',
    isRead: false,
    isDraft: false,
    isFlagged: false,
    importance: 'high',
    hasAttachments: true,
    attachments: [{ id: 'att-1', name: 'report.txt', size: 11, content_type: 'text/plain', is_inline: false }],
  }
  return {
    async findFolders() { return folders },
    async createFolder(parentFolderId, folderName) {
      return { id: `f-new-${parentFolderId}`, name: folderName }
    },
    async findItems() { return { items: [email1], total: 1 } },
    async getItem(id) {
      if (id === 'email-1') return email1
      throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
    },
    async findConversationItems() { return [email1] },
    async getItemExportMeta(id) {
      if (id === 'email-1') {
        return {
          id: email1.id,
          parentFolderId: email1.parentFolderId,
          subject: email1.subject,
          receivedTime: email1.receivedTime,
          internetMessageId: email1.messageId,
          size: 160,
          attachments: email1.attachments,
        }
      }
      throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
    },
    async getItemMime(id) {
      if (id === 'email-1') {
        return {
          id: email1.id,
          parentFolderId: email1.parentFolderId,
          subject: email1.subject,
          receivedTime: email1.receivedTime,
          internetMessageId: email1.messageId,
          size: 160,
          mimeBuffer: Buffer.from(`Subject: ${email1.subject}\r\n\r\nMIME_RAW_BODY_SECRET ${email1.bodyText}`),
        }
      }
      throw new ExchangeError(ERROR_CODES.EMAIL_001, 'not found')
    },
    async downloadAttachment() {
      return { id: 'att-1', name: 'report.txt', size: 11, contentType: 'text/plain', buffer: Buffer.from('hello world') }
    },
    async saveDraft() { return { draftId: 'draft-1', savedTime: '2026-11-24T11:00:00.000Z' } },
    async createReplyDraft() {
      return {
        draftId: 'reply-draft-1',
        savedTime: '2026-11-24T11:02:00.000Z',
        subject: 'RE: [JIRA] (CERT-101) AirPlay2 delay issue',
        to: ['jira@company.com'],
        cc: ['team@company.com'],
      }
    },
    async createForwardDraft() {
      return {
        draftId: 'forward-draft-1',
        savedTime: '2026-11-24T11:03:00.000Z',
        subject: 'FW: [JIRA] (CERT-101) AirPlay2 delay issue',
        to: ['partner@company.com'],
        cc: [],
      }
    },
    async updateDraft(id) { return { draftId: id, savedTime: '2026-11-24T11:05:00.000Z' } },
    async deleteDraft() { return { deleted: true } },
    async moveItem() { return { moved: true } },
    async markItem() { return { updated: true } },
    async deleteItem() { return { deleted: true } },
  }
}

test('createExchangeTools defines all 16 tools with valid DSH defineTool schemas and zero send tool', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ex-tools-'))
  try {
    const statePath = join(dir, 'state.json')
    const auditPath = join(dir, 'audit.jsonl')
    await writeState(statePath, {
      version: '1.1.0',
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
        domain: 'CORP',
        username: 'me',
      },
      access: { mode: 'whitelist', folders: ['收件箱', '已发送'], emergencyLock: false },
    })

    const fakeClient = makeFakeEwsClient()
    const tools = createExchangeTools({
      ctx: {},
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxAttachmentBytes: 25 * 1024 * 1024,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
        dataDir: dir,
      },
      statePath,
      auditPath,
      clientFactory: () => fakeClient,
      getPasswordFn: async () => 'secret-pass',
    })

    assert.deepEqual(TOOL_NAMES, EXPECTED_16_TOOLS)
    assert.deepEqual(tools.map((t) => t.name), EXPECTED_16_TOOLS)
    assert.equal(tools.some((t) => /send/i.test(t.name)), false)
    assert.match(EXCHANGE_SYSTEM_PROMPT, /exchange_reply_draft/)
    assert.match(EXCHANGE_SYSTEM_PROMPT, /exchange_save_draft/)
    const saveEmailPromptLine = EXCHANGE_SYSTEM_PROMPT.split('\n').find((line) => line.includes('exchange_save_email'))
    assert.ok(saveEmailPromptLine, 'EXCHANGE_SYSTEM_PROMPT must document exchange_save_email')
    assert.doesNotMatch(saveEmailPromptLine, /jira|atlassian|third-party/i)

    const byName = new Map(tools.map((t) => [t.name, t]))
    const saveEmailDef = byName.get('exchange_save_email')
    assert.ok(saveEmailDef)
    assert.doesNotMatch(saveEmailDef.description, /jira|atlassian|third-party/i)
    const exec = { signal: new AbortController().signal }

    // Execute every single one of the 16 tools and confirm output.render succeeds
    const saveNoAttDir = `${join(dir, 'saved-no-att')}/`
    const calls = [
      ['exchange_list_folders', { readable_only: false }],
      ['exchange_create_folder', { parent_folder: '收件箱', folder_name: '2026-Q4' }],
      ['exchange_search_emails', { folder: '收件箱', query: 'AirPlay2' }],
      ['exchange_read_email', { email_id: 'email-1' }],
      ['exchange_list_recent_emails', { days: 7 }],
      ['exchange_save_draft', { to: ['support@apple.com'], subject: 'Gentle reminder', body_text: 'Hi there' }],
      ['exchange_reply_draft', { email_id: 'email-1', body_text: 'Reply text here', reply_all: true }],
      ['exchange_forward_draft', { email_id: 'email-1', to: ['partner@company.com'], body_text: 'FYI' }],
      ['exchange_update_draft', { draft_id: 'draft-1', subject: 'Updated reminder' }],
      ['exchange_delete_draft', { draft_id: 'draft-1' }],
      ['exchange_get_thread', { email_id: 'email-1' }],
      ['exchange_download_attachment', { email_id: 'email-1', attachment_id: 'att-1', save_path: dir }],
      ['exchange_save_email', { email_id: 'email-1', save_path: saveNoAttDir }],
      ['exchange_move_email', { email_id: 'email-1', target_folder: '已发送' }],
      ['exchange_mark_email', { email_id: 'email-1', is_read: true }],
      ['exchange_delete_email', { email_id: 'email-1', permanent: false }],
    ]

    for (const [name, args] of calls) {
      const def = byName.get(name)
      assert.ok(def, `missing tool ${name}`)
      const value = await def.execute(args, exec)
      assert.ok(value && typeof value === 'object', `${name} returned non-object`)
      const blocks = def.output.render(args, value)
      assert.ok(Array.isArray(blocks) && blocks.length >= 1 && blocks[0].type === 'text')
      if (name === 'exchange_save_email') {
        assert.equal(value.content_type, 'message/rfc822')
        assert.equal(value.folder, '收件箱')
        assert.equal(value.subject, '[JIRA] (CERT-101) AirPlay2 delay issue')
        assert.ok(value.file_name.endsWith('.eml'))
        assert.equal(value.attachments, undefined)
        assert.equal(value.skipped_attachments, undefined)
        const emlBytes = await readFile(value.file_path, 'utf8')
        assert.match(emlBytes, /MIME_RAW_BODY_SECRET/)
      }
    }

    // Execute exchange_save_email with include_attachments: true and assert attachment files + schema
    const saveWithAttDir = `${join(dir, 'saved-with-att')}/`
    const savedWithAtt = await saveEmailDef.execute(
      { email_id: 'email-1', save_path: saveWithAttDir, include_attachments: true },
      exec,
    )
    assert.equal(savedWithAtt.content_type, 'message/rfc822')
    assert.equal(savedWithAtt.folder, '收件箱')
    assert.ok(savedWithAtt.file_name.endsWith('.eml'))
    assert.equal(savedWithAtt.attachments.length, 1)
    assert.equal(savedWithAtt.attachments[0].attachment_id, 'att-1')
    assert.equal(savedWithAtt.attachments[0].file_name, 'report.txt')
    assert.equal(savedWithAtt.attachments[0].size, 11)
    assert.deepEqual(savedWithAtt.skipped_attachments, [])
    assert.equal(await readFile(savedWithAtt.attachments[0].file_path, 'utf8'), 'hello world')
    const withAttBlocks = saveEmailDef.output.render(
      { email_id: 'email-1', save_path: saveWithAttDir, include_attachments: true },
      savedWithAtt,
    )
    assert.ok(Array.isArray(withAttBlocks) && withAttBlocks.length >= 1 && withAttBlocks[0].type === 'text')

    // Verify permanent delete rejected with ExchangeError(PERM_001)
    await assert.rejects(
      () => byName.get('exchange_delete_email').execute({ email_id: 'email-1', permanent: true }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    await assert.rejects(
      () => byName.get('exchange_delete_email').execute({ email_ids: ['email-1'], permanent: true }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )

    // Verify batch email_ids through defineTool wrappers
    const batchMarkToolRes = await byName.get('exchange_mark_email').execute(
      { email_ids: ['email-1'], is_read: true, categories: ['Batch'] },
      exec,
    )
    assert.deepEqual(batchMarkToolRes, {
      updated: true,
      count: 1,
      succeeded_ids: ['email-1'],
      failed: [],
    })

    // Verify AbortError propagates raw without wrapping (Review Focus #5)
    const ac = new AbortController()
    const abortErr = new DOMException('cancelled', 'AbortError')
    ac.abort(abortErr)
    await assert.rejects(
      () => byName.get('exchange_list_folders').execute({}, { signal: ac.signal }),
      (err) => err === abortErr && !(err instanceof ExchangeError),
    )

    // Verify audit log recorded calls and contains zero secret or email body text
    const auditRaw = await readFile(auditPath, 'utf8')
    const lines = auditRaw.trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(lines.length >= 18)
    assert.doesNotMatch(auditRaw, /secret-pass|Gentle reminder|Audio sync blocked|Reply text here|MIME_RAW_BODY_SECRET/)

    // Verify activity.jsonl recorded rich safe summaries for UI history while NEVER leaking passwords, bodies, or base64
    const activityPath = join(dir, 'activity.jsonl')
    const activityRaw = await readFile(activityPath, 'utf8')
    assert.doesNotMatch(activityRaw, /secret-pass|Audio sync blocked|Hi there|Reply text here|MIME_RAW_BODY_SECRET|aGVsbG8gd29ybGQ=/)
    const actLines = activityRaw.trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(actLines.length >= 18)

    const replyDraftDef = byName.get('exchange_reply_draft')
    const replyBlocks = replyDraftDef.output.render(
      { email_id: 'email-1', body_text: 'Reply text here', reply_all: true },
      {
        draft_id: 'reply-draft-1',
        saved_time: '2026-11-24T11:02:00.000Z',
        reply_all: true,
        replied_to_email_id: 'email-1',
        subject: 'RE: [JIRA] (CERT-101) AirPlay2 delay issue',
        to: ['jira@company.com'],
        cc: ['team@company.com'],
      },
    )
    assert.match(replyBlocks[0].text, /草稿箱/)
    assert.match(replyBlocks[0].text, /Outlook\/OWA/)

    const readRec = actLines.find((r) => r.action === 'read_email' && r.outcome === 'ok')
    assert.ok(readRec)
    assert.equal(readRec.summary.subject, '[JIRA] (CERT-101) AirPlay2 delay issue')
    assert.equal(readRec.summary.from, 'jira@company.com')

    const draftRec = actLines.find((r) => r.action === 'save_draft' && r.outcome === 'ok')
    assert.ok(draftRec)
    assert.equal(draftRec.summary.subject, 'Gentle reminder')
    assert.deepEqual(draftRec.summary.to, ['support@apple.com'])
    assert.equal(draftRec.summary.bodyChars, 'Hi there'.length)

    const replyDraftRec = actLines.find((r) => r.action === 'reply_draft' && r.outcome === 'ok')
    assert.ok(replyDraftRec)
    assert.equal(replyDraftRec.category, 'draft')
    assert.equal(replyDraftRec.summary.replyAll, true)
    assert.equal(replyDraftRec.summary.isReply, true)
    assert.equal(replyDraftRec.summary.subject, 'RE: [JIRA] (CERT-101) AirPlay2 delay issue')
    assert.deepEqual(replyDraftRec.summary.to, ['jira@company.com'])
    assert.equal(replyDraftRec.summary.ccCount, 1)
    assert.equal(replyDraftRec.summary.bodyChars, 'Reply text here'.length)

    const updateRec = actLines.find((r) => r.action === 'update_draft' && r.outcome === 'ok')
    assert.ok(updateRec)
    assert.equal(updateRec.summary.subject, 'Updated reminder')
    assert.deepEqual(updateRec.summary.updatedFields, ['subject'])

    const searchRec = actLines.find((r) => r.action === 'search_emails' && r.outcome === 'ok')
    assert.ok(searchRec)
    assert.equal(searchRec.summary.query, 'AirPlay2')

    const attRec = actLines.find((r) => r.action === 'download_attachment' && r.outcome === 'ok')
    assert.ok(attRec)
    assert.equal(attRec.summary.fileName, 'report.txt')
    assert.equal(attRec.summary.size, 11)

    const saveEmailAudit = lines.find((r) => r.action === 'save_email' && r.outcome === 'ok')
    assert.ok(saveEmailAudit)
    assert.equal(saveEmailAudit.folder, '收件箱')
    const saveEmailRecs = actLines.filter((r) => r.action === 'save_email' && r.outcome === 'ok')
    assert.equal(saveEmailRecs.length, 2)
    assert.equal(saveEmailRecs[0].category, 'read')
    assert.equal(saveEmailRecs[0].summary.fileName, savedWithAtt.file_name)
    assert.equal(saveEmailRecs[0].summary.subject, '[JIRA] (CERT-101) AirPlay2 delay issue')
    assert.equal(saveEmailRecs[0].summary.attachmentCount, 0)
    assert.equal(saveEmailRecs[0].summary.skippedAttachmentCount, 0)
    assert.equal(saveEmailRecs[1].summary.attachmentCount, 1)
    assert.equal(saveEmailRecs[1].summary.skippedAttachmentCount, 0)

    const deniedDelRec = actLines.find((r) => r.action === 'delete_email' && r.outcome === 'denied')
    assert.ok(deniedDelRec)
    assert.equal(deniedDelRec.code, 'PERM_001')
    assert.equal(deniedDelRec.summary.permanentAttempt, true)

    // Verify denied read_email (PERM_001) NEVER records forbidden email subject or sender in activity.jsonl
    let hrReplyCalls = 0
    let hrMimeCalls = 0
    const hrClient = {
      ...fakeClient,
      async createReplyDraft(...args) {
        hrReplyCalls += 1
        return fakeClient.createReplyDraft(...args)
      },
      async getItemExportMeta(id) {
        if (id === 'email-hr') {
          return {
            id: 'email-hr',
            parentFolderId: 'f-hr',
            subject: 'CONFIDENTIAL SALARY LETTER',
            receivedTime: '2026-11-24T10:00:00.000Z',
            internetMessageId: '<hr@corp>',
            size: 128,
            attachments: [],
          }
        }
        return fakeClient.getItemExportMeta(id)
      },
      async getItemMime(id) {
        hrMimeCalls += 1
        return fakeClient.getItemMime(id)
      },
      async getItem(id) {
        if (id === 'email-hr') {
          return {
            id: 'email-hr',
            parentFolderId: 'f-hr',
            conversationId: 'conv-hr',
            messageId: '<hr@corp>',
            references: [],
            from: 'hr-secret@company.com',
            to: ['me@company.com'],
            cc: [],
            subject: 'CONFIDENTIAL SALARY LETTER',
            bodyText: 'TOP SECRET COMP',
            bodyHtml: null,
            receivedTime: '2026-11-24T10:00:00.000Z',
            sentTime: '2026-11-24T10:00:00.000Z',
            isRead: false,
            isDraft: false,
            isFlagged: false,
            importance: 'normal',
            hasAttachments: false,
            attachments: [],
          }
        }
        return fakeClient.getItem(id)
      },
    }
    const hrTools = createExchangeTools({
      ctx: {},
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxAttachmentBytes: 25 * 1024 * 1024,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
        dataDir: dir,
      },
      statePath,
      auditPath,
      activityPath,
      clientFactory: () => hrClient,
      getPasswordFn: async () => 'secret-pass',
    })
    const hrRead = hrTools.find((t) => t.name === 'exchange_read_email')
    await assert.rejects(
      () => hrRead.execute({ email_id: 'email-hr', mark_as_read: true }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    const activityAfterHr = await readFile(activityPath, 'utf8')
    assert.doesNotMatch(activityAfterHr, /CONFIDENTIAL SALARY LETTER|hr-secret@company\.com|TOP SECRET COMP/)
    const hrLines = activityAfterHr.trim().split('\n').map((l) => JSON.parse(l))
    const deniedReadRec = hrLines[hrLines.length - 1]
    assert.equal(deniedReadRec.action, 'read_email')
    assert.equal(deniedReadRec.outcome, 'denied')
    assert.equal(deniedReadRec.summary.markAsRead, undefined, 'denied read_email must not claim markAsRead')

    // Review Focus #4: denied exchange_reply_draft on restricted folder -> PERM_001, 0 createReplyDraft calls, zero subject/from leak
    const hrReply = hrTools.find((t) => t.name === 'exchange_reply_draft')
    await assert.rejects(
      () => hrReply.execute({ email_id: 'email-hr', body_text: 'Draft reply attempt', reply_all: false }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    assert.equal(hrReplyCalls, 0)
    const [auditAfterHrReply, activityAfterHrReply] = await Promise.all([
      readFile(auditPath, 'utf8'),
      readFile(activityPath, 'utf8'),
    ])
    assert.doesNotMatch(auditAfterHrReply, /CONFIDENTIAL SALARY LETTER|hr-secret@company\.com|TOP SECRET COMP|Draft reply attempt/)
    assert.doesNotMatch(activityAfterHrReply, /CONFIDENTIAL SALARY LETTER|hr-secret@company\.com|TOP SECRET COMP|Draft reply attempt/)
    const hrReplyLines = activityAfterHrReply.trim().split('\n').map((l) => JSON.parse(l))
    const deniedReplyRec = hrReplyLines[hrReplyLines.length - 1]
    assert.equal(deniedReplyRec.action, 'reply_draft')
    assert.equal(deniedReplyRec.outcome, 'denied')
    assert.equal(deniedReplyRec.code, 'PERM_001')
    assert.equal(deniedReplyRec.summary.subject, undefined)

    // Denied exchange_save_email on restricted folder -> PERM_001, 0 getItemMime calls, zero subject leak
    const hrSaveEmail = hrTools.find((t) => t.name === 'exchange_save_email')
    await assert.rejects(
      () => hrSaveEmail.execute({ email_id: 'email-hr', save_path: dir }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    assert.equal(hrMimeCalls, 0)
    const [auditAfterHrSave, activityAfterHrSave] = await Promise.all([
      readFile(auditPath, 'utf8'),
      readFile(activityPath, 'utf8'),
    ])
    assert.doesNotMatch(auditAfterHrSave, /CONFIDENTIAL SALARY LETTER/)
    assert.doesNotMatch(activityAfterHrSave, /CONFIDENTIAL SALARY LETTER/)
    const hrSaveLines = activityAfterHrSave.trim().split('\n').map((l) => JSON.parse(l))
    const deniedSaveRec = hrSaveLines[hrSaveLines.length - 1]
    assert.equal(deniedSaveRec.action, 'save_email')
    assert.equal(deniedSaveRec.outcome, 'denied')
    assert.equal(deniedSaveRec.code, 'PERM_001')
    assert.equal(deniedSaveRec.summary.subject, undefined)

    // emergencyLock -> exchange_save_email rejects with PERM_001 before any EWS calls
    const lockedStatePath = join(dir, 'locked-state.json')
    await writeState(lockedStatePath, {
      version: '1.1.0',
      account: {
        serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
        email: 'me@company.com',
        domain: 'CORP',
        username: 'me',
      },
      access: { mode: 'whitelist', folders: ['收件箱'], emergencyLock: true },
    })
    let lockedMetaCalls = 0
    const lockedTools = createExchangeTools({
      ctx: {},
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxAttachmentBytes: 25 * 1024 * 1024,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
        dataDir: dir,
      },
      statePath: lockedStatePath,
      auditPath,
      activityPath,
      clientFactory: () => ({
        ...fakeClient,
        async getItemExportMeta(...a) {
          lockedMetaCalls += 1
          return fakeClient.getItemExportMeta(...a)
        },
      }),
      getPasswordFn: async () => 'secret-pass',
    })
    await assert.rejects(
      () => lockedTools.find((t) => t.name === 'exchange_save_email').execute({ email_id: 'email-1' }, exec),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )
    assert.equal(lockedMetaCalls, 0)

    // C1 regression: exchange_read_email on an email with EMPTY subject must NEVER leak body_text into activity.jsonl
    const blankSubjEmail = {
      id: 'email-blank-subj',
      parentFolderId: 'f-inbox',
      conversationId: 'conv-blank',
      messageId: '<blank@corp>',
      references: [],
      from: 'pm@company.com',
      to: ['me@company.com'],
      cc: [],
      subject: '',
      bodyText: 'ULTRA_PRIVATE_BODY_SENTENCE please reply by 2026-11-28.',
      bodyHtml: null,
      receivedTime: '2026-11-24T12:00:00.000Z',
      sentTime: '2026-11-24T12:00:00.000Z',
      isRead: false,
      isDraft: false,
      isFlagged: false,
      importance: 'high',
      hasAttachments: false,
      attachments: [],
    }
    const blankClient = {
      ...fakeClient,
      async findItems() { return { items: [blankSubjEmail], total: 1 } },
      async getItem(id) {
        if (id === 'email-blank-subj') return blankSubjEmail
        return fakeClient.getItem(id)
      },
    }
    const blankTools = createExchangeTools({
      ctx: {},
      config: {
        maxSearchResults: 100,
        maxAttachmentMb: 25,
        maxAttachmentBytes: 25 * 1024 * 1024,
        maxBodyChars: 20000,
        requestTimeoutSeconds: 30,
        requestTimeoutMs: 30000,
        explicitPrefix: '@mail',
        dataDir: dir,
      },
      statePath,
      auditPath,
      activityPath,
      clientFactory: () => blankClient,
      getPasswordFn: async () => 'secret-pass',
    })
    const blankRead = await blankTools.find((t) => t.name === 'exchange_read_email').execute({ email_id: 'email-blank-subj' }, exec)
    assert.ok(blankRead.body_text.includes('ULTRA_PRIVATE_BODY_SENTENCE'))
    const activityAfterBlank = await readFile(activityPath, 'utf8')
    assert.doesNotMatch(activityAfterBlank, /ULTRA_PRIVATE_BODY_SENTENCE/, 'read_email must never leak body_text into activity.jsonl when subject is empty')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('registerExchangeTools gates all 16 tools and systemPrompt section behind @mail session scope', async () => {
  let registeredPrompt = null
  const ctx = new Context()
  ctx.provide('systemPrompt', {
    tools() { return () => {} },
    section(sec) {
      registeredPrompt = sec
      return () => { registeredPrompt = null }
    },
  })
  const runtime = ctx.plugin(ToolsService)
  await runtime
  const registry = ctx.tools
  const disposeRoot = registry.setRoot(new NativeToolRegistry())
  const active = { session: { id: 'active' } }
  const inactive = { session: { id: 'inactive' } }
  let activated = false

  const dispose = registerExchangeTools(ctx, {
    tools: createExchangeTools({
      ctx,
      config: { maxSearchResults: 100, maxAttachmentMb: 25, maxAttachmentBytes: 25 * 1024 * 1024, maxBodyChars: 20000, requestTimeoutSeconds: 30, requestTimeoutMs: 30000, explicitPrefix: '@mail', dataDir: '/tmp' },
      statePath: '/tmp/nonexistent.json',
      auditPath: '/tmp/nonexistent-audit.jsonl',
      clientFactory: makeFakeEwsClient,
      getPasswordFn: async () => 'x',
    }),
    scope: { isSessionActivated: (session) => activated && session === active.session },
  })

  assert.equal(ToolStep.capture(registry, active).declarations.length, 0)
  assert.equal(registeredPrompt.text({ agent: active }), '')
  activated = true
  const step = ToolStep.capture(registry, active)
  assert.deepEqual(step.declarations.map((def) => def.name), EXPECTED_16_TOOLS)
  const denied = [undefined, {}, inactive]
  for (const agent of denied) {
    assert.equal(registry.getAll(agent).length, 0)
    assert.equal(registeredPrompt.text({ agent }), '')
  }
  for (const def of step.declarations) {
    assert.equal(step.declares(registry.get(def.name, active)), true)
    for (const agent of denied) {
      assert.equal(registry.get(def.name, agent), undefined)
      await assert.rejects(() => def.execute({}, { agent }), { code: 'PERM_001' })
    }
  }
  assert.equal(registeredPrompt.text({ agent: active }), EXCHANGE_SYSTEM_PROMPT)
  dispose()
  assert.deepEqual(registry.getAll(active), [])
  assert.equal(registeredPrompt, null)
  disposeRoot()
  await runtime.dispose()
})

test('index.js does not require credentials at top-level so dsh-headless can activate the plugin', async () => {
  const entry = await import('../../index.js')
  assert.ok(Array.isArray(entry.inject))
  assert.ok(!entry.inject.includes('credentials'), 'top-level inject must not require credentials for headless compatibility')
  assert.ok(entry.inject.includes('tools'))
  assert.ok(entry.inject.includes('sessionProjections'))
  assert.ok(entry.inject.includes('systemPrompt'))

  // Apply on a headless-like context without credentials or webServer
  const tools = new NativeToolRegistry()
  const session = {}
  const headlessCtx = {
    tools,
    sessionProjections: { register() { return { stateOf(s) { return s === session }, dispose() {} } } },
    systemPrompt: { section() { return () => {} } },
    effect(fn) { return fn() },
    inject() {}, // webServer/connection/credentials never become ready in headless
  }
  await entry.apply(headlessCtx, {})
  assert.equal(tools.getAll({ session }).length, 16)
  assert.deepEqual(tools.getAll(), [])
})
