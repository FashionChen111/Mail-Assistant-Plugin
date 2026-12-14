<div align="center">

<img src="./icon.svg" width="60" height="60" alt="Mail Assistant 图标" />

# Mail Assistant 邮箱助理（`@local/dsh-exchange`）

**面向 DeepSeek Harness（`>=0.2.2-rc.3 <0.3.0`）的隐私优先、仅保存草稿的 Microsoft Exchange 插件（支持联网 EWS + NTLM 或本地 macOS Outlook 读取）**

[English](./README.md) | **简体中文**

[![最新版本](https://img.shields.io/github/v/release/FashionChen111/Mail-Assistant-Plugin?style=flat-square&logo=github&color=4176e6&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC)](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek_Harness-%3E%3D0.2.2--rc.3-2563eb?style=flat-square)](#环境要求)
[![Node.js](https://img.shields.io/badge/Node.js-%5E22.19_%7C%7C_%3E%3D24-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Exchange](https://img.shields.io/badge/Exchange-EWS_%2B_NTLM_%7C_Local_Outlook-0078d4?style=flat-square)](#环境要求)

[![安全保障](https://img.shields.io/badge/%E5%AE%89%E5%85%A8%E4%BF%9D%E9%9A%9C-%E4%BB%85%E8%8D%89%E7%A8%BF%E4%B8%8D%E5%8F%91%E9%80%81-16a34a?style=flat-square)](#安全与隐私保障)
[![删除保护](https://img.shields.io/badge/%E5%88%A0%E9%99%A4%E4%BF%9D%E6%8A%A4-%E7%A6%81%E6%AD%A2%E6%B0%B8%E4%B9%85%E5%88%A0%E9%99%A4-d97706?style=flat-square)](#安全与隐私保障)
[![隐私隔离](https://img.shields.io/badge/%E9%9A%90%E7%A7%81%E9%9A%94%E7%A6%BB-%E7%9B%AE%E5%BD%95%E7%99%BD%E9%BB%91%E5%90%8D%E5%8D%95_%C2%B7_0600-4f46e5?style=flat-square)](#安全与隐私保障)
[![按需触发](https://img.shields.io/badge/%E6%8C%89%E9%9C%80%E8%A7%A6%E5%8F%91-%40mail_%E4%BC%9A%E8%AF%9D%E9%9A%94%E7%A6%BB-7c3aed?style=flat-square)](#日常使用示例)
[![内置工具](https://img.shields.io/badge/%E5%86%85%E7%BD%AE%E5%B7%A5%E5%85%B7-17_%E4%B8%AA_EWS_%E8%83%BD%E5%8A%9B-0ea5e9?style=flat-square)](#工具能力速查表17-个工具)

</div>

---

专为企业日常邮件处理及认证项目管理工作流（如 Widevine、AirPlay2、DTS、Dolby 等）打造：提供目录级隐私权限隔离、邮件精准检索与正文阅读、往来会话线程重建、启发式 Jira 工单与待办事项提取、项目排期进展汇总、原始 `.eml` 导出与只增不删本地备份、可视化 **Agent 操作历史记录**，以及通过 `@mail` 按需触发的 **仅草稿箱起草** 能力。

---

## DSH 版本与分支对照

当前支持的 DeepSeek Harness (DSH) 宿主版本与活跃分支：

| 目标 DSH 版本 | 对应分支 | Node.js 要求 | Tag 与说明 |
| :--- | :--- | :--- | :--- |
| **`>=0.2.2-rc.3 <0.3.0`** | [`main`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/main) | `^22.19.0 \|\| >=24` | `v3.0.0` — 正式版，唯一活跃开发与发布主干，适配 DSH `0.2.2-rc.3`（预打包 EWS，零运行时外部依赖） |

> 每次打 `v*` Tag 时，CI 会自动维护预打包运行时分支 [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) 与插件市场索引分支 [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market)。其他早期兼容与多端适配分支已归档，不再维护。

---

## 核心特性

> **v3.0.0 亮点：** 新增并正式支持两种互斥的邮箱读取来源——**联网 Exchange (EWS)** 与 **本地 Outlook (macOS)**（通过本机正在运行的 Microsoft Outlook for Mac 读取，无需 EWS 地址与密码）；目录权限按来源与邮箱账号分别记忆，首次切换或更换账号默认为空白名单，需显式重新授权。加载文件夹成功后的提示也已修正操作顺序：先在下方「文件夹权限控制」勾选目录，再点击上方「保存」。

- **双来源互斥切换（联网 EWS / 本地 macOS Outlook）**：设置页支持在「联网 Exchange (EWS)」与「本地 Outlook (macOS)」间互斥切换，覆盖全部 17 个工具及手动/定时本地备份。本地模式仅需填写唯一匹配的 Exchange 邮箱地址，保存时绝不写入 EWS 字段或访问凭据服务，切回 EWS 时保留本地邮箱地址；不同来源与邮箱身份的目录权限分别记住，首次切换或更换账号默认为空白名单（拒绝所有目录），需探测新账号并显式授权，全局紧急锁定跨来源即时生效。

- **左上角全局快捷入口**：在 DeepSeek Harness 左上角全局面板区（`插件`、`自动化任务` 与 `更多` 之间）提供一键直达的 **Mail Assistant** 入口，并支持在设置页、插件详情页或主页面内随时一键隐藏或恢复。
- **Agent 操作历史面板**：在页面内直接查看 Agent 最近读了哪些邮件（主题、发件人、所在目录）、写了或改了哪些草稿（草稿主题、收件人、字数）、发起过哪些搜索与分析、以及被拦截的敏感访问（`PERM_001`），支持统计概览、分类筛选、关键词搜索与二次确认清空。
- **架构级防误发与防永久删除**：代码与工具层面均不存在发送邮件能力，所有撰写/回复仅保存至当前来源的草稿箱（本地 Outlook 模式下仅保存于本机草稿箱，由 Outlook 自行同步），由人工在 Outlook/OWA 复核后发送；删除邮件严格禁止永久删除。
- **原始 `.eml` 导出与只增不删本地备份**：支持通过 `exchange_save_email` 将指定邮件无损保存为原始 RFC 822 `.eml` 文件（可选附带非内嵌附件）；并在配置页内置紧凑的 **本地备份** 卡片（手动或定时按目录归档 `.eml`，可直接拖入 Outlook 恢复、只增不删、严格复用目录权限与紧急锁定）。
- **目录级白/黑名单与一键紧急锁定**：文件夹权限策略修改后即时生效无需重启，页面顶部常驻 **紧急访问锁定** 开关，随时一键切断 Agent 的全部邮箱访问权限。

---

## 安全与隐私保障

- **仅草稿箱（架构级防误发）**：插件未注册任何 `exchange_send_email` 工具，源码中不存在任何 EWS `Send` / `SendAndSaveCopy` 调用路径，所有草稿仅保存至当前来源的「草稿箱」（本地 Outlook 模式下仅保存于本机草稿箱，由 Outlook 自行同步，且草稿操作需授权「草稿箱」），需由用户在 Outlook/OWA 人工确认后发送。
- **禁止永久删除**：调用 `exchange_delete_email` 并传入 `permanent: true` 时，会在发起任何 EWS 请求前无条件拒绝并返回 `PERM_001`；支持的删除操作仅移至「已删除项目」，保留可恢复性。
- **`@mail` 会话按需激活**：全部 17 个 `exchange_*` 工具与邮箱系统提示词默认对模型完全隐藏，仅在用户输入独立的 `@mail` 触发词后（严格词边界校验，自动忽略 `@mail2`、`user@mail.company.com` 以及助手/工具消息）才在当前会话激活。
- **文件夹级权限隔离**：支持 **白名单**（严格精确匹配目录路径，绝不隐式继承子目录）与 **黑名单**（禁用目录及其全部子目录），搭配顶部常驻全局 **紧急访问锁定**。目录权限按来源与邮箱身份分别记忆（`accessPolicies`）：首次切换来源或更换邮箱账号时绝不静默沿用上一账号权限（特别是 `blacklist`），默认重置为空白名单（拒绝所有目录），需先加载新账号目录再显式选择授权。每次工具调用均实时读取磁盘 `state.json`（`0600` 原子写入），策略变更立即生效、无需重启 DSH。
- **凭据与字段严格隔离**：在 EWS 模式下，Exchange 密码仅存储于 DSH 宿主凭据服务（`ctx.credentials` → `$DSH_HOME/.credentials.yaml`，权限 `0600`）或通过环境变量 `DSH_EXCHANGE_PASSWORD` 注入，绝不落盘至 `state.json`、配置文件、日志或 HTTP 接口响应。在 **本地 Outlook（macOS）** 模式下不要求 EWS 地址或密码，本地保存绝不读写 EWS 字段与密码服务，切回 EWS 时同样保留本地邮箱地址。
- **严格来源校验与强制 HTTPS**：历史配置默认兼容走 EWS，无效来源值将严格报错而绝不静默走网；保存配置与建立 EWS 连接两处均严格拦截明文 `http://` 地址（返回 `NET_001`）；非 macOS 环境选择本地 Outlook 模式会明确报错。
- **双层本地审计与操作历史（`0600` 仅存本机）**：
  - **底层脱敏审计日志（`$DSH_HOME/dsh-exchange/audit.jsonl`，仅追加，`0600`）**：严格遵循元数据白名单，仅记录 `ts`、`action`、`folder`、`emailId`、`outcome`、`code`、`count`、`elapsedMs`——绝不记录邮件主题、正文或密码，且不受前端清空历史操作影响。
  - **Agent 操作历史（`$DSH_HOME/dsh-exchange/activity.jsonl`，滚动保留最新 500 条，`0600`）**：用于页面可视化展示 Agent 看过的邮件主题/发件人、起草的草稿主题/收件人/字数、搜索词、Jira 工单号及附件名等安全摘要，同样**绝不保存密码、邮件正文（`body_text`/`body_html`）或附件二进制内容（`content_base64`）**；被权限拦截（`PERM_001`）的读邮件请求绝不记录受限邮件的主题或发件人。
- **附件/邮件导出大小上限与路径安全（`0600`）**：单附件下载严格限制在 **25 MiB**（`max_attachment_mb`，范围 `1–25`），`.eml` 邮件导出默认限制在 **50 MiB**（`max_email_export_mb`，范围 `1–100`），在获取与落盘前双重校验（超限返回 `ATT_001`）；文件名与目录段经跨平台安全清洗并以 `0600` 原子写入。
- **本地备份隔离与只增不删保留策略**：本地 `.eml` 备份严格遵循当前所选来源（EWS 或本地 Outlook），实时复用目录级白/黑名单与紧急访问锁定（若备份过程中开启紧急锁定、撤销目录权限或切换来源/账号，将立即中止而绝不让旧任务以新账号/ACL 继续）；服务器端或客户端删除/移动邮件绝不会删除本地 `.eml` 备份；备份运行记录写入 `backup-status.json`、`backup-history.jsonl`（`0600`，滚动保留最新 200 条）与底层 `audit.jsonl`（`local_backup`），不混入 **Agent 操作历史**。

---

## 环境要求

- **DeepSeek Harness (DSH)**：`>=0.2.2-rc.3 <0.3.0`
- **Node.js**：`^22.19.0 || >=24`
- **联网 Exchange (EWS) 模式**：企业自建 Microsoft Exchange Server，开启 HTTPS EWS 与 NTLM 认证（已实测通过 Exchange Server SE 15.2.2562.49；EWS 协议协商版本为 Exchange 2013，兼容 2013/2016/2019/SE）。不包含 Microsoft 365 / OAuth2。
- **本地 Outlook (macOS) 模式**：macOS（`darwin`）系统且已安装并同步目标 Exchange 账号的 Microsoft Outlook for Mac，并授予 macOS 自动化权限（仅读取已同步内容，由 Outlook 客户端自行同步，Windows / Linux 不支持）。

---

## 安装方式

> 💡 **遇到安装/启用报错（如 `ENOENT`、`unable to read tree`、Windows 提示找不到 `git` 等）？** 请先按 [**安装排障与旧版残留清理指南**](./docs/TROUBLESHOOTING.zh-CN.md) 清理旧版垃圾文件并重新安装（不会丢失个人配置与密码）。

### 方式一：通过 GitHub Release 插件包安装（推荐）

前往 [GitHub Releases](https://github.com/FashionChen111/Mail-Assistant-Plugin/releases) 下载 `Mail-Assistant-DSH-0.2.2-rc.3-v3.0.0.tgz`（或在本地执行 `npm run pack:release` 生成），然后按以下任一方式安装：

#### 1. 通过 DSH Web 端图形界面安装（推荐）

1. 打开 DSH 左上角 **插件 → 添加插件**。
2. 在插件包名/路径输入框中填入该 `.tgz` 文件的**完整绝对路径**，例如：
   ```text
   /Users/<你的用户名>/Downloads/Mail-Assistant-DSH-0.2.2-rc.3-v3.0.0.tgz
   ```
   > **注意**：请勿使用 `~/` 简写（如 `~/Downloads/...`）。Web 端输入框不会自动展开 `~`，以 `~/` 开头会被当成 npm 包名校验并提示 `not a package name the registry accepts`。
3. 下方的 **安装源** 保持默认（**npm 官方源** 或 **中国大陆镜像源**）即可，**不要切换到「自定义地址」**——本插件已预打包 EWS，运行时外部 npm 依赖为 0，安装时无需从远程源拉取依赖。
4. 点击 **安装 / 添加** 即可生效。若此前已安装旧版本 `.tgz`，请先在「已安装插件」中**卸载旧版**再安装新版（邮箱配置、权限规则、凭据与操作历史独立保存在本地数据目录中，卸载重装不会丢失）。

#### 2. 通过命令行安装

```bash
dsh plugin --profile <你的profile名称> add /path/to/Mail-Assistant-DSH-0.2.2-rc.3-v3.0.0.tgz
```

> 说明：使用 `.tgz` 安装同样会在面板内显示当前版本、检查最新版本并提供可一键复制的锁定 Commit Git 地址及 GitHub Releases 跳转链接；如需开启**面板内原生一键热更新**，请使用下方「方式二」。

### 方式二：GitHub 市场索引 / 锁定 Commit Git 地址安装（支持面板内一键热更新）

每次发版都会同步将已预打包 EWS、移除 `prepare` 构建脚本的纯净运行时产物发布到 [`dist-0.2.2-rc3`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/dist-0.2.2-rc3) 分支，并更新 [`market`](https://github.com/FashionChen111/Mail-Assistant-Plugin/tree/market) 分支上的 DSH `format: 1` 市场索引：

- **DSH 插件市场索引地址（`market-index.json`）：**
  ```text
  https://raw.githubusercontent.com/FashionChen111/Mail-Assistant-Plugin/market/market-index.json
  ```
- **锁定 Commit 的 Git 安装地址（将 `<40-char-dist-commit-sha>` 替换为 `market-index.json` 或面板「复制 Git 安装地址」按钮提供的完整 SHA）：**
  ```text
  git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>
  ```

在 DSH **插件 → 添加插件**（或 `dsh plugin --profile <你的profile名称> add ...`）中使用该 Git 安装地址安装后，即可在插件页顶部直接点击 **检查更新 → 一键更新** 原地热更新到最新版本。

> **国内直连 / Gitee 镜像安装（无需访问 GitHub）：** 可直接填写 Gitee 镜像仓库地址 `git+https://gitee.com/chongfengshi/Mail-Assistant-Plugin.git#<40-char-dist-commit-sha>` 安装；从 Gitee 安装后，插件会自动通过 Gitee 公开接口检测新版并走同源热更新，全程不连 GitHub（本地 `.tgz` 安装在无法访问 GitHub 时也会自动回退 Gitee 检测新版）。

> **升级过程提示：** DSH 卸载旧包并重新加载新版本期间（通常约 10–30 秒），页面会暂时退出 Mail Assistant 且左侧入口图标会短暂消失，安装完成后会自动恢复；你的邮箱配置、文件夹权限规则、凭据与操作历史均会完整保留。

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

在输出中应能看到 `# == @local/dsh-exchange` 配置层及其默认的限流与触发词参数。

### 安装报错与旧版残留清理（先清再重装）

如果遇到 `failed to import: Error: ENOENT: ...\.dsh\plugins\dsh-exchange\index.js`、`unable to read tree` 或激活失败，请先清理旧版残留再重装（**不会丢失个人配置**：切勿删除 `.dsh\dsh-exchange\` 与 `.dsh\.credentials.yaml`）：

1. 在 DSH **插件 → 已安装插件** 卸载 `@local/dsh-exchange`，然后**彻底退出天问 Harness**（Windows 请右键屏幕右下角系统托盘图标退出；macOS 按 `Cmd + Q`）。
2. 按对应系统执行安全清理脚本（默认 profile 为 `twen-dsh`）：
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
3. 重新打开天问 Harness 安装最新版；若 Windows 报错 `'git' 不是内部或外部命令`，请先安装 Git for Windows（加入系统 `PATH`）并**彻底重启天问 Harness**，或直接填写离线 `.tgz` 包完整绝对路径（切勿解压）。详见 [完整安装排障与残留清理指南](./docs/TROUBLESHOOTING.zh-CN.md)。

---

## 配置指南与操作历史页面

你可以通过以下任意一种方式打开 **Mail Assistant 邮箱助理** 页面：
- 左上角全局面板直接点击 **Mail Assistant** 快捷入口（位于 `插件` / `自动化任务` 下方）
- 左下角 **更多 → 设置 → Mail Assistant**
- 左上角 **插件 → 已安装插件 → Mail Assistant 邮箱助理**

### 1.「配置与权限」标签页

1. **顶部版本与检查更新栏**：显示当前运行版本（`v2.x.y`）并可点击 **更新内容** 回看当前版本变更说明；自动从 GitHub 市场索引（`market-index.json`）检查最新可用版本并支持手动点击 **检查更新**；通过 Git/源安装时支持二次确认后 **一键更新**（升级重载完成后会自动弹出更新说明弹窗），`.tgz` 本地包安装时提供可复制的锁定 Git 安装地址与 GitHub Releases 下载入口。
2. **顶部紧急访问锁定栏（跨标签页与双来源常驻）**：点击 **立即紧急锁定** 后立即阻断 Agent 所有邮箱工具调用（返回 `PERM_001`），随时可解除。
3. **邮箱读取来源与连接**：互斥切换两种来源：
   - **联网 Exchange (EWS)**：填写 HTTPS **EWS 地址**（如 `https://exchange.company.com/EWS/Exchange.asmx`）、**登录账号（邮箱或 AD 域账号，非显示姓名）**、**域（可选，使用邮箱登录时可留空）** 与 **密码**（也可通过环境变量 `DSH_EXCHANGE_PASSWORD` 提供）。
   - **本地 Outlook (macOS)**：仅需填写本机 macOS 版 Microsoft Outlook 中唯一匹配的 Exchange 邮箱地址（独立存储，首次切换可复用 EWS 邮箱），不要求 EWS 地址与密码、不访问密码服务；首次使用需授予 macOS 自动化权限，仅读取已同步内容，由 Outlook 客户端自行同步。
4. **连接并加载文件夹 / 读取本地 Outlook 文件夹**：校验当前来源并拉取完整邮件文件夹目录树（切换来源或账号会自动清理旧目录树、丢弃迟到的响应，并签发短期探测凭证以支持同一次表单内对新账号完成显式授权）。
5. **文件夹权限控制**：按来源与邮箱身份分别记住各自授权；首次切换或更换账号默认重置为空白名单（拒绝所有目录）并提示重新授权，加载当前账号目录后可切换 **白名单** 或 **黑名单** 模式并勾选目标文件夹（勾选父目录时界面会自动级联勾选子目录，保证保存的目录路径明确透明）。切换到新来源或新邮箱时需重新授权目录，本地 Outlook 模式下执行草稿操作还需授权「草稿箱」。
6. **本地备份（配置页内紧凑卡片）**：将当前允许访问目录中的邮件以无损原始 `.eml` 格式归档至本机（`0600` 原子写入 `<本地备份目录>/<邮箱目录>/<YYYY-MM>/<日期>_<主题>_<短哈希>.eml`），可直接拖入 Microsoft Outlook 恢复：
   - **权限复用与只增不删**：复用上方 **文件夹权限控制** 与 **紧急访问锁定**（启动前与分页/下载前实时复核），并采用**只增不删（retention-only）**策略——Exchange 服务器端移动或删除邮件不会删除本地已备份的 `.eml` 文件。
   - **双键增量去重**：在备份目录下维护 `.mail-assistant-backup-index.jsonl`（`0600`），按 `emailId` 与 `internetMessageId` 双键去重——已在本地的邮件（包括服务器端跨目录移动后的邮件）自动跳过；若本地 `.eml` 被删除则自动补回。
   - **手动与定时执行**：可设置 **本地备份目录**（默认 `~/Mail-Assistant-Backup`，支持 `~/`，拒绝文件系统根目录）、**备份范围**（`全部历史邮件`、`近 90 天`、`近 365 天`）与 **自动备份频率**（`关闭（仅手动备份）`、`每 6 小时`、`每天`、`每周`，支持本地执行时间与每周执行日）。支持点击 **立即备份** / **停止** 查看实时进度；定时任务在 DSH 运行期间按本地时钟自动执行，若错过计划窗口将在下次启动时自动补跑一次（遇瞬时 `NET_001` 网络错误按 15 分钟间隔自动重试最多 2 次）。
7. **快捷入口开关**：随时开启或隐藏左上角全局面板中的 **Mail Assistant** 快捷入口，跨设置/插件/主页面实时同步。
8. **保存**：配置原子写入（`0600`），下一次 Agent 工具调用即刻生效，并同步更新本地备份定时策略。

### 2.「Agent 操作历史」标签页

切换到 **Agent 操作历史** 标签页即可随时回溯 Agent 对邮箱执行的每一步操作：

- **概览指标卡**：一目了然展示总操作数、阅读邮件次数、草稿操作次数及拦截/失败次数。
- **分类筛选与搜索**：支持按 `全部`、`阅读邮件`、`草稿箱`、`搜索浏览`、`智能分析`、`整理操作`、`拦截 / 失败` 一键过滤，并支持按主题、发件人、文件夹、项目名或工单号搜索。
- **平滑兼容旧版审计记录**：升级后自动合并展示历史 `audit.jsonl` 中的既有记录（标注 `基础审计`），本地备份记录已独立归入「备份历史」标签页，互不混杂。
- **二次确认清空历史**：点击 **清空历史** 仅通过 `clearedAt` 水位线隐藏界面展示记录，底层 `audit.jsonl` 安全审计日志保持完好无损。

### 3.「备份历史」标签页

切换到 **备份历史** 标签页（或在配置页 **本地备份** 卡片中点击 **查看历史**），即可回溯每一次手动与定时本地 `.eml` 备份的执行记录：

- **概览指标卡**：展示总次数、累计新增封数、累计体积与异常次数（`部分成功` / `失败` / `已拦截`）。
- **筛选、搜索与失败明细**：支持按 `全部`、`手动`、`定时`、`成功`、`部分成功`、`失败 / 停止` 筛选，按备份目录、范围、错误码或失败目录搜索；部分成功记录支持展开 **失败明细** 查看具体目录与原因（如 `ATT_001` 超限），绝不记录邮件正文、主题或密码。
- **独立存储与旧版兼容**：记录保存在 `$DSH_HOME/dsh-exchange/backup-history.jsonl`（`0600` 权限，滚动保留最新 200 条），并平滑合并显示历史 `audit.jsonl` 中既有的 `local_backup` 记录（标注 `基础审计`）。
- **非破坏性二次确认清空**：点击 **清空历史** 仅写入 `clearedAt` 展示水位线，绝不删除已备份的 `.eml` 文件、`.mail-assistant-backup-index.jsonl` 去重索引、`backup-status.json` 定时计划槽位或底层 `audit.jsonl`。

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

在任意 DSH 对话框中输入 `@mail`（或从 `@` 快捷菜单选择 `mail`）：

- `@mail 看下最近 Widevine 的邮件，support 三天没回，帮我起草一封温柔客气的提醒草稿`
- `@mail 看下最近 AirPlay2 周期情况的邮件，汇总当前项目的计划排期`
- `@mail 看下最近 Jira 有没有什么和我相关的工单通知`
- `@mail 汇总最近 7 天的邮件，列出我的待办事项`

同一会话的后续追问会自动保持 `exchange_*` 工具可用；未输入 `@mail` 的其他会话完全隔离，不会暴露任何邮箱工具。

---

## 工具能力速查表（17 个工具）

| 工具名称 | 优先级 | 功能说明 |
| --- | --- | --- |
| `exchange_list_folders` | P0 | 列出邮箱文件夹目录树（仅返回 `path`、`name`、`readable`，不暴露内部 ID 或未读数） |
| `exchange_search_emails` | P0 | 在指定目录或全部有权限目录中搜索邮件（支持留空/`"*"` 跨可读目录聚合，支持主题/发件人/收件人/抄送/关键词/仅含附件与日期筛选，均受权限策略约束） |
| `exchange_read_email` | P0 | 读取邮件完整正文（纯文本/HTML）、头部与附件元信息（读取前实时复核所属目录权限） |
| `exchange_list_recent_emails` | P0 | 跨所有可读文件夹聚合近期邮件并按时间倒序合并（支持 1–90 天） |
| `exchange_save_draft` | P0 | 保存新草稿至当前来源的草稿箱（`in_reply_to` 仅在 EWS 下写入回复头，本地 Outlook 无法写入只读头部；绝不发送） |
| `exchange_reply_draft` | P0 | 在原邮件基础上创建原生回复 / 全部回复草稿（保留引用历史与默认收件人；省略 `subject` 覆盖可保留原生会话，变更主题可能导致 macOS Outlook 拆分会话；绝不发送） |
| `exchange_update_draft` | P0 | 按字段局部更新已有草稿 |
| `exchange_delete_draft` | P0 | 删除已有草稿（移至「已删除项目」） |
| `exchange_get_thread` | P1 | 按时间与 `References` 重建完整邮件会话线程（若线程中任一邮件处于受限目录则整体拒绝） |
| `exchange_parse_jira_notifications` | P1 | 启发式提取近期 Jira 通知邮件中的工单号、状态流转、负责人、优先级与最新评论 |
| `exchange_extract_todos` | P1 | 启发式提取待办事项、截止日期、回复诉求及原文上下文 `context` |
| `exchange_summarize_project` | P1 | 汇总认证项目时间线、阻塞问题与下一步行动，每条结论均关联可追溯的 `source_email_id` |
| `exchange_download_attachment` | P1 | 下载 ≤ 25 MiB 附件并清洗文件名（≤ 1 MiB 时同时返回 `content_base64`） |
| `exchange_save_email` | P1 | 将指定邮件按原始 RFC 822（`.eml`）格式保存至本地磁盘（上限由 `max_email_export_mb` 控制，默认 50 MiB，`0600` 权限），可选通过 `include_attachments: true` 同步保存非内嵌附件 |
| `exchange_move_email` | P1 | 在两个均有权限的文件夹之间移动邮件 |
| `exchange_mark_email` | P1 | 标记邮件为已读/未读，或添加/取消星标 |
| `exchange_delete_email` | P1 | 将邮件移至「已删除项目」（传入 `permanent: true` 永远拒绝并返回 `PERM_001`） |

> **草稿与本地 Outlook 使用说明：** 如需保留原生会话，请使用 `exchange_reply_draft` 并省略 `subject` 覆盖（修改主题虽保留引用历史，但可能导致 macOS Outlook 将草稿拆分到新会话）。本地 Outlook 模式下，普通草稿的 `in_reply_to` 无法写入只读头部（创建或修改同主题关联回复请使用 `exchange_reply_draft`），草稿仅保存于本机草稿箱并由 Outlook 自行同步，且草稿操作需授权「草稿箱」（切换新来源或新邮箱时亦需重新授权目录）。

---

## 错误码说明

| 错误码 | 含义 | 重试策略 |
| --- | --- | --- |
| `AUTH_001` | 凭据无效、密码过期或账号被锁定 | 不重试 |
| `EMAIL_001` | 邮件、附件或文件夹不存在 | 不重试 |
| `PERM_001` | 文件夹无权限、已开启紧急锁定、路径存在歧义或尝试永久删除 | 不重试 |
| `NET_001` | 非 HTTPS 地址、DNS 解析失败、TLS 证书校验失败、连接异常或超时 | 不重试 |
| `RATE_001` | Exchange 服务器繁忙或触发限流（`429` / `503` / `ErrorServerBusy`） | 指数退避重试 3 次（`1s` / `2s` / `4s`） |
| `ATT_001` | 附件体积超过 25 MiB 上限、`.eml` 邮件导出超过 `max_email_export_mb` 上限（默认 50 MiB），或条目附件缺少可下载 MIME 内容 | 不重试 |

---

## 本地开发与测试

```bash
# 安装依赖
npm install

# 运行完整单元测试（node --test）
npm test

# 运行本地 HTTPS + NTLM + gzip + SOAP 协议级集成测试
npm run test:integration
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
