# Mail Assistant 安装排障与旧版残留清理指南

> 如果你在 **天问 Harness（DSH）** 中安装、升级或启用 `@local/dsh-exchange`（Mail Assistant 邮箱助理）时报错，请先按本指南清理旧版本遗留文件或坏链接，再重新安装最新版本。

---

## 0. 先看安全须知（哪些文件千万不要删）

按本文步骤清理 **只会删除坏掉的插件包/符号链接残留**，**不会丢失你的个人邮箱配置与历史记录**。下面两个目录/文件请务必保留：

| 平台 | 个人配置、权限规则与操作历史（保留） | 宿主加密凭据库（保留） |
| :--- | :--- | :--- |
| **Windows** | `C:\Users\<你的用户名>\.dsh\dsh-exchange\` | `C:\Users\<你的用户名>\.dsh\.credentials.yaml` |
| **macOS** | `~/.dsh/dsh-exchange/` | `~/.dsh/.credentials.yaml` |

> **切勿整个删除 `.dsh\` 根目录**，否则已保存的 Exchange 地址、文件夹白/黑名单规则与密码需要重新配置。

---

## 1. 常见安装 / 启用报错速查表

| 报错关键词 | 根本原因 | 对应处理方式 |
| :--- | :--- | :--- |
| `failed to import: Error: ENOENT: ...\.dsh\plugins\dsh-exchange\index.js` | 之前安装过本地目录版（或手动解压在 `.dsh\plugins\dsh-exchange`），残留了失效的 `file:`/`link:` 依赖或目录链接 | 按 **第 2 节** 清理残留后再重装 |
| `ERR_PNPM_GIT_FETCH_FAILED` 且提示 `'git' 不是内部或外部命令...`（或控制台乱码 `'git' ڲⲿ...`） | 使用 Git 地址安装，但 Windows 电脑未安装 Git、未把 `git.exe` 加入 `PATH`，或装完 Git 后未重启天问 Harness | 先看 **第 3 节**（或改用免 Git 的离线 `.tgz` 包安装） |
| `ERR_PNPM_GIT_FETCH_FAILED` 且提示 `fatal: unable to read tree (<commit>)` | 填写的 Commit SHA 不存在、或所用镜像尚未同步到该版本 | 核对使用最新 Gitee/GitHub 锁定 Commit 地址或改用 `.tgz` |
| `not a package name the registry accepts` | 路径使用了 `~/` 简写（如 `~/Downloads/...`），或粘贴路径两端带了多余引号/空格 | 改为系统完整绝对路径且不要带引号 |
| `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` | 安装时直接填写了源码分支（如 `https://.../Mail-Assistant-Plugin.git` 没带 `#<commit>`），触发 `pnpm` 拦截 `prepare` 构建脚本 | 请使用预打包 `dist-0.2.2-rc3` 的锁定 Commit 地址或 `.tgz` |
| 已完成配置或曾经用过老版 `.tgz`，点击更新报连接超时 | 无法直连 GitHub | 国内同事请使用 **Gitee 镜像地址** 或联系管理员提供 `.tgz` |

---

## 2. 标准残留垃圾文件清理步骤（清理前先卸载退出）

无论遇到哪种 `ENOENT`、`cannot find module`、激活失败或重复覆盖异常，**按顺序执行以下 3 步**：

### 第一步：在 DSH 内卸载旧版并彻底退出客户端

1. 打开天问 Harness → **插件 → 已安装插件**。
2. 如果列表中能看到 **Mail Assistant（`@local/dsh-exchange`）**，先点击 **卸载 / 移除**。
3. **彻底退出天问 Harness**（重要：Windows 请**右键点击屏幕右下角系统托盘图标 → 退出**，不要只点窗口右上角 `×` 最小化；macOS 请按 `Cmd + Q` 完全退出）。

---

### 第二步（Windows）：清理旧版残留垃圾文件

#### 方式 A：PowerShell 一键安全清理脚本（推荐）

