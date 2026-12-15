import { ERROR_CODES, ExchangeError, isAbortError } from '../errors.js'

const SAFE_OP_RE = /^[a-z][a-zA-Z0-9_]{0,47}$/
const SAFE_SIGNAL_RE = /^SIG[A-Z0-9]{1,16}$/
const SAFE_ID_RE = /^(?:ol:[fmc]:v1:[A-Za-z0-9:_-]{1,256}|att:\d+:[0-9a-f]{12})$/

const UNSAFE_FOLDER_MESSAGES = Object.freeze({
  separator_ambiguity: '文件夹名称包含路径分隔符歧义，出于安全策略已拒绝访问',
  unknown_parent: '无法确认文件夹所属父目录，出于安全策略已拒绝访问',
  cycle: '检测到文件夹层级循环异常，出于安全策略已拒绝访问',
  duplicate_path: '存在同名重复文件夹路径，出于安全策略已拒绝访问',
  cross_account: '目标文件夹不属于当前绑定的 Exchange 账号，已拒绝跨账号访问',
})

const ALLOWED_DENIED_REASONS = new Set([
  'folder_denied',
  'emergency_lock',
  'not_in_whitelist',
  'in_blacklist',
  'missing_policy',
  'empty_path',
])

const ALLOWED_THREAD_REASONS = new Set([
  'thread_restricted',
  'folder_denied',
  'unsafe_folder',
  ...Object.keys(UNSAFE_FOLDER_MESSAGES),
])

const ALLOWED_DRAFT_CREATE_REASONS = new Set([
  'push_failed',
  'no_new_draft',
  'multiple_new_drafts',
  'snapshot_unavailable',
  'unverified_new_draft',
  'preexisting_id',
  'invalid_draft_object',
  'recipients_failed',
  'account_mismatch',
  'folder_mismatch',
  'override_failed',
  'attachments_failed',
  'reply_create_failed',
  'forward_create_failed',
  'not_unsent_draft',
])

export function unsafeFolderMessage(reason) {
  if (typeof reason === 'string' && Object.hasOwn(UNSAFE_FOLDER_MESSAGES, reason)) {
    return UNSAFE_FOLDER_MESSAGES[reason]
  }
  return '无法确认文件夹安全归属，出于安全策略已拒绝访问'
}

function extractOsaErrorCodeFromText(raw) {
  if (typeof raw !== 'string' || !raw) return null
  const lines = raw.split(/\r?\n/)
  let found = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    // Only match a macOS OSA error code at the end of a diagnostic line, never mid-sentence confidential text.
    const match = trimmed.match(/\((-\d{3,6})\)\.?\s*$/)
    if (match) {
      const num = Number(match[1])
      if (Number.isInteger(num) && num < 0) {
        found = num
      }
    }
  }
  return found
}

function extractOsaErrorCode(...texts) {
  for (const text of texts) {
    const code = extractOsaErrorCodeFromText(text)
    if (code !== null) return code
  }
  return null
}

/**
 * Strict allowlist sanitizer: returns ONLY whitelisted diagnostic tokens
 * (such as numeric macOS OSA error codes) and never echoes arbitrary error text.
 */
export function sanitizeOutlookErrorText(raw) {
  const osaCode = extractOsaErrorCode(raw)
  return osaCode !== null ? `OSA(${osaCode})` : ''
}

function sanitizeContext(context) {
  const out = {}
  if (!context || typeof context !== 'object') return out
  if (typeof context.op === 'string' && SAFE_OP_RE.test(context.op)) {
    out.op = context.op
  }
  if (typeof context.exitCode === 'number' && Number.isInteger(context.exitCode)) {
    out.exitCode = context.exitCode
  }
  if (typeof context.signal === 'string' && SAFE_SIGNAL_RE.test(context.signal)) {
    out.signal = context.signal
  }
  if (typeof context.size === 'number' && Number.isFinite(context.size) && context.size >= 0) {
    out.size = Math.trunc(context.size)
  }
  if (typeof context.limit_bytes === 'number' && Number.isFinite(context.limit_bytes) && context.limit_bytes >= 0) {
    out.limit_bytes = Math.trunc(context.limit_bytes)
  }
  if (typeof context.email_id === 'string' && SAFE_ID_RE.test(context.email_id)) {
    out.email_id = context.email_id
  }
  if (typeof context.attachment_id === 'string' && SAFE_ID_RE.test(context.attachment_id)) {
    out.attachment_id = context.attachment_id
  }
  return out
}

function buildDetails(baseContext, extra = {}) {
  const out = sanitizeContext(baseContext)
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) {
      out[key] = value
    }
  }
  return out
}

