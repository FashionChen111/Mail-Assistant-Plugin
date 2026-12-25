import { basename, dirname, join } from 'node:path'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { createActivityLogger } from '../activity.js'
import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { createEwsClient } from '../ews/connection.js'
import { listFolders, createFolder } from '../ews/folders.js'
import { isAllFoldersSpec, searchEmails, listRecentEmails, readEmail } from '../ews/search.js'
import { saveDraft, replyDraft, forwardDraft, updateDraft, deleteDraft } from '../ews/draft.js'
import { getThread } from '../ews/thread.js'
import { downloadAttachment } from '../ews/attachment.js'
import { exportEmailMime } from '../ews/export.js'
import { moveEmail, markEmail, deleteEmail } from '../ews/mutate.js'
import { createMailClient } from '../mail-client.js'
import { MAIL_SOURCES, getActiveAccountIdentity, getPassword, readState } from '../state.js'
import { createAuditLogger } from '../security/audit.js'
import {
  getThreadLocal,
  listFoldersLocal,
  listRecentEmailsLocal,
  readEmailLocal,
  runLocalIndexQuery,
  searchEmailsLocal,
} from '../local-index/query.js'

export const TOOL_NAMES = Object.freeze([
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
])

export const EXCHANGE_SYSTEM_PROMPT = [
  '## Mail Assistant (Exchange EWS / Local Outlook)',
  '- You have access to `exchange_*` tools for this session because the user invoked `@mail` (backed by the configured Network Exchange EWS or Local macOS Outlook source).',
  '- Sending email is intentionally unavailable. To reply to an existing email while preserving quoted thread history, native conversation threading, and default recipients, ALWAYS use `exchange_reply_draft` (set `reply_all: true` for Reply All) and omit `subject` override (changing `subject` can split the draft into a separate conversation in macOS Outlook even though quoted history is preserved). Use `exchange_save_draft` only when composing a new standalone email; in Local Outlook mode, `in_reply_to` on `exchange_save_draft`/`exchange_update_draft` cannot write read-only reply headers, so use `exchange_reply_draft` to create or rework a same-subject threaded reply. Always inform the user to review and send the draft manually in Outlook/OWA, and never claim local Outlook drafts have already synced to the Exchange server.',
  '- If revising the body of an existing reply draft, delete it with `exchange_delete_draft` and create a fresh reply draft with `exchange_reply_draft` (omitting `subject` override to keep the same thread) instead of calling `exchange_update_draft` with `body_text`/`body_html` (which replaces the entire body including quoted history). Use `exchange_forward_draft` to create a forward draft preserving the original attachments and quoted content.',
  '- Permanent deletion is forbidden. Only recoverable deletion (moving to Deleted Items) is supported.',
  '- Respect folder privacy boundaries: if a call returns `PERM_001`, inform the user that the folder is restricted and can be adjusted in Mail Assistant settings (switching sources or mailboxes requires re-authorizing folders, and draft operations in Local Outlook mode require authorizing the Drafts folder); if `AUTH_001`, ask them to verify Exchange credentials or local Outlook account settings.',
  '- For searching across all currently permitted folders at once, call `exchange_search_emails` with `folder` omitted (or `"*"` / `"ALL"`), combinable with `subject`, `from`, `to`, `cc`, `query`, `has_attachments`, and date filters.',
  '- Use `exchange_save_email` to save an email in its original `.eml` format to disk (optionally saving non-inline attachments alongside via `include_attachments: true`), and `exchange_download_attachment` to save an individual attachment.',
  '- Use `exchange_list_folders` (with optional `include_counts: true`) to view folder permissions and authorized folder unread/total counts, and `exchange_create_folder` to create a child folder inside an already-authorized parent folder.',
  '- In New Outlook (macOS, read-only) mode only `exchange_list_folders`, `exchange_search_emails`, `exchange_read_email`, `exchange_list_recent_emails`, and `exchange_get_thread` are available; all write/export/attachment-download tools return a read-only error. `exchange_read_email` with `mark_as_read: true` is also unsupported. New Outlook mode reads only the local cache and never connects to EWS; bodies not previously opened may contain only a preview, and raw .eml export is unavailable.',
].join('\n')

