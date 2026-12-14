# Mail Assistant

Privacy-first, draft-only foundational email plugin for Microsoft Exchange, supporting **Network Exchange (HTTPS EWS + NTLM)** and **Local Outlook (macOS)** as mutually exclusive mail sources: folder-scoped search and reading, full conversation thread reconstruction, standalone / native reply / native forward drafts (with local file attachment add/remove), category & importance tagging, batch organization & subfolder creation, lossless `.eml` export & retention-only local backup, plus transparent **Agent Activity History** and **Backup History**.

## Highlights

- **Mutually Exclusive Mail Sources (Network EWS / Local macOS Outlook):** Switch cleanly between **Network Exchange (EWS)** and **Local Outlook (macOS)** across all 16 tools and manual/scheduled local backups. Local mode needs only the matching Exchange email address (no EWS URL, password, or credential-store access) and preserves per-account ACLs across switches; first-time switches or account changes default to an empty whitelist. After probing folders, **select folder permissions below first, then click Save above**.
- **Complete Draft-Only Composition Workflow:** Create standalone drafts (`exchange_save_draft`), native quoted Reply / Reply All drafts (`exchange_reply_draft`), native Forward drafts preserving original attachments and body (`exchange_forward_draft`), field-level updates (`exchange_update_draft`), and add/remove local file attachments—saved exclusively to **Drafts** for manual human review and sending.
- **Categories, Importance, Batch Organization & Subfolders:** Read and update `categories` and `importance`; batch move, mark, or recoverably delete up to 50 emails per call; query `unread_count` and `total_count` strictly on **authorized folders only** (`include_counts`); and create child folders under authorized parents (`exchange_create_folder`).
- **One-Click Global Sidebar Access & Dual History Tabs:** Dedicated **Mail Assistant** navigation entry in DSH's top-left rail, paired with **Activity History** and **Backup History** tabs featuring KPI counters, category filters, keyword search, and two-step non-destructive clear.
- **Original `.eml` Export & Retention-Only Local Backup:** Save individual emails as RFC 822 `.eml` files (`exchange_save_email`, optional non-inline attachments), or schedule manual/periodic local `.eml` backups that remain intact even when server messages are removed.

## Safety & Privacy Guarantees

- **Draft-only by architecture:** No send-mail tool is registered and zero send calls exist anywhere in the source; drafts save exclusively to **Drafts** in the active source.
- **No permanent delete:** Calling `exchange_delete_email` with `permanent: true` fails closed unconditionally with `PERM_001` before any backend call; supported deletion moves messages to **Deleted Items** only.
- **On-demand `@mail` activation:** All 16 `exchange_*` tools and mail system guidance stay hidden from the model until the user types a standalone `@mail` token (word-bounded; ignores `@mail2`, `user@mail.company.com`, and assistant/tool messages).
- **Folder-level ACLs & Emergency Lock:** Supports **Whitelist** (exact path match, zero implicit inheritance) and **Blacklist** (blocks folder and descendants). `include_counts: true` returns counts strictly for `readable: true` folders only; `exchange_create_folder` requires an authorized parent and never mutates whitelist ACLs automatically. Reads live `state.json` (`0600`) on every call alongside a top-pinned **Emergency Access Lock**.
- **Attachment path confinement & credential isolation:** Draft attachments are capped at 10 files and 25 MiB total, checked via `realpath` to block `$DSH_HOME/dsh-exchange` and `.credentials.yaml` (`PERM_001`). EWS passwords stay in `$DSH_HOME/.credentials.yaml` (`0600`) or `DSH_EXCHANGE_PASSWORD`; Local Outlook mode never reads/writes EWS fields or credentials. Plain `http://` URLs are rejected (`NET_001`).
- **Dual-layer `0600` local logging:**
  - Security Audit Log (`$DSH_HOME/dsh-exchange/audit.jsonl`, append-only): metadata allowlist only (`ts`, `action`, `folder`, `emailId`, `outcome`, `code`, `count`, `elapsedMs`), never storing subjects, bodies, or passwords, untouched by UI clear.
  - Agent Activity History (`$DSH_HOME/dsh-exchange/activity.jsonl`, rolling cap 500): human-readable summaries without passwords, bodies, or attachment bytes; denied `read_email` calls never record restricted subjects or senders.
- **Export limits & backup isolation:** Attachment downloads are capped at **25 MiB**, `.eml` exports default to **50 MiB** (`max_email_export_mb`, `1–100`) with `0600` atomic writes, and backup history (`backup-history.jsonl`, rolling cap 200) is kept separate from **Agent Activity History**.

## Quick Start

1. Open the panel below, or go to **Mail Assistant** in the left rail / **Settings → Mail Assistant**, and select your mail source:
   - **Network Exchange (EWS):** Enter your HTTPS **EWS URL**, **Login Account (Email or AD Username)**, **Domain (optional)**, and **Password** (or `DSH_EXCHANGE_PASSWORD`).
   - **Local Outlook (macOS):** Enter the exact matching Exchange email address configured in local Microsoft Outlook for Mac; grant **macOS Automation permission** on first use. Reads already-synced content only while Outlook handles sync itself.
