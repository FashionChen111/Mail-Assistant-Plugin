# Mac 新版 Outlook（16.115.3）实现 Mail Assistant 工具可行性深度评审与原型验证报告

**评审人：Gemini 4 · 日期：2026-12-14 · 代码基线：`main` (`e0f42ce`) · 关联交接：[Codex 调研文档](./2026-12-14-outlook-cache-review-for-gemini.zh-CN.md)**

> **交付物索引**
> - 本评审报告：[2026-12-14-new-outlook-tool-feasibility-gemini.zh-CN.md](./2026-12-14-new-outlook-tool-feasibility-gemini.zh-CN.md)
> - 只读验证原型与零泄露审计器：[hxstore_prototype.py](../scripts/research/hxstore_prototype.py)
> - 合成与安全隔离回归测试（14 项新增 + 12 项既有）：[test_hxstore_prototype.py](../scripts/research/test_hxstore_prototype.py)
> - 全程**未修改**任何 `src/` 生产代码，**未绕过** macOS TCC 权限读取个人真实邮件，**未推送/打包**。

---

## 一、核心结论与架构裁决

针对用户问题——**「能否基于 Codex 的调研方向，在 Mac 新版 Outlook 上实现 Mail Assistant 的相关工具？」**——结合对本机 **Microsoft Outlook 16.115.3（macOS 27.2.1）** 应用包、738 个内置 `HxCore.framework` 头文件、macOS 27.2 `AppIntents` 元数据、沙盒权限签名，以及 5 个开源逆向工程的全面核验与原型验证，结论如下：

| 目标定位 | 可行性结论 | 关键约束与适用边界 |
|---|---|---|
| **1. 正式接入全部 16 个 `exchange_*` 工具 + `.eml` 备份** | **不可行（5 大硬性阻断）** | 零写入能力（8 个草稿/移动/标记/删除工具全缺）；本地 `HxStore.hxd` 不存原始 RFC 5322 MIME；删除无 tombstone 标记且约 20%–38.8% 块不在 A/B 直接索引槽位；正文/附件按需拉取残缺；外部进程必须依赖高危 **完全磁盘访问权限 (Full Disk Access)**；微软月度更新频改二进制偏移，无兼容性保证。 |
| **2. 只读缓存检索原型（受限实验子集，最多 5–6 个只读工具）** | **受限可行（已交付验证原型）** | 仅限**只读**检索（`list_folders`、`list_recent_emails`、`search_emails`、`read_email`、`get_thread`；附件下载仅限已点击缓存在本地的少数文件）。仍要求 FDA 权限、唯一可验证 SMTP 的 `0x4A` 目录根、且必须在**“未压缩的已删邮件与移动历史副本”**上采取 Fail-Closed 拒绝策略（宁可漏读也不越权）。不建议作为默认生产模式对普通用户开放。 |
| **3. 满足「用户桌面使用新版 Outlook」诉求的生产级方案** | **强烈推荐（两条可用路径）** | **短期过渡**：提示用户自建 Exchange Server SE 可继续开启经典版 Outlook（微软官方支持至 **2029-10-09**）或使用现有联网 EWS 模式。<br>**长期主线（最优解）**：在现有 `ews-javascript-api@0.15.3`（已含 `SyncFolderHierarchy` / `SyncFolderItems`）基础上，结合宿主 **Node `v24.21.0` 原生内置 `node:sqlite` (`FTS5 trigram`)** 构建插件自管本地增量缓存——**不依赖 Outlook 客户端界面模式（用户可照常使用新版 Outlook）、无需 FDA、全套 16 个读写草稿工具 + `.eml` 备份 100% 可用、权限与删除水位服务端权威一致。** |

---

## 二、一手二进制与官方头文件逆向新发现（补齐社区与 Codex 空白）

在规划与验证阶段，我们直接核查了本机 `/Applications/Microsoft Outlook.app` 内部结构，获得了 Codex 报告与开源实现均未揭示的 **4 项决定性一手证据**：

### 2.1 `HxCore.framework` 738 个 ObjectGen 头文件彻底解开 `HxStore.hxd` 对象谜团

`/Applications/Microsoft Outlook.app/Contents/Frameworks/HxCore.framework/Versions/Current/Headers/` 保留了微软 `OBJECTGEN` 工具自动生成的全部 Objective-C / C++ 数据模型头文件。对照 `HxObjectTypes.g.h`、`HxObjectEnums.g.h`、`HxObject.h` 与实测十六进制类号，**此前开源社区（`m365crawl`、`outlookcache`）对 `0x4F`、`0x4D`、`0xC9` 的命名与语义存在根本性误判，现已通过官方头文件 100% 纠偏**：

