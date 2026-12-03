import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ERROR_CODES, ExchangeError } from './errors.js'

export const PLUGIN_PACKAGE_NAME = '@local/dsh-exchange'
export const TRUSTED_REPO_URL = 'https://github.com/FashionChen111/Mail-Assistant-Plugin'
export const DEFAULT_MARKET_INDEX_URL = 'https://raw.githubusercontent.com/FashionChen111/Mail-Assistant-Plugin/market/market-index.json'
export const RELEASES_PAGE_URL = 'https://github.com/FashionChen111/Mail-Assistant-Plugin/releases'
export const GITEE_REPO_URL = 'https://gitee.com/chongfengshi/Mail-Assistant-Plugin'
export const GITEE_MARKET_INDEX_URL = 'https://gitee.com/chongfengshi/Mail-Assistant-Plugin/raw/market/market-index.json'
export const GITEE_API_MARKET_INDEX_URL = 'https://gitee.com/api/v5/repos/chongfengshi/Mail-Assistant-Plugin/contents/market-index.json?ref=market'
export const GITEE_RELEASES_PAGE_URL = 'https://gitee.com/chongfengshi/Mail-Assistant-Plugin/releases'
export const TRUSTED_MIRRORS = Object.freeze([
  Object.freeze({
    id: 'github',
    repoUrl: TRUSTED_REPO_URL,
    indexUrls: Object.freeze([DEFAULT_MARKET_INDEX_URL]),
    releaseUrl: RELEASES_PAGE_URL,
  }),
  Object.freeze({
    id: 'gitee',
    repoUrl: GITEE_REPO_URL,
    indexUrls: Object.freeze([GITEE_API_MARKET_INDEX_URL, GITEE_MARKET_INDEX_URL]),
    releaseUrl: GITEE_RELEASES_PAGE_URL,
  }),
])
export const MAX_INDEX_BYTES = 256 * 1024

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const COMMIT_RE = /^[0-9a-f]{40}$/
const NUMERIC_ID_RE = /^(0|[1-9]\d*)$/

/**
 * Parse a SemVer 2.0.0 string into comparable numeric/prerelease parts.
 */
export function parseSemver(raw) {
  if (typeof raw !== 'string') return null
  const match = raw.trim().match(SEMVER_RE)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  const preRaw = match[4]
  const prerelease = []
  if (preRaw) {
    for (const part of preRaw.split('.')) {
      if (NUMERIC_ID_RE.test(part)) {
        prerelease.push(Number(part))
      } else {
        if (/^\d+$/.test(part)) return null
        prerelease.push(part)
      }
    }
  }
  return { major, minor, patch, prerelease }
}

/**
 * Compare two SemVer 2.0.0 strings (-1, 0, or 1).
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) {
    throw new TypeError(`Invalid semver comparison: ${String(a)} vs ${String(b)}`)
  }
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1
  }
  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1
  const len = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1
    if (i >= bPre.length) return 1
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai === bi) continue
    const aNum = typeof ai === 'number'
    const bNum = typeof bi === 'number'
    if (aNum && bNum) return ai > bi ? 1 : -1
    if (aNum !== bNum) return aNum ? -1 : 1
    return ai > bi ? 1 : -1
  }
  return 0
}

/**
 * Read the currently running plugin version from package.json.
 */
export function readCurrentPluginVersion(pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))) {
  const raw = readFileSync(pkgPath, 'utf8')
  const parsed = JSON.parse(raw)
  const ver = typeof parsed?.version === 'string' ? parsed.version.trim() : ''
  if (!ver) throw new Error('package.json is missing version')
  return ver
}

/**
 * Normalize a repository HTTPS URL for origin/repo equality comparison.
 */
export function normalizeRepoUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return ''
  try {
    const u = new URL(url.trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return ''
    const path = u.pathname.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()
    return `${u.protocol}//${u.host.toLowerCase()}${path}`
  } catch {
    return ''
  }
}

/**
 * Detect which trusted mirror (GitHub or Gitee) an installed Git spec points to.
 */
export function detectMirrorFromSource(installedSource) {
  if (typeof installedSource !== 'string' || !installedSource.trim()) return null
  const raw = installedSource.trim().split('#', 1)[0]
  let normalized = ''
  if (/^github:/i.test(raw)) {
    const rest = raw.slice('github:'.length).replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').toLowerCase()
    normalized = `https://github.com/${rest}`
  } else if (/^git@([^:]+):/i.test(raw)) {
    const match = raw.match(/^git@([^:]+):(.+)$/i)
    if (match) {
      const host = match[1].toLowerCase()
      const path = match[2].replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').toLowerCase()
      normalized = `https://${host}/${path}`
    }
  } else {
    normalized = normalizeRepoUrl(raw.replace(/^git\+/i, ''))
  }
  if (!normalized) return null
  return TRUSTED_MIRRORS.find((mirror) => normalizeRepoUrl(mirror.repoUrl) === normalized) || null
}

