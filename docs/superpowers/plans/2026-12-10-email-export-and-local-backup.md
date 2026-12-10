# Original Email Save-As (`.eml`) & Local Email Backup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a shared EWS `.eml` export engine powering a generic `@mail` email save-as tool (`exchange_save_email`) and a compact in-panel manual + scheduled retention-only local email backup system.

**Architecture:** Extract lossless RFC 822 `.eml` retrieval (`ItemSchema.MimeContent` with `ItemSchema.Size` pre-check) into `src/ews/export.js` on top of existing `dist/ews.cjs`. Wire `exchange_save_email` (17th tool, strictly generic) into `src/tools/index.js`, and build a retention-only paginated backup engine (`src/backup/index-store.js`, `src/backup/engine.js`) plus single-flight in-process Cordis scheduler (`src/backup/scheduler.js`) mounted in the web/desktop carrier branch of `index.js`, exposed through trust-fenced routes in `src/routes.js` and a compact backup card inside the existing Configuration tab of `client.js`.

**Tech Stack:** Node.js ESM (`^22.19.0 || >=24`), `node:test`, pre-bundled `dist/ews.cjs` (`ews-javascript-api@0.15.3`), `@deepseek-ai/cordis`, `@deepseek-ai/dsh-tools`, `@deepseek-ai/schemastery`, classic React `client.js` (`window.__ModuleLoader__.load`, zero new dependencies).

**Spec:** `docs/superpowers/specs/2026-12-10-email-export-and-local-backup-design.md`

## Global Constraints

- Target branch `main`: DSH `>=0.2.2-rc.3 <0.3.0`, Node `^22.19.0 || >=24`.
- Zero new runtime or dev npm dependencies; all EWS calls import exclusively from `../../dist/ews.cjs`; never commit `dist/ews.cjs` onto `main`.
- Draft-only & recoverable-delete-only invariants remain intact (`Send`, `SendAndSaveCopy`, `Reply` must never appear in `src/`; permanent delete always fails with `PERM_001`).
- Tool names, descriptions, schemas, docs, and `EXCHANGE_SYSTEM_PROMPT` must be strictly generic Exchange email operations with zero personal workflow or external plugin references.
- Both `exchange_save_email` and local backup must strictly honor `state.access` (folder whitelist/blacklist and `emergencyLock`, returning `PERM_001` when blocked).
- Retention-only backup: never delete local `.eml` files on server deletion/move; never delete or mutate Exchange items during export or backup.
- Local `.eml` files, index files, and `backup-status.json` written atomically with mode `0600` (subdirectories `0700`); never write passwords, email bodies, or raw MIME content into `state.json`, `backup-status.json`, `audit.jsonl`, or `activity.jsonl`.
- `client.js` remains classic `window.__ModuleLoader__.load`, `require('react')` only, relative API URLs `dsh-exchange/api/...`, 2 tabs only, styled with `--dsw-alias-*` tokens.
- All new HTTP endpoints enforce `checkTrustFence`, strict HTTP methods, `content-type: application/json` + 64 KiB cap on `POST`, and `cache-control: no-store`.
- `index.js` top-level `export const inject` must NOT require `credentials` or `webServer` so headless/ACP profiles activate cleanly.

## Review Focus

