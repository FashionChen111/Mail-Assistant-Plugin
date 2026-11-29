import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createMailServer } from './mcp.js'

createMailServer().connect(new StdioServerTransport()).catch(() => {
  console.error('Unable to start Mail Assistant Exchange MCP.')
  process.exitCode = 1
})
