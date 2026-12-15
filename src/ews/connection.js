import ews from '../../dist/ews.cjs'
import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { validateServerUrl } from '../state.js'

const { XhrApi } = ews

export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 4000])

export function formatNtlmUsername({ email = '', domain = '', username = '' } = {}) {
  const cleanUser = typeof username === 'string' ? username.trim() : ''
  const cleanDomain = typeof domain === 'string' ? domain.trim() : ''
  const cleanEmail = typeof email === 'string' ? email.trim() : ''

  if (cleanUser) {
    if (cleanUser.includes('\\') || cleanUser.includes('@')) {
      return cleanUser
    }
    if (cleanDomain) {
      return `${cleanDomain}\\${cleanUser}`
    }
    return cleanUser
  }

  if (cleanEmail) {
    return cleanEmail
  }

  throw new ExchangeError(ERROR_CODES.AUTH_001, '缺少 Exchange 登录用户名或邮箱地址')
}

export function createEwsTransport({
  serverUrl,
  email = '',
  domain = '',
  username = '',
  password = '',
  timeoutMs = 30000,
  httpsAgent,
  rejectUnauthorized = true,
} = {}) {
  const validUrl = validateServerUrl(serverUrl)
  const loginUser = formatNtlmUsername({ email, domain, username })

  if (typeof password !== 'string' || password.length === 0) {
    throw new ExchangeError(ERROR_CODES.AUTH_001, '未配置 Exchange 密码，请在设置页配置或设置 DSH_EXCHANGE_PASSWORD')
  }

  const xhrOptions = {
    gzip: true,
    decompress: true,
    timeout: timeoutMs,
    rejectUnauthorized,
  }
  if (httpsAgent) {
    xhrOptions.httpsAgent = httpsAgent
  }

  const xhrApi = new XhrApi(xhrOptions)
  xhrApi.useNtlmAuthentication(loginUser, password)

  const service = new ews.ExchangeService(ews.ExchangeVersion.Exchange2013)
  service.XHRApi = xhrApi
  service.Credentials = new ews.WebCredentials(loginUser, password)
  service.Url = new ews.Uri(validUrl)

  return { service, xhrApi, loginUser }
}

function extractErrorText(err) {
  if (!err) return ''
  const parts = []
  if (typeof err.message === 'string') parts.push(err.message)
  if (typeof err.statusText === 'string') parts.push(err.statusText)
  if (typeof err.ResponseCode === 'string') parts.push(err.ResponseCode)
  if (typeof err.ErrorCode === 'string') {
    parts.push(err.ErrorCode)
  } else if (typeof err.ErrorCode === 'number' && typeof ews.ServiceError?.[err.ErrorCode] === 'string') {
    parts.push(ews.ServiceError[err.ErrorCode])
  }
  if (typeof err.response === 'string') parts.push(err.response.slice(0, 500))
  return parts.join(' | ')
}

export function mapEwsError(err, context = {}) {
  if (isAbortError(err)) {
    return err
  }
  if (err instanceof ExchangeError) {
    return err
  }

  const status = Number(err?.status ?? err?.statusCode ?? err?.HttpStatusCode ?? err?.response?.status ?? 0)
  const code = String(err?.code ?? err?.cause?.code ?? '')
  const text = extractErrorText(err)

  if (
    status === 401 ||
    status === 403 ||
    /ErrorAccessDenied|ErrorLogonFailure|Unauthorized|NTLM|Authentication|AccountIsLocked/i.test(text)
  ) {
    return new ExchangeError(
      ERROR_CODES.AUTH_001,
      'Exchange 认证失败，请检查登录账号（邮箱或 AD 账号，非显示姓名）、域及密码配置',
      { ...context, status: status || undefined },
      { cause: err },
    )
  }

  if (
    status === 429 ||
    status === 503 ||
    /ErrorServerBusy|ErrorTooManyObjectsOpened|ErrorExceededConnectionCount|Too Many Requests|Service Unavailable/i.test(text)
  ) {
    return new ExchangeError(
      ERROR_CODES.RATE_001,
      'Exchange 服务器繁忙或触发速率限制，请稍后重试',
      { ...context, status: status || undefined },
      { cause: err },
    )
  }

  if (/ErrorInvalidSyncStateData|ErrorInvalidSyncState/i.test(text)) {
    return new ExchangeError(
      ERROR_CODES.EMAIL_001,
      'Exchange 同步状态已失效，需要重新建立本地索引',
      { ...context, reason: 'invalid_sync_state' },
      { cause: err },
    )
  }

  if (
    /ErrorItemNotFound|ErrorFolderNotFound|ErrorInvalidIdMalformed|ErrorInvalidId|ErrorInvalidChangeKey/i.test(text)
  ) {
    return new ExchangeError(
      ERROR_CODES.EMAIL_001,
      '指定的邮件或文件夹不存在，可能已被移动或删除',
      { ...context },
      { cause: err },
    )
  }

  if (/ENOTFOUND|EAI_AGAIN/i.test(code) || /ENOTFOUND|getaddrinfo/i.test(text)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '无法解析 Exchange 服务器域名（DNS 失败）',
      { ...context, category: 'dns', errno: code || undefined },
      { cause: err },
    )
  }

  if (
    /CERT|TLS|SSL|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_TLS/i.test(code) ||
    /certificate|self-signed|unable to verify|ssl/i.test(text)
  ) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      'Exchange 服务器 HTTPS 证书校验失败',
      { ...context, category: 'tls', errno: code || undefined },
      { cause: err },
    )
  }

  if (
    /ETIMEDOUT|ECONNABORTED|UND_ERR_CONNECT_TIMEOUT/i.test(code) ||
    /timeout|timed out/i.test(text)
  ) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '连接 Exchange 服务器超时',
      { ...context, category: 'timeout', errno: code || undefined },
      { cause: err },
    )
  }

  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE/i.test(code)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '无法连接到 Exchange 服务器端口，请检查网络或防火墙策略',
      { ...context, category: 'connection', errno: code || undefined },
      { cause: err },
    )
  }

  if (/Cannot read properties of undefined \(reading 'headers'\)|www-authenticate not found/i.test(text)) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      'Exchange 服务器未返回 NTLM 握手响应，请检查服务器地址、HTTPS 证书或网络连通性',
      { ...context, category: 'connection' },
      { cause: err },
    )
  }

  return new ExchangeError(
    ERROR_CODES.NET_001,
    `Exchange 请求失败: ${text || '未知网络错误'}`,
    { ...context, status: status || undefined, errno: code || undefined },
    { cause: err },
  )
}

