# Mail Assistant 本地 Outlook 接手记录

2026-12-13 已完成本机验收。Antigravity CLI 负责工程改动，Codex 负责实机测试、复核与本地交付。本机使用 macOS 27.2.1、Outlook 16.115.3、Node 24.21.0 和天问 Harness 0.2.2-rc.3。17 个工具已逐一调用。最终 158 项单测全部通过，修正等待逻辑后定时备份用例并发复验 20/20 通过。原有企业 EWS 联机测试和登录后的完整宿主操作未执行。当前没有正在修改本项目的 CLI 会话。

## 接手入口

在仓库根目录打开 Antigravity 或执行 `agy`，把下面一段作为提示。

> 先读 AGENTS.md 和 docs/OUTLOOK-HANDOFF.md。检查 git status --short --branch、git log -8 --oneline、git diff --stat，核对还有哪些 CLI 在运行，保留现有改动。按本文最新验收状态继续，只处理未完成的事项。使用仓库锁定的依赖与脱敏样例，不访问私人配置、邮件或密码。禁止真实发信、永久删除、安装到在用环境、推送或发版。每个阶段更新验收证据，保持可接手。

开发基线为 `527d333`，在本机 main 分支完成，未推送。原有未跟踪的 package/ 和 package 2/ 不属于本次改动。已有当前提交的工作区无需重复应用补丁。若原会话中断，先检查 agy 正在运行的任务，再决定是否需要续接相应会话。

## 使用方法

1. 在支持 Apple 事件自动化的 macOS 版 Microsoft Outlook 中登录企业 Exchange 账号，保持客户端运行。首次使用时按系统提示允许宿主控制 Outlook。
2. 打开 Mail Assistant 设置，在“邮箱读取来源与连接”中选择“本地 Outlook (macOS)”。填写与本机 Outlook 唯一匹配的 Exchange 邮箱地址。
3. 选择“读取本地 Outlook 文件夹”。新来源或新账号默认空白名单。按完整路径选择需要开放的目录，创建和更新草稿时需要授权草稿箱。保存后下次工具调用生效。
4. 在对话中用 `@mail` 激活。切回“联网 Exchange (EWS)”并保存可恢复原连接与授权。紧急锁定对两个来源都有效。

插件本地模式调用 macOS 的 osascript / JXA，读取 Outlook 已同步的数据。插件不读取 EWS 密码，不直接请求 EWS，不改写 Outlook 私有数据库。Outlook 自身仍可能和 Exchange 同步。切换来源后应重新检索，两个来源的邮件 ID 不通用。文件夹名称含路径分隔符或无法确认归属时会被排除。

## 实现与定位

| 位置 | 职责 |
| --- | --- |
| client.js、src/routes.js、src/state.js | 设置开关、账号、分来源目录授权、全局锁定、探测及保存 |
| src/mail-client.js、src/tools/index.js | 工具及连接分流，保留 17 个工具、原有参数和会话激活边界 |
| src/outlook/client.js、folders.js、ids.js | 本地账号和对象身份、路径、权限和统一数据结构 |
| src/outlook/runner.js、bridge-script.js、errors.js | 本机自动化、临时文件权限、错误脱敏与取消 |
| src/backup/engine.js、scheduler.js | 手动与定时备份，运行中切换账号、授权变化或紧急锁定时停止旧任务 |
| tests/unit/outlook-*.test.js、tests/unit/source-switch.test.js | 本地适配器、17 个工具、设置和权限回归 |

## 验收依据

下表中的实机项使用临时插件配置，按明确授权范围操作。所有写入都限于本次创建的测试记录，不对业务邮件执行标记、移动或删除。验收结束时仅留一封使用 example.invalid 测试地址的普通草稿，其他测试记录已移入可恢复的“已删除邮件”。没有发送任何邮件。测试中的邮件、附件及临时归档不得提交到仓库。

