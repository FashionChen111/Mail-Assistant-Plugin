# Basic Mail Capabilities & Chinese-Default README Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. First save this plan verbatim to `docs/superpowers/plans/2026-12-14-basic-mail-capabilities-and-zh-readme.md`, then execute Tasks 1–7 sequentially using strict TDD (`superpowers:test-driven-development`) and `superpowers:verification-before-completion`. Keep all commits on local `main` — do **not** bump `package.json` version, create a git tag, or push to `origin`/`gitee` unless the user explicitly requests a release.

**Goal:** Consolidate Mail Assistant around 16 pure foundational email tools (committing the removal of the 3 heuristic NLP tools, adding `exchange_forward_draft`, draft local attachments, `categories` & `importance`, batch `email_ids` on `move`/`mark`/`delete`, authorized-only folder counts + `exchange_create_folder`), and rewrite the READMEs so GitHub `README.md` defaults to Simplified Chinese while English moves to `README.en.md`.

**Architecture:** Both mail backends — Network Exchange EWS (`src/ews/connection.js`) and Local macOS Outlook JXA (`src/outlook/client.js` + `src/outlook/bridge-script.js`) — expose identical adapter methods consumed by shared domain modules (`src/ews/{folders,search,draft,mutate}.js`) and tool definitions (`src/tools/index.js`). Every new capability enforces `@mail` session scoping, global Emergency Lock, per-folder ACLs (including Drafts ACL in Local Outlook mode and zero metadata leakage on restricted folders), and the strict draft-only / recoverable-delete-only safety boundaries.

**Tech Stack:** Node.js (`^22.19.0 || >=24`, ESM, `node:test`), `@deepseek-ai/dsh-tools` (`defineTool`, `ToolArgsError`), pre-bundled `ews-javascript-api@0.15.3` (`dist/ews.cjs`), macOS JXA (`osascript -l JavaScript`).

**Spec:** User requirements in conversation `2173694d-4454-4e84-bc85-f399e5e4b6ac` + `AGENTS.md`.

## Global Constraints

- **Strictly draft-only & recoverable-delete-only:** Never add any email-sending capability; `exchange_delete_email` with `permanent: true` must always fail closed with `PERM_001` before any EWS/Outlook call.
- **Static safety scan in `tests/unit/outlook-bridge.test.js`:** Files under `src/outlook/*.js` (including comments!) must NEVER match `/permanentlyDelete/i`, `/permanently\s+delete/i`, `/SendAndSaveCopy/`, `/\.(?:Send|send)\s*\(/`, `/workingOffline/i`, `/\.defaultAccount\b/`, `/\.onMyComputer\b/`, `/shell\s*:\s*true/`, `/Outlook\.sqlite/i`, `/UBF8T346G9\.Office/i`, or `/child_process['"].*\bexec\b/`.
- **Zero runtime npm dependencies & no committed `dist/ews.cjs`:** Do not commit `dist/ews.cjs` on `main`.
- **Version untouched (`3.0.0`):** Keep `package.json` version at `3.0.0` for now (no version bump, tag, or remote push in this plan).
- **Chinese communication:** All user-facing replies and error messages in `ExchangeError` / `ToolArgsError` use Simplified Chinese.

## Review Focus

