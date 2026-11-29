---
name: setup
description: Open the Mail Assistant · Exchange setup workflow from the Codex plugin details, or guide the user to the local folder permissions and activity history panel.
---

Give the user the terminal command `node "<installed-plugin-root>/settings.mjs"`, using the absolute plugin root two directories above the directory containing this skill. In a source checkout, the built command is `node dist/codex/mail-assistant-ews/settings.mjs`.

Have the user open the loopback address printed in their terminal and enter credentials in the browser. In **配置与权限**, they can load the Exchange folders, choose the permitted folders and save. **Agent 操作历史** shows activity and provides the clear button. The emergency lock is available on both tabs.

After installing or upgrading, the user reviews the two Mail Assistant · Exchange hooks in Codex. Once the hooks are trusted, a local conversation can use `@mail 列出可读文件夹` to check access. Keep passwords and the settings URL in the user's local browser and terminal.