/**
 * Validate a DSH format-1 market index and extract the highest trusted version entry.
 */
export function parseTrustedMarketIndex(
  index,
  {
    packageName = PLUGIN_PACKAGE_NAME,
    trustedRepoUrl,
    trustedRepoUrls,
    targetRepoUrl,
    includePrerelease = false,
  } = {},
) {
  if (!index || typeof index !== 'object' || index.format !== 1 || !Array.isArray(index.plugins)) {
    throw new ExchangeError(ERROR_CODES.NET_001, '插件市场索引格式无效（期望 format: 1）')
  }
  const plugin = index.plugins.find((entry) => entry && typeof entry === 'object' && entry.name === packageName)
  if (!plugin || !Array.isArray(plugin.versions)) {
    return null
  }
  const allowedList = Array.isArray(trustedRepoUrls) && trustedRepoUrls.length > 0
    ? trustedRepoUrls
    : trustedRepoUrl
      ? [trustedRepoUrl]
      : TRUSTED_MIRRORS.map((m) => m.repoUrl)
  const allowedNormalized = new Set(allowedList.map((u) => normalizeRepoUrl(u)).filter(Boolean))
  const effectiveTarget = targetRepoUrl || trustedRepoUrl || TRUSTED_REPO_URL
  const cleanTarget = effectiveTarget.replace(/\/+$/, '').replace(/\.git$/i, '')

  const valid = []
  for (const v of plugin.versions) {
    if (!v || typeof v !== 'object') continue
    const parsedVer = parseSemver(v.version)
    if (!parsedVer) continue
    if (!includePrerelease && parsedVer.prerelease.length > 0) continue
    if (v.source?.type !== 'git') continue
    if (!allowedNormalized.has(normalizeRepoUrl(v.source?.url))) continue
    if (v.source?.path !== undefined) continue
    const commit = typeof v.source?.commit === 'string' ? v.source.commit.trim() : ''
    if (!COMMIT_RE.test(commit)) continue
    const ts = Number.isFinite(Number(v.publishTimestamp)) ? Number(v.publishTimestamp) : null
    valid.push({
      version: v.version.trim(),
      commit,
      targetSpec: `git+${cleanTarget}.git#${commit}`,
      publishTimestamp: ts,
      publishedAt: ts ? new Date(ts * 1000).toISOString() : null,
      dshRange: typeof v.engines?.dsh === 'string' ? v.engines.dsh : null,
    })
  }
  if (valid.length === 0) return null
  valid.sort((a, b) => compareSemver(b.version, a.version))
  return valid[0]
}

/**
 * Inspect DSH host pluginManager to determine how @local/dsh-exchange was installed.
 */
export async function detectInstallMode(pluginManager, packageName = PLUGIN_PACKAGE_NAME) {
  if (!pluginManager || typeof pluginManager.listBundles !== 'function') {
    return { installMode: 'unknown', canOneClickUpdate: false, installedSource: null }
  }
  try {
    const bundles = await pluginManager.listBundles()
    const bundle = Array.isArray(bundles) ? bundles.find((b) => b && b.name === packageName) : undefined
    if (!bundle) {
      return { installMode: 'unknown', canOneClickUpdate: false, installedSource: null }
    }
    const installedSource = typeof bundle.source === 'string' ? bundle.source : null
    if (bundle.update === 'git') {
      return { installMode: 'git', canOneClickUpdate: true, installedSource }
    }
    if (bundle.update === 'registry') {
      return { installMode: 'registry', canOneClickUpdate: true, installedSource }
    }
    return { installMode: 'tarball', canOneClickUpdate: false, installedSource }
  } catch {
    return { installMode: 'unknown', canOneClickUpdate: false, installedSource: null }
  }
}

/**
 * Resolve and validate the update market index URL.
 */
export function resolveUpdateIndexUrl(env = process.env) {
  const override = typeof env?.DSH_EXCHANGE_UPDATE_INDEX_URL === 'string'
    ? env.DSH_EXCHANGE_UPDATE_INDEX_URL.trim()
    : ''
  const raw = override || DEFAULT_MARKET_INDEX_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new ExchangeError(ERROR_CODES.NET_001, '更新索引地址格式无效', { url: raw })
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]'
  if (parsed.protocol !== 'https:' && !(override && parsed.protocol === 'http:' && isLoopback)) {
    throw new ExchangeError(ERROR_CODES.NET_001, '更新索引地址必须使用 HTTPS 协议', { protocol: parsed.protocol })
  }
  return parsed.href
}

