import { createHash } from 'node:crypto'

const FOLDER_ID_RE = /^ol:f:v1:(\d+):(\d+)$/
const MESSAGE_ID_RE = /^ol:m:v1:(\d+):(\d+):(\d+)(?::([0-9a-f]{16}))?$/
const ATTACHMENT_ID_RE = /^att:(\d+):([0-9a-f]{12})$/
const CONV_ID_PREFIX = 'ol:c:v1:'
const THREAD_PREFIX_RE = /^(?:(?:re|fw|fwd|回复|答复|转发)\s*[:：]\s*)+/i

function parseNonNegativeSafeInt(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    const n = Number(raw)
    return Number.isSafeInteger(n) && n >= 0 ? n : null
  }
  return null
}

export function hashExchangeId(exchangeId) {
  const clean = typeof exchangeId === 'string' ? exchangeId.trim() : ''
  if (!clean) return ''
  return createHash('sha256').update(clean).digest('hex').slice(0, 16)
}

export function encodeFolderId(accountId, folderLocalId) {
  const acc = parseNonNegativeSafeInt(accountId)
  const fld = parseNonNegativeSafeInt(folderLocalId)
  if (acc === null || fld === null) {
    throw new TypeError('Invalid accountId or folderLocalId')
  }
  return `ol:f:v1:${acc}:${fld}`
}

export function parseFolderId(raw) {
  if (typeof raw !== 'string') return null
  const match = raw.trim().match(FOLDER_ID_RE)
  if (!match) return null
  const accountId = parseNonNegativeSafeInt(match[1])
  const folderLocalId = parseNonNegativeSafeInt(match[2])
  if (accountId === null || folderLocalId === null) return null
  return { accountId, folderLocalId }
}

export function encodeMessageId({ accountId, folderLocalId, messageLocalId, exchangeId = '', exchangeIdHash = '' } = {}) {
  const acc = parseNonNegativeSafeInt(accountId)
  const fld = parseNonNegativeSafeInt(folderLocalId)
  const msg = parseNonNegativeSafeInt(messageLocalId)
  if (acc === null || fld === null || msg === null) {
    throw new TypeError('Invalid accountId, folderLocalId, or messageLocalId')
  }
  const cleanHash = typeof exchangeIdHash === 'string' && /^[0-9a-f]{16}$/.test(exchangeIdHash)
    ? exchangeIdHash
    : hashExchangeId(exchangeId)
  return cleanHash
    ? `ol:m:v1:${acc}:${fld}:${msg}:${cleanHash}`
    : `ol:m:v1:${acc}:${fld}:${msg}`
}

export function parseMessageId(raw) {
  if (typeof raw !== 'string') return null
  const match = raw.trim().match(MESSAGE_ID_RE)
  if (!match) return null
  const accountId = parseNonNegativeSafeInt(match[1])
  const folderLocalId = parseNonNegativeSafeInt(match[2])
  const messageLocalId = parseNonNegativeSafeInt(match[3])
  if (accountId === null || folderLocalId === null || messageLocalId === null) return null
  return {
    accountId,
    folderLocalId,
    messageLocalId,
    exchangeIdHash: match[4] ?? '',
  }
}

