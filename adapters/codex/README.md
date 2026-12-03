# Mail Assistant · Exchange for Codex

Codex Desktop 本地插件通过 Skill 调用自带的 Node.js 命令，复用 DSH Mail Assistant 的 Exchange EWS + NTLM、16 项邮箱操作及管理面板。支持目录和邮件检索、线程重建、Jira 和待办提取、项目汇总、草稿与原邮件线程回复草稿管理、附件下载、移动、标记和可恢复删除。草稿由用户在 Outlook 或 OWA 审阅和发送。

## 构建与安装

需要 Node.js 22.19 或 24 及以上版本，以及能访问公司 Exchange 的本机网络。在源码目录执行以下命令。

```bash
npm ci
npm run codex:build
codex plugin marketplace add ./dist/codex
codex plugin add mail-assistant-ews@mail-assistant-ews-local
```

安装或升级后，在桌面端的 **Review hooks** 或 CLI 的 `/hooks` 中审阅并信任此插件的 `UserPromptSubmit` 和 `PreToolUse`，然后打开一个新的本地 Codex 会话。插件清单声明本地执行能力。 [桌面插件说明](https://developers.openai.com/plugins/deploy/desktop-only#plugins-without-an-mcp-server) · [钩子说明](https://learn.chatgpt.com/docs/hooks)

从之前版本升级、且新安装包解压到另一个目录时，先运行 `codex plugin marketplace remove mail-assistant-ews-local`，再执行上面的两个安装命令。邮箱配置继续使用原有数据目录。安装、升级和会话授权已用 Codex Desktop 随附的 `0.171.0-alpha.13.2` 验证。

## 配置与使用

在 Codex 插件详情点 **Setup**，按需审批本机设置服务的权限。Setup 会在当前会话的内置浏览器打开管理页。设置服务闲置 30 分钟后退出。也可在源码目录直接启动管理页，再把命令显示的地址打开在 Codex 内置浏览器中。 [桌面内置浏览器说明](https://learn.chatgpt.com/docs/browser#use-the-desktop-browser)

```bash
node dist/codex/mail-assistant-ews/settings.mjs
```

在 **配置与权限** 填写 HTTPS EWS 地址、邮箱、用户名和密码，点击 **连接并加载文件夹**，勾选文件夹并保存。首次配置采用空白名单。这里也可以启用黑名单、紧急锁定并查看、筛选或清空界面中的 Agent 操作历史。通过终端手动启动时，用完可按 `Ctrl+C` 退出。

在 Codex 对话中输入 `@mail 列出可读文件夹`，后续可以在同一会话追问。新会话和分叉需要重新输入 `@mail`，委派的子代理不继承访问权。每条邮箱命令都需要当前会话的一次性授权，并受 Codex 文件和网络权限约束。附件用独立的临时目录保存，结果会返回本机路径。

在受限会话中，Codex 可能要求审批这条邮箱命令的网络访问和邮箱数据目录写入。`LOCAL_ACCESS_REQUIRED` 表示本机目录权限不足。按桌面端提示审阅本次请求。 [Codex 审批与沙箱](https://learn.chatgpt.com/docs/agent-approvals-security)

当前插件使用 `~/.mail-assistant-ews` 存放独立状态、凭据、审计和操作历史。密码按账号明文保存在单独的本机凭据文件中，类 Unix 系统以 `0600` 权限保护。管理面板最多显示最近 500 条，详细历史会滚动保留。清空面板会移除详细历史，底层脱敏审计继续保留。