const NEW_OUTLOOK_BLOCKED_TOOL_BY_ACTION = Object.freeze({
  create_folder: 'exchange_create_folder',
  save_draft: 'exchange_save_draft',
  reply_draft: 'exchange_reply_draft',
  forward_draft: 'exchange_forward_draft',
  update_draft: 'exchange_update_draft',
  delete_draft: 'exchange_delete_draft',
  download_attachment: 'exchange_download_attachment',
  save_email: 'exchange_save_email',
  move_email: 'exchange_move_email',
  mark_email: 'exchange_mark_email',
  delete_email: 'exchange_delete_email',
})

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
    categories: { type: 'array', items: { type: 'string' }, required: true },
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
    categories: { type: 'array', items: { type: 'string' }, required: true },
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

const FORWARD_DRAFT_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    draft_id: { type: 'string', required: true },
    saved_time: { type: 'string', required: true },
    forwarded_from_email_id: { type: 'string', required: true },
    subject: { type: 'string', required: true },
    to: { type: 'array', items: { type: 'string' }, required: true },
    cc: { type: 'array', items: { type: 'string' }, required: true },
  },
}

const BATCH_FAILED_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    email_id: { type: 'string', required: true },
    code: { type: 'string', required: true },
    message: { type: 'string', required: true },
  },
}

const BATCH_RESULT_PROPERTIES = {
  count: { type: 'integer' },
  succeeded_ids: { type: 'array', items: { type: 'string' } },
  failed: { type: 'array', items: BATCH_FAILED_ITEM_SCHEMA },
}

