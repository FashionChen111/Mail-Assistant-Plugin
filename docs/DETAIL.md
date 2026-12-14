# Mail Assistant

Draft-only, privacy-first Microsoft Exchange mail assistant supporting **Network Exchange (HTTPS EWS + NTLM)** or **Local Outlook (macOS)** reading modes for enterprise and certification project management workflows (Widevine, AirPlay2, DTS, Dolby, etc.): folder-scoped email search and reading, conversation thread reconstruction, heuristic Jira notification and todo extraction, certification project summarization, transparent **Agent Activity History**, and **draft-only** composition triggered on demand via `@mail`.

## Highlights

- **Selectable Mail Source (EWS or Local macOS Outlook):** Switch cleanly between **Network Exchange (EWS)** and **Local Outlook (macOS)** in settings across all 17 tools and manual/scheduled local backups. Local Outlook mode requires only the uniquely matched Exchange email address (no EWS URL or password, zero credential-store access, zero EWS network calls) while preserving EWS settings, credentials, per-source folder ACLs (switching to a new source or mailbox requires re-authorizing folders), and Emergency Lock across switches.

- **One-Click Global Sidebar Access:** Dedicated **Mail Assistant** entry in DeepSeek Harness's top-left navigation rail, toggleable anytime from Settings, this plugin page, or the Mail Assistant panel itself.
- **Agent Activity History Panel:** Inspect which emails the Agent read (subject, sender, folder), which drafts it created or updated (subject, recipients, length), searches and analyses run, and blocked attempts (`PERM_001`), with KPI counters, category filters, keyword search, and two-step display clear.
- **Draft-Only & Recoverable-Only Delete:** Zero email-sending capability exists in the codebase or tool registry; all composition saves to **Drafts** in the active source (local Drafts in Local Outlook mode, synced by Outlook itself) for human review in Outlook/OWA, and deletes only move messages to **Deleted Items**.
- **Original `.eml` Export & Retention-Only Local Backup:** Save individual emails in lossless RFC 822 `.eml` format via `exchange_save_email` (with optional non-inline attachments), or archive permitted folders locally in `.eml` format from the compact **Local Backup** card (manual or scheduled with startup catch-up, drag-and-drop importable into Outlook, never deleted when server emails are removed).
- **Folder Whitelist/Blacklist & Instant Emergency Lock:** Folder privacy policy updates take effect immediately without restart, with a top-pinned **Emergency Access Lock** switch to cut off all Agent mailbox access in one click.
- **In-Panel Version Check & One-Click GitHub / Gitee Updates:** Displays the running plugin version in the header, automatically checks the matching GitHub or Gitee mirror index for newer releases, supports inline-confirmed one-click hot-updates for Git-installed copies (temporarily exiting the panel and hiding the sidebar icon for ~10–30s while DSH reloads), automatically pops up a post-upgrade **What's New** dialog once reloaded, and offers copyable upgrade guidance for `.tgz` installs.

## Safety & Privacy Guarantees

- **Draft-only by architecture:** No `exchange_send_email` tool is registered and no EWS `Send` / `SendAndSaveCopy` call exists anywhere in the source.
- **No permanent delete:** Calling `exchange_delete_email` with `permanent: true` is unconditionally refused with `PERM_001` before any EWS request is sent.
- **On-demand `@mail` activation:** All 17 `exchange_*` tools and mail system prompt guidance stay hidden from the model until the user explicitly types a standalone `@mail` token (word-boundary matched; ignores `@mail2`, `user@mail.company.com`, and assistant/tool messages).
- **Folder-level ACLs:** Supports **Whitelist** (strict exact folder path match, zero implicit subfolder inheritance) and **Blacklist** (blocks listed folder and all descendants). Every tool call reads live `state.json` (`0600` atomic writes) so changes apply immediately.
- **Credential isolation:** In EWS mode, passwords are stored exclusively in DSH's host credential service (`$DSH_HOME/.credentials.yaml`, mode `0600`) or injected via `DSH_EXCHANGE_PASSWORD`—never written to `state.json`, config files, logs, or API responses. In **Local Outlook (macOS)** mode, no EWS URL or password is required, the credential service is never accessed, and switching modes preserves stored EWS settings and credentials without overwriting or clearing them.
- **Strict source validation & HTTPS:** Historical configs without a source field default to EWS, while invalid source values fail closed without silently falling back to network EWS. Plain `http://` EWS endpoints are rejected at both save time and connect time (`NET_001`). Non-macOS environments return an explicit error if Local Outlook mode is selected.
- **Dual-layer local logging (`0600`):**
  - Security Audit Log (`$DSH_HOME/dsh-exchange/audit.jsonl`, append-only): strict metadata allowlist (`ts`, `action`, `folder`, `emailId`, `outcome`, `code`, `count`, `elapsedMs`), never storing subjects, bodies, or credentials, and untouched by UI history clear.
  - Agent Activity History (`$DSH_HOME/dsh-exchange/activity.jsonl`, rolling cap 500): human-readable safe summaries without passwords, email bodies, or raw attachment payloads; denied `read_email` calls never record restricted subjects or senders.
