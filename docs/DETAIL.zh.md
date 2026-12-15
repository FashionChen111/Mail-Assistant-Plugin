# Mail Assistant 邮箱助理

面向企业 Microsoft Exchange 的隐私优先、仅保存草稿基础邮件插件，支持 **联网 Exchange（HTTPS EWS + NTLM）** 与 **本地 Outlook（macOS）** 两种读取来源互斥切换：专注于目录权限隔离、多条件检索与阅读、会话线程重建、草稿箱起草/原生回复/原生转发（含本地附件管理）、分类标签与重要度标记、批量整理与新建子目录、无损 `.eml` 导出与只增不删本地备份，以及可视化 **Agent 操作历史** 与 **备份历史**。

## 核心特性

- **双来源互斥切换（联网 EWS / 本地 macOS Outlook）**：在设置页一键切换「联网 Exchange (EWS)」与「本地 Outlook (macOS)」，全部 16 个邮件工具及手动/定时本地备份共用所选来源。本地模式仅需填写唯一匹配的 Exchange 邮箱地址（不要求 EWS 地址与密码、不访问凭据服务），切换来源与账号完整保留各自历史目录权限，首次切换或更换账号默认为空白名单；加载目录后**先在下方勾选目录权限，再点击上方「保存」**。
- **完备的基础草稿工作流（仅保存至草稿箱）**：支持保存新草稿（`exchange_save_draft`）、保留原邮件引用的原生回复/全部回复草稿（`exchange_reply_draft`）、保留原附件与正文引用的原生转发草稿（`exchange_forward_draft`）、局部更新已有草稿（`exchange_update_draft`）与添加/移除本地文件附件，绝不直接发送，由人工在 Outlook/OWA 复核后发送。
- **分类标签、重要度、批量整理与新建子目录**：支持读写邮件 `categories` 与 `importance`；支持批量移动、标记与可恢复删除（单次最多 50 封）；支持仅对**已授权目录**统计未读数与总数（`include_counts`），并在已授权父目录下创建子目录（`exchange_create_folder`）。
- **左上角全局快捷入口与双历史面板**：在 DeepSeek Harness 左侧全局导航区提供一键直达的 **Mail Assistant** 入口，页内提供 **Agent 操作历史** 与 **备份历史** 标签页，支持指标统计、筛选搜索与非破坏性二次确认清空展示。
- **原始 `.eml` 导出与只增不删本地备份**：通过 `exchange_save_email` 将邮件保存为无损 RFC 822 `.eml` 文件（可选同步导出非内嵌附件）；在配置页内置 **本地备份** 卡片，支持手动或定时按目录归档 `.eml`（可直接拖入 Outlook 恢复、只增不删、严格复用目录权限与紧急锁定）。

## 安全与隐私保障

- **仅草稿箱（架构级防误发）**：插件未注册任何发信工具，源码中不存在任何发送邮件执行路径；所有撰写/回复/转发仅保存至当前来源「草稿箱」。
- **禁止永久删除**：调用 `exchange_delete_email` 并传入 `permanent: true` 时无条件拒绝并返回 `PERM_001`；删除操作仅移至「已删除项目」。
- **`@mail` 会话按需激活**：全部 16 个 `exchange_*` 工具与邮箱系统提示词默认完全隐藏，仅在用户输入独立的 `@mail` 触发词后（严格词边界校验，忽略 `@mail2`、`user@mail.company.com` 以及助手/工具消息）才在当前会话激活。
- **文件夹级权限隔离**：支持 **白名单**（严格精确匹配目录路径，不隐式继承子目录）与 **黑名单**（禁用目录及其全部子目录）；`include_counts: true` 仅对 `readable: true` 的已授权目录返回统计数量，`exchange_create_folder` 不会自动改写白名单 ACL；每次工具调用实时读取磁盘 `state.json`（`0600`），策略变更即时生效。
- **附件路径防护与凭据隔离**：草稿本地附件单次上限 10 个、总计不超过 25 MiB，执行 `realpath` 检查并阻断插件数据目录与 `.credentials.yaml`（`PERM_001`）。EWS 密码仅保存于 DSH 宿主凭据服务（`$DSH_HOME/.credentials.yaml`，`0600`）或 `DSH_EXCHANGE_PASSWORD` 环境变量；本地 Outlook 模式全程不访问凭据服务，保存配置与建立 EWS 连接均严格拒绝明文 `http://`（`NET_001`）。
- **双层本地记录（`0600` 仅存本机）**：
  - 底层脱敏审计日志（`$DSH_HOME/dsh-exchange/audit.jsonl`）：仅追加记录元数据白名单（时间、操作、目录、邮件 ID、结果、错误码、数量、耗时），不记录主题、正文或密码，不受前端清空历史影响。
  - Agent 操作历史（`$DSH_HOME/dsh-exchange/activity.jsonl`）：滚动保留最近 500 条可读摘要，绝不保存密码、邮件正文或附件二进制内容；被权限拦截（`PERM_001`）的读邮件请求不记录受限邮件的主题或发件人。