| 十六进制类号 | 社区旧称 / Codex 探针称呼 | **`HxCore.framework` 官方真实类型** | 关键字段与权威语义（来自 `.g.h` 头文件与 `HxObjectEnums.g.h`） |
|---|---|---|---|
| `0x49` | Account | **`HxObjectType_Account`** (`HxAccount.g.h`) | 账号对象。含 `emailAddress` (propId=46)、`primarySmtp` (propId=2592)、`markedForDelete`、`isEnabled`、`opccType` (`HxOpccType`)。 |
| `0x4A` | Folder-set Root | **`HxObjectType_MailAccountData`** (`HxMailAccountData.g.h`) | 邮件账号数据结构。`+88` 为 `accountId`（指向 `0x49`），另含 `aliases`、`defaultAlias`、`proxyAddresses`，以及 `inboxViewId`、`draftsViewId`、`sentItemsViewId`、`deletedItemsViewId`、`junkMailViewId`、`outboxViewId`、`archiveViewId`、`rootViewId`。 |
| `0x4D` | Folder | **`HxObjectType_View`** (`HxView.g.h`) | **并非单纯的物理邮件夹！** `HxViewType` 枚举共有 **23 个值**：既包含 `Inbox(0)`、`Folder(1)`、`Archive(3)`、`Drafts(4)`、`SentItems(5)`、`DeletedItems(6)`、`JunkMail(7)`、`Outbox(8)` 等物理目录，也包含 `Search(2)`、`Inbox_Other(10)`、`PersonView(11)`、`TopResultsSearch(12)`、`ConversationHistory(13)`、`Scheduled(14)`、`Screened(23)`、`Unscreened(24)`、`ScreenedFocused(25)`、`ScreenedOther(26)`、`Filter(28)` 等虚拟/筛选视图。 |
| **`0x4F`** | Message Header（**误判**） | **`HxObjectType_ConversationHeader`** (`HxConversationHeader.g.h`) | **重大纠偏：`0x4F` 不是单封邮件头，而是某个 `HxView` 内的会话头！** 其 `+292` 字段是 `latestMessageHeaderId`（仅指向该会话在该视图中的**最新一封** `0xC9` 邮件头），`+532/+552` 是所属 `viewId`。 |
| `0xC7` | 消息框架 / 投影 | **`HxObjectType_MessageHeaderCollection`** | 消息头集合。本机 `0xC7` 的 `+1156` 与同块同 ID 的 `0xC9` 的 `+908` 指向同一序列化 `viewId`。 |
| **`0xC9`** | Detail（**低估**） | **`HxObjectType_MessageHeader`** (`HxMessageHeader.g.h`) | **这才是真正的单封邮件头！** 每封已缓存邮件唯一对应一个 `0xC9` 对象，直接持有 `viewId` (`+908` on `0x60f`)、`accountId`、`messageDataId`、`internetMessageId` (`+1228`)、`inReplyTo` (`+1212`)、`itemClass` (`+1236`)、`sentTime` (`+728`)、`receivedTime` (`+288`)。 |
| `0xCA` | Body | **`HxObjectType_MessageData`** (`HxMessageData.g.h`) | 邮件体与参与者根对象。持有人格化的 `htmlBodyBytes`（`<64KB` 内联 UTF-8 HTML，或 `>=64KB` 外置 `~/Files/S0/<n>/EFMData/<id>.dat` gzip HTML）以及 `toRecipientsId(0xCC)`、`ccRecipientsId(0xCD)`、`bccRecipientsId(0xCE)`、`attachmentsId(0x16A)`。 |
| `0x55` | Recipient | **`HxObjectType_Person`** (`HxPerson.g.h`) | 收件人/联系人条目，父键 `+32` 归属到 `messageDataId/messageHeaderId`。 |
| `0x16A` | Attachment | **`HxObjectType_AttachmentHeader`** (`HxAttachmentHeader.g.h`) | 附件头。含 `downloadStatus` (`HxDownloadStatusType`: `0=NotDownloaded`, `1=Downloading`, `2=Downloaded`, `3=Blocked`, `4=Failed`, `5=Unknown`, `6=InQueue`, `7=PartiallyDownloaded`)、`inlineStatus` (`HxInlineStatusType`: `0=NotInline`, `2=Inline`, `3=Unknown`)、`fileType` (`HxAttachmentFileType` 0..81)。 |

