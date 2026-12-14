<div align="center">

<img src="./icon.svg" width="60" height="60" alt="Mail Assistant Logo" />

# Mail Assistant (`@local/dsh-exchange`)

**Draft-only, privacy-first Microsoft Exchange (Network EWS + NTLM or Local macOS Outlook) plugin bundle for DeepSeek Harness (`>=0.2.2-rc.3 <0.3.0`)**

**English** | [简体中文](./README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/FashionChen111/Mail-Assistant-Plugin?style=flat-square&logo=github&color=4176e6&label=Release)](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek_Harness-%3E%3D0.2.2--rc.3-2563eb?style=flat-square)](#requirements)
[![Node.js](https://img.shields.io/badge/Node.js-%5E22.19_%7C%7C_%3E%3D24-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Exchange](https://img.shields.io/badge/Exchange-EWS_%2B_NTLM_%7C_Local_Outlook-0078d4?style=flat-square)](#requirements)

[![Safety](https://img.shields.io/badge/Safety-Draft--Only_%C2%B7_Zero_Send-16a34a?style=flat-square)](#safety--privacy-guarantees)
[![Delete Guard](https://img.shields.io/badge/Delete-Recoverable_Only-d97706?style=flat-square)](#safety--privacy-guarantees)
[![Privacy](https://img.shields.io/badge/Privacy-Folder_ACL_%C2%B7_Local_0600-4f46e5?style=flat-square)](#safety--privacy-guarantees)
[![Trigger](https://img.shields.io/badge/Trigger-%40mail_On--Demand-7c3aed?style=flat-square)](#usage)
[![Tools](https://img.shields.io/badge/Tools-17_EWS_Actions-0ea5e9?style=flat-square)](#tool-reference-17-tools)

</div>

---

Designed for enterprise and certification project management workflows (Widevine, AirPlay2, DTS, Dolby, etc.): folder-scoped email search and reading, conversation thread reconstruction, heuristic Jira notification & todo extraction, certification project summarization, lossless `.eml` export & retention-only local backup, transparent **Agent Activity History**, and **draft-only** email composition triggered on demand via `@mail`.

---

## DSH Version & Branch Matrix

Supported DeepSeek Harness (DSH) host version and active branches:

| Target DSH Version | Branch | Node.js | Tag & Notes |
| :--- | :--- | :--- | :--- |
| **`>=0.2.2-rc.3 <0.3.0`** | [`main`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/main) | `^22.19.0 \|\| >=24` | `v3.0.0` — stable release; active development & release trunk for DSH `0.2.2-rc.3` (pre-bundled EWS, zero runtime npm dependencies) |

> CI automatically publishes pre-bundled runtime artifacts to [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) and the DSH plugin market index to [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market) on every `v*` tag. Earlier compatibility/adapter branches are archived and no longer maintained.

---

## Highlights

> **v3.0.0 highlights:** Mail Assistant now supports two mutually exclusive mail sources — **Network Exchange (EWS)** and **Local Outlook (macOS)** (read via the locally running Microsoft Outlook for Mac; no EWS URL or password needed). Folder permissions are remembered per source and per mailbox: a first-time switch or account change defaults to an empty whitelist and requires explicit re-authorization. The success hint after loading folders now shows the correct order — select folders in **Folder Access Policy** below first, then click **Save** above.

- **Dual Mail Source Switch (Network EWS / Local macOS Outlook):** Choose between **Network Exchange (EWS)** and **Local Outlook (macOS)** in settings across all 17 `exchange_*` tools and manual/scheduled backups. Local Outlook mode needs only the uniquely matched Exchange email address, never requires or mutates EWS fields/credentials, and preserves `localEmail` when switching back to EWS. Folder ACLs are remembered separately per source and mailbox identity—first-time switches or account changes default to an empty whitelist (all folders blocked) until you probe and explicitly authorize folders, while global Emergency Lock applies across all sources.

- **One-Click Global Sidebar Access:** Dedicated **Mail Assistant** entry in DSH's top-left global navigation rail (alongside **Plugins** and **Automation tasks**), toggleable anytime from Settings, Plugins, or the Mail Assistant page itself.
- **Agent Activity History Tab:** Review every email the Agent read (subject, sender, folder), every draft it created or updated (subject, recipients, char count), searches, analyses, and blocked (`PERM_001`) attempts—with KPI counters, category filter chips, keyword search, and 2-step Clear History.
- **Zero-Send & Zero-Permanent-Delete Safety:** Structurally impossible for the Agent to send emails or permanently delete messages.
- **Original `.eml` Export & Retention-Only Local Backup:** Save individual emails in original RFC 822 `.eml` format via `exchange_save_email` (with optional non-inline attachments), or archive permitted folders locally in `.eml` format (manual or scheduled with startup catch-up, drag-and-drop importable into Outlook, never deleted when server emails are removed).
- **Live Folder ACL & Emergency Lock:** Fine-grained whitelist/blacklist folder permissions and a top-pinned one-click **Emergency Access Lock** that takes effect immediately without restarting DSH.

---

## Safety & Privacy Guarantees

- **Draft-only (structural):** No `exchange_send_email` tool exists, and the codebase contains zero EWS `Send` / `SendAndSaveCopy` execution paths. All drafted emails are saved to Drafts in the active source (in Local Outlook mode, saved locally for Outlook to sync itself and requiring **Drafts** folder authorization) for manual review and sending in Outlook/OWA.
- **No permanent deletion:** `exchange_delete_email` with `permanent: true` is unconditionally rejected with `PERM_001` before any EWS request. Supported deletion only moves messages to **Deleted Items**.
- **On-demand `@mail` activation:** All 17 `exchange_*` tools and Exchange prompt instructions remain hidden from the model until the user explicitly sends a standalone `@mail` token (word-bounded; ignores `@mail2`, `user@mail.company.com`, and assistant/tool messages).
- **Folder-level access control:** Supports `whitelist` (exact path match, no implicit inheritance) and `blacklist` (path + all subfolders denied), plus an instant global **Emergency Lock** switch. Folder policies are stored separately per mail source and mailbox identity (`accessPolicies`): switching sources or changing accounts never silently carries over the previous account's ACL (especially `blacklist`), defaulting to an empty whitelist (deny all) until you probe the new account and explicitly authorize folders. `state.json` (`0600`, atomic writes) is read fresh on every tool call so policy updates take effect immediately without restarting DSH.
- **Credential & field isolation:** In EWS mode, passwords are stored exclusively in DSH's host credential service (`ctx.credentials` → `$DSH_HOME/.credentials.yaml`, mode `0600`) or supplied via the `DSH_EXCHANGE_PASSWORD` environment variable. Passwords are never written to `state.json`, config files, logs, or API responses. In **Local Outlook (macOS)** mode, no EWS URL or password is required, saving in local mode never reads/writes EWS fields or credentials, and switching back to EWS preserves your local Outlook email address.
- **Strict source validation & HTTPS:** Historical configs without a source field default to EWS, while invalid source values fail closed instead of falling back to network EWS. Plain `http://` EWS endpoints are rejected at both save time and connect time (`NET_001`). Non-macOS environments explicitly reject Local Outlook mode.
- **Dual-layer local logging (`0600`):**
  - **Security Audit Log (`$DSH_HOME/dsh-exchange/audit.jsonl`, append-only, `0600`):** Strictly metadata-only (`ts`, `action`, `folder`, `emailId`, `outcome`, `code`, `count`, `elapsedMs`)—never subjects, bodies, or credentials, and never modified when clearing UI history.
  - **Agent Activity History (`$DSH_HOME/dsh-exchange/activity.jsonl`, rolling cap 500, `0600`):** Stores human-readable safe summaries (email/draft subjects, senders/recipients, search queries, Jira keys, attachment filenames) for the in-app **Activity History** tab, while strictly stripping passwords, email bodies (`body_text`/`body_html`), and raw attachment payloads (`content_base64`). Denied `read_email` calls never record forbidden email subjects or senders.
- **Attachment/export cap & path safety (`0600`):** Individual attachments are strictly capped at **25 MiB** (`max_attachment_mb`, range `1–25`) and `.eml` email exports at **50 MiB** by default (`max_email_export_mb`, range `1–100`), checked before download/export and before disk write (`ATT_001`). Filenames and folder segments are sanitized and written atomically with mode `0600`.
- **Retention-only local backup isolation:** Local `.eml` backup follows the selected source (EWS or Local Outlook), reuses live folder ACLs and Emergency Lock (stopping immediately if locked, revoked, or if the active source/account changes mid-run so an old job never continues under a new account/ACL), never deletes local `.eml` files when server emails are deleted or moved, and writes status/history/audit (`local_backup`) to `backup-status.json`, `backup-history.jsonl` (`0600`, rolling cap 200), and `audit.jsonl` without polluting **Agent Activity History**.

---

## Requirements

- **DSH Harness:** `>=0.2.2-rc.3 <0.3.0`
- **Node.js:** `^22.19.0 || >=24`
- **Network Exchange (EWS) mode:** On-premises Microsoft Exchange Server with HTTPS EWS + NTLM authentication (verified against Exchange Server SE 15.2.2562.49; EWS negotiated as Exchange 2013 for compatibility with 2013/2016/2019/SE). Microsoft 365 / OAuth2 is out of scope.
- **Local Outlook (macOS) mode:** macOS (`darwin`) with Microsoft Outlook for Mac synced to the target Exchange account and macOS Automation permission granted (reads already-synced local content only; Outlook syncs on its own; unsupported on Windows/Linux).

---

## Installation

> 💡 **Hit an install or activation error (`ENOENT`, stale directory links, or missing `git` on Windows)?** Follow the [Installation Troubleshooting & Residual Cleanup Guide (中文)](./docs/TROUBLESHOOTING.zh-CN.md) first—your Exchange settings and credentials remain safe.

### Option 1: From GitHub Release Tarball (Recommended)

Download `Mail-Assistant-DSH-0.2.2-rc.3-v3.0.0.tgz` from the [GitHub Releases](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases) page (or build it locally via `npm run pack:release`), then install using either method below:

#### 1. Via DSH Web UI (Recommended)

1. Open **Plugins → Add plugin** in the DSH Web UI.
2. Enter the **full absolute path** to the downloaded `.tgz` file, for example:
   ```text
   /Users/<your-username>/Downloads/Mail-Assistant-DSH-0.2.2-rc.3-v3.0.0.tgz
   ```
   > **Note:** Do **not** use a tilde prefix (`~/Downloads/...`). The Web UI input does not expand `~` like a shell and will treat it as an npm package name (`not a package name the registry accepts`).
3. Leave the **Registry / Install source** on its default option (**npm official registry** or **China mirror**) — do **not** switch to **Custom URL**. Because EWS is pre-bundled with zero runtime npm dependencies, installation does not fetch external packages from any registry.
4. Click **Install / Add**. When upgrading from an older tarball version, uninstall the previous version first before installing the new `.tgz` (your Exchange configuration, folder ACLs, credentials, and activity history live in separate local storage and are preserved across reinstalls).

#### 2. Via CLI

```bash
dsh plugin --profile <your-profile> add /path/to/Mail-Assistant-DSH-0.2.2-rc.3-v3.0.0.tgz
```

> Note: `.tgz` installs display current/latest versions and update status in the panel, and provide a one-click copy of the pinned Git spec plus a direct link to GitHub Releases. To enable **in-panel one-click hot-updates** natively, use Option 2 below.

### Option 2: GitHub Market Index / Pinned Git URL (Supports One-Click In-Panel Updates)

Each tag release also publishes a pre-bundled runtime tree (no `prepare` build script required) to the [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) branch and updates the DSH `format: 1` market index on [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market):

- **DSH Market Index URL (`market-index.json`):**
  ```text
  https://raw.githubusercontent.com/FashionChen111/Mail-Assistant-Plugin/market/market-index.json
  ```
- **Pinned Git Install Spec (replace `<40-char-dist-commit-sha>` with the latest `dist-0.2.2-rc3` commit SHA shown in `market-index.json` or the in-panel copy button):**
  ```text
  git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>
  ```

You can paste the pinned Git spec into **Plugins → Add plugin** (or pass it to `dsh plugin --profile <your-profile> add ...`). Once installed from Git, clicking **Check for Updates → Update** in the plugin header upgrades `@local/dsh-exchange` in place.

> **China / Gitee Mirror Option (No GitHub Access Required):** A synchronized public mirror is hosted on Gitee (`https://gitee.com/chongfengshi/Mail-Assistant-Plugin`). Install via `git+https://gitee.com/chongfengshi/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>`, and Mail Assistant will automatically check updates and hot-update directly from Gitee without connecting to GitHub.

> **Note during upgrade:** While DSH swaps and reloads the plugin bundle (~10–30 seconds), Mail Assistant will temporarily exit and its sidebar icon will briefly disappear before returning automatically. Your configuration, folder ACLs, credentials, and activity history remain intact.

### Option 3: From Local Source Directory

```bash
git clone https://github.com/FashionChen111/Mail-Assistant-Plugin.git
cd Mail-Assistant-Plugin
npm install
dsh plugin --profile <your-profile> add "$(pwd)"
```

In the DSH Web UI (**Plugins → Add plugin**), you can also enter the full absolute path to a local source directory after running `npm install`.

### Verify Composition

```bash
dsh --profile <your-profile> --dump-config
```

You should see the `# == @local/dsh-exchange` layer with default limits and trigger configuration.

### Troubleshooting & Cleaning Stale Files

If you hit `failed to import: Error: ENOENT: ...\.dsh\plugins\dsh-exchange\index.js` or a broken prior install, clean stale plugin files first before reinstalling (**your personal config stays safe**—do **not** delete `.dsh/dsh-exchange/` or `.dsh/.credentials.yaml`):

1. Uninstall `@local/dsh-exchange` in DSH (**Plugins → Installed**) and **fully quit DeepSeek Harness** (exit from the Windows system tray icon / press `Cmd + Q` on macOS).
2. Remove stale bundle links/entries (adjust `twen-dsh` if using another profile):
   - **Windows PowerShell:**
     ```powershell
     $ProfileDir = "$env:USERPROFILE\.dsh\profiles\twen-dsh"
     Remove-Item -Recurse -Force -ErrorAction SilentlyContinue `
       "$env:USERPROFILE\.dsh\plugins\dsh-exchange", `
       "$ProfileDir\node_modules\@local\dsh-exchange", `
       "$ProfileDir\node_modules\.pnpm\*dsh-exchange*", `
       "$ProfileDir\pnpm-lock.yaml"
     $Pkg = "$ProfileDir\package.json"
     if (Test-Path $Pkg) {
       $j = Get-Content $Pkg -Raw -Encoding UTF8 | ConvertFrom-Json
       if ($j.dependencies) { $j.dependencies.PSObject.Properties.Remove("@local/dsh-exchange") }
       if ($j.dsh.profile.bundles) { $j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne "@local/dsh-exchange" }) }
       [IO.File]::WriteAllText($Pkg, ($j | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
     }
     ```
   - **macOS Terminal:**
     ```bash
     PROFILE="twen-dsh"
     rm -rf "$HOME/.dsh/plugins/dsh-exchange" "$HOME/.dsh/profiles/$PROFILE/node_modules/@local/dsh-exchange" "$HOME/.dsh/profiles/$PROFILE/node_modules/.pnpm/"*dsh-exchange* "$HOME/.dsh/profiles/$PROFILE/pnpm-lock.yaml"
     node -e 'const fs=require("fs"),p=process.env.HOME+"/.dsh/profiles/twen-dsh/package.json";if(fs.existsSync(p)){const j=JSON.parse(fs.readFileSync(p,"utf8"));if(j.dependencies)delete j.dependencies["@local/dsh-exchange"];if(j.dsh?.profile?.bundles)j.dsh.profile.bundles=j.dsh.profile.bundles.filter(b=>b!=="@local/dsh-exchange");fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")}'
     ```
3. Reopen DeepSeek Harness and reinstall. On Windows, if `'git' is not recognized` appears when using a Git URL, install Git for Windows (adding `git` to `PATH`) and restart Harness completely, or install from a `.tgz` file path directly (do not extract it). See [TROUBLESHOOTING.zh-CN.md](./docs/TROUBLESHOOTING.zh-CN.md) for full details.

---

## Configuration & Activity History UI

Open **Mail Assistant** directly from the top-left global sidebar (alongside **Plugins** and **Automation tasks**), or via **Settings → Mail Assistant** / **Plugins → Mail Assistant**.

### 1. Configuration Tab (`Configuration`)

1. **Version & Update Bar (in header):** Displays the running plugin version (`v2.x.y`), lets you reopen the release notes modal via **What's New**, automatically checks the GitHub market index (`market-index.json`) for newer releases (with a manual **Check** button), offers inline-confirmed **One-Click Update** for Git/registry-installed copies (and pops a post-upgrade **What's New** dialog once reloaded), or copyable pinned Git spec + GitHub Releases link for `.tgz` installs.
2. **Emergency Access Lock (pinned at top):** One-click instant lock/unlock across all tabs and both mail sources—blocks every Exchange tool immediately with `PERM_001`.
3. **Mail Source & Connection:** Switch mutually exclusively between:
   - **Network Exchange (EWS):** Enter your HTTPS **EWS URL** (e.g. `https://exchange.company.com/EWS/Exchange.asmx`), **Login Account (Email or AD Username, not display name)**, **Domain (optional)**, and **Password** (or set `DSH_EXCHANGE_PASSWORD` in your environment).
   - **Local Outlook (macOS):** Enter the uniquely matched Exchange email address configured in local Microsoft Outlook for Mac (stored independently; initial switch can reuse your EWS email). Requires macOS Automation permission, reads already-synced content only, and relies on Outlook to sync on its own without EWS URL/password or credential-store access.
4. **Connect & Load Folders / Load Local Outlook Folders:** Tests the active source and loads your full mail folder hierarchy (switching sources or accounts automatically invalidates stale folder trees and late responses, and issues a short-lived probe grant so you can explicitly authorize folders for a newly switched account in the same save).
5. **Folder Access Policy:** Remembered independently per source and mailbox identity. First-time switches or account changes default to an empty whitelist (all folders blocked) with a re-authorization prompt; choose **Whitelist** or **Blacklist** mode and select folders after loading the account's folder tree. Checking a parent folder cascades to all subfolders in the UI so saved paths remain explicit. Switching to a new source or mailbox requires re-authorizing folders, and draft operations in Local Outlook mode require authorizing the **Drafts** folder.
6. **Local Backup (compact card in Configuration tab):** Archive emails from permitted folders locally in lossless RFC 822 `.eml` format (`0600` atomic writes under `<Backup Directory>/<folder>/<YYYY-MM>/<YYYY-MM-DD>_<subject>_<hash>.eml`), directly drag-and-drop importable back into Microsoft Outlook:
   - **Privacy & Retention:** Reuses the **Folder Access Policy** and **Emergency Lock** above (live-checked across folders, pages, and downloads) and is strictly **retention-only**—removing or moving messages on Exchange never deletes local `.eml` backups.
   - **Deduplication:** Maintains a local `.mail-assistant-backup-index.jsonl` (`0600`) keyed by both `emailId` and `internetMessageId` to skip moved/existing emails on subsequent runs and self-heal if a local `.eml` file is removed from disk.
   - **Manual & Scheduled Execution:** Configure **Backup Directory** (default `~/Mail-Assistant-Backup`; supports `~/`, rejects filesystem roots), **Backup Range** (`All emails`, `Last 90 days`, `Last 365 days`), and **Auto Backup Schedule** (`Off (manual only)`, `Every 6 hours`, `Daily`, `Weekly` with local run time / weekday). Click **Back Up Now** / **Stop** for manual runs with live progress, or let the scheduler run automatically while DSH is open—missed windows automatically catch up once on next launch (transient `NET_001` failures retry up to 2 times at 15-minute intervals).
7. **Navigation Shortcut:** Toggle **Show shortcut in top-left global sidebar** to hide or restore the top-left global entry at any time.
8. **Save:** Persists atomically (`0600`) and takes effect on the very next tool call (and updates backup schedule state).

### 2. Agent Activity History Tab (`Activity History`)

Switch to the **Activity History** tab on any Mail Assistant entry point to inspect what the Agent has done:

- **KPI Summary Strip:** Total actions, Emails Read, Drafts saved/updated, and Blocked/Failed attempts.
- **Filters & Search:** Filter by category (`All`, `Read`, `Drafts`, `Search`, `Analysis`, `Organize`, `Blocked`) or search by subject, sender, folder, project keyword, or Jira key.
- **Legacy Compatibility:** Automatically displays pre-existing `audit.jsonl` entries alongside rich `activity.jsonl` summaries (local backup runs are isolated in the dedicated **Backup History** tab).
- **2-Step Clear History:** Clears visible UI history cleanly using a `clearedAt` watermark while keeping the underlying `audit.jsonl` security audit log completely intact on disk.

### 3. Local Backup History Tab (`Backup History`)

Switch to the **Backup History** tab (or click **View History** inside the **Local Backup** card) to review every manual and scheduled local `.eml` backup run:

- **KPI Summary Strip:** Total Runs, Emails Backed Up, Total Size, and Issue Runs (`Partial` / `Failed` / `Blocked`).
- **Filters, Search & Failure Details:** Filter by `All`, `Manual`, `Scheduled`, `Succeeded`, `Partial`, or `Failed / Stopped`; search by backup directory, range, error code, or failure folder/reason; expand **Failure details** on partial runs to inspect skipped items (`folder`, `[code]`, message) without storing email bodies or subjects.
- **Legacy Compatibility & Storage:** Stored locally in `$DSH_HOME/dsh-exchange/backup-history.jsonl` (`0600`, rolling cap 200 runs), smoothly merging historical `local_backup` records from `audit.jsonl` (badged `Audit log`).
- **Non-Destructive 2-Step Clear History:** Clearing hides visible backup history via a `clearedAt` watermark only—backed-up `.eml` files, `.mail-assistant-backup-index.jsonl`, `backup-status.json` schedule slots, and `audit.jsonl` stay completely untouched.

### 4. Tunable Limits (`~/.dsh/profiles/<profile>/cordis.patch.yml`)

```yaml
- insert:
    - id: dsh-exchange
      name: '@local/dsh-exchange'
      config:
        limits:
          max_search_results: 100
          max_attachment_mb: 25
          max_email_export_mb: 50
          max_body_chars: 20000
          request_timeout_seconds: 30
        trigger:
          explicit_prefix: '@mail'
```

---

## Usage

In any DSH conversation, type `@mail` (or pick `@mail` from the `@` composer menu):

- `@mail 看下最近 Widevine 的邮件，support 三天没回，帮我起草一封温柔客气的提醒草稿`
- `@mail 看下最近 AirPlay2 周期情况的邮件，汇总当前项目的计划排期`
- `@mail 看下最近 Jira 有没有什么和我相关的工单通知`
- `@mail 汇总最近 7 天的邮件，列出我的待办事项`

Subsequent turns in the same session keep `exchange_*` tools enabled; unrelated sessions without `@mail` never see any email tools.

---

## Tool Reference (17 Tools)

| Tool | Priority | Description |
| --- | --- | --- |
| `exchange_list_folders` | P0 | List mail folders (`path`, `name`, `readable`) without internal IDs or unread counts |
| `exchange_search_emails` | P0 | Search emails in one permitted folder or across all permitted readable folders (`folder` omitted / `"*"`), with `subject`/`from`/`to`/`cc`/`query`/`has_attachments` & date filters |
| `exchange_read_email` | P0 | Read full email text/HTML, headers, and attachment metadata (re-checks live folder) |
| `exchange_list_recent_emails` | P0 | Merge recent emails across all currently readable folders (1–90 days) |
| `exchange_save_draft` | P0 | Save a new standalone draft to Drafts in the active source (`in_reply_to` writes reply headers in EWS only; Local Outlook cannot write read-only headers; never sends) |
| `exchange_reply_draft` | P0 | Create a native Reply / Reply All draft on top of an existing email (preserves quoted history and default recipients; omit `subject` override to keep native conversation threading in macOS Outlook; never sends) |
| `exchange_update_draft` | P0 | Update specified fields of an existing draft |
| `exchange_delete_draft` | P0 | Move an existing draft to Deleted Items |
| `exchange_get_thread` | P1 | Reconstruct full thread chronologically (`ConversationId` + `References`); denies whole thread if any member is in a restricted folder |
| `exchange_parse_jira_notifications` | P1 | Heuristically extract Jira issue updates (`issue_key`, status transition, assignee, priority, comment) |
| `exchange_extract_todos` | P1 | Heuristically extract candidate deadlines, reply requests, and action items with verbatim `context` |
| `exchange_summarize_project` | P1 | Summarize certification project timeline, blocking issues, and next actions with traceable `source_email_id` |
| `exchange_download_attachment` | P1 | Download attachment ≤ 25 MiB with sanitized filename (`content_base64` returned if ≤ 1 MiB) |
| `exchange_save_email` | P1 | Save an email in its original RFC 822 (`.eml`) format to disk (≤ `max_email_export_mb`, default 50 MiB, `0600`), optionally saving non-inline attachments alongside (`include_attachments: true`) |
| `exchange_move_email` | P1 | Move email between two permitted folders |
| `exchange_mark_email` | P1 | Mark email read/unread and/or flagged/unflagged |
| `exchange_delete_email` | P1 | Move email to Deleted Items (`permanent: true` always returns `PERM_001`) |

> **Draft & Local Outlook notes:** To preserve native conversation threading, use `exchange_reply_draft` and omit `subject` override (changing `subject` keeps quoted history but may split the draft into a separate conversation in macOS Outlook). In Local Outlook mode, `in_reply_to` on standalone drafts cannot write read-only headers (use `exchange_reply_draft` to create or rework a same-subject threaded reply), drafts are saved locally for Outlook to sync itself, and draft operations require authorizing the **Drafts** folder (switching to a new source or mailbox also requires re-authorizing folders).

---

## Error Codes

| Code | Meaning | Retry Policy |
| --- | --- | --- |
| `AUTH_001` | Invalid/expired credentials or locked account | No retry |
| `EMAIL_001` | Email, attachment, or folder not found | No retry |
| `PERM_001` | Forbidden folder, emergency lock, ambiguous path, or permanent delete attempt | No retry |
| `NET_001` | Non-HTTPS endpoint, DNS, TLS certificate, connection, or timeout failure | No retry |
| `RATE_001` | Server busy / throttled (`429` / `503` / `ErrorServerBusy`) | 3 retries (`1s` / `2s` / `4s`) |
| `ATT_001` | Attachment exceeds 25 MiB limit, `.eml` export exceeds `max_email_export_mb` (default 50 MiB), or item attachment lacks MIME content | No retry |

---

## Development & Testing

```bash
# Install dependencies
npm install

# Run full unit test suite (node --test)
npm test

# Run local HTTPS+NTLM wire integration test (real Exchange tests auto-skip unless env vars are set)
npm run test:integration
```

To run optional live Exchange server integration tests:

```bash
DSH_EXCHANGE_TEST_URL="https://exchange.company.com/EWS/Exchange.asmx" \
DSH_EXCHANGE_TEST_EMAIL="user@company.com" \
DSH_EXCHANGE_TEST_DOMAIN="COMPANY" \
DSH_EXCHANGE_TEST_USERNAME="user123" \
DSH_EXCHANGE_PASSWORD="your-password" \
npm run test:integration
```