- **导出限制与只增不删本地备份**：单附件下载上限 **25 MiB**，`.eml` 导出默认上限 **50 MiB**（`max_email_export_mb` 范围 `1–100`），路径清洗后以 `0600` 原子写入；本地备份与备份历史独立写入 `backup-history.jsonl`（`0600`，滚动 200 条），与 **Agent 操作历史** 互不混杂。

## 快速上手

1. 在下方配置区，或通过左侧栏 **Mail Assistant** / **设置 → Mail Assistant** 选择邮箱读取来源：
   - **联网 Exchange (EWS)**：填写 HTTPS **EWS 地址**（如 `https://exchange.company.com/EWS/Exchange.asmx`）、**登录账号（邮箱或 AD 域账号）**、**域（可选）** 与 **密码**（或 `DSH_EXCHANGE_PASSWORD`）。
   - **本地 Outlook (macOS)**：填写本机 macOS 版 Microsoft Outlook 中唯一匹配的 **Exchange 邮箱地址**；首次访问需授予 **macOS 自动化权限**，仅读取本机**已同步内容**，由 Outlook 客户端自行完成同步。
2. 点击 **连接并加载文件夹**（或 **读取本地 Outlook 文件夹**）获取邮箱目录树。
3. 先在下方 **文件夹权限控制** 选择 **白名单** 或 **黑名单** 并勾选允许或禁止的目录，再去上方点击 **保存**（本地 Outlook 模式下操作草稿还需授权「草稿箱」）。
4. 在任意对话中输入 `@mail`（或从 `@` 菜单选择 `mail`）开始使用：
   - `@mail 看下各个已授权目录的未读邮件统计`
   - `@mail 搜索最近 7 天关于项目排期的邮件，并列出完整会话线程`
   - `@mail 基于这封邮件创建全部回复草稿，附带本地 ~/Documents/report.pdf 并标记高重要度`
   - `@mail 把这几封已处理邮件批量加上「已归档」分类并移到归档目录`
   - `@mail 在「项目文档」下新建子目录「2026-Q4」，并把这封关键邮件导出为 .eml`

## 本地备份

在「配置与权限」标签页下方内置 **本地备份** 卡片：

- **无损 `.eml` 归档与只增不删**：将允许目录的邮件原子写入 `<本地备份目录>/<邮箱目录>/<YYYY-MM>/<日期>_<主题>_<短哈希>.eml`（默认 `~/Mail-Assistant-Backup`，`0600`），可直接拖入 Outlook 恢复；服务端删除或移动绝不删除本地 `.eml` 备份。
- **双键增量去重与自动调度**：通过 `.mail-assistant-backup-index.jsonl`（`0600`）按 `emailId` 与 `internetMessageId` 双键去重；支持立即备份/停止，以及关闭 / 每 6 小时 / 每天 / 每周定时调度（错过窗口下次启动补跑）；运行历史记录在独立的 **备份历史** 标签页。

## 工具能力速查表（16 个工具）

