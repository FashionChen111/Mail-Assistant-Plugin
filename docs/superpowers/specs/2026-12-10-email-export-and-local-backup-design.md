# Original Email Save-As (`.eml`) & Local Email Backup — Design Spec

## Intent & Why

Users rely on Mail Assistant (`@local/dsh-exchange`) against on-premises Microsoft Exchange (EWS + NTLM) mailboxes that face server storage quota limits, and also need to hand off individual emails and attachments as local files to other workflows. Today, the plugin only supports downloading a single attachment (`exchange_download_attachment`) and reading parsed email fields (`exchange_read_email`); it has no way to save an email in its original lossless format (`.eml`) or maintain a local backup of mailbox folders.

We want to add two tightly aligned capabilities built on a single EWS original-email export engine:
1. **Generic `@mail` email save-as (`exchange_save_email`)**: export a specified email in original RFC 822 `.eml` format (with optional extraction of its attachments) to a local file path, complementing the existing `exchange_download_attachment` tool.
2. **Manual & scheduled local email backup (in-panel)**: maintain a local, retention-only `.eml` backup of permitted folders so users can safely clear server storage later and re-import archived `.eml` files back into Outlook when needed.

## Goals, Non-Goals, Anti-Goals

### Goals
- **Shared EWS `.eml` export foundation (`src/ews/connection.js` + `src/ews/export.js`):**
  - Add `ewsClient.getItemMime(emailId, signal)` using the already-bundled `dist/ews.cjs` (`ews.ItemSchema.MimeContent` and `ews.ItemSchema.Size`), with zero new runtime or dev dependencies.
  - Perform a lightweight metadata pre-check (`ParentFolderId`, `Subject`, `DateTimeReceived`, `InternetMessageId`, `Size`, `Attachments`) so live folder ACL verification and size gating (`ATT_001`) execute **before** downloading full `MimeContent`.
  - Add `limits.max_email_export_mb` to `src/config.js` (default `50` MiB, range `1–100` MiB, separate from `max_attachment_mb`'s `25` MiB cap because RFC 822 MIME Base64-encodes embedded attachments with ~33% size expansion).
  - Produce cross-platform safe, human-readable `.eml` filenames (sanitizing macOS/Windows reserved/illegal characters, control chars, path separators, trailing dots/spaces, and bounding length) and write files atomically (`tmp` + `rename`) with `0600` permissions.
- **Generic `@mail` save-as tool (`exchange_save_email`, expanding tool count from 16 to 17):**
  - Strictly general-purpose Exchange email operation — tool names, parameter descriptions, outputs, and `EXCHANGE_SYSTEM_PROMPT` must remain completely generic with zero references to specific personal workflows or third-party plugins.
  - Parameters:
    - `email_id` (required string): target email ID.
    - `save_path` (optional string): target file path or directory. When omitted, writes into a new temp directory (`dsh-exchange-eml-*`) using a readable filename (`YYYY-MM-DD_<subject>.eml`). When pointing to a directory (existing directory or trailing slash), writes inside that directory using the readable filename. When pointing to a file path, creates parent directories as needed and preserves the explicit path (appending `.eml` only if no extension was provided — or preserving caller's exact path; builder call noted below).
    - `include_attachments` (optional boolean, default `false`): when `true`, also downloads all non-inline attachments of the email (enforcing existing `maxAttachmentBytes` per attachment) into the same target directory (with collision-safe naming) and returns their saved metadata alongside the `.eml` path.
    - **Partial-failure contract when `include_attachments: true` *(our call)*:** Best-effort attachment extraction — saving the `.eml` original is the primary goal and must not fail or roll back if an individual non-inline attachment exceeds `maxAttachmentBytes` (`ATT_001`), is an unexportable `ItemAttachment`, or fails individually. The tool succeeds with `outcome: 'ok'`, returns all saved attachments in `attachments`, and reports any skipped/failed attachments in `skipped_attachments: [{ attachment_id, name, code, reason }]` (part of the strict `defineTool` output schema) so callers can surface partial failures clearly.
  - Enforces `@mail` session scope, `emergencyLock`, and folder whitelist/blacklist (`PERM_001`).
  - Logs metadata to `audit.jsonl` and safe summary (`fileName`, `size`, `subject`, `attachmentCount` — never body, MIME, or base64) to `activity.jsonl` under action `save_email` (category `read`), with bilingual labels in `client.js`.
- **Retention-only local backup engine (`src/backup/engine.js` + `src/backup/index-store.js`):**
  - **Reuses existing folder policy & Emergency Lock (`state.access`)**: backs up only folders permitted by the active whitelist/blacklist; refuses to start and aborts mid-run if `emergencyLock` is turned on (`PERM_001`). No second folder permission tree.
  - **Append-only / retention-only**: never deletes local `.eml` files when emails are moved or deleted on Exchange; never deletes, moves, or mutates any item on Exchange.
  - **Paginated metadata scan (`ewsClient.listFolderItemsPage`)**: iterates each permitted mail folder using `FindItems` with offset pagination (`IdOnly` + `[Subject, DateTimeReceived, InternetMessageId, Size, ParentFolderId]`), filtered by `DateTimeReceived >= sinceIso` for `'90d'` / `'365d'` or unfiltered for `'all'`.
  - **Dual-key local deduplication index (`<backupDir>/.mail-assistant-backup-index.jsonl`)**:
    - Persists `0600` JSONL entries mapping `emailId` and normalized `internetMessageId` → `{ relativePath, size, receivedTime, backedUpAt }`.
    - Skips already-backed-up messages when either `emailId` or non-empty `internetMessageId` matches an index entry whose target `.eml` file still exists on disk (preventing duplicate downloads even if a user moves an email across Exchange folders, while self-healing if a local file was accidentally removed).
  - **Local directory layout**:
    - Default root: `~/Mail-Assistant-Backup` (visible directory so users can easily open or drag `.eml` files back into Outlook); customizable via UI.
    - Relative layout: `<sanitized-folder-path>/<YYYY-MM>/<YYYY-MM-DD>_<sanitized-subject>_<shortHash>.eml` where `<shortHash>` is an 8-hex-char SHA-256 prefix of `internetMessageId || emailId` to prevent collisions cleanly.
    - Directories inside the backup root created with `0700`; `.eml` files atomically written with `0600`.
  - **Resilience, single-flight concurrency, and stop support**:
    - Downloads emails sequentially (gentle on Exchange, reusing `withRetry` backoff for `RATE_001`).
    - Per-email isolation: oversized (`ATT_001`) or single missing/unexportable items (`EMAIL_001` / single-item error) are skipped and counted in `failedCount` (recording only safe metadata: `emailId`, `folder`, `code`, `message` — no body/secrets) without aborting the batch.
    - Fatal/control conditions (`AUTH_001`, `PERM_001` / `emergencyLock`, or user-requested `stop` via `AbortController`) halt the run promptly while keeping all already-saved `.eml` files and index lines intact so the next run resumes naturally.
    - Single-flight mutex shared between manual triggers and scheduled runs.
- **In-process backup scheduler (`src/backup/scheduler.js` wired in `index.js`):**
  - **Runtime attachment scope *(our call)*:** Attached inside the existing `ctx.inject(['webServer', 'connection', 'credentials'], ...)` web/desktop carrier branch in `index.js` (disposed via `ctx.effect` on shutdown/HMR reload) rather than at top-level `apply(ctx)`. This preserves `dsh-headless` / short-lived ACP CLI compatibility, guarantees `credentials` is ready before startup catch-up runs, shares the exact in-process single-flight mutex with `/dsh-exchange/api/backup/*`, and avoids cross-process races on `backup-status.json` and the local backup index.
  - Persists backup configuration under `state.backup` in `state.json`:
    - `dir`: string (default `~/Mail-Assistant-Backup`)
    - `range`: `'all' | '90d' | '365d'` (default `'all'`)
    - `schedule`: `'off' | 'every_6h' | 'daily' | 'weekly'` (default `'off'`)
    - `time`: `'HH:MM'` local 24-hour clock (default `'02:00'`, used by `daily` and `weekly`)
    - `dayOfWeek`: integer `0–6` (`0` = Sunday .. `6` = Saturday, default `0`, used by `weekly`)
    - `scheduleUpdatedAt`: ISO timestamp updated whenever `schedule`, `time`, or `dayOfWeek` changes.
  - Persists run state/history separately in `$DSH_HOME/dsh-exchange/backup-status.json` (`0600`, atomic write) so background runs never race with user saves to `state.json`.
  - **Slot, catch-up, and failure retry semantics *(our call)*:**
    - Tracks `lastScheduledSlot` (local slot key for the most recent scheduled window) plus bounded per-slot retry fields (`retrySlot`, `retryCount`, `nextRetryAt`).
    - When a user first enables or edits a schedule at a time *after* that day's/week's window has already passed (e.g. setting `daily 02:00` at `14:00`), `scheduleUpdatedAt` prevents triggering an unexpected daytime backfill for the past slot; the scheduler waits for the next future window (users wanting an immediate run click **Back Up Now**).
    - Once a scheduled window opens at or after `scheduleUpdatedAt`, if DSH was closed during that window, the startup check catches up once automatically when DSH next launches.
    - **Slot consumption rules:** `ok`, `partial`, user `stopped`, `AUTH_001`, and `PERM_001` (`emergencyLock`) immediately consume `lastScheduledSlot` so the scheduler never restarts 60s after the user clicked Stop, never hammers while locked, and never triggers Active Directory NTLM account lockout on repeated `AUTH_001` retries. Transient `NET_001` failures (e.g. laptop wake before corporate VPN connects) retry with bounded backoff (up to 2 retries, 15 minutes apart, within the same slot) before consuming the slot.
  - Logs a metadata-only summary entry to `audit.jsonl` (`action: 'local_backup'`). Does **not** write background backup runs to `activity.jsonl` so the 500-entry "Agent Activity History" remains dedicated to AI Agent actions.
- **Backend HTTP routes (`src/routes.js`):**
  - Extend `GET /dsh-exchange/api/status` with `backup` config, `defaultBackupDir`, `backupStatus`, and `limits.max_email_export_mb`.
  - Extend `POST /dsh-exchange/api/save` to validate and persist `backup` config (preserving `backup` on `reset: true`, which continues to reset only `access`).
  - Add 3 trust-fenced routes:
    - `GET /dsh-exchange/api/backup/status`: live progress + persisted `lastRun` summary + computed `nextScheduledAt`.
    - `POST /dsh-exchange/api/backup/start`: triggers a manual backup asynchronously (`202 Accepted`; `409` if already running; `403` if `emergencyLock`; `401` if account/password unconfigured).
    - `POST /dsh-exchange/api/backup/stop`: cancels an active backup (`200 OK`).
- **Compact UI section (`client.js`):**
  - Keep the existing 2-tab layout (no 3rd tab). Embed a compact **Local Backup / 本地备份** card inside the existing **Configuration / 配置与权限** tab below Folder Access Policy.
  - Shows a note that backup reuses the Folder Access Policy & Emergency Lock above; provides Backup Directory input, Backup Range selector, Schedule selector (+ `HH:MM` time & weekday selector when relevant), Last Run status / live polling progress while running, and **Back Up Now / 立即备份** toggling to **Stop / 停止** while active.
  - Add `save_email` bilingual label and activity card formatting in **Activity History / Agent 操作历史**.
- **Documentation & verification:**
  - Update `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, and `docs/DETAIL.zh.md` (17 tools, generic descriptions, local backup instructions).
  - Comprehensive unit tests (`npm test`) and real `ews-javascript-api` `MimeContent` wire-level integration test (`npm run test:integration`).

### Non-Goals
- Generating Outlook-proprietary `.pst` or `.msg` binary files (EWS natively exports RFC 822 `.eml`).
- Uploading/importing `.eml` files back into Exchange via EWS (users open or drag `.eml` files directly into Outlook).
- Adding a separate backup-only folder ACL tree (user explicitly decided to reuse `state.access` to keep settings simple).
- OS-level background daemons (`launchd`, `cron`, Windows Task Scheduler) when DSH is not running.
- Deleting or archiving emails on Exchange after backup.
- Hardcoding any personal workflow or external plugin names in tool definitions, schemas, docs, or `EXCHANGE_SYSTEM_PROMPT`.
- Backporting to `codex` or `0.2.3-alpha.2` branches.

### Anti-Goals
- Never delete or overwrite already-backed-up local `.eml` files when an email is deleted or moved on Exchange.
- Never delete, move, or alter emails on Exchange as part of export or backup.
- Never allow export or backup to bypass `emergencyLock` or folder whitelist/blacklist (`PERM_001`).
- Never persist Exchange passwords, email bodies, or raw MIME bytes into `state.json`, `backup-status.json`, `audit.jsonl`, or `activity.jsonl`.
- Never introduce external runtime npm dependencies or commit `dist/ews.cjs` on `main`.
- Never introduce any `Send`, `SendAndSaveCopy`, `Reply`, or permanent-delete code paths in `src/`.

## Constraints

- Target branch: `main` (DSH `>=0.2.2-rc.3 <0.3.0`, Node `^22.19.0 || >=24`).
- Zero new runtime or dev dependencies (`package.json` `dependencies` stays absent; EWS calls go exclusively through `dist/ews.cjs`).
- `client.js` stays a classic `window.__ModuleLoader__.load` script using `require('react')` only and document-relative `dsh-exchange/api/...` URLs, styled with `--dsw-alias-*` tokens.
- All new HTTP endpoints must enforce `checkTrustFence`, strict HTTP methods, `content-type: application/json` + 64 KiB body cap on `POST`, and `cache-control: no-store`.
- `index.js` must not require `credentials` or `webServer` in top-level `export const inject` so headless/ACP profiles continue activating cleanly.
- Path validation must prevent NUL bytes, reject filesystem root paths (`/` or Windows drive roots like `C:\`) as `backup.dir`, expand leading `~/` safely via `os.homedir()`, and sanitize all Exchange-derived folder/subject names against path traversal (`..`, drive letters, illegal Windows/POSIX chars).
- Existing unit tests (`npm test`) and integration tests (`npm run test:integration`) must pass with zero regressions.

## Approaches Considered

1. **Approach 1 — Paginated `FindItems` Metadata Scan + Local Dual-Key Deduplication Index + In-Process Cordis Scheduler (Chosen):**
   - Uses proven `FindItems` offset pagination (already verified against enterprise Exchange Server SE in this repo) paired with a local `0600` JSONL index keyed by both `emailId` and `internetMessageId`, sharing a common `src/ews/export.js` `.eml` exporter with `exchange_save_email`, and running scheduled checks inside Cordis `ctx.effect` with missed-window startup catch-up.
   - *Trade-offs:* Zero new dependencies, rock-solid compatibility across Exchange versions, clean support for changing lookback ranges (`all` / `90d` / `365d`), resilient resume after interruption, and deduplication across Exchange folder moves. Minor trade-off: each scheduled run performs lightweight metadata pagination, and scheduled jobs only fire while DSH is running (catching up on next launch).
2. **Approach 2 — EWS `SyncFolderItems` Watermark Sync + In-Process Scheduler (Rejected):**
   - Tracks per-folder EWS `SyncState` tokens and consumes only `Create` events while ignoring `Delete` events.
   - *Trade-offs:* Lower steady-state metadata traffic on very large folders, but `SyncFolderItems` does not natively support switching lookback windows (`90d`/`365d`/`all`), still requires full-scan + local-index fallback on `ErrorInvalidSyncStateData` or folder moves, and is untested against Exchange SE in `ews-javascript-api@0.15.3`.
3. **Approach 3 — Standalone Backup CLI + OS-Level Scheduler (`launchd` / Windows Task Scheduler) (Rejected):**
   - Runs outside DSH so backups happen even when DSH is closed.
   - *Trade-offs:* Breaks the plugin's `ctx.credentials` password-isolation model (cannot access DSH host credentials outside DSH without duplicating secrets or forcing env vars) and introduces heavy cross-OS installation/uninstall residue that conflicts with the user's simplicity requirement.

## User-Confirmed Decisions vs. Our Calls

### Explicitly Decided by the User
- Both **manual** and **scheduled** local backup are required.
- Export format is **original email format (`.eml`)** so emails can be re-imported into Outlook.
- Entry scope is **Option B**: in-panel local backup + `@mail` generic email save-as (`exchange_save_email`, complementing existing `exchange_download_attachment`).
- **Tool neutrality**: `@mail` tools, schemas, descriptions, and `EXCHANGE_SYSTEM_PROMPT` must provide generic Exchange mail operations only, without baking in personal or cross-plugin scenarios.
- **Reuse existing permissions**: local backup reuses the existing folder whitelist/blacklist and Emergency Lock (`state.access`) rather than adding a second folder tree; keep the UI compact and uncluttered.

### Approved Proposals / Our Calls
- **Retention-only semantics**: never delete local backups on server deletion; never delete server emails automatically.
- **Compact UI layout**: add a single "Local Backup" card inside the existing Configuration tab rather than a 3rd tab.
- **Default backup directory**: `~/Mail-Assistant-Backup` (user-editable).
- **Backup range options**: `all` / `90d` / `365d`; **schedule options**: `off` / `every_6h` / `daily` / `weekly` with missed-window catch-up on DSH startup.
- **Default `.eml` size cap**: `50` MiB (`limits.max_email_export_mb`, configurable `1–100` MiB).
- **Activity log separation**: `exchange_save_email` logs to both `audit.jsonl` and `activity.jsonl`; UI/scheduled `local_backup` runs log to `audit.jsonl` and `backup-status.json` (not `activity.jsonl`) so Agent Activity History stays focused on AI Agent actions.
- **Scheduler mounting scope *(our call)*:** Mount the background backup scheduler only in the web/desktop carrier (`webServer` + `connection` + `credentials`), skipping short-lived headless/ACP CLI invocations.
- **Scheduler slot & retry rules *(our call)*:** Enabling/editing a schedule waits for the next future window rather than backfilling an already-passed window immediately; transient `NET_001` errors retry up to 2 times (15 min apart) for VPN-wake tolerance, while `Stop`, `AUTH_001`, and `emergencyLock` consume the slot immediately to prevent surprise restarts or AD account lockouts.
- **`exchange_save_email` partial attachment handling *(our call)*:** When `include_attachments: true`, save the `.eml` and all eligible attachments best-effort and report any oversized/unexportable attachments in `skipped_attachments` rather than rolling back the `.eml`.

## Left to the Builder

- Exact pagination batch size (`pageSize`, e.g. `100`), inter-item pacing delay (if any), and startup scheduler check delay (e.g. `15s`) + tick interval (`60s`).
- Exact filename truncation length (e.g. 80 chars for subject slug), Windows reserved-name escaping, and collision suffixing (`file (2).ext`) when saving attachments alongside `.eml`.
- Exact handling when `exchange_save_email` receives a `save_path` without `.eml` extension that does not exist on disk (recommended: treat paths ending with `/` or `\` as directories to create; otherwise honor explicit file path as given, matching `exchange_download_attachment`).
- Exact failure list cap inside `backup-status.json` (e.g. keep last 20 failed item summaries).
- Exact polling interval (`2s`) and bilingual copy wording in `client.js` and `README*.md` / `docs/DETAIL*.md`.
- Exact mock EWS fixtures and synthetic SOAP `MimeContent` response payloads for unit and integration tests.
