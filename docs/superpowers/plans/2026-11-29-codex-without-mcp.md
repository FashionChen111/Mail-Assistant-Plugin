# Codex Mail Assistant without MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Codex Desktop 保留 15 项邮箱操作和 `@mail` 启用流程，移除 MCP 运行时。

**Architecture:** Skill 通过本地 Node.js 命令调用共享 EWS 工具定义。Codex 钩子验证会话并给单条命令签发一次性凭据，命令自行核验后读取原有配置和调用 EWS。

**Tech Stack:** Node.js、Codex Desktop Skills 和 Hooks、esbuild、现有 EWS + NTLM。

**Spec:** [Codex Mail Assistant 无 MCP 设计](../specs/2026-11-29-codex-without-mcp-design.md)

## Global Constraints

- 仅在 `codex` 分支实施，DSH 分支和 DSH 插件接口保持原状。
- 使用 Node.js 22.19 或 24 及以上版本，沿用现有依赖和锁文件，不增加依赖。
- 沿用 `~/.mail-assistant-ews`、账号凭据、目录权限、紧急锁定和两类历史记录。
- 继续支持原来的 15 项操作。草稿由用户审阅和发送，删除可恢复，附件保存到独立的临时目录。

## Review Focus

- 输入邮箱地址或 `@mail2`，钩子保持未启用。
- 新会话、分叉和委派子代理拿不到已启用会话的调用凭据。
- 带单引号、换行和 Shell 字符的草稿按原文解析，拼接了命令的调用拿不到凭据。
- 凭据绑定会话、调用、操作及原始 JSON，并发重放只有一次成功，超时凭据失效。
- 没有受信任钩子的直接执行，以及账号紧急锁定，均在联系 EWS 前停止。

---

### Task 1: 本地命令和授权

**Files:**

- Create `adapters/codex/cli.js` and `adapters/codex/cli-entry.js`.
- Modify `adapters/codex/session-access.js` and `adapters/codex/hook.js`.
- Remove `adapters/codex/mcp.js` and `adapters/codex/server.js`.
- Test `tests/unit/codex.test.js` and `tests/unit/tools.test.js`.

**Interfaces:**

- Consumes `createExchangeTools({ config, ...storage, clientFactory })` and `createCodexStorage(dataDir)`.
- Produces `runMailHook(input, dataDir, cliPath)` returning Codex hook output or `undefined` and `consumeCommandGrant(dataDir, { threadId, callId, name, payload, token })` returning `Promise<boolean>`.
- Produces `runMailCommand(argv, { dataDir, clientFactory, threadId, callId, signal })` returning `Promise<{ exitCode, output }>`. Output is `{ ok: true, tools }`, `{ ok: true, result }` or `{ ok: false, error, message }`. `LOCAL_ACCESS_REQUIRED` also includes `data_dir`.

- [x] **Step 1: 替换 MCP 合同测试。** 保留原有 EWS 替身和凭据隔离测试，改为调用命令。授权测试固定关键结果如下。

  ```js
  assert.deepEqual(describe.output.tools.map(tool => tool.name), TOOL_NAMES)
  assert.equal((await run([name, payload])).output.error, 'PERM_001')
  assert.equal((await run([name, changedPayload, token])).output.error, 'PERM_001')
  assert.equal((await run([name, payload, token], { threadId: 'forked-thread' })).output.error, 'PERM_001')
  assert.equal((await run([name, payload, token], { callId: 'call-2' })).output.error, 'PERM_001')
  assert.deepEqual(concurrent.map(result => result.exitCode).sort(), [0, 1])
  assert.equal(ewsRequests, 1)
  ```

  另断言 `user@mail.example @mail2`、新会话、分叉和带 `agent_id` 或 `agent_type` 的会话得不到凭据，尾随命令和非对象 JSON 得不到凭据，16 分钟前签发的凭据返回 `PERM_001`。15 项合同测试中校验含单引号、换行和 Shell 字符的草稿正文、附件内容及紧急锁定。

- [x] **Step 2: 运行红灯检查。** `node --test tests/unit/codex.test.js tests/unit/tools.test.js` 应因本地命令尚未实现而失败。
- [x] **Step 3: 实现授权和命令。** 钩子只识别正则约束下的单条、精确路径命令，用随机 24 字节的 base64url 凭据重写调用。凭据文件名哈希包含会话 ID、调用 ID、操作、原始 JSON 和凭据本身，独占创建，消费时以原子重命名认领后删除。命令从 Codex 环境读取会话和调用 ID，保留参数和结果校验、禁止指定附件保存路径并输出一行 JSON。
- [x] **Step 4: 运行绿灯检查。** `node --test tests/unit/codex.test.js tests/unit/tools.test.js` 应全部通过。安装包接线完成后与任务 2 一起提交。

### Task 2: 接入桌面插件并验收

**Files:**

- Modify `adapters/codex/plugin/.codex-plugin/plugin.json`, `adapters/codex/plugin/hooks/hooks.json`, `adapters/codex/plugin/skills/mail-assistant-ews/SKILL.md`, `adapters/codex/plugin/skills/setup/SKILL.md`, `adapters/codex/README.md` and `scripts/build-codex.mjs`.
- Modify `package.json` and `package-lock.json`. Remove `adapters/codex/plugin/.mcp.json`.

**Interfaces:**

- Consumes `cli-entry.js` bundled as `mail.mjs`, `hook.js` bundled as `hook.mjs`, and the unchanged `settings.mjs`.
- Produces an installable local marketplace in `dist/codex` and a versioned release archive with checksums.

- [x] **Step 1: 检查旧安装包。** 将以下断言应用到构建产物，旧包应在版本和命令入口上失败。

  ```js
  assert.equal(manifest.version, '2.0.0')
  assert.equal(manifest.requires_local_executor, true)
  assert.equal(manifest.mcpServers, undefined)
  assert.equal(await exists('mail.mjs'), true)
  assert.equal(await exists('.mcp.json'), false)
  ```

- [x] **Step 2: 接入安装包。** 清单启用 `requires_local_executor`，钩子的命令匹配为 `^Bash$`。将 Skill 及安装说明切到 `mail.mjs`，从构建和依赖锁移除 MCP。
- [x] **Step 3: 验证构建和设置页。** `npm run codex:build` 后包断言通过，`npm test` 通过。用 `env -u DSH_EXCHANGE_TEST_URL -u DSH_EXCHANGE_PASSWORD npm run test:integration` 运行本机设置集成测试。
- [x] **Step 4: 隔离验收桌面运行时。** 在临时 `CODEX_HOME` 安装并从 1.0.0 升级，检查 `plugin/read` 中 `mcpServers` 为空。使用本机桌面运行时和模拟模型发起命令，启用会话和同一会话的追问到达本地账号检查并返回 `AUTH_001`。新会话和分叉被拒绝。
- [x] **Step 5: 打包和提交。** 生成 ZIP、tar.gz 和 SHA-256 清单。核对解包后的插件入口及校验和。检查 `git diff --check` 和分支引用，在 `codex` 本地提交 `feat(codex): 改用本地命令接入 Exchange`。

### 复核修订

- [x] 数据目录不可写时断言命令返回 `LOCAL_ACCESS_REQUIRED` 和目录路径，EWS 请求计数保持原值。
- [x] 拼错可选参数 `readable_only` 时断言返回 `INVALID_ARGS`，EWS 请求计数保持原值。
- [x] 在桌面运行时的工作区外设置测试数据目录，断言单次文件和网络权限审批后到达账号检查。更新使用说明并从最终构建重新打包。
