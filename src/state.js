import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { ERROR_CODES, ExchangeError } from './errors.js'

export const STATE_VERSION = '1.1.0'
export const CREDENTIAL_SCOPE = 'dsh-exchange'
export const CREDENTIAL_ID = 'account'
export const CREDENTIAL_KEY = credentialKey(CREDENTIAL_SCOPE, CREDENTIAL_ID)

export const MAIL_SOURCES = Object.freeze({
  EWS: 'ews',
  OUTLOOK_LOCAL: 'outlook-local',
  OUTLOOK_NEW: 'outlook-new',
})

const VALID_MAIL_SOURCES = new Set(Object.values(MAIL_SOURCES))

export function isOutlookSource(source) {
  return source === MAIL_SOURCES.OUTLOOK_LOCAL || source === MAIL_SOURCES.OUTLOOK_NEW
}
const VALID_BACKUP_RANGES = new Set(['all', '90d', '365d'])
const VALID_BACKUP_SCHEDULES = new Set(['off', 'every_6h', 'daily', 'weekly'])
const BACKUP_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const WINDOWS_DRIVE_ROOT_RE = /^[A-Za-z]:[\\/]*$/
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/
const BASIC_EMAIL_RE = /^[^\s@<>",;:\x00-\x1f\x7f]+@[^\s@<>",;:\x00-\x1f\x7f]+\.[^\s@<>",;:\x00-\x1f\x7f]+$/

export function validateMailSource(rawSource, { allowUndefined = true } = {}) {
  if (rawSource === undefined) {
    if (allowUndefined) return MAIL_SOURCES.EWS
    throw new ExchangeError(
      ERROR_CODES.NET_001,
      '缺少有效的邮箱读取来源配置，仅支持联网 Exchange (EWS)、旧版 Outlook（经典版，macOS）或新 Outlook（只读，macOS）',
      { source: '', reason: 'invalid_source' },
    )
  }
  if (typeof rawSource === 'string' && VALID_MAIL_SOURCES.has(rawSource)) {
    return rawSource
  }
  throw new ExchangeError(
    ERROR_CODES.NET_001,
    '无效的邮箱读取来源配置，仅支持联网 Exchange (EWS)、旧版 Outlook（经典版，macOS）或新 Outlook（只读，macOS）',
    {
      source: rawSource === null ? 'null' : String(rawSource).slice(0, 64),
      reason: 'invalid_source',
    },
  )
}

export function validateLocalEmail(rawEmail, { required = false, source = MAIL_SOURCES.OUTLOOK_LOCAL } = {}) {
  const label = source === MAIL_SOURCES.OUTLOOK_NEW ? '新 Outlook ' : '本地 Outlook '
  if (rawEmail === undefined || rawEmail === null) {
    if (!required) return ''
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      `${label}模式需要填写要精确匹配的 Exchange 邮箱地址（例如 user@company.com）`,
      { source, reason: 'missing_local_email' },
    )
  }
  if (typeof rawEmail !== 'string') {
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      `${label}邮箱地址格式无效，请输入完整的 Exchange 邮箱地址（例如 user@company.com）`,
      { source, reason: 'invalid_local_email' },
    )
  }
  if (CONTROL_CHARS_RE.test(rawEmail)) {
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      `${label}邮箱地址格式无效，请输入完整的 Exchange 邮箱地址（例如 user@company.com）`,
      { source, reason: 'invalid_local_email' },
    )
  }
  const trimmed = rawEmail.trim()
  if (!trimmed) {
    if (!required) return ''
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      `${label}模式需要填写要精确匹配的 Exchange 邮箱地址（例如 user@company.com）`,
      { source, reason: 'missing_local_email' },
    )
  }
  if (!BASIC_EMAIL_RE.test(trimmed)) {
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      `${label}邮箱地址格式无效，请输入完整的 Exchange 邮箱地址（例如 user@company.com）`,
      { source, reason: 'invalid_local_email' },
    )
  }
  const atIndex = trimmed.indexOf('@')
  const domainPart = trimmed.slice(atIndex + 1)
  if (
    atIndex <= 0 ||
    trimmed.indexOf('@', atIndex + 1) !== -1 ||
    domainPart.startsWith('.') ||
    domainPart.endsWith('.') ||
    domainPart.includes('..')
  ) {
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      `${label}邮箱地址格式无效，请输入完整的 Exchange 邮箱地址（例如 user@company.com）`,
      { source, reason: 'invalid_local_email' },
    )
  }
  return trimmed
}

