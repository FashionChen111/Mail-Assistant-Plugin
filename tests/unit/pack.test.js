import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { formatReleaseTarballName, resolveDshVersion } from '../../scripts/pack.mjs'

const execFileAsync = promisify(execFile)
const ROOT = resolve(import.meta.dirname, '../..')

test('resolveDshVersion and formatReleaseTarballName build Mail-Assistant-DSH-<dsh>-v<ver>.tgz', () => {
  assert.equal(
    resolveDshVersion({
      version: '1.4.0',
      engines: { dsh: '>=0.2.2-rc.3 <0.3.0' },
      devDependencies: { '@deepseek-ai/dsh-tools': '0.2.2-rc.3' },
    }),
    '0.2.2-rc.3',
  )
  assert.equal(
    resolveDshVersion({
      version: '1.4.0',
      engines: { dsh: '0.2.3-alpha.2' },
    }),
    '0.2.3-alpha.2',
  )
  assert.equal(
    resolveDshVersion({
      version: '1.4.0',
      engines: { dsh: '>=0.2.2-rc.3 <0.3.0' },
    }),
    '0.2.2-rc.3',
  )
  assert.equal(
    formatReleaseTarballName({
      version: '1.4.0',
      engines: { dsh: '>=0.2.2-rc.3 <0.3.0' },
      devDependencies: { '@deepseek-ai/dsh-tools': '0.2.2-rc.3' },
    }),
    'Mail-Assistant-DSH-0.2.2-rc.3-v1.4.0.tgz',
  )
  assert.equal(
    formatReleaseTarballName({
      version: '1.4.1',
      engines: { dsh: '0.2.3-alpha.2' },
      devDependencies: { '@deepseek-ai/dsh-tools': '0.2.3-alpha.2' },
    }),
    'Mail-Assistant-DSH-0.2.3-alpha.2-v1.4.1.tgz',
  )
  assert.throws(() => resolveDshVersion({ version: '1.4.0' }), /DSH version/i)
})

test('package.json exposes pack:release and READMEs document the Mail-Assistant-DSH tarball naming', async () => {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts['pack:release'], 'node scripts/pack.mjs')
  const expectedName = formatReleaseTarballName(pkg)

  for (const file of ['README.md', 'README.en.md']) {
    const text = await readFile(resolve(ROOT, file), 'utf8')
    assert.ok(text.includes(expectedName), `${file} should reference ${expectedName}`)
    assert.doesNotMatch(text, /local-dsh-exchange-\d+\.\d+\.\d+\.tgz/, `${file} should not use legacy local-dsh-exchange-*.tgz naming`)
  }
})

test('scripts/pack.mjs builds a cleanly named tarball in --pack-destination without leaving temp artifacts', async () => {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'))
  const expectedName = formatReleaseTarballName(pkg)
  const outDir = await mkdtemp(join(tmpdir(), 'mail-assistant-pack-test-'))
  try {
    const { stdout } = await execFileAsync(process.execPath, [resolve(ROOT, 'scripts/pack.mjs'), '--pack-destination', outDir], {
      cwd: ROOT,
    })
    assert.ok(stdout.includes(expectedName))
    const entries = await readdir(outDir)
    assert.deepEqual(entries, [expectedName])
    const tarballPath = join(outDir, expectedName)
    const info = await stat(tarballPath)
    assert.ok(info.size > 100_000, 'packed tarball should include pre-bundled dist/ews.cjs')

    const { stdout: tarList } = await execFileAsync('tar', ['-tzf', tarballPath], { cwd: ROOT })
    const files = tarList.trim().split('\n')
    assert.ok(files.includes('package/dist/ews.cjs'), 'tarball must include package/dist/ews.cjs')
    assert.ok(files.includes('package/dist/ews-notices.txt'), 'tarball must include package/dist/ews-notices.txt')

    const { stdout: packedPkgRaw } = await execFileAsync('tar', ['-xOf', tarballPath, 'package/package.json'], { cwd: ROOT })
    const packedPkg = JSON.parse(packedPkgRaw)
    assert.equal(packedPkg.dependencies, undefined, 'tarball package.json must have zero runtime dependencies')

    const { stdout: packedConnSrc } = await execFileAsync('tar', ['-xOf', tarballPath, 'package/src/ews/connection.js'], { cwd: ROOT })
    assert.match(packedConnSrc, /from ['"]\.\.\/\.\.\/dist\/ews\.cjs['"]/)
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
})

test('.github/workflows/release.yml automates tag-based testing, pack:release, and GitHub Release upload', async () => {
  const workflow = await readFile(resolve(ROOT, '.github/workflows/release.yml'), 'utf8')
  assert.match(workflow, /tags:\s*\n\s*-\s*['"]v\*['"]/)
  assert.match(workflow, /contents:\s*write/)
  assert.match(workflow, /npm test/)
  assert.match(workflow, /npm run test:integration/)
  assert.match(workflow, /pack:release/)
  assert.match(workflow, /gh release (?:create|upload)/)
  assert.match(workflow, /id:\s*dist/)
  assert.ok(workflow.includes('echo "dist_sha=${DIST_SHA}" >> "$GITHUB_OUTPUT"'))
  assert.ok(workflow.includes('DIST_SHA: ${{ steps.dist.outputs.dist_sha || github.sha }}'))
  assert.ok(workflow.includes('git+https://github.com/${REPO}.git#${DIST_SHA}'))
  assert.ok(
    workflow.indexOf('Publish GitHub dist branch & DSH market index') < workflow.indexOf('Publish GitHub Release'),
    'dist commit must be published before Release notes embed its pinned Git URL',
  )
})
