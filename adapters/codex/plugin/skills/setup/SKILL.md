---
name: setup
description: Use when the user selects Setup for Mail Assistant · Exchange or asks to open its account settings, folder permissions, or activity history in Codex Desktop.
---

On Codex Desktop, use the current local chat to open the settings panel.

1. Run `node "<installed-plugin-root>/settings.mjs" --codex` in a persistent local shell session. The installed plugin root is two directories above the directory containing this skill. Before launching, use Codex's normal approval flow if the session lacks network access for the local listener and Exchange, or write access to the Mail Assistant data directory (default `~/.mail-assistant-ews`). Stop if approval is denied.
2. Use the Desktop `open_in_codex` browser action with `target.type` set to `browser`, `target.url` set to the loopback URL printed by the command, and `placement` set to `right`. Keep the process running while the user configures the plugin. The process exits after 30 minutes without a request to the page or its API.
3. Report the browser action's result. If it is queued, tell the user the panel will appear when they return to this chat. Have them enter credentials and save permissions themselves under **配置与权限**. **Agent 操作历史** shows mailbox operations. The emergency lock is available on both tabs. Use the URL only to open the panel, and keep credentials in the form.

If the Desktop browser action or persistent shell is unavailable, show the terminal command `node "<installed-plugin-root>/settings.mjs"` and tell the user to open the printed address in the Codex browser.

After installing or upgrading, the user reviews the two Mail Assistant · Exchange hooks in Codex. Once the hooks are trusted, a local conversation can use `@mail 列出可读文件夹` to check access.
