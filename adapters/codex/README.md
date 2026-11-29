# Mail Assistant · Exchange for Codex

本地 Codex 插件，复用 DSH Mail Assistant 的 Exchange EWS + NTLM、15 个邮箱工具及管理面板。支持目录和邮件检索、线程重建、Jira 和待办提取、项目汇总、草稿管理、附件下载、移动、标记和可恢复删除。草稿由用户在 Outlook 或 OWA 审阅和发送。

## 构建与安装

需要 Node.js 22.19 或 24 及以上版本，以及能访问公司 Exchange 的本机网络。插件已用 Codex CLI 0.172.0 和桌面应用随附的 0.171.0-alpha.13.2 验证。在源码目录执行以下命令。

```bash
npm ci
npm run codex:build
codex plugin marketplace add ./dist/codex
codex plugin add mail-assistant-ews@mail-assistant-ews-local
```

安装后打开一个新的本地 Codex 会话。在桌面端的 **Review hooks** 或 CLI 的 `/hooks` 中审阅并信任此插件的 `UserPromptSubmit` 和 `PreToolUse`。安装包使用 0.172.0 可加载钩子的 `.codex-plugin/plugin.json` 和 `.mcp.json`。 [0.172.0 插件加载实现](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/core-plugins/src/loader.rs#L889-L899) · [钩子说明](https://learn.chatgpt.com/docs/hooks)

## 配置与使用

安装后可以在 Codex 插件详情打开 **Setup** 查看启动命令。也可在源码目录直接启动管理页。

```bash
node dist/codex/mail-assistant-ews/settings.mjs
```

在本机浏览器打开命令显示的地址。填写 HTTPS EWS 地址、邮箱、用户名和密码，点击 **连接并加载文件夹**，勾选文件夹并保存。首次配置采用空白名单。这里也可以启用黑名单、紧急锁定并查看、筛选或清空界面中的 Agent 操作历史。用完可按 `Ctrl+C` 关闭管理页。

在 Codex 对话中输入 `@mail 列出可读文件夹`，后续可以在同一会话追问。新会话和分叉需要重新输入 `@mail`，委派的子代理不继承访问权。Codex 可能展示工具名，执行仍需通过当前会话和本次调用的授权。管理面板在本机浏览器打开。附件用独立的临时目录保存，结果会返回本机路径。

当前插件使用 `~/.mail-assistant-ews` 存放独立状态、凭据、审计和操作历史。密码按账号明文保存在单独的本机凭据文件中，类 Unix 系统以 `0600` 权限保护。管理面板最多显示最近 500 条，详细历史会滚动保留。清空面板会移除详细历史，底层脱敏审计继续保留。
