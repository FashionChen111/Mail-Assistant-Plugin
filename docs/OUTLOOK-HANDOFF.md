# Mail Assistant 本地 Outlook 接手记录

更新时间为 2026-12-13 14:38 上海时间。阶段为首次集成已提交，真实验收进行中。此时不能当作发布版本。

## 从 Antigravity 继续

在项目根目录打开 Antigravity，或运行 `agy`，可直接给它以下指令。

> 先看 AGENTS.md 和 docs/OUTLOOK-HANDOFF.md，检查 git status --short --branch、git log -6 --oneline、git diff --stat 和当前仍在处理的 CLI 会话。按未完成列表接着做，保留现有改动。只改本次涉及的文件，用合成数据回归测试。不要访问私有配置、实际邮件或凭证，不要发送邮件、永久删除、安装、推送或发版。每修复一个问题写明复现、改动和验证，更新这份交接记录。

- 只在 main 开发。开始基线为 `527d333`。本地提交 `b6974b6` 是首个实现快照。已有未跟踪的 package/ 和 package 2/ 与任务无关，请勿覆盖或暂存。
- 目标为设置面板可切换默认 EWS 与 macOS Outlook。保留 17 个工具名称和原有约束，只保存草稿，删除限可恢复，受 @mail、授权文件夹、紧急锁定控制。无需改用户实际设置。
- 来源分流在 src/mail-client.js、src/state.js、src/routes.js 和 client.js，工具入口在 src/tools/index.js，本地适配器在 src/outlook/，备份在 src/backup/。通过 Outlook 自动化接口访问已同步的数据，不直接写数据库。Outlook 自身仍可同步服务器。
- 暂停接手前先确认相关 CLI 已退出，避免两个会话同时编辑相同文件。本机交付目录 Outlook-Delivery 中有 sessions.md、commits.txt 与基于上述基线的 outlook-local.patch。已有提交的工作区无需重新应用补丁。

## 已验证

- 原基线 110 项单测通过。首次集成版独立运行 137 项通过，EWS 本地回环集成通过，真实企业 EWS 未启用。离线替身覆盖 17 个工具，不能据此推断实机均已通过。
- 真实 macOS Outlook 上已验证按指定 Exchange 邮箱区分多个账号、文件夹枚举、最近邮件、主题搜索、读取已读邮件正文及附件列表。可导出一个小附件，文件长度与 Outlook 报告值不同，需核实。调试使用单独的临时状态，注入禁止访问 EWS 及密码的检测函数。
- 设置组件已在隔离的浏览器环境运行。真实 DSH 测试配置可以加载插件，完整界面受企业登录限制。没有改动在用的用户配置。

## 尚需验收

1. 真实 EML 导出失败。独立 Foundation 测试复现 JXA 的 handle.closeFile() 报错。由 CLI 修复，之后核验邮件头、正文、附件内容与文件权限。
2. 切换来源时空字段覆盖 EWS 账户、旧文件夹权限可能被带到新账户。由 CLI 隔离，新身份应先授权，原身份的设置切回时应恢复。API 和浏览器均需重测。
3. 用唯一标记的测试草稿验证保存和更新，禁止发送，不操作真实业务邮件。验证会话、多目录和附件，区分真实实测与替身覆盖。
4. 在最终代码重新执行下列命令。核对临时打包产物包含本地适配器、界面及翻译，并记录验收结果，不改版本或发布。

```sh
npm test
env -u DSH_EXCHANGE_TEST_URL -u DSH_EXCHANGE_PASSWORD npm run test:integration
git diff --check
npm run pack:release -- --out-dir "$(mktemp -d)"
```

接手时优先运行 tests/unit/outlook-*.test.js 与 tests/unit/source-switch*.test.js。真实邮件与临时配置、日志不得放入仓库、补丁或交付包。

### 12-13 14:43

- 实机验证发现，创建草稿时 Outlook 的 outgoingMessages.push 抛出 -10000，但目标草稿箱中已经出现内容正确、未填收件人的记录。已把复现现象和防止重复创建的要求交给 Antigravity。不要自动重试。
- 在同一条测试草稿中补齐保留域名的测试收件人后，插件成功搜索、回读、修改主题和中文正文，并再次回读。独立的临时测试草稿已通过 delete_draft 从草稿箱移走。禁止对真实业务邮件执行写操作。
- 实机验证了紧急锁定、拒绝访问未授权目录、拒绝永久删除，均返回 PERM_001。当前仍在检查 MIME 导出与来源切换修复。
