# Local Backup History — Design Spec

## Intent & Why

Mail Assistant (`@local/dsh-exchange`) introduced manual and scheduled local `.eml` email backup in `v2.3.0`, but currently persists only the **single most recent run** inside `$DSH_HOME/dsh-exchange/backup-status.json`. Each new backup overwrites the previous run's statistics, leaving users with no multi-run history to verify past scheduled/manual runs or inspect failure details (such as `ATT_001` size skips or `NET_001` interruptions). Meanwhile, `audit.jsonl` records `action: 'local_backup'` entries that currently bleed into **Agent Activity History** as untyped basic audit records.

We want to add a dedicated **Backup History** feature on par with **Agent Activity History**: a rolling, privacy-safe log of every local backup run, presented in its own dedicated **Backup History** tab alongside **Configuration** and **Agent Activity History**, while cleanly separating backup records from AI Agent actions.

## Goals, Non-Goals, Anti-Goals

### Goals
- **Dedicated rolling backup history store (`src/backup/history.js`):**
  - Store backup run records in `$DSH_HOME/dsh-exchange/backup-history.jsonl` (mode `0600`, parent dir `0700`, serialized per-path write queue, atomic compaction, rolling cap of `200` entries — matching the resilience pattern of `src/activity.js`).
  - Record per-run metadata only (strict allowlist; never email bodies, raw MIME, subjects, or passwords):
    - `id` (unique string), `ts` (ISO finish timestamp), `startedAt` (ISO start timestamp or `''`), `elapsedMs` (non-negative integer), `trigger` (`'manual' | 'scheduled'`), `outcome` (`'ok' | 'partial' | 'stopped' | 'error' | 'denied'`), `errorCode` (string or `null`), `errorMessage` (sanitized single-line string, max 200 chars), `range` (`'all' | '90d' | '365d' | ''`), `backupDir` (string, max 1024 chars), `savedCount`, `skippedCount`, `failedCount`, `totalBytes`, `foldersScanned`, `failures` (capped at 20 metadata-only entries `{ emailId, folder, code, message }`), and `source` (`'backup' | 'audit'`).
  - **Smooth upgrade compatibility with legacy `audit.jsonl`:** `readBackupHistory` merges historical `action === 'local_backup'` records from `audit.jsonl` (tagged `source: 'audit'`, deduplicating shared `ts` with `backup-history.jsonl`, respecting the `clearedAt` watermark and rolling 200-entry cap) so users upgrading from `v2.3.0` immediately see prior runs.
  - **Safe watermark clear (`clear()`):** Writes a `{ _meta: 'cleared', clearedAt }` marker atomically (`0600`) to `backup-history.jsonl` (protecting against backward clock skew against existing `backup-history.jsonl` and `audit.jsonl` timestamps, matching `src/activity.js`). Clearing hides visible backup history records ONLY — it **never** deletes backed-up `.eml` files, `.mail-assistant-backup-index.jsonl`, `backup-status.json` scheduling slots/retry state, or `audit.jsonl`.
  - **Filtering, search, pagination, and aggregate KPI stats:**
    - `readBackupHistory({ backupHistoryPath, auditPath, limit = 50, offset = 0, filter = 'all', q = '', maxEntries = 200 })` returns `{ items, total, unfilteredTotal, hasMore, stats }` where `stats` aggregates across the visible rolling window: `{ totalRuns, totalSaved, totalBytes, issueRuns, manualRuns, scheduledRuns }` (`issueRuns` counts runs with `outcome` in `['partial', 'error', 'denied']`).
    - Supported `filter` values: `'all'`, `'manual'`, `'scheduled'`, `'ok'`, `'partial'`, `'failed'` (matching `outcome` in `['error', 'denied', 'stopped']`).
    - Case-insensitive substring search `q` across `backupDir`, `range`, `trigger`, `outcome`, `errorCode`, `errorMessage`, and failure metadata (`folder`, `code`, `message`).
- **Clean separation from Agent Activity History (`src/activity.js`):**
  - Exclude `action === 'local_backup'` when `readActivityHistory` merges `audit.jsonl`, so background/manual local backups never pollute **Agent Activity History** as untyped `audit` rows.
