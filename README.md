<div align="center">

<img src="./icon.svg" width="60" height="60" alt="Mail Assistant 图标" />

# Mail Assistant 邮箱助理（`@local/dsh-exchange`）

**面向 DeepSeek Harness（`>=0.3.0-rc.4 <0.4.0`）的隐私优先、仅保存草稿 Microsoft Exchange 基础邮件插件（支持联网 EWS + NTLM、旧版/经典 Outlook 与新版 Outlook 只读来源）**

**简体中文** | [English](./README.en.md)

[![最新版本](https://img.shields.io/github/v/release/FashionChen111/Mail-Assistant-Plugin?style=flat-square&logo=github&color=4176e6&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC)](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek_Harness-%3E%3D0.3.0--rc.4_%3C0.4.0-2563eb?style=flat-square)](#环境要求)
[![Node.js](https://img.shields.io/badge/Node.js-%5E24.22.3_%7C%7C_%3E%3D26.13.1-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Exchange](https://img.shields.io/badge/Exchange-EWS_%2B_NTLM_%7C_Local_Outlook-0078d4?style=flat-square)](#环境要求)

[![安全保障](https://img.shields.io/badge/%E5%AE%89%E5%85%A8%E4%BF%9D%E9%9A%9C-%E4%BB%85%E8%8D%89%E7%A8%BF%E4%B8%8D%E5%8F%91%E9%80%81-16a34a?style=flat-square)](#安全与隐私保障)
[![删除保护](https://img.shields.io/badge/%E5%88%A0%E9%99%A4%E4%BF%9D%E6%8A%A4-%E7%A6%81%E6%AD%A2%E6%B0%B8%E4%B9%85%E5%88%A0%E9%99%A4-d97706?style=flat-square)](#安全与隐私保障)
[![隐私隔离](https://img.shields.io/badge/%E9%9A%90%E7%A7%81%E9%9A%94%E7%A6%BB-%E7%9B%AE%E5%BD%95%E7%99%BD%E9%BB%91%E5%90%8D%E5%8D%95_%C2%B7_0600-4f46e5?style=flat-square)](#安全与隐私保障)
[![按需触发](https://img.shields.io/badge/%E6%8C%89%E9%9C%80%E8%A7%A6%E5%8F%91-%40mail_%E4%BC%9A%E8%AF%9D%E9%9A%94%E7%A6%BB-7c3aed?style=flat-square)](#日常使用示例)
[![内置工具](https://img.shields.io/badge/%E5%86%85%E7%BD%AE%E5%B7%A5%E5%85%B7-16_%E4%B8%AA%E9%82%AE%E4%BB%B6%E5%B7%A5%E5%85%B7-0ea5e9?style=flat-square)](#工具能力速查表16-个工具)

</div>

---

专注于纯粹、扎实、安全可控的企业基础邮件能力：为 AI Agent 提供基于目录权限隔离的**邮件检索与正文阅读**、**会话线程重建**、**起草 / 原生回复 / 原生转发草稿（含本地附件管理）**、**分类标签与重要度标记**、**批量整理与新建子目录**、**无损 `.eml` 导出与只增不删本地备份**，以及透明可追溯的 **Agent 操作历史** 与 **备份历史**，让分析与决策留给对话中的大模型本身。

---

## DSH 版本与分支对照

当前支持的 DeepSeek Harness (DSH) 宿主版本与活跃分支：

| 目标 DSH 版本 | 对应分支 | Node.js 要求 | 说明 |
| :--- | :--- | :--- | :--- |
| **`>=0.3.0-rc.4 <0.4.0`** | [`main`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/main) | `^24.22.3 \|\| >=26.13.1` | Mail Assistant `v4.0.0` 的开发基线为 DSH `0.3.0-rc.4`，不兼容 DSH `0.2.x` |

> 每次发布 `v*` Tag 时，CI 会自动构建并同步预打包运行时分支 [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) 与插件市场索引分支 [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market)。分发分支沿用原名，具体兼容范围以各版本的 `engines.dsh` 为准。历史开发分支已归档。

---

## 核心特性

- **三来源互斥切换（联网 EWS / 旧版 Outlook / 新 Outlook 只读）**：
  - **联网 Exchange (EWS)**：填写 HTTPS URL、账号与密码；支持全部 16 个工具与本地索引、本地备份。
  - **旧版 Outlook（经典版，macOS）**：即原「本地 Outlook」，通过 macOS 自动化读取本机经典版 Outlook 已同步内容，覆盖全部 16 个工具（含本机草稿箱写入）以及手动/定时本地备份；无需 EWS 地址与密码。
  - **新 Outlook（只读，macOS）**：仅读取本机新版 Outlook 的 `HxStore.hxd` 缓存，**绝不连接 EWS、不读取 EWS 地址/密码，也不会回退联网**；需要完全磁盘访问权限（FDA）。仅支持 5 个只读工具：`exchange_list_folders`、`exchange_search_emails`、`exchange_read_email`、`exchange_list_recent_emails`、`exchange_get_thread`。不可用工具：`exchange_create_folder`、`exchange_save_draft`、`exchange_reply_draft`、`exchange_forward_draft`、`exchange_update_draft`、`exchange_delete_draft`、`exchange_move_email`、`exchange_mark_email`、`exchange_delete_email`、`exchange_download_attachment`、`exchange_save_email`（含 `mark_as_read` 与本地 .eml 备份）。未打开邮件可能仅摘要预览，附件仅元数据，无原始 MIME。
  - **如何区分旧版/新版 Outlook**：旧版/经典版界面包含经典「邮件/日历/联系人」标签与左侧文件夹栏，右上角有「新版 Outlook / New Outlook」开关；新 Outlook 为顶部搜索/工具栏布局，右上角无该开关，菜单栏「Outlook」中可见「还原到旧版 Outlook」，其本地缓存为 `HxStore.hxd`。设置页两种本地来源下都会显示此对照说明。
  - 各来源无需 EWS 字段时不会读取或访问宿主凭据服务；切回其他来源时配置完整保留。加载目录后支持清晰顺序：**先在下方「文件夹权限控制」勾选目录，再点击上方「保存」**。
- **本地索引（Preview，默认关闭）**：联网 Exchange (EWS) 模式可在设置页启用本地索引，通过 EWS `SyncFolderHierarchy` / `SyncFolderItems` 将已授权目录的邮件头、正文与附件元数据增量同步至本机 `node:sqlite`（FTS5 trigram）索引，支持离线毫秒级中文检索且零第三方运行时依赖；所有写操作仍直连 EWS，查询与线程重建实时校验当前目录权限与紧急锁定，未同步或不可用时透明回退实时 EWS。
- **完备的基础草稿工作流（仅保存至草稿箱）**：支持新建草稿（`exchange_save_draft`）、保留原邮件引用的原生回复/全部回复草稿（`exchange_reply_draft`）、保留原附件与正文引用的原生转发草稿（`exchange_forward_draft`）、按字段更新草稿（`exchange_update_draft`）与草稿附件的本地添加/移除，全链路绝不直接发送，均由你在 Outlook/OWA 中复核后手动发送。
- **精细邮件标记、分类与批量整理**：支持邮件分类标签（`categories`）与重要度（`importance`）读取和修改；支持在收件箱、已发送或归档目录间单封或批量移动（`exchange_move_email`）、标记已读/星标/分类（`exchange_mark_email`）、可恢复删除（`exchange_delete_email`，单次批量最多 50 封）；支持按需统计**已授权目录**的未读数与总邮件数（`include_counts`），并在已授权父目录下新建子目录（`exchange_create_folder`）。
- **无损 `.eml` 导出与只增不删本地备份**：通过 `exchange_save_email` 将指定邮件按原始 RFC 822 `.eml` 格式导出至磁盘（可选附带非内嵌附件）；并在设置页内置 **本地备份** 卡片，支持手动或定时（每 6 小时 / 每天 / 每周，含开机错过窗口补跑）归档为可拖入 Outlook 恢复的 `.eml` 文件，服务器端删除或移动绝不删除本地备份。
- **左上角全局入口与操作/备份双历史面板**：在 DeepSeek Harness 左侧全局导航区提供一键直达 **Mail Assistant** 入口（可随时隐藏/恢复），并在页内提供 **Agent 操作历史** 与 **备份历史** 两个独立标签页，支持指标统计、筛选搜索与二次确认的非破坏性清空展示。

---

## 安全与隐私保障

- **仅草稿箱（架构级防误发）**：插件未注册任何发信工具，源码中不存在任何发送邮件的执行路径；所有草稿仅保存至当前来源的「草稿箱」（旧版 Outlook 模式下保存在本机草稿箱并由 Outlook 自行同步，需授权「草稿箱」；新 Outlook 只读模式不支持草稿），绝不自动发送。
- **禁止永久删除**：调用 `exchange_delete_email` 并传入 `permanent: true` 时，会在执行任何后端请求前无条件拒绝并返回 `PERM_001`；支持的删除操作仅移至「已删除项目」，保留可恢复性。
- **`@mail` 会话按需激活**：全部 16 个 `exchange_*` 工具与邮箱系统提示词默认对模型完全隐藏，仅在用户输入独立的 `@mail` 触发词后（严格词边界校验，忽略 `@mail2`、`user@mail.company.com` 以及助手/工具消息）才在当前会话激活。
- **文件夹级权限隔离与全局紧急锁定**：
  - 支持 **白名单**（严格精确匹配目录路径，不隐式继承子目录）与 **黑名单**（禁用目录及其全部子目录）。
  - 目录授权按来源与邮箱身份分别记忆（`accessPolicies`）：首次切换来源或更换邮箱账号时默认重置为空白名单（拒绝所有目录），绝不静默沿用旧账号规则（尤其是黑名单）。
  - 未授权目录不泄露计数：`exchange_list_folders` 开启 `include_counts: true` 时，**仅对 `readable: true` 的已授权目录返回未读数与总数**，未授权目录绝不返回邮件统计。
  - 新建目录不越权扩权：`exchange_create_folder` 仅允许在已授权父目录下创建子目录，不会自动修改你的白名单 ACL。
  - 每次工具调用实时读取磁盘 `state.json`（`0600` 原子写入），搭配页面顶部跨来源常驻的 **紧急访问锁定** 开关，变更立即生效无需重启。
- **本地索引（Preview）隔离存储**：仅在用户主动开启后，按 EWS 账号哈希隔离保存于 `$DSH_HOME/dsh-exchange/local-index/`（目录 `0700` / 文件 `0600`）；查询时实时校验当前白/黑名单与紧急锁定，撤权或收紧权限后已索引内容在下次同步时清除，跨目录会话包含任一受限邮件时整条拒绝（`PERM_001`）。
- **草稿本地附件路径与凭据边界防护**：
  - 附件添加严格限制单次最多 **10** 个本地文件、总大小不超过安全上限，执行 `realpath` 解析，显式阻断插件运行数据目录（`$DSH_HOME/dsh-exchange`）与宿主凭据文件（`.credentials.yaml`）等敏感路径（返回 `PERM_001`）。
  - EWS 密码仅保存于 DSH 宿主凭据服务（`$DSH_HOME/.credentials.yaml`，`0600`）或通过环境变量 `DSH_EXCHANGE_PASSWORD` 注入，绝不写入 `state.json`、日志或接口响应；旧版/新 Outlook 模式不要求 EWS 地址与密码、不访问凭据服务。
  - 保存配置与 EWS 连接两处均严格拒绝明文 `http://` 地址（返回 `NET_001`）。
- **双层本地记录（`0600` 仅存本机）**：
  - **底层脱敏审计日志（`$DSH_HOME/dsh-exchange/audit.jsonl`，仅追加，`0600`）**：严格遵循元数据白名单，只记录时间、动作、目录、ID、结果、错误码、数量与耗时——绝不记录主题、正文或密码，且不受前端清空历史影响。
  - **Agent 操作历史（`$DSH_HOME/dsh-exchange/activity.jsonl`，滚动保留最新 500 条，`0600`）**：展示可读操作摘要，同样绝不保存密码、邮件正文或附件二进制内容；被权限拦截（`PERM_001`）的读邮件请求不记录受限邮件主题或发件人。
- **附件与导出限制**：单附件下载限制在 **25 MiB** 以内（`max_attachment_mb`，范围 `1–25`），单封 `.eml` 导出默认限制在 **50 MiB** 以内（`max_email_export_mb`，范围 `1–100`），文件名与目录段经过安全清洗并以 `0600` 原子写入。
- **只增不删本地备份隔离**：本地备份严格复用目录权限与紧急锁定（运行中若触发锁定、撤销权限或切换来源/账号立即中止）；历史记录独立保存在 `backup-history.jsonl`（`0600`，滚动保留 200 条），与 **Agent 操作历史** 完全隔离。

---

## 环境要求

- **DeepSeek Harness (DSH)**：`>=0.3.0-rc.4 <0.4.0`
- **Node.js**：`^24.22.3 || >=26.13.1`
- **联网 Exchange (EWS) 模式**：企业自建 Microsoft Exchange Server，开启 HTTPS EWS 与 NTLM 认证（兼容 Exchange 2013/2016/2019/SE，已实测通过 Exchange Server SE `15.2.2562.49`）。不包含 Microsoft 365 / OAuth2。
- **旧版 Outlook（经典版，macOS）模式**：macOS（`darwin`）系统且已安装并同步目标 Exchange 账号的经典版 Microsoft Outlook for Mac，并授予 macOS 自动化权限（仅读取本机已同步内容，由 Outlook 客户端自行同步，Windows / Linux 不支持）。
- **新 Outlook（只读，macOS）模式**：macOS（`darwin`）系统、新版 Outlook 已完成账号同步、宿主应用已授予「完全磁盘访问权限（FDA）」，且 PATH 中可用系统 `python3`（macOS 通常自带 `/usr/bin/python3`，也可用 `DSH_OUTLOOK_NEW_PYTHON` 指定）；仅读取本机 `HxStore.hxd` 缓存，只支持上述 5 个只读工具，不支持草稿/移动/标记/删除/导出/备份，不连接 EWS。

---

## 安装方式

> 💡 **遇到安装/启用报错（如 `ENOENT`、`unable to read tree`、Windows 提示找不到 `git` 等）？** 请先按 [**安装排障与旧版残留清理指南**](./docs/TROUBLESHOOTING.zh-CN.md) 清理旧版残留再重装（不会丢失个人配置与密码）。

### 方式一：通过离线包安装（推荐）

在本地源码目录运行 `npm ci` 和 `npm run pack:release`，当前源码会生成 `Mail-Assistant-DSH-0.3.0-rc.4-v4.0.0.tgz`。如从 [GitHub Releases](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases) 下载，请先确认目标 DSH 版本，再将下方示例替换为实际文件名。

#### 1. 通过 DSH Web 端图形界面安装（推荐）

1. 打开 DSH 左上角 **插件 → 添加插件**。
2. 在插件包名/路径输入框中填入该 `.tgz` 文件的**完整绝对路径**，例如：
   ```text
   /Users/<你的用户名>/Downloads/Mail-Assistant-DSH-0.3.0-rc.4-v4.0.0.tgz
   ```
   > **注意**：请勿使用 `~/` 简写（如 `~/Downloads/...`），Web 端输入框不会像终端一样自动展开 `~`，会将其误判为非法 npm 包名。
3. 下方 **安装源** 保持默认即可，**无需切换到「自定义地址」**——本插件已预打包 EWS，运行时外部 npm 依赖为 0。
4. 点击 **安装 / 添加**。如此前已安装旧版本 `.tgz`，请先卸载旧版再安装新版（个人配置、权限规则、凭据与历史记录均独立保存在 `$DSH_HOME` 中，重装不会丢失）。

#### 2. 通过命令行安装

```bash
dsh plugin --profile <你的profile名称> add /path/to/Mail-Assistant-DSH-0.3.0-rc.4-v4.0.0.tgz
```

### 方式二：GitHub 市场索引 / 锁定 Commit Git 地址安装（支持面板内一键热更新）

每次发版均会同步发布预打包运行时产物到 [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) 分支，并更新 [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market) 分支上的插件市场索引：

- **DSH 插件市场索引地址（`market-index.json`）：**
  ```text
  https://raw.githubusercontent.com/FashionChen111/Mail-Assistant-Plugin/market/market-index.json
  ```
- **锁定 Commit 的 Git 安装地址**：每个 GitHub Release 页面都会提供本次发布版本对应的锁定 Commit Git 安装地址（形如 `git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>`），可直接填入 DSH「插件 → 添加插件」：
  ```text
  git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>
  ```

- **国内直连 / Gitee 镜像安装（无需访问 GitHub）：** 可直接填写 Gitee 镜像地址 `git+https://gitee.com/chongfengshi/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>`；后续插件会自动通过 Gitee 检测更新并支持同源一键热更新（本地 `.tgz` 安装在无法访问 GitHub 时也会自动回退 Gitee 检测新版）。

> **升级提示：** 通过 Git 地址执行面板内 **检查更新 → 一键更新** 时，DSH 卸载旧包并重新加载新版本的约 10–30 秒内，页面会暂时退出且左侧入口图标会短暂消失，加载完毕后自动恢复并保留全部配置与历史。

### 方式三：从本地源码目录安装

```bash
git clone https://github.com/FashionChen111/Mail-Assistant-Plugin.git
cd Mail-Assistant-Plugin
npm install
dsh plugin --profile <你的profile名称> add "$(pwd)"
```

在 DSH Web 端 **插件 → 添加插件** 中，也可以直接填入已完成 `npm install` 的本地源码目录完整绝对路径。

### 验证插件装配

```bash
dsh --profile <你的profile名称> --dump-config
```

输出中应出现 `# == @local/dsh-exchange` 配置层及默认限流与触发词配置。

### 安装报错与旧版残留清理（先清再重装）

如果遇到 `failed to import: Error: ENOENT: ...\.dsh\plugins\dsh-exchange\index.js`、`unable to read tree` 或激活失败，请先清理旧版残留再重装（**不会丢失个人配置**：切勿删除 `.dsh\dsh-exchange\` 与 `.dsh\.credentials.yaml`）：

1. 在 DSH **插件 → 已安装插件** 卸载 `@local/dsh-exchange`，然后**彻底退出天问 Harness**（Windows 右键托盘退出；macOS 按 `Cmd + Q`）。
2. 按对应系统执行清理（默认 profile 为 `twen-dsh`）：
   - **Windows PowerShell：**
     ```powershell
     $ProfileDir = "$env:USERPROFILE\.dsh\profiles\twen-dsh"
     Remove-Item -Recurse -Force -ErrorAction SilentlyContinue `
       "$env:USERPROFILE\.dsh\plugins\dsh-exchange", `
       "$ProfileDir\node_modules\@local\dsh-exchange", `
       "$ProfileDir\node_modules\.pnpm\*dsh-exchange*", `
       "$ProfileDir\pnpm-lock.yaml"
     $Pkg = "$ProfileDir\package.json"
     if (Test-Path $Pkg) {
       $j = Get-Content $Pkg -Raw -Encoding UTF8 | ConvertFrom-Json
       if ($j.dependencies) { $j.dependencies.PSObject.Properties.Remove("@local/dsh-exchange") }
       if ($j.dsh.profile.bundles) { $j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne "@local/dsh-exchange" }) }
       [IO.File]::WriteAllText($Pkg, ($j | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
     }
     ```
   - **macOS 终端：**
     ```bash
     PROFILE="twen-dsh"
     rm -rf "$HOME/.dsh/plugins/dsh-exchange" "$HOME/.dsh/profiles/$PROFILE/node_modules/@local/dsh-exchange" "$HOME/.dsh/profiles/$PROFILE/node_modules/.pnpm/"*dsh-exchange* "$HOME/.dsh/profiles/$PROFILE/pnpm-lock.yaml"
     node -e 'const fs=require("fs"),p=process.env.HOME+"/.dsh/profiles/twen-dsh/package.json";if(fs.existsSync(p)){const j=JSON.parse(fs.readFileSync(p,"utf8"));if(j.dependencies)delete j.dependencies["@local/dsh-exchange"];if(j.dsh?.profile?.bundles)j.dsh.profile.bundles=j.dsh.profile.bundles.filter(b=>b!=="@local/dsh-exchange");fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")}'
     ```
3. 重新打开天问 Harness 安装最新版。完整说明见 [安装排障与残留清理指南](./docs/TROUBLESHOOTING.zh-CN.md)。

---

## 界面配置与历史面板

可通过以下任意方式打开 **Mail Assistant 邮箱助理** 页面：
- 左上角全局导航栏直接点击 **Mail Assistant** 快捷入口
- 左下角 **更多 → 设置 → Mail Assistant**
- 左上角 **插件 → 已安装插件 → Mail Assistant 邮箱助理**

### 1.「配置与权限」标签页

1. **顶部版本与检查更新栏**：展示当前插件版本（如 `v4.0.0`）与「更新内容」弹窗，支持自动/手动检查 GitHub 或 Gitee 镜像最新版；Git 安装支持一键热更新，`.tgz` 安装提供可复制的 Git 安装地址与 GitHub Releases 链接。
2. **顶部紧急访问锁定栏**：跨标签页与全部来源常驻，点击 **立即紧急锁定** 即刻阻断全部 Agent 邮箱工具调用（`PERM_001`）。
3. **邮箱读取来源与连接**：互斥选择 **联网 Exchange (EWS)**（HTTPS URL、登录账号、可选域、密码或 `DSH_EXCHANGE_PASSWORD`）、**旧版 Outlook（经典版，macOS）**（仅填写唯一匹配的 Exchange 邮箱地址，授予 macOS 自动化权限）或 **新 Outlook（只读，macOS）**（仅填写唯一匹配的 Exchange 邮箱地址，授予 FDA；界面显示旧/新版区分说明及不可用工具列表，不会要求 EWS 地址/密码）。
4. **加载文件夹与文件夹权限控制**：点击 **连接并加载文件夹** / **读取旧版 Outlook 文件夹** / **读取新 Outlook 文件夹** 后，**先在下方「文件夹权限控制」选择白名单或黑名单并勾选目标目录，再去上方点击「保存」**。不同来源与邮箱账号独立记忆目录权限；切换新来源或新账号默认为空白名单（拒绝所有目录），需加载目录后重新勾选授权。在旧版 Outlook 模式下执行草稿操作需授权「草稿箱」；新 Outlook 模式不支持草稿工具。
5. **本地备份（紧凑卡片）**：配置 **本地备份目录**（默认 `~/Mail-Assistant-Backup`）、**备份范围**（全部 / 近 90 天 / 近 365 天）与 **自动备份频率**（关闭 / 每 6 小时 / 每天 / 每周），支持 **立即备份 / 停止**，基于 `emailId` + `internetMessageId` 双键增量去重并生成可直接拖入 Outlook 恢复的 `.eml` 文件。
6. **快捷入口开关**：随时显示或隐藏左上角全局导航栏中的 **Mail Assistant** 入口。

### 2.「Agent 操作历史」标签页

直观回溯 Agent 的每次邮箱访问与操作（阅读邮件、起草/回复/转发草稿、搜索浏览、目录整理、权限拦截等），提供统计指标卡、分类筛选、关键词搜索及保留底层 `audit.jsonl` 的二次确认清空展示。

### 3.「备份历史」标签页

独立记录每一次手动与定时本地 `.eml` 备份（总数、新增封数、体积、状态与可展开失败明细），平滑兼容旧版 `audit.jsonl` 中的 `local_backup` 记录，二次确认清空仅更新展示水位线，绝不删除本地 `.eml` 文件或去重索引。

### 4. 运行时上限配置（`~/.dsh/profiles/<profile>/cordis.patch.yml`）

```yaml
- insert:
    - id: dsh-exchange
      name: '@local/dsh-exchange'
      config:
        limits:
          max_search_results: 100
          max_attachment_mb: 25
          max_email_export_mb: 50
          max_body_chars: 20000
          request_timeout_seconds: 30
        trigger:
          explicit_prefix: '@mail'
```

---

## 日常使用示例

在任意 DSH 对话中输入 `@mail`（或从 `@` 菜单选择 `mail`）：

- `@mail 查看收件箱和各个已授权目录的未读邮件统计`
- `@mail 搜索最近 7 天关于项目排期的邮件，拉出完整往来线程`
- `@mail 基于这封邮件起草一封全部回复草稿，附带本地 ~/Documents/report.pdf 并标记为高重要度`
- `@mail 把上周确认完成的通知邮件批量打上「已归档」分类标签并移到归档文件夹`
- `@mail 在「项目文档」下创建一个名为「2026-Q4」的子文件夹，顺便把这封关键邮件导出成 .eml 备份`

同一会话的后续追问自动保持工具可用；未输入 `@mail` 的其他会话完全隔离。

---

## 工具与读取来源支持范围

| 工具名称 | 联网 Exchange (EWS) | 旧版 Outlook（经典版） | 新 Outlook（只读） |
| --- | :---: | :---: | :---: |
| `exchange_list_folders` | ✅ | ✅ | ✅ |
| `exchange_search_emails` | ✅ | ✅ | ✅ |
| `exchange_read_email` | ✅ | ✅ | ✅（不支持 `mark_as_read`） |
| `exchange_list_recent_emails` | ✅ | ✅ | ✅ |
| `exchange_get_thread` | ✅ | ✅ | ✅ |
| `exchange_create_folder` | ✅ | ✅ | ❌ |
| `exchange_save_draft` | ✅ | ✅ | ❌ |
| `exchange_reply_draft` | ✅ | ✅ | ❌ |
| `exchange_forward_draft` | ✅ | ✅ | ❌ |
| `exchange_update_draft` | ✅ | ✅ | ❌ |
| `exchange_delete_draft` | ✅ | ✅ | ❌ |
| `exchange_move_email` | ✅ | ✅ | ❌ |
| `exchange_mark_email` | ✅ | ✅ | ❌ |
| `exchange_delete_email` | ✅ | ✅ | ❌ |
| `exchange_download_attachment` | ✅ | ✅ | ❌ |
| `exchange_save_email` | ✅ | ✅ | ❌ |
| 本地 `.eml` 备份 | ✅ | ✅ | ❌ |

> 旧版 Outlook 指经典版 Microsoft Outlook for Mac（macOS 自动化）；新 Outlook 只读取本机已同步缓存，不连接 EWS，需要完全磁盘访问权限（FDA）。

## 工具能力速查表（16 个工具）

| 工具名称 | 优先级 | 功能说明 |
| --- | --- | --- |
| `exchange_list_folders` | P0 | 列出邮箱目录树（默认返回 `path`、`name`、`readable`；传入 `include_counts: true` 时仅在已授权目录上返回 `unread_count` 与 `total_count`） |
| `exchange_create_folder` | P1 | 在已授权父目录下新建单级子文件夹（不会自动改写白名单 ACL） |
| `exchange_search_emails` | P0 | 在指定目录或全部已授权目录（留空 / `"*"` / `"ALL"`）中按主题、发件人、收件人、抄送、关键词、仅含附件及日期搜索，返回摘要与 `categories` |
| `exchange_read_email` | P0 | 读取邮件完整正文、头部、附件元信息与 `categories`（支持 `mark_as_read`，读取前实时复核目录权限） |
| `exchange_list_recent_emails` | P0 | 跨所有可读目录聚合近 1–90 天邮件并按时间倒序合并（含 `categories`） |
| `exchange_save_draft` | P0 | 保存新草稿至当前来源的草稿箱，支持 `importance`、`categories` 与最多 10 个本地附件（总计 ≤ 25 MiB，绝不发送） |
| `exchange_reply_draft` | P0 | 基于原邮件创建原生回复 / 全部回复草稿（保留引用历史与默认收件人，支持 `importance`、`categories` 与本地附件；绝不发送） |
| `exchange_forward_draft` | P0 | 基于原邮件创建原生转发草稿（保留原邮件附件与正文引用，支持前置说明、`importance`、`categories` 与额外本地附件；绝不发送） |
| `exchange_update_draft` | P0 | 按字段局部更新已有草稿（支持 `importance`、`categories` 以及通过 `add_attachments` / `remove_attachment_ids` 增删附件） |
| `exchange_delete_draft` | P0 | 删除已有草稿（移至「已删除项目」） |
| `exchange_get_thread` | P1 | 按时间与 `References` 重建完整邮件会话线程（若任一成员处于受限目录则整体拒绝） |
| `exchange_download_attachment` | P1 | 下载 ≤ 25 MiB 附件并清洗文件名（≤ 1 MiB 时同时返回 `content_base64`） |
| `exchange_save_email` | P1 | 将邮件保存为原始 RFC 822（`.eml`）文件（上限 `max_email_export_mb`，默认 50 MiB，`0600` 权限），可选 `include_attachments: true` 同步导出非内嵌附件 |
| `exchange_move_email` | P1 | 在两个均有权限的目录之间移动单封或批量邮件（支持 `email_id` 或最多 50 封 `email_ids`） |
| `exchange_mark_email` | P1 | 标记单封或批量邮件（`email_id` 或最多 50 封 `email_ids`）的已读/未读、星标、`importance` 与 `categories` |
| `exchange_delete_email` | P1 | 将单封或批量邮件（`email_id` 或最多 50 封 `email_ids`）移至「已删除项目」（`permanent: true` 永远拒绝并返回 `PERM_001`） |

> **草稿与本地 Outlook 注意事项：** 如需保留原生会话线程，请使用 `exchange_reply_draft` 并省略 `subject` 覆盖（变更主题虽保留引用历史，但可能导致 macOS Outlook 拆分会话）。在旧版 Outlook 模式下，普通草稿的 `in_reply_to` 无法写入只读头部（关联回复请使用 `exchange_reply_draft`），草稿仅保存于本机草稿箱并由 Outlook 客户端自行同步，且操作草稿前需在文件夹权限中授权「草稿箱」。**新 Outlook（只读）模式**下仅 `exchange_list_folders`、`exchange_search_emails`、`exchange_read_email`、`exchange_list_recent_emails`、`exchange_get_thread` 5 个工具可用；其余 11 个工具（含 `mark_as_read`）与本地 .eml 备份不可用。

---

## 错误码说明

| 错误码 | 含义 | 重试策略 |
| --- | --- | --- |
| `AUTH_001` | 凭据无效、密码过期、账号锁定或 Outlook 未授权自动化访问 | 不重试 |
| `EMAIL_001` | 邮件、附件或文件夹不存在，或同级同名文件夹已存在 | 不重试 |
| `PERM_001` | 文件夹无权限、已开启紧急锁定、路径存在歧义、附件指向受保护内部目录或尝试永久删除 | 不重试 |
| `NET_001` | 非 HTTPS 地址、DNS 解析失败、TLS 证书校验失败、连接异常或超时 | 不重试 |
| `RATE_001` | Exchange 服务器繁忙或触发限流（`429` / `503` / `ErrorServerBusy`） | 指数退避重试 3 次（`1s` / `2s` / `4s`） |
| `ATT_001` | 附件超过数量/体积限制（单文件/草稿总附件 25 MiB 上限、`.eml` 导出超过 `max_email_export_mb`）或条目缺少 MIME 内容 | 不重试 |

---

## 本地开发与测试

```bash
# 安装依赖
npm install

# 运行完整单元测试（node --test）
npm test

# 运行本地 HTTPS + NTLM + gzip + SOAP 协议级集成测试
npm run test:integration

# 预览发版离线包检查（不会保留临时压缩包）
npm run pack:release -- --dry-run
```

如需运行可选的真实企业 Exchange 服务器联调测试：

```bash
DSH_EXCHANGE_TEST_URL="https://exchange.company.com/EWS/Exchange.asmx" \
DSH_EXCHANGE_TEST_EMAIL="user@company.com" \
DSH_EXCHANGE_TEST_DOMAIN="COMPANY" \
DSH_EXCHANGE_TEST_USERNAME="user123" \
DSH_EXCHANGE_PASSWORD="your-password" \
npm run test:integration
```