export function getActiveAccountIdentity(account) {
  const acct = account && typeof account === 'object' ? account : {}
  const source = validateMailSource(acct.source, { allowUndefined: true })
  if (isOutlookSource(source)) {
    const localEmail = typeof acct.localEmail === 'string' ? acct.localEmail.trim() : ''
    return {
      source,
      userEmail: localEmail,
      userName: '',
    }
  }
  return {
    source,
    userEmail: typeof acct.email === 'string' ? acct.email.trim() : '',
    userName: typeof acct.username === 'string' ? acct.username.trim() : '',
  }
}

export function getAccountAccessKey(account) {
  const acct = account && typeof account === 'object' ? account : {}
  const source = validateMailSource(acct.source, { allowUndefined: true })
  if (isOutlookSource(source)) {
    const localEmail = typeof acct.localEmail === 'string' ? acct.localEmail.trim().toLowerCase() : ''
    return localEmail ? `${source}:${localEmail}` : ''
  }
  const serverUrl = typeof acct.serverUrl === 'string' ? acct.serverUrl.trim().toLowerCase() : ''
  const domain = typeof acct.domain === 'string' ? acct.domain.trim().toLowerCase() : ''
  const username = typeof acct.username === 'string' ? acct.username.trim().toLowerCase() : ''
  const email = typeof acct.email === 'string' ? acct.email.trim().toLowerCase() : ''
  const principal = username || email
  if (!serverUrl && !principal) return ''
  return `${MAIL_SOURCES.EWS}:${serverUrl}|${domain}|${principal}`
}

export function createDenyAllAccess(emergencyLock = false) {
  return {
    mode: 'whitelist',
    folders: [],
    emergencyLock: Boolean(emergencyLock),
  }
}

export function getRememberedAccessPolicy(state, account) {
  const key = getAccountAccessKey(account)
  if (!key) return null
  const map = state?.accessPolicies
  if (!map || typeof map !== 'object' || !Object.hasOwn(map, key)) return null
  const entry = map[key]
  if (!entry || typeof entry !== 'object') return null
  return {
    mode: entry.mode === 'whitelist' ? 'whitelist' : 'blacklist',
    folders: normalizeFolderList(entry.folders),
  }
}

export function getBackupSourceFingerprint(state) {
  if (!state || typeof state !== 'object' || !state.account || typeof state.account !== 'object') {
    return null
  }
  const source = validateMailSource(state.account.source, { allowUndefined: true })
  if (isOutlookSource(source)) {
    return JSON.stringify({
      source,
      localEmail: typeof state.account.localEmail === 'string'
        ? state.account.localEmail.trim().toLowerCase()
        : '',
    })
  }
  return JSON.stringify({
    source,
    serverUrl: typeof state.account.serverUrl === 'string' ? state.account.serverUrl.trim().toLowerCase() : '',
    domain: typeof state.account.domain === 'string' ? state.account.domain.trim().toLowerCase() : '',
    username: typeof state.account.username === 'string' ? state.account.username.trim().toLowerCase() : '',
    email: typeof state.account.email === 'string' ? state.account.email.trim().toLowerCase() : '',
  })
}

export function defaultBackupDir(homeDir = homedir()) {
  return join(homeDir, 'Mail-Assistant-Backup')
}

function isFilesystemRoot(pathStr) {
  return pathStr === '/' || /^\/+$/.test(pathStr) || WINDOWS_DRIVE_ROOT_RE.test(pathStr)
}

