import { spawn } from 'node:child_process'
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ERROR_CODES, ExchangeError, throwIfAborted } from '../errors.js'
import { MAIL_SOURCES } from '../state.js'

const BRIDGE_SCRIPT = fileURLToPath(new URL('./hxstore_bridge.py', import.meta.url))
const EMAIL_FORMAT_RE = /^[^\s@<>"'\x00-\x1f\x7f]+@[^\s@<>"'\x00-\x1f\x7f]+\.[^\s@<>"'\x00-\x1f\x7f]+$/
const SAFE_ENV_KEYS = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', '__CF_USER_TEXT_ENCODING',
])
const ALLOWED_BRIDGE_CODES = new Set(Object.values(ERROR_CODES))
const KILL_GRACE_MS = 200
const MAX_OUTPUT_BYTES = 64 * 1024

function validateBoundEmail(rawEmail) {
  const clean = typeof rawEmail === 'string' ? rawEmail.trim() : ''
  if (!clean) {
    throw new ExchangeError(ERROR_CODES.AUTH_001, '未配置新 Outlook 模式绑定的 Exchange 邮箱地址，请在 Mail Assistant 设置页填写完整邮箱地址', {
      source: MAIL_SOURCES.OUTLOOK_NEW,
      reason: 'missing_local_email',
    })
  }
  if (!EMAIL_FORMAT_RE.test(clean)) {
    throw new ExchangeError(ERROR_CODES.AUTH_001, '新 Outlook 绑定的 Exchange 邮箱地址格式无效，请填写完整邮箱地址（如 user@company.com）', {
      source: MAIL_SOURCES.OUTLOOK_NEW,
      reason: 'invalid_local_email',
    })
  }
  return clean
}

function snapshotAccess(access) {
  if (!access || typeof access !== 'object') return null
  return Object.freeze({
    mode: access.mode === 'whitelist' ? 'whitelist' : 'blacklist',
    folders: Object.freeze(Array.isArray(access.folders) ? access.folders.map(String) : []),
    emergencyLock: Boolean(access.emergencyLock),
  })
}

function fdaError() {
  return new ExchangeError(
    ERROR_CODES.PERM_001,
    '无法访问新版 Outlook 本地缓存：请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授权宿主应用并重启后重试',
    { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'full_disk_access_denied' },
  )
}

export async function resolveHxStoreLocation({ env = process.env, homeDir = homedir() } = {}) {
  const override = typeof env.DSH_OUTLOOK_NEW_HXSTORE_PATH === 'string'
    ? env.DSH_OUTLOOK_NEW_HXSTORE_PATH.trim()
    : ''
  if (override) {
    const storePath = override.startsWith('~/') ? join(homeDir, override.slice(2)) : override
    return {
      storePath: isAbsolute(storePath) ? storePath : resolve(storePath),
      profileRoot: env.DSH_OUTLOOK_NEW_HXSTORE_PROFILE || dirname(storePath),
    }
  }
  const baseDir = join(
    homeDir,
    'Library/Group Containers/UBF8T346G9.Office/Outlook/Outlook 15 Profiles',
  )
  let entries
  try {
    entries = await readdir(baseDir, { withFileTypes: true })
  } catch (err) {
    if (err?.code === 'EACCES' || err?.code === 'EPERM') throw fdaError()
    if (err?.code === 'ENOENT') {
      throw new ExchangeError(
        ERROR_CODES.AUTH_001,
        '未找到新版 Outlook 本地缓存（HxStore.hxd）。请确认正在使用新版 Outlook 并已完成同步；如使用自定义配置目录，可设置 DSH_OUTLOOK_NEW_HXSTORE_PATH。',
        { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'hxstore_not_found' },
      )
    }
    throw err
  }
  const found = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const profileRoot = join(baseDir, entry.name)
    const storePath = join(profileRoot, 'HxStore.hxd')
    try {
      const info = await stat(storePath)
      if (info.isFile()) found.push({ storePath, profileRoot })
    } catch (err) {
      if (err?.code === 'ENOENT') continue
      if (err?.code === 'EACCES' || err?.code === 'EPERM') throw fdaError()
      throw err
    }
  }
  if (found.length === 0) {
    throw new ExchangeError(
      ERROR_CODES.AUTH_001,
      '未在 Outlook 配置目录中找到新版缓存 HxStore.hxd。请确认已切换到新版 Outlook 并完成同步，且已授予完全磁盘访问权限。',
      { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'hxstore_not_found' },
    )
  }
  if (found.length > 1) {
    throw new ExchangeError(
      ERROR_CODES.PERM_001,
      '检测到多个 Outlook 配置目录都包含 HxStore.hxd，无法确定目标邮箱缓存；可通过 DSH_OUTLOOK_NEW_HXSTORE_PATH 明确指定。',
      { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'hxstore_ambiguous', candidates: found.length },
    )
  }
  return found[0]
}

