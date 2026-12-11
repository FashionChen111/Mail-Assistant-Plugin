# Local Backup History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated rolling local backup history store (`backup-history.jsonl`), trust-fenced query/clear HTTP endpoints, and a dedicated 3rd **Backup History** tab in `client.js` matching **Agent Activity History**, while excluding `local_backup` audit rows from **Agent Activity History**.

**Architecture:** Mirror the proven `src/activity.js` JSONL store pattern in a new `src/backup/history.js` module (`0600` mode, per-path write queue, 200-entry compaction, `clearedAt` watermark, legacy `audit.jsonl` `local_backup` merge). Record every completed/interrupted backup run from `src/backup/scheduler.js` (capturing `foldersScanned`, `range`, and `outcome: 'denied'` on `PERM_001`), expose `GET /dsh-exchange/api/backup/history` and `POST /dsh-exchange/api/backup/history/clear` in `src/routes.js`, and add the 3rd **Backup History** tab (plus a quick **View History** jump button in the Local Backup card) in `client.js`.

**Tech Stack:** Node.js ESM (`^22.19.0 || >=24`), `node:test`, classic React `client.js` (`window.__ModuleLoader__.load`, `require('react')` only, zero new dependencies).

**Spec:** `docs/superpowers/specs/2026-12-11-backup-history-design.md`

## Global Constraints

- Target branch `main`: DSH `>=0.2.2-rc.3 <0.3.0`, Node `^22.19.0 || >=24`.
- Zero new runtime or dev npm dependencies; never commit `dist/ews.cjs` onto `main`.
- Draft-only & recoverable-delete-only invariants remain intact (`Send`, `SendAndSaveCopy`, `Reply` must never appear in `src/`).
- `backup-history.jsonl` written with mode `0600` (parent dir `0700`), serialized per-path write queue, atomic compaction, rolling cap `200`, and strict metadata allowlist (never persist passwords, email bodies, subjects, or raw MIME bytes).
- Clearing Backup History writes only a `clearedAt` watermark to `backup-history.jsonl`; it MUST NEVER delete `.eml` files, `.mail-assistant-backup-index.jsonl`, `backup-status.json` scheduling slots/retry state, or `audit.jsonl`.
- `local_backup` entries in `audit.jsonl` MUST NEVER appear in **Agent Activity History**.
- Both new HTTP routes enforce `checkTrustFence`, strict HTTP methods (`405`), `content-type: application/json` (`415`) + 64 KiB body cap (`413`) on `POST`, and `cache-control: no-store`.
- `client.js` remains a classic `window.__ModuleLoader__.load` script using `require('react')` only, relative URLs `dsh-exchange/api/...`, `--dsw-alias-*` styling tokens, and bilingual EN/ZH copy.
- `index.js` top-level `export const inject` must NOT require `credentials` or `webServer` so headless/ACP profiles activate cleanly.

## Review Focus

1. **Audit-merge deduplication & clock-skew watermark clear**: a backup run written to both `backup-history.jsonl` and `audit.jsonl` with the same `ts` must appear once (`source: 'backup'`), and `clear()` must hide prior entries from both files without resurrecting older `audit.jsonl` rows past the 200-entry rolling cap -> pinned in **Task 1**.
2. **`local_backup` isolation from Agent Activity History**: `audit.jsonl` entries with `action: 'local_backup'` must never appear in `readActivityHistory` items or stats, while real Agent actions continue merging cleanly -> pinned in **Task 1**.
3. **Non-destructive Clear History**: `POST /dsh-exchange/api/backup/history/clear` must preserve `audit.jsonl`, `backup-status.json` (`lastScheduledSlot`, `retryCount`, `lastRunAt`), `.mail-assistant-backup-index.jsonl`, and `.eml` files -> pinned in **Task 1, Task 2, Task 3**.
4. **Corrupt JSONL tolerance, `ENOENT` empty state, and secret/body redaction**: truncated/malformed JSONL lines must be skipped cleanly, missing files must return zeroed stats, and `password`/`body_text`/`mimeBuffer`/`subject` fields must be stripped -> pinned in **Task 1**.
5. **`PERM_001` denied outcome, live-run completion refresh, and `404` fallback**: a backup blocked/interrupted by `emergencyLock` (`PERM_001`) must record `outcome: 'denied'` in `backup-history.jsonl` (and consume the scheduled slot), finishing a live backup in `client.js` must silently refresh backup history, and `404` on `/api/backup/history` must show a clear restart notice -> pinned in **Task 2 & Task 3**.

