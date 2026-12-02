# Native Threaded Reply Draft (`exchange_reply_draft`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated draft-only `exchange_reply_draft` tool backed by native EWS `ReplyToItem` / `ReplyAllToItem` (`SaveOnly` to Drafts) so DeepSeek Harness can reply on top of an existing email thread while preserving quoted history, Exchange conversation linkage, and default recipients.

**Architecture:** Extend `src/ews/connection.js` with `createReplyDraft` (binding the original item, creating a `ResponseMessage` via `orig.CreateReply(replyAll)`, setting an HTML-preserving `BodyPrefix`, saving exclusively to `WellKnownFolderName.Drafts`, and reading back / optionally overriding `to`, `cc`, `bcc`, `subject` on the saved draft). Expose validated, ACL-enforced `replyDraft` in `src/ews/draft.js`, register `exchange_reply_draft` (tool #16) with updated prompts and safe activity summaries in `src/tools/index.js` + `src/activity.js`, and wire EN/ZH history rendering and docs in `client.js`, `README*`, and `docs/DETAIL*`.

**Tech Stack:** Node.js ESM (`^22.19.0 || >=24`), `node:test`, pre-bundled `dist/ews.cjs` (`ews-javascript-api@0.15.3`), `@deepseek-ai/dsh-tools@0.2.2-rc.3`, classic React script `client.js`.

**Spec:** [docs/superpowers/specs/2026-12-02-reply-draft-design.md](../specs/2026-12-02-reply-draft-design.md)

## Global Constraints
- Target branch: `main` (DSH `>=0.2.2-rc.3 <0.3.0`, Node `^22.19.0 || >=24`).
- Zero new npm dependencies; uses existing pre-bundled `dist/ews.cjs` (`ews-javascript-api@0.15.3`).
- Draft-only by architecture: ZERO calls to `ResponseMessage.Send()`, `ResponseMessage.SendAndSaveCopy()`, `EmailMessage.Reply()`, `EmailMessage.Send()`, or `EmailMessage.SendAndSaveCopy()` anywhere in `src/`.
- `client.js` remains a classic script (`window.__ModuleLoader__.load`) using `require('react')` only.
- Existing `exchange_save_draft` backwards compatibility, `state.json` schema, and HTTP routes remain unchanged.
- Both `npm test` and `npm run test:integration` must pass with zero regressions.

## Review Focus
1. **Plain-text `body_text` with special chars (`<`, `>`, `&`, `"`, `'`) and `\r\n`/`\n` replying to an HTML vs plain-text original email:** When the original email is HTML and `body_html` is omitted, `BodyPrefix` must use `BodyType.HTML` with HTML-escaped entities and `<br/>` line breaks (XML-escaped once for EWS SOAP so entities render cleanly without breaking XML); when the original email is plain text, `BodyPrefix` must use `BodyType.Text` with no HTML tags inserted. *(Pinned in Task 1)*
2. **Explicit `cc: []` override on a `reply_all: true` draft:** Must clear Exchange's auto-populated Cc recipients via post-save `Update` (`DeleteItemField` on `message:CcRecipients`) rather than silently retaining original Cc recipients; must not emit a failing/empty update if Cc is already empty. *(Pinned in Task 1)*
3. **Post-save read-back bind failure vs override update failure after `reply.Save(Drafts)`:** When no overrides (`to`/`cc`/`bcc`/`subject`) were requested, a transient read-back `Bind` failure must degrade cleanly to derived fallback metadata and still return the already-saved `draftId` (preventing duplicate drafts on retry); when overrides WERE requested, any `Bind`/`Update` failure must propagate so callers are never misled. *(Pinned in Task 1)*
4. **Denied `exchange_reply_draft` targeting a restricted folder (`PERM_001`):** Must refuse before invoking `createReplyDraft`, and MUST NOT leak the restricted email's `subject` or `from` into `audit.jsonl` or `activity.jsonl`. *(Pinned in Task 2 & Task 3)*
5. **Replying to an unsent draft (`isDraft === true`) or invalid body/override inputs:** Must reject with `ToolArgsError` before calling `createReplyDraft` when `orig.isDraft === true`, when both `body_text.trim()` and `body_html.trim()` are empty, when `to: []` is supplied, or when `subject` is whitespace-only; passing `body_text: ''` with non-empty `body_html` must succeed. *(Pinned in Task 2)*

---

### Task 1: EWS Transport `createReplyDraft` and BodyPrefix Helpers

**Files:**
- Modify: `src/ews/connection.js:385-410,734-800`
- Test: `tests/unit/connection.test.js`
- Test: `tests/integration/exchange.integration.test.js`

**Interfaces:**
- Consumes: `escapeXmlText`, `toEwsEmailAddress`, `extractAddressList`, `safeProp`, `ews.EmailMessage.Bind`, `orig.CreateReply(replyAll)`, `reply.Save(ews.WellKnownFolderName.Drafts)` in `src/ews/connection.js`.
- Produces:
  - `export function plainTextToReplyHtml(text)` → `string` (HTML snippet `<div>...<br/>...</div>` with `&`, `<`, `>`, `"`, `'` escaped)
  - `export function buildReplyBodyPrefix({ bodyText = '', bodyHtml, originalIsHtml = false })` → `{ bodyType: ews.BodyType, xmlEscapedContent: string }`
  - `ewsClient.createReplyDraft(payload, signal)` where `payload` is `{ emailId: string, replyAll?: boolean, bodyText?: string, bodyHtml?: string, to?: string[], cc?: string[], bcc?: string[], subject?: string }` → `Promise<{ draftId: string, savedTime: string, subject: string, to: string[], cc: string[] }>`

- [ ] **Step 1: Sync local `node_modules` to `main`'s lockfile (`0.2.2-rc.3`) and verify baseline tests pass**

Run: `npm ci && npm test && npm run test:integration`
Expected: All existing unit and integration tests pass before making edits.

- [ ] **Step 2: Write failing unit tests for `plainTextToReplyHtml` and `buildReplyBodyPrefix` in `tests/unit/connection.test.js`**

Import `plainTextToReplyHtml` and `buildReplyBodyPrefix` from `../../src/ews/connection.js` and add a test covering Review Focus #1:
```js
test('plainTextToReplyHtml and buildReplyBodyPrefix preserve HTML threads and XML-escape safely', () => {
  assert.equal(
    plainTextToReplyHtml('Hi <Team> & "All",\r\nLine 2\nLine 3'),
    '<div>Hi &lt;Team&gt; &amp; &quot;All&quot;,<br/>Line 2<br/>Line 3</div>',
  )

  // HTML original + plain body_text -> HTML BodyPrefix, XML-escaped once for EWS SOAP
  const htmlFromText = buildReplyBodyPrefix({
    bodyText: 'A & B\nC < D',
    originalIsHtml: true,
  })
  assert.equal(htmlFromText.bodyType, 0) // ews.BodyType.HTML === 0
  assert.equal(
    htmlFromText.xmlEscapedContent,
    '&lt;div&gt;A &amp;amp; B&lt;br/&gt;C &amp;lt; D&lt;/div&gt;',
  )

  // Plain-text original + plain body_text -> Text BodyPrefix, no HTML tags inserted
  const plainFromText = buildReplyBodyPrefix({
    bodyText: 'A & B\nC < D',
    originalIsHtml: false,
  })
  assert.equal(plainFromText.bodyType, 1) // ews.BodyType.Text === 1
  assert.equal(plainFromText.xmlEscapedContent, 'A &amp; B\nC &lt; D')

  // Explicit non-empty body_html takes precedence over body_text even on plain-text original
  const explicitHtml = buildReplyBodyPrefix({
    bodyText: 'ignored',
    bodyHtml: '<p>Hi &amp; thanks</p>',
    originalIsHtml: false,
  })
  assert.equal(explicitHtml.bodyType, 0)
  assert.equal(explicitHtml.xmlEscapedContent, '&lt;p&gt;Hi &amp;amp; thanks&lt;/p&gt;')
})
```

- [ ] **Step 3: Write failing real-wire SOAP integration tests for `createReplyDraft` in `tests/integration/exchange.integration.test.js`**

Extend the mock EWS HTTPS/NTLM server in `tests/integration/exchange.integration.test.js` so that:
- `CreateItem` inspects `<t:ReplyToItem>` and `<t:ReplyAllToItem>`, asserting `MessageDisposition="SaveOnly"` and `<t:DistinguishedFolderId Id="drafts"/>`, returning `ItemId Id="wire-reply-draft-1"` (for `ReplyToItem`) or `Id="wire-reply-all-draft-2"` (for `ReplyAllToItem`), and storing captured SOAP bodies for assertion.
- `GetItem` returns a draft `Message` (`IsDraft=true`, `Subject="RE: Widevine Certification Follow-up"`, `ToRecipients=[support@widevine.example]`, `CcRecipients=[cc@widevine.example]` for `wire-reply-all-draft-2`, empty `CcRecipients` for `wire-reply-draft-1`), and simulates a transient `ErrorItemNotFound` when `Id="wire-reply-readback-fail"` (for Review Focus #3).
- `UpdateItem` accepts updates to `wire-reply-all-draft-2` and records the SOAP body so the test can verify `<t:DeleteItemField><t:FieldURI FieldURI="message:CcRecipients"` when `cc: []` is passed (Review Focus #2).

Add assertions exercising:
1. Default Reply (`replyAll: false`) on HTML email `wire-email-1` with plain-text `bodyText: 'Thanks & noted!\nWill share logs <today>.'`:
   - SOAP body contains `<t:ReplyToItem`, `MessageDisposition="SaveOnly"`, `<t:DistinguishedFolderId Id="drafts"`, `<t:ReferenceItemId Id="wire-email-1"`, `<t:NewBodyContent BodyType="HTML">&lt;div&gt;Thanks &amp;amp; noted!&lt;br/&gt;Will share logs &amp;lt;today&amp;gt;.&lt;/div&gt;</t:NewBodyContent>`.
   - Returns `{ draftId: 'wire-reply-draft-1', subject: 'RE: Widevine Certification Follow-up', to: ['support@widevine.example'], cc: [] }`.
   - Zero `UpdateItem` call issued when no overrides are passed.
2. Reply All (`replyAll: true`) with explicit overrides (`cc: []`, `bcc: ['audit@company.com']`, `subject: 'RE: Custom Subject'`):
   - SOAP `CreateItem` contains `<t:ReplyAllToItem`.
   - SOAP `UpdateItem` clears `CcRecipients` (`DeleteItemField` on `message:CcRecipients`), sets `BccRecipients` (`audit@company.com`), and updates `Subject`.
   - Returns updated `subject: 'RE: Custom Subject'`, `cc: []`.
3. Read-back bind failure (Review Focus #3):
   - Without overrides: resolves cleanly with `draftId: 'wire-reply-readback-fail'` and derived fallback subject/to.
   - With overrides (`subject: 'Must Fail'`): rejects with `ExchangeError(EMAIL_001)`.
4. `observed.sawSend === false` remains strictly true across the entire wire test.

- [ ] **Step 4: Run tests to verify they fail**

Run: `node --test tests/unit/connection.test.js tests/integration/exchange.integration.test.js`
Expected: FAIL because `plainTextToReplyHtml`, `buildReplyBodyPrefix`, and `ewsClient.createReplyDraft` do not exist yet.

- [ ] **Step 5: Implement `plainTextToReplyHtml`, `buildReplyBodyPrefix`, and `ewsClient.createReplyDraft` in `src/ews/connection.js`**

- Export `plainTextToReplyHtml(text)`: normalize `\r\n` and `\r` to `\n`, escape HTML entities via `escapeXmlText`, replace `\n` with `<br/>`, wrap in `<div>...</div>`.
- Export `buildReplyBodyPrefix({ bodyText = '', bodyHtml, originalIsHtml = false })`:
  - If `typeof bodyHtml === 'string' && bodyHtml.trim().length > 0`, return `{ bodyType: ews.BodyType.HTML, xmlEscapedContent: escapeXmlText(bodyHtml) }`.
  - Else if `originalIsHtml`, return `{ bodyType: ews.BodyType.HTML, xmlEscapedContent: escapeXmlText(plainTextToReplyHtml(bodyText)) }`.
  - Else return `{ bodyType: ews.BodyType.Text, xmlEscapedContent: escapeXmlText(bodyText) }`.
- Add `async createReplyDraft(payload, signal)` inside `createEwsClient`:
  1. Bind `orig` with `new ews.PropertySet(ews.BasePropertySet.IdOnly, [ews.ItemSchema.Body, ews.ItemSchema.Subject, ews.EmailMessageSchema.From, ews.EmailMessageSchema.ToRecipients, ews.EmailMessageSchema.CcRecipients])` (leaving `RequestedBodyType` null so Exchange returns native `Body.BodyType`).
  2. Determine `originalIsHtml = safeProp(() => orig?.Body?.BodyType, null) === ews.BodyType.HTML`.
  3. Create `const reply = orig.CreateReply(Boolean(payload.replyAll))`, set `reply.BodyPrefix = new ews.MessageBody(bodyType, xmlEscapedContent)`.
  4. Save strictly via `const created = await reply.Save(ews.WellKnownFolderName.Drafts)` (NEVER `Send` / `SendAndSaveCopy`). Extract `draftId = String(created?.Id?.UniqueId ?? '')`.
  5. Compute `hasOverrides = payload.to !== undefined || payload.cc !== undefined || payload.bcc !== undefined || payload.subject !== undefined`.
  6. Bind the created draft with `draftPropSet` (`Subject`, `ToRecipients`, `CcRecipients`, `BccRecipients`, `IsDraft`):
     - If `hasOverrides`: apply only provided fields (`subject`, `to`, `cc`, `bcc` — skipping `Clear()` on `cc`/`bcc` when the collection is already empty and the override is `[]` so no empty/redundant `UpdateItem` is sent), call `draft.Update(ews.ConflictResolutionMode.AlwaysOverwrite)` if dirty, and return the final `{ draftId, savedTime, subject, to, cc }`. Propagate any error if `hasOverrides` is true.
     - If `!hasOverrides`: read `subject`, `to`, `cc` from bound draft; if read-back throws a non-abort error, fall back gracefully using `orig`'s subject (prefixed with `RE: ` unless already matching `/^re:/i`) and `orig`'s `From` address.

- [ ] **Step 6: Run unit + integration tests to verify they pass**

Run: `node --test tests/unit/connection.test.js tests/integration/exchange.integration.test.js`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/ews/connection.js tests/unit/connection.test.js tests/integration/exchange.integration.test.js
git commit -m "feat(ews): add native EWS createReplyDraft with HTML-safe BodyPrefix"
```

---

### Task 2: Domain Layer `replyDraft` with ACL Enforcement and Validation

**Files:**
- Modify: `src/ews/draft.js:1-168`
- Test: `tests/unit/draft-thread-att-mutate.test.js`

**Interfaces:**
- Consumes: `ewsClient.getItem(emailId, signal)`, `fetchMailFolders(ewsClient, signal)`, `folderMapById(folders)`, `assertFolderAllowed(folderPath, state.access)`, `ewsClient.createReplyDraft(payload, signal)` (Task 1).
- Produces: `export async function replyDraft({ ewsClient, state, args = {}, signal })` → `Promise<{ draft_id: string, saved_time: string, reply_all: boolean, replied_to_email_id: string, subject: string, to: string[], cc: string[] }>`

- [ ] **Step 1: Write failing unit tests for `replyDraft` in `tests/unit/draft-thread-att-mutate.test.js`**

Import `replyDraft` from `../../src/ews/draft.js` and add a comprehensive test covering happy paths + Review Focus #4 & #5:
- Validates inputs before EWS calls (0 EWS calls):
  - Missing/blank `email_id` → `ToolArgsError`
  - Whitespace-only `body_text` with no `body_html` → `ToolArgsError`
  - `to: []` → `ToolArgsError`
  - `subject: '   '` → `ToolArgsError`
  - `emergencyLock: true` → `ExchangeError(PERM_001)` with 0 EWS calls
- Allows `body_text: ''` when non-empty `body_html: '<p>Reply</p>'` is provided (Review Focus #5).
- Rejects `orig.isDraft === true` with `ToolArgsError` before calling `createReplyDraft` (Review Focus #5).
- Rejects missing `email_id` with `ExchangeError(EMAIL_001)` without calling `createReplyDraft` (no silent downgrade).
- Rejects original email in restricted folder (`f-hr`) or unknown folder with `ExchangeError(PERM_001)` and 0 `createReplyDraft` calls (Review Focus #4).
- Succeeds on allowed email with default Reply (`reply_all` omitted → `false`, no `to`/`cc`/`bcc`/`subject` passed to `createReplyDraft`) and with Reply All + overrides (`reply_all: true`, `to`, `cc: []`, `bcc`, `subject`), verifying exact returned shape `{ draft_id, saved_time, reply_all, replied_to_email_id, subject, to, cc }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/draft-thread-att-mutate.test.js`
Expected: FAIL because `replyDraft` is not exported from `src/ews/draft.js`.

- [ ] **Step 3: Implement `replyDraft` in `src/ews/draft.js`**

Implement `export async function replyDraft({ ewsClient, state, args = {}, signal })`:
1. `throwIfAborted(signal)` and `assertNotLocked(state)`.
2. Validate `email_id` (non-empty trimmed string), `body_text` (string), optional `body_html` (string if provided), and assert `bodyText.trim().length > 0 || (typeof bodyHtml === 'string' && bodyHtml.trim().length > 0)`.
3. Validate `reply_all` (`Boolean(args.reply_all)` if undefined/boolean; throw `ToolArgsError` if non-boolean when provided), optional `to` via `cleanEmailList(args.to, 'to', { required: true })`, optional `cc` / `bcc` via `cleanEmailList`, optional `subject` (non-empty trimmed string if provided).
4. Fetch `[orig, folders] = await Promise.all([ewsClient.getItem(emailId, signal), fetchMailFolders(ewsClient, signal)])`.
5. Resolve `folderEntry = folderMapById(folders).get(String(orig.parentFolderId ?? ''))`; if missing throw `ExchangeError(ERROR_CODES.PERM_001, '无法确认原邮件所在文件夹，出于安全策略已拒绝创建回复草稿', { email_id: emailId })`; then call `assertFolderAllowed(folderEntry.path, state.access)`.
6. If `orig.isDraft === true`, throw `new ToolArgsError(['不能对草稿邮件创建回复，请改用 exchange_update_draft 或选择已收到/已发送的邮件'])`.
7. `throwIfAborted(signal)`, call `ewsClient.createReplyDraft({ emailId, replyAll, bodyText, bodyHtml, to, cc, bcc, subject }, signal)` (passing override keys only when supplied), and return `{ draft_id, saved_time, reply_all, replied_to_email_id: emailId, subject, to, cc }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/unit/draft-thread-att-mutate.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ews/draft.js tests/unit/draft-thread-att-mutate.test.js
git commit -m "feat(draft): add ACL-enforced replyDraft domain handler"
```

---

### Task 3: Register `exchange_reply_draft` Tool, Prompts, and Activity Logging

**Files:**
- Modify: `src/tools/index.js:1-60,455-555`
- Modify: `src/activity.js:11-55`
- Test: `tests/unit/tools.test.js`
- Test: `tests/unit/activity.test.js`

**Interfaces:**
- Consumes: `replyDraft` from `src/ews/draft.js` (Task 2).
- Produces:
  - `TOOL_NAMES` containing 16 tools (including `'exchange_reply_draft'` right after `'exchange_save_draft'`).
  - `exchange_reply_draft` registered in `createExchangeTools(...)` with output schema `{ draft_id, saved_time, reply_all, replied_to_email_id, subject, to, cc }`.
  - `ACTION_CATEGORIES.reply_draft = 'draft'` and `'replyAll'` in `SUMMARY_BOOLEAN_KEYS` in `src/activity.js`.

- [ ] **Step 1: Write failing tests in `tests/unit/activity.test.js` and `tests/unit/tools.test.js`**

In `tests/unit/activity.test.js`:
- Add `'reply_draft'` to `expectedActions` (16 actions total) and verify `ACTION_CATEGORIES.reply_draft === 'draft'`.
- Assert `formatActivityRecord` preserves `summary.replyAll: true`, `summary.isReply: true`, `summary.subject`, `summary.to`, `summary.ccCount`, `summary.bodyChars` while stripping raw `body_text` / `body_html` / `password`.

In `tests/unit/tools.test.js`:
- Update `EXPECTED_15_TOOLS` → `EXPECTED_16_TOOLS` adding `'exchange_reply_draft'` right after `'exchange_save_draft'`, and update the two registration count assertions (`registeredTools.length` at line 374 and `registered.length` at line 593) from `15` to `16`.
- Add `createReplyDraft` to `makeFakeEwsClient()` returning `{ draftId: 'reply-draft-1', savedTime: '2026-11-24T11:02:00.000Z', subject: 'RE: [JIRA] (CERT-101) AirPlay2 delay issue', to: ['jira@company.com'], cc: ['team@company.com'] }`.
- Include `['exchange_reply_draft', { email_id: 'email-1', body_text: 'Reply text here', reply_all: true }]` in the all-tools execution loop; assert `output.render` contains `草稿箱` / `Outlook/OWA` review guidance, and assert `activity.jsonl` contains a `reply_draft` record with `category: 'draft'`, `summary.replyAll === true`, `summary.isReply === true`, `summary.subject === 'RE: [JIRA] (CERT-101) AirPlay2 delay issue'`, `summary.to`, and zero body text (`Reply text here`).
- Add a denied test (Review Focus #4): calling `exchange_reply_draft` on `email-hr` (in restricted folder `f-hr` with subject `CONFIDENTIAL SALARY LETTER` and sender `hr-secret@company.com`) rejects with `ExchangeError(PERM_001)`, makes 0 `createReplyDraft` calls, and neither `audit.jsonl` nor `activity.jsonl` contains `CONFIDENTIAL SALARY LETTER` or `hr-secret@company.com`.
- Verify `EXCHANGE_SYSTEM_PROMPT` mentions `exchange_reply_draft` for replying to existing emails and `exchange_save_draft` for new emails.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/unit/activity.test.js tests/unit/tools.test.js`
Expected: FAIL (`TOOL_NAMES` has 15 tools, `reply_draft` missing from `ACTION_CATEGORIES`).

- [ ] **Step 3: Update `src/activity.js` and `src/tools/index.js`**

- In `src/activity.js`:
  - Add `reply_draft: 'draft'` under `ACTION_CATEGORIES` right after `save_draft`.
  - Add `'replyAll'` to `SUMMARY_BOOLEAN_KEYS`.
- In `src/tools/index.js`:
  - Import `replyDraft` from `../ews/draft.js`.
  - Add `'exchange_reply_draft'` to `TOOL_NAMES` right after `'exchange_save_draft'`.
  - Update `EXCHANGE_SYSTEM_PROMPT`:
    - Explicitly state: sending email is intentionally unavailable; **to reply to an existing email (preserving quoted thread history and native Exchange threading), always use `exchange_reply_draft`**; use `exchange_save_draft` only when composing a new standalone email; if revising the body of an existing reply draft, delete it and recreate via `exchange_reply_draft` so quoted history is not overwritten.
  - Add `REPLY_DRAFT_RESULT_SCHEMA` (`draft_id`, `saved_time`, `reply_all`, `replied_to_email_id`, `subject`, `to`, `cc`).
  - Register `exchange_reply_draft` tool with parameters `email_id`, `body_text`, `body_html`, `reply_all` (default `false`), `to`, `cc`, `bcc`, `subject`; render message confirming reply draft saved to Drafts for manual review/sending in Outlook/OWA.
  - In `execute`, pass only non-sensitive initial summary (`isReply: true`, `replyAll: Boolean(args.reply_all)`, `bodyChars`) to `runAudited`, and call `setAuditMeta({ emailId: saved.draft_id })` + `setActivitySummary({ subject: saved.subject, to: saved.to, toCount: saved.to.length, ccCount: saved.cc.length, bccCount: Array.isArray(args.bcc) ? args.bcc.length : 0 })` ONLY after `replyDraft` succeeds (guaranteeing Review Focus #4).
  - Update `exchange_update_draft` description to note that replacing `body_text`/`body_html` overwrites the entire draft body including any quoted reply history.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/unit/activity.test.js tests/unit/tools.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/activity.js src/tools/index.js tests/unit/activity.test.js tests/unit/tools.test.js
git commit -m "feat(tools): register exchange_reply_draft tool with prompts and activity logging"
```

---

### Task 4: Client Activity History UI Labels, Docs, and End-to-End Verification

**Files:**
- Modify: `client.js:140-165,335-360,1365-1390`
- Modify: `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`
- Test: `tests/unit/routes-client.test.js`

**Interfaces:**
- Consumes: `action: 'reply_draft'` and `summary.replyAll` from Task 3 (`activity.jsonl` via `/dsh-exchange/api/history`).
- Produces: Localized EN/ZH `reply_draft` labels and card rendering in `client.js`, updated 16-tool reference tables in all four docs.

- [ ] **Step 1: Write failing client history rendering test in `tests/unit/routes-client.test.js`**

In the Activity History UI rendering test in `tests/unit/routes-client.test.js`, add two `reply_draft` items (`replyAll: false` and `replyAll: true`) to the mocked `/dsh-exchange/api/history` response and assert that:
- In English mode, rendered output includes `'Reply Draft'`, `'Reply all (with quoted thread)'`, `'Reply (with quoted thread)'`, and `'Draft-only (not sent)'`.
- In Chinese mode (or via dictionary check + render), `act_reply_draft` (`'回复草稿'`), `histDraftReplyAll` (`'回复全部（含原邮件引用）'`), and `histDraftReplyThreaded` (`'回复原邮件（含引用历史）'`) are present and formatted cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/routes-client.test.js`
Expected: FAIL because `reply_draft` keys and formatter branch do not exist in `client.js`.

- [ ] **Step 3: Update `client.js` and documentation (`README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`)**

- In `client.js`:
  - Add EN keys: `act_reply_draft: 'Reply Draft'`, `histDraftReplyAll: 'Reply all (with quoted thread)'`, `histDraftReplyThreaded: 'Reply (with quoted thread)'`.
  - Add ZH keys: `act_reply_draft: '回复草稿'`, `histDraftReplyAll: '回复全部（含原邮件引用）'`, `histDraftReplyThreaded: '回复原邮件（含引用历史）'`.
  - Add `else if (action === 'reply_draft')` branch right after `save_draft` rendering `headline` (using `histDraftHeadline` when `s.subject` exists, else `actionLabel`), `To` / `CC` details, `histDraftReplyAll` vs `histDraftReplyThreaded`, `histChars`, and `histDraftOnly` when `outcome === 'ok'`.
- In `README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`:
  - Update tool counts (`15` → `16`, including badge & anchor in `README.md` / `README.zh-CN.md`).
  - Add the `exchange_reply_draft` (`P0`) row immediately after `exchange_save_draft` explaining native threaded Reply / Reply All draft preserving quoted history, draft-only.

- [ ] **Step 4: Run full verification suite and safety grep check**

Run:
1. `npm test`
2. `npm run test:integration`
3. `grep -rnE '\.(Send|SendAndSaveCopy|Reply)\s*\(' src/`

Expected:
- `npm test`: ALL unit tests pass (0 failures).
- `npm run test:integration`: ALL integration tests pass (`observed.sawSend === false`).
- `grep` returns empty (exit code 1 — zero send paths anywhere in `src/`).

- [ ] **Step 5: Commit**

```bash
git add client.js README.md README.zh-CN.md docs/DETAIL.md docs/DETAIL.zh.md tests/unit/routes-client.test.js
git commit -m "feat(ui,docs): add reply_draft activity labels and document 16th tool"
```