按 `Win + X` 打开 **Windows PowerShell（或终端）**，完整复制粘贴下面整段脚本并回车（默认操作 `twen-dsh` 配置；如有其他 profile 名称请修改第 1 行的 `$ProfileName`）：

```powershell
$ProfileName = "twen-dsh"
$DshHome = Join-Path $env:USERPROFILE ".dsh"
$ProfileDir = Join-Path $DshHome "profiles\$ProfileName"

# 1. 删除常见的旧版手动目录 .dsh\plugins\dsh-exchange
$LegacyPluginDir = Join-Path $DshHome "plugins\dsh-exchange"
if (Test-Path $LegacyPluginDir) {
  Remove-Item -Recurse -Force $LegacyPluginDir
  Write-Host "[已清理] 旧版残留目录: $LegacyPluginDir" -ForegroundColor Green
}

# 2. 删除 profile 下残留的插件包与软链接/联接点
$Targets = @(
  (Join-Path $ProfileDir "node_modules\@local\dsh-exchange"),
  (Join-Path $ProfileDir "node_modules\.pnpm\*dsh-exchange*")
)
foreach ($t in $Targets) {
  if (Test-Path $t) {
    Remove-Item -Recurse -Force $t
    Write-Host "[已清理] 依赖缓存: $t" -ForegroundColor Green
  }
}

# 3. 若 package.json 里仍残留 @local/dsh-exchange（如 file:/link: 坏路径），将其安全剔除并清理锁文件
$PkgJsonPath = Join-Path $ProfileDir "package.json"
if (Test-Path $PkgJsonPath) {
  $pkg = Get-Content $PkgJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $changed = $false
  if ($pkg.dependencies -and $pkg.dependencies.PSObject.Properties["@local/dsh-exchange"]) {
    $pkg.dependencies.PSObject.Properties.Remove("@local/dsh-exchange")
    $changed = $true
  }
  if ($pkg.dsh -and $pkg.dsh.profile -and $pkg.dsh.profile.bundles) {
    $pkg.dsh.profile.bundles = @($pkg.dsh.profile.bundles | Where-Object { $_ -ne "@local/dsh-exchange" })
    $changed = $true
  }
  if ($changed) {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($PkgJsonPath, ($pkg | ConvertTo-Json -Depth 10), $utf8NoBom)
    Write-Host "[已清理] 已从 package.json 移除 @local/dsh-exchange 残留引用" -ForegroundColor Green
  }
}

$LockFile = Join-Path $ProfileDir "pnpm-lock.yaml"
if (Test-Path $LockFile) {
  Remove-Item -Force $LockFile
  Write-Host "[已清理] 旧锁文件: $LockFile" -ForegroundColor Green
}

Write-Host "`n清理完成（个人配置与密码未受影响）。请重新打开天问 Harness 进行安装。" -ForegroundColor Cyan
```

#### 方式 B：资源管理器手动清理

如果你不方便用 PowerShell，可打开文件资源管理器，按下面路径逐项检查并删除（没有的项跳过即可）：
1. 删除 `C:\Users\<你的用户名>\.dsh\plugins\dsh-exchange`（旧版手动安装目录）。
2. 进入 `C:\Users\<你的用户名>\.dsh\profiles\twen-dsh\`：
   - 删除 `node_modules\@local\dsh-exchange` 文件夹；
   - 如果存在 `pnpm-lock.yaml`，删除它；
   - 用记事本打开 `package.json`，如果 `"dependencies"` 里还留有 `"@local/dsh-exchange": "..."`，把那一行删掉（注意检查上下行 JSON 逗号别多余）并保存；`"bundles"` 数组里有 `"@local/dsh-exchange"` 也一并删掉。

---

### 第二步（macOS）：清理旧版残留垃圾文件

打开 macOS **终端（Terminal）** 执行以下命令（默认 profile 为 `twen-dsh`；仅清理插件残留，不动 `~/.dsh/dsh-exchange/`）：

```bash
PROFILE="twen-dsh"
rm -rf "$HOME/.dsh/plugins/dsh-exchange"
rm -rf "$HOME/.dsh/profiles/$PROFILE/node_modules/@local/dsh-exchange"
rm -rf "$HOME/.dsh/profiles/$PROFILE/node_modules/.pnpm/"*dsh-exchange*
rm -f  "$HOME/.dsh/profiles/$PROFILE/pnpm-lock.yaml"

