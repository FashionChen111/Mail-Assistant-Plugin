import test from 'node:test'
import assert from 'node:assert/strict'
import { ExchangeError, ERROR_CODES } from '../../src/errors.js'
import {
  DEFAULT_MARKET_INDEX_URL,
  GITEE_API_MARKET_INDEX_URL,
  GITEE_MARKET_INDEX_URL,
  GITEE_RELEASES_PAGE_URL,
  GITEE_REPO_URL,
  MAX_INDEX_BYTES,
  PLUGIN_PACKAGE_NAME,
  RELEASES_PAGE_URL,
  TRUSTED_REPO_URL,
  checkForUpdates,
  compareSemver,
  createUpdateController,
  detectInstallMode,
  detectMirrorFromSource,
  normalizeRepoUrl,
  parseSemver,
  parseTrustedMarketIndex,
  readCurrentPluginVersion,
  resolveUpdateIndexUrl,
} from '../../src/updater.js'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

function makeIndex(versions) {
  return {
    format: 1,
    title: { en: 'Mail Assistant Market', zh: 'Mail Assistant 插件市场' },
    metadata: { categories: {}, labels: {}, sortKeys: {} },
    plugins: [
      {
        name: PLUGIN_PACKAGE_NAME,
        metadata: { keywords: [], labels: [], sortKeys: {} },
        versions,
      },
    ],
  }
}

test('parseSemver and compareSemver follow SemVer 2.0.0 precedence', () => {
  assert.deepEqual(parseSemver('1.5.0'), { major: 1, minor: 5, patch: 0, prerelease: [] })
  assert.deepEqual(parseSemver('1.6.0-rc.2+build.9'), { major: 1, minor: 6, patch: 0, prerelease: ['rc', 2] })
  assert.equal(parseSemver('01.2.3'), null)
  assert.equal(parseSemver('not-a-version'), null)

  assert.equal(compareSemver('1.6.0', '1.5.0'), 1)
  assert.equal(compareSemver('1.5.0', '1.6.0'), -1)
  assert.equal(compareSemver('1.5.0+build1', '1.5.0+build2'), 0)
  assert.equal(compareSemver('1.6.0', '1.6.0-rc.1'), 1)
  assert.equal(compareSemver('1.6.0-alpha.2', '1.6.0-alpha.10'), -1)
  assert.equal(compareSemver('1.6.0-1', '1.6.0-alpha'), -1)
  assert.throws(() => compareSemver('bad', '1.0.0'), TypeError)

  const current = readCurrentPluginVersion()
  assert.ok(parseSemver(current) !== null)
})

test('parseTrustedMarketIndex filters untrusted repos/paths/SHAs and picks highest valid version', () => {
  assert.equal(normalizeRepoUrl('https://GitHub.com/FashionChen111/Mail-Assistant-Plugin.git/'), 'https://github.com/fashionchen111/mail-assistant-plugin')
  assert.equal(normalizeRepoUrl('not-a-url'), '')

  const index = makeIndex([
    // Untrusted third-party repo with huge version -> MUST be ignored
    {
      version: '99.0.0',
      publishTimestamp: 1700000300,
      source: { type: 'git', url: 'https://github.com/evil/fork', commit: SHA_C },
      engines: { dsh: '>=0.2.2-rc.3 <0.3.0' },
    },
    // Subdirectory path -> ignored
    {
      version: '88.0.0',
      publishTimestamp: 1700000250,
      source: { type: 'git', url: TRUSTED_REPO_URL, commit: SHA_C, path: 'packages/sub' },
      engines: {},
    },
    // Invalid commit SHA -> ignored
    {
      version: '77.0.0',
      publishTimestamp: 1700000240,
      source: { type: 'git', url: TRUSTED_REPO_URL, commit: 'main' },
      engines: {},
    },
    // Prerelease higher than stable -> skipped when includePrerelease=false
    {
      version: '2.0.0-alpha.1',
      publishTimestamp: 1700000200,
      source: { type: 'git', url: TRUSTED_REPO_URL, commit: SHA_C },
      engines: { dsh: '>=0.2.2-rc.3 <0.3.0' },
    },
    // Valid older stable
    {
      version: '1.5.0',
      publishTimestamp: 1700000000,
      source: { type: 'git', url: TRUSTED_REPO_URL, commit: SHA_A },
      engines: { dsh: '>=0.2.2-rc.3 <0.3.0' },
    },
    // Valid latest stable (even with uppercase host + .git suffix)
    {
      version: '1.6.0',
      publishTimestamp: 1700000100,
      source: { type: 'git', url: 'https://GITHUB.COM/FashionChen111/Mail-Assistant-Plugin.git', commit: SHA_B },
      engines: { dsh: '>=0.2.2-rc.3 <0.3.0' },
    },
  ])

  const stable = parseTrustedMarketIndex(index)
  assert.equal(stable.version, '1.6.0')
  assert.equal(stable.commit, SHA_B)
  assert.equal(stable.targetSpec, `git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#${SHA_B}`)
  assert.equal(stable.publishedAt, new Date(1700000100 * 1000).toISOString())
  assert.equal(stable.dshRange, '>=0.2.2-rc.3 <0.3.0')

  const pre = parseTrustedMarketIndex(index, { includePrerelease: true })
  assert.equal(pre.version, '2.0.0-alpha.1')
  assert.equal(pre.commit, SHA_C)

  assert.throws(() => parseTrustedMarketIndex({ format: 2, plugins: [] }), /format/i)
})

