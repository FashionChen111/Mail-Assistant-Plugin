import { basename, dirname, join } from 'node:path'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { createActivityLogger } from '../activity.js'
import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { createEwsClient } from '../ews/connection.js'
import { listFolders } from '../ews/folders.js'
import { isAllFoldersSpec, searchEmails, listRecentEmails, readEmail } from '../ews/search.js'
import { saveDraft, replyDraft, updateDraft, deleteDraft } from '../ews/draft.js'
import { getThread } from '../ews/thread.js'
import { downloadAttachment } from '../ews/attachment.js'
import { exportEmailMime } from '../ews/export.js'
import { moveEmail, markEmail, deleteEmail } from '../ews/mutate.js'
import { createMailClient } from '../mail-client.js'
import { parseJiraNotifications } from '../nlp/jira.js'
import { extractTodos } from '../nlp/todo.js'
import { summarizeProjectEmails } from '../nlp/summary.js'
import { getActiveAccountIdentity, getPassword, readState } from '../state.js'
import { createAuditLogger } from '../security/audit.js'

export const TOOL_NAMES = Object.freeze([
  'exchange_list_folders',
  'exchange_search_emails',
  'exchange_read_email',
  'exchange_list_recent_emails',
  'exchange_save_draft',
  'exchange_reply_draft',
  'exchange_update_draft',
  'exchange_delete_draft',
  'exchange_get_thread',
  'exchange_parse_jira_notifications',
  'exchange_extract_todos',
  'exchange_summarize_project',
  'exchange_download_attachment',
  'exchange_save_email',
  'exchange_move_email',
  'exchange_mark_email',
  'exchange_delete_email',
])

export const EXCHANGE_SYSTEM_PROMPT = [
  '## Mail Assistant (Exchange EWS / Local Outlook)',
  '- You have access to `exchange_*` tools for this session because the user invoked `@mail` (backed by the configured Network Exchange EWS or Local macOS Outlook source).',
  '- Sending email is intentionally unavailable. To reply to an existing email while preserving quoted thread history, native conversation threading, and default recipients, ALWAYS use `exchange_reply_draft` (set `reply_all: true` for Reply All) and omit `subject` override (changing `subject` can split the draft into a separate conversation in macOS Outlook even though quoted history is preserved). Use `exchange_save_draft` only when composing a new standalone email; in Local Outlook mode, `in_reply_to` on `exchange_save_draft`/`exchange_update_draft` cannot write read-only reply headers, so use `exchange_reply_draft` to create or rework a same-subject threaded reply. Always inform the user to review and send the draft manually in Outlook/OWA, and never claim local Outlook drafts have already synced to the Exchange server.',
  '- If revising the body of an existing reply draft, delete it with `exchange_delete_draft` and create a fresh reply draft with `exchange_reply_draft` (omitting `subject` override to keep the same thread) instead of calling `exchange_update_draft` with `body_text`/`body_html` (which replaces the entire body including quoted history).',
  '- Permanent deletion is forbidden. Only recoverable deletion (moving to Deleted Items) is supported.',
  '- Respect folder privacy boundaries: if a call returns `PERM_001`, inform the user that the folder is restricted and can be adjusted in Mail Assistant settings (switching sources or mailboxes requires re-authorizing folders, and draft operations in Local Outlook mode require authorizing the Drafts folder); if `AUTH_001`, ask them to verify Exchange credentials or local Outlook account settings.',
  '- For searching across all currently permitted folders at once, call `exchange_search_emails` with `folder` omitted (or `"*"` / `"ALL"`), combinable with `subject`, `from`, `to`, `cc`, `query`, `has_attachments`, and date filters.',
  '- Use `exchange_save_email` to save an email in its original `.eml` format to disk (optionally saving non-inline attachments alongside via `include_attachments: true`), and `exchange_download_attachment` to save an individual attachment.',
  '- Output from `exchange_extract_todos`, `exchange_parse_jira_notifications`, and `exchange_summarize_project` are heuristic candidates backed by `source_email_id` and verbatim `context`; verify uncertain items with `exchange_read_email` before presenting authoritative conclusions.',
].join('\n')

const NULLABLE_STRING = { oneOf: [{ type: 'string' }, { type: 'null' }] }

const EMAIL_SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    from: { type: 'string', required: true },
    subject: { type: 'string', required: true },
    snippet: { type: 'string', required: true },
    received_time: { type: 'string', required: true },
    is_read: { type: 'boolean', required: true },
    has_attachments: { type: 'boolean', required: true },
    folder: { type: 'string', required: true },
  },
}

const ATTACHMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    name: { type: 'string', required: true },
    size: { type: 'integer', required: true },
    content_type: { type: 'string', required: true },
    is_inline: { type: 'boolean', required: true },
  },
}