#### 这一发现直接解释了 Codex 实测中的两大结构谜团：
1. **为什么同步后 2,224 个详情键 (`0xC9`) 中，有 408 个（18.3%）没有任何 `0x4F` 指向它们？**
   - 因为 `0x4F` 是 `HxConversationHeader`，在每个视图里**仅指向该会话最新的一封邮件**（`latestMessageHeaderId`）。所有往来多封邮件的会话中，**除最新一封外的早期历史邮件**都不会被任何 `0x4F` 的 `+292` 直接引用，而是直接作为独立的 `0xC9` (`HxMessageHeader`) 存在于缓存中！
   - 任何以 `0x4F` 为入口遍历邮箱的开源实现（如 `m365crawl`），都会结构性地丢弃近五分之一的会话历史邮件。我们的原型 [hxstore_prototype.py](../scripts/research/hxstore_prototype.py) 改为以 **`0xC9` (`HxMessageHeader`) 作为邮件主键**，并成功恢复全部会话早期邮件（已在 `test_01` 验证）。
2. **为什么有 64 个详情键 (`0xC9`) 对应多个 `0x4F` 候选目录，且其中 50 个在 A/B 索引共同引用的活跃块中？**
   - 因为同一个会话会同时出现在物理目录（如 `Inbox` `0x61`）和多个虚拟筛选视图（如 `To Me` / `ScreenedFocused` `0x7A`）中，每个视图都有自己活跃的 `0x4F` 会话头，且它们的 `latestMessageHeaderId` 同时指向同一封最新邮件 `0xC9`（即使没有发生任何移动，也会有多个活跃 `0x4F`！）。
   - 而 `0xC9` 本身的 `viewId`（`0x60f` `+908`）才指向该封邮件所属的物理目录；结合 `0x4F.view_key != 0xC9.view_key` 与 `raw_kind == 0x7a` 可以准确将 `To Me` 等虚拟视图从物理目录树中剔除（见原型 `_detect_virtual_views`）。

此外，从 `HxObject.h`、`HxAccount.g.h`、`HxObjectEnums.g.h` 和 `ActorAPI.h` 还确认了三项关键事实：
- `HxObject` 基类的排序版本字段明确为 `uint64_t _storageSequenceNumber`（偏移 `+112`），另有 `BOOL _isDeleted`（内存属性）。
- `ActorAPI.h` 包含 `HxFetchMimeContentResults.h` 与 `HxFetchAllInternetHeadersOnMessageResults.h`，证实 **`HxStore.hxd` 本地不存储原始 RFC 5322 MIME (`.eml`)，也不存储完整的 `References:` 传输头链**；客户端仅在用户明确导出/查看原文时通过网络向服务器按需拉取。
- `HxAccountType_Direct = 3`、`HxSyncDeviceAccountType_Ews = 11`、`HxAccountAuthType_NTLM = 3` 证实新版 Outlook 连接自建 Exchange Server SE 底层使用的依然是 **EWS + NTLM**。

---

### 2.2 新版 Outlook 其他本地自动化接口全面核查（AppleScript + macOS 27.2 `AppIntents`）

我们反查了 `/Applications/Microsoft Outlook.app/Contents/MacOS/Microsoft Outlook` 与应用包资源，确认了所有除直读二进制缓存之外的本地接口现状：

1. **AppleScript / JXA (`Outlook.sdef`)**：
   - 主二进制中包含 114 个内部 `_OBJC_CLASS_$_AS*` AppleScript 封装类（另加 1 个系统类 `ASWebAuthenticationSession`）。
   - 其中 `ASAccount`、`ASExchangeAccount`、`ASMailFolder`、`ASMessage`、`ASIncomingMessage`、`ASOutgoingMessage` 等 **113 个类全部硬编码绑定旧版 `CErage` (`Outlook.sqlite`) 引擎**；**唯一**名称带 `Hx` 的是 `_OBJC_CLASS_$_ASMailMergeHxDraft`（仅供 Word 邮件合并生成草稿的孤立辅助类）。
   - 微软路线图项目 88537（新版 Outlook AppleScript 支持）已取消，换用 Swift `ScriptingBridge` 依然依赖相同的 Apple Events 后端，无法绕开此缺失。

