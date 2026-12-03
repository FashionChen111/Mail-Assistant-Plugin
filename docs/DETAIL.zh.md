# Mail Assistant 邮箱助理

面向企业自建 Microsoft Exchange Server（HTTPS EWS + NTLM）的隐私优先、仅保存草稿邮箱插件，专为日常邮件处理与认证项目管理工作流（如 Widevine、AirPlay2、DTS、Dolby 等）打造：提供目录级隐私权限隔离、邮件检索与阅读、会话线程重建、启发式 Jira 工单与待办提取、项目进度汇总、可视化 **Agent 操作历史**，以及通过 `@mail` 按需触发的 **仅草稿箱起草** 能力。

## 核心特性

- **左上角全局快捷入口**：在 DeepSeek Harness 左侧全局导航区提供一键直达的 **Mail Assistant** 入口，并可在设置页、插件详情页或主页面随时隐藏或恢复。
- **Agent 操作历史面板**：直观查看 Agent 最近读取过哪些邮件（主题、发件人、所在目录）、创建或修改过哪些草稿（主题、收件人、字数）、发起过哪些搜索与分析，以及被权限拦截的访问（`PERM_001`），支持统计概览、分类筛选、关键词搜索与二次确认清空展示。
- **架构级防误发与防永久删除**：代码与工具层面均不存在发送邮件能力，所有撰写/回复仅保存至 Exchange「草稿箱」，由人工在 Outlook/OWA 复核后发送；删除邮件仅移至「已删除项目」。
- **目录级白/黑名单与一键紧急锁定**：文件夹权限策略修改后即时生效无需重启，页面顶部常驻 **紧急访问锁定** 开关，随时一键切断 Agent 的全部邮箱访问权限。
- **面板内版本检查与 GitHub 一键更新**：页面顶部展示当前运行版本并自动对照 GitHub 市场索引（`market-index.json`）检测新版；通过 Git 地址安装时支持二次确认后一键原地热更新（更新期间页面会暂时退出且左侧入口图标会短暂消失约 10–30 秒，加载完毕后自动恢复并弹出更新说明弹窗），`.tgz` 安装时提供下载链接与锁定 Git 安装指引。

## 安全与隐私保障

- **仅草稿箱（架构级防误发）**：插件未注册任何发信工具，源码中不存在任何 EWS `Send` / `SendAndSaveCopy` 调用路径。
- **禁止永久删除**：调用 `exchange_delete_email` 并传入 `permanent: true` 时，会在发起任何 EWS 请求前直接拒绝并返回 `PERM_001`。
- **`@mail` 会话按需激活**：全部 16 个 `exchange_*` 工具与邮箱系统提示词默认完全隐藏，仅在用户输入独立的 `@mail` 触发词后（严格词边界校验，自动忽略 `@mail2`、`user@mail.company.com` 以及助手/工具消息）才在当前会话激活。
- **文件夹级权限隔离**：支持 **白名单**（严格精确匹配目录路径，不隐式继承子目录）与 **黑名单**（禁用目录及其全部子目录）；每次工具调用均实时读取磁盘 `state.json`（`0600` 原子写入），策略变更立即生效。
- **凭据严格隔离**：密码仅保存在 DSH 宿主凭据服务（`$DSH_HOME/.credentials.yaml`，`0600`）或通过环境变量 `DSH_EXCHANGE_PASSWORD` 注入，绝不写入 `state.json`、配置、日志或接口响应。
- **强制 HTTPS**：保存配置与建立 EWS 连接两处均严格拒绝明文 `http://` 地址（返回 `NET_001`）。
- **双层本地记录（`0600` 仅存本机）**：
  - 底层脱敏审计日志（`$DSH_HOME/dsh-exchange/audit.jsonl`）：仅追加记录元数据白名单（时间、操作、目录、邮件 ID、结果、错误码、数量、耗时），不记录主题、正文或密码，且不受前端清空历史影响。
  - Agent 操作历史（`$DSH_HOME/dsh-exchange/activity.jsonl`）：滚动保留最近 500 条可读摘要，同样绝不保存密码、邮件正文或附件二进制内容；被权限拦截（`PERM_001`）的读邮件请求绝不记录受限邮件的主题或发件人。
- **附件限制与路径安全**：单附件下载严格限制在 **25 MiB** 以内（超限返回 `ATT_001`），并对文件名进行安全清洗防止路径穿越。

## 快速上手

