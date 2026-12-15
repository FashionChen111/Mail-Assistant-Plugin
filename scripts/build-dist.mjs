import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareSemver, parseSemver } from '../src/updater.js'

const COMMIT_RE = /^[0-9a-f]{40}$/
const DEFAULT_REPO_URL = 'https://github.com/FashionChen111/Mail-Assistant-Plugin'

export function createRuntimeManifest(pkg) {
  const out = {}
  const keys = [
    'name',
    'version',
    'description',
    'license',
    'private',
    'type',
    'main',
    'icon',
    'engines',
    'exports',
    'files',
    'peerDependencies',
    'dsh',
  ]
  for (const key of keys) {
    if (pkg[key] !== undefined) {
      out[key] = structuredClone(pkg[key])
    }
  }
  return out
}

export function buildMarketIndex({
  existingIndex,
  version,
  commit,
  publishTimestamp = Math.floor(Date.now() / 1000),
  dshRange = '>=0.2.2-rc.3 <0.3.0',
  repoUrl = DEFAULT_REPO_URL,
} = {}) {
  if (!parseSemver(version)) {
    throw new Error(`Invalid SemVer version: ${String(version)}`)
  }
  const cleanCommit = typeof commit === 'string' ? commit.trim().toLowerCase() : ''
  if (!COMMIT_RE.test(cleanCommit)) {
    throw new Error(`commit must be a 40-char lowercase hex SHA, got: ${String(commit)}`)
  }
  const cleanRepo = String(repoUrl || DEFAULT_REPO_URL).replace(/\/+$/, '').replace(/\.git$/i, '')
  const ts = Math.trunc(Number(publishTimestamp))
  if (!Number.isFinite(ts) || ts <= 0) {
    throw new Error(`Invalid publishTimestamp: ${String(publishTimestamp)}`)
  }

  const existingVersions = Array.isArray(existingIndex?.plugins?.[0]?.versions)
    ? existingIndex.plugins[0].versions.filter(
        (entry) => entry && typeof entry === 'object' && parseSemver(entry.version) !== null,
      )
    : []

  const byVersion = new Map()
  for (const entry of existingVersions) {
    byVersion.set(entry.version.trim(), entry)
  }
  byVersion.set(version.trim(), {
    version: version.trim(),
    publishTimestamp: ts,
    source: {
      type: 'git',
      url: cleanRepo,
      commit: cleanCommit,
    },
    engines: {
      dsh: dshRange,
    },
  })

  const versions = Array.from(byVersion.values()).sort((a, b) => compareSemver(b.version, a.version))

  return {
    format: 1,
    title: {
      en: 'Mail Assistant Plugin Market',
      zh: 'Mail Assistant 插件市场',
    },
    description: {
      en: 'Official GitHub release index for Mail Assistant (@local/dsh-exchange).',
      zh: 'Mail Assistant（@local/dsh-exchange）官方 GitHub 发布索引。',
    },
    metadata: {
      categories: {},
      labels: {},
      sortKeys: {},
    },
    plugins: [
      {
        name: '@local/dsh-exchange',
        title: {
          en: 'Mail Assistant',
          zh: 'Mail Assistant 邮箱助理',
        },
        description: {
          en: 'Privacy-first Exchange mail assistant (Network EWS + NTLM or Local macOS Outlook) with folder privacy controls, thread tracking, reply/forward drafts with attachments, categories/importance & batch organization, local .eml backup, and draft-only composition via @mail.',
          zh: '通过 @mail 按需启用 Exchange 邮箱助理（支持联网 EWS + NTLM 或本地 macOS Outlook），提供目录权限隔离、检索与线程追踪、原生回复/转发草稿与附件、分类/重要度与批量整理、本地 .eml 备份以及仅保存草稿不直接发送。',
        },
        homepage: cleanRepo,
        repository: {
          url: cleanRepo,
        },
        metadata: {
          keywords: ['exchange', 'ews', 'mail', 'email', 'outlook'],
          labels: [],
          sortKeys: {},
        },
        versions,
      },
    ],
  }
}