1. **Draft attachment path traversal / symlink to sensitive DSH files or oversized files:** Attaching a symlink pointing inside `config.dataDir` or `$DSH_HOME/.credentials.yaml` must fail closed with `PERM_001`; non-regular files (directories/FIFOs), missing files, >10 attachments, or single/cumulative bytes `> config.maxAttachmentBytes` (25 MiB) must fail with `ATT_001` before loading full payloads (Task 2).
2. **Forwarding a draft or restricted-folder email, or unauthorized Drafts in Local Outlook:** `exchange_forward_draft` must reject restricted source folders (`PERM_001`), unauthorized Drafts folder in Local Outlook (`PERM_001`), and draft source emails (`ToolArgsError` in EWS / `CANNOT_FORWARD_DRAFT` → `PERM_001` in Outlook) before creating any draft (Task 3).
3. **Batch `email_ids` partial ACL denials, duplicates, >50 items, and `permanent: true`:** Passing `permanent: true` on `exchange_delete_email` must throw `PERM_001` upfront even with `email_ids`; passing both `email_id` and `email_ids`, empty `email_ids`, or `>50` items throws `ToolArgsError`; single `email_id` preserves exact `{ moved: true }` / `{ updated: true }` / `{ deleted: true }` output; batch `email_ids` deduplicates IDs, executes permitted items, and reports restricted/missing items in `failed` without aborting permitted items (Task 5).
4. **Folder counts privacy leak & whitelist subfolder creation:** `exchange_list_folders` with default `include_counts: false` must keep exact keys `['name', 'path', 'readable']`; with `include_counts: true`, `unread_count` and `total_count` appear ONLY on `readable: true` folders (omitted on `readable: false`); `exchange_create_folder` must require an authorized `parent_folder`, reject `/`/`\`/`..`/duplicate sibling names, never mutate `state.json`, and in `whitelist` mode return `readable: false` with `authorization_hint` when the child path is not pre-whitelisted (Task 6).
5. **README language swap breaking manifest/pack tests:** Replacing `README.zh-CN.md` with `README.en.md` and rewriting `README.md` in Simplified Chinese must atomically update `package.json` (`files`), `tests/unit/manifest.test.js`, `tests/unit/pack.test.js`, and `AGENTS.md` (Task 7).

---

### Step 0: Persist Plan Document

- [ ] Write this complete plan to `docs/superpowers/plans/2026-12-14-basic-mail-capabilities-and-zh-readme.md` using `write_file`.

---

### Task 1: Commit Clean 14-Tool Baseline (Removal of 3 Heuristic NLP Tools)

**Files:**
- Verify existing working-tree changes removing `src/nlp/{jira,todo,summary}.js` and `tests/unit/nlp.test.js`, and updating `src/tools/index.js`, `tests/unit/{activity,backup-scheduler,outlook-bridge,source-switch,tools}.test.js`.

- [ ] **Step 1: Verify current test suite passes on the 14-tool working tree**
  - Run: `npm test`
  - Expected: 154 tests pass, 0 fail.
- [ ] **Step 2: Commit the 14-tool cleanup baseline**
  - Stage ONLY the NLP-removal code/test files (`src/nlp/`, `src/tools/index.js`, `tests/unit/nlp.test.js`, `tests/unit/activity.test.js`, `tests/unit/backup-scheduler.test.js`, `tests/unit/outlook-bridge.test.js`, `tests/unit/source-switch.test.js`, `tests/unit/tools.test.js`; leave `README*` and `docs/DETAIL*` or commit them cleanly as part of the removal) so subsequent tasks have a clean git checkpoint:
    `git commit -m "refactor(tools): 移除三个启发式分析工具，聚焦基础邮件能力"`

---

### Task 2: Draft Local File Attachments (`save_draft`, `reply_draft`, `update_draft`)

**Files:**
- Modify: `src/ews/draft.js`
- Modify: `src/ews/connection.js`
- Modify: `src/outlook/client.js`
- Modify: `src/outlook/bridge-script.js`
- Modify: `src/outlook/errors.js`
- Modify: `src/tools/index.js`
- Test: `tests/unit/draft-thread-att-mutate.test.js`, `tests/unit/outlook-draft.test.js`

**Interfaces:**
- Produces in `src/ews/draft.js`:
  - `export const MAX_DRAFT_ATTACHMENTS = 10`
  - `export async function prepareDraftAttachments(filePaths, { maxAttachmentBytes = 25 * 1024 * 1024, forbiddenDirs = [], loadBase64 = true } = {})`
    - Expands leading `~/` via `os.homedir()`, resolves `realpath` (`ENOENT` → `ExchangeError(ERROR_CODES.ATT_001, ...)`), checks `stat.isFile()` (non-file → `ATT_001`).
    - Resolves `realpath` of each `forbiddenDirs` entry (pass `[limits?.dataDir, limits?.dataDir ? dirname(limits.dataDir) : null]`? Wait: `$DSH_HOME` is `dirname(config.dataDir)` where `.credentials.yaml` lives, while user files live outside `$DSH_HOME`! Specifically: block any file whose `realPath` is inside `realDataDir` (`$DSH_HOME/dsh-exchange`) OR whose `basename(realPath)` is `.credentials.yaml` — so temp test dirs under `/tmp` work normally while `state.json`, `audit.jsonl`, `activity.jsonl`, and `.credentials.yaml` are always blocked with `ExchangeError(ERROR_CODES.PERM_001, '禁止将插件内部状态或宿主凭据文件添加为草稿附件')`!).
    - Rejects `filePaths.length > 10` (`ToolArgsError` or `ATT_001` — use `ExchangeError(ERROR_CODES.ATT_001, '单次最多添加 10 个草稿附件')`), individual `size > maxAttachmentBytes` (`ATT_001`), and cumulative `totalBytes > maxAttachmentBytes` (`ATT_001`).
    - Returns `[{ name: basename(realPath), filePath: realPath, size, ...(loadBase64 ? { base64Content: buf.toString('base64') } : {}) }]`.
  - `saveDraft({ ewsClient, state, limits, args, signal })`: accepts optional `args.attachments` (`string[]`). Note: only load `base64Content` when needed (or pass `{ name, filePath, size, base64Content }` to `ewsClient`; `ewsClient` uses `name` + `base64Content`, while `outlookClient` uses `filePath` and strips `base64Content` before writing `request.json` so `request.json` stays tiny!).
  - `replyDraft({ ewsClient, state, limits, args, signal })`: accepts optional `args.attachments` (`string[]`).
  - `updateDraft({ ewsClient, state, limits, args, signal })`: accepts optional `args.add_attachments` (`string[]`) and `args.remove_attachment_ids` (`string[]`).
- Backend behavior:
  - **EWS (`src/ews/connection.js`)**:
    - `saveDraft`: for each `att` in `payload.attachments ?? []`, call `msg.Attachments.AddFileAttachment(escapeXmlText(att.name), att.base64Content)` before `msg.Save(ews.WellKnownFolderName.Drafts)`.
    - `createReplyDraft`: treat `(payload.attachments?.length > 0)` as `hasOverrides = true`; on bound `draft`, add attachments via `draft.Attachments.AddFileAttachment(escapeXmlText(att.name), att.base64Content)` and call `await draft.Update(ews.ConflictResolutionMode.AlwaysOverwrite)`.
    - `updateDraft`: bind with `PropertySet(BasePropertySet.FirstClassProperties)` (default `Bind` already loads `Attachments`); for each `attId` in `patch.removeAttachmentIds ?? []`, find matching `msg.Attachments.Items.find(a => String(a?.Id ?? '') === String(attId))` (throw `ExchangeError(ERROR_CODES.EMAIL_001, '草稿中不存在指定的附件', { draft_id: draftId, attachment_id: attId })` if missing) and call `msg.Attachments.Remove(target)`; for each `att` in `patch.addAttachments ?? []`, call `msg.Attachments.AddFileAttachment(escapeXmlText(att.name), att.base64Content)`; call `await msg.Update(ews.ConflictResolutionMode.AlwaysOverwrite)`.
  - **Local Outlook (`src/outlook/client.js` + `src/outlook/bridge-script.js` + `src/outlook/errors.js`)**:
    - `client.js`: pass `attachmentPaths: (payload.attachments ?? []).map(a => a.filePath)` (never `base64Content`!) in `saveDraft` and `createReplyDraft`, and `patch.addAttachmentPaths` + `patch.removeAttachmentSpecs` (parsed via `parseAttachmentId(id)` — throw `EMAIL_001` if invalid `att:<idx>:<fp>`) in `updateDraft`.
    - `bridge-script.js`: helper `attachFilesToDraft(app, draft, filePaths)` loops `filePaths` and executes `draft.attachments.push(app.Attachment({ file: Path(String(filePaths[i])) }))`; helper `removeDraftAttachments(app, draft, specs)` matches attachments by `attFingerprint(name, contentType, fileSize)` (checking `spec.index` first, then unique fingerprint fallback; throws `bridgeError('ATT_NOT_FOUND', 'draft attachment not found')` if not found) and calls `app.delete(targetAtt)`. Add `'attachments_failed'` to `ALLOWED_DRAFT_CREATE_REASONS` in `src/outlook/errors.js`.
    - Update `createFakeOutlookEnvironment` in `tests/unit/outlook-bridge.test.js` & `tests/unit/outlook-draft.test.js` so `app.Attachment = (props) => ({ __kind: 'attachment_spec', __props: props })`, `msgProxy.attachments` is a callable collection with `.push(spec)` (reading file size/name from `spec.__props.file` via `statSync`/`basename` or mock bytes) and `app.delete` handles deleting an attachment proxy from `msgRec.attachments`.

- [ ] **Step 1: Write failing unit tests in `tests/unit/draft-thread-att-mutate.test.js` and `tests/unit/outlook-draft.test.js`** covering `prepareDraftAttachments` (regular file ok, `dataDir`/`.credentials.yaml` symlink blocked with `PERM_001`, directory/missing/>10/>`maxAttachmentBytes` blocked with `ATT_001`), EWS `saveDraft`/`replyDraft`/`updateDraft` add & remove attachments, and Outlook JXA `saveDraft`/`replyDraft`/`updateDraft` add & remove attachments.
- [ ] **Step 2: Run tests to verify RED** (`node --test tests/unit/draft-thread-att-mutate.test.js tests/unit/outlook-draft.test.js`).
- [ ] **Step 3: Implement Task 2 across `src/ews/draft.js`, `src/ews/connection.js`, `src/outlook/{client,bridge-script,errors}.js`, and `src/tools/index.js` schemas.**
- [ ] **Step 4: Run full `npm test` to verify GREEN.**
- [ ] **Step 5: Commit** (`git commit -m "feat(draft): 支持草稿添加与移除本地附件并校验路径与大小边界"`).

---

### Task 3: Forward Draft Tool (`exchange_forward_draft`)

**Files:**
- Modify: `src/ews/draft.js`
- Modify: `src/ews/connection.js`
- Modify: `src/outlook/client.js`
- Modify: `src/outlook/bridge-script.js`
- Modify: `src/outlook/errors.js`
- Modify: `src/activity.js`
- Modify: `client.js`
- Modify: `src/tools/index.js`
- Test: `tests/unit/draft-thread-att-mutate.test.js`, `tests/unit/outlook-draft.test.js`, `tests/unit/activity.test.js`

**Interfaces:**
- Produces:
  - `forwardDraft({ ewsClient, state, limits, args = {}, signal })` in `src/ews/draft.js`:
    - Validates: `args.email_id` required non-empty string; `args.to` required string array (`>= 1` recipient via `cleanEmailList(args.to, 'to', { required: true })`); optional `cc`, `bcc`, `subject` (non-empty if provided), `body_text` (optional string, defaults to `''` — forwarding without extra intro note is allowed!), `body_html` (optional string), `attachments` (optional `string[]` validated via `prepareDraftAttachments`).
    - Enforces `assertNotLocked(state)`, fetches `[orig, folders]`, verifies source folder ACL via `assertFolderAllowed(folderEntry.path, state.access)` (`PERM_001` if unknown or denied), rejects `orig.isDraft === true` with `ToolArgsError(['不能对草稿邮件创建转发，请改用 exchange_update_draft 或选择已收到/已发送的邮件'])`.
    - Calls `ewsClient.createForwardDraft(payload, signal)` and returns `{ draft_id, saved_time, forwarded_from_email_id: emailId, subject, to, cc }`.
  - `ewsClient.createForwardDraft(payload, signal)` in `src/ews/connection.js`:
    - Binds original message, calls `const forward = orig.CreateForward()`; if `(payload.bodyText && payload.bodyText.length > 0) || payload.bodyHtml`, sets `forward.BodyPrefix = new ews.MessageBody(bodyType, xmlEscapedContent)`; sets `for (const addr of payload.to) forward.ToRecipients.Add(toEwsEmailAddress(addr))`, plus `cc`/`bcc`; saves strictly via `await forward.Save(ews.WellKnownFolderName.Drafts)` (`SaveOnly`, NEVER send!); if `payload.subject !== undefined` or `payload.attachments?.length > 0`, binds created `draftId`, applies `Subject` override and `AddFileAttachment`, and calls `await draft.Update(ews.ConflictResolutionMode.AlwaysOverwrite)`. Fallback subject: `/^fw(?:d)?:/i.test(origSubject) ? origSubject : (origSubject ? 'FW: ' + origSubject : '')`.
  - `outlookClient.createForwardDraft(payload, signal)` in `src/outlook/client.js` + `handleCreateForwardDraft` in `src/outlook/bridge-script.js`:
    - Mirrors `createReplyDraft`: checks `assertNotEmergencyLocked()`, `assertDraftsFolderAuthorized(tree)`, source message ID account match, live folder permission (with single relocation recheck before mutation), rejects `isPartiallyDownloaded` (`PARTIALLY_DOWNLOADED`) and `isDraftMessage` (`CANNOT_FORWARD_DRAFT` → add case in `src/outlook/errors.js` mapping to `PERM_001` `'不能对草稿邮件创建转发，请改用更新草稿或选择已收到/已发送的邮件'` and include `'forward_create_failed'` in `ALLOWED_DRAFT_CREATE_REASONS`, plus include `context?.op === 'createForwardDraft'` in `isDraftCreateOp`).
    - Invokes `app.forward(loc.msg, { openingWindow: false })` (preserves original HTML/body and original attachments!), verifies unsent outgoing proxy, calls `ensureDraftBoundToAccountAndFolder`, prepends `prefixHtml` only when non-empty, sets `to` (clearing any default and adding `req.to`), optional `cc`, `bcc`, `subject`, and `attachFilesToDraft` if `req.attachmentPaths` present, then runs final ownership/unsent verification.
    - Add `forward(msg, opts)` to `createFakeOutlookEnvironment` in `tests/unit/outlook-bridge.test.js` & `tests/unit/outlook-draft.test.js` (copies original `attachments` and quoted body, sets `FW: ` subject, never sends).
  - Tool `exchange_forward_draft` in `src/tools/index.js`, `ACTION_CATEGORIES.forward_draft = 'draft'` in `src/activity.js`, and `act_forward_draft` (`'转发草稿'` / `'Forward Draft'`) + `histDraftForward` (`'转发原邮件（含原附件与引用）'` / `'Forward (with original quote & attachments)'`) in `client.js`.

- [ ] **Step 1: Write failing tests for `forwardDraft` (EWS, Local Outlook JXA bridge, restricted folder `PERM_001`, draft source rejection, extra attachment on forward, and Activity History formatting).**
- [ ] **Step 2: Run targeted tests to verify RED.**
- [ ] **Step 3: Implement `createForwardDraft`, `forwardDraft`, `exchange_forward_draft`, and activity/UI labels.**
- [ ] **Step 4: Run `npm test` to verify GREEN (and confirm `outlook-bridge.test.js` static safety regex audit passes).**
- [ ] **Step 5: Commit** (`git commit -m "feat(draft): 新增 exchange_forward_draft 原生转发草稿工具"`).

---

### Task 4: Email Categories & Importance (`read`, `search`, `mark_email`, and Draft Tools)

**Files:**
- Modify: `src/ews/connection.js`
- Modify: `src/ews/search.js`
- Modify: `src/ews/draft.js`
- Modify: `src/ews/mutate.js`
- Modify: `src/outlook/client.js`
- Modify: `src/outlook/bridge-script.js`
- Modify: `src/activity.js`
- Modify: `client.js`
- Modify: `src/tools/index.js`
- Test: `tests/unit/draft-thread-att-mutate.test.js`, `tests/unit/read-search.test.js`, `tests/unit/outlook-bridge.test.js`, `tests/unit/outlook-guard.test.js`

**Interfaces:**
- Helpers (in `src/ews/mutate.js` or shared validator imported by `draft.js` & `mutate.js`):
  - `validateImportance(val)`: accepts `'low' | 'normal' | 'high'` (case-insensitive, returns lowercase); throws `ToolArgsError(['importance 必须为 low、normal 或 high'])` otherwise.
  - `validateCategories(val)`: must be an Array of strings (`max 25` items); trims each, drops empty strings, rejects items `> 64` chars or containing control chars (`ToolArgsError`), deduplicates preserving order; `[]` is valid and clears categories.
- Reading `categories`:
  - `src/ews/connection.js`: request `ews.ItemSchema.Categories` in `findItems` and `buildDetailPropertySet()`; extract `categories` via helper `extractCategories(rawItem)` reading `Array.isArray(rawItem?.Categories?.items) ? rawItem.Categories.items.map(String) : []`.
  - `src/outlook/bridge-script.js`: helper `readMessageCategories(msg)` reads `safeArray(() => msg.categories())` and maps each category proxy's `safeStr(() => c.name(), '').trim()` (filtering empty strings); include `categories` on item summaries and full items.
  - `src/ews/search.js` & `src/ews/thread.js` & `src/tools/index.js`: include `categories: Array.isArray(item.categories) ? item.categories : []` in `EMAIL_SUMMARY_SCHEMA` and `EMAIL_DETAIL_SCHEMA`.
- Writing `categories` & `importance`:
  - `exchange_mark_email` (`markEmail` in `src/ews/mutate.js`): accepts any non-empty combination of `is_read` (`boolean`), `is_flagged` (`boolean`), `categories` (`string[]`), `importance` (`'low'|'normal'|'high'`). Throws `ToolArgsError` if none of the 4 is provided.
  - `saveDraft`, `replyDraft`, `forwardDraft`, `updateDraft` (`src/ews/draft.js`): accept optional `importance` and `categories`.
  - EWS write (`src/ews/connection.js`):
    - `applyEwsImportance(msg, imp)` maps `'high' -> ews.Importance.High`, `'low' -> ews.Importance.Low`, `'normal' -> ews.Importance.Normal`.
    - `applyEwsCategories(msg, categories)` calls `msg.Categories.Clear()` and `for (const c of categories) msg.Categories.Add(escapeXmlText(c))`.
  - Local Outlook write (`src/outlook/client.js` + `src/outlook/bridge-script.js`):
    - `applyOutlookPriority(msg, imp)` sets `msg.priority = imp === 'high' ? 'priority high' : (imp === 'low' ? 'priority low' : 'priority normal')`.
    - `applyOutlookCategories(app, msg, names)`: resolves each name against `safeArray(() => app.categories())` case-insensitively; if a category name does not exist yet in `app.categories()`, creates it via `app.categories.push(app.Category({ name: name }))` and re-queries `app.categories()`; assigns `msg.categories = resolvedCategoryProxies` (or `[]` when clearing). Note: in `handleMarkItem`, preserve the existing read-receipt guard whenever `req.isRead === true` BEFORE mutating any property (`isRead`, `todoFlag`, `priority`, `categories`) so failed read-receipt checks still leave the message completely untouched!
  - `src/activity.js` & `client.js`: allow `importance` (string) and `categories` (array) in `SUMMARY_STRING_KEYS` / `SUMMARY_ARRAY_KEYS` and display them in `mark_email` / draft history entries.

- [ ] **Step 1: Write failing tests for reading `categories`, marking `categories` + `importance` (EWS & Outlook, including clearing `categories: []` and read-receipt guard atomicity), and setting `importance` + `categories` on drafts.**
- [ ] **Step 2: Run targeted tests to verify RED.**
- [ ] **Step 3: Implement `categories` & `importance` across EWS, Outlook JXA, schemas, and Activity History.**
- [ ] **Step 4: Run `npm test` to verify GREEN.**
- [ ] **Step 5: Commit** (`git commit -m "feat(mail): 支持邮件分类标签 categories 与重要度 importance 读写"`).

---

### Task 5: Batch Email Organization (`email_ids` on `move_email`, `mark_email`, `delete_email`)

**Files:**
- Modify: `src/ews/mutate.js`
- Modify: `src/tools/index.js`
- Modify: `src/activity.js`
- Modify: `client.js`
- Test: `tests/unit/draft-thread-att-mutate.test.js`, `tests/unit/tools.test.js`

**Interfaces:**
- Constants & validation in `src/ews/mutate.js`:
  - `export const MAX_BATCH_EMAIL_IDS = 50`
  - `resolveTargetEmailIds(args)`:
    - Accepts EITHER `email_id` (non-empty string → `{ isBatch: false, ids: [trimmed] }`) OR `email_ids` (non-empty `string[]` → deduplicated trimmed non-empty IDs, max 50 → `{ isBatch: true, ids }`).
    - Throws `ToolArgsError` if both `email_id` and `email_ids` are provided, if neither is provided, if `email_ids` is empty after trimming, if any element is not a non-empty string, or if `email_ids.length > 50` (`'单次批量操作最多支持 50 封邮件'`).
- Execution & return contract:
  - **Unconditional safety checks run BEFORE resolving items**:
    - `deleteEmail`: if `args.permanent === true`, immediately throw `ExchangeError(ERROR_CODES.PERM_001, ...)` regardless of `email_id` or `email_ids`!
    - Emergency Lock (`state.access.emergencyLock === true`) → immediately throw `PERM_001`.
    - `moveEmail`: `assertFolderAllowed(args.target_folder, state.access)` runs upfront BEFORE any client call!
  - **Single mode (`isBatch === false`)**: preserves exact existing behavior and exact return shape: `{ moved: true }`, `{ updated: true }`, `{ deleted: true }` (throws directly on error, zero breaking changes to existing callers/tests).
  - **Batch mode (`isBatch === true`)**:
    - Fetches `folders = await fetchMailFolders(ewsClient, signal)` once (`moveEmail` also resolves `targetEntry = resolveFolder({ folders, targetPath: normalizedTarget })` once upfront so an invalid `target_folder` fails fast before moving anything).
    - Iterates `ids` sequentially (checking `throwIfAborted(signal)` before each item): fetches `ewsClient.getItem(id, signal)`, checks `sourceFolder` exists and `assertFolderAllowed(sourceFolder.path, state.access)`, then invokes `moveItem` / `markItem` / `deleteItem`.
    - If an individual item fails with `ExchangeError` (e.g., `PERM_001` restricted source folder or `EMAIL_001` missing item), records `{ email_id: id, code: err.code, message: err.message }` in `failed` and continues processing remaining items (rethrows immediately only on `AbortError`).
    - Returns:
      - `moveEmail`: `{ moved: failed.length === 0 && succeeded_ids.length > 0, count: succeeded_ids.length, succeeded_ids, failed }`
      - `markEmail`: `{ updated: failed.length === 0 && succeeded_ids.length > 0, count: succeeded_ids.length, succeeded_ids, failed }`
      - `deleteEmail`: `{ deleted: failed.length === 0 && succeeded_ids.length > 0, count: succeeded_ids.length, succeeded_ids, failed }`
  - Update `exchange_move_email`, `exchange_mark_email`, `exchange_delete_email` in `src/tools/index.js`: make `email_id` optional (`required` removed, validated by `resolveTargetEmailIds`), add `email_ids: { type: 'array', items: { type: 'string' }, description: 'Batch email IDs (1-50, mutually exclusive with email_id).' }`, extend `output.schema.properties` with optional `count`, `succeeded_ids`, `failed`, and record `batchCount` / `failedCount` in `audit` (`count`) & `activity` (`SUMMARY_INTEGER_KEYS`: add `'batchCount'`, `'failedCount'`).

- [ ] **Step 1: Write failing tests for batch `moveEmail`, `markEmail`, `deleteEmail` (all-succeed, mixed allowed + restricted `PERM_001` partial failure, duplicate ID deduplication, >50 limit `ToolArgsError`, mutual exclusion of `email_id` & `email_ids`, and `permanent: true` batch `PERM_001` rejection before any client call).**
- [ ] **Step 2: Run targeted tests to verify RED.**
- [ ] **Step 3: Implement batch support in `src/ews/mutate.js`, `src/tools/index.js`, `src/activity.js`, and `client.js`.**
- [ ] **Step 4: Run `npm test` to verify GREEN.**
- [ ] **Step 5: Commit** (`git commit -m "feat(mutate): 支持邮件批量移动、批量标记与批量可恢复删除"`).

---

### Task 6: Authorized Folder Counts (`include_counts`) & Create Subfolder (`exchange_create_folder`)

**Files:**
- Modify: `src/ews/folders.js`
- Modify: `src/ews/connection.js`
- Modify: `src/outlook/folders.js`
- Modify: `src/outlook/client.js`
- Modify: `src/outlook/bridge-script.js`
- Modify: `src/outlook/errors.js`
- Modify: `src/activity.js`
- Modify: `client.js`
- Modify: `src/tools/index.js`
- Test: `tests/unit/read-search.test.js`, `tests/unit/outlook-bridge.test.js`, `tests/unit/outlook-guard.test.js`

**Interfaces:**
- **`listFolders({ ewsClient, state, readableOnly = false, includeCounts = false, signal })` in `src/ews/folders.js`**:
  - When `includeCounts === false` (default): calls `ewsClient.findFolders(signal)` and returns `{ folders: [{ path, name, readable }] }` (exact 3 keys!).
  - When `includeCounts === true`: calls `ewsClient.findFolders(signal, { includeCounts: true })`; for `readable === true` entries, attaches `unread_count: typeof f.unreadCount === 'number' ? f.unreadCount : 0` and `total_count: typeof f.totalCount === 'number' ? f.totalCount : 0`; for `readable === false` entries, strictly omits `unread_count` and `total_count` (exact 3 keys `{ path, name, readable: false }`).
  - EWS `findFolders` (`src/ews/connection.js`): add `ews.FolderSchema.UnreadCount` and `ews.FolderSchema.TotalCount` to `FolderView.PropertySet` and include `unreadCount: Number.isFinite(Number(folder?.UnreadCount)) ? Number(folder.UnreadCount) : 0`, `totalCount: Number.isFinite(Number(folder?.TotalCount)) ? Number(folder.TotalCount) : 0`.
  - Outlook `findFolders(signal, { includeCounts = false } = {})` (`src/outlook/client.js` + `bridge-script.js`): only when `includeCounts === true`, bypass or augment folder list via `{ op: 'listFolders', accountEmail, includeCounts: true }` where `collectAccountFolders` reads `unreadCount: safeInt(() => f.unreadCount()) ?? 0` and `totalCount: safeArray(() => f.messages.id()).length` for in-account folders! (When `includeCounts` is `false`, `getFolderTree` does NOT query `f.messages.id()`, preserving fast O(folders) ACL lookups!).
- **`createFolder({ ewsClient, state, args = {}, signal })` in `src/ews/folders.js` + tool `exchange_create_folder`**:
  - Parameters: `parent_folder` (`string`, required — full path of an existing authorized parent folder), `folder_name` (`string`, required — single child folder name, 1..128 chars, no `/`, `\`, NUL, control chars, `.` or `..`).
  - Security checks BEFORE creating:
    1. If `state.access.emergencyLock === true` → throw `ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，Agent 无权创建文件夹', { reason: 'emergency_lock' })`.
    2. Validate `parent_folder` non-empty and `folder_name` single clean segment (`ToolArgsError` if invalid).
    3. `const normalizedParent = assertFolderAllowed(args.parent_folder, state.access)` (`PERM_001` if parent is not authorized!).
    4. Compute `newPath = normalizeFolderPath(`${normalizedParent}/${trimmedName}`)`. If `state.access.mode === 'blacklist'` and `!isFolderAllowed(newPath, state.access).allowed`, throw `ExchangeError(ERROR_CODES.PERM_001, '目标子文件夹路径命中黑名单策略，已拒绝创建', { folder: newPath })`.
    5. Fetch existing folders via `fetchMailFolders(ewsClient, signal)`, resolve `parentEntry = resolveFolder({ folders, targetPath: normalizedParent })`, and verify no existing folder matches `newPath.toLowerCase()` (if exists → throw `ExchangeError(ERROR_CODES.EMAIL_001, `文件夹「${newPath}」已存在`, { folder: newPath })`).
    6. Call `await ewsClient.createFolder(parentEntry.id, trimmedName, signal)`.
    7. Compute `const readable = isFolderAllowed(newPath, state.access).allowed` (never mutate `state.json`!). Return `{ path: newPath, name: trimmedName, readable, ...(readable ? {} : { authorization_hint: '当前为白名单模式（子目录不自动继承权限），如需读写该新建文件夹，请在 Mail Assistant 设置页勾选授权并保存。' }) }`.
  - EWS `createFolder(parentFolderId, folderName, signal)`: creates `new ews.Folder(service)`, sets `DisplayName = escapeXmlText(folderName)` and `FolderClass = 'IPF.Note'`, calls `await folder.Save(new ews.FolderId(parentFolderId))`, returns `{ id: String(folder.Id?.UniqueId ?? ''), name: folderName }`.
  - Outlook `createFolder(parentFolderId, folderName, signal)` + `handleCreateFolder` (`src/outlook/{client,bridge-script,errors}.js`): checks `assertNotEmergencyLocked()`, `parseAndVerifyFolderId(parentFolderId, tree)`, `assertOutlookFolderAccess(tree, parsedParent.folderLocalId, access)`, invokes `{ op: 'createFolder', accountEmail, parentFolderLocalId: parsedParent.folderLocalId, folderName, ...perms }`; in `bridge-script.js`, binds account, verifies live parent permission, checks no case-insensitive duplicate child name under `parentFolder.mailFolders()` (`FOLDER_ALREADY_EXISTS` → `EMAIL_001` in `errors.js`), executes `parentFolder.mailFolders.push(app.MailFolder({ name: folderName }))`, locates the newly created child folder, verifies `account().id() === bound.accountId`, invalidates `cachedTree = null` in `client.js`, and returns `{ id: encodeFolderId(data.accountId, data.folderLocalId), name: folderName }`.
  - Add `ACTION_CATEGORIES.create_folder = 'modify'` in `src/activity.js` and `act_create_folder` (`'新建文件夹'` / `'Create Folder'`) in `client.js`.