1. 在本页下方配置区，或通过左侧栏 **Mail Assistant** / **设置 → Mail Assistant** 填写 HTTPS **EWS 地址**（如 `https://exchange.company.com/EWS/Exchange.asmx`）、**登录账号（邮箱地址或 AD 登录账号，非显示姓名）**、**域（可选，使用邮箱登录时可留空）** 与 **密码**（也可通过环境变量 `DSH_EXCHANGE_PASSWORD` 提供）。
2. 点击 **连接并加载文件夹** 验证连通性并拉取邮箱目录树。
3. 选择 **白名单** 或 **黑名单** 访问模式并勾选目录，点击 **保存** 即刻生效。
4. 在任意对话中输入 `@mail`（或从 `@` 触发菜单选择 `mail`）开始使用：
   - `@mail 看下最近 Widevine 的邮件，support 三天没回，帮我起草一封温柔客气的提醒草稿`
   - `@mail 看下最近 AirPlay2 周期情况的邮件，汇总当前项目的计划排期`
   - `@mail 看下最近 Jira 有没有什么和我相关的工单通知`
   - `@mail 汇总最近 7 天的邮件，列出我的待办事项`

同一会话的后续追问会自动保持邮箱工具可用；未输入 `@mail` 的其他会话完全隔离，不会暴露任何邮箱工具。

## 工具能力速查表（16 个工具）

| 工具名称 | 优先级 | 功能说明 |
| --- | --- | --- |
| `exchange_list_folders` | P0 | 列出邮箱文件夹目录树（仅返回 `path`、`name`、`readable`，不暴露内部 ID 或未读数） |
| `exchange_search_emails` | P0 | 在指定目录或全部有权限目录内搜索邮件（留空/`"*"` 自动跨可读目录检索，支持主题/发件人/收件人/抄送/关键词/仅含附件筛选，严格受 ACL 约束） |
| `exchange_read_email` | P0 | 读取邮件完整正文、头部与附件元信息（读取前实时复核目录权限） |
| `exchange_list_recent_emails` | P0 | 跨所有可读文件夹聚合近期邮件并按时间倒序合并（支持 1–90 天） |
| `exchange_save_draft` | P0 | 保存新草稿至 Exchange 草稿箱（支持 `in_reply_to` 关联原线程，绝不发送） |
| `exchange_reply_draft` | P0 | 在原邮件基础上创建原生 Exchange 回复 / 全部回复草稿（保留引用历史、原生线程关联与默认收件人，绝不发送） |
| `exchange_update_draft` | P0 | 按字段局部更新已有草稿 |
| `exchange_delete_draft` | P0 | 删除已有草稿（移至「已删除项目」） |
| `exchange_get_thread` | P1 | 按时间与 `References` 重建完整会话线程（若线程中任一邮件处于受限目录则整体拒绝） |
| `exchange_parse_jira_notifications` | P1 | 启发式提取近期 Jira 通知邮件中的工单号、状态流转、负责人、优先级与最新评论 |
| `exchange_extract_todos` | P1 | 启发式提取待办事项、截止日期、回复诉求及原文上下文 `context` |
| `exchange_summarize_project` | P1 | 汇总认证项目时间线、阻塞问题与下一步行动，每条结论关联可追溯的 `source_email_id` |
| `exchange_download_attachment` | P1 | 下载 ≤ 25 MiB 附件并清洗文件名（≤ 1 MiB 时同时返回 `content_base64`） |
| `exchange_move_email` | P1 | 在两个均有权限的文件夹之间移动邮件 |
| `exchange_mark_email` | P1 | 标记邮件为已读/未读，或添加/取消星标 |
| `exchange_delete_email` | P1 | 将邮件移至「已删除项目」（传入 `permanent: true` 永远拒绝并返回 `PERM_001`） |

## 错误码说明

| 错误码 | 含义 | 重试策略 |
| --- | --- | --- |
| `AUTH_001` | 凭据无效、密码过期或账号被锁定 | 不重试 |
| `EMAIL_001` | 邮件、附件或文件夹不存在 | 不重试 |
| `PERM_001` | 文件夹无权限、已开启紧急锁定、路径存在歧义或尝试永久删除 | 不重试 |
| `NET_001` | 非 HTTPS 地址、DNS 解析失败、TLS 证书校验失败、连接异常或超时 | 不重试 |
| `RATE_001` | Exchange 服务器繁忙或触发限流（`429` / `503` / `ErrorServerBusy`） | 指数退避重试 3 次（`1s` / `2s` / `4s`） |
| `ATT_001` | 附件体积超过 25 MiB 上限 | 不重试 |

## 环境要求

- **Exchange 服务器**：企业自建 Microsoft Exchange Server，开启 HTTPS EWS 与 NTLM 认证（兼容 Exchange 2013/2016/2019/SE；不包含 Microsoft 365 / OAuth2）。
