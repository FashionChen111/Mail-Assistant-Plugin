# 新版 Outlook for Mac 本地邮件读取调研

**供 Gemini 技术评审 · 2026-12-14 · Mail Assistant 3.0.0 · 代码基线 `e0f42ce`**

## 结论

新版 Outlook for Mac 的 `HxStore.hxd` 可以直接只读解析。本机在 Outlook 同步完成后识别到 **2,224 个不同的邮件详情键**，并通过详情对象内的文件夹引用，为每个键找到一个候选文件夹。其中 **408 个**详情缺少常规邮件头引用，使用详情字段获得了候选目录。

**方案一适合继续做只读检索原型。** 正式接入前，仍需用已知邮件核实目标 Exchange 邮箱身份、当前目录、移动及删除后的状态，并验证文件夹权限隔离。正文、附件和 MIME 完整性也需要独立验收。

## 1. 项目背景与路线比较

Mail Assistant 当前有两种来源。联网模式通过 EWS + NTLM 连接自建 Exchange Server Subscription Edition。本地模式通过 macOS `osascript` 运行 JXA，依赖经典 Outlook 提供的 Apple Events 模型。新版 Outlook 的 AppleScript 路线图项目 88537 在第三方归档中标为取消。换用 Swift 或 ScriptingBridge 仍依赖 Outlook 提供对应的 Apple Events。自建 Exchange 与 Exchange Online 的 EWS 生命周期应分别看待。 [路线图归档](https://serv365.ai/roadmap/88537) · [Apple ScriptingBridge](https://developer.apple.com/documentation/scriptingbridge/sbapplication) · [微软经典 Outlook 生命周期](https://support.microsoft.com/en-us/outlook/end-of-support-for-legacy-outlook-for-mac) · [微软 Exchange 团队说明](https://techcommunity.microsoft.com/blog/Exchange/impact-of-exchange-online-ews-deprecation-on-hybrid-rich-coexistence-and-cross-o/4561161)

| 路线 | 适用条件 |
|---|---|
| **方案一，新版 Outlook 缓存** | 由 Outlook 负责账号和同步。插件可读取现有本地数据。格式、状态和权限需要分版本验证 |
| Thunderbird 扩展 | 用户能够额外配置邮箱客户端。公开接口支持账号、目录、原文和附件操作。自建 EWS 的离线行为待实测 |
| Apple Mail 自动化 | 可复用部分 macOS 自动化基础设施。目标自建 Exchange SE 的登录和同步能力待验证 |
| EWS 增量同步与本地索引 | 插件可以直接认证和联网同步。可利用现有 EWS 适配器构建离线索引 |
| EML 归档检索 | 适合已有备份的历史分析。归档记录的当前位置和账号授权需要独立建立 |
| Office.js 与界面自动化 | 适合用户触发的 Outlook 内操作或交互验证。跨目录后台读取与权限一致性需要另外评估 |

备选路线的接口参考。 [Thunderbird Exchange 支持](https://support.mozilla.org/en-US/kb/thunderbird-and-exchange) · [Apple 企业 Exchange 部署](https://support.apple.com/guide/deployment/integrate-with-microsoft-exchange-dep158966b23/web) · [EWS 同步机制](https://learn.microsoft.com/en-us/exchange/client-developer/exchange-web-services/mailbox-synchronization-and-ews-in-exchange) · [Outlook for Mac 加载项](https://learn.microsoft.com/en-us/office/dev/add-ins/outlook/compare-outlook-add-in-support-in-outlook-for-mac)

## 2. 同步前后实测

测试环境为 macOS 27.2.1、Outlook 16.115.3，运行在新版模式。一个本地 Outlook 配置中同时发现 `HxStore.hxd` 与经典 `Outlook.sqlite`。同步完成由用户确认。同步后数字取自 2026-12-14 16:50（UTC+8）的稳定扫描。前后沿用同一套原始邮件头关联条件。

| 指标 | 同步前 | 同步后 |
|---|---:|---:|
| HxStore 文件大小 | 28.13 MiB | 32.31 MiB |
| 校验并解压成功的数据块 | 5,686 / 5,726 | 6,839 / 6,858 |
| 去重后的常规邮件头键 | 1,337 | 2,032 |
| 邮件头关联到目录链与详情 | 1,162 / 1,337 | 2,032 / 2,032 |
| 缺少目录引用的邮件头键 | 174 | 0 |
| 详情键 | 1,266 | 2,224 |
| 正文对象键 | 1,191 | 2,224 |
| 通过旧方法的单一位置、目录名称字段边界及账号根筛选 | 821 / 1,266（64.85%） | 1,752 / 2,224（78.78%） |
| 对应多个头部目录候选的详情键 | 27 | 64 |
| 经典 SQLite 的 `Mail` 表行数 | 8,260 | 8,264 |

同步后增加 958 个详情键（75.67%），结构扫描耗时约 0.16 秒。早期只保留汇总，适合比较快照数量。单条记录的变化、缓存相对服务器的覆盖率和同步策略的具体作用仍需对照实验。

可关联常规头部的收信时间覆盖 2025 年 4 月至 2026 年 12 月（UTC），经典 SQLite 行的收信时间范围为 2024 至 2026 年。两套缓存的账号、目录和历史版本范围尚未对齐。覆盖率需要按同一邮箱、同一批目录及同一批已知邮件测量。

## 3. 关键结构与证据

| 对象或字段 | 实测与推断 |
|---|---|
| 常规邮件头 | `0x4f` 对象的 +292 指向详情键，+532 和 +552 给出应彼此一致的文件夹引用 |
| 详情目录引用 | 本机 `0xc9/0x60f` 的 +908 是观察到的 64 位文件夹引用。它与同一解压块内、同 ID 的 `0xc7` 消息框架 +1156 指向同一个序列化字段 |
| 交叉验证 | `0xc7` 与详情对象有 2,260 处同键对应。独立交叉核对使用常规邮件头。已有头部关联的 1,816 个详情，详情字段均落在其头部目录候选集合内。其余 408 个也都给出一个目录候选 |
| 目录根与账号 | 本机 `0x4a/0x6ca` 目录根的 +88 与 `0x49` 账号键重合。同步后识别到 2 个账号键和 2 个根键，2,224 个候选均落到其中一个根。根和真实 SMTP 身份的关系尚未核实 |
| A、B 索引 | 64 个多位置详情中，有 50 个的至少两个位置位于两侧索引都直接引用的数据块。408 个无常规头部引用的详情，也各有至少一份带目录引用的记录位于两侧都引用的块。索引可用于结构统计，移动与删除状态需要单独核验 |
| 正文及附件 | 同步后有 2,224 个正文对象键，408 个无常规头部引用的详情均有同键正文对象。4,222 个附件对象键中，4,218 个有一致的候选详情引用。正文对象可能为空或引用外部文件，附件是否已下载和 MIME 完整性仍待验证 |

当前探针校验数据块和原始 LZ4 解压长度，要求同一详情的已识别副本目录引用一致，并检查目录链、名称字段边界和根对象的账号引用。目录字段统计限于本机验证过的 `0x60f`。扫描结果是结构候选记录。

公开实现的主要参考。 [HxStore 容器格式](https://github.com/securized/hxstore-reverse-engineering/blob/main/SPEC.md) · [m365crawl 邮件对象、目录树及布局差异](https://github.com/ourostack/m365crawl/blob/main/docs/outlook-store.md#mail) · [outlookcache 的目录引用、移动实验和索引研究](https://github.com/stn1slv/outlookcache/blob/main/docs/STORAGE.md) · [hxstore-decode 的目录映射实现](https://github.com/mitchell-johnson/hxstore-decode/blob/main/src/hxdecode/folder.py)

## 4. 请 Gemini 评审的问题

1. **账号和目录的权威绑定。** 评估从目录根映射到真实 SMTP 地址或稳定邮箱标识的方法。考虑多账号、代理发送、别名、同名子目录和 Outlook 重建目录树的情况。说明需要哪些独立证据。
2. **当前状态与历史副本。** 评估如何区分实际邮件位置、同步期间的旧副本及虚拟目录。请解释版本戳、A/B 索引及同键目录字段各自能提供的证据，并设计从授权目录移到未授权目录、软删除、恢复和撤权的受控实验。
3. **读取范围与格式兼容。** 请设计以同一邮箱和目录作基准的覆盖率实验，检查 `0x60f` 与其他版本布局、历史邮件、中文正文、已下载与未下载附件、完整 MIME，以及退出 Outlook 后的离线读取。分别报告命中、缺失、错误归属及越权命中。
4. **工程取舍。** 给出对只读原型和正式接入的分阶段判断。如果缓存无法提供可靠的权限边界，请比较继续使用现有 EWS、本地 EWS 索引或只查 EML 归档所需的改动及适用场景。

项目现有安全约束包括 `@mail` 激活、紧急锁定、账号与目录白名单隔离。候选账号或目录无法可靠确认时，应拒绝返回相关记录及其汇总。正式邮件写入沿用项目的仅草稿及可恢复删除边界。HxStore 原型的范围为只读。

## 5. 复验资料

本次读取仅在本机进行，向外提供的内容是汇总数字、对象类型、字段偏移和公开资料。既有验证包含 12 项探针合成测试及 1 项项目目录权限测试，均已通过。真实邮件内容、地址、目录名、原始标识和缓存文件未用于交接。

同一仓库内可选源文件为 `scripts/research/hxstore_stats.py`、`scripts/research/test_hxstore_stats.py` 和 `docs/2026-12-14-hxstore-feasibility.zh-CN.md`。探针依赖 Python 3 和 macOS 自带的 libcompression，实机运行时显式指定本地授权的缓存文件。

```sh
python3 -B -m unittest discover -s scripts/research -v
node --test --test-name-pattern 'buildValidatedOutlookFolderTree' tests/unit/outlook-core.test.js
```
