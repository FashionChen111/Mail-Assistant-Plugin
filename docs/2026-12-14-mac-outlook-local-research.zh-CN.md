# 新版 Outlook for Mac 本地邮件读取方案调研

2026-12-14 · Mail Assistant 3.0.0 · `main` / `e0f42ce` · 供 Gemini4 Neon 接手评估

## 结论与下一步

同步后复测从本机新版 Outlook 缓存识别出 2,224 个详情键，并通过详情对象自身的引用，为每个键找到一个候选文件夹。正式接入还需要核实目标邮箱、当前目录和内容完整性。 [方案一实测报告](./2026-12-14-hxstore-feasibility.zh-CN.md#同步后复测)

**建议先验证新版 Outlook 缓存能否可靠地把每封邮件归到唯一账号和已授权文件夹。** 社区已经从部分新版客户端的缓存中提取出正文，但尚无证据证明本项目的自建 Exchange Server SE 账号使用相同布局，也没有验证多账号隔离。能提取文字只解决了部分问题。

如果目标是继续只装新版 Outlook，且插件不持有邮箱密码，优先做独立、只读的缓存验证。如果可接受额外客户端，优先评估 Thunderbird。如果允许插件直接认证并同步，现有 EWS 加本地索引更适合长期维护。仅需查阅历史邮件时，可以先利用已有 EML 归档。

本文是调研交接，未实现新来源。建议下一阶段先给出可行性结论、脱敏证据和功能边界，再决定是否接入正式插件。

## 1. 已确认的项目现状

| 依据 | 对设计的影响 |
|---|---|
| [项目 PRD](./DSH-Exchange-Plugin-PRD.md#L47) 记录自建 Exchange Server SE 和已验证的 NTLM 认证 | 调研以自建邮箱为前提。本次没有重新连接企业服务器 |
| [来源分流](../src/mail-client.js#L151)、[本机执行器](../src/outlook/runner.js#L227) | 当前本地模式通过 `osascript -l JavaScript` 执行 JXA，由 Outlook 自行同步，插件不使用 EWS 凭据 |
| [账号匹配](../src/outlook/bridge-script.js#L445)、[目录枚举](../src/outlook/bridge-script.js#L512)、[原始邮件读取](../src/outlook/bridge-script.js#L1424) | 依赖 Outlook 的 Apple Events 对象模型。账号、目录、附件、MIME 和草稿能力都要分别核实 |
| [错误处理](../src/outlook/errors.js#L352)、[README](../README.md#L80) | 错误提示已指向经典版，README 只写了 macOS、已同步账号和自动化权限，容易让用户误以为新版也适用 |
| [既有验收记录](./OUTLOOK-HANDOFF.md) | 记录了 Outlook 16.115.3 上的实机结果，未明确记录界面模式。相同版本号或应用中存在脚本字典，都不足以证明新版模式兼容 |

**首次本机核查**发现 Outlook 16.115.3 应用包内有 `Outlook.sdef`、`HxCore.framework` 和 `HxPlorer.framework`。尝试列举 Outlook 配置目录时系统返回 `PermissionError`。没有确认缓存文件是否存在、当前账号使用哪种存储引擎或邮件覆盖范围。没有读取真实邮件、变更系统权限或运行企业联机测试。

## 2. 微软支持范围

- [路线图归档一](https://serv365.ai/roadmap/88537)和[归档二](https://deltapulse.app/item/88537)均将新版 Outlook for Mac 的 AppleScript 计划 88537 标为取消，最后更新时间为 2026-08-12。两者是第三方归档。不能假设每个命令在所有版本都已失效，也不宜依赖完整兼容性恢复。[Apple 的 ScriptingBridge 文档](https://developer.apple.com/documentation/scriptingbridge/sbapplication)说明其仍依赖 Apple Events，单换调用语言无法补齐缺失的应用接口。
- [微软经典版支持时间表](https://support.microsoft.com/en-us/outlook/end-of-support-for-legacy-outlook-for-mac)区分许可证和邮箱部署。符合条件的企业订阅配合自建 Exchange SE，可继续使用经典版至 2029-10-09，期间仅有安全更新和尽力提供的技术支持。当前用户许可证未核实。经典版可作为过渡选择。
- [微软 Exchange 团队说明](https://techcommunity.microsoft.com/blog/Exchange/impact-of-exchange-online-ews-deprecation-on-hybrid-rich-coexistence-and-cross-o/4561161)明确区分云端与自建服务。Exchange Online 的 EWS 退役不直接取消自建服务器的 EWS。[Graph 混合部署说明](https://learn.microsoft.com/en-us/graph/hybrid-rest-support)指出，原先通过混合部署访问本地邮箱的 REST 能力已于 2023 年 7 月停止，不能把 Graph 当成本项目现成的替代接口。

## 3. 方案比较

| 路径 | 账号认证由谁处理 | 本地读取与限制 | 草稿和整理 |
|---|---|---|---|
| 新版 Outlook 缓存 | Outlook | 可能读到已缓存内容，格式、权限和覆盖率待验证 | 只读，禁止改写客户端缓存 |
| Thunderbird 扩展 | Thunderbird，需另配账号 | 有公开查询、原文和附件接口，需验证 EWS 离线读取 | 逐项实测后再评估 |
| Apple Mail 自动化 | 系统邮件账号，需另配账号 | 可复用部分 JXA 基础设施，先验证自建 SE 登录与同步 | 脚本字典有相关命令，行为待测 |
| EWS 增量同步与本地索引 | 插件使用 EWS 认证 | 可自主管理同步范围和离线检索，需要额外存储与同步逻辑 | 联网时可沿用现有 EWS 操作 |
| 已有 EML 归档 | 读取已有文件无需邮箱认证 | 适合历史检索，缺少实时状态和可靠的当前归属 | 归档只读 |
| Outlook Office.js 加载项 | 依赖账号、加载项权限和部署 | 适合当前邮件交互，跨目录能力涉及更高权限和服务端访问 | 按客户端及服务器支持情况评估 |
| macOS 界面自动化 | Outlook | 受界面、焦点、语言和分页影响，难证明结果完整与权限隔离 | 不建议用于后台批处理 |

## 4. 优先验证新版 Outlook 缓存

社区样本的目录结构如下。实际配置名称和文件是否存在均需现场确认，不能硬编码为某个默认配置。

```text
~/Library/Group Containers/UBF8T346G9.Office/Outlook/Outlook 15 Profiles/<Profile>/
├── HxStore.hxd                 新版部分账号使用的私有二进制缓存
├── Files/                      可能包含附件与分离存储的大型正文
└── Data/
    ├── Outlook.sqlite          经典存储及部分结构信息
    ├── Messages/               经典正文缓存
    └── Message Sources/        可能存在完整 MIME
```

**社区证据有分歧。** [ost-mcp 实测记录](https://github.com/3rg0n/ost-mcp/blob/main/docs/mac-outlook-format.md)在 Outlook 16.112 的 Exchange/M365 样本中发现两种引擎并存，SQLite 没有邮件行，HxStore 中可读取部分邮件字段，但文件夹身份和附件关联没有解决。该样本的 60 天窗口来自账号设置，不能推广为固定期限。[hxstore-decode 格式说明](https://github.com/mitchell-johnson/hxstore-decode/blob/main/HXSTORE.md)在另一组样本中报告了文件夹映射及分离附件、正文路径。另可参考 [hxstore-reverse-engineering](https://github.com/securized/hxstore-reverse-engineering)。这些都是社区研究，微软没有为本项目提供格式稳定性保证。

### 建议的只读验证顺序

| 步骤 | 验证方法 | 判定与停止条件 |
|---|---|---|
| 1. 确认环境 | 记录 macOS、Outlook 版本、实际界面模式、账号部署类型、同步窗口。优先使用已授权的隔离测试配置 | 若系统拒绝访问，记录受限路径类型并停止该项，不绕过系统权限。区分未授权、文件不存在和格式未知 |
| 2. 识别存储 | 在只读测试样本中核对 HxStore、SQLite、外置正文和附件是否存在，分别统计可识别记录数 | 文件存在不能证明其中保存着目标账号邮件。不要从目录名称或文件大小推定归属 |
| 3. 核对账号与目录 | 用两个测试账号、同名子目录、已授权和未授权目录对照客户端结果，核对每条记录的账号、父目录链和完整路径 | 归属不明或冲突的记录必须排除。若无法可靠隔离，不接入 Agent 搜索，连主题、数量、摘要及附件名也不能泄露 |
| 4. 核对内容 | 对照中文、HTML、长正文、回复链、内嵌图片、普通附件、未下载附件及仅有预览的样本 | 分开记录完整正文、仅预览和缺失。附件按内容摘要比对，不能按文件名猜测关联。未验证完整 MIME 时禁用无损导出与备份 |
| 5. 核对状态 | 对比联网、断网和退出 Outlook 后的读取结果。用已知发生移动、删除或撤销授权的样本检查旧记录 | 不得把残留历史副本当作当前邮件。撤权后搜索、详情、会话、下载和导出均不可访问，区分缓存缺失和确实无结果 |

建议交付一张脱敏结果表，按功能列出对照样本数、匹配数、缺失数、误归属数、未授权命中数和耗时。明确标记通过、失败及未测原因。任何越权命中都应阻止接入。不要将真实数据库、账号、邮件、附件、令牌或原始日志放入报告和仓库。

## 5. 其他路径的实施依据

### Thunderbird 扩展

[Thunderbird 148.0 发布说明](https://www.thunderbird.net/en-US/thunderbird/148.0/releasenotes/)确认 EWS 账号可以选择 NTLM。[官方 Exchange 说明](https://support.mozilla.org/en-US/kb/thunderbird-and-exchange)列出了支持范围和限制。可通过[账号 API](https://webextension-api.thunderbird.net/en/mv2/accounts.html)和[邮件 API](https://webextension-api.thunderbird.net/en/esr-mv2/messages.html)评估账号、目录、`messages.query()`、`getFull()`、`getRaw()`、`listAttachments()` 和 `getAttachmentFile()`。

建议先验证自建 SE 的 NTLM 登录、目录层级和断网读取，再考虑扩展与 Mail Assistant 的本机通信。Thunderbird 需要独立配置并同步邮箱，无法直接复用 Outlook 登录状态。公开 API 存在也不保证 EWS 下所有操作均可用。

### Apple Mail 与 Office.js

本机 Apple Mail 的 `Mail.sdef` 提供账号、邮箱、正文、原始邮件、Message-ID、附件及下载状态等属性。[Apple Mail 自动化说明](https://support.apple.com/en-lamr/guide/mail/mlhlp1120/mac)支持使用脚本，但[Apple 企业部署文档](https://support.apple.com/guide/deployment/integrate-with-microsoft-exchange-dep158966b23/web)目前在 macOS 支持列表中仅明确列出 Exchange Online。自建 SE 兼容性需先实测。

[新版 Outlook for Mac 支持 Office 加载项](https://learn.microsoft.com/en-us/office/dev/add-ins/outlook/compare-outlook-add-in-support-in-outlook-for-mac)。根据[加载项权限说明](https://learn.microsoft.com/en-us/office/dev/add-ins/outlook/understanding-outlook-add-in-permissions)，访问当前项目与访问整个邮箱的权限不同。尚未找到可从外部进程离线遍历本机邮箱的等价接口。

### EWS 增量同步与 EML 归档

[项目依赖](../package.json#L60)锁定 `ews-javascript-api@0.15.3`。已核对本地类型声明包含 `SyncFolderHierarchy` 和 `SyncFolderItems`，可参照[微软 EWS 同步机制](https://learn.microsoft.com/en-us/exchange/client-developer/exchange-web-services/mailbox-synchronization-and-ews-in-exchange)验证目录与邮件增量同步。建议按账号及授权目录维护同步状态，按需获取 MIME，使用 SQLite FTS5 做本地全文检索。中文检索效果和增量接口尚未实测。

[现有备份引擎](../src/backup/engine.js#L156)写入 EML，[索引](../src/backup/index-store.js)主要用于去重，未独立记录权威账号和当前文件夹归属。历史归档保留原文件，实时索引则要处理移动、删除及撤权。不能仅靠备份路径或 Message-ID 恢复当前访问权限，也不能为保持索引一致而删除用户历史备份。

## 6. 接入边界

如后续决定开发，遵守 [AGENTS.md](../AGENTS.md) 和现有权限模型。保持 `@mail` 激活、全局紧急锁定、来源和账号隔离、文件夹白名单。更换来源时重新授权，禁止沿用旧邮件 ID 或静默回退联网。只读来源应明确禁用写入能力。具备写入能力的来源仍只允许保存草稿和可恢复删除，禁止直接发信与永久删除。

首次调研阶段没有访问真实邮箱。后续经用户授权，仅对本机缓存做了只读统计。未安装客户端或插件、对外分享或发布。