export function validateBackupDir(rawDir, { homeDir = homedir() } = {}) {
  if (typeof rawDir !== 'string' || !rawDir.trim()) {
    throw new ExchangeError(ERROR_CODES.NET_001, '本地备份目录不能为空', {
      backupDir: rawDir ?? '',
    })
  }
  if (rawDir.includes('\0')) {
    throw new ExchangeError(ERROR_CODES.NET_001, '本地备份目录不能包含 NUL 空字节', {
      backupDir: rawDir,
    })
  }
  const trimmed = rawDir.trim()
  let expanded = trimmed
  if (trimmed === '~') {
    expanded = homeDir
  } else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    expanded = join(homeDir, trimmed.slice(2))
  }

  const resolved = isFilesystemRoot(expanded) ? expanded : resolve(expanded)
  if (isFilesystemRoot(resolved)) {
    throw new ExchangeError(ERROR_CODES.NET_001, '不允许将文件系统根目录作为本地备份目录', {
      backupDir: trimmed,
    })
  }

  return resolved
}

export function normalizeBackupState(rawBackup, { requireValidDir = false } = {}) {
  const backupRaw = rawBackup && typeof rawBackup === 'object' ? rawBackup : {}
  const dirRaw = typeof backupRaw.dir === 'string' ? backupRaw.dir.trim() : ''
  const dir = dirRaw
    ? validateBackupDir(backupRaw.dir)
    : (requireValidDir ? validateBackupDir(backupRaw.dir ?? '') : defaultBackupDir())

  const range = VALID_BACKUP_RANGES.has(backupRaw.range) ? backupRaw.range : 'all'
  const schedule = VALID_BACKUP_SCHEDULES.has(backupRaw.schedule) ? backupRaw.schedule : 'off'
  const timeRaw = typeof backupRaw.time === 'string' ? backupRaw.time.trim() : ''
  const time = BACKUP_TIME_RE.test(timeRaw) ? timeRaw : '02:00'

  const dayCandidate = (typeof backupRaw.dayOfWeek === 'number'
    || (typeof backupRaw.dayOfWeek === 'string' && backupRaw.dayOfWeek.trim() !== ''))
    ? Number(backupRaw.dayOfWeek)
    : NaN
  const dayOfWeek = Number.isInteger(dayCandidate) && dayCandidate >= 0 && dayCandidate <= 6
    ? dayCandidate
    : 0

  const scheduleUpdatedAt = typeof backupRaw.scheduleUpdatedAt === 'string'
    ? backupRaw.scheduleUpdatedAt.trim().slice(0, 64)
    : ''

  return {
    dir,
    range,
    schedule,
    time,
    dayOfWeek,
    scheduleUpdatedAt,
  }
}

export function defaultState() {
  return {
    version: STATE_VERSION,
    account: {
      source: MAIL_SOURCES.EWS,
      serverUrl: '',
      email: '',
      domain: '',
      username: '',
      localEmail: '',
    },
    access: {
      mode: 'blacklist',
      folders: [],
      emergencyLock: false,
    },
    accessPolicies: {},
    ui: {
      showSidebarEntry: true,
      lastSeenVersion: '',
    },
    backup: normalizeBackupState(),
    localIndex: {
      enabled: false,
    },
  }
}

export function validateServerUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new ExchangeError(ERROR_CODES.NET_001, 'EWS 服务器地址不能为空，且必须使用 HTTPS', {
      serverUrl: rawUrl ?? '',
    })
  }
  const trimmed = rawUrl.trim()
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ExchangeError(ERROR_CODES.NET_001, 'EWS 服务器地址格式无效，必须为合法的 https:// URL', {
      serverUrl: trimmed,
    })
  }
  if (parsed.protocol !== 'https:') {
    throw new ExchangeError(ERROR_CODES.NET_001, '拒绝非 HTTPS 的 EWS 地址，仅允许使用 https:// 协议', {
      protocol: parsed.protocol,
    })
  }
  if (!parsed.hostname) {
    throw new ExchangeError(ERROR_CODES.NET_001, 'EWS 服务器地址缺少主机名', {
      serverUrl: trimmed,
    })
  }
  return trimmed
}

