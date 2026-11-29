import { createHash } from 'node:crypto'
import { access, mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { containsMailTrigger } from '../../src/mention.js'
import { EXCHANGE_SYSTEM_PROMPT, TOOL_NAMES } from '../../src/tools/index.js'

const namespace = 'mcp__mail_assistant_ews__'
const exchangeTools = new Set(TOOL_NAMES.map(name => `${namespace}${name}`))
const grantTtlMs = 15 * 60_000

function accessPath(dataDir, kind, ...ids) {
  const key = createHash('sha256').update(JSON.stringify(ids)).digest('hex')
  return join(dataDir, 'session-access', kind, key)
}

async function mark(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  try {
    await writeFile(path, '', { mode: 0o600, flag: 'wx' })
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  }
}

async function isMarked(path) {
  try {
    await access(path)
    return true
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}

function validId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 256
}

export async function runMailHook(input, dataDir) {
  if (!validId(input?.session_id) || input.agent_id != null || input.agent_type != null) return
  const session = accessPath(dataDir, 'sessions', input.session_id)

  if (input.hook_event_name === 'UserPromptSubmit') {
    if (containsMailTrigger(input.prompt)) await mark(session)
    if (await isMarked(session)) {
      return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: EXCHANGE_SYSTEM_PROMPT } }
    }
  }

  if (input.hook_event_name === 'PreToolUse' && exchangeTools.has(input.tool_name)
    && validId(input.tool_use_id) && await isMarked(session)) {
    await mark(accessPath(dataDir, 'calls', input.session_id, input.tool_use_id, input.tool_name))
  }
}

export async function consumeToolGrant(dataDir, name, meta) {
  if (!validId(meta?.sessionId) || meta.sessionId !== meta.threadId || !validId(meta.callId)) return false
  const path = accessPath(dataDir, 'calls', meta.sessionId, meta.callId, `${namespace}${name}`)
  try {
    const grant = await stat(path)
    // Only one caller can unlink the grant even when separate Codex processes race.
    await unlink(path)
    return Date.now() - grant.mtimeMs <= grantTtlMs
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}