2. **新发现：macOS 27.2 `AppIntents` (`Metadata.appintents/extract.actionsdata`)**：
   - 在 Outlook `16.115.3` 应用包内发现了针对 `macOS 27.2` 编译的 **20 个 Action、10 个 Entity、9 个 Query**，表面覆盖了 `SearchMailIntent`、`CreateDraftIntent`、`ReplyMailIntent`、`ForwardMailIntent`、`UpdateDraftIntent`、`DeleteDraftIntent`、`UpdateMailIntent`、`DeleteMailIntent`、`ArchiveMailIntent`、`SendDraftIntent` 以及 `MailAccountQuery`、`MailboxQuery`、`MailMessageQuery`、`MailDraftQuery`、`MailThreadQuery`。
   - **经逐字段核查，结论是 `AppIntents` 无法用于实现 Mail Assistant 工具**，原因有 4 条硬伤：
     1. **私有协议限制与无头调用不可行**：大多数邮件 Intent（如 `ArchiveMailIntent`、`CreateDraftIntent`、`ReplyMailIntent` 等）标记为 `com.apple.link.systemProtocol.AssistantIntent`（面向 Apple Intelligence / Siri，无 `title` 对用户不可见）。第三方 Node.js 进程不具备苹果 `com.apple.private.appintents` 私有权限，无法直接编程调用 AppIntents XPC 服务；即便退而求其次调用 `/usr/bin/shortcuts run ...`，也要求用户为每个操作手工预装快捷指令且无法动态传复杂结构化参数。
     2. **无法执行目录权限边界（致命安全缺口）**：`MailboxEntity` 仅暴露 `['name', 'account']` 两个属性，**完全没有 `parent` 父目录字段**！在 Mail Assistant 中，白名单/黑名单严格基于嵌套完整路径（如 `收件箱/项目A` vs `归档/项目A`）且必须校验同名歧义（`duplicate_path`）；没有父子层级就无法还原完整路径，更无法防御跨目录重名绕过。
     3. **写草稿强制弹窗抢焦点**：`CreateDraftIntent`、`ReplyMailIntent`、`ForwardMailIntent`、`OpenDraftIntent`、`OpenMailMessageSchemaIntent` 全部声明 `"openAppWhenRun": true`，每次 Agent 创建/回复/转发草稿都会强行拉起并弹出 Outlook 窗口，无法支持后台自动化或无打扰草稿生成。
     4. **字段残缺**：`MailMessageEntity` 仅有 `['to', 'cc', 'bcc', 'subject', 'body', 'attachments', 'sender', 'dateSent', 'dateReceived', 'isRead', 'isJunk', 'isFlagged', 'account', 'mailbox', 'category']`，缺少 `bodyHtml`、`internetMessageId`、`inReplyTo`、`references`、原始 `.eml` MIME，且不存在 `CreateMailboxIntent`（无法建目录）。

---

### 2.3 macOS App Sandbox / TCC 权限实测阻断

- `codesign -d --entitlements -` 证实 Outlook 开启了 `com.apple.security.app-sandbox = true`，其应用组容器 `~/Library/Group Containers/UBF8T346G9.Office/` 受 macOS TCC 强保护。
- 本机无 TCC 授权的普通终端直接执行 `ls` 访问该路径立即被内核拒绝：**`Operation not permitted`**。
- 与经典版 Outlook 不同（经典版仅在首次 `osascript` 时由系统弹出“允许控制 Microsoft Outlook”的轻量级**自动化**确认框），直读 `HxStore.hxd` 必须要求用户到「系统设置 → 隐私与安全性 → **完全磁盘访问权限 (Full Disk Access)**」中手动添加整个宿主应用（如天问客户端或终端）并重启宿主——这会赋予插件宿主读取用户全部桌面、下载、Safari、微信及邮件容器的最高权限，安全面与用户部署门槛远高于 JXA 或 EWS。

---

## 三、对 Codex 4 项评审问题的逐项深度解答

### 问题 1：账号和目录的权威绑定

1. **绑定路径与实机变化**：
   - 正确路径是 `0x49 (HxAccount)` ← `0x4A (HxMailAccountData, +88)` ← `0x4D (HxView, parentView 树)` ← `0xC9 (HxMessageHeader, +908)`。
   - **布局漂移实测**：`m365crawl` 仅识别 `0x49/0x19D0`（地址在 `+5532` 与 `+5556` 双副本），而本机 Outlook 16.115.3 实测已变更为 `0x49/0x1A12`（被旧版跳过）。原型 [hxstore_prototype.py](../scripts/research/hxstore_prototype.py) 同时支持 `0x19D0` 固定双槽与 `0x1A12` 相距 `+24` 字节的独立双槽合法邮箱验证，只有两处指向字符串区**不同偏移**且解码出**完全一致合法邮箱**时才认定身份可信。
