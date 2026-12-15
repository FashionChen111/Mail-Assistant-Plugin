import { createHash } from 'node:crypto'
import { chmod, mkdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ERROR_CODES, ExchangeError } from '../errors.js'
import { buildFolderTree } from '../ews/folders.js'
import { htmlToText, makeSnippet } from '../ews/search.js'
import { getAccountAccessKey } from '../state.js'

const SCHEMA_VERSION = '1'
const LIKE_ESCAPE = '!'

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function likePattern(value) {
  const escaped = String(value).replace(/[!%_]/g, (ch) => `${LIKE_ESCAPE}${ch}`)
  return `%${escaped}%`
}

function normalizeText(value) {
  return typeof value === 'string' ? value : (value === null || value === undefined ? '' : String(value))
}

export function resolveLocalIndexDbPath({ statePath, account }) {
  const accountKey = getAccountAccessKey(account)
  if (!accountKey || !accountKey.startsWith('ews:')) return null
  const hash = createHash('sha256').update(accountKey).digest('hex').slice(0, 24)
  return {
    accountKey,
    dbPath: join(dirname(statePath), 'local-index', `ews-${hash}.sqlite`),
  }
}

function rowToFolder(row) {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    folderClass: row.folder_class,
    path: row.path,
    isRootChild: Boolean(row.is_root_child),
    unreadCount: row.unread_count === null || row.unread_count === undefined ? undefined : Number(row.unread_count),
    totalCount: row.total_count === null || row.total_count === undefined ? undefined : Number(row.total_count),
  }
}

function rowToRawItem(row) {
  return {
    id: row.id,
    parentFolderId: row.folder_id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    references: parseJsonArray(row.references_json),
    from: row.from_addr,
    to: parseJsonArray(row.to_json),
    cc: parseJsonArray(row.cc_json),
    subject: row.subject,
    bodyText: row.body_text,
    bodyHtml: row.body_html === null || row.body_html === undefined ? null : row.body_html,
    receivedTime: row.received_time,
    sentTime: row.sent_time,
    isRead: Boolean(row.is_read),
    isFlagged: Boolean(row.is_flagged),
    importance: row.importance,
    hasAttachments: Boolean(row.has_attachments),
    attachments: parseJsonArray(row.attachments_json),
    categories: parseJsonArray(row.categories_json),
  }
}

export class LocalIndexStore {
  constructor(db, { dbPath, accountKey }) {
    this.db = db
    this.dbPath = dbPath
    this.accountKey = accountKey
  }