1. **Hostile cross-platform subjects/folders & Windows reserved names** (e.g. `CON: Q4/Q1 <2026>?* "Report"..`, `项目/../财务:A`, 300-char CJK subject): must never traverse directories, produce illegal Windows/POSIX characters, or drop `.eml` extension -> pinned in **Task 2**.
2. **Under-reported EWS `Size` or empty `MimeContent`**: if EWS metadata `Size` passes the 50 MiB gate but decoded MIME bytes exceed `maxEmailExportBytes`, reject with `ATT_001` before writing to disk; if `MimeContent` is empty, reject cleanly without writing a 0-byte `.eml` -> pinned in **Task 2**.
3. **Moved Exchange email vs. deleted local `.eml` file**: moving an email on Exchange changes `emailId` while keeping `internetMessageId` (index must skip re-downloading when local file exists); if the local `.eml` file was deleted, index check must detect the missing file and re-download cleanly -> pinned in **Task 4**.
4. **Mid-backup Emergency Lock & corrupt JSONL index line**: toggling `emergencyLock: true` on disk mid-run must halt before the next page/folder with `PERM_001` while preserving already-saved `.eml` files; a truncated/corrupt line in `.mail-assistant-backup-index.jsonl` must be skipped gracefully -> pinned in **Task 4**.
5. **Schedule edit after passed window, VPN-wake `NET_001` vs `AUTH_001` slot consumption, root `backup.dir`, and `reset: true`**: enabling `daily 02:00` at `14:00` must wait for tomorrow; `NET_001` retries max 2x spaced 15 min apart while `AUTH_001`/Stop/`emergencyLock` consumes the slot immediately; `/` or `C:\` as `backup.dir` rejected with `400`; `POST /api/save { reset: true }` preserves `state.backup` -> pinned in **Task 1, Task 5, and Task 6**.

---

## File Structure

- **Modify:** `src/config.js` — add `limits.max_email_export_mb` (default `50`, range `1–100`) and resolved `maxEmailExportMb` / `maxEmailExportBytes`.
- **Modify:** `src/state.js` — add `defaultBackupDir()`, `validateBackupDir()`, `normalizeBackupState()`, and `state.backup` persistence.
- **Modify:** `src/ews/connection.js` — add `getItemExportMeta`, `getItemMime`, and `listFolderItemsPage`.
- **Create:** `src/ews/export.js` — shared filename/folder sanitization, atomic `0600` buffer writer, and `exportEmailMime` (with optional best-effort `include_attachments`).
- **Modify:** `src/activity.js` — add `save_email: 'read'` and `skippedAttachmentCount` summary key.
- **Modify:** `src/tools/index.js` — register 17th tool `exchange_save_email` and generic prompt line.
- **Create:** `src/backup/index-store.js` — `0600` append-only dual-key (`emailId` + `internetMessageId`) backup index with missing-file self-healing.
- **Create:** `src/backup/engine.js` — paginated retention-only backup runner honoring `state.access`, `AbortSignal`, and per-item failure isolation.
- **Create:** `src/backup/scheduler.js` — slot calculator, `backup-status.json` store, single-flight manual/scheduled controller, bounded `NET_001` retry, and Cordis timer lifecycle.
- **Modify:** `index.js` — instantiate shared backup controller + scheduler inside the `webServer + connection + credentials` carrier branch and dispose via `ctx.effect`.
- **Modify:** `src/routes.js` — extend `/api/status` & `/api/save`, add `/api/backup/status`, `/api/backup/start`, `/api/backup/stop`.
- **Modify:** `client.js` — embed compact Local Backup card inside Configuration tab, wire save/start/stop/poll, add `save_email` Activity History rendering.
- **Modify:** `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md` — document 17 tools and Local Backup.
- **Create / Modify Tests:** `tests/unit/core.test.js`, `tests/unit/export.test.js`, `tests/unit/tools.test.js`, `tests/unit/activity.test.js`, `tests/unit/backup-engine.test.js`, `tests/unit/backup-scheduler.test.js`, `tests/unit/routes-client.test.js`, `tests/integration/exchange.integration.test.js`.

---

### Task 1: Config Limits & State Backup Schema (`src/config.js`, `src/state.js`)

**Files:**
- Modify: `src/config.js:4-65`
- Modify: `src/state.js:1-156`
- Test: `tests/unit/core.test.js`

**Interfaces:**
- Consumes: `ExchangeError`, `ERROR_CODES` from `src/errors.js`.
- Produces:
  - `resolveConfig(rawConfig)` in `src/config.js` adds `maxEmailExportMb` (default `50`, clamped `1–100`) and `maxEmailExportBytes` (`maxEmailExportMb * 1024 * 1024`); `DEFAULT_LIMITS.max_email_export_mb = 50`.
  - `defaultBackupDir(homeDir = homedir()) -> string` in `src/state.js` returns `join(homeDir, 'Mail-Assistant-Backup')`.
  - `validateBackupDir(rawDir, { homeDir = homedir() } = {}) -> string` in `src/state.js`: rejects NUL bytes and filesystem roots (`/` or Windows drive roots like `C:\` / `C:/`), expands leading `~` / `~/`, returns trimmed resolved path; throws `ExchangeError(ERROR_CODES.NET_001, ...)` with `details.backupDir` on invalid input.
  - `defaultState()` / `normalizeState(raw, opts)` in `src/state.js` includes `backup: { dir: string, range: 'all' | '90d' | '365d', schedule: 'off' | 'every_6h' | 'daily' | 'weekly', time: 'HH:MM', dayOfWeek: 0..6, scheduleUpdatedAt: string }`.

- [ ] **Step 1: Write failing tests in `tests/unit/core.test.js`**

Add tests asserting:
```js
test('resolveConfig applies max_email_export_mb default (50) and clamps 1..100', () => {
  const def = resolveConfig({})
  assert.equal(def.maxEmailExportMb, 50)
  assert.equal(def.maxEmailExportBytes, 50 * 1024 * 1024)
  assert.equal(resolveConfig({ limits: { max_email_export_mb: 0 } }).maxEmailExportMb, 1)
  assert.equal(resolveConfig({ limits: { max_email_export_mb: 500 } }).maxEmailExportMb, 100)
})

test('validateBackupDir expands ~/ and rejects NUL bytes and filesystem roots', () => {
  assert.equal(validateBackupDir('~/Mail-Backup', { homeDir: '/Users/alice' }), '/Users/alice/Mail-Backup')
  assert.throws(() => validateBackupDir('/'), (e) => e.code === ERROR_CODES.NET_001)
  assert.throws(() => validateBackupDir('C:\\'), (e) => e.code === ERROR_CODES.NET_001)
  assert.throws(() => validateBackupDir('bad\0path'), (e) => e.code === ERROR_CODES.NET_001)
})