2. **驳回社区两种启发式做法**：
   - **禁止使用 `m365crawl` 的“最多邮件头选根”法**：当新旧邮箱体量接近或活跃邮箱切换时极易误选默认账号，导致跨账号数据混流。
   - **禁止使用 `outlookcache` 的“已发送邮件高频发件地址投票”法**：空已发送箱、代理发送（Send As / On Behalf Of）、多 SMTP 别名（`HxMailAccountData.aliases` / `proxyAddresses`）均会导致误归属甚至将发件人账号绑定给代理邮箱。
3. **同名子目录与 Outlook 重建目录树时的 Fail-Closed 规则**：
   - 若 `0x49` 地址未验证（`smtp_unverified`）或同一邮箱匹配多个 `0x49` -> 拒绝返回 (`AUTH_001`)。
   - 若同一个 `0x49` 对应多套 `0x4A` 目录根（`m365crawl` 实测一个邮箱在 3 周内重建 4 套 `0x49`+`0x4A`+`0x4D`，新旧树在 `HxStore.hxd` 中可共存数天）-> 直接拒绝 (`PERM_001: ambiguous_account_root`)，绝不猜测哪套树最新。
   - 对接 [src/outlook/folders.js](../src/outlook/folders.js) 规范，在构建路径树时先剔除 `0x7a` 虚拟视图，并对 `cross_account`、`unknown_parent`、`cycle`、`separator_ambiguity`、大小写不敏感 `duplicate_path`（及其所有子孙节点）一律标记 unsafe 并禁止访问。

### 问题 2：当前状态与历史副本（移动、软删除、撤权与压缩滞后）

1. **各信号能提供的真实证据边界**：
   - **`+112` `storageSequenceNumber` (`HxObject.h`)**：同一键多个副本之间单调递增（或保持不变），是区分新旧版本的主依据。但当状态（如未读位）或属性修改时序列号可能平局；原型规则为：**先排 `resynced`（非 `resynced` 优先），再取最大 `stamp`；若最大 `stamp` 下存在关键归属字段不一致的平局副本，严禁按文件偏移盲猜，直接标为 `ambiguous_revision_conflict` 并拒绝访问 (`PERM_001`)**。
   - **A/B 检查点索引（`0x25000` / `0x75000`）**：每个索引区有 65,536 个 5 字节槽位，只记录了部分直达块的偏移，其余约 20%–38.8%（本机 5,686 有效块中有 2,204 个不在 A/B 直接槽位）位于哈希算法未公开的溢出桶。更关键的是：**同一 LZ4 块内常打包多个对象**，块在 `direct_both` 中仅说明“块内至少有一个对象活跃”，绝不能证明块内所有历史副本均未过期。
   - **删除无 Tombstone 标记**：`m365crawl` 受控删除实验 E11（Outlook 16.115，6 组快照）已证明，在 UI 执行删除后 `HxStore.hxd` **不写入任何删除标记**，被删记录保持字节级完好，直至 4～16+ 分钟后 Outlook 触发后台压缩（compaction）才从文件中抹除。在无服务器同步水位对照时，本地缓存**无法区分“刚被彻底删除尚未压缩”与“正常处于溢出桶中的活跃邮件”**。
2. **受控移动/软删除/撤权实验设计与合成原型验证**：
   我们在 [test_hxstore_prototype.py](../scripts/research/test_hxstore_prototype.py) 中实现了对应 4 项受控实验并全部通过：
   - **实验 A（授权目录 → 未授权目录移动，`test_04`）**：旧块（`stamp=1`, `Inbox`）与新块（`stamp=2`, `薪酬机密`）同时在 CRC 合法且 `direct_both` 命中的块中。原型正确选出 `stamp=2`，在白名单搜索中零命中，直读抛出 `PERM_001 (not_in_whitelist)`。
   - **实验 B（未授权目录 → 授权目录移动且旧块未压缩，`test_05`）**：旧块（`stamp=1`, `薪酬机密`）与新块（`stamp=2`, `Inbox`）同时存在。启用默认 `strict_historical_acl=True` 时，检测到历史副本曾落于未授权目录，以 `PERM_001 (historical_location_conflict)` 阻断，并量化了仅看最新版本（`strict_historical_acl=False`）的残留暴露差异。
   - **实验 C（跨目录会话整条撤权，`test_07`）**：3 封往来邮件中 2 封在白名单 `Inbox`、1 封在未授权 `法务机密`。原型在 ACL 过滤前按同账号全局构建 `Message-ID`/`In-Reply-To` 连通分量，读取 `Inbox` 邮件触发 `get_thread` 时整条抛出 `PERM_001 (THREAD_RESTRICTED)`。
   - **实验 D（`type 16` 日志块隔离与未压缩删除边界，`test_06`）**：分离 `kind=16` 辅助日志流（不计入损坏块），并复现单块未压缩删除边界。