export function encodeConversationId({
  accountId,
  cid = null,
  tid = null,
  guid = '',
  tidx = '',
  mid = '',
  refs = [],
  subj = '',
} = {}) {
  const acc = parseNonNegativeSafeInt(accountId)
  if (acc === null) {
    throw new TypeError('Invalid accountId for conversationId')
  }
  const payload = { a: acc }
  const cleanCid = parseNonNegativeSafeInt(cid)
  const cleanTid = parseNonNegativeSafeInt(tid)
  if (cleanCid !== null && cleanCid > 0) payload.cid = cleanCid
  if (cleanTid !== null && cleanTid > 0) payload.tid = cleanTid
  if (typeof guid === 'string' && guid.trim()) payload.guid = guid.trim().slice(0, 128)
  if (typeof tidx === 'string' && tidx.trim()) payload.tidx = tidx.trim().slice(0, 40)
  if (typeof mid === 'string' && mid.trim()) payload.mid = mid.trim().slice(0, 256)
  if (Array.isArray(refs) && refs.length > 0) {
    const cleanRefs = []
    const seen = new Set()
    for (const ref of refs) {
      const s = typeof ref === 'string' ? ref.trim() : ''
      if (s && !seen.has(s)) {
        seen.add(s)
        cleanRefs.push(s.slice(0, 256))
      }
      if (cleanRefs.length >= 6) break
    }
    if (cleanRefs.length > 0) payload.refs = cleanRefs
  }
  if (typeof subj === 'string' && subj.trim()) {
    payload.subj = normalizeThreadSubject(subj).slice(0, 120)
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${CONV_ID_PREFIX}${encoded}`
}

export function parseConversationId(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith(CONV_ID_PREFIX)) return null
  const b64 = trimmed.slice(CONV_ID_PREFIX.length)
  if (!b64 || b64.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(b64)) return null
  let parsed
  try {
    parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const accountId = parseNonNegativeSafeInt(parsed.a)
  if (accountId === null) return null
  return {
    accountId,
    cid: parseNonNegativeSafeInt(parsed.cid),
    tid: parseNonNegativeSafeInt(parsed.tid),
    guid: typeof parsed.guid === 'string' ? parsed.guid.trim() : '',
    tidx: typeof parsed.tidx === 'string' ? parsed.tidx.trim() : '',
    mid: typeof parsed.mid === 'string' ? parsed.mid.trim() : '',
    refs: Array.isArray(parsed.refs) ? parsed.refs.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [],
    subj: typeof parsed.subj === 'string' ? parsed.subj.trim() : '',
  }
}

export function computeAttachmentFingerprint(name = '', contentType = '', fileSize = 0) {
  const safeSize = Number.isFinite(Number(fileSize)) && Number(fileSize) >= 0 ? Math.trunc(Number(fileSize)) : 0
  const seed = `${String(name ?? '')}|${String(contentType ?? '')}|${safeSize}`
  return createHash('sha256').update(seed).digest('hex').slice(0, 12)
}

export function encodeAttachmentId(index, name = '', contentType = '', fileSize = 0) {
  const idx = parseNonNegativeSafeInt(index)
  if (idx === null) {
    throw new TypeError('Invalid attachment index')
  }
  return `att:${idx}:${computeAttachmentFingerprint(name, contentType, fileSize)}`
}

export function parseAttachmentId(raw) {
  if (typeof raw !== 'string') return null
  const match = raw.trim().match(ATTACHMENT_ID_RE)
  if (!match) return null
  const index = parseNonNegativeSafeInt(match[1])
  if (index === null) return null
  return {
    index,
    fingerprint: match[2],
  }
}

export function parseEmailAddressInput(raw) {
  const cleaned = String(raw ?? '').trim()
  const match = cleaned.match(/^"?([^"<>]*?)"?\s*<\s*([^<>\s]+)\s*>$/)
  if (match) {
    const displayName = match[1].trim()
    const address = match[2].trim()
    return displayName ? { name: displayName, address } : { address }
  }
  return { address: cleaned }
}

export function parseRfcHeaders(rawHeaders) {
  if (typeof rawHeaders !== 'string' || !rawHeaders.trim()) {
    return {
      messageId: '',
      references: [],
      threadIndexRoot: '',
      threadTopic: '',
    }
  }
  // Unfold RFC 5322 continuation lines
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, ' ')
  const lines = unfolded.split(/\r?\n/)

  let messageId = ''
  let threadIndexRoot = ''
  let threadTopic = ''
  const references = []
  const refSeen = new Set()

  const addRefTokens = (val) => {
    const tokens = val.match(/<[^>]+>/g) ?? val.split(/\s+/).filter(Boolean)
    for (const tok of tokens) {
      const clean = tok.trim()
      if (clean && !refSeen.has(clean)) {
        refSeen.add(clean)
        references.push(clean)
      }
    }
  }

  let inReplyToVal = ''
  for (const line of lines) {
    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const name = line.slice(0, colonIdx).trim().toLowerCase()
    const value = line.slice(colonIdx + 1).trim()
    if (!value) continue

    if (name === 'message-id' && !messageId) {
      const bracketMatch = value.match(/<[^>]+>/)
      messageId = bracketMatch ? bracketMatch[0].trim() : value
    } else if (name === 'references') {
      addRefTokens(value)
    } else if (name === 'in-reply-to') {
      inReplyToVal = inReplyToVal ? `${inReplyToVal} ${value}` : value
    } else if (name === 'thread-index' && !threadIndexRoot) {
      const compact = value.replace(/\s+/g, '')
      if (compact.length >= 28) {
        threadIndexRoot = compact.slice(0, 30)
      }
    } else if (name === 'thread-topic' && !threadTopic) {
      threadTopic = value
    }
  }

  if (inReplyToVal) {
    addRefTokens(inReplyToVal)
  }

  return {
    messageId,
    references,
    threadIndexRoot,
    threadTopic,
  }
}

export function normalizeThreadSubject(subject) {
  if (typeof subject !== 'string') return ''
  return subject
    .trim()
    .replace(THREAD_PREFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function escapeHtmlText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function plainTextToHtml(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
  return `<div>${escapeHtmlText(normalized).replace(/\n/g, '<br/>')}</div>`
}

export function prependReplyHtml(prefixHtml, existingHtml) {
  const prefix = String(prefixHtml ?? '')
  const existing = String(existingHtml ?? '')
  if (!existing.trim()) return prefix
  const bodyTagMatch = existing.match(/<body\b[^>]*>/i)
  if (bodyTagMatch && bodyTagMatch.index !== undefined) {
    const insertAt = bodyTagMatch.index + bodyTagMatch[0].length
    return `${existing.slice(0, insertAt)}${prefix}<br/>${existing.slice(insertAt)}`
  }
  return `${prefix}<br/>${existing}`
}