- **Attachment/export cap & path safety (`0600`):** Attachments are strictly capped at **25 MiB** (`max_attachment_mb`, range `1–25`) and `.eml` email exports at **50 MiB** by default (`max_email_export_mb`, range `1–100`) with `ATT_001` enforcement before download/export and disk write. Filenames and folder paths are sanitized and written atomically with mode `0600`.
- **Retention-only local backup & Backup History:** Local `.eml` backup uses the currently selected source (EWS or Local Outlook), reuses live folder ACLs and Emergency Lock (stopping immediately with `PERM_001` if locked, revoked, or if the mail source/account changes mid-run), never deletes local `.eml` files when emails are removed or moved, and stores run history separately in `backup-history.jsonl` (`0600`, rolling cap 200), `backup-status.json` (`0600`), and `audit.jsonl`—keeping **Agent Activity History** dedicated to AI Agent actions. Clearing **Backup History** uses a `clearedAt` watermark only and never touches `.eml` backups, index files, schedule slots, or `audit.jsonl`.

## Quick Start

1. Open the panel below, or go to **Mail Assistant** in the left rail / **Settings → Mail Assistant**, and select your mail source:
   - **Network Exchange (EWS):** Enter your HTTPS **EWS URL** (e.g. `https://exchange.company.com/EWS/Exchange.asmx`), **Login Account (Email or AD Username, not your display name)**, **Domain (optional)**, and **Password** (or set `DSH_EXCHANGE_PASSWORD`).
   - **Local Outlook (macOS):** Enter the exact matching Exchange email address configured in your local Microsoft Outlook for Mac (stored independently; initial setup can pre-fill your EWS email). No EWS URL or password is needed. Note that first access prompts for **macOS Automation permission** (System Settings → Privacy & Security → Automation → Microsoft Outlook), only **already-synced** local content is read, and **Microsoft Outlook handles syncing itself**.
2. Click **Connect & Load Folders** (or **Load Local Outlook Folders**) to verify connectivity and fetch your mail folder tree.
3. Choose **Whitelist** or **Blacklist**, select folders, and click **Save**—changes take effect on the very next tool call. Switching to a new mail source or mailbox requires re-authorizing folders, and draft operations in Local Outlook mode require authorizing the **Drafts** folder.
4. Type `@mail` (or pick `mail` from the `@` trigger menu) in any conversation:
   - `@mail Check recent Widevine emails; support hasn't replied in 3 days—draft a polite follow-up reminder`
   - `@mail Review recent AirPlay2 schedule emails and summarize the current certification timeline`
   - `@mail Check recent Jira notification emails assigned to me`
   - `@mail Summarize emails from the last 7 days and list my action items`

Follow-up turns in the same conversation retain access automatically, while other conversations without `@mail` remain completely isolated.

## Local Backup

The **Configuration** tab includes a compact **Local Backup** card directly below **Folder Access Policy**:

- **Lossless `.eml` Archive:** Exports permitted folders as RFC 822 `.eml` files (`0600` atomic writes under `<Backup Directory>/<folder>/<YYYY-MM>/<YYYY-MM-DD>_<subject>_<hash>.eml`, default `~/Mail-Assistant-Backup`), directly drag-and-drop importable back into Microsoft Outlook.
- **Retention-Only & Deduplicated:** Server-side deletions or folder moves never delete local `.eml` backups. A local `.mail-assistant-backup-index.jsonl` (`0600`) index deduplicates by both `emailId` and `internetMessageId` (skipping already-backed-up or moved emails and self-healing if a local file is removed).
- **Reuses Folder ACLs & Emergency Lock:** Enforces live whitelist/blacklist rules and Emergency Lock before starting and across every folder, page, and unindexed message download.
- **Manual & Scheduled Execution:** Choose **Backup Directory**, **Backup Range** (`All emails`, `Last 90 days`, `Last 365 days`), and **Auto Backup Schedule** (`Off (manual only)`, `Every 6 hours`, `Daily`, `Weekly` with local run time / weekday). Run manually via **Back Up Now** / **Stop**, or let the scheduler execute automatically while DSH is open (with automatic one-time catch-up on next launch for missed scheduled windows). Single-message `.eml` exports and scheduled/manual backup items respect `limits.max_email_export_mb` (default `50` MiB, configurable `1–100`).
- **Dedicated Backup History Tab:** Click **View History** or open the **Backup History** tab to inspect every manual and scheduled run with KPI totals, trigger/outcome filters, search, expandable failure details, pagination, legacy `audit.jsonl` compatibility, and non-destructive two-step clear.