function buildChildEnv(baseEnv) {
  const out = {}
  for (const key of SAFE_ENV_KEYS) {
    if (typeof baseEnv?.[key] === 'string' && baseEnv[key].length > 0) out[key] = baseEnv[key]
  }
  if (!out.PATH) out.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
  return out
}

function mapBridgeError(payload) {
  const err = payload?.error && typeof payload.error === 'object' ? payload.error : {}
  const code = ALLOWED_BRIDGE_CODES.has(err.code) ? err.code : ERROR_CODES.NET_001
  const details = err.details && typeof err.details === 'object' ? { ...err.details } : {}
  if (err.reason && !details.reason) details.reason = String(err.reason)
  details.source = MAIL_SOURCES.OUTLOOK_NEW
  return new ExchangeError(
    code,
    typeof err.message === 'string' && err.message ? err.message : '读取新版 Outlook 本地缓存失败',
    details,
  )
}

async function runBridge(request, { pythonPath = 'python3', timeoutMs = 30000, env = process.env, signal } = {}) {
  throwIfAborted(signal)
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-outlook-new-'))
  const reqPath = join(workDir, 'req.json')
  const outPath = join(workDir, 'resp.json')
  try {
    await writeFile(reqPath, JSON.stringify(request), { encoding: 'utf8', mode: 0o600 })
    await chmod(reqPath, 0o600)
    const result = await new Promise((resolvePromise, rejectPromise) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let child
      let timer = null
      const finish = (err, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (err) rejectPromise(err)
        else resolvePromise(value)
      }
      const onAbort = () => {
        try { child?.kill('SIGKILL') } catch {}
        const err = new DOMException('The operation was aborted', 'AbortError')
        finish(signal?.reason ?? err)
      }
      try {
        child = spawn(pythonPath, ['-B', BRIDGE_SCRIPT, reqPath, outPath], {
          env: buildChildEnv(env),
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        finish(err)
        return
      }
      timer = setTimeout(() => {
        timedOut = true
        try { child.kill('SIGKILL') } catch {}
      }, Math.max(1000, Number(timeoutMs) || 30000))
      timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
      child.stdout?.on('data', (chunk) => {
        if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString('utf8').slice(0, MAX_OUTPUT_BYTES - stdout.length)
      })
      child.stderr?.on('data', (chunk) => {
        if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString('utf8').slice(0, MAX_OUTPUT_BYTES - stderr.length)
      })
      child.on('error', (err) => {
        if (err?.code === 'ENOENT') {
          finish(new ExchangeError(
            ERROR_CODES.NET_001,
            '未找到 python3 解析器，无法读取新版 Outlook 本地缓存（macOS 通常自带 /usr/bin/python3；也可通过 DSH_OUTLOOK_NEW_PYTHON 指定路径）',
            { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'python_not_found' },
          ))
          return
        }
        finish(err)
      })
      child.on('close', (code) => {
        if (settled) return
        if (timedOut) {
          finish(new ExchangeError(
            ERROR_CODES.NET_001,
            '读取新版 Outlook 本地缓存超时，请稍后重试或确认缓存文件大小与 Outlook 同步状态',
            { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'timeout', category: 'timeout' },
          ))
          return
        }
        resolvePromise({ exitCode: code, stdout, stderr })
      })
    })
    let parsed = null
    try {
      const raw = await readFile(outPath, 'utf8')
      if (raw) parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
    if (!parsed) {
      const detail = String(result.stderr || result.stdout || '').trim().slice(0, 300)
      throw new ExchangeError(
        ERROR_CODES.NET_001,
        `新版 Outlook 缓存解析器未返回有效结果${detail ? `：${detail}` : ''}`,
        { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'hxstore_bridge_failed', exitCode: result.exitCode },
      )
    }
    if (!parsed.ok) throw mapBridgeError(parsed)
    return parsed.data
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

function formatSender(rec) {
  const name = String(rec?.sender_name || '').trim()
  const addr = String(rec?.sender_address || '').trim()
  if (name && addr) return `${name} <${addr}>`
  return addr || name
}

function mapRecordSummary(rec) {
  return {
    id: String(rec?.id || ''),
    parentFolderId: String(rec?.folder_id || ''),
    conversationId: rec?.id ? `olnew-thread:${rec.id}` : '',
    from: formatSender(rec),
    to: Array.isArray(rec?.to) ? rec.to.map(String) : [],
    cc: Array.isArray(rec?.cc) ? rec.cc.map(String) : [],
    subject: String(rec?.subject || ''),
    bodyText: String(rec?.body_text || rec?.preview || ''),
    bodyHtml: rec?.body_html ?? null,
    receivedTime: String(rec?.received_time || ''),
    sentTime: String(rec?.sent_time || rec?.received_time || ''),
    isRead: rec?.is_read === true,
    isDraft: false,
    isFlagged: rec?.flag_state === 'flagged',
    importance: rec?.importance === 'high' || rec?.importance === 'low' ? rec.importance : 'normal',
    hasAttachments: Boolean(rec?.has_attachments),
    categories: [],
    folderPath: String(rec?.folder || ''),
  }
}

function mapRecordDetail(rec) {
  const summary = mapRecordSummary(rec)
  const attachments = Array.isArray(rec?.attachments)
    ? rec.attachments.map((att, idx) => ({
        id: `olnew-att:${rec.id || ''}:${idx}`,
        name: String(att?.name || ''),
        size: Math.max(0, Math.trunc(Number(att?.size || 0))),
        content_type: 'application/octet-stream',
        is_inline: Boolean(att?.is_inline),
      }))
    : []
  return {
    ...summary,
    messageId: String(rec?.internet_message_id || ''),
    references: rec?.in_reply_to ? [String(rec.in_reply_to)] : [],
    attachments,
    hasAttachments: Boolean(rec?.has_attachments) || attachments.some((att) => !att.is_inline),
  }
}

export function createNewOutlookClient({
  email,
  access,
  timeoutMs = 30000,
  env = process.env,
  homeDir,
  storePath,
  profileRoot,
  pythonPath,
  invokeFn,
} = {}) {
  const accountEmail = validateBoundEmail(email)
  const accessSnapshot = snapshotAccess(access)

  function assertReadable() {
    if (accessSnapshot?.emergencyLock === true) {
      throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权访问任何文件夹', {
        source: MAIL_SOURCES.OUTLOOK_NEW,
        reason: 'emergency_lock',
      })
    }
  }

  async function invoke(payload, signal) {
    throwIfAborted(signal)
    assertReadable()
    const baseReq = {
      email: accountEmail,
      access: accessSnapshot || { mode: 'blacklist', folders: [], emergencyLock: false },
      ...payload,
    }
    if (typeof invokeFn === 'function') {
      return invokeFn(baseReq, signal)
    }
    let location
    if (storePath) {
      location = { storePath, profileRoot: profileRoot || dirname(storePath) }
    } else {
      location = await resolveHxStoreLocation({ env, homeDir })
    }
    return runBridge(
      { ...baseReq, storePath: location.storePath, profileRoot: location.profileRoot },
      {
        pythonPath: pythonPath || env?.DSH_OUTLOOK_NEW_PYTHON || 'python3',
        timeoutMs,
        env,
        signal,
      },
    )
  }

  function readOnlyError(toolName) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      `新 Outlook 模式仅支持本地只读访问，不支持 ${toolName}`,
      { source: MAIL_SOURCES.OUTLOOK_NEW, reason: 'new_outlook_read_only', tool: toolName },
    )
  }

  return {
    async findFolders(signal, opts = {}) {
      throwIfAborted(signal)
      assertReadable()
      const includeCounts = Boolean(opts && opts.includeCounts)
      const data = await invoke({ op: 'list_folders', includeCounts }, signal)
      const rawFolders = Array.isArray(data?.folders) ? data.folders : []
      const rootId = 'olnew-root'
      const knownIds = new Set(rawFolders.map((f) => String(f.id || '')))
      const pathToId = new Map(rawFolders.map((f) => [String(f.path || ''), String(f.id || '')]))
      const folders = rawFolders.map((folder) => {
        const path = String(folder.path || '')
        const segs = path.split('/')
        const parentPath = segs.length > 1 ? segs.slice(0, -1).join('/') : ''
        const explicitParent = folder.parent_id ? String(folder.parent_id) : ''
        const parentId = explicitParent
          ? (knownIds.has(explicitParent) ? explicitParent : rootId)
          : (parentPath ? (pathToId.get(parentPath) || rootId) : rootId)
        const isRootChild = typeof folder.is_root_child === 'boolean'
          ? folder.is_root_child
          : segs.length <= 1
        return {
          id: String(folder.id || ''),
          parentId,
          name: String(folder.name || segs[segs.length - 1] || ''),
          folderClass: 'IPF.Note',
          isRootChild,
          ...(includeCounts && typeof folder.unread_count === 'number' ? { unreadCount: folder.unread_count } : {}),
          ...(includeCounts && typeof folder.total_count === 'number' ? { totalCount: folder.total_count } : {}),
        }
      })
      return { rootId, folders }
    },

    async findItems(folderId, filterOpts = {}, signal) {
      throwIfAborted(signal)
      assertReadable()
      const data = await invoke({ op: 'find_items', folder: String(folderId || ''), filter: filterOpts }, signal)
      const items = Array.isArray(data?.items) ? data.items.map(mapRecordSummary) : []
      const total = Number.isFinite(Number(data?.total)) ? Number(data.total) : items.length
      return { items, total }
    },

    async searchAllItems(filterOpts = {}, signal) {
      throwIfAborted(signal)
      assertReadable()
      const data = await invoke({ op: 'find_items', folder: null, filter: filterOpts }, signal)
      const items = Array.isArray(data?.items) ? data.items.map(mapRecordSummary) : []
      const total = Number.isFinite(Number(data?.total)) ? Number(data.total) : items.length
      return { items, total }
    },

    async getItem(emailId, signal) {
      throwIfAborted(signal)
      assertReadable()
      const data = await invoke({ op: 'get_item', emailId: String(emailId || '') }, signal)
      return mapRecordDetail(data?.item)
    },

    async findConversationItems(conversationId, _folderIds, signal) {
      throwIfAborted(signal)
      assertReadable()
      const raw = String(conversationId || '')
      const prefix = 'olnew-thread:'
      if (!raw.startsWith(prefix)) return []
      const emailId = raw.slice(prefix.length)
      const data = await invoke({ op: 'get_thread', emailId }, signal)
      return Array.isArray(data?.items) ? data.items.map(mapRecordDetail) : []
    },

    async markItem() { throw readOnlyError('exchange_mark_email') },
    async createFolder() { throw readOnlyError('exchange_create_folder') },
    async saveDraft() { throw readOnlyError('exchange_save_draft') },
    async createReplyDraft() { throw readOnlyError('exchange_reply_draft') },
    async createForwardDraft() { throw readOnlyError('exchange_forward_draft') },
    async updateDraft() { throw readOnlyError('exchange_update_draft') },
    async deleteDraft() { throw readOnlyError('exchange_delete_draft') },
    async moveItem() { throw readOnlyError('exchange_move_email') },
    async deleteItem() { throw readOnlyError('exchange_delete_email') },
    async downloadAttachment() { throw readOnlyError('exchange_download_attachment') },
    async getItemExportMeta() { throw readOnlyError('exchange_save_email') },
    async getItemMime() { throw readOnlyError('exchange_save_email') },
  }
}

