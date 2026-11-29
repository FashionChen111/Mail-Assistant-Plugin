import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { defaultState, getPassword } from '../../src/state.js'

const localWrites = new Map()

function serializeLocalWrites(path) {
  return async (operation) => {
    const previous = localWrites.get(path) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(path, '', { flag: 'wx', mode: 0o600 }).catch((err) => {
        if (err.code !== 'EEXIST') throw err
      })
      const { DatabaseSync } = await import('node:sqlite')
      const lock = new DatabaseSync(path)
      try {
        // A crashed process releases SQLite's lock without leaving a stale lock file.
        lock.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
        return await operation()
      } finally {
        lock.close()
      }
    })
    localWrites.set(path, current)
    try {
      return await current
    } finally {
      if (localWrites.get(path) === current) localWrites.delete(path)
    }
  }
}

export function mailDataDir() {
  return resolve(process.env.MAIL_ASSISTANT_EWS_DATA_DIR || join(homedir(), '.mail-assistant-ews'))
}

export function createCodexStorage(dataDir) {
  const credentialDir = join(dataDir, 'credentials')

  function credentialContext(account) {
    const fields = ['serverUrl', 'email', 'username', 'domain'].map(field => account[field]?.trim() ?? '')
    const key = createHash('sha256').update(JSON.stringify(fields)).digest('hex')
    const path = join(credentialDir, key)
    return {
      credentials: {
        async readRecord() {
          try {
            return { kind: 'api-key', key: await readFile(path, 'utf8') }
          } catch (err) {
            if (err.code !== 'ENOENT') throw err
          }
        },
        async modifyRecord(_key, update) {
          const record = await update()
          await mkdir(credentialDir, { recursive: true, mode: 0o700 })
          const temporaryPath = `${path}.${randomUUID()}.tmp`
          try {
            await writeFile(temporaryPath, record.key, { mode: 0o600, flag: 'wx' })
            await rename(temporaryPath, path)
          } finally {
            await rm(temporaryPath, { force: true })
          }
        },
        async deleteRecord() {
          await rm(path, { force: true })
        },
      },
    }
  }

  return {
    statePath: join(dataDir, 'state.json'),
    auditPath: join(dataDir, 'audit.jsonl'),
    activityPath: join(dataDir, 'activity.jsonl'),
    initialState: () => {
      const state = defaultState()
      state.access.mode = 'whitelist'
      return state
    },
    serializeActivityWrites: serializeLocalWrites(join(dataDir, 'activity-lock.sqlite')),
    serializeStateWrites: serializeLocalWrites(join(dataDir, 'settings-lock.sqlite')),
    credentialContext,
    getPasswordFn: (_ctx, account) => getPassword(credentialContext(account), {}),
  }
}