### 问题 3：读取范围与格式兼容（布局漂移、正文/附件、实机验收标准）

1. **已识别的版本布局漂移与残缺风险**：
   - 本机实测已出现 `0x49/0x1A12`、`0x16A/0x31E` 等与公开文档 `0x19D0`、`0x318` 不同的版本；若客户端月度升级改变 `0xC9` 为 `0x610`（实测 `0x610` 上不再直接位于 `+908` 给出 `view_key`）或改变 `0xCA`/`0x4F` 固定区大小，任何未知 `tag` 都必须触发 Fail-Closed 拒绝而非静默错位读取。
   - **无 `0x4F` 指向的早期会话邮件（Codex 的 408 封）**：我们确认它们可通过 `0xC9` (`+908`) + `0xCA` 恢复目录与正文、收件人、附件，但需要注意：**目前公开逆向与探针尚未在 `0xC9` 自身固定区标定独立的 `Subject`/`Sender`/`IsRead` 偏移**，因此在没有 `0x4F` 指向该邮件时，检索早期邮件依赖 `0xCA` 正文或同线程已授权最新邮件的主题上下文。
   - **正文三层与附件状态**：仅当用户打开或预取过的邮件拥有 `inline_html` 或外置 `~/Files/S0/<n>/EFMData/<id>.dat`（原型通过严格防穿越 `realpath` 校验 + gzip 解压，已在 `test_08` 验证中文与屏蔽越权符号链接）；未点开的大量历史邮件仅存 ~255 字符 UTF-16LE `preview`，在 `require_full_body=True` 时必须报错 `PARTIALLY_DOWNLOADED`；未点击下载的附件 `downloadStatus != 2` 磁盘无文件。
   - **无完整 MIME 与无完整 `References`**：原生 `export_eml` 与自动 `.eml` 备份无法通过 `HxStore.hxd` 实现。
2. **本机 FDA 授权终端实机验收实验设计（供用户按需复验）**：
   因为当前执行环境未授予宿主完全磁盘访问权限（严格遵守安全规范不绕过 TCC），建议用户在已授予终端 FDA 的本机环境下，针对已知测试邮箱（记为 `HXD_TARGET_EMAIL`）按如下对照表完成实机核验：
   ```sh
   HXD_TARGET_EMAIL="your-test@company.com" python3 -B scripts/research/hxstore_prototype.py --audit-json \
     "$HOME/Library/Group Containers/UBF8T346G9.Office/Outlook/Outlook 15 Profiles/Main Profile/HxStore.hxd"
   ```
   **实机验收统计指标与准入红线（全部通过审计 JSON 脱敏输出，零敏感文本）**：
   - `identity_and_views.target_account_binding_status == "verified_unique"` 且 `target_account_roots_count == 1`（否则直接一票否决）；
   - `objects.unknown_relevant_layouts` 为空（特别是 `0x49`, `0x4A`, `0x4D`, `0x4F`, `0xC9`, `0xCA` 不得出现未覆盖布局）；
   - `messages_and_coverage.body_preview_only / message_headers_0xc9` 比例、以及 `attachments_partial_layout`（本机已知存在 `0x31E`）是否阻塞附件导出；
   - 在客户端执行「移入未授权目录」「彻底删除后等待 15 分钟」「退出 Outlook 断网重扫」三步后重新执行命令，记录 `historical_location_conflicts`、压缩前残留时长与离线读取一致性，**若出现任何 1 例越权命中则阻断接入**。

### 问题 4：工程取舍与路线横向对比