- [ ] **Step 1: Write failing tests for `listFolders` (`include_counts: false` exact 3 keys vs `include_counts: true` counts on readable folders only and zero counts on restricted folders) and `createFolder` (EWS & Outlook JXA, unauthorized parent `PERM_001`, duplicate name `EMAIL_001`, slash/traversal `ToolArgsError`, whitelist `readable: false` + `authorization_hint` without mutating `state.json`).**
- [ ] **Step 2: Run targeted tests to verify RED.**
- [ ] **Step 3: Implement `include_counts` and `exchange_create_folder` across EWS, Outlook JXA, tools, and Activity History.**
- [ ] **Step 4: Run `npm test` to verify GREEN (confirming static safety audit in `outlook-bridge.test.js` passes).**
- [ ] **Step 5: Commit** (`git commit -m "feat(folders): 支持已授权目录未读统计与 exchange_create_folder 创建子目录"`).

---

### Task 7: Rewrite Chinese-Default `README.md` + `README.en.md`, Sync Detail Docs & Full 16-Tool Verification

**Files:**
- Rewrite: `README.md` (Simplified Chinese default README for GitHub, linking `[English](./README.en.md)`)
- Create: `README.en.md` (English README, linking `[简体中文](./README.md)`)
- Delete: `README.zh-CN.md` (`git rm README.zh-CN.md`)
- Modify: `docs/DETAIL.zh.md`, `docs/DETAIL.md`
- Modify: `package.json` (replace `"README.zh-CN.md"` with `"README.en.md"` in `"files"`)
- Modify: `AGENTS.md` (update `README.md & README.en.md` and include `tests/unit/changelog.test.js` in release bump checklist)
- Modify: `tests/unit/manifest.test.js`, `tests/unit/pack.test.js`, `tests/unit/tools.test.js`, `tests/unit/source-switch.test.js`, `tests/unit/outlook-bridge.test.js`, `tests/unit/backup-scheduler.test.js`, `tests/unit/activity.test.js`