---

## File Structure

- **Create:** `src/backup/history.js` — `0600` rolling JSONL backup history logger, watermark clear, legacy `audit.jsonl` `local_backup` merger, filter/search/pagination, and aggregate KPI stats.
- **Modify:** `src/activity.js` — exclude `action === 'local_backup'` when merging `audit.jsonl` inside `readActivityHistory`.
- **Modify:** `src/backup/scheduler.js` — track `foldersScanned`, map `PERM_001` to `lastOutcome = 'denied'`, and log every completed/interrupted run to `backup-history.jsonl`.
- **Modify:** `index.js` — pass `backupHistoryPath` (`join(config.dataDir, 'backup-history.jsonl')`) to `createBackupController` and `registerExchangeRoutes`.
- **Modify:** `src/routes.js` — add `backupHistory` & `backupHistoryClear` routes to `ROUTE_PATHS`, return `backupHistoryCount` on `/api/status`, and register the 2 trust-fenced routes.
- **Modify:** `client.js` — expand segmented tabs to 3 (`settings`, `history`, `backup-history`), build the **Backup History** tab UI (KPIs, filter chips, search, expandable failure details, Load More, 2-step Clear, 404 fallback), add **View History** shortcut + live-finish refresh in Local Backup card, and add `backupOutcomeDenied` styling/copy.
- **Modify:** `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md` — document the **Backup History** tab and `backup-history.jsonl`.
- **Create / Modify Tests:** `tests/unit/backup-history.test.js`, `tests/unit/activity.test.js`, `tests/unit/backup-scheduler.test.js`, `tests/unit/routes-client.test.js`.

---

### Task 1: Backup History JSONL Store & Activity History Isolation (`src/backup/history.js`, `src/activity.js`)

**Files:**
- Create: `src/backup/history.js`
- Modify: `src/activity.js:355-380`
- Test: `tests/unit/backup-history.test.js`, `tests/unit/activity.test.js`

**Interfaces:**
- Consumes: Node built-ins (`node:crypto`, `node:fs/promises`, `node:path`).
- Produces:
  - In `src/backup/history.js`:
    - `MAX_BACKUP_HISTORY_ENTRIES = 200`
    - `formatBackupHistoryRecord(entry = {}) -> BackupHistoryRecord`:
      `{ id, ts, startedAt, elapsedMs, trigger: 'manual' | 'scheduled', outcome: 'ok' | 'partial' | 'stopped' | 'error' | 'denied', errorCode: string | null, errorMessage: string, range: 'all' | '90d' | '365d' | '', backupDir: string, savedCount: number, skippedCount: number, failedCount: number, totalBytes: number, foldersScanned: number, failures: [{ emailId, folder, code, message }], source: 'backup' | 'audit' }`
    - `createBackupHistoryLogger(backupHistoryPath, { auditPath = null, maxEntries = 200, compactThreshold = maxEntries + 50 } = {}) -> { path, log(entry): Promise<BackupHistoryRecord>, clear(nowIso?): Promise<{ clearedAt: string }> }`
    - `readBackupHistory({ backupHistoryPath, auditPath, limit = 50, offset = 0, filter = 'all', q = '', maxEntries = 200 } = {}) -> Promise<{ items: BackupHistoryRecord[], total: number, unfilteredTotal: number, hasMore: boolean, stats: { totalRuns, totalSaved, totalBytes, issueRuns, manualRuns, scheduledRuns } }>`
  - In `src/activity.js`:
    - `readActivityHistory` ignores `audit.jsonl` rows where `row.action === 'local_backup'`.

- [ ] **Step 1: Write failing tests in `tests/unit/backup-history.test.js` and `tests/unit/activity.test.js`**