- **Scheduler integration (`src/backup/scheduler.js` & `index.js`):**
  - Track `foldersScanned` (from `runLocalBackup` result) and `range` inside `launchRun`.
  - On every backup run completion (whether `ok`, `partial`, `stopped`, `error`, or `denied` from `PERM_001` mid-run/start), append a sanitized record to `backup-history.jsonl` in `launchRun`'s `finally` block (guarded so history write failure never prevents `activeRun` mutex release or `backup-status.json` / `audit.jsonl` writes).
  - Pass `backupHistoryPath = join(config.dataDir, 'backup-history.jsonl')` from `index.js` into `createBackupController` and `registerExchangeRoutes` (defaulting cleanly via `dirname(statePath)` when omitted in tests).
- **Backend HTTP endpoints (`src/routes.js`):**
  - Add 2 trust-fenced routes to `ROUTE_PATHS`:
    - `GET /dsh-exchange/api/backup/history`: query params `limit`, `offset`, `filter`, `q`; returns `{ ok: true, items, total, unfilteredTotal, hasMore, stats }`.
    - `POST /dsh-exchange/api/backup/history/clear`: JSON body `{}` (strict `application/json` + 64 KiB cap); calls `backupHistoryLogger.clear()` and returns `{ ok: true, clearedAt }`.
  - Keep all existing routes working unchanged; include `backupHistoryCount` (optional lightweight `stats.totalRuns` or fetched on mount like `historyStats`) so the **Backup History** tab badge displays accurately on load.
- **Dedicated 3rd Tab UI (`client.js`):**
  - Expand the top segmented tab bar from 2 tabs to 3 tabs:
    - **Configuration / 配置与权限** (`settings`)
    - **Agent Activity History / Agent 操作历史** (`history`, with count badge)
    - **Backup History / 备份历史** (`backup-history`, with run count badge)
  - Reuse the existing `.dsh-ex-stat-grid`, `.dsh-ex-chips`, `.dsh-ex-activity-list`, and 2-step danger confirmation styles to render:
    - Header with title, subtitle, **Refresh / 刷新**, and **Clear History / 清空历史** (with 2-step confirmation clearly stating `.eml` backups, index, schedule state, and `audit.jsonl` stay intact).
    - 4 KPI cards: **Total Runs / 总次数**, **Emails Backed Up / 累计新增**, **Total Size / 累计体积**, **Issues / 异常次数**.
    - Filter chips: **All / 全部**, **Manual / 手动**, **Scheduled / 定时**, **Success / 成功**, **Partial / 部分失败**, **Failed / Stopped / 失败 / 停止**.
    - Search input (debounced + Enter) matching directory, range, error code, or failure folder/reason.
    - Run cards showing trigger pill (`Manual` / `Scheduled`), outcome pill (`Success` / `Partial` / `Stopped` / `Failed` / `Blocked`), optional `Audit log` pill for legacy audit rows, timestamp + formatted duration, headline (backup dir & range), metadata tags (saved / skipped / failed counts, size, folders scanned), error banner if present, and expandable/inline **Failure Details** (`folder`, `[code] message`) when `failures.length > 0`.
    - Pagination **Load More** button + graceful `404` fallback notice (matching Activity History when UI updates before backend restarts).
    - In the Configuration tab's **Local Backup** card, add a lightweight secondary button (**View History / 查看历史**) that switches straight to the **Backup History** tab; when a live backup transitions from running → idle, refresh backup history silently so the newly finished run appears immediately.
