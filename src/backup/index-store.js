import { access, appendFile, chmod, mkdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ERROR_CODES, ExchangeError } from '../errors.js'
import { validateBackupDir } from '../state.js'

export const BACKUP_INDEX_FILENAME = '.mail-assistant-backup-index.jsonl'

const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:/

export function normalizeInternetMessageId(raw) {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

function normalizeEmailId(raw) {
  return typeof raw === 'string' ? raw.trim() : ''
}

function isEscapingRelativePath(rel) {
  return (
    !rel ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith('../') ||
    rel.startsWith('..\\') ||
    isAbsolute(rel)
  )
}

export function resolveContainedBackupPath(rootDir, rawRelativePath) {
  if (typeof rawRelativePath !== 'string') return null
  const trimmed = rawRelativePath.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    WINDOWS_DRIVE_PREFIX_RE.test(trimmed) ||
    isAbsolute(trimmed)
  ) {
    return null
  }
  const segments = trimmed.replace(/\\/g, '/').split('/')
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null
  }
  const resolvedPath = resolve(rootDir, ...segments)
  const rel = relative(rootDir, resolvedPath)
  if (isEscapingRelativePath(rel)) {
    return null
  }
  return {
    resolvedPath,
    normalizedRelativePath: segments.join('/'),
  }
}

function buildIndexRecord(raw, normalizedRelativePath, fallbackBackedUpAt = '') {
  const emailId = normalizeEmailId(raw?.emailId)
  const internetMessageId = normalizeInternetMessageId(raw?.internetMessageId)
  if (!emailId && !internetMessageId) {
    return null
  }
  return {
    emailId,
    internetMessageId,
    relativePath: normalizedRelativePath,
    size: Number.isFinite(Number(raw?.size)) ? Math.max(0, Math.trunc(Number(raw.size))) : 0,
    receivedTime: typeof raw?.receivedTime === 'string' ? raw.receivedTime : '',
    backedUpAt: typeof raw?.backedUpAt === 'string' && raw.backedUpAt
      ? raw.backedUpAt
      : fallbackBackedUpAt,
  }
}

export async function loadBackupIndex(backupDir) {
  const rootDir = validateBackupDir(backupDir)
  const indexPath = join(rootDir, BACKUP_INDEX_FILENAME)
  const byEmailId = new Map()
  const byMessageId = new Map()

  let raw = ''
  try {
    raw = await readFile(indexPath, 'utf8')
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw err
    }
  }

  let needsLeadingNewline = Boolean(raw && !raw.endsWith('\n'))

  if (raw) {
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let parsed
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        // Gracefully skip corrupt or truncated JSONL lines.
        continue
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue
      }
      const contained = resolveContainedBackupPath(rootDir, parsed.relativePath)
      if (!contained) {
        continue
      }
      const record = buildIndexRecord(parsed, contained.normalizedRelativePath)
      if (!record) {
        continue
      }
      if (record.emailId) byEmailId.set(record.emailId, record)
      if (record.internetMessageId) byMessageId.set(record.internetMessageId, record)
    }
  }

  let writeChain = Promise.resolve()

  async function verifyEntryExists(entry) {
    const contained = resolveContainedBackupPath(rootDir, entry?.relativePath)
    if (!contained) return false
    try {
      await access(contained.resolvedPath)
      const [realRoot, realTarget] = await Promise.all([
        realpath(rootDir),
        realpath(contained.resolvedPath),
      ])
      const realRel = relative(realRoot, realTarget)
      return !isEscapingRelativePath(realRel)
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        return false
      }
      throw err
    }
  }

  return {
    byEmailId,
    byMessageId,

    async hasBackedUpFile(emailId, internetMessageId) {
      const normEmailId = normalizeEmailId(emailId)
      const normMessageId = normalizeInternetMessageId(internetMessageId)
      const candidates = []

      if (normEmailId && byEmailId.has(normEmailId)) {
        candidates.push(byEmailId.get(normEmailId))
      }
      if (normMessageId && byMessageId.has(normMessageId)) {
        const msgEntry = byMessageId.get(normMessageId)
        if (!candidates.includes(msgEntry)) {
          candidates.push(msgEntry)
        }
      }

      for (const candidate of candidates) {
        if (await verifyEntryExists(candidate)) {
          return true
        }
      }
      return false
    },

    async append(entry) {
      const contained = resolveContainedBackupPath(rootDir, entry?.relativePath)
      if (!contained) {
        throw new ExchangeError(ERROR_CODES.NET_001, '备份索引路径非法，已拒绝写入', {
          relativePath: String(entry?.relativePath ?? ''),
        })
      }
      const record = buildIndexRecord(entry, contained.normalizedRelativePath, new Date().toISOString())
      if (!record) {
        throw new ExchangeError(ERROR_CODES.EMAIL_001, '备份索引条目缺少 emailId 和 internetMessageId')
      }

      const op = writeChain.then(async () => {
        await mkdir(rootDir, { recursive: true, mode: 0o700 })
        const prefix = needsLeadingNewline ? '\n' : ''
        await appendFile(indexPath, `${prefix}${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
        needsLeadingNewline = false
        await chmod(indexPath, 0o600).catch(() => {})
        if (record.emailId) byEmailId.set(record.emailId, record)
        if (record.internetMessageId) byMessageId.set(record.internetMessageId, record)
      })
      writeChain = op.catch(() => {})
      return op
    },
  }
}