| 评估维度 | 方案一：`HxStore.hxd` 直读原型 | macOS 27.2 `AppIntents` | 经典版 Outlook JXA（现有本地模式） | 现有联网 EWS（`ews-javascript-api`） | **EWS 增量同步 + `node:sqlite` FTS5（推荐长期主线）** | 已有 EML 归档检索 |
|---|---|---|---|---|---|---|
| **用户是否能用新版 Outlook** | 是 | 是 | 否（需切换回经典版，官方支持至 2029-10-09） | **是**（与客户端完全解耦） | **是**（与客户端完全解耦） | 是（仅限历史备份） |
| **系统权限门槛** | **高危：需宿主开 FDA** | 需 Shortcuts/私有 Entitlement | 低：常规 Apple Events 自动化 | **无需系统隐私权限** | **无需系统隐私权限** | 低（仅限备份目录） |
| **账号/嵌套目录 ACL 可靠性** | 中等（布局漂移/多根重建/未压缩残留需 Fail-Closed） | **不可行**（`MailboxEntity` 无 `parent` 字段） | 高（实时遍历唯一账号目录树） | **极高**（服务端权威 `FolderId`） | **极高**（`SyncFolderHierarchy` 权威同步） | 低（无实时目录与撤权） |
| **删除/移动实时一致性** | 差（无 tombstone，依赖压缩时机） | 高（走客户端运行时） | 高 | **实时权威** | **高**（`SyncFolderItems` 精确下发 `Delete`/`Update` 水位） | 差（静态快照） |
| **正文/附件/完整 MIME** | 仅已缓存部分，**无原始 MIME** | 无 HTML、无 MIME、无建目录 | 完整（依赖本地已同步） | **完整按需获取** | **高**（元数据+正文全量本地索引，按需拉取大附件/MIME） | 完整（仅已归档部分） |
| **草稿/回复/转发/整理写入** | **完全不支持（0/8）** | 强制 `openAppWhenRun` 弹窗 | 全部支持（8/8） | **全部支持（8/8）** | **全部支持（8/8，写操作直走 EWS）** | 不支持 |
| **维护成本与版本稳定性** | 极高（微软月更 `HxCore` 布局） | 中（受苹果系统与助手协议限制） | 中（仅维护存量至 2029） | **低（标准 EWS 协议稳定）** | **低（标准 EWS + Node 24 原生 `node:sqlite`，零第三方原生依赖）** | 低 |

---

## 四、Mail Assistant 16 个工具 + 自动备份逐项可行性矩阵

基于 [src/tools/index.js](../src/tools/index.js) 注册的全部 16 个 `exchange_*` 工具及 [src/backup/engine.js](../src/backup/engine.js)：

| 工具 / 模块 | 经典版 Outlook (JXA) | 新版 `HxStore.hxd` 原型 | 新版 `AppIntents` | **EWS 增量同步 + `node:sqlite` FTS5** | 新版 `HxStore` 缺失或限制详情 |
|---|---|---|---|---|---|
| `exchange_list_folders` | ✅ 完整 | ⚠️ **受限可用** | ❌ 缺 `parent` 无法建树 | ✅ 完整 | 需剔除 `0x7a` 虚拟视图；多套重建根时须拒访；需 FDA。 |
| `exchange_search_emails` | ✅ 完整 | ⚠️ **受限可用** | ⚠️ 受限于预装快捷指令且无目录 ACL | ✅ **毫秒级本地检索** | 未点击邮件无正文可搜（仅 255 字预览）；严控历史副本残留。 |
| `exchange_list_recent_emails` | ✅ 完整 | ⚠️ **受限可用** | ❌ 无通用列表查询与目录过滤 | ✅ 完整 | 受客户端本地同步窗口与未压缩删除延迟制约。 |
| `exchange_read_email` | ✅ 完整 | ⚠️ **有损/降级** | ⚠️ 缺 HTML/Headers/MIME | ✅ 完整 | 仅预览邮件缺全文（`PARTIALLY_DOWNLOADED`）；408 类无 `0x4F` 早期邮件缺独立主题/已读偏移。 |
| `exchange_get_thread` | ✅ 完整 | ⚠️ **有损可用** | ❌ 缺 `Message-ID`/`In-Reply-To` | ✅ 完整 | 缺完整 `References` 传输头，且跨目录命中未授权目录即整条拒绝。 |
| `exchange_download_attachment` | ✅ 完整 | ❌ **极度残缺/阻塞** | ❌ 无下载能力 | ✅ 完整 | `0x16A/0x31E` 新布局未完全标定；未在 UI 点开预览的附件磁盘无文件。 |
| `exchange_save_email` (`.eml`) | ✅ 完整 | ❌ **完全不可用** | ❌ 无 MIME | ✅ 完整 | `HxStore.hxd` 本地根本不保存原始 RFC 5322 MIME。 |
| 自动/定时 `.eml` 备份引擎 | ✅ 完整 | ❌ **完全不可用** | ❌ 无 MIME | ✅ 完整 | 依赖原始 MIME 与稳定权限水位。 |
| `exchange_create_folder` | ✅ 完整 | ❌ **不可用（只读）** | ❌ 无对应 Intent | ✅ 完整 | 严禁外部写入 `HxStore.hxd` 私有二进制文件。 |
| `exchange_save_draft` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 弹窗抢焦点 + 无认证 | ✅ 完整 | — |
| `exchange_reply_draft` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 弹窗抢焦点 | ✅ 完整 | — |
| `exchange_forward_draft` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 弹窗抢焦点 | ✅ 完整 | — |
| `exchange_update_draft` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 私有协议限制 | ✅ 完整 | — |
| `exchange_delete_draft` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 私有协议限制 | ✅ 完整 | — |
| `exchange_move_email` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 无子目录定位 | ✅ 完整 | — |
| `exchange_mark_email` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 仅基础已读/旗标 | ✅ 完整 | — |
| `exchange_delete_email` | ✅ 完整 | ❌ **不可用（只读）** | ⚠️ 不可控/未区分软删除 | ✅ 完整 | — |