- **Documentation & tests:**
  - Comprehensive unit tests for `src/backup/history.js`, `src/activity.js` (`local_backup` exclusion), `src/backup/scheduler.js` (appending history entries including `foldersScanned`/`range`), `src/routes.js` (2 new routes with trust fence/method/JSON/no-store), and `client.js` (3 tabs, Backup History rendering, filtering, failure details, 2-step clear, jump from Local Backup card, 404 fallback).
  - Update `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, and `docs/DETAIL.zh.md` to document the new **Backup History** tab.

### Non-Goals
- Per-email `.eml` file browser or individual email search inside Backup History (records are per-backup-run; users open/search `.eml` files directly in Finder/Explorer or Outlook).
- Re-running a failed individual email or downloading `.eml` files from the Backup History UI.
- Changing any existing Exchange EWS tool behavior (`exchange_*` remains 17 generic tools), backup retention semantics, or scheduling semantics.
- Backporting to `codex` or `0.2.3-alpha.2` branches.

### Anti-Goals
- Never delete backed-up `.eml` files, `.mail-assistant-backup-index.jsonl`, `backup-status.json` scheduling slots/retry state, or `audit.jsonl` when clearing Backup History.
- Never allow `local_backup` audit rows to appear in **Agent Activity History**.
- Never persist passwords, email bodies, subjects, or raw MIME bytes into `backup-history.jsonl`.
- Never introduce new runtime or dev npm dependencies or commit `dist/ews.cjs` onto `main`.

## Constraints

- Target branch: `main` (DSH `>=0.2.2-rc.3 <0.3.0`, Node `^22.19.0 || >=24`).
- Zero new runtime or dev npm dependencies.
- `client.js` remains a classic `window.__ModuleLoader__.load` script using `require('react')` only, document-relative `dsh-exchange/api/...` URLs, and `--dsw-alias-*` styling tokens.
- Both new HTTP routes enforce `checkTrustFence`, strict HTTP methods (`405`), `content-type: application/json` (`415`) + 64 KiB body cap (`413`) on `POST`, and `cache-control: no-store`.
- `backup-history.jsonl` written with mode `0600` (parent dir `0700`), atomic compaction, and per-path serialized write queue.
- Existing unit tests (`npm test`) and integration tests (`npm run test:integration`) must pass with zero regressions (updating existing 2-tab and 10-route assertions to 3 tabs and 12 routes where explicitly superseded by this feature).

## Approaches Considered

1. **Approach 1 — Dedicated Rolling `backup-history.jsonl` + Independent Routes & 3rd Tab (Chosen):**
   - Mirrors the proven `src/activity.js` design (serialized writes, corrupt-line tolerance, 200-entry compaction, `clearedAt` watermark, legacy `audit.jsonl` `local_backup` merge), decouples history clearing from `backup-status.json` scheduler slots, excludes `local_backup` from Agent Activity History, and presents a dedicated **Backup History** tab.
   - *Trade-offs:* Adds one `0600` JSONL file and two trust-fenced routes, in exchange for complete isolation between backup history, scheduler state, and Agent Activity History.
2. **Approach 2 — Embed `history[]` inside `backup-status.json` (Rejected):**
   - Avoids a new file, but couples history clearing and large 200-entry rewrites directly with scheduler slot/retry state (`lastScheduledSlot`, `retryCount`) and makes legacy `audit.jsonl` merging and paginated queries awkward.
3. **Approach 3 — Merge into `activity.jsonl` under `category: 'backup'` (Rejected):**
   - Minimal backend code, but couples rolling caps (500 shared entries) and `clearedAt` watermarks between AI Agent actions and background backups.

## User-Confirmed Decisions vs. Our Calls

### Explicitly Decided by the User
- Backup should have dedicated visual history records matching the experience of **Agent Activity History**.
- UI placement is **Option A**: a dedicated 3rd **Backup History** tab alongside **Configuration** and **Agent Activity History**.
- Approach 1 (`backup-history.jsonl` + independent routes & tab) approved.

### Approved Proposals / Our Calls
- **Per-run granularity** (one entry per manual/scheduled backup run, including failure summaries) rather than per-email listing.
- **Rolling cap of 200 entries** in `$DSH_HOME/dsh-exchange/backup-history.jsonl` (`0600`), with legacy `audit.jsonl` `local_backup` merge and `local_backup` exclusion from Agent Activity History.
- **Non-destructive 2-step Clear History**: sets `clearedAt` watermark only, never touching `.eml` backups, `.mail-assistant-backup-index.jsonl`, `backup-status.json`, or `audit.jsonl`.
- **Shortcut button** (**View History**) in the Local Backup card to jump directly to the **Backup History** tab.

## Left to the Builder

- Exact compaction threshold (`200 + 50`), failure-details expand/collapse UX inside run cards (e.g. `<details>` or toggle button showing `failures` list cleanly), and duration formatting helper (`ms` / `s` / `m s`).
- Exact `outcome: 'denied'` mapping in `scheduler.js` when a backup run fails with `PERM_001` (recommended: record `outcome: 'denied'` in `backup-history.jsonl` for `PERM_001` so blocked runs are distinguishable from network/auth `'error'`, while `backup-status.json` `lastOutcome` remains compatible with existing `'ok' | 'partial' | 'stopped' | 'error' | 'denied'` contract).
- Exact pagination page size (`50`), search debounce (`200ms`), and EN/ZH copy wording matching existing `client.js` conventions.
