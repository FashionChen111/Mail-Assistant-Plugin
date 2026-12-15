import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { createActivityLogger, readActivityHistory } from './activity.js'
import { createBackupHistoryLogger, readBackupHistory } from './backup/history.js'
import { createBackupController } from './backup/scheduler.js'
import { createLocalIndexController } from './local-index/controller.js'
import { ERROR_CODES, ExchangeError } from './errors.js'
import { createEwsClient, mapEwsError } from './ews/connection.js'
import { fetchMailFolders } from './ews/folders.js'
import {
  assertLocalOutlookSupported,
  createMailClient,
  isLocalOutlookSupported,
  mapMailError,
} from './mail-client.js'
import {
  MAIL_SOURCES,
  clearPassword,
  createDenyAllAccess,
  defaultBackupDir,
  defaultState,
  describePassword,
  getAccountAccessKey,
  getBackupSourceFingerprint,
  getRememberedAccessPolicy,
  isOutlookSource,
  normalizeBackupState,
  normalizeFolderList,
  readState,
  setPassword,
  validateBackupDir,
  validateLocalEmail,
  validateMailSource,
  validateServerUrl,
  writeState,
} from './state.js'
import { createUpdateController, readCurrentPluginVersion } from './updater.js'
import { getReleaseNote } from './changelog.js'

export const ROUTE_PATHS = Object.freeze({
  status: '/dsh-exchange/api/status',
  probe: '/dsh-exchange/api/probe',
  save: '/dsh-exchange/api/save',
  history: '/dsh-exchange/api/history',
  historyClear: '/dsh-exchange/api/history/clear',
  updateCheck: '/dsh-exchange/api/update/check',
  updateApply: '/dsh-exchange/api/update/apply',
  backupStatus: '/dsh-exchange/api/backup/status',
  backupStart: '/dsh-exchange/api/backup/start',
  backupStop: '/dsh-exchange/api/backup/stop',
  backupHistory: '/dsh-exchange/api/backup/history',
  backupHistoryClear: '/dsh-exchange/api/backup/history/clear',
  indexStatus: '/dsh-exchange/api/index/status',
  indexSync: '/dsh-exchange/api/index/sync',
})

const MAX_BODY_BYTES = 64 * 1024
const PROBE_GRANT_TTL_MS = 30 * 60 * 1000
const MAX_PROBE_GRANTS = 64

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

function sendMethodNotAllowed(res, allow) {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.setHeader('cache-control', 'no-store')
  res.end()
}

async function readBoundedJsonBody(req, res) {
  const ct = String(req.headers?.['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
  if (ct !== 'application/json') {
    sendJson(res, 415, {
      ok: false,
      error: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'content-type must be application/json',
    })
    return null
  }

  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.byteLength
      if (size > MAX_BODY_BYTES) {
        req.resume?.()
        sendJson(res, 413, {
          ok: false,
          error: 'PAYLOAD_TOO_LARGE',
          message: 'request body exceeds 64 KiB limit',
        })
        return null
      }
      chunks.push(buf)
    }
  } catch {
    sendJson(res, 400, { ok: false, error: 'BAD_REQUEST', message: 'request body unreadable' })
    return null
  }

  const text = Buffer.concat(chunks, size).toString('utf8')
  try {
    const parsed = JSON.parse(text || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { ok: false, error: 'BAD_REQUEST', message: 'JSON body must be an object' })
      return null
    }
    return parsed
  } catch {
    sendJson(res, 400, { ok: false, error: 'BAD_REQUEST', message: 'invalid JSON body' })
    return null
  }
}

function getService(ctx, name) {
  if (!ctx) return undefined
  if (typeof ctx.get === 'function') return ctx.get(name)
  return ctx[name]
}

function checkTrustFence(ctx, req, res) {
  const conn = getService(ctx, 'connection')
  if (!conn || typeof conn.requestRejection !== 'function') {
    res.statusCode = 403
    res.setHeader('cache-control', 'no-store')
    res.end()
    return true
  }
  const rejection = conn.requestRejection(req)
  if (rejection === undefined) return false
  res.statusCode = rejection
  res.setHeader('cache-control', 'no-store')
  res.end()
  return true
}

