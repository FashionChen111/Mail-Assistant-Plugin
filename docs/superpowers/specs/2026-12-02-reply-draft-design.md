# Native Threaded Reply Draft Tool (`exchange_reply_draft`) — Short Design

## Intent & Why
Users want DeepSeek Harness to reply to an existing email **on top of the original thread** ("在之前邮件上续") — preserving the quoted message history, native Exchange conversation threading (`ConversationId` / `ConversationIndex`), and default Reply / Reply All recipients and `RE:` subject — while strictly preserving Mail Assistant's **draft-only, human-reviewed send** security boundary.

Today, `exchange_save_draft` with `in_reply_to` constructs a brand-new `EmailMessage` and only sets `In-Reply-To` / `References` headers. It does not quote the original body, does not inherit Reply / Reply All recipients or `RE:` subject, and does not bind natively into Exchange's conversation thread via `ReplyToItem` / `ReplyAllToItem`.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Add a dedicated `exchange_reply_draft` tool (15 → 16 tools) backed by EWS native `EmailMessage.CreateReply(replyAll)` + `BodyPrefix` + `Save(WellKnownFolderName.Drafts)` (`MessageDisposition="SaveOnly"`).
  - Support both **Reply** (`reply_all: false`, default) and **Reply All** (`reply_all: true`), inheriting Exchange's computed recipients and `RE:` subject when `to` / `cc` / `bcc` / `subject` overrides are omitted, and allowing explicit overrides when provided.
  - Preserve HTML thread formatting: when replying to an HTML email with plain-text `body_text` (and no `body_html`), safely convert `body_text` into escaped HTML (`<div>...<br/>...</div>`) for `BodyPrefix` (`BodyType.HTML`) so Exchange does not downgrade or strip the quoted HTML thread; when the original email is plain text and no `body_html` is given, use `BodyType.Text`.
  - Enforce all existing privacy and error boundaries strictly before creating any draft:
    - Refuse immediately with `PERM_001` when `emergencyLock` is enabled.
    - Re-verify the target email's live folder against `state.access` (`assertFolderAllowed`); refuse with `PERM_001` (without leaking subject/sender into `activity.jsonl`) if the folder is restricted or unknown.
    - Surface `EMAIL_001` if `email_id` does not exist (no silent downgrade to a blank draft).
    - Refuse replying to an unsent draft (`isDraft === true`) with `ToolArgsError`, guiding the agent to `exchange_update_draft` or a received/sent email.
  - Return `draft_id`, `saved_time`, `reply_all`, `replied_to_email_id`, `subject`, `to`, and `cc` so the agent can accurately report the created reply draft to the user.
  - Update `EXCHANGE_SYSTEM_PROMPT`, `exchange_update_draft` guidance (warning that replacing `body_text`/`body_html` overwrites quoted history), `src/activity.js`, `client.js` (EN/ZH activity labels and history formatting), and docs (`README.md`, `README.zh-CN.md`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`).
  - Cover with unit tests and real-wire SOAP integration tests verifying `<t:ReplyToItem>` / `<t:ReplyAllToItem>`, `MessageDisposition="SaveOnly"`, `<t:DistinguishedFolderId Id="drafts"/>`, and zero send calls.
- **Non-Goals:**
  - No direct email sending (`Send` / `SendAndSaveCopy` remain structurally absent from the codebase).
  - No forward draft tool in this change (`exchange_forward_draft` can be added separately later if needed).
  - No changes to `exchange_save_draft` backwards compatibility or existing `in_reply_to` behavior.
  - No changes to `state.json` schema, HTTP routes, or npm dependencies.
- **Anti-Goals:**
  - Never invoking `ResponseMessage.Send()`, `ResponseMessage.SendAndSaveCopy()`, or `EmailMessage.Reply()` anywhere in source.
  - Never silently downgrading a missing or forbidden `email_id` into an unrelated blank draft.
  - Never leaking restricted email subjects or senders into `audit.jsonl` or `activity.jsonl` when `PERM_001` is thrown.
  - Never allowing unescaped XML/HTML characters (`<`, `>`, `&`, `"`, `'`) in `BodyPrefix`, `Subject`, or recipient addresses to break EWS SOAP XML.

## Constraints
- Target branch: `main` (DSH `>=0.2.2-rc.3 <0.3.0`, Node `^22.19.0 || >=24`); may later be synced to `codex` / other branches if requested.
- Zero new npm dependencies; uses existing pre-bundled `dist/ews.cjs` (`ews-javascript-api@0.15.3`).
- `client.js` remains a classic script (`window.__ModuleLoader__.load`) with `require('react')` only.
- Existing unit (`npm test`) and integration (`npm run test:integration`) suites must pass with zero regressions.

## Approaches Considered
1. **Dedicated `exchange_reply_draft` tool (Chosen):** Clean schema (`email_id` + `body_text` required; `reply_all`, `body_html`, `to`, `cc`, `bcc`, `subject` optional), unambiguous LLM semantics, fail-closed `EMAIL_001`/`PERM_001` behavior, zero breaking changes to `exchange_save_draft`.
2. **Overload `exchange_save_draft` when `in_reply_to` is set (Rejected):** Forces conditional-required `to`/`subject` semantics that JSON Schema represents poorly and conflicts with existing graceful-degradation behavior when `in_reply_to` is missing.
3. **Unified `exchange_respond_draft` for Reply / Reply All / Forward (Rejected):** Mixes optional-`to` (reply) and required-`to` (forward) contracts and expands scope beyond the current reply need.

## Decided Design Details
- **Tool name & parameters (`src/tools/index.js`):** `exchange_reply_draft`
  - `email_id` (`string`, required): target email ID to reply to.
  - `body_text` (`string`, required): plain-text reply content prepended above the quoted original message.
  - `body_html` (`string`, optional): HTML reply content prepended above the quoted original message (takes precedence over `body_text` when non-empty).
  - `reply_all` (`boolean`, default `false`): `true` uses `ReplyAllToItem`, `false` uses `ReplyToItem`.
  - `to` (`string[]`, optional): if supplied, must be non-empty; replaces default reply `To` recipients.
  - `cc` (`string[]`, optional): if supplied, replaces default reply `Cc` recipients (empty array `[]` clears `Cc`).
  - `bcc` (`string[]`, optional): if supplied, sets `Bcc` recipients.
  - `subject` (`string`, optional): if supplied, must be non-empty after trim; overrides default `RE: ...` subject.
  - Validation: at least one of `body_text.trim()` or `body_html.trim()` must be non-empty.
- **EWS execution flow (`src/ews/connection.js` + `src/ews/draft.js`):**
  1. `replyDraft` validates args, checks `emergencyLock`, fetches original item (`getItem`) and folder tree (`fetchMailFolders`), resolves and verifies original folder ACL (`assertFolderAllowed`), and rejects `orig.isDraft === true`.
  2. `ewsClient.createReplyDraft` binds the original item (`EmailMessage.Bind`), calls `orig.CreateReply(replyAll)`, sets `reply.BodyPrefix` (HTML if `bodyHtml` provided or original email is HTML; Text otherwise; properly XML-escaped), and saves exclusively via `reply.Save(WellKnownFolderName.Drafts)`.
  3. Immediately binds the newly created draft (`created.Id`) to read Exchange-computed `Subject`, `ToRecipients`, `CcRecipients` and — if any of `to`/`cc`/`bcc`/`subject` overrides were passed — applies those overrides and calls `draft.Update(ConflictResolutionMode.AlwaysOverwrite)`. (If no overrides were requested and the read-back bind fails transiently, falls back to the original item's derived metadata so the already-saved draft is still returned cleanly; if overrides were requested and update fails, surfaces the error.)
- **Activity & UI (`src/activity.js`, `client.js`):**
  - Register `reply_draft: 'draft'` in `ACTION_CATEGORIES` and `replyAll` in `SUMMARY_BOOLEAN_KEYS`.
  - Record safe metadata (`subject`, `to`, `toCount`, `ccCount`, `bccCount`, `isReply: true`, `replyAll`, `bodyChars`) only after ACL check succeeds.
  - Add EN/ZH activity labels and history rendering for `reply_draft`.

## Left to the Builder
- Exact helper factoring for plain-text-to-HTML `BodyPrefix` conversion and XML escaping in `src/ews/connection.js`.
- Exact EN/ZH phrasing of `EXCHANGE_SYSTEM_PROMPT`, `exchange_update_draft` warning note, UI labels in `client.js`, and README / DETAIL table entries.
- Unit and integration test case structure covering all validation, ACL, HTML/text prefix, recipient override, and SOAP wire assertions.
