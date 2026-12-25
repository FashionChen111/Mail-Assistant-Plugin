<div align="center">

<img src="./icon.svg" width="60" height="60" alt="Mail Assistant Logo" />

# Mail Assistant (`@local/dsh-exchange`)

**Privacy-first, draft-only Microsoft Exchange foundational email plugin for DeepSeek Harness (`>=0.3.0-rc.4 <0.4.0`), supporting Network EWS + NTLM, Old/Classic Outlook, and New Outlook (read-only)**

[简体中文](./README.md) | **English**

[![Release](https://img.shields.io/github/v/release/FashionChen111/Mail-Assistant-Plugin?style=flat-square&logo=github&color=4176e6&label=Release)](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek_Harness-%3E%3D0.3.0--rc.4_%3C0.4.0-2563eb?style=flat-square)](#requirements)
[![Node.js](https://img.shields.io/badge/Node.js-%5E24.22.3_%7C%7C_%3E%3D26.13.1-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Exchange](https://img.shields.io/badge/Exchange-EWS_%2B_NTLM_%7C_Local_Outlook-0078d4?style=flat-square)](#requirements)

[![Safety](https://img.shields.io/badge/Safety-Draft--Only_%C2%B7_Zero_Send-16a34a?style=flat-square)](#safety--privacy-guarantees)
[![Delete Guard](https://img.shields.io/badge/Delete-Recoverable_Only-d97706?style=flat-square)](#safety--privacy-guarantees)
[![Privacy](https://img.shields.io/badge/Privacy-Folder_ACL_%C2%B7_Local_0600-4f46e5?style=flat-square)](#safety--privacy-guarantees)
[![Trigger](https://img.shields.io/badge/Trigger-%40mail_On--Demand-7c3aed?style=flat-square)](#usage)
[![Tools](https://img.shields.io/badge/Tools-16_Mail_Tools-0ea5e9?style=flat-square)](#tool-reference-16-tools)

</div>

---

Focused cleanly on solid, privacy-first foundational email primitives for AI Agents: folder-scoped email search and reading, full conversation thread reconstruction, standalone / native reply / native forward draft composition (with local file attachment add/remove), category & importance tagging, batch organization & subfolder creation, lossless `.eml` export & retention-only local backup, plus transparent **Agent Activity History** and **Backup History**—leaving higher-level reasoning to the conversational LLM itself.

---

## DSH Version & Branch Matrix

Supported DeepSeek Harness (DSH) host versions and active branches:

| Target DSH Version | Branch | Node.js | Notes |
| :--- | :--- | :--- | :--- |
| **`>=0.3.0-rc.4 <0.4.0`** | [`main`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/main) | `^24.22.3 \|\| >=26.13.1` | Mail Assistant `v4.0.0` targets DSH `0.3.0-rc.4`, incompatible with DSH `0.2.x` |

> On every `v*` tag, CI automatically updates [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) with the pre-bundled runtime artifact and updates the plugin market index on [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market). The distribution branch keeps its original name. Check `engines.dsh` for each release’s compatibility. Older development branches are archived.

---

## Highlights

- **Three Mutually Exclusive Mail Sources (Network EWS / Old Outlook / New Outlook read-only):**
  - **Network Exchange (EWS):** HTTPS URL + account/password; all 16 tools, Local Index, and local backup are available.
  - **Old Outlook — Classic (macOS):** the former Local Outlook source, using macOS Automation with classic Outlook for Mac; all 16 tools (including local draft writes) and manual/scheduled local backup work, with no EWS URL/password.
  - **New Outlook (Read-only, macOS):** reads only the local `HxStore.hxd` cache, **never connects to EWS, never reads EWS URL/password, and never falls back to network mode**; requires Full Disk Access (FDA). Only 5 read-only tools work: `exchange_list_folders`, `exchange_search_emails`, `exchange_read_email`, `exchange_list_recent_emails`, `exchange_get_thread`. Unavailable: `exchange_create_folder`, `exchange_save_draft`, `exchange_reply_draft`, `exchange_forward_draft`, `exchange_update_draft`, `exchange_delete_draft`, `exchange_move_email`, `exchange_mark_email`, `exchange_delete_email`, `exchange_download_attachment`, `exchange_save_email` (plus `mark_as_read` and local `.eml` backup). Unopened messages may have preview only, attachments metadata only, and raw MIME is unavailable.
  - **Old vs New Outlook guide:** Classic/Old Outlook shows the classic Mail/Calendar/Contacts tabs and folder sidebar with a top-right "New Outlook" switch; New Outlook uses the modern top search/toolbar layout without that switch (the Outlook menu has "Revert to Legacy Outlook") and stores its cache in `HxStore.hxd`. Both local source panels show this guide.
  - Local sources never read/write EWS fields or host credentials; settings are preserved across switches. After loading folders, follow the clear order: **select folder permissions below first, then click Save above**.
- **Local Index (Preview, off by default):** For Network Exchange (EWS), enable it in Settings to incrementally sync authorized folders' headers, bodies, and attachment metadata via EWS `SyncFolderHierarchy` / `SyncFolderItems` into a local `node:sqlite` (FTS5 trigram) index for fast offline Chinese search with zero third-party runtime dependencies. All writes remain direct EWS calls; queries and thread reconstruction re-check live folder ACLs and Emergency Lock, and transparently fall back to live EWS when unsynced or unavailable.
- **Complete Draft-Only Composition Workflow:** Create standalone drafts (`exchange_save_draft`), native quoted Reply / Reply All drafts (`exchange_reply_draft`), native Forward drafts preserving original attachments and quoted threads (`exchange_forward_draft`), field-level updates (`exchange_update_draft`), and add/remove local file attachments—always saved to Drafts and never sent automatically.
- **Categories, Importance, Batch Organization & Subfolder Creation:** Read and update `categories` and `importance` levels; batch move (`exchange_move_email`), mark (`exchange_mark_email`), or recoverably delete (`exchange_delete_email`) up to 50 messages per call; request unread/total counts on **authorized folders only** (`include_counts`); and create child folders under authorized parents (`exchange_create_folder`).
- **Lossless `.eml` Export & Retention-Only Local Backup:** Save individual emails as RFC 822 `.eml` files via `exchange_save_email` (with optional non-inline attachments), or schedule automatic/manual local `.eml` backups (every 6h, daily, or weekly with startup catch-up) that remain untouched even if server emails are deleted or moved.
- **Top-Left Global Sidebar Entry & Dual History Tabs:** Dedicated **Mail Assistant** entry in DSH's top-left navigation rail, paired with **Activity History** and **Backup History** tabs featuring KPI cards, category filters, keyword search, and non-destructive two-step clear.

---

## Safety & Privacy Guarantees

- **Draft-only by architecture:** No send-mail tool exists and the codebase contains zero EWS send execution paths. Drafts save strictly to **Drafts** in the active source (in Old Outlook mode, saved locally and synced by Outlook itself, requiring **Drafts** authorization; New Outlook is read-only and has no draft tools) for human review before sending.
- **No permanent deletion:** Passing `permanent: true` to `exchange_delete_email` fails closed unconditionally with `PERM_001` before any backend call; deletions only move messages to **Deleted Items**.
- **On-demand `@mail` activation:** All 16 `exchange_*` tools and Exchange system instructions remain hidden until the user sends a standalone `@mail` token (word-bounded; ignores `@mail2`, `user@mail.company.com`, and assistant/tool messages).
- **Per-account folder ACLs & instant Emergency Lock:**
  - Supports **Whitelist** (exact path match, zero implicit subfolder inheritance) and **Blacklist** (blocks folder + all descendants).
  - Stored per source and mailbox identity (`accessPolicies`): switching sources or accounts defaults to an empty whitelist (deny all) instead of silently inheriting another account's ACL/blacklist.
  - Zero count leakage for forbidden folders: `exchange_list_folders` with `include_counts: true` returns `unread_count` and `total_count` **strictly on `readable: true` folders only**.
  - Controlled folder creation: `exchange_create_folder` requires an authorized parent folder and never alters whitelist rules automatically.
  - Reads live `state.json` (`0600` atomic writes) on every call, alongside a top-pinned global **Emergency Access Lock**.
- **Local Index (Preview) isolated storage:** Only when explicitly enabled, each EWS account gets its own SQLite index under `$DSH_HOME/dsh-exchange/local-index/` (directory `0700` / files `0600`). Queries re-check live whitelist/blacklist ACLs and Emergency Lock; revoked or tightened folders are pruned on the next sync, and any thread containing a restricted-folder member is rejected as a whole (`PERM_001`).
- **Attachment path confinement & credential isolation:**
  - Draft attachments are capped at **10** files and total size limits, resolved via `realpath`, and blocked from reading `$DSH_HOME/dsh-exchange` or `.credentials.yaml` (`PERM_001`).
  - EWS passwords stay in `$DSH_HOME/.credentials.yaml` (`0600`) or `DSH_EXCHANGE_PASSWORD`—never stored in `state.json`, logs, or HTTP responses; Old/New Outlook modes never ask for EWS URLs or access credential storage.
  - Plain `http://` EWS URLs are rejected (`NET_001`) at save and connect time.
- **Dual-layer `0600` local logs:**
  - Security Audit Log (`$DSH_HOME/dsh-exchange/audit.jsonl`, append-only): strict metadata allowlist (`ts`, `action`, `folder`, `emailId`, `outcome`, `code`, `count`, `elapsedMs`) with zero subjects, bodies, or secrets, preserved across UI clear.
  - Agent Activity History (`$DSH_HOME/dsh-exchange/activity.jsonl`, rolling cap 500): human-readable summaries without passwords, bodies, or attachment bytes; denied `read_email` calls never record restricted subjects or senders.
- **Size caps & retention-only backup isolation:** Individual attachments are capped at **25 MiB** (`max_attachment_mb`, `1–25`) and `.eml` exports default to **50 MiB** (`max_email_export_mb`, `1–100`) written atomically (`0600`). Local backup enforces live ACLs & Emergency Lock (stopping immediately on lock/revocation/source change) and isolates its history in `backup-history.jsonl` (`0600`, rolling cap 200).

---

## Requirements

- **DeepSeek Harness (DSH):** `>=0.3.0-rc.4 <0.4.0`
- **Node.js:** `^24.22.3 || >=26.13.1`
- **Network Exchange (EWS) mode:** On-premises Microsoft Exchange Server with HTTPS EWS + NTLM (2013/2016/2019/SE; verified on Exchange Server SE `15.2.2562.49`). Microsoft 365 / OAuth2 is out of scope.
- **Old Outlook — Classic (macOS) mode:** macOS (`darwin`) with classic Microsoft Outlook for Mac synced to the target Exchange account and Automation permission granted (reads already-synced local content only; unsupported on Windows/Linux).
- **New Outlook (Read-only, macOS) mode:** macOS (`darwin`) with New Outlook synced to the target account, Full Disk Access granted to the host app, and a system `python3` available on PATH (macOS typically provides `/usr/bin/python3`; override with `DSH_OUTLOOK_NEW_PYTHON`); reads only the local `HxStore.hxd` cache, supports the 5 read-only tools above, and does not support drafts/move/mark/delete/export/backup or EWS connectivity.

---

## Installation

> 💡 **Hit an install/activation error (`ENOENT`, stale directory links, or missing `git` on Windows)?** Follow [Installation Troubleshooting & Residual Cleanup Guide (中文)](./docs/TROUBLESHOOTING.zh-CN.md) first—your personal settings and credentials stay intact.

### Option 1: Install a Tarball (Recommended)

Run `npm ci` and `npm run pack:release` in the source directory to build `Mail-Assistant-DSH-0.3.0-rc.4-v4.0.0.tgz`. For downloads from [GitHub Releases](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases), check the target DSH version and use the actual filename in the examples below.

#### 1. DSH Web UI (Recommended)

1. Open **Plugins → Add plugin** in DSH.
2. Paste the **full absolute path** to the `.tgz` file:
   ```text
   /Users/<your-username>/Downloads/Mail-Assistant-DSH-0.3.0-rc.4-v4.0.0.tgz
   ```
   > **Note:** Do **not** use `~/Downloads/...`; the Web UI does not expand `~` like a shell.
3. Keep the default registry option (**do not** switch to Custom URL)—EWS is pre-bundled with zero runtime npm dependencies.
4. Click **Install / Add** (uninstall any older `.tgz` version first when upgrading manually; `$DSH_HOME` config, ACLs, credentials, and histories are preserved).

#### 2. CLI

```bash
dsh plugin --profile <your-profile> add /path/to/Mail-Assistant-DSH-0.3.0-rc.4-v4.0.0.tgz
```

### Option 2: GitHub Market Index / Pinned Git URL (In-Panel One-Click Updates)

Each tag release pushes a pre-bundled runtime tree to [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) and updates [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market):

- **DSH Market Index URL (`market-index.json`):**
  ```text
  https://raw.githubusercontent.com/FashionChen111/Mail-Assistant-Plugin/market/market-index.json
  ```
- **Pinned Git Install Spec:** every GitHub Release page includes the pinned Git install URL for that release commit (for example `git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>`), ready to paste into DSH **Plugins → Add Plugin**:
  ```text
  git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>
  ```

- **China / Gitee Mirror:** Install via `git+https://gitee.com/chongfengshi/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>` for direct Gitee update checks and hot-updates without GitHub access (`.tgz` installs also fall back to Gitee automatically when GitHub is unreachable).

> **Upgrade Note:** During an in-panel **Check for Updates → Update**, Mail Assistant briefly reloads for ~10–30s before restoring your configuration, ACLs, credentials, and histories intact.

### Option 3: Local Source Directory

```bash
git clone https://github.com/FashionChen111/Mail-Assistant-Plugin.git
cd Mail-Assistant-Plugin
npm install
dsh plugin --profile <your-profile> add "$(pwd)"
```

### Verify Composition

```bash
dsh --profile <your-profile> --dump-config
```

You should see the `# == @local/dsh-exchange` layer with default limits and trigger configuration.

### Troubleshooting & Cleaning Stale Files

If you hit `failed to import: Error: ENOENT: ...\.dsh\plugins\dsh-exchange\index.js` or a stale installation error, clean stale files first (**your personal data stays safe**—do **not** delete `.dsh/dsh-exchange/` or `.dsh/.credentials.yaml`):

1. Uninstall `@local/dsh-exchange` in DSH (**Plugins → Installed**) and **fully quit DeepSeek Harness** (exit tray on Windows / `Cmd + Q` on macOS).
2. Remove stale plugin entries (adjust `twen-dsh` if using another profile):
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
3. Reopen DeepSeek Harness and reinstall. See [TROUBLESHOOTING.zh-CN.md](./docs/TROUBLESHOOTING.zh-CN.md) for full details.

---

## Configuration & History UI

Open **Mail Assistant** from the top-left global sidebar, **Settings → Mail Assistant**, or **Plugins → Mail Assistant**:

1. **Configuration Tab:** Includes the header Version & Update bar, global **Emergency Access Lock**, **Mail Source & Connection** switcher (EWS / Old Outlook — Classic / New Outlook read-only), folder probing, **Folder Access Policy** (configure folder selections below before clicking **Save** above; Old Outlook drafts require authorizing **Drafts**), the compact **Local Backup** card (directory, range, schedule, live Run/Stop, dual-key deduplication; unavailable for New Outlook), and the sidebar shortcut toggle. The New Outlook panel shows the Old vs New distinction guide and the unavailable-tools list and never shows EWS URL/password fields.
2. **Activity History Tab:** KPI cards, category filter chips (`All`, `Read`, `Drafts`, `Search`, `Organize`, `Blocked`), keyword search, legacy `audit.jsonl` merge, and two-step non-destructive display clear.
3. **Backup History Tab:** Dedicated audit of manual and scheduled `.eml` backup runs with expandable failure summaries and non-destructive clear (never deletes `.eml` files, deduplication index, schedule slots, or `audit.jsonl`).
4. **Tunable Limits (`~/.dsh/profiles/<profile>/cordis.patch.yml`):** Configure `limits.max_search_results` (`100`), `limits.max_attachment_mb` (`25`), `limits.max_email_export_mb` (`50`), `limits.max_body_chars` (`20000`), `limits.request_timeout_seconds` (`30`), and `trigger.explicit_prefix` (`'@mail'`).

---

## Usage

Type `@mail` (or choose `mail` from the `@` menu) in any DSH conversation:

- `@mail Check unread and total counts across my authorized folders`
- `@mail Search the last 7 days for schedule emails and pull the full thread`
- `@mail Draft a Reply All with ~/Documents/report.pdf attached and mark it high importance`
- `@mail Tag these processed notices with category "Archived" and batch move them to Archive`
- `@mail Create a "2026-Q4" subfolder under "Projects" and export this key email as an .eml backup`

Follow-up turns in the same session keep `exchange_*` tools active; conversations without `@mail` remain completely isolated.

---

## Tool & Mail Source Support Matrix

| Tool | Network Exchange (EWS) | Old Outlook — Classic | New Outlook (Read-only) |
| --- | :---: | :---: | :---: |
| `exchange_list_folders` | ✅ | ✅ | ✅ |
| `exchange_search_emails` | ✅ | ✅ | ✅ |
| `exchange_read_email` | ✅ | ✅ | ✅ (`mark_as_read` unsupported) |
| `exchange_list_recent_emails` | ✅ | ✅ | ✅ |
| `exchange_get_thread` | ✅ | ✅ | ✅ |
| `exchange_create_folder` | ✅ | ✅ | ❌ |
| `exchange_save_draft` | ✅ | ✅ | ❌ |
| `exchange_reply_draft` | ✅ | ✅ | ❌ |
| `exchange_forward_draft` | ✅ | ✅ | ❌ |
| `exchange_update_draft` | ✅ | ✅ | ❌ |
| `exchange_delete_draft` | ✅ | ✅ | ❌ |
| `exchange_move_email` | ✅ | ✅ | ❌ |
| `exchange_mark_email` | ✅ | ✅ | ❌ |
| `exchange_delete_email` | ✅ | ✅ | ❌ |
| `exchange_download_attachment` | ✅ | ✅ | ❌ |
| `exchange_save_email` | ✅ | ✅ | ❌ |
| Local `.eml` backup | ✅ | ✅ | ❌ |

> Old Outlook means classic Microsoft Outlook for Mac via macOS Automation; New Outlook reads only the local synced cache, never connects to EWS, and requires Full Disk Access (FDA).

## Tool Reference (16 Tools)

| Tool | Tier | Description |
| --- | --- | --- |
| `exchange_list_folders` | P0 | List mail folder tree (`path`, `name`, `readable`; when `include_counts: true`, adds `unread_count` & `total_count` strictly on `readable: true` folders only) |
| `exchange_create_folder` | P1 | Create a child folder under an authorized parent folder (does not alter whitelist ACLs automatically) |
| `exchange_search_emails` | P0 | Search emails in one permitted folder or across all permitted readable folders (`folder` omitted / `"*"` / `"ALL"`), returning summaries and `categories` |
| `exchange_read_email` | P0 | Read full email body, headers, attachment metadata, and `categories` (supports `mark_as_read`; re-verifies live folder ACL before read) |
| `exchange_list_recent_emails` | P0 | Merge recent emails across all currently readable folders newest-first (1–90 days; includes `categories`) |
| `exchange_save_draft` | P0 | Save a standalone draft to Drafts with optional `importance`, `categories`, and up to 10 local file `attachments` (max 25 MiB total; never sends) |
| `exchange_reply_draft` | P0 | Create a native Reply / Reply All draft preserving quoted history and default recipients, with optional `importance`, `categories`, and local `attachments` (never sends) |
| `exchange_forward_draft` | P0 | Create a native Forward draft preserving original attachments and quoted message body, with optional note, `importance`, `categories`, and extra local `attachments` (never sends) |
| `exchange_update_draft` | P0 | Partially update an existing draft, including `importance`, `categories`, `add_attachments`, and `remove_attachment_ids` |
| `exchange_delete_draft` | P0 | Move an existing draft to Deleted Items |
| `exchange_get_thread` | P1 | Reconstruct full thread chronologically (`ConversationId` + `References`); denies the entire thread if any member sits in a restricted folder |
| `exchange_download_attachment` | P1 | Download attachments ≤ 25 MiB with sanitized filenames (returns `content_base64` when ≤ 1 MiB) |
| `exchange_save_email` | P1 | Save an email as RFC 822 `.eml` on disk (≤ `max_email_export_mb`, default 50 MiB, `0600`), optionally saving non-inline attachments (`include_attachments: true`) |
| `exchange_move_email` | P1 | Move one email (`email_id`) or up to 50 emails (`email_ids`) between two permitted folders |
| `exchange_mark_email` | P1 | Mark one email (`email_id`) or up to 50 emails (`email_ids`) read/unread, flagged/unflagged, `importance`, and/or `categories` |
| `exchange_delete_email` | P1 | Move one email (`email_id`) or up to 50 emails (`email_ids`) to Deleted Items (`permanent: true` is always rejected with `PERM_001`) |

> **Draft & Local Outlook notes:** To keep native conversation threading in macOS Outlook, use `exchange_reply_draft` without overriding `subject`. In Old Outlook mode, `in_reply_to` on standalone drafts cannot write read-only headers, drafts save locally for Outlook to sync, and draft tools require authorizing the **Drafts** folder. In **New Outlook (read-only)** mode only `exchange_list_folders`, `exchange_search_emails`, `exchange_read_email`, `exchange_list_recent_emails`, and `exchange_get_thread` are available; the other 11 tools (plus `mark_as_read`) and local `.eml` backup are unavailable.

---

## Error Codes

| Code | Meaning | Retry Policy |
| --- | --- | --- |
| `AUTH_001` | Invalid/expired credentials, locked account, or Outlook Automation denied | No retry |
| `EMAIL_001` | Email, attachment, or folder not found, or sibling folder name conflict | No retry |
| `PERM_001` | Forbidden folder, Emergency Lock active, ambiguous path, protected attachment path, or permanent delete attempt | No retry |
| `NET_001` | Non-HTTPS URL, DNS/TLS error, connection error, or timeout | No retry |
| `RATE_001` | Exchange server busy / throttled (`429` / `503` / `ErrorServerBusy`) | Exponential backoff ×3 (`1s` / `2s` / `4s`) |
| `ATT_001` | Attachment count/size limit exceeded (`25 MiB`), `.eml` export exceeds `max_email_export_mb`, or missing MIME content | No retry |

---

## Development & Testing

```bash
# Install dependencies
npm install

# Run full unit test suite (node --test)
npm test

# Run local HTTPS+NTLM wire integration test (live Exchange tests auto-skip unless env vars are set)
npm run test:integration

# Preview release tarball check without leaving a .tgz behind
npm run pack:release -- --dry-run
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