# 从 profile package.json 中安全剔除残留的 @local/dsh-exchange
node -e '
const fs = require("fs");
const p = process.env.HOME + "/.dsh/profiles/" + process.env.PROFILE + "/package.json";
if (fs.existsSync(p)) {
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  if (pkg.dependencies) delete pkg.dependencies["@local/dsh-exchange"];
  if (pkg.dsh?.profile?.bundles) pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(b => b !== "@local/dsh-exchange");
  fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n");
}
' PROFILE="$PROFILE"
```

---

### 第三步：重新打开天问 Harness 安装最新版（`v2.2.0`）

彻底清理完成并**重新启动天问 Harness** 后，进入 **插件 → 添加插件**，从下面两种方式中选一种安装即可：

1. **方式一：国内 Gitee 镜像安装（推荐，后续可在面板内一键热更新）**
   > 前提：本机已安装 Git（Windows 见第 3 节）。直接粘贴整行（勿带引号）：
   ```text
   git+https://gitee.com/chongfengshi/Mail-Assistant-Plugin.git#fc5c54926a301055f991ad84eadb93a9ab2a35e9
   ```
   *(可连 GitHub 的同事也可使用：`git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#fc5c54926a301055f991ad84eadb93a9ab2a35e9`)*

2. **方式二：离线 `.tgz` 安装包安装（免装 Git，零网络依赖）**
   > 获取 `Mail-Assistant-DSH-0.2.2-rc.3-v2.2.0.tgz` 后，**切勿解压**！直接填入它的**完整绝对路径**，例如：
   ```text
   C:\Users\<你的用户名>\Downloads\Mail-Assistant-DSH-0.2.2-rc.3-v2.2.0.tgz
   ```

---

## 3. Windows `'git' 不是内部或外部命令` 专项排查

如果日志里出现：
```text
'git' 不是内部或外部命令，也不是可运行的程序或批处理文件
```
（或编码显示为 `'git' ڲⲿҲǿеĳ`）

说明系统找不到 `git.exe`，请按以下顺序处理：
1. **确认是否安装 Git**：按 `Win + R` 输入 `cmd` 打开**原生命令提示符**（注意不是 Git Bash），输入：
   ```cmd
   git --version
   ```
2. **如果提示找不到命令**：
   - 下载安装 **Git for Windows**，安装过程中到 **“Adjusting your PATH environment”** 一步保持默认的 **“Git from the command line and also from 3rd-party software”**；
   - 如果确认已安装过但 `cmd` 里还是找不到，检查 `C:\Program Files\Git\cmd`（或实际安装目录下的 `\cmd`）是否已加入 **系统环境变量 → `Path`**。
3. **关键一步 — 彻底重启天问 Harness**：
   - 修改 `PATH` 或刚装完 Git 后，已经打开的天问 Harness 不会自动刷新环境变量！必须**右键系统托盘图标 → 完全退出 → 重新打开天问 Harness** 后再试。
4. **不想折腾装 Git**：直接跳过 Git 方式，使用第 2 节中的 **方式二（离线 `.tgz` 完整路径安装）**，同样可以正常使用全部邮箱与草稿功能。

---

## 4. 如果清理重装后仍然失败，请收集以下信息协助排查

请将以下 **3 项（不含密码，可安全发送）** 并发给插件维护者：
1. DSH 安装界面展示的完整报错 / `pnpm.log` 文件内容；
2. 当前 profile 配置文件内容：
   - Windows：`C:\Users\<你的用户名>\.dsh\profiles\twen-dsh\package.json`
   - macOS：`~/.dsh/profiles/twen-dsh/package.json`
3. 原生终端下 `git --version` 的输出截图或文本，以及本次安装时填写的字符串（确认使用的是 Git 地址还是 `.tgz` 路径）。