function httpStatusForError(err) {
  if (err instanceof ExchangeError) {
    if (err.code === ERROR_CODES.AUTH_001) {
      if (
        err.details?.reason === 'missing_local_email' ||
        err.details?.reason === 'invalid_local_email'
      ) {
        return 400
      }
      return 401
    }
    if (err.code === ERROR_CODES.PERM_001) return 403
    if (err.code === ERROR_CODES.RATE_001) return 429
    if (err.code === ERROR_CODES.NET_001) {
      if (
        err.details?.protocol ||
        err.details?.serverUrl !== undefined ||
        err.details?.backupDir !== undefined ||
        err.details?.reason === 'invalid_source' ||
        err.details?.reason === 'unsupported_platform'
      ) {
        return 400
      }
      return 502
    }
  }
  return 500
}

function withSourceDetails(details, source) {
  const base = details && typeof details === 'object' ? { ...details } : {}
  if (isOutlookSource(source) && !base.source) {
    base.source = source
  }
  return base
}

export function registerExchangeRoutes(
  ctx,
  {
    statePath,
    auditPath = join(dirname(statePath), 'audit.jsonl'),
    activityPath = join(dirname(statePath), 'activity.jsonl'),
    backupHistoryPath = join(dirname(statePath), 'backup-history.jsonl'),
    config,
    env = process.env,
    clientFactory = createEwsClient,
    outlookClientFactory,
    outlookNewClientFactory,
    platform = process.platform,
    updateFetchFn = globalThis.fetch,
    pluginVersion = readCurrentPluginVersion(),
    backupController,
    localIndexController,
    nowFn = () => new Date(),
  },
) {
  const webServer = getService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }

  const activityLogger = createActivityLogger(activityPath, { auditPath })
  const backupHistoryLogger = createBackupHistoryLogger(backupHistoryPath, { auditPath })
  const updater = createUpdateController({
    ctx,
    env,
    fetchFn: updateFetchFn,
    currentVersionFn: () => pluginVersion,
  })
  const ownsBackupController = !backupController
  const controller = backupController ?? createBackupController({
    ctx,
    config,
    statePath,
    statusPath: join(dirname(statePath), 'backup-status.json'),
    auditPath,
    backupHistoryPath,
    env,
    clientFactory,
    outlookClientFactory,
    outlookNewClientFactory,
    platform,
    nowFn,
  })
  const ownsLocalIndexController = !localIndexController
  const indexController = localIndexController ?? createLocalIndexController({
    ctx,
    config,
    statePath,
    env,
    clientFactory,
    platform,
    nowFn,
  })
  const disposers = []
  const probeGrants = new Map()

  const getNowMs = () => {
    const raw = nowFn()
    const d = raw instanceof Date ? raw : new Date(raw)
    const ms = d.getTime()
    return Number.isFinite(ms) ? ms : Date.now()
  }

  const pruneProbeGrants = (nowMs) => {
    for (const [token, grant] of probeGrants.entries()) {
      if (nowMs - grant.createdAtMs > PROBE_GRANT_TTL_MS) {
        probeGrants.delete(token)
      }
    }
    while (probeGrants.size >= MAX_PROBE_GRANTS) {
      const oldestKey = probeGrants.keys().next().value
      if (oldestKey === undefined) break
      probeGrants.delete(oldestKey)
    }
  }

  const recordProbeGrant = (accountKey, folderPaths) => {
    if (!accountKey) return ''
    const nowMs = getNowMs()
    pruneProbeGrants(nowMs)
    const token = randomBytes(16).toString('hex')
    probeGrants.set(token, {
      accountKey,
      folders: new Set(folderPaths),
      createdAtMs: nowMs,
    })
    return token
  }

  const lookupProbeGrant = (token) => {
    if (typeof token !== 'string' || !token) return null
    const entry = probeGrants.get(token)
    if (!entry) return null
    const nowMs = getNowMs()
    if (nowMs - entry.createdAtMs > PROBE_GRANT_TTL_MS) {
      probeGrants.delete(token)
      return null
    }
    return entry
  }

  const registerRoute = (label, route) => {
    const register = () => webServer.register(route)
    if (typeof ctx.effect === 'function') {
      const dispose = ctx.effect(register, label)
      if (typeof dispose === 'function') disposers.push(dispose)
    } else {
      const dispose = register()
      if (typeof dispose === 'function') disposers.push(dispose)
    }
  }

  // 1. GET /dsh-exchange/api/status
  registerRoute('dsh-exchange: GET /dsh-exchange/api/status', {
    kind: 'exact',
    path: ROUTE_PATHS.status,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      let requestedSource = null
      try {
        const parsedUrl = new URL(req.url || ROUTE_PATHS.status, 'http://localhost')
        requestedSource = parsedUrl.searchParams.get('source')
      } catch {
        requestedSource = null
      }
      try {
        const [state, backupStatus, backupHistoryCount] = await Promise.all([
          readState(statePath),
          controller.getSnapshot(),
          readBackupHistory({ backupHistoryPath, auditPath, limit: 1 })
            .then((r) => r.stats.totalRuns)
            .catch(() => 0),
        ])
        const shouldCheckPassword =
          state.account.source === MAIL_SOURCES.EWS ||
          requestedSource === MAIL_SOURCES.EWS
        const passDesc = shouldCheckPassword
          ? await describePassword(ctx, env)
          : { configured: false, source: 'none' }
        const localIndex = await indexController.getSnapshot(state)
        sendJson(res, 200, {
          ok: true,
          version: state.version,
          pluginVersion,
          releaseNote: getReleaseNote(pluginVersion),
          platform,
          outlookLocalSupported: isLocalOutlookSupported(platform),
          outlookNewSupported: isLocalOutlookSupported(platform),
          account: state.account,
          access: state.access,
          accessPolicies: state.accessPolicies,
          activeAccountKey: getAccountAccessKey(state.account),
          ui: state.ui,
          backup: state.backup,
          defaultBackupDir: defaultBackupDir(),
          backupStatus,
          backupHistoryCount,
          localIndex,
          passwordSet: passDesc.configured,
          passwordSource: passDesc.source,
          passwordChecked: shouldCheckPassword,
          limits: {
            max_search_results: config.maxSearchResults,
            max_attachment_mb: config.maxAttachmentMb,
            max_email_export_mb: config.maxEmailExportMb ?? 50,
            max_body_chars: config.maxBodyChars,
            request_timeout_seconds: config.requestTimeoutSeconds,
            explicit_prefix: config.explicitPrefix,
          },
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: mapped.details,
        })
      }
    },
  })

  // 2. POST /dsh-exchange/api/probe
  registerRoute('dsh-exchange: POST /dsh-exchange/api/probe', {
    kind: 'exact',
    path: ROUTE_PATHS.probe,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return

      const probeStartedAt = Date.now()
      let effectiveSource = MAIL_SOURCES.EWS
      let probeLogged = false
      try {
        const current = await readState(statePath)
        const source = Object.hasOwn(body, 'source')
          ? validateMailSource(body.source, { allowUndefined: false })
          : current.account.source
        effectiveSource = source

        let probeAccount
        let submittedPassword
        if (isOutlookSource(source)) {
          const localEmail = Object.hasOwn(body, 'localEmail')
            ? body.localEmail
            : current.account.localEmail
          probeAccount = {
            source,
            localEmail,
          }
        } else {
          const serverUrl = typeof body.serverUrl === 'string' && body.serverUrl.trim()
            ? body.serverUrl
            : current.account.serverUrl
          const email = typeof body.email === 'string' ? body.email.trim() : current.account.email
          const domain = typeof body.domain === 'string' ? body.domain.trim() : current.account.domain
          const username = typeof body.username === 'string' ? body.username.trim() : current.account.username
          submittedPassword = typeof body.password === 'string' && body.password.length > 0
            ? body.password
            : undefined
          probeAccount = {
            source,
            serverUrl,
            email,
            domain,
            username,
          }
        }

        const probedAccountKey = getAccountAccessKey(probeAccount)
        const rememberedForProbe = getRememberedAccessPolicy(current, probeAccount)
        const probeAccess = rememberedForProbe
          ? { ...rememberedForProbe, emergencyLock: current.access.emergencyLock }
          : createDenyAllAccess(current.access.emergencyLock)

        const { client, email: resolvedEmail } = await createMailClient({
          ctx,
          env,
          account: probeAccount,
          access: probeAccess,
          submittedPassword,
          timeoutMs: config.requestTimeoutMs,
          ewsClientFactory: clientFactory,
          outlookClientFactory,
          outlookNewClientFactory,
          platform,
          requireEwsHttpsValidation: source === MAIL_SOURCES.EWS,
          missingPasswordMessage: '请输入 Exchange 密码或先保存密码后再连接',
        })
        const tree = await fetchMailFolders(client)
        await activityLogger.log({
          ts: new Date().toISOString(),
          action: 'list_folders',
          folder: null,
          emailId: null,
          outcome: 'ok',
          code: null,
          count: tree.length,
          elapsedMs: Date.now() - probeStartedAt,
          summary: { folderCount: tree.length, readableCount: tree.length },
        }).catch(() => {})
        probeLogged = true
        const probeToken = probedAccountKey
          ? recordProbeGrant(probedAccountKey, tree.map((f) => f.path))
          : ''
        sendJson(res, 200, {
          ok: true,
          source,
          ...(isOutlookSource(source) ? { email: resolvedEmail } : {}),
          ...(probeToken ? { probeToken, accountKey: probedAccountKey } : {}),
          folders: tree.map((f) => ({ path: f.path, name: f.name })),
        })
      } catch (err) {
        const mapped = mapMailError(err, { source: effectiveSource })
        if (!probeLogged) {
          await activityLogger.log({
            ts: new Date().toISOString(),
            action: 'list_folders',
            folder: null,
            emailId: null,
            outcome: mapped.code === ERROR_CODES.PERM_001 ? 'denied' : 'error',
            code: mapped.code,
            count: undefined,
            elapsedMs: Date.now() - probeStartedAt,
            summary: {},
          }).catch(() => {})
        }
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: withSourceDetails(mapped.details, effectiveSource),
        })
      }
    },
  })

  // 3. POST /dsh-exchange/api/save
  registerRoute('dsh-exchange: POST /dsh-exchange/api/save', {
    kind: 'exact',
    path: ROUTE_PATHS.save,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return

      let effectiveSource = MAIL_SOURCES.EWS
      try {
        const current = await readState(statePath)
        effectiveSource = current.account.source
        let nextState
        let accessReset = false
        let consumedProbeToken = ''
        if (body.reset === true) {
          const def = defaultState()
          const activeKey = getAccountAccessKey(current.account)
          const nextPolicies = { ...(current.accessPolicies || {}) }
          if (activeKey) {
            nextPolicies[activeKey] = { mode: def.access.mode, folders: [] }
          }
          nextState = {
            version: def.version,
            account: current.account,
            access: def.access,
            accessPolicies: nextPolicies,
            ui: current.ui,
            backup: current.backup,
            localIndex: current.localIndex,
          }
        } else {
          const hasAccountPatch = Boolean(
            body.account && typeof body.account === 'object' && !Array.isArray(body.account),
          )
          const nextSource = hasAccountPatch && Object.hasOwn(body.account, 'source')
            ? validateMailSource(body.account.source, { allowUndefined: false })
            : current.account.source
          effectiveSource = nextSource

          let nextAccount
          if (!hasAccountPatch) {
            nextAccount = { ...current.account }
          } else if (isOutlookSource(nextSource)) {
            assertLocalOutlookSupported(platform, nextSource)
            const rawLocalEmail = Object.hasOwn(body.account, 'localEmail')
              ? body.account.localEmail
              : current.account.localEmail
            const nextLocalEmail = validateLocalEmail(rawLocalEmail, { required: true, source: nextSource })
            // Local Outlook modes never read or write EWS fields or credentials.
            nextAccount = {
              source: nextSource,
              serverUrl: current.account.serverUrl,
              email: current.account.email,
              domain: current.account.domain,
              username: current.account.username,
              localEmail: nextLocalEmail,
            }
          } else {
            // EWS save always preserves localEmail so switching back retains the local address.
            nextAccount = {
              source: MAIL_SOURCES.EWS,
              serverUrl: typeof body.account.serverUrl === 'string'
                ? body.account.serverUrl.trim()
                : current.account.serverUrl,
              email: typeof body.account.email === 'string'
                ? body.account.email.trim()
                : current.account.email,
              domain: typeof body.account.domain === 'string'
                ? body.account.domain.trim()
                : current.account.domain,
              username: typeof body.account.username === 'string'
                ? body.account.username.trim()
                : current.account.username,
              localEmail: current.account.localEmail,
            }
            if (nextAccount.serverUrl) {
              validateServerUrl(nextAccount.serverUrl)
            }
          }

          const prevKey = getAccountAccessKey(current.account)
          const nextKey = getAccountAccessKey(nextAccount)
          const nextPolicies = { ...(current.accessPolicies || {}) }
          if (prevKey) {
            nextPolicies[prevKey] = {
              mode: current.access.mode,
              folders: [...current.access.folders],
            }
          }

          const nextEmergencyLock = typeof body.access?.emergencyLock === 'boolean'
            ? body.access.emergencyLock
            : current.access.emergencyLock
          const hasAccessPolicyPatch = Boolean(
            body.access &&
            typeof body.access === 'object' &&
            !Array.isArray(body.access) &&
            (Object.hasOwn(body.access, 'mode') || Object.hasOwn(body.access, 'folders')),
          )

          const sourceChanged = nextAccount.source !== current.account.source
          const keyChanged = nextKey !== prevKey
          const isInitialEwsSetup =
            current.account.source === MAIL_SOURCES.EWS &&
            nextAccount.source === MAIL_SOURCES.EWS &&
            prevKey === ''
          const identityChanged = (sourceChanged || keyChanged) && !isInitialEwsSetup

          let nextAccess
          if (!identityChanged) {
            nextAccess = {
              mode: body.access?.mode === 'whitelist' || body.access?.mode === 'blacklist'
                ? body.access.mode
                : current.access.mode,
              folders: Array.isArray(body.access?.folders)
                ? normalizeFolderList(body.access.folders)
                : [...current.access.folders],
              emergencyLock: nextEmergencyLock,
            }
          } else {
            const remembered = nextKey && Object.hasOwn(nextPolicies, nextKey) ? nextPolicies[nextKey] : null
            const rawProbeToken = typeof body.probeToken === 'string' ? body.probeToken.trim() : ''
            const probeGrant = rawProbeToken ? lookupProbeGrant(rawProbeToken) : null
            const probeMatchesTarget = Boolean(probeGrant && nextKey && probeGrant.accountKey === nextKey)

            if (probeMatchesTarget && hasAccessPolicyPatch) {
              const candidateMode = body.access.mode === 'whitelist' || body.access.mode === 'blacklist'
                ? body.access.mode
                : 'whitelist'
              const candidateFolders = Array.isArray(body.access.folders)
                ? normalizeFolderList(body.access.folders)
                : []
              const rememberedSet = new Set(remembered?.folders ?? [])
              const unverified = candidateFolders.filter(
                (p) => !probeGrant.folders.has(p) && !rememberedSet.has(p),
              )
              if (unverified.length > 0) {
                throw new ExchangeError(
                  ERROR_CODES.PERM_001,
                  '所选文件夹不属于当前已探测的邮箱账号，请重新加载文件夹后选择',
                  {
                    source: nextAccount.source,
                    reason: 'unverified_folders',
                    folders: unverified.slice(0, 10),
                  },
                )
              }
              nextAccess = {
                mode: candidateMode,
                folders: candidateFolders,
                emergencyLock: nextEmergencyLock,
              }
              consumedProbeToken = rawProbeToken
            } else if (remembered) {
              const rememberedIsDenyAll = remembered.mode === 'whitelist' && remembered.folders.length === 0
              const explicitSameTargetEdit =
                hasAccessPolicyPatch &&
                !rememberedIsDenyAll &&
                typeof body.accessPolicyFor === 'string' &&
                body.accessPolicyFor.trim().toLowerCase() === nextKey
              if (explicitSameTargetEdit) {
                nextAccess = {
                  mode: body.access.mode === 'whitelist' || body.access.mode === 'blacklist'
                    ? body.access.mode
                    : remembered.mode,
                  folders: Array.isArray(body.access.folders)
                    ? normalizeFolderList(body.access.folders)
                    : [...remembered.folders],
                  emergencyLock: nextEmergencyLock,
                }
              } else {
                nextAccess = {
                  mode: remembered.mode,
                  folders: [...remembered.folders],
                  emergencyLock: nextEmergencyLock,
                }
                if (rememberedIsDenyAll && hasAccessPolicyPatch) {
                  const triedToGrant =
                    body.access.mode === 'blacklist' ||
                    (Array.isArray(body.access.folders) && normalizeFolderList(body.access.folders).length > 0)
                  if (triedToGrant) {
                    accessReset = true
                  }
                }
              }
            } else {
              // First switch to an unseen source or mailbox identity always defaults to empty whitelist (deny all).
              nextAccess = createDenyAllAccess(nextEmergencyLock)
              accessReset = true
            }
          }

          if (nextKey) {
            nextPolicies[nextKey] = {
              mode: nextAccess.mode,
              folders: [...nextAccess.folders],
            }
          }

          const nextUi = {
            showSidebarEntry: typeof body.ui?.showSidebarEntry === 'boolean'
              ? body.ui.showSidebarEntry
              : current.ui.showSidebarEntry,
            lastSeenVersion: typeof body.ui?.lastSeenVersion === 'string'
              ? body.ui.lastSeenVersion.trim().slice(0, 32)
              : current.ui.lastSeenVersion,
          }

          let nextBackup = current.backup
          if (body.backup && typeof body.backup === 'object' && !Array.isArray(body.backup)) {
            const resolvedDir = body.backup.dir !== undefined
              ? validateBackupDir(body.backup.dir)
              : current.backup.dir
            const candidate = normalizeBackupState({
              dir: resolvedDir,
              range: body.backup.range !== undefined ? body.backup.range : current.backup.range,
              schedule: body.backup.schedule !== undefined ? body.backup.schedule : current.backup.schedule,
              time: body.backup.time !== undefined ? body.backup.time : current.backup.time,
              dayOfWeek: body.backup.dayOfWeek !== undefined ? body.backup.dayOfWeek : current.backup.dayOfWeek,
              scheduleUpdatedAt: current.backup.scheduleUpdatedAt,
            })
            const scheduleChanged =
              candidate.schedule !== current.backup.schedule ||
              candidate.time !== current.backup.time ||
              candidate.dayOfWeek !== current.backup.dayOfWeek
            if (scheduleChanged) {
              const nowRaw = nowFn()
              const nowDate = nowRaw instanceof Date ? nowRaw : new Date(nowRaw)
              nextBackup = { ...candidate, scheduleUpdatedAt: nowDate.toISOString() }
            } else {
              nextBackup = candidate
            }
          }

          const nextLocalIndex = {
            enabled: typeof body.localIndex?.enabled === 'boolean'
              ? body.localIndex.enabled === true
              : current.localIndex?.enabled === true,
          }

          nextState = {
            version: current.version,
            account: nextAccount,
            access: nextAccess,
            accessPolicies: nextPolicies,
            ui: nextUi,
            backup: nextBackup,
            localIndex: nextLocalIndex,
          }
        }

        // Only access host credential service when saving in EWS mode; switching to local Outlook never mutates or clears EWS credentials.
        if (nextState.account.source === MAIL_SOURCES.EWS) {
          if (body.clearPassword === true) {
            await clearPassword(ctx)
          } else if (typeof body.password === 'string' && body.password.length > 0) {
            await setPassword(ctx, body.password)
          }
        }

        const saved = await writeState(statePath, nextState)
        if (consumedProbeToken) {
          probeGrants.delete(consumedProbeToken)
        }
        if (getBackupSourceFingerprint(current) !== getBackupSourceFingerprint(saved)) {
          controller.stop()
        }
        const localIndexChanged =
          (current.localIndex?.enabled === true) !== (saved.localIndex?.enabled === true)
          || JSON.stringify(current.access) !== JSON.stringify(saved.access)
          || getAccountAccessKey(current.account) !== getAccountAccessKey(saved.account)
        if (
          localIndexChanged
          && saved.localIndex?.enabled === true
          && saved.account.source === MAIL_SOURCES.EWS
          && saved.access.emergencyLock !== true
        ) {
          indexController.trigger({ trigger: 'settings' })
        }
        const shouldCheckPassword = saved.account.source === MAIL_SOURCES.EWS
        const [passDesc, backupStatus] = await Promise.all([
          shouldCheckPassword
            ? describePassword(ctx, env)
            : Promise.resolve({ configured: false, source: 'none' }),
          controller.getSnapshot(),
        ])
        sendJson(res, 200, {
          ok: true,
          state: saved,
          accessReset,
          reauthRequired: saved.access.mode === 'whitelist' && saved.access.folders.length === 0,
          backupStatus,
          passwordSet: passDesc.configured,
          passwordSource: passDesc.source,
          passwordChecked: shouldCheckPassword,
        })
      } catch (err) {
        const mapped = mapMailError(err, { source: effectiveSource })
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: withSourceDetails(mapped.details, effectiveSource),
        })
      }
    },
  })

  // 4. GET /dsh-exchange/api/history
  registerRoute('dsh-exchange: GET /dsh-exchange/api/history', {
    kind: 'exact',
    path: ROUTE_PATHS.history,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      let parsedUrl
      try {
        parsedUrl = new URL(req.url || ROUTE_PATHS.history, 'http://localhost')
      } catch {
        sendJson(res, 400, {
          ok: false,
          error: 'BAD_REQUEST',
          message: 'invalid history query URL',
        })
        return
      }
      try {
        const sp = parsedUrl.searchParams
        const result = await readActivityHistory({
          activityPath,
          auditPath,
          limit: sp.get('limit') ?? 50,
          offset: sp.get('offset') ?? 0,
          category: sp.get('category') ?? 'all',
          outcome: sp.get('outcome') ?? 'all',
          q: sp.get('q') ?? '',
        })
        sendJson(res, 200, {
          ok: true,
          ...result,
        })
      } catch {
        sendJson(res, 500, {
          ok: false,
          error: 'INTERNAL_ERROR',
          message: 'Failed to read local activity history',
        })
      }
    },
  })

  // 5. POST /dsh-exchange/api/history/clear
  registerRoute('dsh-exchange: POST /dsh-exchange/api/history/clear', {
    kind: 'exact',
    path: ROUTE_PATHS.historyClear,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return
      try {
        const { clearedAt } = await activityLogger.clear()
        sendJson(res, 200, {
          ok: true,
          clearedAt,
        })
      } catch {
        sendJson(res, 500, {
          ok: false,
          error: 'INTERNAL_ERROR',
          message: 'Failed to clear local activity history',
        })
      }
    },
  })

  // 6. GET /dsh-exchange/api/update/check
  registerRoute('dsh-exchange: GET /dsh-exchange/api/update/check', {
    kind: 'exact',
    path: ROUTE_PATHS.updateCheck,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      try {
        const result = await updater.check()
        sendJson(res, 200, {
          ok: true,
          ...result,
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, 502, {
          ok: false,
          error: 'UPDATE_CHECK_FAILED',
          message: mapped.message || '检查更新失败',
        })
      }
    },
  })

  // 7. POST /dsh-exchange/api/update/apply
  registerRoute('dsh-exchange: POST /dsh-exchange/api/update/apply', {
    kind: 'exact',
    path: ROUTE_PATHS.updateApply,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return
      try {
        // Ignore any client-supplied spec or version; updater.apply() resolves the trusted target server-side.
        const result = await updater.apply()
        sendJson(res, result.statusCode ?? 200, result)
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, 502, {
          ok: false,
          error: 'UPDATE_FAILED',
          message: mapped.message || '执行更新失败',
        })
      }
    },
  })

  // 8. GET /dsh-exchange/api/backup/status
  registerRoute('dsh-exchange: GET /dsh-exchange/api/backup/status', {
    kind: 'exact',
    path: ROUTE_PATHS.backupStatus,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      try {
        const snapshot = await controller.getSnapshot()
        sendJson(res, 200, {
          ok: true,
          ...snapshot,
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: mapped.details,
        })
      }
    },
  })

  // 9. POST /dsh-exchange/api/backup/start
  registerRoute('dsh-exchange: POST /dsh-exchange/api/backup/start', {
    kind: 'exact',
    path: ROUTE_PATHS.backupStart,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return
      try {
        const result = await controller.startManual()
        if (!result.accepted) {
          sendJson(res, result.statusCode ?? 400, {
            ok: false,
            error: result.error,
            message: result.message,
            ...(result.details ? { details: result.details } : {}),
          })
          return
        }
        const snapshot = await controller.getSnapshot()
        sendJson(res, result.statusCode ?? 202, {
          ok: true,
          accepted: true,
          ...snapshot,
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: mapped.details,
        })
      }
    },
  })

  // 10. POST /dsh-exchange/api/backup/stop
  registerRoute('dsh-exchange: POST /dsh-exchange/api/backup/stop', {
    kind: 'exact',
    path: ROUTE_PATHS.backupStop,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return
      try {
        const result = controller.stop()
        const snapshot = await controller.getSnapshot()
        sendJson(res, 200, {
          ok: true,
          stopping: Boolean(result.stopping),
          ...snapshot,
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: mapped.details,
        })
      }
    },
  })

  // 11. GET /dsh-exchange/api/backup/history
  registerRoute('dsh-exchange: GET /dsh-exchange/api/backup/history', {
    kind: 'exact',
    path: ROUTE_PATHS.backupHistory,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      let parsedUrl
      try {
        parsedUrl = new URL(req.url || ROUTE_PATHS.backupHistory, 'http://localhost')
      } catch {
        sendJson(res, 400, {
          ok: false,
          error: 'BAD_REQUEST',
          message: 'invalid backup history query URL',
        })
        return
      }
      try {
        const sp = parsedUrl.searchParams
        const result = await readBackupHistory({
          backupHistoryPath,
          auditPath,
          limit: sp.get('limit') ?? 50,
          offset: sp.get('offset') ?? 0,
          filter: sp.get('filter') ?? 'all',
          q: sp.get('q') ?? '',
        })
        sendJson(res, 200, {
          ok: true,
          ...result,
        })
      } catch {
        sendJson(res, 500, {
          ok: false,
          error: 'INTERNAL_ERROR',
          message: 'Failed to read local backup history',
        })
      }
    },
  })

  // 12. POST /dsh-exchange/api/backup/history/clear
  registerRoute('dsh-exchange: POST /dsh-exchange/api/backup/history/clear', {
    kind: 'exact',
    path: ROUTE_PATHS.backupHistoryClear,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return
      try {
        const { clearedAt } = await backupHistoryLogger.clear()
        sendJson(res, 200, {
          ok: true,
          clearedAt,
        })
      } catch {
        sendJson(res, 500, {
          ok: false,
          error: 'INTERNAL_ERROR',
          message: 'Failed to clear local backup history',
        })
      }
    },
  })

  // 13. GET /dsh-exchange/api/index/status
  registerRoute('dsh-exchange: GET /dsh-exchange/api/index/status', {
    kind: 'exact',
    path: ROUTE_PATHS.indexStatus,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      try {
        const snapshot = await indexController.getSnapshot()
        sendJson(res, 200, {
          ok: true,
          ...snapshot,
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: mapped.details,
        })
      }
    },
  })

  // 14. POST /dsh-exchange/api/index/sync
  registerRoute('dsh-exchange: POST /dsh-exchange/api/index/sync', {
    kind: 'exact',
    path: ROUTE_PATHS.indexSync,
    async handler(req, res) {
      if (checkTrustFence(ctx, req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const body = await readBoundedJsonBody(req, res)
      if (!body) return
      try {
        const state = await readState(statePath)
        if (state.access?.emergencyLock === true) {
          throw new ExchangeError(ERROR_CODES.PERM_001, '邮箱访问已处于紧急锁定状态，已拒绝同步本地索引', {
            reason: 'emergency_lock',
          })
        }
        if (state.account.source !== MAIL_SOURCES.EWS) {
          sendJson(res, 400, {
            ok: false,
            error: 'BAD_REQUEST',
            message: '本地索引仅支持联网 Exchange (EWS) 来源',
          })
          return
        }
        if (state.localIndex?.enabled !== true) {
          sendJson(res, 400, {
            ok: false,
            error: 'BAD_REQUEST',
            message: '请先在 Mail Assistant 设置中启用本地索引（Preview）',
          })
          return
        }
        const result = indexController.trigger({ trigger: 'manual' })
        if (result.reason === 'disposed') {
          sendJson(res, 409, {
            ok: false,
            error: 'CONTROLLER_DISPOSED',
            message: '本地索引控制器已停止',
          })
          return
        }
        const snapshot = await indexController.getSnapshot(state)
        sendJson(res, 202, {
          ok: true,
          accepted: true,
          alreadyRunning: result.reason === 'already_running',
          ...snapshot,
        })
      } catch (err) {
        const mapped = err instanceof ExchangeError ? err : mapEwsError(err)
        sendJson(res, httpStatusForError(mapped), {
          ok: false,
          error: mapped.code,
          message: mapped.message,
          details: mapped.details,
        })
      }
    },
  })

  return () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch {}
    }
    if (ownsBackupController) {
      try { controller.dispose() } catch {}
    }
    if (ownsLocalIndexController) {
      try { indexController.dispose() } catch {}
    }
  }
}
