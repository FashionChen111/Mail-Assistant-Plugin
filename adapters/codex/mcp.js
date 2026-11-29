import { ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { resolveConfig } from '../../src/config.js'
import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import { createExchangeTools } from '../../src/tools/index.js'
import { consumeToolGrant } from './session-access.js'
import { createCodexStorage, mailDataDir } from './storage.js'

const readOnly = new Set([
  'exchange_list_folders', 'exchange_search_emails', 'exchange_list_recent_emails', 'exchange_get_thread',
  'exchange_parse_jira_notifications', 'exchange_extract_todos', 'exchange_summarize_project',
])
const destructive = new Set(['exchange_delete_draft', 'exchange_delete_email', 'exchange_move_email'])
const attachment = 'exchange_download_attachment'

function mcpTool(tool) {
  const properties = { ...tool.parameters.properties }
  // The MCP server runs outside the model's workspace sandbox. EWS downloads use private temporary directories.
  if (tool.name === attachment) delete properties.save_path
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: { ...tool.parameters, properties, additionalProperties: false },
    outputSchema: tool.output.schema,
    annotations: {
      readOnlyHint: readOnly.has(tool.name),
      destructiveHint: destructive.has(tool.name),
      openWorldHint: true,
    },
  }
}

export function createMailServer({ dataDir = mailDataDir(), clientFactory } = {}) {
  const config = resolveConfig({ data_dir: dataDir })
  const tools = createExchangeTools({ config, ...createCodexStorage(dataDir), clientFactory })
  const byName = new Map(tools.map(tool => [tool.name, tool]))
  const server = new Server({ name: 'mail-assistant-ews', version: '1.0.0' }, {
    capabilities: { tools: {} },
    instructions: 'Use Exchange tools only in a Codex conversation where the user typed @mail. Save email drafts for human review in Outlook or OWA. Mail cannot be sent or permanently deleted.',
  })

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(mcpTool) }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const tool = byName.get(params.name)
    try {
      if (!tool) throw new ToolArgsError(['Unknown Exchange tool'])
      if (!await consumeToolGrant(dataDir, tool.name, params._meta)) {
        throw new ExchangeError(ERROR_CODES.PERM_001, '请先在当前 Codex 会话输入 @mail，并在 Codex 中信任 Mail Assistant 钩子。')
      }
      const args = params.arguments ?? {}
      if (tool.name === attachment && Object.hasOwn(args, 'save_path')) {
        throw new ToolArgsError(['Codex 将附件保存到独立临时目录，请省略 save_path'])
      }
      const result = await tool.execute(args, { signal })
      if (validateJsonSchemaValue(tool.output.schema, result, 'result').length > 0) {
        throw new Error('Invalid Exchange tool result')
      }
      return { content: tool.output.render(args, result), structuredContent: result }
    } catch (err) {
      if (signal.aborted) throw err
      const failure = err instanceof ToolArgsError || err instanceof ExchangeError
        ? { error: err.code, message: err.message }
        : { error: 'INTERNAL_ERROR', message: 'Exchange 操作失败，请查看本机操作历史。' }
      return { isError: true, content: [{ type: 'text', text: JSON.stringify(failure) }] }
    }
  })
  return server
}