async function collectFilesMatchingPattern(rootDir, pattern) {
  const srcExtMatch = /^src\/\*\*\/\*\.([A-Za-z0-9]+)$/.exec(pattern)
  if (srcExtMatch) {
    const ext = `.${srcExtMatch[1]}`
    const out = []
    async function walk(dir) {
      const entries = await readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (entry.isFile() && entry.name.endsWith(ext)) {
          out.push(relative(rootDir, full))
        }
      }
    }
    await walk(join(rootDir, 'src'))
    return out
  }
  if (pattern === 'locale/*.json') {
    const dir = join(rootDir, 'locale')
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.json'))
      .map((e) => join('locale', e.name))
  }
  return [pattern]
}

export async function buildDistTree({ rootDir, outDir }) {
  const absRoot = resolve(rootDir)
  const absOut = resolve(outDir)
  if (absOut === absRoot) {
    throw new Error('outDir must not be the same as rootDir')
  }

  for (const required of ['dist/ews.cjs', 'dist/ews-notices.txt']) {
    try {
      await stat(join(absRoot, required))
    } catch {
      throw new Error(`Missing pre-bundled asset ${required}. Run "npm run prepare" first.`)
    }
  }

  const pkg = JSON.parse(await readFile(join(absRoot, 'package.json'), 'utf8'))
  const filePatterns = Array.isArray(pkg.files) ? pkg.files : []
  const relFiles = new Set()
  for (const pattern of filePatterns) {
    for (const rel of await collectFilesMatchingPattern(absRoot, pattern)) {
      relFiles.add(rel)
    }
  }

  await rm(absOut, { recursive: true, force: true })
  await mkdir(absOut, { recursive: true })

  for (const rel of relFiles) {
    const srcPath = join(absRoot, rel)
    const destPath = join(absOut, rel)
    await mkdir(dirname(destPath), { recursive: true })
    await cp(srcPath, destPath)
  }

  const runtimeManifest = createRuntimeManifest(pkg)
  await writeFile(join(absOut, 'package.json'), `${JSON.stringify(runtimeManifest, null, 2)}\n`, 'utf8')

  return {
    outDir: absOut,
    version: runtimeManifest.version,
    fileCount: relFiles.size + 1,
  }
}

function parseCliArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out-dir') opts.outDir = argv[++i]
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length)
    else if (arg === '--market-index') opts.marketIndex = argv[++i]
    else if (arg.startsWith('--market-index=')) opts.marketIndex = arg.slice('--market-index='.length)
    else if (arg === '--commit') opts.commit = argv[++i]
    else if (arg.startsWith('--commit=')) opts.commit = arg.slice('--commit='.length)
    else if (arg === '--version') opts.version = argv[++i]
    else if (arg.startsWith('--version=')) opts.version = arg.slice('--version='.length)
    else if (arg === '--timestamp') opts.timestamp = argv[++i]
    else if (arg.startsWith('--timestamp=')) opts.timestamp = arg.slice('--timestamp='.length)
    else throw new Error(`Unknown option: ${arg}`)
  }
  return opts
}

async function main() {
  const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const opts = parseCliArgs(process.argv.slice(2))

  if (opts.outDir) {
    const res = await buildDistTree({ rootDir, outDir: opts.outDir })
    process.stdout.write(`${JSON.stringify(res)}\n`)
  }

  if (opts.marketIndex) {
    const pkg = JSON.parse(await readFile(join(rootDir, 'package.json'), 'utf8'))
    const targetPath = resolve(opts.marketIndex)
    let existingIndex
    try {
      existingIndex = JSON.parse(await readFile(targetPath, 'utf8'))
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
    const nextIndex = buildMarketIndex({
      existingIndex,
      version: opts.version || pkg.version,
      commit: opts.commit,
      publishTimestamp: opts.timestamp ? Number(opts.timestamp) : Math.floor(Date.now() / 1000),
      dshRange: pkg.engines?.dsh || '>=0.2.2-rc.3 <0.3.0',
    })
    await mkdir(dirname(targetPath), { recursive: true })
    await writeFile(targetPath, `${JSON.stringify(nextIndex, null, 2)}\n`, 'utf8')
    process.stdout.write(`${targetPath}\n`)
  }

  if (!opts.outDir && !opts.marketIndex) {
    throw new Error('Specify --out-dir <dir> and/or --market-index <path> --commit <40-hex-sha>')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
