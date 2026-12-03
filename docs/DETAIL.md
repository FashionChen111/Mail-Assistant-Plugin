# Mail Assistant

Draft-only, privacy-first Microsoft Exchange (HTTPS EWS + NTLM) mail assistant for enterprise and certification project management workflows (Widevine, AirPlay2, DTS, Dolby, etc.): folder-scoped email search and reading, conversation thread reconstruction, heuristic Jira notification and todo extraction, certification project summarization, transparent **Agent Activity History**, and **draft-only** composition triggered on demand via `@mail`.

## Highlights

- **One-Click Global Sidebar Access:** Dedicated **Mail Assistant** entry in DeepSeek Harness's top-left navigation rail, toggleable anytime from Settings, this plugin page, or the Mail Assistant panel itself.
- **Agent Activity History Panel:** Inspect which emails the Agent read (subject, sender, folder), which drafts it created or updated (subject, recipients, length), searches and analyses run, and blocked attempts (`PERM_001`), with KPI counters, category filters, keyword search, and two-step display clear.
- **Draft-Only & Recoverable-Only Delete:** Zero email-sending capability exists in the codebase or tool registry; all composition saves to Exchange **Drafts** for human review in Outlook/OWA, and deletes only move messages to **Deleted Items**.
- **Folder Whitelist/Blacklist & Instant Emergency Lock:** Folder privacy policy updates take effect immediately without restart, with a top-pinned **Emergency Access Lock** switch to cut off all Agent mailbox access in one click.
- **In-Panel Version Check & One-Click GitHub / Gitee Updates:** Displays the running plugin version in the header, automatically checks the matching GitHub or Gitee mirror index for newer releases, supports inline-confirmed one-click hot-updates for Git-installed copies (temporarily exiting the panel and hiding the sidebar icon for ~10–30s while DSH reloads), automatically pops up a post-upgrade **What's New** dialog once reloaded, and offers copyable upgrade guidance for `.tgz` installs.

## Safety & Privacy Guarantees

- **Draft-only by architecture:** No `exchange_send_email` tool is registered and no EWS `Send` / `SendAndSaveCopy` call exists anywhere in the source.
- **No permanent delete:** Calling `exchange_delete_email` with `permanent: true` is unconditionally refused with `PERM_001` before any EWS request is sent.
- **On-demand `@mail` activation:** All 16 `exchange_*` tools and mail system prompt guidance stay hidden from the model until the user explicitly types a standalone `@mail` token (word-boundary matched; ignores `@mail2`, `user@mail.company.com`, and assistant/tool messages).
- **Folder-level ACLs:** Supports **Whitelist** (strict exact folder path match, zero implicit subfolder inheritance) and **Blacklist** (blocks listed folder and all descendants). Every tool call reads live `state.json` (`0600` atomic writes) so changes apply immediately.
- **Credential isolation:** Passwords are stored exclusively in DSH's host credential service (`$DSH_HOME/.credentials.yaml`, mode `0600`) or injected via `DSH_EXCHANGE_PASSWORD`—never written to `state.json`, config files, logs, or API responses.
- **Strict HTTPS:** Plain `http://` EWS endpoints are rejected at both save time and connect time (`NET_001`).
- **Dual-layer local logging (`0600`):**
  - Security Audit Log (`$DSH_HOME/dsh-exchange/audit.jsonl`, append-only): strict metadata allowlist (`ts`, `action`, `folder`, `emailId`, `outcome`, `code`, `count`, `elapsedMs`), never storing subjects, bodies, or credentials, and untouched by UI history clear.
  - Agent Activity History (`$DSH_HOME/dsh-exchange/activity.jsonl`, rolling cap 500): human-readable safe summaries without passwords, email bodies, or raw attachment payloads; denied `read_email` calls never record restricted subjects or senders.
- **Attachment cap & path safety:** Attachments are strictly capped at **25 MiB** (`ATT_001`) with sanitized basenames to prevent path traversal.

## Quick Start

