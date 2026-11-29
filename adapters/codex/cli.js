import { sep } from 'node:path'
import { ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { resolveConfig } from '../../src/config.js'
import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { createExchangeTools } from '../../src/tools/index.js'
import { activationRequired, consumeCommandGrant } from './session-access.js'
import { createCodexStorage, mailDataDir } from './storage.js'

const attachment = 'exchange_download_attachment'

function inputSchema(tool) {
  const properties = { ...tool.parameters.properties }
  if (tool.name === attachment) delete properties.save_path
  return { ...tool.parameters, properties, additionalProperties: false }
}

export async function runMailCommand(argv, { dataDir = mailDataDir(), clientFactory, threadId, callId, signal } = {}) {
  try {
    const config = resolveConfig({ data_dir: dataDir })
    const tools = createExchangeTools({ config, ...createCodexStorage(dataDir), clientFactory })
    if (argv.length === 1 && argv[0] === '--describe') {
      const descriptions = tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: inputSchema(tool) }))
      return { exitCode: 0, output: { ok: true, tools: descriptions } }
    }

    const [name, payload, token] = argv
    const tool = tools.find(candidate => candidate.name === name)
    if (!tool || argv.length > 3 || typeof payload !== 'string') {
      throw new ToolArgsError(['请提供 Exchange 操作名和 JSON 对象。使用 --describe 查看参数。'])
    }
    if (!await consumeCommandGrant(dataDir, { threadId, callId, name, payload, token })) {
      throw new ExchangeError(ERROR_CODES.PERM_001, activationRequired)
    }

    const args = JSON.parse(payload)
    if (tool.name === attachment && Object.hasOwn(args, 'save_path')) {
      throw new ToolArgsError(['Codex 将附件保存到独立临时目录，请省略 save_path'])
    }
    const violations = validateJsonSchemaValue(inputSchema(tool), args, 'arguments')
    if (violations.length > 0) throw new ToolArgsError(violations)

    const result = await tool.execute(args, { signal })
    if (validateJsonSchemaValue(tool.output.schema, result, 'result').length > 0) {
      throw new Error('Invalid Exchange tool result')
    }
    return { exitCode: 0, output: { ok: true, result } }
  } catch (err) {
    if (['EACCES', 'EPERM', 'EROFS'].includes(err?.code) && typeof err.path === 'string'
      && (err.path === dataDir || err.path.startsWith(`${dataDir}${sep}`))) {
      return {
        exitCode: 1,
        output: {
          ok: false,
          error: 'LOCAL_ACCESS_REQUIRED',
          message: '邮箱命令无法访问本机数据目录。请通过 Codex 审批本次操作所需的权限。',
          data_dir: dataDir,
        },
      }
    }
    const output = err instanceof ToolArgsError || err instanceof ExchangeError
      ? { ok: false, error: err.code, message: err.message }
      : { ok: false, error: 'INTERNAL_ERROR', message: 'Exchange 操作失败，请查看本机操作历史。' }
    return { exitCode: 1, output }
  }
}