**Requirements for the Rewritten `README.md` (Chinese default) & `README.en.md` (English):**
- `README.md` top language switch: `**简体中文** | [English](./README.en.md)`.
- `README.en.md` top language switch: `[简体中文](./README.md) | **English**`.
- Both files keep Shields.io badges (updated to `16` tools), `0.2.2-rc.3` compatibility table, `Mail-Assistant-DSH-0.2.2-rc.3-v3.0.0.tgz` installation instructions (plus Git/Gitee hot-update & local source methods), and contain zero references to archived branches (`0.2.0-rc1`, `0.2.3-alpha.2`).
- Rewrite the positioning and tool reference cleanly around **pure foundational email capabilities** (no heuristic Jira/Todo/certification-summary claims; concise, crisp structure covering: 项目简介、DSH 版本对照、核心亮点、安全与隐私边界、环境要求、安装方式、界面配置与历史/备份面板、日常 `@mail` 使用示例、16 个工具能力速查表、错误码、开发与测试).
- Sync `docs/DETAIL.zh.md` and `docs/DETAIL.md` to document all 16 tools (pure Markdown, no raw HTML `<div>`/`<img>`, no `img.shields.io`, no relative `./README*.md` links, per `manifest.test.js` rules).
- Update end-to-end tool list tests (`EXPECTED_16_TOOLS`, `16` tool count assertions, executing `exchange_create_folder` and `exchange_forward_draft` in `tools.test.js`, `source-switch.test.js`, and `outlook-bridge.test.js`).