const MAX_ACCESS_POLICIES = 100
const FORBIDDEN_POLICY_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function normalizeFolderList(rawFolders) {
  if (!Array.isArray(rawFolders)) return []
  const seen = new Set()
  const out = []
  for (const item of rawFolders) {
    if (typeof item !== 'string') continue
    const normalized = item
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/+/g, '/')
      .replace(/^\/+|\/+$/g, '')
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
  }
  return out
}

function isValidPolicyKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 512) return false
  if (FORBIDDEN_POLICY_KEYS.has(key)) return false
  if (key.startsWith(`${MAIL_SOURCES.OUTLOOK_LOCAL}:`)) {
    return key.length > MAIL_SOURCES.OUTLOOK_LOCAL.length + 1
  }
  if (key.startsWith(`${MAIL_SOURCES.OUTLOOK_NEW}:`)) {
    return key.length > MAIL_SOURCES.OUTLOOK_NEW.length + 1
  }
  if (key.startsWith(`${MAIL_SOURCES.EWS}:`)) {
    return key.length > MAIL_SOURCES.EWS.length + 1
  }
  return false
}

function normalizeAccessPolicies(rawPolicies, activeKey = '', activeAccess = null) {
  const out = {}
  let count = 0
  if (rawPolicies && typeof rawPolicies === 'object' && !Array.isArray(rawPolicies)) {
    for (const [rawKey, entry] of Object.entries(rawPolicies)) {
      const key = rawKey.trim().toLowerCase()
      if (!isValidPolicyKey(key)) continue
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      if (count >= MAX_ACCESS_POLICIES && key !== activeKey) continue
      if (!Object.hasOwn(out, key)) count += 1
      out[key] = {
        mode: entry.mode === 'whitelist' ? 'whitelist' : 'blacklist',
        folders: normalizeFolderList(entry.folders),
      }
    }
  }
  if (activeKey && isValidPolicyKey(activeKey) && activeAccess && typeof activeAccess === 'object') {
    out[activeKey] = {
      mode: activeAccess.mode === 'whitelist' ? 'whitelist' : 'blacklist',
      folders: normalizeFolderList(activeAccess.folders),
    }
  }
  return out
}

export function normalizeState(raw = {}, { requireValidHttps = false, requireValidBackupDir = false } = {}) {
  const accountRaw = raw?.account && typeof raw.account === 'object' ? raw.account : {}
  const accessRaw = raw?.access && typeof raw.access === 'object' ? raw.access : {}

  const source = validateMailSource(accountRaw.source, { allowUndefined: true })
  const serverUrlRaw = typeof accountRaw.serverUrl === 'string' ? accountRaw.serverUrl.trim() : ''
  const serverUrl = serverUrlRaw
    ? validateServerUrl(serverUrlRaw)
    : (requireValidHttps && source === MAIL_SOURCES.EWS ? validateServerUrl('') : '')
  const localEmail = validateLocalEmail(accountRaw.localEmail, { required: false, source })

  const mode = accessRaw.mode === 'whitelist' ? 'whitelist' : 'blacklist'
  const account = {
    source,
    serverUrl,
    email: typeof accountRaw.email === 'string' ? accountRaw.email.trim() : '',
    domain: typeof accountRaw.domain === 'string' ? accountRaw.domain.trim() : '',
    username: typeof accountRaw.username === 'string' ? accountRaw.username.trim() : '',
    localEmail,
  }
  const access = {
    mode,
    folders: normalizeFolderList(accessRaw.folders),
    emergencyLock: Boolean(accessRaw.emergencyLock),
  }
  const activeKey = getAccountAccessKey(account)
  const accessPolicies = normalizeAccessPolicies(raw?.accessPolicies, activeKey, access)

  return {
    version: STATE_VERSION,
    account,
    access,
    accessPolicies,
    ui: {
      showSidebarEntry: raw?.ui?.showSidebarEntry !== false,
      lastSeenVersion: typeof raw?.ui?.lastSeenVersion === 'string'
        ? raw.ui.lastSeenVersion.trim().slice(0, 32)
        : '',
    },
    backup: normalizeBackupState(raw?.backup, { requireValidDir: requireValidBackupDir }),
    localIndex: {
      enabled: raw?.localIndex?.enabled === true,
    },
  }
}