function abortableSleep(ms, signal) {
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    promise.catch(() => {})
    return Promise.reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
  }
  return new Promise((resolve, reject) => {
    function onAbort() {
      promise.catch(() => {})
      reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

export async function withRetry(fn, { signal, delaysMs = DEFAULT_RETRY_DELAYS_MS, onRetry } = {}) {
  let attempt = 0
  while (true) {
    throwIfAborted(signal)
    try {
      return await raceWithAbort(Promise.resolve().then(() => fn(attempt)), signal)
    } catch (rawErr) {
      if (isAbortError(rawErr) || signal?.aborted) {
        if (signal?.aborted && signal.reason !== undefined) {
          throw signal.reason
        }
        throw rawErr
      }
      const mapped = mapEwsError(rawErr)
      if (mapped.code !== ERROR_CODES.RATE_001 || attempt >= delaysMs.length) {
        throw mapped
      }
      const delayMs = delaysMs[attempt]
      attempt += 1
      if (typeof onRetry === 'function') {
        onRetry(mapped, attempt, delayMs)
      }
      await abortableSleep(delayMs, signal)
    }
  }
}

function safeIsoDate(ewsDate) {
  if (!ewsDate) return new Date(0).toISOString()
  if (typeof ewsDate === 'string') {
    const parsed = new Date(ewsDate)
    return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString()
  }
  if (typeof ewsDate.ToISOString === 'function') {
    return ewsDate.ToISOString()
  }
  if (ewsDate.MomentDate && typeof ewsDate.MomentDate.toISOString === 'function') {
    return ewsDate.MomentDate.toISOString()
  }
  if (ewsDate instanceof Date) {
    return ewsDate.toISOString()
  }
  return new Date(0).toISOString()
}

function extractAddressList(collection) {
  const items = collection?.Items ?? collection?.items ?? (Array.isArray(collection) ? collection : [])
  const out = []
  for (const addr of items) {
    const value = addr?.Address ?? addr?.address ?? (typeof addr === 'string' ? addr : '')
    if (value) out.push(String(value))
  }
  return out
}

function parseReferencesHeader(headers) {
  const items = headers?.Items ?? headers?.items ?? (Array.isArray(headers) ? headers : [])
  const refs = []
  const seen = new Set()
  for (const header of items) {
    const name = String(header?.Name ?? header?.name ?? '').toLowerCase()
    if (name !== 'references' && name !== 'in-reply-to') continue
    const val = String(header?.Value ?? header?.value ?? '')
    const matches = val.match(/<[^>]+>/g) ?? val.split(/\s+/).filter(Boolean)
    for (const token of matches) {
      if (!seen.has(token)) {
        seen.add(token)
        refs.push(token)
      }
    }
  }
  return refs
}

function normalizeImportance(raw) {
  if (raw === ews.Importance.High || raw === 'High' || raw === 2) return 'high'
  if (raw === ews.Importance.Low || raw === 'Low' || raw === 0) return 'low'
  return 'normal'
}

function extractCategories(item) {
  const rawList = safeProp(() => item?.Categories?.items, null)
    ?? safeProp(() => item?.Categories?.Items, null)
    ?? (Array.isArray(item?.Categories) ? item.Categories : [])
  if (!Array.isArray(rawList)) return []
  return rawList.map((c) => String(c ?? '').trim()).filter(Boolean)
}

function applyEwsImportance(msg, imp) {
  if (imp === 'high') msg.Importance = ews.Importance.High
  else if (imp === 'low') msg.Importance = ews.Importance.Low
  else if (imp === 'normal') msg.Importance = ews.Importance.Normal
}

function applyEwsCategories(msg, categories) {
  if (!Array.isArray(categories)) return
  if (typeof msg.Categories?.Clear === 'function') {
    msg.Categories.Clear()
    for (const c of categories) msg.Categories.Add(escapeXmlText(c))
  } else {
    const sl = new ews.StringList()
    for (const c of categories) sl.Add(escapeXmlText(c))
    msg.Categories = sl
  }
}

function safeProp(getter, fallback = undefined) {
  try {
    const val = getter()
    return val === undefined ? fallback : val
  } catch {
    return fallback
  }
}

function mapRawItemSummary(item) {
  const bodyObj = safeProp(() => item?.Body, null)
  const bodyValue = safeProp(() => bodyObj?.Text, '')
  const textBody = safeProp(() => item?.TextBody?.Text, '')
  const isHtml = safeProp(() => bodyObj?.BodyType, null) === ews.BodyType.HTML
  const fromAddr = safeProp(() => item?.From?.Address, '') || safeProp(() => item?.Sender?.Address, '')
  const toList = extractAddressList(safeProp(() => item?.ToRecipients, null))
  const displayTo = safeProp(() => item?.DisplayTo, '')
  const resolvedTo = toList.length > 0
    ? toList
    : (displayTo ? String(displayTo).split(/[;,]/).map((s) => s.trim()).filter(Boolean) : [])

  return {
    id: String(safeProp(() => item?.Id?.UniqueId, '')),
    parentFolderId: String(safeProp(() => item?.ParentFolderId?.UniqueId, '')),
    conversationId: String(safeProp(() => item?.ConversationId?.UniqueId, '')),
    from: String(fromAddr || ''),
    to: resolvedTo,
    cc: extractAddressList(safeProp(() => item?.CcRecipients, null)),
    subject: String(safeProp(() => item?.Subject, '')),
    bodyText: textBody || (!isHtml ? String(bodyValue || '') : ''),
    bodyHtml: isHtml ? String(bodyValue || '') : null,
    receivedTime: safeIsoDate(safeProp(() => item?.DateTimeReceived, null)),
    sentTime: safeIsoDate(safeProp(() => item?.DateTimeSent, null) ?? safeProp(() => item?.DateTimeReceived, null)),
    isRead: Boolean(safeProp(() => item?.IsRead, false)),
    isDraft: Boolean(safeProp(() => item?.IsDraft, false)),
    isFlagged: safeProp(() => item?.Flag?.FlagStatus, null) === ews.ItemFlagStatus.Flagged,
    importance: normalizeImportance(safeProp(() => item?.Importance, null)),
    categories: extractCategories(item),
    hasAttachments: Boolean(safeProp(() => item?.HasAttachments, false)),
  }
}

function mapRawAttachments(item) {
  const rawAttachments = safeProp(() => item?.Attachments?.Items, null)
    ?? safeProp(() => item?.Attachments?.items, [])
  const attachments = []
  for (const att of rawAttachments) {
    attachments.push({
      id: String(safeProp(() => att?.Id, '')),
      name: String(safeProp(() => att?.Name, '')),
      size: Number(safeProp(() => att?.Size, 0)),
      content_type: String(safeProp(() => att?.ContentType, 'application/octet-stream')),
      is_inline: Boolean(safeProp(() => att?.IsInline, false)),
    })
  }
  return attachments
}

function mapRawExportItemHeader(item) {
  const rawSize = Number(safeProp(() => item?.Size, 0))
  return {
    id: String(safeProp(() => item?.Id?.UniqueId, '')),
    parentFolderId: String(safeProp(() => item?.ParentFolderId?.UniqueId, '')),
    subject: String(safeProp(() => item?.Subject, '')),
    receivedTime: safeIsoDate(safeProp(() => item?.DateTimeReceived, null)),
    internetMessageId: String(safeProp(() => item?.InternetMessageId, '')),
    size: Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : 0,
  }
}

const EXPORT_BASE_PROPS = [
  ews.ItemSchema.ParentFolderId,
  ews.ItemSchema.Subject,
  ews.ItemSchema.DateTimeReceived,
  ews.EmailMessageSchema.InternetMessageId,
  ews.ItemSchema.Size,
]

function mapRawItemDetail(item) {
  const base = mapRawItemSummary(item)
  const attachments = mapRawAttachments(item)
  const headerRefs = parseReferencesHeader(safeProp(() => item?.InternetMessageHeaders, null))
  const directRefsRaw = [
    safeProp(() => item?.References, ''),
    safeProp(() => item?.InReplyTo, ''),
  ].filter(Boolean).join(' ')
  const combinedRefs = [...headerRefs]
  const refSeen = new Set(combinedRefs)
  if (directRefsRaw) {
    const tokens = directRefsRaw.match(/<[^>]+>/g) ?? directRefsRaw.split(/\s+/).filter(Boolean)
    for (const tok of tokens) {
      if (!refSeen.has(tok)) {
        refSeen.add(tok)
        combinedRefs.push(tok)
      }
    }
  }
  return {
    ...base,
    messageId: String(safeProp(() => item?.InternetMessageId, '')),
    references: combinedRefs,
    attachments,
  }
}

export function escapeXmlText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function plainTextToReplyHtml(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
  return `<div>${escapeXmlText(normalized).replace(/\n/g, '<br/>')}</div>`
}

export function buildReplyBodyPrefix({ bodyText = '', bodyHtml, originalIsHtml = false } = {}) {
  if (typeof bodyHtml === 'string' && bodyHtml.trim().length > 0) {
    return {
      bodyType: ews.BodyType.HTML,
      xmlEscapedContent: escapeXmlText(bodyHtml),
    }
  }
  if (originalIsHtml) {
    return {
      bodyType: ews.BodyType.HTML,
      xmlEscapedContent: escapeXmlText(plainTextToReplyHtml(bodyText)),
    }
  }
  return {
    bodyType: ews.BodyType.Text,
    xmlEscapedContent: escapeXmlText(bodyText),
  }
}

export function toEwsEmailAddress(raw) {
  const cleaned = String(raw ?? '').trim()
  const match = cleaned.match(/^"?([^"<>]*?)"?\s*<\s*([^<>\s]+)\s*>$/)
  if (match) {
    const displayName = match[1].trim()
    const addr = match[2].trim()
    if (displayName) {
      return new ews.EmailAddress(escapeXmlText(displayName), escapeXmlText(addr))
    }
    return new ews.EmailAddress(escapeXmlText(addr))
  }
  return new ews.EmailAddress(escapeXmlText(cleaned))
}

function formatAqsQuoted(value) {
  const clean = String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/"/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean ? `"${clean}"` : ''
}

function formatAqsIso(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function buildAqsQueryString(filterOpts = {}) {
  const clauses = []
  if (filterOpts.from) {
    const q = formatAqsQuoted(filterOpts.from)
    if (q) clauses.push(`from:${q}`)
  }
  if (filterOpts.to) {
    const q = formatAqsQuoted(filterOpts.to)
    if (q) clauses.push(`to:${q}`)
  }
  if (filterOpts.cc) {
    const q = formatAqsQuoted(filterOpts.cc)
    if (q) clauses.push(`cc:${q}`)
  }
  if (filterOpts.subject) {
    const q = formatAqsQuoted(filterOpts.subject)
    if (q) clauses.push(`subject:${q}`)
  }
  if (filterOpts.query) {
    const q = formatAqsQuoted(filterOpts.query)
    if (q) clauses.push(q)
  }
  if (filterOpts.hasAttachments === true) {
    clauses.push('hasattachment:true')
  }
  if (filterOpts.unreadOrImportant) {
    clauses.push('(isread:false OR importance:high)')
  } else {
    if (filterOpts.unreadOnly) clauses.push('isread:false')
    if (filterOpts.importantOnly) clauses.push('importance:high')
  }
  if (filterOpts.sinceIso) {
    const ts = formatAqsIso(filterOpts.sinceIso)
    if (ts) clauses.push(`received>=${ts}`)
  }
  if (filterOpts.untilIso) {
    const ts = formatAqsIso(filterOpts.untilIso)
    if (ts) clauses.push(`received<=${ts}`)
  }
  return escapeXmlText(clauses.join(' '))
}

export function buildSearchFilter(filterOpts = {}) {
  const filters = []
  const sub = ews.ContainmentMode.Substring
  const ci = ews.ComparisonMode.IgnoreCase

  if (filterOpts.to) {
    filters.push(new ews.SearchFilter.ContainsSubstring(ews.ItemSchema.DisplayTo, escapeXmlText(filterOpts.to), sub, ci))
  }
  if (filterOpts.cc) {
    filters.push(new ews.SearchFilter.ContainsSubstring(ews.ItemSchema.DisplayCc, escapeXmlText(filterOpts.cc), sub, ci))
  }
  if (filterOpts.subject) {
    filters.push(new ews.SearchFilter.ContainsSubstring(ews.ItemSchema.Subject, escapeXmlText(filterOpts.subject), sub, ci))
  }
  if (filterOpts.hasAttachments === true) {
    filters.push(new ews.SearchFilter.IsEqualTo(ews.ItemSchema.HasAttachments, true))
  }
  if (filterOpts.unreadOrImportant) {
    const orGroup = new ews.SearchFilter.SearchFilterCollection(ews.LogicalOperator.Or)
    orGroup.Add(new ews.SearchFilter.IsEqualTo(ews.EmailMessageSchema.IsRead, false))
    orGroup.Add(new ews.SearchFilter.IsEqualTo(ews.ItemSchema.Importance, ews.Importance[ews.Importance.High]))
    filters.push(orGroup)
  } else {
    if (filterOpts.unreadOnly) {
      filters.push(new ews.SearchFilter.IsEqualTo(ews.EmailMessageSchema.IsRead, false))
    }
    if (filterOpts.importantOnly) {
      filters.push(new ews.SearchFilter.IsEqualTo(ews.ItemSchema.Importance, ews.Importance[ews.Importance.High]))
    }
  }
  if (filterOpts.sinceIso) {
    filters.push(new ews.SearchFilter.IsGreaterThanOrEqualTo(ews.ItemSchema.DateTimeReceived, ews.DateTime.Parse(filterOpts.sinceIso)))
  }
  if (filterOpts.untilIso) {
    filters.push(new ews.SearchFilter.IsLessThanOrEqualTo(ews.ItemSchema.DateTimeReceived, ews.DateTime.Parse(filterOpts.untilIso)))
  }

  if (filters.length === 0) return null
  if (filters.length === 1) return filters[0]
  const andGroup = new ews.SearchFilter.SearchFilterCollection(ews.LogicalOperator.And)
  for (const f of filters) andGroup.Add(f)
  return andGroup
}

function buildDetailPropertySet() {
  const propSet = new ews.PropertySet(ews.BasePropertySet.FirstClassProperties, [
    ews.ItemSchema.Body,
    ews.ItemSchema.TextBody,
    ews.ItemSchema.Attachments,
    ews.ItemSchema.ParentFolderId,
    ews.ItemSchema.ConversationId,
    ews.ItemSchema.InternetMessageHeaders,
    ews.ItemSchema.InReplyTo,
    ews.ItemSchema.Flag,
    ews.ItemSchema.Importance,
    ews.ItemSchema.Categories,
    ews.ItemSchema.IsDraft,
    ews.ItemSchema.DateTimeReceived,
    ews.ItemSchema.DateTimeSent,
    ews.EmailMessageSchema.InternetMessageId,
    ews.EmailMessageSchema.References,
    ews.EmailMessageSchema.From,
    ews.EmailMessageSchema.ToRecipients,
    ews.EmailMessageSchema.CcRecipients,
    ews.EmailMessageSchema.IsRead,
  ])
  propSet.RequestedBodyType = ews.BodyType.HTML
  return propSet
}

export function createEwsClient(options = {}) {
  const {
    serverUrl,
    email,
    domain,
    username,
    password,
    timeoutMs = 30000,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    httpsAgent,
    rejectUnauthorized = true,
  } = options

  const { service } = createEwsTransport({
    serverUrl,
    email,
    domain,
    username,
    password,
    timeoutMs,
    httpsAgent,
    rejectUnauthorized,
  })

  const run = (fn, signal) => withRetry(fn, { signal, delaysMs: retryDelaysMs })

  return {
    async findFolders(signal, _opts = {}) {
      return run(async () => {
        const rootFolder = await ews.Folder.Bind(service, ews.WellKnownFolderName.MsgFolderRoot)
        const rootId = String(rootFolder?.Id?.UniqueId ?? '')
        const allFolders = []
        let offset = 0
        const pageSize = 200
        while (true) {
          throwIfAborted(signal)
          const view = new ews.FolderView(pageSize, offset)
          view.Traversal = ews.FolderTraversal.Deep
          view.PropertySet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
            ews.FolderSchema.DisplayName,
            ews.FolderSchema.ParentFolderId,
            ews.FolderSchema.FolderClass,
            ews.FolderSchema.UnreadCount,
            ews.FolderSchema.TotalCount,
          ])
          const res = await service.FindFolders(ews.WellKnownFolderName.MsgFolderRoot, view)
          const batch = res?.Folders ?? []
          for (const folder of batch) {
            const rawUnread = Number(safeProp(() => folder?.UnreadCount, 0))
            const rawTotal = Number(safeProp(() => folder?.TotalCount, 0))
            allFolders.push({
              id: String(folder?.Id?.UniqueId ?? ''),
              parentId: String(folder?.ParentFolderId?.UniqueId ?? ''),
              name: String(folder?.DisplayName ?? ''),
              folderClass: folder?.FolderClass ? String(folder.FolderClass) : '',
              isRootChild: String(folder?.ParentFolderId?.UniqueId ?? '') === rootId,
              unreadCount: Number.isFinite(rawUnread) && rawUnread >= 0 ? Math.trunc(rawUnread) : 0,
              totalCount: Number.isFinite(rawTotal) && rawTotal >= 0 ? Math.trunc(rawTotal) : 0,
            })
          }
          if (!res?.MoreAvailable || batch.length === 0) break
          offset += batch.length
        }
        return { rootId, folders: allFolders }
      }, signal)
    },

    async createFolder(parentFolderId, folderName, signal) {
      return run(async () => {
        const folder = new ews.Folder(service)
        folder.DisplayName = escapeXmlText(folderName)
        folder.FolderClass = 'IPF.Note'
        await folder.Save(new ews.FolderId(parentFolderId))
        return {
          id: String(folder?.Id?.UniqueId ?? ''),
          name: folderName,
        }
      }, signal)
    },

    async findItems(folderId, filterOpts = {}, signal) {
      return run(async () => {
        const limit = Math.max(1, Number(filterOpts.limit ?? 20))
        const view = new ews.ItemView(limit, 0)
        view.OrderBy.Add(ews.ItemSchema.DateTimeReceived, ews.SortDirection.Descending)
        const props = [
          ews.ItemSchema.Subject,
          ews.ItemSchema.DateTimeReceived,
          ews.ItemSchema.DateTimeSent,
          ews.ItemSchema.HasAttachments,
          ews.ItemSchema.ParentFolderId,
          ews.ItemSchema.ConversationId,
          ews.ItemSchema.Importance,
          ews.ItemSchema.Categories,
          ews.ItemSchema.IsDraft,
          ews.ItemSchema.DisplayTo,
          ews.EmailMessageSchema.From,
          ews.EmailMessageSchema.IsRead,
        ]
        view.PropertySet = new ews.PropertySet(ews.BasePropertySet.IdOnly, props)

        const target = new ews.FolderId(folderId)
        const useAqs = Boolean(filterOpts.query || filterOpts.from)
        let res
        if (useAqs) {
          const queryString = buildAqsQueryString(filterOpts)
          res = queryString
            ? await service.FindItems(target, queryString, view)
            : await service.FindItems(target, view)
        } else {
          const searchFilter = buildSearchFilter(filterOpts)
          res = searchFilter
            ? await service.FindItems(target, searchFilter, view)
            : await service.FindItems(target, view)
        }
        const rawItems = res?.Items ?? []

        // Load lightweight body preview for snippets if items were returned.
        if (rawItems.length > 0 && filterOpts.includeSnippet !== false) {
          throwIfAborted(signal)
          const snippetSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
            ews.ItemSchema.Body,
            ews.ItemSchema.TextBody,
          ])
          snippetSet.RequestedBodyType = ews.BodyType.Text
          try {
            await service.LoadPropertiesForItems(rawItems, snippetSet)
          } catch (err) {
            if (isAbortError(err) || signal?.aborted) throw err
            // Fall back to empty snippets if batch body preview fails on a partial item.
          }
        }

        return {
          items: rawItems.map(mapRawItemSummary),
          total: Number(res?.TotalCount ?? rawItems.length),
        }
      }, signal)
    },

    async getItem(emailId, signal) {
      return run(async () => {
        const propSet = buildDetailPropertySet()
        const msg = await ews.EmailMessage.Bind(service, new ews.ItemId(emailId), propSet)
        return mapRawItemDetail(msg)
      }, signal)
    },

    async getItemExportMeta(emailId, signal) {
      return run(async () => {
        const propSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
          ...EXPORT_BASE_PROPS,
          ews.ItemSchema.Attachments,
        ])
        const item = await ews.Item.Bind(service, new ews.ItemId(emailId), propSet)
        return {
          ...mapRawExportItemHeader(item),
          attachments: mapRawAttachments(item),
        }
      }, signal)
    },

    async getItemMime(emailId, signal) {
      return run(async () => {
        const propSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
          ...EXPORT_BASE_PROPS,
          ews.ItemSchema.MimeContent,
        ])
        const item = await ews.Item.Bind(service, new ews.ItemId(emailId), propSet)
        const mimeBase64 = safeProp(() => item?.MimeContent?.Content, '')
        if (typeof mimeBase64 !== 'string' || !mimeBase64.trim()) {
          throw new ExchangeError(ERROR_CODES.EMAIL_001, '邮件不包含可导出的原始 MIME 内容', {
            email_id: emailId,
          })
        }
        const mimeBuffer = Buffer.from(mimeBase64, 'base64')
        if (mimeBuffer.byteLength === 0) {
          throw new ExchangeError(ERROR_CODES.EMAIL_001, '邮件不包含可导出的原始 MIME 内容', {
            email_id: emailId,
          })
        }
        return {
          ...mapRawExportItemHeader(item),
          mimeBuffer,
        }
      }, signal)
    },

    async listFolderItemsPage(folderId, opts = {}, signal) {
      return run(async () => {
        const safeOpts = opts && typeof opts === 'object' ? opts : {}
        const offsetNum = Number(safeOpts.offset)
        const pageSizeNum = Number(safeOpts.pageSize)
        const safeOffset = Number.isFinite(offsetNum) ? Math.max(0, Math.trunc(offsetNum)) : 0
        const safePageSize = Number.isFinite(pageSizeNum) && pageSizeNum >= 1 ? Math.trunc(pageSizeNum) : 100

        const view = new ews.ItemView(safePageSize, safeOffset)
        view.OrderBy.Add(ews.ItemSchema.DateTimeReceived, ews.SortDirection.Descending)
        view.PropertySet = new ews.PropertySet(ews.BasePropertySet.IdOnly, EXPORT_BASE_PROPS)

        const target = new ews.FolderId(folderId)
        let res
        if (typeof safeOpts.sinceIso === 'string' && safeOpts.sinceIso.trim()) {
          const filter = new ews.SearchFilter.IsGreaterThanOrEqualTo(
            ews.ItemSchema.DateTimeReceived,
            ews.DateTime.Parse(safeOpts.sinceIso.trim()),
          )
          res = await service.FindItems(target, filter, view)
        } else {
          res = await service.FindItems(target, view)
        }

        const rawItems = res?.Items ?? []
        const items = rawItems.map(mapRawExportItemHeader)
        const moreAvailable = Boolean(res?.MoreAvailable)

        const rawNextOffset = res?.NextPageOffset
        const nextOffsetNum = rawNextOffset === null || rawNextOffset === undefined || rawNextOffset === ''
          ? NaN
          : Number(rawNextOffset)
        const nextOffset = Number.isFinite(nextOffsetNum) ? nextOffsetNum : (safeOffset + items.length)

        const rawTotalCount = res?.TotalCount
        const totalNum = rawTotalCount === null || rawTotalCount === undefined || rawTotalCount === ''
          ? NaN
          : Number(rawTotalCount)
        const totalCount = Number.isFinite(totalNum) ? totalNum : items.length

        return {
          items,
          moreAvailable,
          nextOffset,
          totalCount,
        }
      }, signal)
    },

    async findConversationItems(conversationId, _folderIds, signal) {
      return run(async () => {
        const propSet = buildDetailPropertySet()
        // Query all folders (empty foldersToIgnore) so thread.js fails closed if any item is in a restricted folder.
        const convResp = await service.GetConversationItems(
          new ews.ConversationId(String(conversationId)),
          propSet,
          null,
          [],
          ews.ConversationSortOrder.DateOrderAscending,
        )
        const nodes = convResp?.ConversationNodes?.Items ?? convResp?.ConversationNodes ?? []
        const results = []
        const seen = new Set()
        for (const node of nodes) {
          const items = node?.Items ?? []
          for (const rawItem of items) {
            const detail = mapRawItemDetail(rawItem)
            if (!detail.id || seen.has(detail.id)) continue
            seen.add(detail.id)
            results.push(detail)
          }
        }
        return results
      }, signal)
    },

    async downloadAttachment(emailId, attachmentId, signal) {
      return run(async () => {
        const propSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
          ews.ItemSchema.Attachments,
          ews.ItemSchema.ParentFolderId,
        ])
        const msg = await ews.EmailMessage.Bind(service, new ews.ItemId(emailId), propSet)
        const items = msg?.Attachments?.Items ?? []
        const target = items.find((att) => String(att?.Id ?? '') === String(attachmentId))
        if (!target) {
          throw new ExchangeError(ERROR_CODES.EMAIL_001, '指定的附件不存在', {
            email_id: emailId,
            attachment_id: attachmentId,
          })
        }
        throwIfAborted(signal)
        if (target instanceof ews.ItemAttachment) {
          // Use GetAttachments([id]) instead of target.Load() to bypass ews-javascript-api@0.15.3 ItemAttachment.Validate() NPE when Item is unloaded.
          const responses = await service.GetAttachments(
            [String(target.Id ?? attachmentId)],
            null,
            [ews.ItemSchema.MimeContent],
          )
          const loadedAtt = safeProp(() => responses.__thisIndexer(0)?.Attachment, null)
          const mimeBase64 = safeProp(() => loadedAtt?.Item?.MimeContent?.Content, '')
          if (typeof mimeBase64 !== 'string' || mimeBase64.length === 0) {
            throw new ExchangeError(
              ERROR_CODES.ATT_001,
              '暂不支持下载此嵌套邮件附件 (ItemAttachment) 或其不包含可导出的 MIME 内容',
              { email_id: emailId, attachment_id: attachmentId, attachment_type: 'ItemAttachment' },
            )
          }
          const buffer = Buffer.from(mimeBase64, 'base64')
          return {
            id: String(loadedAtt?.Id ?? target.Id ?? attachmentId),
            name: String(loadedAtt?.Name ?? target.Name ?? 'message.eml'),
            size: buffer.byteLength,
            contentType: String(loadedAtt?.ContentType || target.ContentType || 'message/rfc822'),
            isInline: Boolean(loadedAtt?.IsInline ?? target.IsInline),
            buffer,
          }
        }
        await target.Load()
        const base64 = typeof target.Base64Content === 'string' ? target.Base64Content : ''
        const buffer = Buffer.from(base64, 'base64')
        return {
          id: String(target.Id ?? attachmentId),
          name: String(target.Name ?? ''),
          size: buffer.byteLength,
          contentType: String(target.ContentType ?? 'application/octet-stream'),
          isInline: Boolean(target.IsInline),
          buffer,
        }
      }, signal)
    },

    async saveDraft(payload, signal) {
      return run(async () => {
        const msg = new ews.EmailMessage(service)
        msg.Subject = escapeXmlText(payload.subject)
        for (const addr of payload.to) msg.ToRecipients.Add(toEwsEmailAddress(addr))
        for (const addr of payload.cc ?? []) msg.CcRecipients.Add(toEwsEmailAddress(addr))
        for (const addr of payload.bcc ?? []) msg.BccRecipients.Add(toEwsEmailAddress(addr))
        if (payload.bodyHtml) {
          msg.Body = new ews.MessageBody(ews.BodyType.HTML, escapeXmlText(payload.bodyHtml))
        } else {
          msg.Body = new ews.MessageBody(ews.BodyType.Text, escapeXmlText(payload.bodyText))
        }
        if (payload.inReplyToMessageId) {
          msg.InReplyTo = escapeXmlText(payload.inReplyToMessageId)
        }
        if (payload.referencesHeader) {
          msg.References = escapeXmlText(payload.referencesHeader)
        }
        if (payload.importance !== undefined) {
          applyEwsImportance(msg, payload.importance)
        }
        if (payload.categories !== undefined) {
          applyEwsCategories(msg, payload.categories)
        }
        for (const att of payload.attachments ?? []) {
          msg.Attachments.AddFileAttachment(escapeXmlText(att.name), att.base64Content)
        }
        // Draft-only by design: ONLY Save to Drafts, NEVER Send / SendAndSaveCopy.
        await msg.Save(ews.WellKnownFolderName.Drafts)
        return {
          draftId: String(msg.Id?.UniqueId ?? ''),
          savedTime: new Date().toISOString(),
        }
      }, signal)
    },

    async createReplyDraft(payload, signal) {
      const createdMeta = await run(async () => {
        const origPropSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
          ews.ItemSchema.Body,
          ews.ItemSchema.Subject,
          ews.EmailMessageSchema.From,
          ews.EmailMessageSchema.ToRecipients,
          ews.EmailMessageSchema.CcRecipients,
        ])
        const orig = await ews.EmailMessage.Bind(service, new ews.ItemId(payload.emailId), origPropSet)
        const originalIsHtml = safeProp(() => orig?.Body?.BodyType, null) === ews.BodyType.HTML
        const { bodyType, xmlEscapedContent } = buildReplyBodyPrefix({
          bodyText: payload.bodyText ?? '',
          bodyHtml: payload.bodyHtml,
          originalIsHtml,
        })

        const reply = orig.CreateReply(Boolean(payload.replyAll))
        reply.BodyPrefix = new ews.MessageBody(bodyType, xmlEscapedContent)
        // Draft-only by design: ONLY Save to Drafts (MessageDisposition="SaveOnly"), NEVER Send / SendAndSaveCopy.
        const created = await reply.Save(ews.WellKnownFolderName.Drafts)
        const draftId = String(created?.Id?.UniqueId ?? '')
        const savedTime = new Date().toISOString()

        const origSubject = String(safeProp(() => orig?.Subject, '') || '').trim()
        const fallbackSubject = origSubject
          ? (/^re:/i.test(origSubject) ? origSubject : `RE: ${origSubject}`)
          : ''
        const origFrom = String(safeProp(() => orig?.From?.Address, '') || '').trim()
        const fallbackTo = origFrom ? [origFrom] : []

        return { draftId, savedTime, fallbackSubject, fallbackTo }
      }, signal)

      const { draftId, savedTime, fallbackSubject, fallbackTo } = createdMeta
      const hasOverrides =
        payload.to !== undefined ||
        payload.cc !== undefined ||
        payload.bcc !== undefined ||
        payload.subject !== undefined ||
        payload.importance !== undefined ||
        payload.categories !== undefined ||
        (Array.isArray(payload.attachments) && payload.attachments.length > 0)

      const draftPropSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
        ews.ItemSchema.Subject,
        ews.ItemSchema.IsDraft,
        ews.EmailMessageSchema.ToRecipients,
        ews.EmailMessageSchema.CcRecipients,
        ews.EmailMessageSchema.BccRecipients,
      ])

      try {
        return await run(async () => {
          throwIfAborted(signal)
          const draft = await ews.EmailMessage.Bind(service, new ews.ItemId(draftId), draftPropSet)
          const currentSubject = String(safeProp(() => draft?.Subject, '') || '')
          const currentTo = extractAddressList(safeProp(() => draft?.ToRecipients, null))
          const currentCc = extractAddressList(safeProp(() => draft?.CcRecipients, null))
          const currentBcc = extractAddressList(safeProp(() => draft?.BccRecipients, null))

          if (hasOverrides) {
            let dirty = false
            if (payload.subject !== undefined) {
              draft.Subject = escapeXmlText(payload.subject)
              dirty = true
            }
            if (payload.to !== undefined) {
              draft.ToRecipients.Clear()
              for (const addr of payload.to) draft.ToRecipients.Add(toEwsEmailAddress(addr))
              dirty = true
            }
            if (payload.cc !== undefined) {
              if (payload.cc.length > 0) {
                draft.CcRecipients.Clear()
                for (const addr of payload.cc) draft.CcRecipients.Add(toEwsEmailAddress(addr))
                dirty = true
              } else if (currentCc.length > 0 || safeProp(() => draft.CcRecipients?.Count, 0) > 0) {
                draft.CcRecipients.Clear()
                dirty = true
              }
            }
            if (payload.bcc !== undefined) {
              if (payload.bcc.length > 0) {
                draft.BccRecipients.Clear()
                for (const addr of payload.bcc) draft.BccRecipients.Add(toEwsEmailAddress(addr))
                dirty = true
              } else if (currentBcc.length > 0 || safeProp(() => draft.BccRecipients?.Count, 0) > 0) {
                draft.BccRecipients.Clear()
                dirty = true
              }
            }
            if (payload.importance !== undefined) {
              applyEwsImportance(draft, payload.importance)
              dirty = true
            }
            if (payload.categories !== undefined) {
              applyEwsCategories(draft, payload.categories)
              dirty = true
            }
            for (const att of payload.attachments ?? []) {
              draft.Attachments.AddFileAttachment(escapeXmlText(att.name), att.base64Content)
              dirty = true
            }
            if (dirty) {
              throwIfAborted(signal)
              await draft.Update(ews.ConflictResolutionMode.AlwaysOverwrite)
            }
          }

          return {
            draftId,
            savedTime,
            subject: payload.subject !== undefined ? payload.subject : (currentSubject || fallbackSubject),
            to: payload.to !== undefined ? [...payload.to] : currentTo,
            cc: payload.cc !== undefined ? [...payload.cc] : currentCc,
          }
        }, signal)
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          throw err
        }
        if (hasOverrides) {
          if (err instanceof ExchangeError) {
            throw new ExchangeError(
              err.code,
              err.message,
              { ...(err.details ?? {}), draft_id: draftId },
              { cause: err.cause ?? err },
            )
          }
          throw err
        }
        return {
          draftId,
          savedTime,
          subject: fallbackSubject,
          to: fallbackTo,
          cc: [],
        }
      }
    },

    async createForwardDraft(payload, signal) {
      const createdMeta = await run(async () => {
        const origPropSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
          ews.ItemSchema.Body,
          ews.ItemSchema.Subject,
          ews.EmailMessageSchema.From,
          ews.EmailMessageSchema.ToRecipients,
          ews.EmailMessageSchema.CcRecipients,
        ])
        const orig = await ews.EmailMessage.Bind(service, new ews.ItemId(payload.emailId), origPropSet)
        const originalIsHtml = safeProp(() => orig?.Body?.BodyType, null) === ews.BodyType.HTML
        const forward = orig.CreateForward()
        if ((typeof payload.bodyText === 'string' && payload.bodyText.length > 0) || payload.bodyHtml) {
          const { bodyType, xmlEscapedContent } = buildReplyBodyPrefix({
            bodyText: payload.bodyText ?? '',
            bodyHtml: payload.bodyHtml,
            originalIsHtml,
          })
          forward.BodyPrefix = new ews.MessageBody(bodyType, xmlEscapedContent)
        }
        for (const addr of payload.to ?? []) forward.ToRecipients.Add(toEwsEmailAddress(addr))
        for (const addr of payload.cc ?? []) forward.CcRecipients.Add(toEwsEmailAddress(addr))
        for (const addr of payload.bcc ?? []) forward.BccRecipients.Add(toEwsEmailAddress(addr))
        // Draft-only by design: ONLY Save to Drafts (MessageDisposition="SaveOnly"), NEVER Send / SendAndSaveCopy.
        const created = await forward.Save(ews.WellKnownFolderName.Drafts)
        const draftId = String(created?.Id?.UniqueId ?? '')
        const savedTime = new Date().toISOString()

        const origSubject = String(safeProp(() => orig?.Subject, '') || '').trim()
        const fallbackSubject = origSubject
          ? (/^fw(?:d)?:/i.test(origSubject) ? origSubject : `FW: ${origSubject}`)
          : ''

        return { draftId, savedTime, fallbackSubject }
      }, signal)

      const { draftId, savedTime, fallbackSubject } = createdMeta
      const hasPostSaveUpdates =
        payload.subject !== undefined ||
        payload.importance !== undefined ||
        payload.categories !== undefined ||
        (Array.isArray(payload.attachments) && payload.attachments.length > 0)

      const draftPropSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
        ews.ItemSchema.Subject,
        ews.ItemSchema.IsDraft,
        ews.EmailMessageSchema.ToRecipients,
        ews.EmailMessageSchema.CcRecipients,
        ews.ItemSchema.Attachments,
      ])

      try {
        return await run(async () => {
          throwIfAborted(signal)
          const draft = await ews.EmailMessage.Bind(service, new ews.ItemId(draftId), draftPropSet)
          const currentSubject = String(safeProp(() => draft?.Subject, '') || '')
          const currentTo = extractAddressList(safeProp(() => draft?.ToRecipients, null))
          const currentCc = extractAddressList(safeProp(() => draft?.CcRecipients, null))

          if (hasPostSaveUpdates) {
            let dirty = false
            if (payload.subject !== undefined) {
              draft.Subject = escapeXmlText(payload.subject)
              dirty = true
            }
            if (payload.importance !== undefined) {
              applyEwsImportance(draft, payload.importance)
              dirty = true
            }
            if (payload.categories !== undefined) {
              applyEwsCategories(draft, payload.categories)
              dirty = true
            }
            for (const att of payload.attachments ?? []) {
              draft.Attachments.AddFileAttachment(escapeXmlText(att.name), att.base64Content)
              dirty = true
            }
            if (dirty) {
              throwIfAborted(signal)
              await draft.Update(ews.ConflictResolutionMode.AlwaysOverwrite)
            }
          }

          return {
            draftId,
            savedTime,
            subject: payload.subject !== undefined ? payload.subject : (currentSubject || fallbackSubject),
            to: currentTo.length > 0 ? currentTo : [...(payload.to ?? [])],
            cc: payload.cc !== undefined ? [...payload.cc] : currentCc,
          }
        }, signal)
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          throw err
        }
        if (hasPostSaveUpdates) {
          if (err instanceof ExchangeError) {
            throw new ExchangeError(
              err.code,
              err.message,
              { ...(err.details ?? {}), draft_id: draftId },
              { cause: err.cause ?? err },
            )
          }
          throw err
        }
        return {
          draftId,
          savedTime,
          subject: fallbackSubject,
          to: [...(payload.to ?? [])],
          cc: [...(payload.cc ?? [])],
        }
      }
    },

    async updateDraft(draftId, patch, signal) {
      return run(async () => {
        const msg = await ews.EmailMessage.Bind(service, new ews.ItemId(draftId))
        if (!msg.IsDraft) {
          throw new ExchangeError(ERROR_CODES.PERM_001, '只能更新草稿箱中的草稿邮件', { draft_id: draftId })
        }
        if (patch.subject !== undefined) msg.Subject = escapeXmlText(patch.subject)
        if (patch.to !== undefined) {
          msg.ToRecipients.Clear()
          for (const addr of patch.to) msg.ToRecipients.Add(toEwsEmailAddress(addr))
        }
        if (patch.cc !== undefined) {
          msg.CcRecipients.Clear()
          for (const addr of patch.cc) msg.CcRecipients.Add(toEwsEmailAddress(addr))
        }
        if (patch.bcc !== undefined) {
          msg.BccRecipients.Clear()
          for (const addr of patch.bcc) msg.BccRecipients.Add(toEwsEmailAddress(addr))
        }
        if (patch.bodyHtml !== undefined) {
          msg.Body = new ews.MessageBody(ews.BodyType.HTML, escapeXmlText(patch.bodyHtml))
        } else if (patch.bodyText !== undefined) {
          msg.Body = new ews.MessageBody(ews.BodyType.Text, escapeXmlText(patch.bodyText))
        }
        if (patch.inReplyToMessageId) {
          msg.InReplyTo = escapeXmlText(patch.inReplyToMessageId)
        }
        if (patch.referencesHeader) {
          msg.References = escapeXmlText(patch.referencesHeader)
        }
        if (patch.importance !== undefined) {
          applyEwsImportance(msg, patch.importance)
        }
        if (patch.categories !== undefined) {
          applyEwsCategories(msg, patch.categories)
        }
        if (Array.isArray(patch.removeAttachmentIds) && patch.removeAttachmentIds.length > 0) {
          const items = msg?.Attachments?.Items ?? []
          for (const attId of patch.removeAttachmentIds) {
            const targetAtt = items.find((a) => String(a?.Id ?? '') === String(attId))
            if (!targetAtt) {
              throw new ExchangeError(ERROR_CODES.EMAIL_001, '草稿中不存在指定的附件', {
                draft_id: draftId,
                attachment_id: attId,
              })
            }
            msg.Attachments.Remove(targetAtt)
          }
        }
        for (const att of patch.addAttachments ?? []) {
          msg.Attachments.AddFileAttachment(escapeXmlText(att.name), att.base64Content)
        }
        await msg.Update(ews.ConflictResolutionMode.AlwaysOverwrite)
        return {
          draftId: String(msg.Id?.UniqueId ?? draftId),
          savedTime: new Date().toISOString(),
        }
      }, signal)
    },

    async deleteDraft(draftId, signal) {
      return run(async () => {
        const msg = await ews.EmailMessage.Bind(service, new ews.ItemId(draftId))
        if (!msg.IsDraft) {
          throw new ExchangeError(ERROR_CODES.PERM_001, '只能删除草稿邮件', { draft_id: draftId })
        }
        await msg.Delete(ews.DeleteMode.MoveToDeletedItems)
        return { deleted: true }
      }, signal)
    },

    async moveItem(emailId, targetFolderId, signal) {
      return run(async () => {
        const msg = await ews.EmailMessage.Bind(service, new ews.ItemId(emailId))
        await msg.Move(new ews.FolderId(targetFolderId))
        return { moved: true }
      }, signal)
    },

    async markItem(emailId, { isRead, isFlagged, categories, importance }, signal) {
      return run(async () => {
        const msg = await ews.EmailMessage.Bind(service, new ews.ItemId(emailId))
        if (typeof isRead === 'boolean') {
          msg.IsRead = isRead
        }
        if (typeof isFlagged === 'boolean') {
          const flag = safeProp(() => msg.Flag, null) ?? new ews.Flag()
          flag.FlagStatus = isFlagged ? ews.ItemFlagStatus.Flagged : ews.ItemFlagStatus.NotFlagged
          msg.Flag = flag
        }
        if (importance !== undefined) {
          applyEwsImportance(msg, importance)
        }
        if (categories !== undefined) {
          applyEwsCategories(msg, categories)
        }
        await msg.Update(ews.ConflictResolutionMode.AlwaysOverwrite)
        return { updated: true }
      }, signal)
    },

    async deleteItem(emailId, signal) {
      return run(async () => {
        const msg = await ews.EmailMessage.Bind(service, new ews.ItemId(emailId))
        // Recoverable delete ONLY: MoveToDeletedItems. Never HardDelete.
        await msg.Delete(ews.DeleteMode.MoveToDeletedItems)
        return { deleted: true }
      }, signal)
    },

    async getRootFolderId(signal) {
      return run(async () => {
        const propSet = new ews.PropertySet(ews.BasePropertySet.IdOnly)
        const rootFolder = await ews.Folder.Bind(service, ews.WellKnownFolderName.MsgFolderRoot, propSet)
        return String(rootFolder?.Id?.UniqueId ?? '')
      }, signal)
    },

    async syncFolderHierarchy(syncState, signal) {
      return run(async () => {
        const propSet = new ews.PropertySet(ews.BasePropertySet.IdOnly, [
          ews.FolderSchema.DisplayName,
          ews.FolderSchema.ParentFolderId,
          ews.FolderSchema.FolderClass,
          ews.FolderSchema.UnreadCount,
          ews.FolderSchema.TotalCount,
        ])
        const changes = await service.SyncFolderHierarchy(propSet, syncState || null)
        const list = []
        for (const change of changes?.GetEnumerator?.() ?? []) {
          const changeType = change?.ChangeType
          if (changeType === ews.ChangeType.Delete) {
            const id = String(
              safeProp(() => change.FolderId?.UniqueId, '') || safeProp(() => change.Id?.UniqueId, ''),
            )
            if (id) list.push({ type: 'delete', id })
            continue
          }
          const folder = change?.Folder
          const id = String(
            safeProp(() => folder?.Id?.UniqueId, '') || safeProp(() => change?.Id?.UniqueId, ''),
          )
          if (!id) continue
          list.push({
            type: changeType === ews.ChangeType.Create ? 'create' : 'update',
            folder: {
              id,
              parentId: String(safeProp(() => folder?.ParentFolderId?.UniqueId, '')),
              name: String(safeProp(() => folder?.DisplayName, '')),
              folderClass: String(safeProp(() => folder?.FolderClass, '')),
              unreadCount: Number(safeProp(() => folder?.UnreadCount, 0)) || 0,
              totalCount: Number(safeProp(() => folder?.TotalCount, 0)) || 0,
            },
          })
        }
        return {
          changes: list,
          syncState: changes?.SyncState ? String(changes.SyncState) : null,
          moreChangesAvailable: Boolean(changes?.MoreChangesAvailable),
        }
      }, signal)
    },

    async syncFolderItems(folderId, syncState, signal) {
      return run(async () => {
        const propSet = new ews.PropertySet(ews.BasePropertySet.IdOnly)
        const changes = await service.SyncFolderItems(
          new ews.FolderId(String(folderId)),
          propSet,
          null,
          512,
          ews.SyncFolderItemsScope.NormalItems,
          syncState || null,
        )
        const list = []
        for (const change of changes?.GetEnumerator?.() ?? []) {
          const changeType = change?.ChangeType
          if (changeType === ews.ChangeType.Delete) {
            const id = String(
              safeProp(() => change.ItemId?.UniqueId, '') || safeProp(() => change.Id?.UniqueId, ''),
            )
            if (id) list.push({ type: 'delete', id })
          } else if (changeType === ews.ChangeType.ReadFlagChange) {
            const id = String(
              safeProp(() => change.ItemId?.UniqueId, '') || safeProp(() => change.Id?.UniqueId, ''),
            )
            if (id) {
              list.push({
                type: 'readFlag',
                id,
                isRead: Boolean(safeProp(() => change.IsRead, false)),
              })
            }
          } else {
            const id = String(
              safeProp(() => change?.Item?.Id?.UniqueId, '') || safeProp(() => change?.ItemId?.UniqueId, ''),
            )
            if (id) list.push({ type: changeType === ews.ChangeType.Create ? 'create' : 'update', id })
          }
        }
        return {
          changes: list,
          syncState: changes?.SyncState ? String(changes.SyncState) : null,
          moreChangesAvailable: Boolean(changes?.MoreChangesAvailable),
        }
      }, signal)
    },

    async getItemsDetails(itemIds, signal) {
      return run(async () => {
        const clean = Array.from(new Set((Array.isArray(itemIds) ? itemIds : [])
          .map((id) => String(id ?? '').trim())
          .filter(Boolean)))
        if (clean.length === 0) return []
        const propSet = buildDetailPropertySet()
        const out = []
        const batchSize = 25
        for (let index = 0; index < clean.length; index += batchSize) {
          throwIfAborted(signal)
          const batch = clean.slice(index, index + batchSize).map((id) => new ews.ItemId(id))
          const responses = await service.BindToItems(batch, propSet)
          for (const response of responses?.GetEnumerator?.() ?? []) {
            if (response?.Result === ews.ServiceResult.Error) continue
            const item = response?.Item
            if (!item) continue
            const detail = mapRawItemDetail(item)
            if (detail.id) out.push(detail)
          }
        }
        return out
      }, signal)
    },
  }
}