test('state backup config normalizes defaults, validates ranges/schedules/time, and round-trips through writeState', async () => {
  // defaultState().backup -> { dir: defaultBackupDir(), range: 'all', schedule: 'off', time: '02:00', dayOfWeek: 0, scheduleUpdatedAt: '' }
  // normalizeState coerces unknown range/schedule/invalid HH:MM/out-of-range dayOfWeek safely to defaults,
  // preserves valid custom backup settings across writeState/readState, and keeps file mode 0600.
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/core.test.js`
Expected: FAIL (`validateBackupDir` not exported / `maxEmailExportMb` is `undefined`).

- [ ] **Step 3: Implement config limit in `src/config.js` and backup state schema in `src/state.js`**

- In `src/config.js`: add `max_email_export_mb: 50` to `DEFAULT_LIMITS` and `Config.limits` (`Schema.number().min(1).max(100).default(50)`), resolve `maxEmailExportMb` and `maxEmailExportBytes`.
- In `src/state.js`: implement `defaultBackupDir`, `validateBackupDir` (handle both POSIX `/` and Windows `^[A-Za-z]:[\\/]*$` roots explicitly regardless of host OS), and `normalizeBackupState(rawBackup, { requireValidDir = false })` wired into `defaultState()` and `normalizeState()`. Validate `time` against `/^([01]\d|2[0-3]):([0-5]\d)$/` (fallback `'02:00'`), `dayOfWeek` clamped/validated integer `0..6` (fallback `0`), `range` in `['all', '90d', '365d']`, `schedule` in `['off', 'every_6h', 'daily', 'weekly']`, `scheduleUpdatedAt` trimmed ISO string or `''`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/core.test.js`
Expected: PASS (all tests in `core.test.js`).

- [ ] **Step 5: Commit**

```bash
git add src/config.js src/state.js tests/unit/core.test.js
git commit -m "feat(config,state): add email export limit and local backup settings schema"
```

---

### Task 2: EWS MIME / Pagination Primitives & Shared `.eml` Export Engine (`src/ews/connection.js`, `src/ews/export.js`)

**Files:**
- Modify: `src/ews/connection.js:625-775`
- Create: `src/ews/export.js`
- Test: `tests/unit/export.test.js`

**Interfaces:**
- Consumes: `assertFolderAllowed` from `src/security/permissions.js`, `fetchMailFolders`, `folderMapById` from `src/ews/folders.js`, `downloadAttachment`, `sanitizeAttachmentName` from `src/ews/attachment.js`, `ExchangeError`, `ERROR_CODES`, `throwIfAborted` from `src/errors.js`.
- Produces:
  - On `createEwsClient(...)` in `src/ews/connection.js`:
    - `getItemExportMeta(emailId, signal) -> Promise<{ id, parentFolderId, subject, receivedTime, internetMessageId, size, attachments: [{ id, name, size, content_type, is_inline }] }>`
    - `getItemMime(emailId, signal) -> Promise<{ id, parentFolderId, subject, receivedTime, internetMessageId, size, mimeBuffer: Buffer }>`
    - `listFolderItemsPage(folderId, { offset = 0, pageSize = 100, sinceIso } = {}, signal) -> Promise<{ items: [{ id, parentFolderId, subject, receivedTime, internetMessageId, size }], moreAvailable: boolean, nextOffset: number, totalCount: number }>`
  - In `src/ews/export.js`:
    - `sanitizeFilenameSegment(raw, fallback = 'untitled', maxLen = 80) -> string`
    - `sanitizeFolderSegments(folderPath) -> string[]`
    - `buildReadableEmlFilename({ subject, receivedTime, hashSeed, includeHash = false }) -> string`
    - `writeBufferAtomic0600(filePath, buffer) -> Promise<void>`
    - `exportEmailMime({ ewsClient, state, limits, args = {}, signal }) -> Promise<{ file_path, file_name, size, subject, folder, content_type: 'message/rfc822', attachments?: [{ attachment_id, file_path, file_name, size }], skipped_attachments?: [{ attachment_id, name, code, reason }] }>`

- [ ] **Step 1: Write failing tests in `tests/unit/export.test.js`**

Write unit tests covering:
1. **Review Focus #1**: `sanitizeFilenameSegment` & `buildReadableEmlFilename` & `sanitizeFolderSegments` neutralize `../`, `CON`, `NUL.txt`, `<>:"/\|?*`, control chars, trailing dots/spaces, 300-char CJK subjects, and always end with `.eml`.
2. **Review Focus #2**: `exportEmailMime` enforces pre-download `Size > maxEmailExportBytes` (`ATT_001`, never calls `getItemMime`), post-download under-reported `mimeBuffer.byteLength > maxEmailExportBytes` (`ATT_001`, writes no file), and empty `mimeBuffer` (`EMAIL_001`, writes no 0-byte file).
3. Folder ACL & `emergencyLock` fail closed with `PERM_001` before calling `getItemMime`.
4. `save_path` behavior: omitted (writes into temp dir `dsh-exchange-eml-*` with readable `.eml` filename, mode `0600`), existing directory or trailing slash (writes inside directory), explicit file path (creates parent dirs and writes atomically).
5. `include_attachments: true` best-effort contract: saves `.eml` + all eligible non-inline attachments (skipping inline attachments, deduplicating filename collisions like `report (2).pdf`), and when one non-inline attachment exceeds `maxAttachmentBytes` or fails with `ATT_001`, still succeeds with `.eml` + eligible attachments and reports the failed one in `skipped_attachments: [{ attachment_id, name, code, reason }]`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/export.test.js`
Expected: FAIL (`Cannot find module '../../src/ews/export.js'`).

- [ ] **Step 3: Implement EWS methods in `src/ews/connection.js` and export engine in `src/ews/export.js`**

- In `src/ews/connection.js`:
  - `getItemExportMeta`: bind with `BasePropertySet.IdOnly` + `[ItemSchema.ParentFolderId, ItemSchema.Subject, ItemSchema.DateTimeReceived, EmailMessageSchema.InternetMessageId, ItemSchema.Size, ItemSchema.Attachments]`.
  - `getItemMime`: bind with `BasePropertySet.IdOnly` + `[ItemSchema.ParentFolderId, ItemSchema.Subject, ItemSchema.DateTimeReceived, EmailMessageSchema.InternetMessageId, ItemSchema.Size, ItemSchema.MimeContent]`; decode `MimeContent.Content` base64 to `Buffer`; if empty throw `ExchangeError(ERROR_CODES.EMAIL_001, ...)`.
  - `listFolderItemsPage`: `ItemView(pageSize, offset)` ordered by `DateTimeReceived` descending, `BasePropertySet.IdOnly` + `[ItemSchema.ParentFolderId, ItemSchema.Subject, ItemSchema.DateTimeReceived, EmailMessageSchema.InternetMessageId, ItemSchema.Size]`, optional `IsGreaterThanOrEqualTo(DateTimeReceived, DateTime.Parse(sinceIso))` filter, returning `moreAvailable: Boolean(res?.MoreAvailable)` and `nextOffset: Number(res?.NextPageOffset ?? (offset + items.length))`.
- In `src/ews/export.js`:
  - Implement cross-platform sanitization (strip `\0`, `[\x00-\x1f\x7f]`, `[<>:"/\\|?*]`, collapse whitespace, trim trailing dots/spaces, prefix `_` for Windows reserved device names `^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i`, truncate cleanly to `maxLen`).
  - `buildReadableEmlFilename`: format UTC date `YYYY-MM-DD` from `receivedTime` (fallback `undated`), join with sanitized subject slug, append `_${shortHash}` (8-hex SHA-256 of `hashSeed`) when `includeHash === true`, suffix `.eml`.
  - `writeBufferAtomic0600`: `mkdir(dirname, { recursive: true, mode: 0o700 })`, write `.tmp` with `mode: 0o600`, `chmod(0o600)`, `rename`, `chmod(0o600)`, unlink `.tmp` on error.
  - `exportEmailMime`: check `email_id`, `emergencyLock`, fetch `getItemExportMeta` + `fetchMailFolders`, verify `assertFolderAllowed`, resolve `maxEmailExportBytes = Number(limits?.maxEmailExportBytes ?? 50 * 1024 * 1024)` and `maxAttachmentBytes = Number(limits?.maxAttachmentBytes ?? 25 * 1024 * 1024)`, check `meta.size > maxEmailExportBytes`, call `getItemMime`, check `mimeBuffer.byteLength` (> 0 and `<= maxEmailExportBytes`), resolve path (`resolveEmlSavePath`), write atomically. When `args.include_attachments === true`, iterate non-inline `meta.attachments` (`!att.is_inline`), check `att.size > maxAttachmentBytes` and call `ewsClient.downloadAttachment`, write collision-free filename in `dirname(emlFilePath)` with `0600`; catch per-attachment `ExchangeError` (rethrow `AbortError`) into `skipped_attachments`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/export.test.js tests/unit/connection.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ews/connection.js src/ews/export.js tests/unit/export.test.js
git commit -m "feat(ews): add MimeContent export engine and paginated folder item listing"
```

---

### Task 3: Generic `@mail` Tool `exchange_save_email` & Activity Logging (`src/tools/index.js`, `src/activity.js`)

**Files:**
- Modify: `src/activity.js:11-86`
- Modify: `src/tools/index.js:1-47`, `src/tools/index.js:1080-1135`
- Test: `tests/unit/tools.test.js`, `tests/unit/activity.test.js`

**Interfaces:**
- Consumes: `exportEmailMime` from `src/ews/export.js`.
- Produces:
  - `TOOL_NAMES` in `src/tools/index.js` includes `'exchange_save_email'` (17 tools total).
  - `ACTION_CATEGORIES.save_email = 'read'` and `SUMMARY_INTEGER_KEYS` includes `'skippedAttachmentCount'` in `src/activity.js`.
  - `exchange_save_email` tool schema:
    - Parameters: `email_id` (required string), `save_path` (optional string), `include_attachments` (boolean, default `false`).
    - Output (`additionalProperties: false`): `{ file_path, file_name, size, subject, folder, content_type, attachments?, skipped_attachments? }`.

- [ ] **Step 1: Write failing tests in `tests/unit/tools.test.js` and `tests/unit/activity.test.js`**

- In `tests/unit/activity.test.js`: assert `ACTION_CATEGORIES` covers all 17 actions including `save_email: 'read'` and `formatActivityRecord` preserves `fileName`, `size`, `subject`, `attachmentCount`, `skippedAttachmentCount` while stripping `mimeBuffer`/`body_text`/`content_base64`.
- In `tests/unit/tools.test.js`:
  - Update expected tool list to 17 tools including `'exchange_save_email'`; extend `makeFakeEwsClient()` with `getItemExportMeta` and `getItemMime`.
  - Execute `exchange_save_email` (both with `include_attachments: false` and `include_attachments: true`) and assert returned schema, file creation on disk, audit/activity entries, and `emergencyLock` / folder ACL denial (`PERM_001`).
  - Assert `exchange_save_email` description and the `exchange_save_email` line in `EXCHANGE_SYSTEM_PROMPT` are strictly generic (do not reference Jira or third-party workflows).

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/unit/tools.test.js tests/unit/activity.test.js`
Expected: FAIL (`TOOL_NAMES` has 16 tools; `save_email` missing).

- [ ] **Step 3: Wire `save_email` into `src/activity.js` and `exchange_save_email` into `src/tools/index.js`**

- Add `save_email: 'read'` and `'skippedAttachmentCount'` to `src/activity.js`.
- Add `exchange_save_email` in `src/tools/index.js` right next to `exchange_download_attachment`, gated behind `@mail` scope and `runAudited({ action: 'save_email', ... })`, logging safe summary (`fileName`, `size`, `subject`, `attachmentCount`, `skippedAttachmentCount`).
- Add one generic bullet to `EXCHANGE_SYSTEM_PROMPT`: `- Use \`exchange_save_email\` to save an email in its original \`.eml\` format to disk (optionally saving non-inline attachments alongside via \`include_attachments: true\`), and \`exchange_download_attachment\` to save an individual attachment.`

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/tools.test.js tests/unit/activity.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/activity.js src/tools/index.js tests/unit/tools.test.js tests/unit/activity.test.js
git commit -m "feat(tools): add generic exchange_save_email tool with activity logging"
```

---

### Task 4: Local Retention-Only Backup Index & Engine (`src/backup/index-store.js`, `src/backup/engine.js`)

**Files:**
- Create: `src/backup/index-store.js`
- Create: `src/backup/engine.js`
- Test: `tests/unit/backup-engine.test.js`

**Interfaces:**
- Consumes: `fetchMailFolders` from `src/ews/folders.js`, `isFolderAllowed` from `src/security/permissions.js`, `sanitizeFolderSegments`, `buildReadableEmlFilename`, `writeBufferAtomic0600` from `src/ews/export.js`, `ExchangeError`, `ERROR_CODES`, `isAbortError`, `throwIfAborted` from `src/errors.js`.
- Produces:
  - In `src/backup/index-store.js`:
    - `BACKUP_INDEX_FILENAME = '.mail-assistant-backup-index.jsonl'`
    - `loadBackupIndex(backupDir) -> Promise<{ byEmailId: Map, byMessageId: Map, hasBackedUpFile(emailId, internetMessageId): Promise<boolean>, append(entry): Promise<void> }>`
  - In `src/backup/engine.js`:
    - `rangeToSinceIso(range, now) -> string | undefined` (`'90d'` -> 90 days ago, `'365d'` -> 365 days ago, `'all'` -> `undefined`)
    - `runLocalBackup({ ewsClient, readLiveState, limits, backupDir, range = 'all', signal, now = new Date(), onProgress }) -> Promise<{ outcome: 'ok' | 'partial' | 'stopped', savedCount, skippedCount, failedCount, totalBytes, foldersScanned, failures: [{ emailId, folder, code, message }] }>`

- [ ] **Step 1: Write failing tests in `tests/unit/backup-engine.test.js`**

Write tests asserting:
1. Backs up only folders permitted by `state.access` (whitelist & blacklist), preserves folder hierarchy + `<YYYY-MM>/<YYYY-MM-DD>_<subject>_<shortHash>.eml` layout, writes `.eml` and index with mode `0600`, never deletes or mutates server items, and retains local `.eml` files when emails disappear from subsequent Exchange scans.
2. Pagination: iterates multiple pages (`moreAvailable: true` -> `false`) and passes `sinceIso` for `'90d'` / `'365d'` and `undefined` for `'all'`.
3. **Review Focus #3**: Dual-key deduplication — moving an email to another permitted folder (new `emailId`, same `internetMessageId`) skips re-download while the indexed `.eml` still exists; if that local `.eml` file is removed from disk, the next run detects the missing file and re-downloads it without touching other `.eml` files.
4. Per-item failure isolation: an oversized email (`ATT_001`) or single missing item (`EMAIL_001`) is recorded in `failures` (capped at 20, metadata only) with `outcome: 'partial'` while remaining emails succeed.
5. **Review Focus #4**:
   - Toggling `emergencyLock: true` in `readLiveState()` mid-run halts before the next page/folder with `ExchangeError(ERROR_CODES.PERM_001)` while keeping all already-saved `.eml` files & index lines intact.
   - A corrupt/truncated JSON line in `.mail-assistant-backup-index.jsonl` is skipped gracefully without crashing `loadBackupIndex`.
   - Aborting via `AbortController` throws `AbortError` (or returns cleanly on next resume without re-downloading already-indexed items); `AUTH_001` aborts immediately.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/backup-engine.test.js`
Expected: FAIL (`Cannot find module '../../src/backup/engine.js'`).

- [ ] **Step 3: Implement `src/backup/index-store.js` and `src/backup/engine.js`**

- `src/backup/index-store.js`:
  - Normalize `internetMessageId` (`trim().toLowerCase()`).
  - Parse existing `.mail-assistant-backup-index.jsonl` line-by-line, skipping blank or malformed JSON lines.
  - `hasBackedUpFile(emailId, internetMessageId)`: check `byEmailId` or non-empty `byMessageId`; if found, verify `access(join(backupDir, entry.relativePath))` succeeds (if `ENOENT`, return `false` so engine re-downloads).
  - `append(entry)`: ensure `backupDir` (`0700`), append JSONL line (`0600`), update both in-memory maps.
- `src/backup/engine.js`:
  - Before starting and before every folder & page: call `readLiveState()` and fail immediately with `PERM_001` if `liveState.access.emergencyLock === true`; also verify `isFolderAllowed(folder.path, liveState.access).allowed` so live ACL changes take effect immediately.
  - For each unindexed item: resolve `maxExportBytes = Number(limits?.maxEmailExportBytes ?? 50 * 1024 * 1024)`, check `item.size > maxExportBytes` (`ATT_001` -> record failure, continue); call `ewsClient.getItemMime(item.id, signal)`; check `mimeBuffer.byteLength > maxExportBytes`; compute relative path `<sanitizedFolder>/<YYYY-MM>/<YYYY-MM-DD>_<subject>_<shortHash>.eml`; `writeBufferAtomic0600`; `index.append(...)`; report progress via `onProgress`.
  - Rethrow `AbortError`, `AUTH_001`, and `emergencyLock` (`PERM_001`); isolate all other per-item errors into `failures` (cap 20 entries, sanitize messages, never log body/MIME).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/backup-engine.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/backup/index-store.js src/backup/engine.js tests/unit/backup-engine.test.js
git commit -m "feat(backup): add dual-key backup index and retention-only local backup engine"
```

---

### Task 5: Backup Status Store, Single-Flight Controller & In-Process Scheduler (`src/backup/scheduler.js`, `index.js`)

**Files:**
- Create: `src/backup/scheduler.js`
- Modify: `index.js:1-42`
- Test: `tests/unit/backup-scheduler.test.js`, `tests/unit/tools.test.js`

**Interfaces:**
- Consumes: `readState`, `getPassword`, `validateBackupDir`, `defaultBackupDir` from `src/state.js`, `createEwsClient` from `src/ews/connection.js`, `createAuditLogger` from `src/security/audit.js`, `runLocalBackup` from `src/backup/engine.js`.
- Produces:
  - In `src/backup/scheduler.js`:
    - `computeScheduledSlot(backupCfg, now) -> { slotKey: string, slotTime: Date } | null`
    - `computeNextScheduledAt(backupCfg, now) -> string | null` (ISO timestamp)
    - `readBackupStatus(statusPath) -> Promise<BackupStatus>` / `writeBackupStatus(statusPath, status) -> Promise<BackupStatus>`
    - `createBackupController({ ctx, config, statePath, statusPath, auditPath, env, clientFactory, getPasswordFn, nowFn, startupDelayMs = 15000, tickIntervalMs = 60000 })` returning:
      - `getSnapshot() -> Promise<{ running, trigger, phase, currentFolder, processedCount, savedCount, skippedCount, failedCount, startedAt, lastRun, nextScheduledAt }>`
      - `startManual() -> Promise<{ accepted: true, statusCode: 202 } | { accepted: false, statusCode: 401 | 403 | 409 | 400, error, message }>`
      - `stop() -> { ok: true, stopping: boolean }`
      - `tickScheduled() -> Promise<{ triggered: boolean, reason?: string }>`
      - `startScheduler() -> () => void` (returns disposer)
      - `dispose() -> void`

- [ ] **Step 1: Write failing tests in `tests/unit/backup-scheduler.test.js`**

Write tests covering:
1. `computeScheduledSlot` & `computeNextScheduledAt` for `'off'`, `'every_6h'` (slots `00:00`, `06:00`, `12:00`, `18:00` local), `'daily'` at `HH:MM`, and `'weekly'` at `dayOfWeek` + `HH:MM`.
2. **Review Focus #5**:
   - Enabling/editing `daily 02:00` at `14:00` (`scheduleUpdatedAt = 14:00`) returns `triggered: false` on `tickScheduled()` at `14:01`, waiting until tomorrow `02:00`.
   - Missed-window startup catch-up: `scheduleUpdatedAt` was yesterday, `lastScheduledSlot` is older than today's `02:00`, and DSH launches at `09:30` -> `tickScheduled()` triggers once and records `lastScheduledSlot`.
   - Failure slot rules: transient `NET_001` schedules bounded retry (`retryCount` up to `2`, `nextRetryAt = now + 15min`) then consumes `lastScheduledSlot` after exhausting retries; `AUTH_001`, `PERM_001` (`emergencyLock`), and user `stop()` consume `lastScheduledSlot` immediately (never retry).
3. Single-flight mutex: `startManual()` while a run is active returns `{ accepted: false, statusCode: 409 }`; `tickScheduled()` while manual run is active returns `{ triggered: false, reason: 'already_running' }`.
4. Audit separation: backup runs append `action: 'local_backup'` to `audit.jsonl` and persist `backup-status.json` (`0600`), without creating/writing `activity.jsonl`.
5. Headless compatibility (`index.js`): `apply(ctx)` without `webServer` does NOT start the scheduler and activates cleanly; `apply(ctx)` with `webServer + connection + credentials` mounts the scheduler + routes sharing the same controller and disposes timer on `ctx.effect` teardown.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/backup-scheduler.test.js`
Expected: FAIL (`Cannot find module '../../src/backup/scheduler.js'`).

- [ ] **Step 3: Implement `src/backup/scheduler.js` and wire into `index.js`**

- Implement local-clock slot keys (`YYYY-MM-DD-H00|06|12|18` for `every_6h`, `YYYY-MM-DD` for `daily`, `YYYY-Www-d` or slot-date `YYYY-MM-DD` for `weekly`) and `slotTime >= Date.parse(scheduleUpdatedAt)` guard.
- In `createBackupController`:
  - `startManual()` validates `state.account.serverUrl`, password (`401`), `state.access.emergencyLock` (`403`), `validateBackupDir` (`400`), and mutex (`409`), then kicks off the async job (not awaited by HTTP caller so `POST /api/backup/start` returns `202` immediately).
  - Persist `backup-status.json` (`0600`, atomic write) on job completion with `{ lastRunAt, lastTrigger, lastOutcome, lastErrorCode, lastErrorMessage, savedCount, skippedCount, failedCount, totalBytes, backupDir, failures, lastScheduledSlot, retrySlot, retryCount, nextRetryAt }`.
  - In `startScheduler()`: schedule one startup check after `startupDelayMs` and recurring `setInterval` every `tickIntervalMs` (call `.unref?.()` on timers; clear both in disposer and abort any active job on `dispose()`).
- In `index.js`: inside `ctx.inject(['webServer', 'connection', 'credentials'], (webCtx) => { ... })`, create `backupController`, start its scheduler inside `webCtx.effect` (disposing on teardown), and pass `backupController` to `registerExchangeRoutes`. Keep top-level `export const inject = ['tools', 'sessionProjections', 'systemPrompt']` untouched.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/backup-scheduler.test.js tests/unit/tools.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/backup/scheduler.js index.js tests/unit/backup-scheduler.test.js
git commit -m "feat(backup): add single-flight backup controller and Cordis scheduler"
```

---

### Task 6: Backend Backup HTTP Routes & Compact Frontend UI (`src/routes.js`, `client.js`)

**Files:**
- Modify: `src/routes.js:19-499`
- Modify: `client.js:12-400`, `client.js:1990-2620`, `client.js:3570-3695` (plus Activity History item formatter)
- Test: `tests/unit/routes-client.test.js`

**Interfaces:**
- Consumes: `createBackupController` from `src/backup/scheduler.js`, `defaultBackupDir`, `validateBackupDir` from `src/state.js`.
- Produces:
  - `ROUTE_PATHS` in `src/routes.js` adds:
    - `backupStatus: '/dsh-exchange/api/backup/status'` (`GET`)
    - `backupStart: '/dsh-exchange/api/backup/start'` (`POST`)
    - `backupStop: '/dsh-exchange/api/backup/stop'` (`POST`)
  - `GET /dsh-exchange/api/status` adds `backup`, `defaultBackupDir`, `backupStatus`, and `limits.max_email_export_mb`.
  - `POST /dsh-exchange/api/save` accepts optional `backup: { dir, range, schedule, time, dayOfWeek }`, validates `dir` (`400` on root/invalid), updates `scheduleUpdatedAt` to `nowIso` whenever `schedule`, `time`, or `dayOfWeek` changes, and preserves `current.backup` on `reset: true`.

- [ ] **Step 1: Write failing tests in `tests/unit/routes-client.test.js`**

Add tests covering:
1. Route guards & semantics:
   - Trust fence (`403`), method checks (`405`), `content-type` (`415`), `cache-control: no-store` on `/api/backup/status`, `/api/backup/start`, `/api/backup/stop`.
   - **Review Focus #5**: `POST /api/save` rejects root `backup.dir: "/"` with `400`; persists valid `backup` config and stamps `scheduleUpdatedAt` only when schedule fields change; `POST /api/save { reset: true }` resets `access` while preserving `backup`.
   - `POST /api/backup/start` returns `202` when accepted, `409` when already running, `403` when `emergencyLock: true`, `401` when password missing; `POST /api/backup/stop` returns `200` and aborts active run; `GET /api/backup/status` returns live progress + `lastRun`.
2. `client.js` UI tests (in existing vm/React test harness):
   - Configuration tab still has only 2 tabs (`tabSettings`, `tabHistory`), renders the compact **Local Backup / 本地备份** card with directory, range, schedule (`off`/`every_6h`/`daily`/`weekly`), conditional time/weekday inputs, last-run summary, and Back Up Now / Stop button.
   - Saving includes `backup` payload in `POST dsh-exchange/api/save`; clicking Back Up Now calls `POST dsh-exchange/api/backup/start`; running state renders Stop button calling `POST dsh-exchange/api/backup/stop`.
   - Activity History tab renders `save_email` records cleanly with localized `act_save_email` label (`保存邮件原件` / `Save Email (.eml)`), filename, and size.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/routes-client.test.js`
Expected: FAIL (`ROUTE_PATHS.backupStatus` undefined / missing UI strings).

- [ ] **Step 3: Implement backup routes in `src/routes.js` and compact UI card in `client.js`**

- In `src/routes.js`:
  - Accept optional `backupController` (creating a default non-scheduled instance via `createBackupController` if omitted so existing unit tests calling `registerExchangeRoutes` directly continue working seamlessly).
  - Update `httpStatusForError` so `ERROR_CODES.NET_001` with `err.details?.backupDir !== undefined` maps to HTTP `400` (not `502`).
  - Extend `/api/status` (falling back `config.maxEmailExportMb ?? 50`) and `/api/save` (reusing `validateBackupDir` when `body.backup?.dir` is supplied, stamping `scheduleUpdatedAt` when schedule fields change, preserving `current.backup` on `reset: true`, and returning updated `backupStatus`).
  - Register `GET /api/backup/status`, `POST /api/backup/start`, `POST /api/backup/stop` with `checkTrustFence`, method checks, `readBoundedJsonBody` (for `POST`), and `no-store`.
- In `client.js`:
  - Add bilingual EN/ZH strings for Local Backup card, schedule options, status states, errors, `act_save_email`, and `limitsSummary` export limit.
  - Hydrate backup form fields and `backupStatus` from `GET dsh-exchange/api/status`, include `backup` fields in `makeFormSnapshot` and `handleSave` payload.
  - Poll `GET dsh-exchange/api/backup/status` every `2000ms` only while `backupStatus?.running === true` (clean up interval on unmount or completion).
  - Render compact Local Backup `<section className="dsh-ex-card">` inside Configuration tab right below Folder Access Policy; disable Back Up Now when `emergencyLock`, `!serverUrl`, `!passwordSet`, or unsaved backup dir/account edits are pending (with clear hint).
  - Format `save_email` items cleanly in Activity History card renderer.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/routes-client.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/routes.js client.js tests/unit/routes-client.test.js
git commit -m "feat(ui,routes): add local backup HTTP API and compact UI controls"
```

---

### Task 7: Wire-Level Integration Test & Bilingual Documentation

**Files:**
- Modify: `tests/integration/exchange.integration.test.js`
- Modify: `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`

**Interfaces:**
- Consumes: `exportEmailMime` from `src/ews/export.js`, `runLocalBackup` from `src/backup/engine.js`, `createEwsClient` from `src/ews/connection.js`.
- Produces: End-to-end wire verification of `ews-javascript-api` `MimeContent` + paginated `FindItem` + updated bilingual docs passing `tests/unit/manifest.test.js`.

- [ ] **Step 1: Extend wire-level integration test in `tests/integration/exchange.integration.test.js`**

- Extend the local HTTPS + NTLM + gzip SOAP mock server:
  - When `GetItem` requests `item:MimeContent`, return a valid Base64-encoded RFC 822 `.eml` payload inside `<t:MimeContent CharacterSet="UTF-8">...</t:MimeContent>` along with `<t:Size>` and `<t:InternetMessageId>`.
  - Support `IndexedPagingOffset` pagination on `FindItem` returning 2 pages when `MaxEntriesReturned` is smaller than total items.
- Assert end-to-end:
  - `exportEmailMime` writes a valid `.eml` file (`0600`) whose raw bytes decode to the exact RFC 822 message (with headers and body), and rejects restricted folder `人事资料` with `PERM_001`.
  - `runLocalBackup` backs up permitted folders into `<folder>/<YYYY-MM>/<file>.eml`, skips already-backed-up messages on a second run (`savedCount === 0, skippedCount >= 1`), and `observed.sawSend === false`.

- [ ] **Step 2: Run integration test to verify**

Run: `npm run test:integration`
Expected: PASS (local wire integration test passes, live opt-in test skipped).

- [ ] **Step 3: Update bilingual docs (`README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`)**

- Update tool count badges/headings from `16` to `17` and add `exchange_save_email` (strictly generic description: save original `.eml` + optional attachments) to the tool table.
- Document the compact Local Backup section (`.eml` format, Outlook drag-back compatibility note, retention-only behavior, reuses folder ACL & Emergency Lock, manual + scheduled with startup catch-up, `max_email_export_mb` limit).
- Keep `docs/DETAIL.md` and `docs/DETAIL.zh.md` compliant with `tests/unit/manifest.test.js` rules (pure Markdown, no raw HTML/badges/relative README links).

- [ ] **Step 4: Run full verification suite**

Run: `npm test && npm run test:integration`
Expected: All unit tests PASS and local integration test PASS with zero regressions.

- [ ] **Step 5: Commit**

```bash
git add tests/integration/exchange.integration.test.js README.md README.zh-CN.md docs/DETAIL.md docs/DETAIL.zh.md
git commit -m "test,docs: add EWS MimeContent wire test and document email export & local backup"
```