---

## 五、分阶段工程落地建议与复验命令

### 阶段 A：低风险立即可做改进（不改变数据源，先消除用户困惑）
- 当本地 Outlook 模式返回 `UNSUPPORTED_NEW_OUTLOOK`（`-1708` / 无苹果事件响应）时，在设置页与错误提示中明确告知：
  1. 新版 Outlook for Mac 已移除通用 AppleScript/JXA 接口且不提供目录树级 `AppIntents`；
  2. 若连接自建 Exchange Server SE，微软官方支持继续使用**经典版 Outlook（关闭右上角“新版 Outlook”开关）至 2029-10-09**，或直接在 Mail Assistant 设置中切换为**联网 Exchange (EWS)** 模式，桌面端可继续自由使用新版 Outlook。

### 阶段 B：推荐长期主线——EWS 增量同步 + Node 24 原生 `node:sqlite` (`FTS5 trigram`)
在本机宿主环境（**Node `v24.21.0`**）中，我们已实测确认 `import('node:sqlite').DatabaseSync` 原生可用且内建支持 **`FTS5` + `trigram` 中文子串全文检索引擎**（无需任何 C++ 编译插件，不影响现有 `npm run pack:release` 跨平台分发）：
1. 利用 `ews-javascript-api@0.15.3` 已包含的 `SyncFolderHierarchy` 与 `SyncFolderItems`（已核对声明位于 `ExchangeWebService.d.ts`）按授权白名单目录增量同步邮件头、正文与附件元数据；
2. 服务端每次同步下发权威的 `Create` / `Update` / `Delete` / `ReadFlagChange` 水位（`SyncState`），彻底根除 `HxStore.hxd` 无 tombstone 删不干净及目录移出越权残留问题；
3. 将增量元数据与正文写入插件隔离目录下的加密/0600 权限 SQLite 库 + `FTS5 trigram` 虚表，实现与本地客户端缓存媲美的**毫秒级离线中文全文搜索**；
4. 所有写操作（8 个草稿/移动/标记/可恢复删除工具）及 `.eml` 无损导出直连 EWS 执行并同步刷新本地水位，在用户桌面完全使用新版 Outlook 的同时保留 Mail Assistant 100% 完整功能与严格隐私边界。

### 阶段 C：若仍需对本机真实 `HxStore.hxd` 采样做只读结构复验
在具备完全磁盘访问权限（FDA）的终端，可运行零隐私泄露的只读审计命令：
```sh
HXD_TARGET_EMAIL="user@company.com" python3 -B scripts/research/hxstore_prototype.py --audit-json \
  "$HOME/Library/Group Containers/UBF8T346G9.Office/Outlook/Outlook 15 Profiles/Main Profile/HxStore.hxd"
```

---

## 六、本阶段仓库自测与回归验证记录

1. **Python 研究探针与只读原型全量单元测试（26 项）**：
   ```sh
   python3 -B -m unittest discover -s scripts/research -v
   ```
   - 既有 12 项（`test_hxstore_stats.py`）+ 新增 14 项（`test_hxstore_prototype.py`）：**26 / 26 全部通过**（验证了 `0x4F` vs `0xC9`、虚拟 `To Me` 剔除、`0x19D0`/`0x1A12` 双槽 SMTP 绑定、多根Fail-Closed、授权↔未授权移动残留阻断、`strict_historical_acl`、跨目录会话整条撤权、`EFMData` gzip 中文读取与目录穿越防护、零 PII 审计 JSON 输出，以及 Apple `libcompression` 与纯 Python LZ4 解码一致性）。
2. **项目 Node 全量测试套件与 `src/` 零改动验证**：
   - 执行 `npm test` 并检查 `git status --short`，确保生产源码、打包配置和现有 158+ 项单测完全不受影响。