export async function readState(statePath) {
  let text
  try {
    text = await readFile(statePath, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return defaultState()
    }
    throw new ExchangeError(ERROR_CODES.NET_001, `无法读取插件状态文件: ${err.message}`, {
      cause: err.code,
    })
  }

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new ExchangeError(ERROR_CODES.PERM_001, '插件状态文件已损坏，出于安全策略已拒绝访问，请重新保存配置')
  }

  return normalizeState(parsed)
}

export async function writeState(statePath, nextState) {
  const normalized = normalizeState(nextState)
  const dir = dirname(statePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => {})

  const tmpPath = `${statePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  const payload = `${JSON.stringify(normalized, null, 2)}\n`

  try {
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmpPath, 0o600)
    await rename(tmpPath, statePath)
    await chmod(statePath, 0o600)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }

  return normalized
}

function getCredentialsService(ctx) {
  if (!ctx) return undefined
  if (typeof ctx.get === 'function') return ctx.get('credentials')
  return ctx.credentials
}

export async function getPassword(ctx, env = process.env) {
  const envPass = typeof env?.DSH_EXCHANGE_PASSWORD === 'string' ? env.DSH_EXCHANGE_PASSWORD : ''
  if (envPass.length > 0) {
    return envPass
  }
  const credentials = getCredentialsService(ctx)
  if (!credentials?.readRecord) return undefined
  const record = await credentials.readRecord(CREDENTIAL_KEY)
  if (!record) return undefined
  if (record.kind === 'api-key' && typeof record.key === 'string' && record.key.length > 0) {
    return record.key
  }
  if (record.kind === 'grant' && typeof record.payload?.password === 'string' && record.payload.password.length > 0) {
    return record.payload.password
  }
  return undefined
}

export async function describePassword(ctx, env = process.env) {
  const envPass = typeof env?.DSH_EXCHANGE_PASSWORD === 'string' ? env.DSH_EXCHANGE_PASSWORD : ''
  if (envPass.length > 0) {
    return { configured: true, source: 'env' }
  }
  const credentials = getCredentialsService(ctx)
  if (!credentials) {
    return { configured: false, source: 'none' }
  }
  if (typeof credentials.describeRecord === 'function') {
    const desc = await credentials.describeRecord(CREDENTIAL_KEY)
    if (desc?.configured) {
      return { configured: true, source: 'credentials' }
    }
    return { configured: false, source: 'none' }
  }
  const stored = await getPassword(ctx, {})
  return stored ? { configured: true, source: 'credentials' } : { configured: false, source: 'none' }
}

export async function setPassword(ctx, password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new ExchangeError(ERROR_CODES.AUTH_001, '密码不能为空')
  }
  const credentials = getCredentialsService(ctx)
  if (!credentials?.modifyRecord) {
    throw new ExchangeError(ERROR_CODES.AUTH_001, '宿主凭据服务不可用，无法保存密码')
  }
  await credentials.modifyRecord(CREDENTIAL_KEY, async () => ({
    kind: 'api-key',
    key: password,
  }))
}

export async function clearPassword(ctx) {
  const credentials = getCredentialsService(ctx)
  if (!credentials?.deleteRecord) return
  await credentials.deleteRecord(CREDENTIAL_KEY)
}
