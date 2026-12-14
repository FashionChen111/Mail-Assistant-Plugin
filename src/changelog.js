export const RELEASE_NOTES = Object.freeze([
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