- In `tests/unit/backup-history.test.js`, cover:
  1. `formatBackupHistoryRecord` preserves allowed metadata, caps `failures` at 20 metadata-only entries (200-char single-line messages), and strips `password`, `body_text`, `mimeBuffer`, `subject`, `content_base64` (**Review Focus #4**).
  2. `createBackupHistoryLogger` writes `0600` JSONL (`0700` dir), serializes concurrent `log()` calls without line corruption, and compacts atomically past `compactThreshold` keeping the newest `maxEntries` (`200` default).
  3. `readBackupHistory` returns clean empty result (`total: 0`, all `stats` zero) on `ENOENT` (**Review Focus #4**), skips corrupt/truncated JSONL lines, merges legacy `audit.jsonl` rows with `action === 'local_backup'` (ignoring other actions like `read_email`), maps audit `outcome`/`code` (`ok`+`PARTIAL` -> `'partial'`, `error`+`ABORTED` -> `'stopped'`, `denied` -> `'denied'`, `error` -> `'error'`), and deduplicates shared `ts` keeping `source: 'backup'` (**Review Focus #1**).
  4. Filtering (`all`, `manual`, `scheduled`, `ok`, `partial`, `failed` matching `error`/`denied`/`stopped`), case-insensitive search `q` (across `backupDir`, `range`, `errorCode`, `errorMessage`, and `failures` `folder`/`code`/`message`), pagination (`limit`, `offset`, `hasMore`), and aggregate `stats` (`totalRuns`, `totalSaved`, `totalBytes`, `issueRuns`, `manualRuns`, `scheduledRuns`).
  5. `clear()` writes `{ _meta: 'cleared', clearedAt }` atomically (`0600`), hides prior records from both `backup-history.jsonl` and `audit.jsonl` (including under backward clock skew and preventing resurrection past rolling cap, **Review Focus #1**), while leaving `audit.jsonl` untouched (**Review Focus #3**).
- In `tests/unit/activity.test.js`, add assertion (**Review Focus #2**): when `audit.jsonl` contains both `read_email` and `local_backup` rows, `readActivityHistory` returns `read_email` and excludes `local_backup` from both `items` and `stats`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/unit/backup-history.test.js tests/unit/activity.test.js`
Expected: FAIL (`Cannot find module '../../src/backup/history.js'` and `local_backup` still merged in `activity.test.js`).

- [ ] **Step 3: Implement `src/backup/history.js` and update `src/activity.js`**

- In `src/backup/history.js`: follow `src/activity.js`'s exact concurrency queue (`pathQueues`), `atomicWriteFile0600`, `parseJsonlSafe`, `maybeCompact`, and clock-skew-safe `clear()` watermark pattern. For `audit.jsonl` rows with `row.action === 'local_backup'`: map `outcome` via `row.outcome === 'denied' ? 'denied' : row.code === 'ABORTED' ? 'stopped' : row.code === 'PARTIAL' ? 'partial' : row.outcome === 'ok' ? 'ok' : 'error'`, set `savedCount: nonNegInt(row.count)`, `source: 'audit'`, `trigger: 'manual'` (or `''` — use `''` for unknown legacy trigger so `manual`/`scheduled` filters don't misclassify legacy audit rows; allow `trigger` enum `['manual', 'scheduled', '']` where `''` renders as generic Local Backup in UI). Deduplicate `audit.jsonl` rows against `backup-history.jsonl` by `ts` (exact ISO string match).
- In `src/activity.js`: inside `readActivityHistory`'s `auditRaw` loop, add `if (row.action === 'local_backup') continue` (and also skip `row.action === 'local_backup'` in `clear()`? No, keep `clear()`'s max-epoch scan unchanged so clock skew safety stays conservative).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/backup-history.test.js tests/unit/activity.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/backup/history.js src/activity.js tests/unit/backup-history.test.js tests/unit/activity.test.js
git commit -m "feat(backup): add rolling backup-history.jsonl store and exclude local_backup from activity history"
```

---

### Task 2: Scheduler History Recording, `PERM_001` Denied Outcome & `index.js` Wiring (`src/backup/scheduler.js`, `index.js`)

**Files:**
- Modify: `src/backup/scheduler.js:350-585`
- Modify: `index.js:12-50`
- Test: `tests/unit/backup-scheduler.test.js`

**Interfaces:**
- Consumes: `createBackupHistoryLogger` from `src/backup/history.js`.
- Produces:
  - `createBackupController({ ..., backupHistoryPath = join(dirname(statusPath), 'backup-history.jsonl') })` appends one `BackupHistoryRecord` to `backupHistoryPath` at the end of every `launchRun` execution (including `ok`, `partial`, `stopped`, `error`, and `denied` for `PERM_001`), capturing `foldersScanned`, `range`, `elapsedMs`, `startedAt`, `backupDir`, counts, `totalBytes`, `errorCode`, `errorMessage`, and `failures`.
  - When `launchRun` catches `ERROR_CODES.PERM_001`, sets `lastOutcome = 'denied'` (already in `VALID_OUTCOMES`) and consumes `lastScheduledSlot` immediately on scheduled runs.
  - `index.js` passes `backupHistoryPath = join(config.dataDir, 'backup-history.jsonl')` to both `createBackupController` and `registerExchangeRoutes` while keeping top-level `export const inject = ['tools', 'sessionProjections', 'systemPrompt']` unchanged.

- [ ] **Step 1: Write failing tests in `tests/unit/backup-scheduler.test.js`**

Add tests covering:
1. Manual and scheduled runs append full records (`trigger`, `outcome`, `range`, `backupDir`, `savedCount`, `skippedCount`, `failedCount`, `totalBytes`, `foldersScanned`, `elapsedMs`, `startedAt`, `failures`) to `backup-history.jsonl` (`0600`) across multiple consecutive runs while still leaving `activity.jsonl` untouched.
2. **Review Focus #5**: Mid-run `emergencyLock` (`PERM_001`) records `outcome: 'denied'` and `errorCode: 'PERM_001'` in both `backup-status.json` and `backup-history.jsonl`, and consumes `lastScheduledSlot` immediately on scheduled runs (update existing assertion at `tests/unit/backup-scheduler.test.js:280` from `'error'` to `'denied'`).
3. **Review Focus #3**: Clearing `backup-history.jsonl` via `createBackupHistoryLogger(backupHistoryPath).clear()` does NOT disturb `backup-status.json` (`lastScheduledSlot`, `retryCount`, `lastRunAt`) or cause a duplicate scheduled run in the same slot.
4. `index.js` passes `backupHistoryPath` into `createBackupController` and `registerExchangeRoutes` without changing top-level `inject` (headless activation still passes).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/backup-scheduler.test.js`
Expected: FAIL (`backup-history.jsonl` not created / `PERM_001` recorded as `'error'` instead of `'denied'`).

- [ ] **Step 3: Implement history recording in `src/backup/scheduler.js` and wiring in `index.js`**

- In `src/backup/scheduler.js`:
  - Import `createBackupHistoryLogger` from `./history.js`.
  - Initialize `const resolvedBackupHistoryPath = backupHistoryPath || join(dirname(statusPath), 'backup-history.jsonl')` and `const backupHistoryLogger = createBackupHistoryLogger(resolvedBackupHistoryPath, { auditPath })`.
  - Track `foldersScanned: 0` on `runState` and assign `runState.foldersScanned = nonNegInt(result?.foldersScanned)` after `runLocalBackup` succeeds.
  - In `launchRun`'s `catch` block: set `lastOutcome = lastErrorCode === ERROR_CODES.PERM_001 ? 'denied' : 'error'`.
  - In `launchRun`'s `finally` block (in its own `try/catch` alongside `writeBackupStatus` and `auditLogger.log`, before releasing `activeRun = null`): call `await backupHistoryLogger.log({ ts: finishDate.toISOString(), startedAt: runState.startedAt, elapsedMs, trigger, outcome: lastOutcome, errorCode: lastErrorCode, errorMessage: lastErrorMessage, range, backupDir, savedCount: runState.savedCount, skippedCount: runState.skippedCount, failedCount: runState.failedCount, totalBytes: runState.totalBytes, foldersScanned: runState.foldersScanned, failures })`.
- In `index.js`: compute `const backupHistoryPath = join(config.dataDir, 'backup-history.jsonl')` and pass it into `createBackupController` and `registerExchangeRoutes`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/backup-scheduler.test.js tests/unit/backup-history.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/backup/scheduler.js index.js tests/unit/backup-scheduler.test.js
git commit -m "feat(backup): record backup runs to backup-history.jsonl and classify PERM_001 as denied"
```

---

### Task 3: Backup History HTTP Routes & Dedicated 3rd Tab UI (`src/routes.js`, `client.js`)

**Files:**
- Modify: `src/routes.js:20-230`, `src/routes.js:625-665`
- Modify: `client.js` (EN/ZH dictionaries, state/hooks, segmented tabs, Backup History tabpanel, Local Backup card shortcut + live-finish refresh)
- Test: `tests/unit/routes-client.test.js`, `tests/unit/backup-scheduler.test.js`

**Interfaces:**
- Consumes: `createBackupHistoryLogger`, `readBackupHistory` from `src/backup/history.js`.
- Produces:
  - `ROUTE_PATHS` in `src/routes.js` adds:
    - `backupHistory: '/dsh-exchange/api/backup/history'` (`GET`, query params `limit`, `offset`, `filter`, `q`)
    - `backupHistoryClear: '/dsh-exchange/api/backup/history/clear'` (`POST`, JSON body `{}`)
  - `GET /dsh-exchange/api/status` adds `backupHistoryCount: number` (non-negative integer, gracefully `0` if history unreadable).
  - `client.js` renders 3 tabs: `dsh-ex-tab-settings`, `dsh-ex-tab-history`, and `dsh-ex-tab-backup-history` (panel `dsh-ex-tabpanel-backup-history`) plus `data-testid="dsh-ex-backup-view-history-btn"` in the Local Backup card.

- [ ] **Step 1: Write failing tests in `tests/unit/routes-client.test.js` and `tests/unit/backup-scheduler.test.js`**

- In `tests/unit/backup-scheduler.test.js`: update route count assertion from `10` to `12` for the 2 new backup history routes.
- In `tests/unit/routes-client.test.js`:
  1. HTTP backup history route tests:
     - Enforce `checkTrustFence` (`403`), strict methods (`405`), `content-type: application/json` (`415`), 64 KiB cap (`413`), and `cache-control: no-store` on both `/api/backup/history` and `/api/backup/history/clear`.
     - `GET /api/backup/history` supports `filter`, `q`, `limit`, `offset`, returns `{ ok: true, items, total, unfilteredTotal, hasMore, stats }` merging legacy `audit.jsonl` `local_backup` rows.
     - `GET /api/status` returns `backupHistoryCount`.
     - **Review Focus #3**: `POST /api/backup/history/clear` returns `{ ok: true, clearedAt }`, hides visible history records, and leaves `audit.jsonl` and `backup-status.json` untouched.
  2. `client.js` UI tests (updating prior `2 tabs` assertion to `3 tabs`):
     - Renders 3 tabs (`Configuration`, `Activity History`, `Backup History`) with count badge on `Backup History`.
     - Clicking **View History** (`dsh-ex-backup-view-history-btn`) in Local Backup card switches to `backup-history` tab and loads `GET dsh-exchange/api/backup/history`.
     - Renders 4 KPI cards (`totalRuns`, `totalSaved`, `totalBytes`, `issueRuns`), 6 filter chips (`all`, `manual`, `scheduled`, `ok`, `partial`, `failed`), search input, run cards (including `denied` Blocked pill, `Audit log` pill, and expandable failure details for `partial` runs), Load More button, and 2-step Clear History calling `POST dsh-exchange/api/backup/history/clear`.
     - **Review Focus #5**: When live backup status polling transitions `running: true -> false`, `client.js` triggers a silent refresh of `dsh-exchange/api/backup/history`; when `GET dsh-exchange/api/backup/history` returns `404`, renders a clear restart notice (`backupHistoryUnavailable`) without throwing.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/unit/routes-client.test.js tests/unit/backup-scheduler.test.js`
Expected: FAIL (`ROUTE_PATHS.backupHistory` undefined / 2 tabs instead of 3).

- [ ] **Step 3: Implement routes in `src/routes.js` and 3rd tab UI in `client.js`**

- In `src/routes.js`:
  - Import `createBackupHistoryLogger`, `readBackupHistory` from `./backup/history.js`.
  - Accept `backupHistoryPath = join(dirname(statePath), 'backup-history.jsonl')` in `registerExchangeRoutes` and pass `backupHistoryPath` when constructing the default `backupController`.
  - Add `backupHistory` and `backupHistoryClear` to `ROUTE_PATHS` and register both routes mirroring `/api/history` and `/api/history/clear`.
  - In `GET /api/status`, fetch `readBackupHistory({ backupHistoryPath, auditPath, limit: 1 }).then((r) => r.stats.totalRuns).catch(() => 0)` in parallel and include `backupHistoryCount` in the JSON payload.
- In `client.js`:
  - Add bilingual EN/ZH strings for `tabBackupHistory`, `backupHistoryTitle`, `backupHistorySubtitle`, `backupHistoryStatRuns`, `backupHistoryStatSaved`, `backupHistoryStatSize`, `backupHistoryStatIssues`, filter chips (`backupHistoryFilterAll/Manual/Scheduled/Ok/Partial/Failed`), `backupHistorySearchPlaceholder`, `backupHistoryClearConfirmText`, `backupHistoryClearedOk`, `backupHistoryEmpty`, `backupHistoryFilterEmpty`, `backupHistoryLoading`, `backupHistoryUnavailable`, `backupHistoryPrivacyNote`, `backupHistoryFailuresToggle`, `backupViewHistoryBtn`, `backupOutcomeDenied`, `backupTriggerUnknown` (for legacy `source: 'audit'` rows lacking trigger).
  - Add `formatDurationMs(ms)` helper (`< 1000ms` -> `Xms`, `< 60s` -> `Xs`, `>= 60s` -> `Xm Ys`).
  - Keep React hook ordering stable (append new `backupHistory*` state/refs after existing hooks so existing `routes-client.test.js` hook-index checks remain green!).
  - Hydrate `backupHistoryStats.totalRuns` from `data.backupHistoryCount` in `loadStatus`, load full backup history on switching to `backup-history` tab (and silently refresh on `running: true -> false` poll transition or on manual Refresh).
  - Render `<details>` (or expandable button) for `item.failures` inside run cards showing each `{ folder, code, message }` entry.
  - Also render `backupOutcomeDenied` (`Blocked` / `已拦截`) cleanly in Local Backup card when `lastRun.lastOutcome === 'denied'`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/unit/routes-client.test.js tests/unit/backup-scheduler.test.js && npm test`
Expected: PASS (all unit tests green).

- [ ] **Step 5: Commit**

```bash
git add src/routes.js client.js tests/unit/routes-client.test.js tests/unit/backup-scheduler.test.js
git commit -m "feat(ui,routes): add Backup History HTTP endpoints and dedicated 3rd tab UI"
```

---

### Task 4: Bilingual Documentation & Full Verification

**Files:**
- Modify: `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`

**Interfaces:**
- Consumes: Final implemented behavior from Tasks 1–3.
- Produces: Updated EN/ZH documentation passing `tests/unit/manifest.test.js` and full test verification.

- [ ] **Step 1: Update `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, and `docs/DETAIL.zh.md`**

- Document the new **Backup History / 备份历史** tab alongside **Configuration** and **Agent Activity History**:
  - Mention per-run records (manual/scheduled trigger, outcome, saved/skipped/failed counts, size, duration, scanned folders, expandable failure details), KPIs, filter chips, search, pagination, legacy `audit.jsonl` compatibility, and non-destructive 2-step Clear History (`$DSH_HOME/dsh-exchange/backup-history.jsonl`, `0600`, rolling 200 entries; never deletes `.eml` files, backup index, schedule state, or `audit.jsonl`).
  - Keep `docs/DETAIL.md` & `docs/DETAIL.zh.md` strictly compliant with `tests/unit/manifest.test.js` (pure Markdown, no `<div`/`<img`, no `img.shields.io`, no `./README*.md` relative links).
  - Do NOT bump `package.json` version here (version bump happens at release time per `AGENTS.md`).

- [ ] **Step 2: Run full test & integration suite**

Run: `npm test && npm run test:integration`
Expected: All unit tests (including `manifest.test.js`) PASS and local wire integration test PASS with zero regressions.

- [ ] **Step 3: Commit**

```bash
git add README.md README.zh-CN.md docs/DETAIL.md docs/DETAIL.zh.md
git commit -m "docs: document dedicated Backup History tab and backup-history.jsonl"
```
