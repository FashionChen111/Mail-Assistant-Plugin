import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { access, mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { containsMailTrigger } from '../../src/mention.js'
import { EXCHANGE_SYSTEM_PROMPT, TOOL_NAMES } from '../../src/tools/index.js'

const exchangeTools = new Set(TOOL_NAMES)
// shortcut: abandoned grants expire in place, prune them if canceled calls leave substantial residue.
const grantTtlMs = 15 * 60_000
export const activationRequired = '请先在当前 Codex 会话输入 @mail，并在 Codex 中信任 Mail Assistant 钩子。'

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

export async function runMailHook(input, dataDir, cliPath) {
  if (!validId(input?.session_id)) return
  const isDelegated = input.agent_id != null || input.agent_type != null
  const session = accessPath(dataDir, 'sessions', input.session_id)
  const prefix = `node '${cliPath.replaceAll("'", "'\"'\"'")}'`

  if (input.hook_event_name === 'UserPromptSubmit' && !isDelegated) {
    if (containsMailTrigger(input.prompt)) await mark(session)
    if (await isMarked(session)) {
      return {
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: [
            EXCHANGE_SYSTEM_PROMPT,
            `Use the Mail Assistant skill for the local command syntax. Start each Exchange command with: ${prefix}`,
            `Mail Assistant data directory: ${dataDir}`,
          ].join('\n'),
        },
      }
    }
  }

  if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Bash' || !validId(input.tool_use_id)) return
  const command = input.tool_input?.command
  if (typeof command !== 'string' || !command.startsWith(`${prefix} `)) return
  const syntax = command.slice(prefix.length + 1)
  const match = /^(exchange_[a-z_]+) '([^'\r\n]*)'$/.exec(syntax)
  if (!match || match[0] !== syntax || !exchangeTools.has(match[1])) return
  const [, name, payload] = match
  try {
    const args = JSON.parse(payload)
    if (!args || typeof args !== 'object' || Array.isArray(args)) return
  } catch {
    return
  }

  if (isDelegated || !await isMarked(session)) {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: isDelegated ? 'Mail Assistant 仅可在用户直接启用的会话中使用。' : activationRequired,
      },
    }
  }

  const token = randomBytes(24).toString('base64url')
  const grantPath = accessPath(dataDir, 'command-grants', input.session_id, input.tool_use_id, name, payload, token)
  await mkdir(dirname(grantPath), { recursive: true, mode: 0o700 })
  await writeFile(grantPath, '', { mode: 0o600, flag: 'wx' })
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { command: `${command} ${token}` },
    },
  }
}

export async function consumeCommandGrant(dataDir, { threadId, callId, name, payload, token }) {
  if (!validId(threadId) || !validId(callId)) return false
  if (typeof token !== 'string' || token.length !== 32 || /[^A-Za-z0-9_-]/.test(token)) return false
  const path = accessPath(dataDir, 'command-grants', threadId, callId, name, payload, token)
  const claimed = `${path}.${randomUUID()}`
  try {
    // Concurrent unlinks can both succeed on macOS. Moving the file claims it first.
    await rename(path, claimed)
    const grant = await stat(claimed)
    await unlink(claimed)
    return Date.now() - grant.mtimeMs <= grantTtlMs
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}
