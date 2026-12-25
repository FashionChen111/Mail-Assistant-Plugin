export const RELEASE_NOTES = Object.freeze([
  {
    version: '4.0.0',
    date: '2026-12-25',
    title: {
      zh: 'V4.0.0 适配 DSH 0.3.0-rc.4',
      en: 'V4.0.0 for DSH 0.3.0-rc.4',
    },
    highlights: {
      zh: [
        '开发基线升级到 DSH 0.3.0-rc.4，兼容范围为 >=0.3.0-rc.4 <0.4.0。仍在使用 DSH 0.2.x 的用户请先升级宿主。',
        '适配新版工具注册接口。只有在当前会话中使用 @mail 激活后，助手才能查看和调用 16 个邮件工具。',
        '设置、历史记录、备份和更新等 Web 接口仅允许已通过宿主认证的所有者访问。',
      ],
      en: [
        'The development baseline is now DSH 0.3.0-rc.4. Supported versions are >=0.3.0-rc.4 <0.4.0. Upgrade DSH first if you use 0.2.x.',
        'All 16 mail tools use the new registry and remain hidden and unavailable until you use @mail in the current session.',
        'Only the authenticated host owner can access the web endpoints for settings, history, backups, updates, and other mail operations.',
      ],
    },
  },
  {
    version: '3.1.0',
    date: '2026-12-15',
    title: {
      zh: 'V3.1.0：本地索引（Preview）、新 Outlook 只读来源与目录层级修复',
      en: 'V3.1.0: Local Index (Preview), New Outlook Read-Only Source, and Folder Hierarchy Fixes',
    },
    highlights: {
      zh: [
        '新增「本地索引（Preview）」可选开关（默认关闭）：联网 Exchange (EWS) 来源下通过增量同步将已授权目录的邮件头、正文与附件元数据写入本机 node:sqlite（FTS5 trigram）索引，无需联网即可快速检索；查询与线程重建时继续实时校验白/黑名单与紧急锁定。',
        '「邮箱读取来源」新增「新 Outlook（只读，macOS）」，原「本地 Outlook」明确标注为「旧版 Outlook（经典版，macOS）」；新 Outlook 仅只读访问本机 HxStore.hxd 缓存，不连接 EWS、不读取 EWS 密码，写操作、附件下载与本地 .eml 备份均明确拒绝。',
        '修复新 Outlook 文件夹缺失与层级拍平：正确排除虚拟视图，并通过 HxView.ParentView 的 GUID 引用与 MailAccountData.RootView 还原真实目录树，设置页与工具按完整 / 路径逐级缩进显示。',
        '旧版与新版 Outlook 的「读取文件夹」操作会写入 Agent 操作历史；README（中/英文）新增工具与读取来源支持范围表格，逐项说明 16 个工具及本地 .eml 备份在各来源下的可用性。',
      ],
      en: [
        'Added an opt-in Local Index (Preview) toggle (off by default): for Network Exchange (EWS), incrementally syncs authorized folder headers, bodies, and attachment metadata into a local node:sqlite (FTS5 trigram) index for fast search; queries and thread reconstruction re-verify live whitelist/blacklist ACLs and Emergency Lock.',
        'Added a New Outlook (Read-only, macOS) mail source and relabeled the former Local Outlook as Old Outlook — Classic (macOS); New Outlook only reads the local HxStore.hxd cache, never touches EWS or EWS credentials, and rejects writes, attachment downloads, and local .eml backup.',
        'Fixed missing New Outlook folders and flattened hierarchy by filtering virtual views and resolving the real folder tree via HxView.ParentView GUID references and MailAccountData.RootView, so Settings and tools render nested / paths indented by level.',
        'Folder reads in both Old and New Outlook are recorded in Agent Activity History; both READMEs now include a Tool & Mail Source Support Matrix covering all 16 tools plus local .eml backup.',
      ],
    },
  },
  {
    version: '3.1.0-preview.4',
    date: '2026-12-15',
    title: {
      zh: 'Preview V3.1.4：修复新 Outlook 目录缺失与层级显示异常',
      en: 'V3.1 Preview.4: Fix Missing Folders and Flat Hierarchy in New Outlook Cache',
    },
    highlights: {
      zh: [
        '修复新 Outlook 本地来源中部分真实目录被误判为虚拟视图而缺失的问题：仅当视图内全部会话头都指向其他物理目录、且该视图没有子目录时才视为虚拟视图，真实目录即使含已移动邮件的陈旧会话头也会保留。',
        '目录列表现由本地缓存直接返回父目录 ID 与根级标记，设置页与工具按完整 '/' 路径正确缩进展示各级目录结构，不再因父目录缺失而把子目录平铺到根级。',
        '本地索引（Preview）仍仅适用于联网 Exchange (EWS) 来源。',
      ],
      en: [
        'Fixed real New Outlook folders being misclassified as virtual views and disappearing: a 0x7a view is now treated as virtual only when every conversation header points to another physical folder and it has no child folders, preserving real folders that contain stale headers for moved messages.',
        'Folder listing now carries explicit parent folder IDs and root-child flags from the local cache, so Settings and tools render nested folder paths with proper hierarchy instead of flattening children to root when a parent was absent.',
        'Local Index (Preview) remains EWS-only.',
      ],
    },
  },
  {
    version: '3.1.0-preview.3',
    date: '2026-12-15',
    title: {
      zh: 'Preview V3.1.3：精简新 Outlook 说明、本地文件夹读取写入操作历史、补充来源支持表',
      en: 'V3.1 Preview.3: Simpler New Outlook Notice, Local Folder Reads in Activity History, Source Support Matrix',
    },
    highlights: {
      zh: [
        '精简「新 Outlook（只读，macOS）」说明：仅用通俗语言列出当前来源可以做什么、不可以做什么，不再展示专业化的工具名列表；旧版/新版 Outlook 区分说明同步缩短。',
        '旧版与新版 Outlook 的「读取文件夹」操作现会写入「Agent 操作历史」；读取标签页打开时每 3 秒自动刷新，Agent 读取操作无需手动刷新即可看到。',
        'README（中/英文）新增「工具与读取来源支持范围」表格，逐项列明 16 个工具与本地 .eml 备份在联网 EWS、旧版 Outlook、新 Outlook 只读来源下的可用性。',
        '本地索引（Preview）仍仅适用于联网 Exchange (EWS) 来源。',
      ],
      en: [
        'Simplified the New Outlook (Read-only, macOS) notice to plain-language can-do / cannot-do bullets instead of listing specialized tool names; shortened the Old vs New Outlook guide.',
        'Loading folders from Old or New Outlook is now recorded in Agent Activity History, and the History tab auto-refreshes every 3 seconds while open so Agent reads appear without manual refresh.',
        'Added a Tool & Mail Source Support Matrix to both READMEs mapping all 16 tools plus local .eml backup across Network EWS, Old Outlook, and New Outlook read-only.',
        'Local Index (Preview) remains EWS-only.',
      ],
    },
  },
  {
    version: '3.1.0-preview.2',
    date: '2026-12-15',
    title: {
      zh: 'Preview V3.1.2：拆分旧版 / 新版 Outlook 本地来源，新 Outlook 只读且不连 EWS',
      en: 'V3.1 Preview.2: Split Old vs New Outlook Sources; New Outlook Stays Local Read-Only',
    },
    highlights: {
      zh: [
        '「邮箱读取来源」新增「新 Outlook（只读，macOS）」选项，并在 UI 中提供旧版与新版 Outlook 的区分判断说明；原「本地 Outlook」明确标注为「旧版 Outlook（经典版，macOS）」，仍通过 macOS 自动化读写草稿等全部 16 个工具。',
        '新 Outlook 模式只读取本机 HxStore.hxd 本地缓存，绝不连接 EWS、不读取 EWS 地址/密码，也不会静默回退到联网模式；设置页明确列出该模式下不可用的工具（11 个写入/导出/附件下载工具）。',
        '新 Outlook 模式严格只读：仅 exchange_list_folders / exchange_search_emails / exchange_read_email / exchange_list_recent_emails / exchange_get_thread 可用；其余工具与 mark_as_read、本地 .eml 备份会明确返回只读不可用错误。',
        '新 Outlook 本地缓存读取需授予宿主应用完全磁盘访问权限（FDA），且受缓存完整性限制：未打开邮件可能只有摘要预览、附件仅元数据、无原始 MIME；目录 ACL 与跨目录线程整条拒绝策略继续生效。',
        '原有「本地索引（Preview）」仍仅适用于联网 Exchange (EWS) 来源，新 Outlook 与旧版 Outlook 均不会启用本地索引或访问 EWS 网络。',
      ],
      en: [
        'Added a New Outlook (Read-only, macOS) option under Mail Source, with in-UI guidance on telling Old vs New Outlook apart; the former Local Outlook is now explicitly labeled Old Outlook — Classic (macOS) and keeps all 16 tools via macOS Automation.',
        'New Outlook mode only reads the local HxStore.hxd cache: it never connects to EWS, never reads EWS URL/password, and never silently falls back to network mode; Settings lists the 11 unavailable write/export/attachment-download tools.',
        'New Outlook mode is strictly read-only: only exchange_list_folders / exchange_search_emails / exchange_read_email / exchange_list_recent_emails / exchange_get_thread work; all other tools, mark_as_read, and local .eml backup return explicit read-only unsupported errors.',
        'Reading the New Outlook cache requires Full Disk Access for the host app and inherits cache limits (unopened messages may have preview only, metadata-only attachments, no raw MIME); folder ACLs and all-or-nothing thread rejection remain enforced.',
        'The existing Local Index (Preview) remains EWS-only; neither New Outlook nor Old Outlook enables it or touches EWS networking.',
      ],
    },
  },
  {
    version: '3.1.0-preview.1',
    date: '2026-12-15',
    title: {
      zh: 'Preview V3.1：新增本地索引（EWS 增量同步 + SQLite FTS5 离线检索）',
      en: 'V3.1 Preview: Local Index (EWS Incremental Sync + SQLite FTS5 Offline Search)',
    },
    highlights: {
      zh: [
        '新增「本地索引（Preview）」可选开关（默认关闭）：联网 Exchange (EWS) 来源下，通过 SyncFolderHierarchy / SyncFolderItems 将已授权目录的邮件头、正文与附件元数据增量同步至本机 node:sqlite（FTS5 trigram）索引，不增加任何第三方运行时依赖。',
        '启用并完成首次同步后，exchange_list_folders / exchange_search_emails / exchange_list_recent_emails / exchange_read_email / exchange_get_thread 优先由本地索引提供离线毫秒级中文检索（短于 3 字符关键词自动回退 LIKE 匹配）；未同步或索引不可用时透明回退实时 EWS。',
        '全部写操作（草稿、移动、标记、可恢复删除、新建目录）仍直连 EWS，成功后自动触发后台增量刷新；本地索引库按 EWS 账号哈希隔离存储于插件数据目录（目录 0700 / 文件 0600）。',
        '读取与线程重建在查询时实时校验当前白/黑名单与紧急锁定；跨目录会话包含任一受限邮件时整条拒绝（PERM_001），撤权或收紧权限后已索引内容在下次同步时清除。',
      ],
      en: [
        'Added an opt-in Local Index (Preview) toggle (off by default): for Network Exchange (EWS), incrementally syncs authorized folders headers, bodies, and attachment metadata via SyncFolderHierarchy / SyncFolderItems into a local node:sqlite (FTS5 trigram) index with zero third-party runtime dependencies.',
        'Once enabled and initially synced, exchange_list_folders / exchange_search_emails / exchange_list_recent_emails / exchange_read_email / exchange_get_thread prefer the local index for fast offline Chinese search (keywords shorter than 3 characters fall back to parameterized LIKE); unsynced or unavailable indexes transparently fall back to live EWS.',
        'All write operations (drafts, moves, flags, recoverable delete, folder creation) remain direct EWS calls and trigger a background incremental refresh on success; per-account index databases live in the plugin data directory (0700 directory / 0600 files).',
        'Queries and thread reconstruction re-verify live whitelist/blacklist ACLs and Emergency Lock; any thread containing a restricted-folder member is rejected as a whole (PERM_001), and revoked folders are pruned on the next sync.',
      ],
    },
  },
  {
    version: '3.0.0',
    date: '2026-12-14',
    title: {
      zh: '正式版 V3.0：支持联网 EWS 与本地 macOS Outlook 双来源',
      en: 'V3.0 Stable: Network EWS and Local macOS Outlook Dual Sources',
    },
    highlights: {
      zh: [
        '新增「本地 Outlook (macOS)」读取来源：通过本机正在运行的 Microsoft Outlook for Mac 读取已同步的目录与邮件，无需 EWS 地址与密码，并可与联网 Exchange (EWS) 互斥切换。',
        '目录权限按来源与邮箱账号分别记忆；首次切换来源或更换账号默认为空白名单（拒绝所有目录），需先加载并显式授权后才可访问，全局紧急锁定跨来源即时生效。',
        '本地 Outlook 模式下创建或修改草稿需授权「草稿箱」目录；仍严格仅保存草稿、不发送、不永久删除。',
        '修正加载文件夹成功后的提示顺序：先在下方「文件夹权限控制」勾选目录，再点击上方「保存」。',
      ],
      en: [
        'Added the Local Outlook (macOS) mail source: reads synced folders and emails through the locally running Microsoft Outlook for Mac, with no EWS URL or password, and switches mutually exclusively with Network Exchange (EWS).',
        'Folder permissions are remembered per source and mailbox account; a first-time switch or account change defaults to an empty whitelist (all folders blocked) until folders are loaded and explicitly authorized. The global Emergency Lock applies instantly across sources.',
        'In Local Outlook mode, creating or editing drafts requires authorizing the Drafts folder; the plugin remains strictly draft-only with no sending and no permanent deletion.',
        'Fixed the hint shown after loading folders: select folders in Folder Access Policy below first, then click Save above.',
      ],
    },
  },
  {
    version: '2.3.1',
    date: '2026-12-13',
    title: {
      zh: '新增独立「备份历史」标签页与备份运行历史日志',
      en: 'Dedicated Backup History Tab & Rolling Backup Run Log',
    },
    highlights: {
      zh: [
        '新增独立第 3 个「备份历史」标签页：风格与「Agent 操作历史」一致，提供总备份次数/累计保存封数/累计体积/异常次数统计卡片、全部/手动/定时/成功/部分失败/失败或中止筛选芯片、关键词搜索、分页加载及二次确认清空。',
        '新增独立滚动存储 backup-history.jsonl（0600 权限，最多保留 200 条）：完整记录每次手动/定时备份的触发方式、时间范围、目录路径、扫描目录数、新增/跳过/失败封数、总大小、耗时与可展开查看的逐封失败明细；自动兼容合并历史 audit.jsonl 中的旧备份记录。',
        '支持在配置页「本地备份」卡片内一键跳转「查看历史」，备份运行完成时自动静默刷新历史列表；清空备份历史仅隐藏列表记录，绝不删除本地 .eml 备份文件、audit.jsonl 或定时调度槽位。',
        '将 local_backup 运行记录彻底隔离在「备份历史」中，不再混入「Agent 操作历史」，并将紧急锁定/目录权限拒绝（PERM_001）准确标识为「已拦截」。',
      ],
      en: [
        'Added a dedicated 3rd "Backup History" tab matching the Agent Activity History layout—complete with KPI cards (total runs, saved emails, total size, issues), 6 filter chips (All / Manual / Scheduled / Success / Partial / Failed & Stopped), keyword search, Load More pagination, and 2-step non-destructive Clear.',
        'Added rolling local storage backup-history.jsonl (0600 permissions, up to 200 runs) recording trigger, range, backup directory, folders scanned, saved/skipped/failed counts, total bytes, elapsed duration, and expandable per-item failure details, seamlessly merging legacy local_backup entries from audit.jsonl.',
        'Added a quick "View History" shortcut in the Local Backup card and automatic silent refresh when an active backup finishes; clearing Backup History never deletes local .eml files, audit.jsonl, or scheduled run slots.',
        'Excluded local_backup audit rows from Agent Activity History for clean separation, and classified PERM_001 emergency-lock/ACL revocations explicitly as "Blocked".',
      ],
    },
  },
  {
    version: '2.3.0',
    date: '2026-12-11',
    title: {
      zh: '新增邮件原件另存（.eml）与手动/定时本地留存备份',
      en: 'Original Email Export (.eml) & Manual/Scheduled Local Backup',
    },
    highlights: {
      zh: [
        '新增第 17 个通用邮箱工具 exchange_save_email：将指定邮件按完整 RFC 822 原件（.eml）原子写入本地（0600 权限，默认 50 MiB 上限），并可选通过 include_attachments 一并导出全部非内嵌附件（超限或不可导出附件自动记入 skipped_attachments）。',
        '配置页新增紧凑「本地备份」区块：直接沿用当前文件夹白/黑名单与紧急锁定，支持手动一键备份与定时增量备份（关闭 / 每 6 小时 / 每天 / 每周，错过计划窗口下次启动自动补跑）。',
        '本地备份严格采用留存型（只增不删）策略：按邮箱目录与年月归档为可拖回 Outlook 的标准 .eml 原件，支持 emailId 与 Message-ID 双键去重、缺失文件自愈与随时停止。',
        '同步完善安装排障与旧版残留清理文档，并保持零发信、禁止永久删除及零新增运行时依赖约束。',
      ],
      en: [
        'Added the 17th generic email tool, exchange_save_email, to export any permitted email as a lossless RFC 822 .eml file (atomic 0600 write, 50 MiB default cap) with optional non-inline attachment extraction via include_attachments (reporting oversized or unexportable items in skipped_attachments).',
        'Added a compact Local Backup card inside Configuration reusing the active Folder Access Policy and Emergency Lock, supporting one-click manual backup and scheduled incremental runs (off / every 6 hours / daily / weekly with missed-window startup catch-up).',
        'Local backup is strictly retention-only (append-only, never deletes local files or modifies server mail), preserves folder/YYYY-MM hierarchy as Outlook-compatible .eml files, and provides dual-key (emailId + Message-ID) deduplication, missing-file self-healing, and live stop controls.',
        'Added installation troubleshooting and residual cleanup docs while preserving draft-only, recoverable-delete-only, and zero-runtime-dependency invariants.',
      ],
    },
  },
  {
    version: '2.2.0',
    date: '2026-12-03',
    title: {
      zh: '支持 Gitee 国内镜像热更新与 MIT 开源许可证',
      en: 'Gitee Mirror Hot-Updates & MIT License',
    },
    highlights: {
      zh: [
        '新增 Gitee + GitHub 双源自动识别与同源一键热更新：从 Gitee 镜像安装的同事全程无需连接 GitHub，自动通过 Gitee 公开接口检查更新并完成同源热更新。',
        '本地 .tgz 安装用户当 GitHub 无法访问时自动回退至 Gitee 检测最新版本与升级指引。',
        '仓库正式补充 MIT 开源许可证文件（LICENSE 及 package.json license 字段）。',
      ],
      en: [
        'Added GitHub + Gitee dual-mirror auto-detection and same-origin one-click hot-updates so users installing from Gitee never require GitHub connectivity.',
        'Tarball (.tgz) installs automatically fall back to the Gitee mirror when GitHub is unreachable.',
        'Added official MIT LICENSE and package.json license metadata.',
      ],
    },
  },
  {
    version: '2.1.0',
    date: '2026-12-03',
    title: {
      zh: '支持全邮箱有权限目录统一搜索与抄送/附件筛选',
      en: 'All-Permitted-Folder Search, CC & Attachment Filters',
    },
    highlights: {
      zh: [
        'exchange_search_emails 支持省略 folder 或传入 "*" / "ALL"，类似 Outlook「全部项目」一键跨目录检索，并严格限定在设置页配置的白/黑名单与紧急锁定权限范围之内。',
        '新增按抄送人（cc）模糊筛选与仅搜含附件邮件（has_attachments）两个查询条件，可与主题、发件人、收件人、关键词及时间范围任意组合。',
        'Agent 操作历史同步展示「全部有权限目录」、抄送人及仅含附件检索标签。',
      ],
      en: [
        'exchange_search_emails now supports omitting folder (or passing "*" / "ALL") to search across all currently permitted readable folders in one call, strictly honoring your Whitelist/Blacklist policy and Emergency Lock.',
        'Added CC recipient (cc) and attachment-only (has_attachments) filters, combinable with subject, from, to, query, and date filters.',
        'Agent Activity History displays All permitted folders, CC, and Has attachments search tags.',
      ],
    },
  },
  {
    version: '2.0.0',
    date: '2026-12-03',
    title: {
      zh: '一键热更新与全新登录体验',
      en: 'One-Click Hot-Updates & Streamlined Setup',
    },
    highlights: {
      zh: [
        '新增升级后更新说明弹窗：完成版本热更新并重载后自动弹出展示更新内容，并可在顶部版本栏随时点击「更新内容」回看。',
        '支持 GitHub 市场索引与面板内一键热更新：每次检查自动穿透 CDN 缓存获取最新版本，升级前明确提示短暂退出与图标重载，配置与凭据完整保留。',
        '简化 Exchange 连接配置表单：合并为「登录账号（邮箱或域账号）」与「域（可选）」，避免误填显示姓名导致 AUTH_001 认证失败，并兼容旧配置与 Jira 本人筛选。',
        '完善中英文交互细节与测试保障：修复更新确认栏「取消」按钮本地化文案，所有发信与永久删除路径继续保持架构级零能力限制。',
      ],
      en: [
        "Post-upgrade What's New modal: automatically displays release highlights as soon as an upgraded version finishes reloading, and can be reopened anytime via the What's New button in the version bar.",
        'Live GitHub market-index check & one-click hot-updates: bypasses CDN caching on every check and clearly warns about the brief ~10–30s reload while preserving all settings and credentials.',
        'Streamlined Exchange connection form: unified into Login Account (email or AD username, not display name) plus optional Domain to prevent AUTH_001 mixups, with full backwards compatibility.',
        'Polished bilingual UX and test coverage: localized update confirmation controls while preserving all draft-only and recoverable-delete safety invariants.',
      ],
    },
  },
  {
    version: '1.6.3',
    date: '2026-12-03',
    title: {
      zh: '更新确认栏按钮文案修复',
      en: 'Update Confirmation Localization Fix',
    },
    highlights: {
      zh: [
        '修复更新确认横幅右侧按钮在中文模式下显示 cancelBtn 键名的问题，统一显示为「取消」。',
      ],
      en: [
        'Fixed the localized Cancel button label inside the update confirmation banner.',
      ],
    },
  },
  {
    version: '1.6.2',
    date: '2026-12-03',
    title: {
      zh: '精简登录配置与实时版本检查',
      en: 'Unified Login Field & Cache-Bypassing Checks',
    },
    highlights: {
      zh: [
        '移除易混淆的独立「邮箱地址」输入框，统一为「登录账号（邮箱或域账号）」与提示，防止误填显示姓名触发 AUTH_001。',
        '检查更新请求自动附加时间戳防缓存参数，绕过 CDN 5 分钟缓存延迟。',
        '升级确认与进行中状态补充提示：热更新期间页面会短暂退出且左侧入口图标短暂消失（约 10–30 秒）。',
      ],
      en: [
        'Merged Email + Username into a single Login Account (email or AD username) field with clear guidance against typing display names.',
        'Added cache-busting query parameters and no-store headers to update checks to bypass GitHub CDN caching.',
        'Added clear notice that Mail Assistant temporarily exits and its sidebar icon disappears briefly (~10–30s) during hot-updates.',
      ],
    },
  },
  {
    version: '1.6.1',
    date: '2026-12-03',
    title: {
      zh: '在线升级验证版',
      en: 'Live Upgrade Verification Release',
    },
    highlights: {
      zh: [
        '用于验证从 v1.6.0 通过 GitHub 市场索引原地热更新至新版本的发布基线。',
      ],
      en: [
        'Verification release validating in-place GitHub market-index hot-updates from v1.6.0.',
      ],
    },
  },
  {
    version: '1.6.0',
    date: '2026-12-03',
    title: {
      zh: '支持面板内版本对比与一键更新',
      en: 'In-Panel Version Check & One-Click Update',
    },
    highlights: {
      zh: [
        '面板顶部新增当前版本与最新版本检查栏，支持直接对照 GitHub 市场索引识别新版并一键更新（无需 npm）。',
        '发布流程新增预打包 dist-0.2.2-rc3 分支与 DSH format: 1 市场索引，避免 pnpm 阻断 Git 依赖构建脚本。',
      ],
      en: [
        'Added in-panel version badge, GitHub market-index update check, and inline-confirmed one-click updates without npm.',
        'Automated publishing of the pre-bundled dist-0.2.2-rc3 branch and DSH format: 1 market index.',
      ],
    },
  },
  {
    version: '1.5.0',
    date: '2026-12-02',
    title: {
      zh: '新增原生线程回复草稿工具',
      en: 'Native Threaded Reply Draft Tool',
    },
    highlights: {
      zh: [
        '新增 exchange_reply_draft（第 16 个工具），原生继承 Exchange 邮件线程关联与引用历史，严格仅存草稿箱。',
      ],
      en: [
        'Added exchange_reply_draft (16th tool) preserving native Exchange reply threading and quoted history strictly as a draft.',
      ],
    },
  },
])

/**
 * Look up structured bilingual release notes for a plugin version.
 */
export function getReleaseNote(version) {
  const cleanVersion = typeof version === 'string' ? version.trim() : ''
  const matched = RELEASE_NOTES.find((entry) => entry.version === cleanVersion)
  const source = matched || RELEASE_NOTES[0]
  return {
    version: matched ? source.version : (cleanVersion || source.version),
    date: source.date,
    title: { ...source.title },
    highlights: {
      zh: [...source.highlights.zh],
      en: [...source.highlights.en],
    },
  }
}