## Tool Reference (17 Tools)

| Tool | Tier | Description |
| --- | --- | --- |
| `exchange_list_folders` | P0 | List mail folder tree (`path`, `name`, `readable` only; no internal IDs or unread counts) |
| `exchange_search_emails` | P0 | Search emails inside a permitted folder or across all permitted folders (`folder` omitted / `"*"`), with `subject`/`from`/`to`/`cc`/`query`/`has_attachments` & date filters |
| `exchange_read_email` | P0 | Read full email body, headers, and attachment metadata (re-verifies live folder ACL before read) |
| `exchange_list_recent_emails` | P0 | Aggregate recent emails across all readable folders sorted newest-first (1–90 days) |
| `exchange_save_draft` | P0 | Save a new standalone draft to Drafts in the active source (`in_reply_to` writes reply headers in EWS only; Local Outlook cannot write read-only headers; never sends) |
| `exchange_reply_draft` | P0 | Create a native Reply / Reply All draft on top of an existing email (preserves quoted history and default recipients; omit `subject` override to keep native conversation threading in macOS Outlook; never sends) |
| `exchange_update_draft` | P0 | Partially update an existing draft |
| `exchange_delete_draft` | P0 | Delete an existing draft (moves to Deleted Items) |
| `exchange_get_thread` | P1 | Reconstruct full conversation thread chronologically (rejects whole thread if any member is in a forbidden folder) |
| `exchange_parse_jira_notifications` | P1 | Extract Jira issue keys, status transitions, assignees, priorities, and latest comments |
| `exchange_extract_todos` | P1 | Extract action items, deadlines, reply requests, and verbatim context snippets |
| `exchange_summarize_project` | P1 | Summarize project timeline, blockers, and next actions with traceable `source_email_id` links |
| `exchange_download_attachment` | P1 | Download attachments ≤ 25 MiB with sanitized filenames (returns `content_base64` when ≤ 1 MiB) |
| `exchange_save_email` | P1 | Save an email in its original RFC 822 (`.eml`) format to disk (≤ `max_email_export_mb`, default 50 MiB, `0600`), optionally saving non-inline attachments alongside (`include_attachments: true`) |
| `exchange_move_email` | P1 | Move an email between two permitted folders |
| `exchange_mark_email` | P1 | Mark an email read/unread or flagged/unflagged |
| `exchange_delete_email` | P1 | Move an email to Deleted Items (`permanent: true` is always rejected with `PERM_001`) |

> **Draft & Local Outlook notes:** To preserve native conversation threading, use `exchange_reply_draft` and omit `subject` override (changing `subject` keeps quoted history but may split the draft into a separate conversation in macOS Outlook). In Local Outlook mode, `in_reply_to` on standalone drafts cannot write read-only headers (use `exchange_reply_draft` to create or rework a same-subject threaded reply), drafts are saved locally for Outlook to sync itself, and draft operations require authorizing the **Drafts** folder (switching to a new source or mailbox also requires re-authorizing folders).

## Error Codes

| Code | Meaning | Retry Policy |
| --- | --- | --- |
| `AUTH_001` | Invalid credentials, expired password, or locked account | No retry |
| `EMAIL_001` | Email, attachment, or folder not found | No retry |
| `PERM_001` | Forbidden folder, Emergency Lock active, ambiguous path, or permanent delete attempt | No retry |
| `NET_001` | Non-HTTPS URL, DNS/TLS error, connection error, or timeout | No retry |
| `RATE_001` | Exchange server busy / throttled (`429` / `503` / `ErrorServerBusy`) | Exponential backoff ×3 (`1s` / `2s` / `4s`) |
| `ATT_001` | Attachment exceeds 25 MiB limit, `.eml` export exceeds `max_email_export_mb` (default 50 MiB), or item attachment lacks MIME content | No retry |

## Requirements

- **Network Exchange (EWS) mode:** On-premises Microsoft Exchange Server with HTTPS EWS + NTLM authentication (compatible with Exchange 2013/2016/2019/SE; Microsoft 365 / OAuth2 is out of scope).
- **Local Outlook (macOS) mode:** macOS with Microsoft Outlook for Mac installed and synced to the target Exchange account, plus macOS Automation permission granted to allow reading local synced content (unsupported on Windows/Linux).
