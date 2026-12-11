import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, mkdtemp, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ERROR_CODES, ExchangeError, isAbortError, throwIfAborted } from '../errors.js'
import { assertFolderAllowed } from '../security/permissions.js'
import { sanitizeAttachmentName } from './attachment.js'
import { fetchMailFolders, folderMapById } from './folders.js'

const DEFAULT_MAX_EMAIL_EXPORT_BYTES = 50 * 1024 * 1024 // 50 MiB
const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024 // 25 MiB
const MAX_SLUG_UTF8_BYTES = 200
const MAX_ATT_STEM_UTF8_BYTES = 180
const MAX_COLLISION_ATTEMPTS = 10000

const CONTROL_CHARS_RE = /[\x01-\x1f\x7f]/g
const ILLEGAL_FILENAME_CHARS_RE = /[<>:"/\\|?*]/g
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

function truncateCodePoints(str, maxLen) {
  if (!Number.isFinite(maxLen) || maxLen <= 0) return ''
  const chars = Array.from(str)
  if (chars.length <= maxLen) return str
  return chars.slice(0, maxLen).join('')
}

function truncateUtf8Bytes(str, maxBytes) {
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str
  let out = ''
  let bytes = 0
  for (const ch of str) {
    const chBytes = Buffer.byteLength(ch, 'utf8')
    if (bytes + chBytes > maxBytes) break
    out += ch
    bytes += chBytes
  }
  return out
}

function normalizeSegmentChars(raw) {
  return raw
    .replace(/\0/g, '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(ILLEGAL_FILENAME_CHARS_RE, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
}

/**
 * Sanitize a single filename or folder segment for cross-platform safety (POSIX + Windows).
 */
export function sanitizeFilenameSegment(raw, fallback = 'untitled', maxLen = 80) {
  const limit = Number.isFinite(Number(maxLen)) && Number(maxLen) >= 1
    ? Math.trunc(Number(maxLen))
    : 80
  const rawFallback = typeof fallback === 'string' && fallback.trim() ? fallback.trim() : 'untitled'
  const cleanFallback = truncateCodePoints(normalizeSegmentChars(rawFallback), limit) || 'untitled'

  if (typeof raw !== 'string') {
    return cleanFallback
  }

  let s = normalizeSegmentChars(raw)
  if (!s || /^[_.\s]+$/.test(s)) {
    return cleanFallback
  }

  if (WINDOWS_RESERVED_RE.test(s)) {
    s = `_${s}`
  }

  s = truncateCodePoints(s, limit).replace(/[.\s]+$/g, '')
  if (!s || /^[_.\s]+$/.test(s)) {
    return cleanFallback
  }

  if (WINDOWS_RESERVED_RE.test(s)) {
    s = truncateCodePoints(`_${s}`, limit).replace(/[.\s]+$/g, '')
  }

  return s || cleanFallback
}

/**
 * Split and sanitize an Exchange folder path into safe relative path segments.
 */
export function sanitizeFolderSegments(folderPath) {
  if (typeof folderPath !== 'string' || !folderPath.trim()) {
    return []
  }
  const rawSegments = folderPath.replace(/\\/g, '/').split('/')
  const out = []
  for (const rawSeg of rawSegments) {
    const trimmed = rawSeg.trim()
    if (!trimmed || trimmed === '.' || trimmed === '..') {
      continue
    }
    const clean = sanitizeFilenameSegment(trimmed, 'folder', 80)
    const byteSafe = truncateUtf8Bytes(clean, MAX_SLUG_UTF8_BYTES).replace(/[.\s]+$/g, '')
    out.push(byteSafe || 'folder')
  }
  return out
}

function formatUtcDatePrefix(receivedTime) {
  if (receivedTime === undefined || receivedTime === null || receivedTime === '') {
    return 'undated'
  }
  const parsed = receivedTime instanceof Date ? receivedTime : new Date(receivedTime)
  if (Number.isNaN(parsed.getTime())) {
    return 'undated'
  }
  return parsed.toISOString().slice(0, 10)
}

/**
 * Build a readable, collision-safe `.eml` filename from email metadata.
 */
export function buildReadableEmlFilename({ subject, receivedTime, hashSeed, includeHash = false } = {}) {
  const datePrefix = formatUtcDatePrefix(receivedTime)
  const sanitized = sanitizeFilenameSegment(subject, 'untitled', 80)
  const byteSafeSlug = truncateUtf8Bytes(sanitized, MAX_SLUG_UTF8_BYTES).replace(/[.\s]+$/g, '') || 'untitled'

  if (includeHash === true) {
    const shortHash = createHash('sha256')
      .update(String(hashSeed ?? ''))
      .digest('hex')
      .slice(0, 8)
    return `${datePrefix}_${byteSafeSlug}_${shortHash}.eml`
  }
  return `${datePrefix}_${byteSafeSlug}.eml`
}

/**
 * Atomically write a Buffer to disk with owner-only `0600` file permissions.
 */
export async function writeBufferAtomic0600(filePath, buffer) {
  const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? '')
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })

  const tmpPath = join(dir, `.dsh-tmp-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(tmpPath, payload, { mode: 0o600 })
    await chmod(tmpPath, 0o600)
    await rename(tmpPath, filePath)
    await chmod(filePath, 0o600)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

function expandHomePath(rawPath) {
  if (rawPath === '~') return homedir()
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(homedir(), rawPath.slice(2))
  }
  return rawPath
}

async function resolveEmlSavePath(savePath, defaultFileName) {
  if (savePath === undefined || savePath === null || (typeof savePath === 'string' && !savePath.trim())) {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-exchange-eml-'))
    return { filePath: join(dir, defaultFileName), createdTempDir: dir }
  }

  const trimmed = savePath.trim()
  const hasTrailingSlash = trimmed.endsWith('/') || trimmed.endsWith('\\')
  const resolved = resolve(expandHomePath(trimmed))

  if (hasTrailingSlash) {
    return { filePath: join(resolved, defaultFileName), createdTempDir: null }
  }

  try {
    const info = await stat(resolved)
    if (info.isDirectory()) {
      return { filePath: join(resolved, defaultFileName), createdTempDir: null }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }

  return { filePath: resolved, createdTempDir: null }
}

function sanitizeAttachmentOutputName(rawName, attachmentId) {
  const base = sanitizeAttachmentName(rawName, attachmentId)
  const trimmedTrailing = base.replace(/[.\s]+$/g, '')
  const fallback = sanitizeAttachmentName('', attachmentId)
  if (!trimmedTrailing) {
    return fallback
  }

  const rawExt = extname(trimmedTrailing)
  const cleanExt = rawExt
    ? `.${rawExt
      .slice(1)
      .replace(/\0/g, '')
      .replace(CONTROL_CHARS_RE, '')
      .replace(ILLEGAL_FILENAME_CHARS_RE, '_')
      .replace(/[.\s]+$/g, '')}`
    : ''
  const validExt = cleanExt.length > 1 && cleanExt.length <= 32 ? cleanExt : ''
  const rawStem = rawExt ? trimmedTrailing.slice(0, -rawExt.length) : trimmedTrailing
  const cleanStem = sanitizeFilenameSegment(rawStem, fallback, 180)
  const byteSafeStem = truncateUtf8Bytes(cleanStem, MAX_ATT_STEM_UTF8_BYTES).replace(/[.\s]+$/g, '') || fallback

  // Re-check combined stem + ext against Windows reserved names (e.g. NUL + .txt)
  const candidate = `${byteSafeStem}${validExt}`
  if (WINDOWS_RESERVED_RE.test(candidate)) {
    return `_${candidate}`
  }
  return candidate
}

async function allocateUniqueFilePath(targetDir, desiredName, usedLowerNames) {
  const ext = extname(desiredName)
  const stem = ext ? desiredName.slice(0, -ext.length) : desiredName

  for (let counter = 1; counter <= MAX_COLLISION_ATTEMPTS; counter += 1) {
    const candidateName = counter === 1 ? desiredName : `${stem} (${counter})${ext}`
    const lowerKey = candidateName.toLowerCase()
    if (usedLowerNames.has(lowerKey)) {
      continue
    }
    const candidatePath = join(targetDir, candidateName)
    try {
      await stat(candidatePath)
    } catch (err) {
      if (err?.code === 'ENOENT') {
        usedLowerNames.add(lowerKey)
        return { filePath: candidatePath, fileName: candidateName }
      }
      throw err
    }
  }

  const uniqueName = `${stem} (${randomBytes(4).toString('hex')})${ext}`
  usedLowerNames.add(uniqueName.toLowerCase())
  return { filePath: join(targetDir, uniqueName), fileName: uniqueName }
}

function resolveByteLimit(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/**
 * Export an Exchange email in its original RFC 822 `.eml` format (with optional non-inline attachments).
 */
export async function exportEmailMime({ ewsClient, state, limits, args = {}, signal }) {
  throwIfAborted(signal)
  const safeArgs = args && typeof args === 'object' ? args : {}

  if (typeof safeArgs.email_id !== 'string' || !safeArgs.email_id.trim()) {
    throw new ToolArgsError(['email_id 参数必填且不能为空'])
  }
  if (safeArgs.save_path !== undefined && safeArgs.save_path !== null) {
    if (typeof safeArgs.save_path !== 'string') {
      throw new ToolArgsError(['save_path 必须为字符串'])
    }
    if (safeArgs.save_path.includes('\0')) {
      throw new ToolArgsError(['save_path 包含非法字符'])
    }
  }
  if (state?.access?.emergencyLock === true) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权导出邮件', {
      reason: 'emergency_lock',
    })
  }

  const emailId = safeArgs.email_id.trim()
  const maxEmailExportBytes = resolveByteLimit(limits?.maxEmailExportBytes, DEFAULT_MAX_EMAIL_EXPORT_BYTES)
  const maxAttachmentBytes = resolveByteLimit(limits?.maxAttachmentBytes, DEFAULT_MAX_ATTACHMENT_BYTES)

  const [meta, folders] = await Promise.all([
    ewsClient.getItemExportMeta(emailId, signal),
    fetchMailFolders(ewsClient, signal),
  ])

  const folderEntry = folderMapById(folders).get(String(meta.parentFolderId ?? ''))
  if (!folderEntry) {
    throw new ExchangeError(ERROR_CODES.PERM_001, '无法确认邮件所在文件夹，已拒绝导出邮件', {
      email_id: emailId,
    })
  }
  assertFolderAllowed(folderEntry.path, state.access)

  const declaredSize = Number(meta.size ?? 0)
  if (Number.isFinite(declaredSize) && declaredSize > maxEmailExportBytes) {
    throw new ExchangeError(
      ERROR_CODES.ATT_001,
      `邮件大小 (${declaredSize} 字节) 超过导出上限 (${maxEmailExportBytes} 字节)`,
      { email_id: emailId, size: declaredSize, limit_bytes: maxEmailExportBytes },
    )
  }

  throwIfAborted(signal)
  const mimeRes = await ewsClient.getItemMime(emailId, signal)
  const mimeBuffer = Buffer.isBuffer(mimeRes?.mimeBuffer)
    ? mimeRes.mimeBuffer
    : Buffer.from(mimeRes?.mimeBuffer ?? '')

  if (mimeBuffer.byteLength === 0) {
    throw new ExchangeError(ERROR_CODES.EMAIL_001, '邮件不包含可导出的原始 MIME 内容', {
      email_id: emailId,
    })
  }
  if (mimeBuffer.byteLength > maxEmailExportBytes) {
    throw new ExchangeError(
      ERROR_CODES.ATT_001,
      `邮件实际大小 (${mimeBuffer.byteLength} 字节) 超过导出上限 (${maxEmailExportBytes} 字节)`,
      { email_id: emailId, size: mimeBuffer.byteLength, limit_bytes: maxEmailExportBytes },
    )
  }

  const subject = String(mimeRes?.subject || meta.subject || '')
  const receivedTime = mimeRes?.receivedTime || meta.receivedTime
  const defaultFileName = buildReadableEmlFilename({
    subject,
    receivedTime,
    hashSeed: mimeRes?.internetMessageId || meta.internetMessageId || emailId,
    includeHash: false,
  })

  throwIfAborted(signal)
  const { filePath: emlFilePath, createdTempDir } = await resolveEmlSavePath(safeArgs.save_path, defaultFileName)
  try {
    await writeBufferAtomic0600(emlFilePath, mimeBuffer)
  } catch (err) {
    if (createdTempDir) {
      await rm(createdTempDir, { recursive: true, force: true }).catch(() => {})
    }
    throw err
  }

  const result = {
    file_path: emlFilePath,
    file_name: basename(emlFilePath),
    size: mimeBuffer.byteLength,
    subject,
    folder: folderEntry.path,
    content_type: 'message/rfc822',
  }

  if (safeArgs.include_attachments !== true) {
    return result
  }

  const attachments = []
  const skippedAttachments = []
  const targetDir = dirname(emlFilePath)
  const usedLowerNames = new Set([result.file_name.toLowerCase()])

  for (const att of meta.attachments ?? []) {
    if (att?.is_inline) {
      continue
    }
    throwIfAborted(signal)

    const attId = String(att?.id ?? '')
    const attRawName = String(att?.name ?? '')

    try {
      const attDeclaredSize = Number(att?.size ?? 0)
      if (Number.isFinite(attDeclaredSize) && attDeclaredSize > maxAttachmentBytes) {
        throw new ExchangeError(
          ERROR_CODES.ATT_001,
          `附件大小 (${attDeclaredSize} 字节) 超过上限 (${maxAttachmentBytes} 字节)`,
          { attachment_id: attId, size: attDeclaredSize, limit_bytes: maxAttachmentBytes },
        )
      }

      const downloaded = await ewsClient.downloadAttachment(emailId, attId, signal)
      const attBuffer = Buffer.isBuffer(downloaded?.buffer)
        ? downloaded.buffer
        : Buffer.from(downloaded?.buffer ?? '')

      if (attBuffer.byteLength > maxAttachmentBytes) {
        throw new ExchangeError(
          ERROR_CODES.ATT_001,
          `附件实际大小 (${attBuffer.byteLength} 字节) 超过上限 (${maxAttachmentBytes} 字节)`,
          { attachment_id: attId, size: attBuffer.byteLength, limit_bytes: maxAttachmentBytes },
        )
      }

      throwIfAborted(signal)
      const safeName = sanitizeAttachmentOutputName(downloaded?.name || attRawName, attId)
      const { filePath: attFilePath, fileName: attFileName } = await allocateUniqueFilePath(
        targetDir,
        safeName,
        usedLowerNames,
      )
      await writeBufferAtomic0600(attFilePath, attBuffer)

      attachments.push({
        attachment_id: String(downloaded?.id || attId),
        file_path: attFilePath,
        file_name: attFileName,
        size: attBuffer.byteLength,
      })
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        throw err
      }
      if (err instanceof ExchangeError) {
        if (err.code === ERROR_CODES.AUTH_001 || err.code === ERROR_CODES.PERM_001) {
          throw err
        }
        skippedAttachments.push({
          attachment_id: attId,
          name: attRawName,
          code: String(err.code),
          reason: String(err.message),
        })
        continue
      }
      throw err
    }
  }

  result.attachments = attachments
  result.skipped_attachments = skippedAttachments
  return result
}