async function fetchBoundedJson(url, { fetchFn, timeoutMs }) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error(`Update index fetch timed out after ${timeoutMs}ms`)), timeoutMs)
  try {
    const reqUrl = new URL(url)
    const isGiteeRaw = reqUrl.hostname.toLowerCase() === 'gitee.com' && reqUrl.pathname.includes('/raw/')
    if (!isGiteeRaw) {
      reqUrl.searchParams.set('_ts', String(Date.now()))
    }
    const resp = await fetchFn(reqUrl.href, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'cache-control': 'no-cache',
      },
      signal: ac.signal,
    })
    if (!resp || !resp.ok) {
      throw new ExchangeError(ERROR_CODES.NET_001, `获取更新索引失败（HTTP ${resp?.status ?? 0}）`, {
        status: resp?.status,
      })
    }
    const contentLength = Number(resp.headers?.get?.('content-length') ?? 0)
    if (Number.isFinite(contentLength) && contentLength > MAX_INDEX_BYTES) {
      throw new ExchangeError(ERROR_CODES.NET_001, `更新索引体积超过 ${MAX_INDEX_BYTES} 字节限制`)
    }
    let bytes
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader()
      const chunks = []
      let total = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value)
        total += buf.byteLength
        if (total > MAX_INDEX_BYTES) {
          await reader.cancel().catch(() => {})
          throw new ExchangeError(ERROR_CODES.NET_001, `更新索引体积超过 ${MAX_INDEX_BYTES} 字节（256 KiB）限制`)
        }
        chunks.push(buf)
      }
      bytes = Buffer.concat(chunks, total)
    } else {
      const arr = await resp.arrayBuffer()
      if (arr.byteLength > MAX_INDEX_BYTES) {
        throw new ExchangeError(ERROR_CODES.NET_001, `更新索引体积超过 ${MAX_INDEX_BYTES} 字节（256 KiB）限制`)
      }
      bytes = Buffer.from(arr)
    }
    let parsed = JSON.parse(bytes.toString('utf8'))
    // Decode Gitee Contents API base64 envelope into the underlying market-index.json object.
    if (parsed && typeof parsed === 'object' && typeof parsed.content === 'string' && parsed.encoding === 'base64') {
      const decodedBuf = Buffer.from(parsed.content.replace(/\s+/g, ''), 'base64')
      if (decodedBuf.byteLength > MAX_INDEX_BYTES) {
        throw new ExchangeError(ERROR_CODES.NET_001, `更新索引体积超过 ${MAX_INDEX_BYTES} 字节（256 KiB）限制`)
      }
      parsed = JSON.parse(decodedBuf.toString('utf8'))
    }
    return parsed
  } catch (err) {
    if (err instanceof ExchangeError) throw err
    throw new ExchangeError(ERROR_CODES.NET_001, `检查更新失败: ${err?.message || String(err)}`, {}, { cause: err })
  } finally {
    clearTimeout(timer)
  }
}

function getPluginManager(ctx) {
  if (!ctx) return undefined
  if (typeof ctx.get === 'function') return ctx.get('pluginManager')
  return ctx.pluginManager
}

async function fetchFromMirrorCandidates(candidates, { fetchFn, timeoutMs, includePrerelease }) {
  let lastErr = null
  for (const mirror of candidates) {
    for (const url of mirror.indexUrls) {
      try {
        const rawIndex = await fetchBoundedJson(url, { fetchFn, timeoutMs })
        const latest = parseTrustedMarketIndex(rawIndex, {
          targetRepoUrl: mirror.repoUrl,
          includePrerelease,
        })
        return { mirror, latest }
      } catch (err) {
        lastErr = err
      }
    }
  }
  throw lastErr || new ExchangeError(ERROR_CODES.NET_001, '无法连接到任何插件更新源')
}

/**
 * Fetch latest version info from the matching trusted market index (GitHub or Gitee) and compare with installed state.
 */