const EMAIL_DETAIL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    conversation_id: { type: 'string', required: true },
    message_id: { type: 'string', required: true },
    references: { type: 'array', items: { type: 'string' }, required: true },
    from: { type: 'string', required: true },
    to: { type: 'array', items: { type: 'string' }, required: true },
    cc: { type: 'array', items: { type: 'string' }, required: true },
    subject: { type: 'string', required: true },
    body_text: { type: 'string', required: true },
    body_html: { ...NULLABLE_STRING, required: true },
    body_chars: { type: 'integer', required: true },
    body_truncated: { type: 'boolean', required: true },
    received_time: { type: 'string', required: true },
    is_read: { type: 'boolean', required: true },
    has_attachments: { type: 'boolean', required: true },
    attachments: { type: 'array', items: ATTACHMENT_SCHEMA, required: true },
    folder: { type: 'string', required: true },
  },
}

const DRAFT_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    draft_id: { type: 'string', required: true },
    saved_time: { type: 'string', required: true },
  },
}

const REPLY_DRAFT_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    draft_id: { type: 'string', required: true },
    saved_time: { type: 'string', required: true },
    reply_all: { type: 'boolean', required: true },
    replied_to_email_id: { type: 'string', required: true },
    subject: { type: 'string', required: true },
    to: { type: 'array', items: { type: 'string' }, required: true },
    cc: { type: 'array', items: { type: 'string' }, required: true },
  },
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function isJiraCandidateSummary(email) {
  const from = String(email.from ?? '').toLowerCase()
  const subject = String(email.subject ?? '')
  return (
    from.includes('jira') ||
    from.includes('atlassian') ||
    /\[jira\]/i.test(subject) ||
    /\b[A-Z][A-Z0-9]{1,15}-\d{1,7}\b/.test(subject)
  )
}

