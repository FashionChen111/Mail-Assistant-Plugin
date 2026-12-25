import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  buildDistTree,
  buildMarketIndex,
  createRuntimeManifest,
} from '../../scripts/build-dist.mjs'

const ROOT = resolve(import.meta.dirname, '../..')

test('createRuntimeManifest strips scripts and devDependencies while preserving bundle & exports', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
  const runtimePkg = createRuntimeManifest(pkg)

  assert.equal(runtimePkg.name, '@local/dsh-exchange')
  assert.equal(runtimePkg.version, pkg.version)
  assert.equal(runtimePkg.scripts, undefined)
  assert.equal(runtimePkg.devDependencies, undefined)
  assert.deepEqual(runtimePkg.dsh, pkg.dsh)
  assert.deepEqual(runtimePkg.exports, pkg.exports)
  assert.deepEqual(runtimePkg.engines, pkg.engines)
  assert.deepEqual(runtimePkg.peerDependencies, pkg.peerDependencies)
})

test('buildDistTree outputs pre-bundled runtime files with zero prepare script', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-ex-dist-test-'))
  try {
    const res = await buildDistTree({ rootDir: ROOT, outDir })
    assert.equal(res.outDir, outDir)
    assert.ok(res.fileCount >= 20)

    const pkg = JSON.parse(await readFile(join(outDir, 'package.json'), 'utf8'))
    assert.equal(pkg.scripts, undefined)
    assert.equal(pkg.devDependencies, undefined)

    const ewsStat = await stat(join(outDir, 'dist/ews.cjs'))
    assert.ok(ewsStat.size > 100_000)
    await stat(join(outDir, 'dist/ews-notices.txt'))
    await stat(join(outDir, 'src/updater.js'))
    await stat(join(outDir, 'client.js'))
    await stat(join(outDir, 'index.js'))
    await stat(join(outDir, 'locale/en.json'))
    await stat(join(outDir, 'docs/DETAIL.md'))
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
})

test('buildMarketIndex generates valid DSH format-1 index sorted descending by SemVer and deduplicated', () => {
  const sha1 = '1'.repeat(40)
  const sha2 = '2'.repeat(40)
  const sha2New = '3'.repeat(40)

  const first = buildMarketIndex({
    version: '1.5.0',
    commit: sha1,
    publishTimestamp: 1700000000,
    dshRange: '>=0.2.2-rc.3 <0.3.0',
  })
  assert.equal(first.format, 1)
  assert.equal(first.plugins.length, 1)
  assert.equal(first.plugins[0].name, '@local/dsh-exchange')
  assert.equal(first.plugins[0].versions.length, 1)
  assert.equal(first.plugins[0].versions[0].source.commit, sha1)

  const second = buildMarketIndex({
    existingIndex: first,
    version: '1.6.0',
    commit: sha2,
    publishTimestamp: 1700000100,
  })
  assert.deepEqual(second.plugins[0].versions.map((v) => v.version), ['1.6.0', '1.5.0'])
  assert.deepEqual(second.plugins[0].versions.map((v) => v.engines.dsh), [
    '>=0.3.0-rc.4 <0.4.0',
    '>=0.2.2-rc.3 <0.3.0',
  ])

  // Re-running for same version updates commit in place without duplicates
  const updated = buildMarketIndex({
    existingIndex: second,
    version: '1.6.0',
    commit: sha2New,
    publishTimestamp: 1700000200,
  })
  assert.deepEqual(updated.plugins[0].versions.map((v) => v.version), ['1.6.0', '1.5.0'])
  assert.equal(updated.plugins[0].versions[0].source.commit, sha2New)

  assert.throws(() => buildMarketIndex({ version: '1.6.0', commit: 'not-a-sha' }), /40-char|hex|commit/i)
})