2. Click **Connect & Load Folders** (or **Load Local Outlook Folders**) to fetch your folder tree.
3. Choose **Whitelist** or **Blacklist** in **Folder Access Policy** below first, select target folders, then click **Save** above (draft operations in Local Outlook mode require authorizing **Drafts**).
4. Type `@mail` (or choose `mail` from the `@` menu) in any conversation:
   - `@mail Check unread and total counts across my authorized folders`
   - `@mail Search the last 7 days for schedule emails and pull the full thread`
   - `@mail Draft a Reply All with ~/Documents/report.pdf attached and mark it high importance`
   - `@mail Tag these processed notices with category "Archived" and batch move them to Archive`
   - `@mail Create a "2026-Q4" subfolder under "Projects" and export this key email as an .eml backup`

## Local Backup

The **Configuration** tab includes a compact **Local Backup** card:

- **Lossless `.eml` Archive & Retention-Only:** Writes RFC 822 `.eml` files (`0600` atomic writes under `<Backup Directory>/<folder>/<YYYY-MM>/<YYYY-MM-DD>_<subject>_<hash>.eml`, default `~/Mail-Assistant-Backup`), drag-and-drop importable into Outlook and never deleted if server emails are removed.
- **Dual-Key Deduplication & Scheduling:** Uses `.mail-assistant-backup-index.jsonl` (`0600`) keyed by `emailId` + `internetMessageId`; supports manual Run/Stop and `Every 6 hours`, `Daily`, or `Weekly` schedules with startup catch-up; logs runs in the separate **Backup History** tab.

## Tool Reference (16 Tools)

| Tool | Tier | Description |
| --- | --- | --- |
| `exchange_list_folders` | P0 | List mail folder tree (supports `readable_only` and `include_counts` returning `unread_count` & `total_count` strictly on `readable: true` folders) |
| `exchange_create_folder` | P1 | Create a single-level subfolder under an authorized parent folder (does not alter whitelist ACLs automatically) |
| `exchange_search_emails` | P0 | Search emails inside a permitted folder or across all permitted folders (`folder` omitted / `"*"` / `"ALL"`), returning summaries and `categories` |
| `exchange_read_email` | P0 | Read full body, headers, attachment metadata, and `categories` (supports `mark_as_read`; re-verifies live folder ACL before read) |
| `exchange_list_recent_emails` | P0 | Merge recent emails across all readable folders newest-first (1–90 days; includes `categories`) |
| `exchange_save_draft` | P0 | Save a standalone draft to Drafts with optional `importance`, `categories`, and local `attachments` (max 10 files / 25 MiB total; never sends) |
| `exchange_reply_draft` | P0 | Create a native Reply / Reply All draft preserving quoted history and default recipients, with optional `importance`, `categories`, and local `attachments` (never sends) |
| `exchange_forward_draft` | P0 | Create a native Forward draft preserving original attachments and quoted message, with optional note, `importance`, `categories`, and extra local `attachments` (never sends) |
| `exchange_update_draft` | P0 | Partially update an existing draft, including `importance`, `categories`, `add_attachments`, and `remove_attachment_ids` |
| `exchange_delete_draft` | P0 | Delete an existing draft (moves to Deleted Items) |
| `exchange_get_thread` | P1 | Reconstruct full thread chronologically (`ConversationId` + `References`); denies entire thread if any member sits in a restricted folder |
| `exchange_download_attachment` | P1 | Download attachments ≤ 25 MiB with sanitized filenames (returns `content_base64` when ≤ 1 MiB) |
| `exchange_save_email` | P1 | Save an email as RFC 822 `.eml` on disk (≤ `max_email_export_mb`, default 50 MiB, `0600`), optionally saving non-inline attachments (`include_attachments: true`) |
| `exchange_move_email` | P1 | Move one (`email_id`) or up to 50 emails (`email_ids`) between two permitted folders |
| `exchange_mark_email` | P1 | Mark one (`email_id`) or up to 50 emails (`email_ids`) `is_read`, `is_flagged`, `importance`, and/or `categories` |
| `exchange_delete_email` | P1 | Move one (`email_id`) or up to 50 emails (`email_ids`) to Deleted Items (`permanent: true` is always rejected with `PERM_001`) |

> **Draft & Local Outlook notes:** To keep native conversation threading in macOS Outlook, use `exchange_reply_draft` without overriding `subject`. In Local Outlook mode, `in_reply_to` on standalone drafts cannot write read-only headers, drafts save locally for Outlook to sync, and draft operations require authorizing **Drafts**.

## Error Codes

| Code | Meaning | Retry Policy |
| --- | --- | --- |
| `AUTH_001` | Invalid/expired credentials, locked account, or Outlook Automation denied | No retry |
| `EMAIL_001` | Email, attachment, or folder not found, or sibling folder conflict | No retry |
| `PERM_001` | Forbidden folder, Emergency Lock active, ambiguous path, protected attachment path, or permanent delete attempt | No retry |
| `NET_001` | Non-HTTPS URL, DNS/TLS error, connection error, or timeout | No retry |
| `RATE_001` | Exchange server busy / throttled (`429` / `503` / `ErrorServerBusy`) | Exponential backoff ×3 (`1s` / `2s` / `4s`) |
| `ATT_001` | Attachment count/size limit exceeded (`25 MiB`), `.eml` export exceeds `max_email_export_mb`, or missing MIME content | No retry |

## Requirements

- **Network Exchange (EWS) mode:** On-premises Microsoft Exchange Server with HTTPS EWS + NTLM authentication (compatible with Exchange 2013/2016/2019/SE; Microsoft 365 / OAuth2 is out of scope).
- **Local Outlook (macOS) mode:** macOS with Microsoft Outlook for Mac installed and synced to the target Exchange account, plus macOS Automation permission granted (unsupported on Windows/Linux).