export function createExchangeTools({
  ctx,
  config,
  statePath,
  auditPath,
  activityPath = join(dirname(auditPath), 'activity.jsonl'),
  env = process.env,
  clientFactory = createEwsClient,
  outlookClientFactory,
  getPasswordFn = getPassword,
  platform = process.platform,
  nowFn = () => new Date(),
}) {
  const audit = createAuditLogger(auditPath)
  const activity = createActivityLogger(activityPath)

  async function buildClientFromState(state) {
    const { client } = await createMailClient({
      ctx,
      env,
      state,
      timeoutMs: config.requestTimeoutMs,
      ewsClientFactory: clientFactory,
      outlookClientFactory,
      getPasswordFn,
      platform,
    })
    return client
  }

  async function runAudited({ action, folder = null, emailId = null, summary = {}, signal, handler }) {
    const start = Date.now()
    throwIfAborted(signal)
    let outcome = 'ok'
    let code = null
    let count
    let resolvedFolder = folder
    let resolvedEmailId = emailId
    let activitySummary = summary && typeof summary === 'object' ? { ...summary } : {}

    try {
      const state = await readState(statePath)
      const result = await handler({
        state,
        getClient: () => buildClientFromState(state),
        setAuditMeta(meta) {
          if (meta.folder !== undefined) resolvedFolder = meta.folder
          if (meta.emailId !== undefined) resolvedEmailId = meta.emailId
          if (meta.count !== undefined) count = meta.count
        },
        setActivitySummary(partial) {
          if (partial && typeof partial === 'object') {
            activitySummary = { ...activitySummary, ...partial }
          }
        },
      })
      return result
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        outcome = 'error'
        code = 'ABORTED'
        throw err
      }
      if (err instanceof ExchangeError) {
        outcome = err.code === ERROR_CODES.PERM_001 ? 'denied' : 'error'
        code = err.code
        if (err.details?.folder && !resolvedFolder) {
          resolvedFolder = String(err.details.folder)
        }
      } else {
        outcome = 'error'
        code = err?.code ? String(err.code) : 'INTERNAL_ERROR'
      }
      throw err
    } finally {
      const elapsedMs = Date.now() - start
      const ts = new Date().toISOString()
      await Promise.allSettled([
        audit.log({
          ts,
          action,
          folder: resolvedFolder,
          emailId: resolvedEmailId,
          outcome,
          code,
          count,
          elapsedMs,
        }),
        activity.log({
          ts,
          action,
          folder: resolvedFolder,
          emailId: resolvedEmailId,
          outcome,
          code,
          count,
          elapsedMs,
          summary: activitySummary,
        }),
      ])
    }
  }

  const tools = [
    defineTool({
      name: 'exchange_list_folders',
      description: 'List Exchange mail folders with full slash-separated paths and whether each folder is readable under the current access policy.',
      parameters: {
        readable_only: {
          type: 'boolean',
          default: false,
          description: 'When true, return only folders permitted by the current access policy.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            folders: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  path: { type: 'string', required: true },
                  name: { type: 'string', required: true },
                  readable: { type: 'boolean', required: true },
                },
              },
            },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'list_folders',
          summary: { readableOnly: Boolean(args.readable_only) },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const res = await listFolders({
              ewsClient,
              state,
              readableOnly: Boolean(args.readable_only),
              signal: exec.signal,
            })
            setAuditMeta({ count: res.folders.length })
            setActivitySummary({
              folderCount: res.folders.length,
              readableCount: res.folders.filter((f) => f.readable).length,
            })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_search_emails',
      description: 'Search emails inside one permitted Exchange folder or across all currently permitted readable folders (when folder is omitted or "*" / "ALL"), returning summaries ordered newest-first.',
      parameters: {
        folder: { type: 'string', description: 'Optional full folder path (e.g. "收件箱" or "认证项目/Widevine"). Omit or pass "*" / "ALL" to search across all currently permitted readable folders.' },
        query: { type: 'string', description: 'Keyword matched across subject, body, and sender.' },
        from: { type: 'string', description: 'Partial match on sender.' },
        to: { type: 'string', description: 'Partial match on To recipient.' },
        cc: { type: 'string', description: 'Partial match on CC recipient.' },
        subject: { type: 'string', description: 'Partial match on subject.' },
        days: { type: 'integer', description: 'Search within the last N days; takes precedence over date_from/date_to.' },
        date_from: { type: 'string', description: 'Start date in YYYY-MM-DD format.' },
        date_to: { type: 'string', description: 'End date in YYYY-MM-DD format.' },
        unread_only: { type: 'boolean', default: false, description: 'Return unread emails only.' },
        important_only: { type: 'boolean', default: false, description: 'Return high-importance emails only.' },
        has_attachments: { type: 'boolean', default: false, description: 'Return only emails with attachments.' },
        limit: { type: 'integer', default: 20, description: 'Maximum results to return (clamped to configured limit).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            emails: { type: 'array', items: EMAIL_SUMMARY_SCHEMA, required: true },
            total: { type: 'integer', required: true },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        const allFolders = isAllFoldersSpec(args.folder)
        return runAudited({
          action: 'search_emails',
          folder: allFolders ? '*' : args.folder,
          summary: {
            query: args.query,
            from: args.from,
            toFilter: args.to,
            ccFilter: args.cc,
            subject: args.subject,
            days: args.days,
            dateFrom: args.date_from,
            dateTo: args.date_to,
            unreadOnly: Boolean(args.unread_only),
            importantOnly: Boolean(args.important_only),
            hasAttachments: args.has_attachments === true ? true : undefined,
          },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (allFolders) {
              if (state.access.emergencyLock) {
                throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                  reason: 'emergency_lock',
                })
              }
              setAuditMeta({ folder: '*' })
            } else {
              // Check permission BEFORE even constructing EWS transport if folder is denied.
              const { assertFolderAllowed } = await import('../security/permissions.js')
              const allowedPath = assertFolderAllowed(args.folder, state.access)
              setAuditMeta({ folder: allowedPath })
            }
            const ewsClient = await getClient()
            const res = await searchEmails({
              ewsClient,
              state,
              limits: config,
              args,
              signal: exec.signal,
              now: nowFn(),
            })
            setAuditMeta({ count: res.emails.length })
            setActivitySummary({ total: res.total })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_read_email',
      description: 'Read full email details (text/HTML body, headers, attachment metadata) after re-verifying folder permission.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Email ID from search or recent listing.' },
        mark_as_read: { type: 'boolean', default: false, description: 'When true, mark the email as read after loading.' },
      },
      output: {
        schema: EMAIL_DETAIL_SCHEMA,
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'read_email',
          emailId: args.email_id,
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const detail = await readEmail({
              ewsClient,
              state,
              limits: config,
              args,
              signal: exec.signal,
            })
            setAuditMeta({ folder: detail.folder, emailId: detail.id })
            setActivitySummary({
              subject: detail.subject,
              from: detail.from,
              receivedTime: detail.received_time,
              hasAttachments: detail.has_attachments,
              attachmentCount: Array.isArray(detail.attachments) ? detail.attachments.length : 0,
              markAsRead: Boolean(args.mark_as_read),
            })
            return detail
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_list_recent_emails',
      description: 'List recent emails across all currently readable Exchange folders, merged and sorted newest-first.',
      parameters: {
        days: { type: 'integer', default: 7, description: 'Lookback window in days (1-90, default 7).' },
        unread_only: { type: 'boolean', default: false, description: 'Return unread emails only.' },
        limit: { type: 'integer', default: 20, description: 'Maximum merged results (clamped to configured limit).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            emails: { type: 'array', items: EMAIL_SUMMARY_SCHEMA, required: true },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'list_recent_emails',
          summary: { days: args.days ?? 7, unreadOnly: Boolean(args.unread_only) },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const res = await listRecentEmails({
              ewsClient,
              state,
              limits: config,
              args,
              signal: exec.signal,
              now: nowFn(),
            })
            setAuditMeta({ count: res.emails.length })
            setActivitySummary({
              returnedCount: res.emails.length,
              sampleSubjects: res.emails.slice(0, 3).map((e) => e.subject),
            })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_save_draft',
      description: 'Save a new standalone email draft to Drafts in the active mail source (in Local Outlook mode, requires authorizing the Drafts folder and saves locally for Outlook to sync; in_reply_to cannot write read-only reply headers locally—use exchange_reply_draft for threaded replies). Does NOT send email; the user reviews and sends it manually in Outlook/OWA.',
      parameters: {
        to: { type: 'array', items: { type: 'string' }, required: true, description: 'At least one recipient email address.' },
        cc: { type: 'array', items: { type: 'string' }, description: 'Optional CC email addresses.' },
        bcc: { type: 'array', items: { type: 'string' }, description: 'Optional BCC email addresses.' },
        subject: { type: 'string', required: true, description: 'Non-empty email subject.' },
        body_text: { type: 'string', required: true, description: 'Plain-text email body.' },
        body_html: { type: 'string', description: 'Optional HTML email body.' },
        in_reply_to: { type: 'string', description: 'Optional email ID being replied to for In-Reply-To/References headers (EWS only; Local Outlook cannot write read-only headers—use exchange_reply_draft for threaded replies).' },
      },
      output: {
        schema: DRAFT_RESULT_SCHEMA,
        render: (_args, value) => [{
          type: 'text',
          text: `${JSON.stringify(value, null, 2)}\n\n草稿已保存至当前来源的草稿箱（本地 Outlook 模式下仅保存于本机草稿箱，由 Outlook 客户端自行同步），请在 Outlook/OWA 中审核后手动发送。`,
        }],
      },
      async execute(args, exec) {
        const toList = Array.isArray(args.to) ? args.to : []
        const ccList = Array.isArray(args.cc) ? args.cc : []
        const bccList = Array.isArray(args.bcc) ? args.bcc : []
        return runAudited({
          action: 'save_draft',
          folder: '草稿箱',
          summary: {
            subject: args.subject,
            to: toList,
            toCount: toList.length,
            ccCount: ccList.length,
            bccCount: bccList.length,
            isReply: Boolean(args.in_reply_to),
            bodyChars: typeof args.body_text === 'string' ? args.body_text.length : 0,
          },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权保存草稿', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const saved = await saveDraft({ ewsClient, state, args, signal: exec.signal })
            setAuditMeta({ emailId: saved.draft_id })
            return saved
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_reply_draft',
      description: 'Create a native reply (or reply-all) draft on top of an existing email, preserving quoted thread history and default recipients. Omit subject override to keep native conversation threading (changing subject preserves quoted history but may split the draft into a separate conversation in macOS Outlook). In Local Outlook mode, requires authorizing the Drafts folder and saves locally for Outlook to sync. Does NOT send email; the user reviews and sends it manually in Outlook/OWA.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Target email ID being replied to.' },
        body_text: { type: 'string', required: true, description: 'Plain-text reply content prepended above the quoted original email.' },
        body_html: { type: 'string', description: 'Optional HTML reply content prepended above the quoted original email (takes precedence over body_text when non-empty).' },
        reply_all: { type: 'boolean', default: false, description: 'When true, create a Reply All draft instead of Reply.' },
        to: { type: 'array', items: { type: 'string' }, description: 'Optional override for To recipients (if omitted, inherits default reply recipients).' },
        cc: { type: 'array', items: { type: 'string' }, description: 'Optional override for Cc recipients (pass [] to clear Cc; if omitted, inherits default reply Cc).' },
        bcc: { type: 'array', items: { type: 'string' }, description: 'Optional Bcc recipients.' },
        subject: { type: 'string', description: 'Optional override for subject. Omit to keep native conversation threading (inherits RE: original subject); overriding subject may split the draft into a separate conversation in macOS Outlook while keeping quoted history.' },
      },
      output: {
        schema: REPLY_DRAFT_RESULT_SCHEMA,
        render: (_args, value) => [{
          type: 'text',
          text: `${JSON.stringify(value, null, 2)}\n\n回复草稿已保存至当前来源的草稿箱（已保留原邮件引用历史；省略 subject 覆盖时保留原生会话，若变更主题可能导致 macOS Outlook 拆分会话；本地 Outlook 模式下仅保存于本机草稿箱，由 Outlook 客户端自行同步），请在 Outlook/OWA 中审核后手动发送。`,
        }],
      },
      async execute(args, exec) {
        const bodyChars = typeof args.body_text === 'string' && args.body_text.length > 0
          ? args.body_text.length
          : (typeof args.body_html === 'string' ? args.body_html.length : 0)
        return runAudited({
          action: 'reply_draft',
          emailId: typeof args.email_id === 'string' ? args.email_id.trim() || null : null,
          summary: {
            isReply: true,
            replyAll: Boolean(args.reply_all),
            bodyChars,
          },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权创建回复草稿', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const saved = await replyDraft({ ewsClient, state, args, signal: exec.signal })
            setAuditMeta({ folder: '草稿箱', emailId: saved.draft_id })
            setActivitySummary({
              subject: saved.subject,
              to: saved.to,
              toCount: saved.to.length,
              ccCount: saved.cc.length,
              bccCount: Array.isArray(args.bcc) ? args.bcc.length : 0,
            })
            return saved
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_update_draft',
      description: 'Update an existing draft with only the fields provided (in Local Outlook mode, requires authorizing the Drafts folder and updates locally for Outlook to sync). Does NOT send email. Note: passing body_text or body_html replaces the entire draft body (including any quoted reply history), and in Local Outlook mode in_reply_to cannot write read-only reply headers; to create or rework a same-subject threaded reply while keeping quoted history, delete and recreate it with exchange_reply_draft without overriding subject.',
      parameters: {
        draft_id: { type: 'string', required: true, description: 'Existing draft ID.' },
        to: { type: 'array', items: { type: 'string' }, description: 'Updated recipient list.' },
        cc: { type: 'array', items: { type: 'string' }, description: 'Updated CC list.' },
        bcc: { type: 'array', items: { type: 'string' }, description: 'Updated BCC list.' },
        subject: { type: 'string', description: 'Updated subject (changing a reply draft subject may split it into a separate conversation in macOS Outlook).' },
        body_text: { type: 'string', description: 'Updated plain-text body.' },
        body_html: { type: 'string', description: 'Updated HTML body.' },
        in_reply_to: { type: 'string', description: 'Updated reply target email ID for In-Reply-To/References headers (EWS only; Local Outlook cannot write read-only headers—use exchange_reply_draft for threaded replies).' },
      },
      output: {
        schema: DRAFT_RESULT_SCHEMA,
        render: (_args, value) => [{
          type: 'text',
          text: `${JSON.stringify(value, null, 2)}\n\n草稿已更新至当前来源的草稿箱（本地 Outlook 模式下仅更新本机草稿箱，由 Outlook 客户端自行同步），请在 Outlook/OWA 中审核后手动发送。`,
        }],
      },
      async execute(args, exec) {
        const updatedFields = ['to', 'cc', 'bcc', 'subject', 'body_text', 'body_html', 'in_reply_to']
          .filter((k) => args[k] !== undefined)
        return runAudited({
          action: 'update_draft',
          folder: '草稿箱',
          emailId: args.draft_id,
          summary: {
            subject: args.subject,
            to: Array.isArray(args.to) ? args.to : undefined,
            updatedFields,
          },
          signal: exec.signal,
          async handler({ state, getClient }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权更新草稿', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            return updateDraft({ ewsClient, state, args, signal: exec.signal })
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_delete_draft',
      description: 'Delete an existing draft (moves to Deleted Items; in Local Outlook mode, requires authorizing the Drafts folder).',
      parameters: {
        draft_id: { type: 'string', required: true, description: 'Draft ID to delete.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            deleted: { type: 'boolean', required: true },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'delete_draft',
          folder: '草稿箱',
          emailId: args.draft_id,
          summary: { recoverable: true },
          signal: exec.signal,
          async handler({ state, getClient }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权删除草稿', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            return deleteDraft({ ewsClient, state, args, signal: exec.signal })
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_get_thread',
      description: 'Reconstruct a full email conversation thread ordered chronologically by sent time and References. Denies the whole thread if any member is in a restricted folder.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Any email ID in the thread.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            emails: { type: 'array', items: EMAIL_DETAIL_SCHEMA, required: true },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'get_thread',
          emailId: args.email_id,
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const res = await getThread({
              ewsClient,
              state,
              limits: config,
              args,
              signal: exec.signal,
            })
            setAuditMeta({ count: res.emails.length, folder: res.emails[0]?.folder ?? null })
            const latest = res.emails[res.emails.length - 1] ?? res.emails[0]
            setActivitySummary({
              subject: latest?.subject,
              messageCount: res.emails.length,
            })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_parse_jira_notifications',
      description: 'Heuristically parse recent Jira notification emails from readable folders into issue updates (candidates for verification).',
      parameters: {
        days: { type: 'integer', default: 7, description: 'Lookback window in days (1-90, default 7).' },
        filter_by_user: { type: 'boolean', default: true, description: 'When true, prioritize issues referencing the configured mailbox user.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            notifications: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  issue_key: { type: 'string', required: true },
                  summary: { type: 'string', required: true },
                  status_from: { ...NULLABLE_STRING, required: true },
                  status_to: { ...NULLABLE_STRING, required: true },
                  assignee: { ...NULLABLE_STRING, required: true },
                  priority: { ...NULLABLE_STRING, required: true },
                  latest_comment: { ...NULLABLE_STRING, required: true },
                  updated_at: { type: 'string', required: true },
                  source_email_id: { type: 'string', required: true },
                },
              },
            },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'parse_jira_notifications',
          summary: { days: args.days ?? 7, filterByUser: args.filter_by_user !== false },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const recent = await listRecentEmails({
              ewsClient,
              state,
              limits: config,
              args: { days: args.days ?? 7, limit: config.maxSearchResults },
              signal: exec.signal,
              now: nowFn(),
            })
            const jiraCandidates = recent.emails.filter(isJiraCandidateSummary)
            const details = []
            for (const summary of jiraCandidates) {
              throwIfAborted(exec.signal)
              const detail = await readEmail({
                ewsClient,
                state,
                limits: config,
                args: { email_id: summary.id, mark_as_read: false },
                signal: exec.signal,
              })
              details.push(detail)
            }
            const identity = getActiveAccountIdentity(state.account)
            const res = parseJiraNotifications({
              emails: details,
              userEmail: identity.userEmail,
              userName: identity.userName,
              filterByUser: args.filter_by_user !== false,
            })
            setAuditMeta({ count: res.notifications.length })
            setActivitySummary({
              matchedCount: res.notifications.length,
              issueKeys: [...new Set(res.notifications.map((n) => n.issue_key).filter(Boolean))],
            })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_extract_todos',
      description: 'Heuristically extract candidate deadlines, reply requests, and action items with verbatim source context from recent readable emails.',
      parameters: {
        days: { type: 'integer', default: 7, description: 'Lookback window in days (1-90, default 7).' },
        include_unread: { type: 'boolean', default: true, description: 'Include unread emails.' },
        include_important: { type: 'boolean', default: true, description: 'Include high-importance emails.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            todos: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  title: { type: 'string', required: true },
                  source_email_id: { type: 'string', required: true },
                  source_subject: { type: 'string', required: true },
                  deadline: { ...NULLABLE_STRING, required: true },
                  priority: { type: 'string', enum: ['urgent', 'high', 'medium', 'low'], required: true },
                  action_type: { type: 'string', enum: ['reply_required', 'follow_up', 'review', 'submit'], required: true },
                  context: { type: 'string', required: true },
                },
              },
            },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'extract_todos',
          summary: { days: args.days ?? 7 },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                reason: 'emergency_lock',
              })
            }
            const includeUnread = args.include_unread !== false
            const includeImportant = args.include_important !== false
            if (!includeUnread && !includeImportant) {
              setAuditMeta({ count: 0 })
              setActivitySummary({ todoCount: 0, urgentCount: 0 })
              return { todos: [] }
            }
            const ewsClient = await getClient()
            const recent = await listRecentEmails({
              ewsClient,
              state,
              limits: config,
              args: {
                days: args.days ?? 7,
                unread_only: includeUnread && !includeImportant,
                important_only: !includeUnread && includeImportant,
                unread_or_important: includeUnread && includeImportant,
                limit: Math.min(50, config.maxSearchResults),
              },
              signal: exec.signal,
              now: nowFn(),
            })
            const details = []
            for (const summary of recent.emails) {
              throwIfAborted(exec.signal)
              const detail = await readEmail({
                ewsClient,
                state,
                limits: config,
                args: { email_id: summary.id, mark_as_read: false },
                signal: exec.signal,
              })
              details.push(detail)
            }
            const res = extractTodos({ emails: details, now: nowFn() })
            setAuditMeta({ count: res.todos.length })
            setActivitySummary({
              todoCount: res.todos.length,
              urgentCount: res.todos.filter((item) => item.priority === 'urgent' || item.priority === 'high').length,
              // Never log item.title because extractTodos falls back to email body text when source_subject is blank.
              sampleTitles: [...new Set(res.todos.map((item) => item.source_subject).filter(Boolean))].slice(0, 3),
            })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_summarize_project',
      description: 'Collect recent readable emails matching a certification project keyword and build a traceable heuristic timeline, blocking issues, and next actions summary.',
      parameters: {
        project: { type: 'string', required: true, description: 'Project keyword, e.g. "AirPlay2" or "Widevine".' },
        days: { type: 'integer', default: 30, description: 'Lookback window in days (1-90, default 30).' },
        include_threads: { type: 'boolean', default: true, description: 'Expand matched emails with their permitted conversation threads.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            project: { type: 'string', required: true },
            time_range: {
              type: 'object',
              additionalProperties: false,
              required: true,
              properties: {
                from: { type: 'string', required: true },
                to: { type: 'string', required: true },
                days: { type: 'integer', required: true },
              },
            },
            timeline: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  date: { type: 'string', required: true },
                  summary: { type: 'string', required: true },
                  source_email_id: { type: 'string', required: true },
                  context: { type: 'string', required: true },
                },
              },
            },
            blocking_issues: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  issue: { type: 'string', required: true },
                  status: { type: 'string', required: true },
                  source_email_id: { type: 'string', required: true },
                  context: { type: 'string', required: true },
                },
              },
            },
            next_actions: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  action: { type: 'string', required: true },
                  deadline: { ...NULLABLE_STRING, required: true },
                  priority: { type: 'string', enum: ['urgent', 'high', 'medium', 'low'], required: true },
                  source_email_id: { type: 'string', required: true },
                  context: { type: 'string', required: true },
                },
              },
            },
            related_emails: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string', required: true },
                  subject: { type: 'string', required: true },
                  from: { type: 'string', required: true },
                  received_time: { type: 'string', required: true },
                  folder: { type: 'string', required: true },
                },
              },
            },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'summarize_project',
          summary: {
            project: typeof args.project === 'string' ? args.project.trim() : '',
            days: args.days ?? 30,
          },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            const project = typeof args.project === 'string' ? args.project.trim() : ''
            if (!project) {
              throw new ToolArgsError(['project 参数必填且不能为空'])
            }
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
                reason: 'emergency_lock',
              })
            }
            const days = args.days === undefined || args.days === null ? 30 : Math.trunc(Number(args.days))
            if (!Number.isFinite(days) || days < 1 || days > 90) {
              throw new ToolArgsError(['days 必须为 1–90 之间的整数'])
            }
            const ewsClient = await getClient()
            const recent = await listRecentEmails({
              ewsClient,
              state,
              limits: config,
              args: { days, limit: config.maxSearchResults },
              signal: exec.signal,
              now: nowFn(),
            })
            const needle = project.toLowerCase()
            const matched = recent.emails.filter((e) =>
              String(e.subject ?? '').toLowerCase().includes(needle) ||
              String(e.snippet ?? '').toLowerCase().includes(needle) ||
              String(e.folder ?? '').toLowerCase().includes(needle),
            )

            const detailById = new Map()
            for (const item of matched) {
              throwIfAborted(exec.signal)
              if (detailById.has(item.id)) continue
              if (args.include_threads !== false) {
                try {
                  const thread = await getThread({
                    ewsClient,
                    state,
                    limits: config,
                    args: { email_id: item.id },
                    signal: exec.signal,
                  })
                  for (const msg of thread.emails) {
                    if (!detailById.has(msg.id)) detailById.set(msg.id, msg)
                  }
                  continue
                } catch (err) {
                  if (isAbortError(err) || exec.signal?.aborted) throw err
                  // If thread spans a restricted folder, fall back cleanly to skipping that forbidden thread.
                  if (err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001) {
                    continue
                  }
                  throw err
                }
              }
              try {
                const detail = await readEmail({
                  ewsClient,
                  state,
                  limits: config,
                  args: { email_id: item.id, mark_as_read: false },
                  signal: exec.signal,
                })
                detailById.set(detail.id, detail)
              } catch (err) {
                if (isAbortError(err) || exec.signal?.aborted) throw err
                if (err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001) {
                  continue
                }
                throw err
              }
            }

            const summary = summarizeProjectEmails({
              project,
              days,
              emails: [...detailById.values()],
              now: nowFn(),
            })
            setAuditMeta({ count: summary.related_emails.length })
            setActivitySummary({
              project,
              days,
              relatedCount: summary.related_emails.length,
              blockingCount: summary.blocking_issues.length,
              nextActionCount: summary.next_actions.length,
            })
            return summary
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_download_attachment',
      description: 'Download an email attachment up to 25 MiB to disk after checking folder access and size limits. Returns content_base64 for files <= 1 MiB.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Parent email ID.' },
        attachment_id: { type: 'string', required: true, description: 'Attachment ID from exchange_read_email.' },
        save_path: { type: 'string', description: 'Optional local file path or target directory (defaults to a temporary directory).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file_path: { type: 'string', required: true },
            size: { type: 'integer', required: true },
            content_base64: { type: 'string' },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'download_attachment',
          emailId: args.email_id,
          signal: exec.signal,
          async handler({ state, getClient, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权下载附件', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const res = await downloadAttachment({
              ewsClient,
              state,
              limits: config,
              args,
              signal: exec.signal,
            })
            setActivitySummary({
              fileName: basename(res.file_path),
              size: res.size,
            })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_save_email',
      description: 'Save an email in its original RFC 822 (.eml) format to disk after checking folder access and export size limits. Optionally saves non-inline attachments alongside.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Email ID to save.' },
        save_path: { type: 'string', description: 'Optional local file path or target directory (defaults to a temporary directory).' },
        include_attachments: { type: 'boolean', default: false, description: 'When true, also save non-inline attachments alongside the .eml file.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file_path: { type: 'string', required: true },
            file_name: { type: 'string', required: true },
            size: { type: 'integer', required: true },
            subject: { type: 'string', required: true },
            folder: { type: 'string', required: true },
            content_type: { type: 'string', required: true },
            attachments: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  attachment_id: { type: 'string', required: true },
                  file_path: { type: 'string', required: true },
                  file_name: { type: 'string', required: true },
                  size: { type: 'integer', required: true },
                },
              },
            },
            skipped_attachments: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  attachment_id: { type: 'string', required: true },
                  name: { type: 'string', required: true },
                  code: { type: 'string', required: true },
                  reason: { type: 'string', required: true },
                },
              },
            },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'save_email',
          emailId: typeof args.email_id === 'string' ? args.email_id.trim() || null : null,
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权导出邮件', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const res = await exportEmailMime({
              ewsClient,
              state,
              limits: config,
              args,
              signal: exec.signal,
            })
            setAuditMeta({ folder: res.folder })
            setActivitySummary({
              fileName: res.file_name,
              size: res.size,
              subject: res.subject,
              attachmentCount: Array.isArray(res.attachments) ? res.attachments.length : 0,
              skippedAttachmentCount: Array.isArray(res.skipped_attachments) ? res.skipped_attachments.length : 0,
            })
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_move_email',
      description: 'Move an email to another permitted Exchange folder (both source and target folders must be allowed).',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Email ID to move.' },
        target_folder: { type: 'string', required: true, description: 'Full path of destination folder.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            moved: { type: 'boolean', required: true },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'move_email',
          folder: args.target_folder,
          emailId: args.email_id,
          summary: { targetFolder: args.target_folder },
          signal: exec.signal,
          async handler({ state, getClient }) {
            const { assertFolderAllowed } = await import('../security/permissions.js')
            assertFolderAllowed(args.target_folder, state.access)
            const ewsClient = await getClient()
            return moveEmail({ ewsClient, state, args, signal: exec.signal })
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_mark_email',
      description: 'Mark an email as read/unread and/or flagged/unflagged.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Email ID to update.' },
        is_read: { type: 'boolean', description: 'Set read status.' },
        is_flagged: { type: 'boolean', description: 'Set flag/star status.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            updated: { type: 'boolean', required: true },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'mark_email',
          emailId: args.email_id,
          summary: { isRead: args.is_read, isFlagged: args.is_flagged },
          signal: exec.signal,
          async handler({ state, getClient }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权标记邮件', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            return markEmail({ ewsClient, state, args, signal: exec.signal })
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_delete_email',
      description: 'Move an email to Deleted Items (recoverable). Permanent deletion (permanent=true) is unconditionally denied.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Email ID to delete.' },
        permanent: { type: 'boolean', default: false, description: 'Always rejected when true; only recoverable deletion is allowed.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            deleted: { type: 'boolean', required: true },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'delete_email',
          emailId: args.email_id,
          summary: { permanentAttempt: args.permanent === true },
          signal: exec.signal,
          async handler({ state, getClient }) {
            if (args.permanent === true) {
              throw new ExchangeError(
                ERROR_CODES.PERM_001,
                '不允许永久删除邮件，仅支持移至「已删除项目」以保留可恢复性',
                { email_id: args.email_id, permanent: true },
              )
            }
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权删除邮件', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            return deleteEmail({ ewsClient, state, args, signal: exec.signal })
          },
        })
      },
    }),
  ]

  return tools
}

export function registerExchangeTools(ctx, { tools, scope }) {
  const disposers = []
  const when = ({ agent }) => Boolean(agent?.session && scope.isSessionActivated(agent.session))

  for (const def of tools) {
    const dispose = ctx.tools.register(def, { when })
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  const systemPrompt = typeof ctx?.get === 'function'
    ? ctx.get('systemPrompt')
    : ctx?.systemPrompt
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    const disposePrompt = systemPrompt.section({
      name: 'dsh-exchange:instructions',
      order: 3200,
      interpolate: false,
      text: ({ agent }) => (agent?.session && scope.isSessionActivated(agent.session) ? EXCHANGE_SYSTEM_PROMPT : ''),
    })
    if (typeof disposePrompt === 'function') disposers.push(disposePrompt)
  }

  return () => {
    for (const d of disposers.splice(0)) {
      try { d() } catch {}
    }
  }
}