1. Configure your connection in the panel below, or via **Mail Assistant** in the left rail / **Settings → Mail Assistant**: enter your HTTPS **EWS URL** (e.g. `https://exchange.company.com/EWS/Exchange.asmx`), **Login Account (Email or AD Username, not your display name)**, **Domain (optional)**, and **Password** (or set `DSH_EXCHANGE_PASSWORD`).
2. Click **Connect & Load Folders** to verify connectivity and fetch your Exchange folder tree.
3. Choose **Whitelist** or **Blacklist**, select folders, and click **Save**—changes take effect on the very next tool call.
4. Type `@mail` (or pick `mail` from the `@` trigger menu) in any conversation:
   - `@mail Check recent Widevine emails; support hasn't replied in 3 days—draft a polite follow-up reminder`
   - `@mail Review recent AirPlay2 schedule emails and summarize the current certification timeline`
   - `@mail Check recent Jira notification emails assigned to me`
   - `@mail Summarize emails from the last 7 days and list my action items`

Follow-up turns in the same conversation retain access automatically, while other conversations without `@mail` remain completely isolated.

## Tool Reference (16 Tools)

| Tool | Tier | Description |
| --- | --- | --- |
| `exchange_list_folders` | P0 | List mail folder tree (`path`, `name`, `readable` only; no internal IDs or unread counts) |
| `exchange_search_emails` | P0 | Search emails inside a permitted folder or across all permitted folders (`folder` omitted / `"*"`), with `subject`/`from`/`to`/`cc`/`query`/`has_attachments` & date filters |
| `exchange_read_email` | P0 | Read full email body, headers, and attachment metadata (re-verifies live folder ACL before read) |
| `exchange_list_recent_emails` | P0 | Aggregate recent emails across all readable folders sorted newest-first (1–90 days) |
| `exchange_save_draft` | P0 | Save a new standalone draft to Exchange Drafts (supports `in_reply_to`; never sends) |
| `exchange_reply_draft` | P0 | Create a native threaded Exchange Reply / Reply All draft on top of an existing email (preserves quoted history and default recipients; never sends) |
| `exchange_update_draft` | P0 | Partially update an existing draft |
| `exchange_delete_draft` | P0 | Delete an existing draft (moves to Deleted Items) |
| `exchange_get_thread` | P1 | Reconstruct full conversation thread chronologically (rejects whole thread if any member is in a forbidden folder) |
| `exchange_parse_jira_notifications` | P1 | Extract Jira issue keys, status transitions, assignees, priorities, and latest comments |
| `exchange_extract_todos` | P1 | Extract action items, deadlines, reply requests, and verbatim context snippets |
| `exchange_summarize_project` | P1 | Summarize project timeline, blockers, and next actions with traceable `source_email_id` links |
| `exchange_download_attachment` | P1 | Download attachments ≤ 25 MiB with sanitized filenames (returns `content_base64` when ≤ 1 MiB) |
| `exchange_move_email` | P1 | Move an email between two permitted folders |
| `exchange_mark_email` | P1 | Mark an email read/unread or flagged/unflagged |
| `exchange_delete_email` | P1 | Move an email to Deleted Items (`permanent: true` is always rejected with `PERM_001`) |

## Error Codes

| Code | Meaning | Retry Policy |
| --- | --- | --- |
| `AUTH_001` | Invalid credentials, expired password, or locked account | No retry |
| `EMAIL_001` | Email, attachment, or folder not found | No retry |
| `PERM_001` | Forbidden folder, Emergency Lock active, ambiguous path, or permanent delete attempt | No retry |
| `NET_001` | Non-HTTPS URL, DNS/TLS error, connection error, or timeout | No retry |
| `RATE_001` | Exchange server busy / throttled (`429` / `503` / `ErrorServerBusy`) | Exponential backoff ×3 (`1s` / `2s` / `4s`) |
| `ATT_001` | Attachment exceeds 25 MiB limit | No retry |

## Requirements

- **Exchange Server:** On-premises Microsoft Exchange Server with HTTPS EWS + NTLM authentication (compatible with Exchange 2013/2016/2019/SE; Microsoft 365 / OAuth2 is out of scope).