| 工具，省略 exchange_ 前缀 | 已核实的行为 |
| --- | --- |
| list_folders、search_emails、list_recent_emails、read_email | 多账号精确匹配，可用目录 40 个。按现有授权匹配 33 个目录，跨目录指定主题命中唯一测试记录。核对了中文正文、收件人、日期、附件以及已读状态。 |
| get_thread | 实机在两个目录找回原信与回复。离线测试验证受限会话整条拒绝。 |
| save_draft、update_draft、delete_draft | 实机新建 1 封后验证无重复，更新主题和正文并独立回读。临时诊断记录使用可恢复方式移走。 |
| mark_email、delete_email | 在本次测试记录上标旗、还原。另一个测试记录移入“已删除邮件”，移动前后分别查到 0 和 1 条。永久删除请求触发 PERM_001。 |
| download_attachment、save_email | 实机导出 EML，独立解析器读到邮件头、正文和 8 个 MIME 部分，未发现解析缺陷。小附件与独立解码结果逐字节一致，导出文件权限为 0600。Outlook 的预计大小可能大于实际下载字节数。 |
| parse_jira_notifications、extract_todos、summarize_project | 已实机调用。项目汇总命中测试草稿，工单与待办的非空提取由合成样例验证。 |
| reply_draft、move_email | 实机验证按默认主题回复自己时保留了原始引用、收件人和会话。显式修改回复主题时引用仍在，但客户端另建了会话。测试用回复草稿已通过移动工具移至指定目录，并在目的地查到唯一记录。 |

- 在本机单工具读操作约 6–12 秒，跨 33 个目录按主题搜索约 23 秒，一次跨目录会话重建约 25 秒。耗时为本机样本，不能推算大型邮箱的上限。
- 真实备份仅开放测试草稿目录，首次保存 1 封，第二次跳过 1 封。定时调度及切换保护使用离线测试。
- 浏览器通过打包后的真实设置组件和插件路由读取本机 Outlook 目录，精确选择目标草稿箱，保存和刷新后用插件检索并回读。来回切换后恢复原授权，全程使用隔离配置。独立检查验证本地分支未调用 EWS 或密码服务。正式宿主的隔离配置中，插件和状态接口均返回 HTTP 200。企业登录层阻挡了直接点击设置，未进行登录后的完整宿主交互。
- 架构限制包括只覆盖本机已有缓存、搜索速度受 Outlook 自动化影响、邮箱与目录必须可明确识别。需要原生回复时使用 exchange_reply_draft。普通草稿的可选 in_reply_to 无法通过 Outlook 脚本接口写入只读邮件头。
- 真实自建 Exchange 的 EWS 联机测试未运行，EWS 回归使用本地 NTLM 和 gzip SOAP 回环。未更改现有安装、在用配置、密码或版本号。测试包仅用于验收。

## 复验

```sh
node --check src/outlook/bridge-script.js
node --test tests/unit/outlook-*.test.js tests/unit/source-switch.test.js
npm test
env -u DSH_EXCHANGE_TEST_URL -u DSH_EXCHANGE_PASSWORD npm run test:integration
git diff --check
npm run pack:release -- --out-dir "$(mktemp -d)"
```

本机交付目录 Outlook-Delivery 包含 Antigravity 会话索引、提交清单、独立源码、验收插件、增量补丁、结果摘要和独立浏览器验收脚本。命令及恢复方法见该目录的 sessions.md。不要把真实邮件、配置、授权令牌或运行日志交给其他会话。

## 关键排障记录

- 定时备份测试曾在写入一个时段的成功状态后卡住。测试现会先等任务退出，仅对上一轮仍运行的结果做限时等待，失败路径负责清理。没有改动生产调度策略。
- JXA 无参 Objective-C 方法通过属性访问触发。NSFileHandle 的 closeFile() 会在已写入后报错，已改为属性访问并以真实 Foundation 和合成数据回归。
- Outlook 在创建草稿时可能已落盘却返回 -10000。插件会在目标账号草稿目录中验证唯一新增的未发送记录。遇到不明确结果先核对草稿箱，禁止盲目重试。
- 原生回复移入草稿箱时 Outlook 可能返回 undefined、旧对象报 -1728，新对象具有不同 ID。需核对同账号、新增记录、会话、标题和未发送状态。
- 本地设置忽略提交中无关的 EWS 字段，避免空字符串覆盖原连接。首次切换后只使用用户在目标账号明确选定的授权。