function resolveAuditedEmailId(args) {
  if (typeof args?.email_id === 'string' && args.email_id.trim()) return args.email_id.trim()
  if (Array.isArray(args?.email_ids) && typeof args.email_ids[0] === 'string' && args.email_ids[0].trim()) {
    return args.email_ids[0].trim()
  }
  return null
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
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
  outlookNewClientFactory,
  getPasswordFn = getPassword,
  platform = process.platform,
  nowFn = () => new Date(),
  localIndexController,
}) {
  const audit = createAuditLogger(auditPath)
  const activity = createActivityLogger(activityPath)

  const tryLocalIndex = (state, handler) => runLocalIndexQuery({ statePath, state, handler })

  const canTriggerLocalIndex = (state) => Boolean(state?.localIndex?.enabled)
    && state.account?.source === MAIL_SOURCES.EWS
    && state.access?.emergencyLock !== true

  const triggerLocalIndexAfterWrite = (state) => {
    if (!canTriggerLocalIndex(state)) return
    localIndexController?.trigger?.({ trigger: 'after_write' })
  }

  const triggerLocalIndexForRead = (state) => {
    if (!canTriggerLocalIndex(state)) return
    localIndexController?.triggerStale?.()
  }

  async function buildClientFromState(state) {
    const { client } = await createMailClient({
      ctx,
      env,
      state,
      timeoutMs: config.requestTimeoutMs,
      ewsClientFactory: clientFactory,
      outlookClientFactory,
      outlookNewClientFactory,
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
      if (state.account?.source === MAIL_SOURCES.OUTLOOK_NEW) {
        const blockedTool = NEW_OUTLOOK_BLOCKED_TOOL_BY_ACTION[action]
        if (blockedTool) {
          throw new ExchangeError(
            ERROR_CODES.NET_001,
            `新 Outlook 模式仅支持本地只读访问，无法使用 ${blockedTool}`,
            { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'new_outlook_read_only', tool: blockedTool },
          )
        }
      }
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
      description: 'List Exchange mail folders with full slash-separated paths and whether each folder is readable under the current access policy. When include_counts=true, unread_count and total_count are included ONLY on readable folders.',
      parameters: {
        readable_only: {
          type: 'boolean',
          default: false,
          description: 'When true, return only folders permitted by the current access policy.',
        },
        include_counts: {
          type: 'boolean',
          default: false,
          description: 'When true, include unread_count and total_count on readable folders only (omitted on restricted folders).',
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
                  unread_count: { type: 'integer' },
                  total_count: { type: 'integer' },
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
            const local = await tryLocalIndex(state, (store) => listFoldersLocal({
              store,
              state,
              readableOnly: Boolean(args.readable_only),
              includeCounts: Boolean(args.include_counts),
            }))
            if (local !== undefined) {
              setAuditMeta({ count: local.folders.length })
              setActivitySummary({
                folderCount: local.folders.length,
                readableCount: local.folders.filter((f) => f.readable).length,
              })
              triggerLocalIndexForRead(state)
              return local
            }
            const ewsClient = await getClient()
            const res = await listFolders({
              ewsClient,
              state,
              readableOnly: Boolean(args.readable_only),
              includeCounts: Boolean(args.include_counts),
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
      name: 'exchange_create_folder',
      description: 'Create a new child mail folder under an already-authorized parent folder. Does NOT automatically alter folder ACLs (in whitelist mode, the user authorizes the new child folder in settings if needed).',
      parameters: {
        parent_folder: { type: 'string', required: true, description: 'Full slash-separated path of an existing authorized parent folder.' },
        folder_name: { type: 'string', required: true, description: 'Single child folder name (no slashes or control characters).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true },
            name: { type: 'string', required: true },
            readable: { type: 'boolean', required: true },
            authorization_hint: { type: 'string' },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        const parentPath = typeof args.parent_folder === 'string' ? args.parent_folder.trim() : ''
        return runAudited({
          action: 'create_folder',
          folder: parentPath || null,
          summary: { parentFolder: parentPath },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权创建文件夹', {
                reason: 'emergency_lock',
              })
            }
            const { assertFolderAllowed } = await import('../security/permissions.js')
            assertFolderAllowed(args.parent_folder, state.access)
            const ewsClient = await getClient()
            const res = await createFolder({ ewsClient, state, args, signal: exec.signal })
            setAuditMeta({ folder: res.path })
            triggerLocalIndexAfterWrite(state)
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
            const local = await tryLocalIndex(state, (store) => searchEmailsLocal({
              store,
              state,
              limits: config,
              args,
              signal: exec.signal,
              now: nowFn(),
            }))
            if (local !== undefined) {
              setAuditMeta({ count: local.emails.length })
              setActivitySummary({ total: local.total })
              triggerLocalIndexForRead(state)
              return local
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
            if (state.account?.source === MAIL_SOURCES.OUTLOOK_NEW && args.mark_as_read === true) {
              throw new ExchangeError(ERROR_CODES.NET_001, '新 Outlook 模式为只读，不支持 mark_as_read=true', {
                source: MAIL_SOURCES.OUTLOOK_NEW,
                reason: 'new_outlook_read_only',
                tool: 'exchange_read_email',
              })
            }
            const localDetail = await tryLocalIndex(state, async (store) => {
              const found = await readEmailLocal({
                store,
                state,
                limits: config,
                args,
                signal: exec.signal,
                getClient,
              })
              return found === null ? undefined : found
            })
            if (localDetail !== undefined) {
              setAuditMeta({ folder: localDetail.folder, emailId: localDetail.id })
              setActivitySummary({
                subject: localDetail.subject,
                from: localDetail.from,
                receivedTime: localDetail.received_time,
                hasAttachments: localDetail.has_attachments,
                attachmentCount: Array.isArray(localDetail.attachments) ? localDetail.attachments.length : 0,
                markAsRead: Boolean(args.mark_as_read),
              })
              triggerLocalIndexForRead(state)
              return localDetail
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
            const local = await tryLocalIndex(state, (store) => listRecentEmailsLocal({
              store,
              state,
              limits: config,
              args,
              signal: exec.signal,
              now: nowFn(),
            }))
            if (local !== undefined) {
              setAuditMeta({ count: local.emails.length })
              setActivitySummary({
                returnedCount: local.emails.length,
                sampleSubjects: local.emails.slice(0, 3).map((e) => e.subject),
              })
              triggerLocalIndexForRead(state)
              return local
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
        importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Optional draft importance level.' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Optional category labels to assign to the draft.' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths to attach to the draft (max 10 files, max 25 MiB total).' },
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
            const saved = await saveDraft({ ewsClient, state, limits: config, args, signal: exec.signal })
            setAuditMeta({ emailId: saved.draft_id })
            triggerLocalIndexAfterWrite(state)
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
        importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Optional draft importance level.' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Optional category labels to assign to the draft.' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths to attach to the reply draft (max 10 files, max 25 MiB total).' },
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
            const saved = await replyDraft({ ewsClient, state, limits: config, args, signal: exec.signal })
            setAuditMeta({ folder: '草稿箱', emailId: saved.draft_id })
            setActivitySummary({
              subject: saved.subject,
              to: saved.to,
              toCount: saved.to.length,
              ccCount: saved.cc.length,
              bccCount: Array.isArray(args.bcc) ? args.bcc.length : 0,
            })
            triggerLocalIndexAfterWrite(state)
            return saved
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_forward_draft',
      description: 'Create a native forward draft from an existing email, preserving the original attachments and quoted message body. In Local Outlook mode, requires authorizing the Drafts folder and saves locally for Outlook to sync. Does NOT send email; the user reviews and sends it manually in Outlook/OWA.',
      parameters: {
        email_id: { type: 'string', required: true, description: 'Source email ID to forward.' },
        to: { type: 'array', items: { type: 'string' }, required: true, description: 'At least one target recipient email address.' },
        cc: { type: 'array', items: { type: 'string' }, description: 'Optional CC email addresses.' },
        bcc: { type: 'array', items: { type: 'string' }, description: 'Optional BCC email addresses.' },
        subject: { type: 'string', description: 'Optional subject override (defaults to FW: original subject).' },
        body_text: { type: 'string', description: 'Optional plain-text intro note prepended above the forwarded message.' },
        body_html: { type: 'string', description: 'Optional HTML intro note prepended above the forwarded message (takes precedence over body_text when non-empty).' },
        importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Optional draft importance level.' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Optional category labels to assign to the draft.' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional extra local file paths to attach to the forward draft (max 10 files, max 25 MiB total).' },
      },
      output: {
        schema: FORWARD_DRAFT_RESULT_SCHEMA,
        render: (_args, value) => [{
          type: 'text',
          text: `${JSON.stringify(value, null, 2)}\n\n转发草稿已保存至当前来源的草稿箱（已保留原邮件附件与正文引用；本地 Outlook 模式下仅保存于本机草稿箱，由 Outlook 客户端自行同步），请在 Outlook/OWA 中审核后手动发送。`,
        }],
      },
      async execute(args, exec) {
        const bodyChars = typeof args.body_text === 'string' && args.body_text.length > 0
          ? args.body_text.length
          : (typeof args.body_html === 'string' ? args.body_html.length : 0)
        return runAudited({
          action: 'forward_draft',
          emailId: typeof args.email_id === 'string' ? args.email_id.trim() || null : null,
          summary: {
            bodyChars,
          },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权创建转发草稿', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const saved = await forwardDraft({ ewsClient, state, limits: config, args, signal: exec.signal })
            setAuditMeta({ folder: '草稿箱', emailId: saved.draft_id })
            setActivitySummary({
              subject: saved.subject,
              to: saved.to,
              toCount: saved.to.length,
              ccCount: saved.cc.length,
              bccCount: Array.isArray(args.bcc) ? args.bcc.length : 0,
            })
            triggerLocalIndexAfterWrite(state)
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
        importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Updated draft importance level.' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Updated category labels (pass [] to clear).' },
        add_attachments: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths to attach to this draft (max 10 files, max 25 MiB total).' },
        remove_attachment_ids: { type: 'array', items: { type: 'string' }, description: 'Optional attachment IDs to remove from this draft.' },
      },
      output: {
        schema: DRAFT_RESULT_SCHEMA,
        render: (_args, value) => [{
          type: 'text',
          text: `${JSON.stringify(value, null, 2)}\n\n草稿已更新至当前来源的草稿箱（本地 Outlook 模式下仅更新本机草稿箱，由 Outlook 客户端自行同步），请在 Outlook/OWA 中审核后手动发送。`,
        }],
      },
      async execute(args, exec) {
        const updatedFields = ['to', 'cc', 'bcc', 'subject', 'body_text', 'body_html', 'in_reply_to', 'importance', 'categories', 'add_attachments', 'remove_attachment_ids']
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
            const updated = await updateDraft({ ewsClient, state, limits: config, args, signal: exec.signal })
            triggerLocalIndexAfterWrite(state)
            return updated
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
            const deleted = await deleteDraft({ ewsClient, state, args, signal: exec.signal })
            triggerLocalIndexAfterWrite(state)
            return deleted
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
            const localThread = await tryLocalIndex(state, (store) => {
              const found = getThreadLocal({
                store,
                state,
                limits: config,
                args,
                signal: exec.signal,
              })
              return found === null ? undefined : found
            })
            if (localThread !== undefined) {
              setAuditMeta({ count: localThread.emails.length, folder: localThread.emails[0]?.folder ?? null })
              const localLatest = localThread.emails[localThread.emails.length - 1] ?? localThread.emails[0]
              setActivitySummary({
                subject: localLatest?.subject,
                messageCount: localThread.emails.length,
              })
              triggerLocalIndexForRead(state)
              return localThread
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
      description: 'Move one or more emails (up to 50) to another permitted Exchange folder (both source and target folders must be allowed).',
      parameters: {
        email_id: { type: 'string', description: 'Single email ID to move (mutually exclusive with email_ids).' },
        email_ids: { type: 'array', items: { type: 'string' }, description: 'Batch email IDs (1-50, mutually exclusive with email_id).' },
        target_folder: { type: 'string', required: true, description: 'Full path of destination folder.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            moved: { type: 'boolean', required: true },
            ...BATCH_RESULT_PROPERTIES,
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'move_email',
          folder: args.target_folder,
          emailId: resolveAuditedEmailId(args),
          summary: { targetFolder: args.target_folder },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            const { assertFolderAllowed } = await import('../security/permissions.js')
            assertFolderAllowed(args.target_folder, state.access)
            const ewsClient = await getClient()
            const res = await moveEmail({ ewsClient, state, args, signal: exec.signal })
            if (typeof res.count === 'number') {
              setAuditMeta({ count: res.count })
              setActivitySummary({
                batchCount: res.count,
                failedCount: Array.isArray(res.failed) ? res.failed.length : 0,
              })
            }
            triggerLocalIndexAfterWrite(state)
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_mark_email',
      description: 'Mark one or more emails (up to 50) as read/unread, flagged/unflagged, and/or update importance and categories.',
      parameters: {
        email_id: { type: 'string', description: 'Single email ID to update (mutually exclusive with email_ids).' },
        email_ids: { type: 'array', items: { type: 'string' }, description: 'Batch email IDs (1-50, mutually exclusive with email_id).' },
        is_read: { type: 'boolean', description: 'Set read status.' },
        is_flagged: { type: 'boolean', description: 'Set flag/star status.' },
        importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Set email importance level.' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Set category labels (pass [] to clear all categories).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            updated: { type: 'boolean', required: true },
            ...BATCH_RESULT_PROPERTIES,
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'mark_email',
          emailId: resolveAuditedEmailId(args),
          summary: {
            isRead: args.is_read,
            isFlagged: args.is_flagged,
            ...(typeof args.importance === 'string' ? { importance: args.importance } : {}),
            ...(Array.isArray(args.categories) ? { categories: args.categories } : {}),
          },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权标记邮件', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const res = await markEmail({ ewsClient, state, args, signal: exec.signal })
            if (typeof res.count === 'number') {
              setAuditMeta({ count: res.count })
              setActivitySummary({
                batchCount: res.count,
                failedCount: Array.isArray(res.failed) ? res.failed.length : 0,
              })
            }
            triggerLocalIndexAfterWrite(state)
            return res
          },
        })
      },
    }),

    defineTool({
      name: 'exchange_delete_email',
      description: 'Move one or more emails (up to 50) to Deleted Items (recoverable). Permanent deletion (permanent=true) is unconditionally denied.',
      parameters: {
        email_id: { type: 'string', description: 'Single email ID to delete (mutually exclusive with email_ids).' },
        email_ids: { type: 'array', items: { type: 'string' }, description: 'Batch email IDs (1-50, mutually exclusive with email_id).' },
        permanent: { type: 'boolean', default: false, description: 'Always rejected when true; only recoverable deletion is allowed.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            deleted: { type: 'boolean', required: true },
            ...BATCH_RESULT_PROPERTIES,
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        return runAudited({
          action: 'delete_email',
          emailId: resolveAuditedEmailId(args),
          summary: { permanentAttempt: args.permanent === true },
          signal: exec.signal,
          async handler({ state, getClient, setAuditMeta, setActivitySummary }) {
            if (args.permanent === true) {
              throw new ExchangeError(
                ERROR_CODES.PERM_001,
                '不允许永久删除邮件，仅支持移至「已删除项目」以保留可恢复性',
                {
                  ...(typeof args.email_id === 'string' && args.email_id.trim() ? { email_id: args.email_id.trim() } : {}),
                  permanent: true,
                },
              )
            }
            if (state.access.emergencyLock) {
              throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权删除邮件', {
                reason: 'emergency_lock',
              })
            }
            const ewsClient = await getClient()
            const res = await deleteEmail({ ewsClient, state, args, signal: exec.signal })
            if (typeof res.count === 'number') {
              setAuditMeta({ count: res.count })
              setActivitySummary({
                batchCount: res.count,
                failedCount: Array.isArray(res.failed) ? res.failed.length : 0,
              })
            }
            triggerLocalIndexAfterWrite(state)
            return res
          },
        })
      },
    }),
  ]

  return tools
}

export function registerExchangeTools(ctx, { tools, scope }) {
  const isActive = (agent) => Boolean(agent?.session && scope.isSessionActivated(agent.session))
  // DSH pins definitions by identity for each model step. Recheck the caller on execution.
  const scopedTools = tools.map((tool) => ({
    ...tool,
    async execute(args, exec) {
      if (!isActive(exec?.agent)) {
        throw new ExchangeError(ERROR_CODES.PERM_001, '当前会话尚未激活邮箱助理')
      }
      return tool.execute(args, exec)
    },
  }))
  const getAll = (agent) => isActive(agent) ? scopedTools : []
  const disposers = [ctx.tools.include({
    getAll,
    get: (name, agent) => getAll(agent).find((tool) => tool.name === name),
  })]

  const systemPrompt = typeof ctx?.get === 'function'
    ? ctx.get('systemPrompt')
    : ctx?.systemPrompt
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    const disposePrompt = systemPrompt.section({
      name: 'dsh-exchange:instructions',
      order: 3200,
      interpolate: false,
      text: ({ agent }) => (isActive(agent) ? EXCHANGE_SYSTEM_PROMPT : ''),
    })
    if (typeof disposePrompt === 'function') disposers.push(disposePrompt)
  }

  return () => {
    for (const d of disposers.splice(0)) {
      try { d() } catch {}
    }
  }
}