export function mapOutlookError(err, context = {}) {
  if (isAbortError(err)) {
    return err
  }
  if (err instanceof ExchangeError) {
    return err
  }

  const code = typeof err?.code === 'string' ? err.code.trim() : ''
  const reason = typeof err?.reason === 'string' ? err.reason.trim() : ''
  const rawText = [
    typeof err?.message === 'string' ? err.message : '',
    typeof err?.stderr === 'string' ? err.stderr : '',
  ].filter(Boolean).join(' | ')
  const osaCode = extractOsaErrorCode(err?.stderr, err?.message)
  const isDraftCreateOp = context?.op === 'saveDraft' || context?.op === 'createReplyDraft' || context?.op === 'createForwardDraft'

  switch (code) {
    case 'PLATFORM_UNSUPPORTED':
      return new ExchangeError(
        ERROR_CODES.NET_001,
        '本地 Outlook 模式仅支持 macOS 平台上的 Microsoft Outlook for Mac',
        buildDetails(context, { category: 'platform' }),
      )
    case 'OUTLOOK_NOT_RUNNING':
      return new ExchangeError(
        ERROR_CODES.NET_001,
        'Microsoft Outlook 未运行，请先打开本地经典版 Microsoft Outlook 并完成账号登录后重试',
        buildDetails(context, { category: 'outlook_not_running' }),
      )
    case 'ACCOUNT_NOT_FOUND':
      return new ExchangeError(
        ERROR_CODES.AUTH_001,
        '未在本地 Microsoft Outlook 中找到匹配该邮箱地址的 Exchange 账号，请检查设置中的邮箱地址并确认已使用经典版 Outlook 登录',
        buildDetails(context, { category: 'account_not_found' }),
      )
    case 'ACCOUNT_AMBIGUOUS':
      return new ExchangeError(
        ERROR_CODES.AUTH_001,
        '本地 Microsoft Outlook 中存在多个相同邮箱地址的 Exchange 账号，无法安全绑定，请清理重复账号后重试',
        buildDetails(context, { category: 'account_ambiguous' }),
      )
    case 'CROSS_ACCOUNT':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '目标邮件或文件夹不属于当前绑定的 Exchange 账号，已拒绝跨账号访问',
        buildDetails(context, { reason: 'cross_account' }),
      )
    case 'EMERGENCY_LOCK':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '邮箱访问已处于紧急锁定状态，Agent 无权访问本地 Outlook 邮箱',
        buildDetails(context, { reason: 'emergency_lock' }),
      )
    case 'FOLDER_UNSAFE': {
      const safeReason = Object.hasOwn(UNSAFE_FOLDER_MESSAGES, reason) ? reason : 'unsafe_folder'
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        unsafeFolderMessage(safeReason),
        buildDetails(context, { reason: safeReason }),
      )
    }
    case 'FOLDER_DENIED': {
      const safeReason = ALLOWED_DENIED_REASONS.has(reason) ? reason : 'folder_denied'
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '该文件夹被设置为隐私保护，Agent 无权访问',
        buildDetails(context, { reason: safeReason }),
      )
    }
    case 'THREAD_RESTRICTED': {
      const safeReason = ALLOWED_THREAD_REASONS.has(reason) ? reason : 'thread_restricted'
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '线程中包含未知或受限目录中的邮件，整条线程拒绝访问',
        buildDetails(context, { reason: safeReason }),
      )
    }
    case 'INVALID_ID':
    case 'FOLDER_NOT_FOUND':
    case 'ITEM_NOT_FOUND':
      return new ExchangeError(
        ERROR_CODES.EMAIL_001,
        '指定的邮件或文件夹不存在，可能已被移动或删除',
        buildDetails(context, { reason: code.toLowerCase() }),
      )
    case 'FOLDER_ALREADY_EXISTS':
      return new ExchangeError(
        ERROR_CODES.EMAIL_001,
        '目标文件夹下已存在同名子文件夹',
        buildDetails(context, { reason: 'folder_already_exists' }),
      )
    case 'PARTIALLY_DOWNLOADED':
      return new ExchangeError(
        ERROR_CODES.EMAIL_001,
        '该邮件在本地 Outlook 中尚未完整下载（仅部分缓存），请在 Outlook 中完整同步后再试，或切换为联网 EWS 模式',
        buildDetails(context, { partially_downloaded: true }),
      )
    case 'NOT_DRAFT':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '只能更新或删除草稿箱中未发送的草稿邮件',
        buildDetails(context, { reason: 'not_draft' }),
      )
    case 'CANNOT_REPLY_DRAFT':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '不能对草稿邮件创建回复，请改用更新草稿或选择已收到/已发送的邮件',
        buildDetails(context, { reason: 'cannot_reply_draft' }),
      )
    case 'CANNOT_FORWARD_DRAFT':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '不能对草稿邮件创建转发，请改用更新草稿或选择已收到/已发送的邮件',
        buildDetails(context, { reason: 'cannot_forward_draft' }),
      )
    case 'ALREADY_IN_DELETED_ITEMS':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '该邮件已在「已删除项目」目录中，为防止永久删除已拒绝再次删除',
        buildDetails(context, { reason: 'already_in_deleted_items' }),
      )
    case 'DELETED_ITEMS_MISSING':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '无法定位当前 Exchange 账号的「已删除项目」目录，为防止误删已拒绝操作',
        buildDetails(context, { reason: 'deleted_items_missing' }),
      )
    case 'READ_RECEIPT_GUARD_FAILED':
      return new ExchangeError(
        ERROR_CODES.PERM_001,
        '无法确认已禁用该邮件的已读回执，为避免对外误发送回执已取消操作，邮件未标记为已读',
        buildDetails(context, { reason: 'read_receipt_guard_failed' }),
      )
    case 'DRAFTS_MISSING':
      return new ExchangeError(
        ERROR_CODES.EMAIL_001,
        '无法定位当前 Exchange 账号的「草稿箱」目录，请确认 Outlook 已完成初始化同步',
        buildDetails(context, { reason: 'drafts_missing' }),
      )
    case 'EMPTY_MIME':
      return new ExchangeError(
        ERROR_CODES.EMAIL_001,
        '邮件不包含可导出的原始 MIME 内容',
        buildDetails(context, { reason: 'empty_mime' }),
      )
    case 'MIME_TOO_LARGE':
      return new ExchangeError(
        ERROR_CODES.ATT_001,
        '邮件原始 MIME 内容超过导出大小上限',
        buildDetails(context, { reason: 'mime_too_large' }),
      )
    case 'ATT_NOT_FOUND':
      return new ExchangeError(
        ERROR_CODES.EMAIL_001,
        '指定的附件不存在',
        buildDetails(context, { reason: 'att_not_found' }),
      )
    case 'ATT_TOO_LARGE':
      return new ExchangeError(
        ERROR_CODES.ATT_001,
        '附件大小超过本地 Outlook 导出上限',
        buildDetails(context, { reason: 'att_too_large' }),
      )
    case 'ATT_EXPORT_FAILED':
      return new ExchangeError(
        ERROR_CODES.ATT_001,
        '无法从本地 Outlook 导出该附件，可能为嵌套邮件附件、受保护附件或尚未完整下载',
        buildDetails(context, { reason: 'att_export_failed' }),
      )
    case 'DRAFT_CREATE_AMBIGUOUS': {
      const safeReason = ALLOWED_DRAFT_CREATE_REASONS.has(reason) ? reason : undefined
      return new ExchangeError(
        ERROR_CODES.NET_001,
        '创建草稿时本地 Outlook 返回异常，且无法唯一确认草稿箱中新建的草稿。请先检查 Outlook 草稿箱是否已生成草稿，切勿直接重试以免重复创建',
        buildDetails(context, {
          category: 'draft_create_ambiguous',
          reason: safeReason,
          osaCode: osaCode ?? undefined,
        }),
      )
    }
    case 'DRAFT_CREATE_PARTIAL': {
      const safeReason = ALLOWED_DRAFT_CREATE_REASONS.has(reason) ? reason : undefined
      return new ExchangeError(
        ERROR_CODES.NET_001,
        '草稿可能已在本地 Outlook 草稿箱中创建，但补全收件人、内容或账号归属校验中途失败。请先检查草稿箱并手动核对或清理现有草稿，切勿直接重试以免重复创建',
        buildDetails(context, {
          category: 'draft_create_partial',
          reason: safeReason,
          osaCode: osaCode ?? undefined,
        }),
      )
    }
    case 'DRAFT_CREATE_FAILED': {
      const safeReason = ALLOWED_DRAFT_CREATE_REASONS.has(reason) ? reason : undefined
      return new ExchangeError(
        ERROR_CODES.NET_001,
        '本地 Outlook 创建草稿失败且无法确认是否已落盘。请先检查 Outlook 草稿箱确认未生成残余草稿后再决定是否重新创建，切勿直接重试',
        buildDetails(context, {
          category: 'draft_create_failed',
          reason: safeReason,
          osaCode: osaCode ?? undefined,
        }),
      )
    }
    case 'TIMEOUT':
      return new ExchangeError(
        ERROR_CODES.NET_001,
        isDraftCreateOp
          ? '本地 Microsoft Outlook 创建草稿响应超时，草稿可能已落盘。请先检查 Outlook 草稿箱并确认 Outlook 未卡死或弹出模态对话框，切勿直接重试以免重复创建'
          : '本地 Microsoft Outlook 响应超时，请确认 Outlook 未卡死或弹出模态对话框后重试',
        buildDetails(context, { category: 'timeout', osaCode: osaCode ?? undefined }),
      )
    case 'OUTPUT_TOO_LARGE':
      return new ExchangeError(
        ERROR_CODES.NET_001,
        '本地 Microsoft Outlook 返回数据超过安全大小限制',
        buildDetails(context, { category: 'output_limit' }),
      )
    case 'UNSUPPORTED_NEW_OUTLOOK':
      return new ExchangeError(
        ERROR_CODES.NET_001,
        '本地 Microsoft Outlook 不支持 AppleScript/JXA 接口，请确认使用的是经典版 Outlook for Mac（关闭「新版 Outlook」）',
        buildDetails(context, { category: 'unsupported_outlook_mode' }),
      )
    default:
      break
  }

  if (osaCode === -1743 || /Not authorized to send Apple events/i.test(rawText)) {
    return new ExchangeError(
      ERROR_CODES.PERM_001,
      'macOS 自动化权限未授予，请在「系统设置 → 隐私与安全性 → 自动化」中允许当前应用控制 Microsoft Outlook',
      buildDetails(context, { category: 'automation_permission', osaCode: osaCode ?? -1743 }),
    )
  }

  if (osaCode === -600 || /Application isn.?t running/i.test(rawText)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      'Microsoft Outlook 未运行，请先打开本地经典版 Microsoft Outlook 并完成账号登录后重试',
      buildDetails(context, { category: 'outlook_not_running', osaCode: osaCode ?? -600 }),
    )
  }

  if (osaCode === -10814 || /Application can.?t be found|Can.?t get application/i.test(rawText)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '未检测到已安装的 Microsoft Outlook for Mac，请先安装并登录经典版 Outlook，或切换为联网 EWS 模式',
      buildDetails(context, { category: 'outlook_not_installed', osaCode: osaCode ?? undefined }),
    )
  }

  if (
    osaCode === -1708 ||
    /doesn.?t understand the .* message/i.test(rawText) ||
    (osaCode === null && /AppleEvent handler failed/i.test(rawText))
  ) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '本地 Microsoft Outlook 不支持该 AppleScript/JXA 操作，请确认使用的是经典版 Outlook（关闭「新版 Outlook」开关）',
      buildDetails(context, { category: 'unsupported_outlook_mode', osaCode: osaCode ?? -1708 }),
    )
  }

  if (osaCode === -1712 || /AppleEvent timed out|timed out|timeout/i.test(rawText)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      isDraftCreateOp
        ? '本地 Microsoft Outlook 创建草稿响应超时，草稿可能已落盘。请先检查 Outlook 草稿箱并确认 Outlook 未卡死或弹出模态对话框，切勿直接重试以免重复创建'
        : '本地 Microsoft Outlook 响应超时，请确认 Outlook 未卡死或弹出模态对话框后重试',
      buildDetails(context, { category: 'timeout', osaCode: osaCode ?? undefined }),
    )
  }

  if (osaCode === -1728 || /Can.?t get (?:message|mail folder|incoming message|outgoing message|attachment)/i.test(rawText)) {
    return new ExchangeError(
      ERROR_CODES.EMAIL_001,
      '指定的本地 Outlook 邮件或文件夹不存在，可能已被移动或删除',
      buildDetails(context, { osaCode: osaCode ?? -1728 }),
    )
  }

  if (osaCode === -128 || /User canceled/i.test(rawText)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '本地 Microsoft Outlook 操作已取消',
      buildDetails(context, { category: 'canceled', osaCode: -128 }),
    )
  }

  if (err?.code === 'ENOENT' && /osascript/i.test(rawText)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '未找到 macOS osascript 工具，本地 Outlook 模式仅支持 macOS 环境',
      buildDetails(context, { category: 'platform' }),
    )
  }

  return new ExchangeError(
    ERROR_CODES.NET_001,
    isDraftCreateOp
      ? '本地 Microsoft Outlook 创建草稿失败，草稿可能已落盘。请先检查 Outlook 草稿箱并确认经典版 Outlook 正在运行、已登录目标账号且已授予自动化权限，切勿直接重试'
      : '本地 Microsoft Outlook 调用失败，请确认经典版 Microsoft Outlook 正在运行、已登录目标账号且已授予 macOS 自动化权限',
    buildDetails(context, {
      category: 'osascript',
      osaCode: osaCode ?? undefined,
    }),
  )
}