| 工具名称 | 优先级 | 功能说明 |
| --- | --- | --- |
| `exchange_list_folders` | P0 | 列出邮箱文件夹目录树（支持 `readable_only`，以及仅对已授权目录返回 `unread_count` 和 `total_count` 的 `include_counts`） |
| `exchange_create_folder` | P1 | 在已授权父目录下新建单级子文件夹（不会自动改写白名单 ACL） |
| `exchange_search_emails` | P0 | 在指定目录或全部有权限目录（留空/`"*"`/`"ALL"`）中按多条件搜索邮件并返回 `categories` |
| `exchange_read_email` | P0 | 读取邮件完整正文、头部、附件元信息与 `categories`（支持 `mark_as_read`，读取前实时复核目录权限） |
| `exchange_list_recent_emails` | P0 | 跨所有可读文件夹聚合近期邮件并按时间倒序合并（1–90 天，含 `categories`） |
| `exchange_save_draft` | P0 | 保存新草稿至草稿箱，支持 `importance`、`categories` 与本地 `attachments`（最多 10 个/总计 ≤ 25 MiB；绝不发送） |
| `exchange_reply_draft` | P0 | 基于原邮件创建原生回复/全部回复草稿（保留引用历史与默认收件人，支持 `importance`、`categories` 与本地附件；绝不发送） |
| `exchange_forward_draft` | P0 | 基于原邮件创建原生转发草稿（保留原邮件附件与正文引用，支持前置说明、`importance`、`categories` 与额外本地附件；绝不发送） |
| `exchange_update_draft` | P0 | 按字段局部更新已有草稿（支持 `importance`、`categories` 与 `add_attachments` / `remove_attachment_ids`） |
| `exchange_delete_draft` | P0 | 删除已有草稿（移至「已删除项目」） |
| `exchange_get_thread` | P1 | 按时间与 `References` 重建完整会话线程（若线程中任一邮件处于受限目录则整体拒绝） |
| `exchange_download_attachment` | P1 | 下载 ≤ 25 MiB 附件并清洗文件名（≤ 1 MiB 时同时返回 `content_base64`） |
| `exchange_save_email` | P1 | 将邮件保存为原始 RFC 822（`.eml`）格式文件（默认 ≤ 50 MiB，`0600`），可选 `include_attachments: true` 同步导出非内嵌附件 |
| `exchange_move_email` | P1 | 在两个均有权限的文件夹之间移动单封或批量邮件（`email_id` 或最多 50 封 `email_ids`） |
| `exchange_mark_email` | P1 | 标记单封或批量邮件（`email_id` 或最多 50 封 `email_ids`）的 `is_read`、`is_flagged`、`importance` 与 `categories` |
| `exchange_delete_email` | P1 | 将单封或批量邮件（`email_id` 或最多 50 封 `email_ids`）移至「已删除项目」（`permanent: true` 永远拒绝并返回 `PERM_001`） |

> **草稿与本地 Outlook 注意事项：** 如需保留原生会话，请使用 `exchange_reply_draft` 并省略 `subject` 覆盖（变更主题可能导致 macOS Outlook 拆分会话）。本地 Outlook 模式下，普通草稿的 `in_reply_to` 无法写入只读头部（关联回复请使用 `exchange_reply_draft`），草稿仅保存于本机草稿箱并由 Outlook 自行同步，操作草稿需授权「草稿箱」。

## 错误码说明

| 错误码 | 含义 | 重试策略 |
| --- | --- | --- |
| `AUTH_001` | 凭据无效、密码过期、账号锁定或 Outlook 自动化权限被拒 | 不重试 |
| `EMAIL_001` | 邮件、附件或文件夹不存在，或同级文件夹重名冲突 | 不重试 |
| `PERM_001` | 文件夹无权限、紧急锁定生效、路径歧义、附件指向受保护目录或尝试永久删除 | 不重试 |
| `NET_001` | 非 HTTPS 地址、DNS/TLS 失败、连接异常或超时 | 不重试 |
| `RATE_001` | Exchange 服务器繁忙或触发限流（`429` / `503` / `ErrorServerBusy`） | 指数退避重试 3 次（`1s` / `2s` / `4s`） |
| `ATT_001` | 附件超过数量或 25 MiB 上限、`.eml` 导出超限或条目缺少可下载 MIME 内容 | 不重试 |

## 环境要求

- **联网 Exchange (EWS) 模式**：企业自建 Microsoft Exchange Server，开启 HTTPS EWS 与 NTLM 认证（兼容 Exchange 2013/2016/2019/SE；不包含 Microsoft 365 / OAuth2）。
- **本地 Outlook (macOS) 模式**：macOS 系统且已安装并同步目标 Exchange 账号的 Microsoft Outlook for Mac，并授予 macOS 自动化权限（Windows / Linux 不支持本地 Outlook 模式）。