export async function checkForUpdates({
  ctx,
  env = process.env,
  fetchFn = globalThis.fetch,
  currentVersion = readCurrentPluginVersion(),
  timeoutMs = 10000,
  includePrerelease = false,
} = {}) {
  const pluginManager = getPluginManager(ctx)
  const { installMode, canOneClickUpdate, installedSource } = await detectInstallMode(pluginManager)
  const sourceMirror = detectMirrorFromSource(installedSource)
  const override = typeof env?.DSH_EXCHANGE_UPDATE_INDEX_URL === 'string'
    ? env.DSH_EXCHANGE_UPDATE_INDEX_URL.trim()
    : ''

  let activeMirror = sourceMirror || TRUSTED_MIRRORS[0]
  let latest
  if (override) {
    const indexUrl = resolveUpdateIndexUrl(env)
    const rawIndex = await fetchBoundedJson(indexUrl, { fetchFn, timeoutMs })
    latest = parseTrustedMarketIndex(rawIndex, {
      targetRepoUrl: activeMirror.repoUrl,
      includePrerelease,
    })
  } else {
    const candidates = installMode === 'git' && sourceMirror
      ? [sourceMirror]
      : TRUSTED_MIRRORS
    const fetched = await fetchFromMirrorCandidates(candidates, {
      fetchFn,
      timeoutMs,
      includePrerelease,
    })
    activeMirror = fetched.mirror
    latest = fetched.latest
  }

  const updateAvailable = Boolean(latest && compareSemver(latest.version, currentVersion) > 0)
  return {
    currentVersion,
    latestVersion: latest?.version ?? currentVersion,
    updateAvailable,
    installMode,
    installedSource,
    mirror: activeMirror.id,
    canOneClickUpdate: Boolean(canOneClickUpdate && updateAvailable),
    targetSpec: latest?.targetSpec ?? null,
    publishedAt: latest?.publishedAt ?? null,
    dshRange: latest?.dshRange ?? null,
    releaseUrl: activeMirror.releaseUrl,
    checkedAt: new Date().toISOString(),
  }
}

/**
 * Create a serialized controller guarding concurrent host updateBundle invocations.
 */
export function createUpdateController({
  ctx,
  env = process.env,
  fetchFn = globalThis.fetch,
  currentVersionFn = readCurrentPluginVersion,
  timeoutMs = 10000,
  fastFailWaitMs = 250,
} = {}) {
  let inFlight = null

  return {
    async check({ includePrerelease = false } = {}) {
      return checkForUpdates({
        ctx,
        env,
        fetchFn,
        currentVersion: currentVersionFn(),
        timeoutMs,
        includePrerelease,
      })
    },

    async apply({ includePrerelease = false } = {}) {
      if (inFlight) {
        return {
          ok: false,
          statusCode: 409,
          error: 'UPDATE_IN_PROGRESS',
          message: '更新正在进行中，请稍候',
        }
      }

      const check = await checkForUpdates({
        ctx,
        env,
        fetchFn,
        currentVersion: currentVersionFn(),
        timeoutMs,
        includePrerelease,
      })
      if (!check.updateAvailable) {
        return {
          ok: false,
          statusCode: 400,
          error: 'NO_UPDATE_AVAILABLE',
          message: '当前已是最新版本',
          check,
        }
      }

      const pluginManager = getPluginManager(ctx)
      if (!pluginManager || typeof pluginManager.updateBundle !== 'function' || !check.canOneClickUpdate) {
        return {
          ok: false,
          statusCode: 400,
          error: 'ONE_CLICK_UNAVAILABLE',
          message: '当前安装方式不支持一键更新，请通过 Git 安装地址重装一次后再使用一键更新',
          check,
        }
      }

      const opts = check.installMode === 'git' ? { spec: check.targetSpec } : {}
      const updatePromise = Promise.resolve()
        .then(() => pluginManager.updateBundle(PLUGIN_PACKAGE_NAME, check.latestVersion, opts))
        .then(
          (value) => ({ settled: true, ok: true, value }),
          (err) => ({ settled: true, ok: false, err }),
        )

      inFlight = updatePromise.finally(() => {
        inFlight = null
      })

      const outcome = await Promise.race([
        updatePromise,
        new Promise((resolve) => setTimeout(() => resolve({ settled: false }), fastFailWaitMs)),
      ])

      if (!outcome.settled) {
        return {
          ok: true,
          statusCode: 202,
          status: 'updating',
          fromVersion: check.currentVersion,
          toVersion: check.latestVersion,
          targetSpec: check.targetSpec,
        }
      }

      if (!outcome.ok) {
        return {
          ok: false,
          statusCode: 400,
          error: 'UPDATE_FAILED',
          message: outcome.err?.message || '宿主更新执行失败',
        }
      }

      const res = outcome.value
      const appStatus = res?.result?.application
      if (res?.step === 'check' || res?.step === 'remove' || appStatus === 'failed' || appStatus === 'cancelled') {
        const diag = res?.result?.error?.diagnostic || res?.result?.error?.code || '更新被宿主拒绝'
        return {
          ok: false,
          statusCode: 400,
          error: 'UPDATE_FAILED',
          message: String(diag),
          details: res,
        }
      }

      return {
        ok: true,
        statusCode: 200,
        status: 'updated',
        fromVersion: check.currentVersion,
        toVersion: check.latestVersion,
        targetSpec: check.targetSpec,
        details: res,
      }
    },
  }
}
