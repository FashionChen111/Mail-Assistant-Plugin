import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEMVER_RE = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/

export function resolveDshVersion(pkg) {
  const candidates = [
    pkg?.devDependencies?.['@deepseek-ai/dsh-tools'],
    pkg?.engines?.dsh,
  ]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const match = candidate.match(SEMVER_RE)
    if (match) return match[0]
  }
  throw new Error('Unable to determine target DSH version from package.json (devDependencies or engines.dsh)')
}

export function formatReleaseTarballName(pkg) {
  const version = typeof pkg?.version === 'string' ? pkg.version.trim() : ''
  if (!version) throw new Error('package.json is missing a valid version')
  const dshVersion = resolveDshVersion(pkg)
  return `Mail-Assistant-DSH-${dshVersion}-v${version}.tgz`
}

function parseArgs(argv, defaultDest) {
  let destDir = defaultDest
  let dryRun = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--pack-destination' || arg === '--out-dir') {
      const next = argv[i + 1]
      if (!next) throw new Error(`${arg} requires a directory path`)
      destDir = resolve(next)
      i += 1
    } else if (arg.startsWith('--pack-destination=')) {
      destDir = resolve(arg.slice('--pack-destination='.length))
    } else if (arg.startsWith('--out-dir=')) {
      destDir = resolve(arg.slice('--out-dir='.length))
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return { destDir, dryRun }
}

async function main() {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const targetName = formatReleaseTarballName(pkg)
  const { destDir, dryRun } = parseArgs(process.argv.slice(2), root)
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'

  if (dryRun) {
    const result = spawnSync(npmBin, ['pack', '--dry-run'], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    if (result.status !== 0) process.exit(result.status ?? 1)
    process.stdout.write(`${targetName}\n`)
    return
  }

  await mkdir(destDir, { recursive: true })
  const stageDir = await mkdtemp(join(destDir, '.pack-tmp-'))
  try {
    const result = spawnSync(npmBin, ['pack', '--pack-destination', stageDir], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    if (result.status !== 0) process.exit(result.status ?? 1)
    const packed = (await readdir(stageDir)).filter((name) => name.endsWith('.tgz'))
    if (packed.length !== 1) {
      throw new Error(`Expected 1 tarball from npm pack, found ${packed.length}: ${packed.join(', ')}`)
    }
    const targetPath = join(destDir, targetName)
    await rename(join(stageDir, packed[0]), targetPath)
    process.stdout.write(`${targetPath}\n`)
  } finally {
    await rm(stageDir, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