test('resolveUpdateIndexUrl enforces HTTPS except localhost override', () => {
  assert.equal(resolveUpdateIndexUrl({}), DEFAULT_MARKET_INDEX_URL)
  assert.equal(resolveUpdateIndexUrl({ DSH_EXCHANGE_UPDATE_INDEX_URL: 'https://example.com/index.json' }), 'https://example.com/index.json')
  assert.equal(resolveUpdateIndexUrl({ DSH_EXCHANGE_UPDATE_INDEX_URL: 'http://127.0.0.1:8080/index.json' }), 'http://127.0.0.1:8080/index.json')
  assert.equal(resolveUpdateIndexUrl({ DSH_EXCHANGE_UPDATE_INDEX_URL: 'http://localhost:3000/index.json' }), 'http://localhost:3000/index.json')
  assert.throws(
    () => resolveUpdateIndexUrl({ DSH_EXCHANGE_UPDATE_INDEX_URL: 'http://evil.example/index.json' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
  )
})

test('detectInstallMode and checkForUpdates handle git, tarball, unknown, and size limits', async () => {
  assert.deepEqual(await detectInstallMode(undefined), { installMode: 'unknown', canOneClickUpdate: false, installedSource: null })
  assert.deepEqual(
    await detectInstallMode({
      async listBundles() {
        return [{ name: PLUGIN_PACKAGE_NAME, update: 'git', source: `git+${TRUSTED_REPO_URL}.git#${SHA_A}` }]
      },
    }),
    { installMode: 'git', canOneClickUpdate: true, installedSource: `git+${TRUSTED_REPO_URL}.git#${SHA_A}` },
  )
  assert.deepEqual(
    await detectInstallMode({
      async listBundles() {
        return [{ name: PLUGIN_PACKAGE_NAME, update: 'none', source: 'file:/tmp/plugin.tgz' }]
      },
    }),
    { installMode: 'tarball', canOneClickUpdate: false, installedSource: 'file:/tmp/plugin.tgz' },
  )

  const validBody = JSON.stringify(makeIndex([
    { version: '1.6.0', publishTimestamp: 1700000100, source: { type: 'git', url: TRUSTED_REPO_URL, commit: SHA_B }, engines: { dsh: '>=0.2.2-rc.3 <0.3.0' } },
  ]))

  const gitCtx = {
    get(key) {
      if (key === 'pluginManager') {
        return {
          async listBundles() {
            return [{ name: PLUGIN_PACKAGE_NAME, update: 'git', source: `git+${TRUSTED_REPO_URL}.git#${SHA_A}` }]
          },
        }
      }
      return undefined
    },
  }

  let requestedUrl = ''
  let requestedInit = null
  const res = await checkForUpdates({
    ctx: gitCtx,
    currentVersion: '1.5.0',
    fetchFn: async (url, init) => {
      requestedUrl = url
      requestedInit = init
      return new Response(validBody, { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  assert.match(new URL(requestedUrl).searchParams.get('_ts') || '', /^\d+$/)
  assert.equal(requestedInit?.cache, 'no-store')
  assert.equal(requestedInit?.headers?.['cache-control'], 'no-cache')
  assert.equal(res.currentVersion, '1.5.0')
  assert.equal(res.latestVersion, '1.6.0')
  assert.equal(res.updateAvailable, true)
  assert.equal(res.installMode, 'git')
  assert.equal(res.canOneClickUpdate, true)
  assert.equal(res.targetSpec, `git+${TRUSTED_REPO_URL}.git#${SHA_B}`)
  assert.equal(res.releaseUrl, RELEASES_PAGE_URL)

  // Oversized index > 256 KiB -> rejected
  const hugeBody = ' '.repeat(MAX_INDEX_BYTES + 10)
  await assert.rejects(
    () => checkForUpdates({
      ctx: gitCtx,
      currentVersion: '1.5.0',
      fetchFn: async () => new Response(hugeBody, { status: 200 }),
    }),
    /256 KiB|size|limit/i,
  )
})

test('createUpdateController.apply invokes pluginManager.updateBundle safely, enforces mutex, and handles refusals', async () => {
  const indexBody = JSON.stringify(makeIndex([
    { version: '1.6.0', publishTimestamp: 1700000100, source: { type: 'git', url: TRUSTED_REPO_URL, commit: SHA_B }, engines: { dsh: '>=0.2.2-rc.3 <0.3.0' } },
  ]))
  const fetchFn = async () => new Response(indexBody, { status: 200 })

  // 1. Async in-flight update -> 202 + concurrent call -> 409
  let resolveBundle
  const updateCalls = []
  const asyncCtx = {
    get(key) {
      if (key !== 'pluginManager') return undefined
      return {
        async listBundles() {
          return [{ name: PLUGIN_PACKAGE_NAME, update: 'git', source: `git+${TRUSTED_REPO_URL}.git#${SHA_A}` }]
        },
        updateBundle(name, version, options) {
          updateCalls.push({ name, version, options })
          return new Promise((resolve) => { resolveBundle = resolve })
        },
      }
    },
  }
  const ctrl = createUpdateController({ ctx: asyncCtx, fetchFn, currentVersionFn: () => '1.5.0', fastFailWaitMs: 30 })
  const first = await ctrl.apply()
  assert.equal(first.ok, true)
  assert.equal(first.statusCode, 202)
  assert.equal(first.status, 'updating')
  assert.equal(first.fromVersion, '1.5.0')
  assert.equal(first.toVersion, '1.6.0')
  assert.deepEqual(updateCalls[0], {
    name: PLUGIN_PACKAGE_NAME,
    version: '1.6.0',
    options: { spec: `git+${TRUSTED_REPO_URL}.git#${SHA_B}` },
  })

  const concurrent = await ctrl.apply()
  assert.equal(concurrent.ok, false)
  assert.equal(concurrent.statusCode, 409)
  assert.equal(concurrent.error, 'UPDATE_IN_PROGRESS')

  resolveBundle({ from: '1.5.0', to: '1.6.0', step: 'install', result: { changed: true, application: 'active' } })
  await new Promise((r) => setTimeout(r, 10))

  // 2. Tarball install -> 400 ONE_CLICK_UNAVAILABLE
  const tarballCtrl = createUpdateController({
    ctx: {
      get: (k) => k === 'pluginManager' ? {
        async listBundles() { return [{ name: PLUGIN_PACKAGE_NAME, update: 'none', source: 'file:/tmp/x.tgz' }] },
        async updateBundle() { throw new Error('should not be called') },
      } : undefined,
    },
    fetchFn,
    currentVersionFn: () => '1.5.0',
    fastFailWaitMs: 30,
  })
  const tarballRes = await tarballCtrl.apply()
  assert.equal(tarballRes.ok, false)
  assert.equal(tarballRes.statusCode, 400)
  assert.equal(tarballRes.error, 'ONE_CLICK_UNAVAILABLE')

  // 3. Already up to date -> 400 NO_UPDATE_AVAILABLE
  const latestCtrl = createUpdateController({
    ctx: asyncCtx,
    fetchFn,
    currentVersionFn: () => '1.6.0',
    fastFailWaitMs: 30,
  })
  const latestRes = await latestCtrl.apply()
  assert.equal(latestRes.ok, false)
  assert.equal(latestRes.statusCode, 400)
  assert.equal(latestRes.error, 'NO_UPDATE_AVAILABLE')

  // 4. Fast failure from pluginManager.updateBundle -> 400 UPDATE_FAILED
  const failCtrl = createUpdateController({
    ctx: {
      get: (k) => k === 'pluginManager' ? {
        async listBundles() { return [{ name: PLUGIN_PACKAGE_NAME, update: 'git', source: `git+${TRUSTED_REPO_URL}.git#${SHA_A}` }] },
        async updateBundle() {
          return {
            from: '1.5.0',
            to: '1.6.0',
            step: 'check',
            result: { changed: false, application: 'failed', error: { code: 'incompatible-version', diagnostic: 'needs newer DSH' } },
          }
        },
      } : undefined,
    },
    fetchFn,
    currentVersionFn: () => '1.5.0',
    fastFailWaitMs: 50,
  })
  const failRes = await failCtrl.apply()
  assert.equal(failRes.ok, false)
  assert.equal(failRes.statusCode, 400)
  assert.equal(failRes.error, 'UPDATE_FAILED')
})

test('detectMirrorFromSource and Gitee mirror auto-detection work without GitHub access', async () => {
  assert.equal(detectMirrorFromSource(`git+${GITEE_REPO_URL}.git#${SHA_A}`)?.id, 'gitee')
  assert.equal(detectMirrorFromSource(`git@gitee.com:chongfengshi/Mail-Assistant-Plugin.git#${SHA_A}`)?.id, 'gitee')
  assert.equal(detectMirrorFromSource(`github:FashionChen111/Mail-Assistant-Plugin#${SHA_A}`)?.id, 'github')
  assert.equal(detectMirrorFromSource('file:/tmp/plugin.tgz'), null)

  const indexJson = makeIndex([
    { version: '2.2.0', publishTimestamp: 1700000500, source: { type: 'git', url: TRUSTED_REPO_URL, commit: SHA_B }, engines: { dsh: '>=0.2.2-rc.3 <0.3.0' } },
  ])
  const encodedContent = Buffer.from(JSON.stringify(indexJson), 'utf8').toString('base64')

  const seenUrls = []
  const giteeCtx = {
    get(k) {
      if (k !== 'pluginManager') return undefined
      return {
        async listBundles() {
          return [{ name: PLUGIN_PACKAGE_NAME, update: 'git', source: `git+${GITEE_REPO_URL}.git#${SHA_A}` }]
        },
      }
    },
  }

  // 1. Gitee install hits Gitee API v5 (decodes base64) and rewrites targetSpec to same-origin Gitee
  const giteeRes = await checkForUpdates({
    ctx: giteeCtx,
    currentVersion: '2.1.0',
    fetchFn: async (url) => {
      seenUrls.push(url)
      if (url.startsWith('https://gitee.com/api/v5/')) {
        return new Response(JSON.stringify({ encoding: 'base64', content: encodedContent }), { status: 200 })
      }
      throw new Error('Unexpected URL: ' + url)
    },
  })
  assert.equal(seenUrls.length, 1)
  assert.equal(giteeRes.mirror, 'gitee')
  assert.equal(giteeRes.latestVersion, '2.2.0')
  assert.equal(giteeRes.targetSpec, `git+${GITEE_REPO_URL}.git#${SHA_B}`)
  assert.equal(giteeRes.releaseUrl, GITEE_RELEASES_PAGE_URL)

  // 2. When Gitee API v5 fails, falls back to Gitee raw WITHOUT _ts query param
  const rawUrls = []
  const rawFallbackRes = await checkForUpdates({
    ctx: giteeCtx,
    currentVersion: '2.1.0',
    fetchFn: async (url) => {
      rawUrls.push(url)
      if (url.startsWith('https://gitee.com/api/v5/')) {
        return new Response('rate limited', { status: 429 })
      }
      return new Response(JSON.stringify(indexJson), { status: 200 })
    },
  })
  assert.equal(rawUrls.length, 2)
  assert.equal(rawUrls[1], GITEE_MARKET_INDEX_URL)
  assert.equal(rawFallbackRes.targetSpec, `git+${GITEE_REPO_URL}.git#${SHA_B}`)

  // 3. Tarball install with blocked GitHub falls back to Gitee mirror automatically
  const tarballCtx = {
    get(k) {
      if (k !== 'pluginManager') return undefined
      return {
        async listBundles() {
          return [{ name: PLUGIN_PACKAGE_NAME, update: 'none', source: 'file:/tmp/plugin.tgz' }]
        },
      }
    },
  }
  const tarballFallback = await checkForUpdates({
    ctx: tarballCtx,
    currentVersion: '2.1.0',
    fetchFn: async (url) => {
      if (url.includes('raw.githubusercontent.com')) {
        throw new Error('connect ETIMEDOUT github')
      }
      if (url.startsWith(GITEE_API_MARKET_INDEX_URL.split('?')[0])) {
        return new Response(JSON.stringify({ encoding: 'base64', content: encodedContent }), { status: 200 })
      }
      throw new Error('Unexpected URL: ' + url)
    },
  })
  assert.equal(tarballFallback.mirror, 'gitee')
  assert.equal(tarballFallback.targetSpec, `git+${GITEE_REPO_URL}.git#${SHA_B}`)
  assert.equal(tarballFallback.releaseUrl, GITEE_RELEASES_PAGE_URL)
})