  initSchema() {
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        parent_id TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        folder_class TEXT NOT NULL DEFAULT '',
        is_root_child INTEGER NOT NULL DEFAULT 0,
        unread_count INTEGER,
        total_count INTEGER,
        path TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS folder_sync (
        folder_id TEXT PRIMARY KEY,
        sync_state TEXT NOT NULL DEFAULT '',
        last_sync_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL DEFAULT '',
        message_id TEXT NOT NULL DEFAULT '',
        references_json TEXT NOT NULL DEFAULT '[]',
        from_addr TEXT NOT NULL DEFAULT '',
        to_json TEXT NOT NULL DEFAULT '[]',
        cc_json TEXT NOT NULL DEFAULT '[]',
        subject TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        body_html TEXT,
        snippet TEXT NOT NULL DEFAULT '',
        received_time TEXT NOT NULL DEFAULT '',
        sent_time TEXT NOT NULL DEFAULT '',
        is_read INTEGER NOT NULL DEFAULT 0,
        is_flagged INTEGER NOT NULL DEFAULT 0,
        importance TEXT NOT NULL DEFAULT 'normal',
        categories_json TEXT NOT NULL DEFAULT '[]',
        has_attachments INTEGER NOT NULL DEFAULT 0,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        synced_at TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_messages_folder ON messages(folder_id);
      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_messages_message_id ON messages(message_id);
      CREATE INDEX IF NOT EXISTS idx_messages_received ON messages(received_time);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        subject,
        body_text,
        from_addr,
        content='messages',
        content_rowid='rowid',
        tokenize='trigram'
      );
      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, subject, body_text, from_addr)
        VALUES (new.rowid, new.subject, new.body_text, new.from_addr);
      END;
      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, body_text, from_addr)
        VALUES ('delete', old.rowid, old.subject, old.body_text, old.from_addr);
      END;
      CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, body_text, from_addr)
        VALUES ('delete', old.rowid, old.subject, old.body_text, old.from_addr);
        INSERT INTO messages_fts(rowid, subject, body_text, from_addr)
        VALUES (new.rowid, new.subject, new.body_text, new.from_addr);
      END;
    `)

    const existingKey = this.getMeta('account_key')
    if (existingKey && existingKey !== this.accountKey) {
      throw new ExchangeError(ERROR_CODES.PERM_001, '本地索引账号与当前配置不匹配，已拒绝访问', {
        reason: 'index_account_mismatch',
      })
    }
    if (!existingKey) this.setMeta('account_key', this.accountKey)
    if (!this.getMeta('schema_version')) this.setMeta('schema_version', SCHEMA_VERSION)
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw err
    }
  }

  close() {
    this.db.close()
  }

  getMeta(key) {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(String(key))
    return row ? String(row.value) : ''
  }

  setMeta(key, value) {
    this.db.prepare(`
      INSERT INTO meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(String(key), String(value ?? ''))
  }

  isInitialSyncComplete() {
    return this.getMeta('initial_sync_complete') === '1'
  }

  upsertFolder(folder) {
    const id = normalizeText(folder?.id).trim()
    if (!id) return
    const unread = Number(folder?.unreadCount)
    const total = Number(folder?.totalCount)
    this.db.prepare(`
      INSERT INTO folders (id, parent_id, name, folder_class, is_root_child, unread_count, total_count)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        parent_id = excluded.parent_id,
        name = excluded.name,
        folder_class = excluded.folder_class,
        is_root_child = excluded.is_root_child,
        unread_count = excluded.unread_count,
        total_count = excluded.total_count
    `).run(
      id,
      normalizeText(folder?.parentId),
      normalizeText(folder?.name),
      normalizeText(folder?.folderClass),
      folder?.isRootChild ? 1 : 0,
      Number.isFinite(unread) && unread >= 0 ? Math.trunc(unread) : null,
      Number.isFinite(total) && total >= 0 ? Math.trunc(total) : null,
    )
  }

  deleteFolder(folderId) {
    const target = normalizeText(folderId).trim()
    if (!target) return
    const rows = this.db.prepare('SELECT id, parent_id FROM folders').all()
    const ids = new Set([target])
    let grew = true
    while (grew) {
      grew = false
      for (const row of rows) {
        if (!ids.has(row.id) && ids.has(row.parent_id)) {
          ids.add(row.id)
          grew = true
        }
      }
    }
    this.transaction(() => {
      const delMsg = this.db.prepare('DELETE FROM messages WHERE folder_id = ?')
      const delFolder = this.db.prepare('DELETE FROM folders WHERE id = ?')
      const delSync = this.db.prepare('DELETE FROM folder_sync WHERE folder_id = ?')
      for (const id of ids) {
        delMsg.run(id)
        delSync.run(id)
        delFolder.run(id)
      }
    })
  }

  getFolders() {
    return this.db.prepare(`
      SELECT id, parent_id, name, folder_class, is_root_child, unread_count, total_count, path
      FROM folders
    `).all().map(rowToFolder)
  }

  rebuildFolderPaths(rootId) {
    const rows = this.db.prepare(`
      SELECT id, parent_id, name, folder_class, is_root_child, unread_count, total_count, path
      FROM folders
    `).all()
    const tree = buildFolderTree({
      rootId: rootId || '',
      folders: rows.map((row) => ({
        id: row.id,
        parentId: row.parent_id,
        name: row.name,
        folderClass: row.folder_class,
        isRootChild: Boolean(row.is_root_child) || (rootId && row.parent_id === rootId),
        unreadCount: row.unread_count === null ? undefined : Number(row.unread_count),
        totalCount: row.total_count === null ? undefined : Number(row.total_count),
      })),
    })
    const updatePath = this.db.prepare('UPDATE folders SET path = ? WHERE id = ?')
    this.transaction(() => {
      this.db.prepare("UPDATE folders SET path = ''").run()
      for (const folder of tree) {
        updatePath.run(folder.path, folder.id)
      }
    })
    return tree.map((folder) => ({
      id: folder.id,
      parentId: folder.parentId,
      name: folder.name,
      path: folder.path,
    }))
  }

  resetHierarchy() {
    this.transaction(() => {
      this.db.prepare('DELETE FROM messages').run()
      this.db.prepare('DELETE FROM folder_sync').run()
      this.db.prepare('DELETE FROM folders').run()
      this.db.prepare("DELETE FROM meta WHERE key = 'hierarchy_sync_state'").run()
      this.db.prepare("UPDATE meta SET value = '0' WHERE key = 'initial_sync_complete'").run()
    })
  }

  getFolderSyncState(folderId) {
    const row = this.db.prepare('SELECT sync_state FROM folder_sync WHERE folder_id = ?').get(String(folderId))
    return row ? String(row.sync_state) : ''
  }

  setFolderSyncState(folderId, syncState, lastSyncAt) {
    this.db.prepare(`
      INSERT INTO folder_sync (folder_id, sync_state, last_sync_at) VALUES (?, ?, ?)
      ON CONFLICT(folder_id) DO UPDATE SET
        sync_state = excluded.sync_state,
        last_sync_at = excluded.last_sync_at
    `).run(String(folderId), String(syncState ?? ''), String(lastSyncAt ?? ''))
  }

  clearFolderSyncState(folderId) {
    this.db.prepare('DELETE FROM folder_sync WHERE folder_id = ?').run(String(folderId))
  }

  deleteMessagesByFolder(folderId) {
    this.db.prepare('DELETE FROM messages WHERE folder_id = ?').run(String(folderId))
  }

  pruneOutsideFolders(allowedFolderIds) {
    const allowed = Array.from(allowedFolderIds ?? [], (id) => String(id))
    this.transaction(() => {
      if (allowed.length === 0) {
        this.db.prepare('DELETE FROM messages').run()
        this.db.prepare('DELETE FROM folder_sync').run()
        return
      }
      const placeholders = allowed.map(() => '?').join(',')
      this.db.prepare(`DELETE FROM messages WHERE folder_id NOT IN (${placeholders})`).run(...allowed)
      this.db.prepare(`DELETE FROM folder_sync WHERE folder_id NOT IN (${placeholders})`).run(...allowed)
    })
  }

  upsertMessages(items) {
    if (!Array.isArray(items) || items.length === 0) return 0
    const nowIso = new Date().toISOString()
    const stmt = this.db.prepare(`
      INSERT INTO messages (
        id, folder_id, conversation_id, message_id, references_json, from_addr,
        to_json, cc_json, subject, body_text, body_html, snippet,
        received_time, sent_time, is_read, is_flagged, importance,
        categories_json, has_attachments, attachments_json, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        folder_id = excluded.folder_id,
        conversation_id = excluded.conversation_id,
        message_id = excluded.message_id,
        references_json = excluded.references_json,
        from_addr = excluded.from_addr,
        to_json = excluded.to_json,
        cc_json = excluded.cc_json,
        subject = excluded.subject,
        body_text = excluded.body_text,
        body_html = excluded.body_html,
        snippet = excluded.snippet,
        received_time = excluded.received_time,
        sent_time = excluded.sent_time,
        is_read = excluded.is_read,
        is_flagged = excluded.is_flagged,
        importance = excluded.importance,
        categories_json = excluded.categories_json,
        has_attachments = excluded.has_attachments,
        attachments_json = excluded.attachments_json,
        synced_at = excluded.synced_at
    `)
    let count = 0
    this.transaction(() => {
      for (const item of items) {
        const id = normalizeText(item?.id).trim()
        const folderId = normalizeText(item?.parentFolderId).trim()
        if (!id || !folderId) continue
        const bodyText = normalizeText(item?.bodyText)
        const bodyHtml = item?.bodyHtml === null || item?.bodyHtml === undefined ? null : String(item.bodyHtml)
        const plain = bodyText.trim().length > 0 ? bodyText : htmlToText(bodyHtml ?? '')
        const searchableBody = plain
        const attachments = Array.isArray(item?.attachments)
          ? item.attachments.map((att) => ({
              id: normalizeText(att?.id),
              name: normalizeText(att?.name),
              size: Math.max(0, Math.trunc(Number(att?.size ?? 0) || 0)),
              content_type: normalizeText(att?.content_type ?? att?.contentType ?? 'application/octet-stream') || 'application/octet-stream',
              is_inline: Boolean(att?.is_inline ?? att?.isInline),
            }))
          : []
        const categories = Array.isArray(item?.categories)
          ? item.categories.map((c) => String(c)).filter(Boolean)
          : []
        stmt.run(
          id,
          folderId,
          normalizeText(item?.conversationId),
          normalizeText(item?.messageId),
          JSON.stringify(Array.isArray(item?.references) ? item.references.map(String) : []),
          normalizeText(item?.from),
          JSON.stringify(Array.isArray(item?.to) ? item.to.map(String) : []),
          JSON.stringify(Array.isArray(item?.cc) ? item.cc.map(String) : []),
          normalizeText(item?.subject),
          searchableBody,
          bodyHtml,
          makeSnippet(plain, 200),
          normalizeText(item?.receivedTime),
          normalizeText(item?.sentTime),
          item?.isRead ? 1 : 0,
          item?.isFlagged ? 1 : 0,
          ['low', 'normal', 'high'].includes(String(item?.importance)) ? String(item.importance) : 'normal',
          JSON.stringify(categories),
          item?.hasAttachments || attachments.length > 0 ? 1 : 0,
          JSON.stringify(attachments),
          nowIso,
        )
        count += 1
      }
    })
    return count
  }

  deleteMessages(ids) {
    const clean = Array.from(new Set(Array.from(ids ?? [], (id) => String(id)).filter(Boolean)))
    if (clean.length === 0) return 0
    const stmt = this.db.prepare('DELETE FROM messages WHERE id = ?')
    let changed = 0
    this.transaction(() => {
      for (const id of clean) {
        changed += Number(stmt.run(id).changes ?? 0)
      }
    })
    return changed
  }

  deleteMessagesInFolder(ids, folderId) {
    const clean = Array.from(new Set(Array.from(ids ?? [], (id) => String(id)).filter(Boolean)))
    if (clean.length === 0) return 0
    const stmt = this.db.prepare('DELETE FROM messages WHERE id = ? AND folder_id = ?')
    let changed = 0
    this.transaction(() => {
      for (const id of clean) {
        changed += Number(stmt.run(id, String(folderId)).changes ?? 0)
      }
    })
    return changed
  }

  setMessageRead(id, isRead) {
    return Number(this.db.prepare('UPDATE messages SET is_read = ? WHERE id = ?').run(isRead ? 1 : 0, String(id)).changes ?? 0)
  }

  getMessageCount() {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM messages').get()
    return Number(row?.count ?? 0)
  }

  getFolderCount() {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM folders WHERE path <> ''").get()
    return Number(row?.count ?? 0)
  }

  getFolderCounts() {
    const rows = this.db.prepare(`
      SELECT folder_id,
             COUNT(*) AS total,
             SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread
      FROM messages
      GROUP BY folder_id
    `).all()
    const map = new Map()
    for (const row of rows) {
      map.set(row.folder_id, {
        total: Number(row.total ?? 0),
        unread: Number(row.unread ?? 0),
      })
    }
    return map
  }

  getMessageWithFolder(id) {
    const row = this.db.prepare(`
      SELECT m.*, f.path AS folder_path
      FROM messages m
      LEFT JOIN folders f ON f.id = m.folder_id
      WHERE m.id = ?
    `).get(String(id))
    return row ?? null
  }

  getConversationRows(conversationId) {
    const conv = normalizeText(conversationId)
    if (!conv) return []
    return this.db.prepare(`
      SELECT m.*, f.path AS folder_path
      FROM messages m
      LEFT JOIN folders f ON f.id = m.folder_id
      WHERE m.conversation_id = ?
      ORDER BY m.received_time ASC, m.id ASC
    `).all(conv)
  }

  buildSearchWhere({
    allowedFolderIds,
    folderId,
    query,
    from,
    to,
    cc,
    subject,
    sinceIso,
    untilIso,
    unreadOnly,
    importantOnly,
    hasAttachments,
    useFts,
  }) {
    const where = []
    const params = []
    const allowed = Array.from(allowedFolderIds ?? [], (id) => String(id))
    if (allowed.length === 0) return null
    where.push(`m.folder_id IN (${allowed.map(() => '?').join(',')})`)
    params.push(...allowed)
    if (folderId) {
      where.push('m.folder_id = ?')
      params.push(String(folderId))
    }

    const cleanQuery = normalizeText(query).trim()
    if (cleanQuery) {
      const terms = cleanQuery.split(/\s+/).filter(Boolean).slice(0, 12)
      const ftsTerms = []
      for (const term of terms) {
        if (useFts && Array.from(term).length >= 3) {
          ftsTerms.push(term)
        } else {
          const pattern = likePattern(term)
          where.push("(m.subject LIKE ? ESCAPE '!' OR m.body_text LIKE ? ESCAPE '!' OR m.from_addr LIKE ? ESCAPE '!')")
          params.push(pattern, pattern, pattern)
        }
      }
      if (ftsTerms.length > 0) {
        const ftsQuery = ftsTerms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' AND ')
        where.push('m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)')
        params.push(ftsQuery)
      }
    }

    if (from) {
      where.push("m.from_addr LIKE ? ESCAPE '!'")
      params.push(likePattern(from))
    }
    if (to) {
      where.push("m.to_json LIKE ? ESCAPE '!'")
      params.push(likePattern(to))
    }
    if (cc) {
      where.push("m.cc_json LIKE ? ESCAPE '!'")
      params.push(likePattern(cc))
    }
    if (subject) {
      where.push("m.subject LIKE ? ESCAPE '!'")
      params.push(likePattern(subject))
    }
    if (sinceIso) {
      where.push('m.received_time >= ?')
      params.push(String(sinceIso))
    }
    if (untilIso) {
      where.push('m.received_time <= ?')
      params.push(String(untilIso))
    }
    if (unreadOnly) where.push('m.is_read = 0')
    if (importantOnly) where.push("m.importance = 'high'")
    if (hasAttachments === true) where.push('m.has_attachments = 1')
    return { where, params }
  }

  searchMessages(opts = {}) {
    const limitRaw = Number(opts.limit)
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.trunc(limitRaw) : 20
    const runQuery = (useFts) => {
      const built = this.buildSearchWhere({ ...opts, useFts })
      if (!built) return { rows: [], total: 0 }
      const whereSql = built.where.length ? `WHERE ${built.where.join(' AND ')}` : ''
      const totalRow = this.db.prepare(`SELECT COUNT(*) AS count FROM messages m ${whereSql}`).get(...built.params)
      const rows = this.db.prepare(`
        SELECT m.*, f.path AS folder_path
        FROM messages m
        LEFT JOIN folders f ON f.id = m.folder_id
        ${whereSql}
        ORDER BY m.received_time DESC, m.id ASC
        LIMIT ?
      `).all(...built.params, limit)
      return { rows, total: Number(totalRow?.count ?? rows.length) }
    }
    const hasLongQueryTerm = normalizeText(opts.query).split(/\s+/).filter((t) => Array.from(t).length >= 3).length > 0
    if (!hasLongQueryTerm) return runQuery(false)
    try {
      return runQuery(true)
    } catch {
      return runQuery(false)
    }
  }

  listRecentMessages({
    allowedFolderIds,
    sinceIso,
    unreadOnly,
    importantOnly,
    unreadOrImportant,
    limit,
  }) {
    const allowed = Array.from(allowedFolderIds ?? [], (id) => String(id))
    if (allowed.length === 0) return []
    const limitRaw = Number(limit)
    const safeLimit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.trunc(limitRaw) : 20
    const where = [`m.folder_id IN (${allowed.map(() => '?').join(',')})`]
    const params = [...allowed]
    if (sinceIso) {
      where.push('m.received_time >= ?')
      params.push(String(sinceIso))
    }
    if (unreadOrImportant) {
      where.push("(m.is_read = 0 OR m.importance = 'high')")
    } else {
      if (unreadOnly) where.push('m.is_read = 0')
      if (importantOnly) where.push("m.importance = 'high'")
    }
    return this.db.prepare(`
      SELECT m.*, f.path AS folder_path
      FROM messages m
      LEFT JOIN folders f ON f.id = m.folder_id
      WHERE ${where.join(' AND ')}
      ORDER BY m.received_time DESC, m.id ASC
      LIMIT ?
    `).all(...params, safeLimit)
  }
}

export function rowToItem(row) {
  return rowToRawItem(row)
}

export async function openLocalIndexStore({ statePath, account, create = true }) {
  const resolved = resolveLocalIndexDbPath({ statePath, account })
  if (!resolved) return null
  if (!create) {
    try {
      await stat(resolved.dbPath)
    } catch (err) {
      if (err?.code === 'ENOENT') return null
      throw err
    }
  }
  const dir = dirname(resolved.dbPath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => {})
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(resolved.dbPath)
  try {
    const store = new LocalIndexStore(db, resolved)
    store.initSchema()
    await chmod(resolved.dbPath, 0o600).catch(() => {})
    return store
  } catch (err) {
    try { db.close() } catch {}
    throw err
  }
}