- [ ] **Step 1: Update `tests/unit/manifest.test.js`, `tests/unit/pack.test.js`, and the 16-tool end-to-end assertions in `tests/unit/{tools,source-switch,outlook-bridge,backup-scheduler,activity}.test.js`.**
- [ ] **Step 2: Run `npm test` to verify RED on the README swap / doc assertions.**
- [ ] **Step 3: Rewrite `README.md` (Chinese default) and `README.en.md` (English), `git rm README.zh-CN.md`, update `package.json`, `docs/DETAIL.zh.md`, `docs/DETAIL.md`, and `AGENTS.md`.**
- [ ] **Step 4: Run full verification suite (`npm test` AND `npm run test:integration` AND `npm run pack:release -- --dry-run`) and confirm 0 failures and clean `git status` (ignoring untracked `package/` and `package 2/`).**
- [ ] **Step 5: Commit** (`git commit -m "docs(readme): 重写默认中文 README.md 并提供英文跳转 README.en.md"`).

---

## Re-plan if:
- `ews-javascript-api` bundled in `dist/ews.cjs` is missing any symbol used (`Folder`, `CreateForward`, `AddFileAttachment`, `Categories`, `Importance`, `UnreadCount`, `TotalCount`) when tested under `tests/unit/build-ews.test.js` (`dist/ews.cjs` routeScoped loader test) — if `dist/ews.cjs` tree-shook an export, inspect `scripts/build-ews.mjs` before changing `src/ews/connection.js`.
- Any edit in `src/outlook/*.js` triggers the static `forbiddenPatterns` test in `tests/unit/outlook-bridge.test.js`.
- Any existing unit or integration test fails unexpectedly and cannot be explained by the intentional 14 → 16 tool count or `README.zh-CN.md` → `README.en.md` migration.
