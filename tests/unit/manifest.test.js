import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')

test('package.json declares valid DSH 0.3.0-rc.4 bundle and client manifest', async () => {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@local/dsh-exchange')
  assert.equal(pkg.license, 'MIT')
  assert.ok(pkg.files.includes('LICENSE'))
  assert.equal(pkg.version, '4.0.0')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.4 <0.4.0')
  assert.equal(pkg.engines.node, '^24.22.3 || >=26.13.1')
  for (const service of ['credentials', 'error', 'home-paths', 'tools']) {
    const name = `@deepseek-ai/dsh-${service}`
    assert.equal(pkg.devDependencies[name], '0.3.0-rc.4')
    assert.equal(pkg.peerDependencies[name], pkg.engines.dsh)
  }
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.devDependencies['ews-javascript-api'], '0.15.3')
  assert.equal(pkg.devDependencies.esbuild, '0.28.2')
  assert.ok(pkg.files.includes('dist/ews.cjs'))
  assert.ok(pkg.files.includes('dist/ews-notices.txt'))
  assert.equal(pkg.scripts.prepare, 'node scripts/build-ews.mjs')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./package.json'], './package.json')

  const connectionSrc = await readFile(resolve(ROOT, 'src/ews/connection.js'), 'utf8')
  assert.match(connectionSrc, /from ['"]\.\.\/\.\.\/dist\/ews\.cjs['"]/)
  assert.doesNotMatch(connectionSrc, /from ['"](?:ews-javascript-api|@ewsjs\/xhr)['"]/)
})

test('locale/en.json, locale/zh.json, cordis.patch.yml, and icon.svg satisfy DSH metadata rules', async () => {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'))
  const en = JSON.parse(await readFile(resolve(ROOT, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(await readFile(resolve(ROOT, 'locale/zh.json'), 'utf8'))
  assert.ok(en.meta.title && en.meta.description)
  assert.ok(zh.meta.title && zh.meta.description)
  assert.doesNotMatch(en.meta.description, /Jira/i)
  assert.doesNotMatch(zh.meta.description, /Jira/i)
  assert.equal(en.meta.detail, 'docs/DETAIL.md')
  assert.equal(zh.meta.detail, 'docs/DETAIL.zh.md')
  assert.ok(Array.isArray(pkg.files))
  assert.ok(pkg.files.includes(en.meta.detail))
  assert.ok(pkg.files.includes(zh.meta.detail))
  assert.ok(!pkg.files.includes('docs'), 'package.json files should package detail docs without leaking internal docs/ specs')

  for (const detailRelPath of [en.meta.detail, zh.meta.detail]) {
    assert.equal(typeof detailRelPath, 'string')
    assert.ok(!detailRelPath.includes('\\') && !/^[A-Za-z][A-Za-z\d+.-]*:/u.test(detailRelPath))
    assert.ok(!detailRelPath.split('/').some((seg) => seg === '' || seg === '.' || seg === '..'))
    assert.match(detailRelPath, /\.(?:md|markdown)$/iu)
    const detailStat = await stat(resolve(ROOT, detailRelPath))
    assert.ok(detailStat.size > 0 && detailStat.size <= 1024 * 1024)
  }

  const expectedTools = [
    'exchange_list_folders',
    'exchange_create_folder',
    'exchange_search_emails',
    'exchange_read_email',
    'exchange_list_recent_emails',
    'exchange_save_draft',
    'exchange_reply_draft',
    'exchange_forward_draft',
    'exchange_update_draft',
    'exchange_delete_draft',
    'exchange_get_thread',
    'exchange_download_attachment',
    'exchange_save_email',
    'exchange_move_email',
    'exchange_mark_email',
    'exchange_delete_email',
  ]
  const removedToolsRe = /exchange_parse_jira_notifications|exchange_extract_todos|exchange_summarize_project/

  const enDetail = await readFile(resolve(ROOT, en.meta.detail), 'utf8')
  const zhDetail = await readFile(resolve(ROOT, zh.meta.detail), 'utf8')
  for (const doc of [enDetail, zhDetail]) {
    assert.doesNotMatch(doc, /<div\b|<img\b/i, 'detail doc should be pure Markdown without raw HTML omitted by DSH')
    assert.doesNotMatch(doc, /img\.shields\.io/i, 'detail doc should avoid external badge images')
    assert.doesNotMatch(doc, /\.\/README(?:\.zh-CN|\.en)?\.md/, 'detail doc should avoid relative README links')
    assert.doesNotMatch(doc, removedToolsRe)
    for (const toolName of expectedTools) {
      assert.ok(doc.includes(toolName), `detail doc should mention ${toolName}`)
    }
    assert.match(doc, /@mail/)
  }
  assert.match(zhDetail, /[\u4e00-\u9fff]/)
  assert.match(zhDetail, /仅草稿|草稿箱/)
  assert.match(zhDetail, /操作历史/)
  assert.match(enDetail, /Draft-only|Drafts/i)
  assert.match(enDetail, /Activity History/i)

  const patch = await readFile(resolve(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /id:\s*dsh-exchange/)
  assert.match(patch, /name:\s*['"]@local\/dsh-exchange['"]/)
  const iconBuf = await readFile(resolve(ROOT, 'icon.svg'), 'utf8')
  const iconStat = await stat(resolve(ROOT, 'icon.svg'))
  assert.ok(iconStat.size <= 256 * 1024)
  assert.match(iconBuf, /viewBox="0 0 36 36"/)
  assert.doesNotMatch(iconBuf, /<script|<style|<text|<image|foreignObject/i)
})

test('README.md (Chinese default) and README.en.md cross-link with Shields.io badges, exclude archived legacy lines, and are packaged in package.json files', async () => {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'))
  assert.ok(
    Array.isArray(pkg.files)
    && pkg.files.includes('README.md')
    && pkg.files.includes('README.en.md')
    && !pkg.files.includes('README.zh-CN.md'),
  )

  const removedToolsRe = /exchange_parse_jira_notifications|exchange_extract_todos|exchange_summarize_project/
  const zhReadme = await readFile(resolve(ROOT, 'README.md'), 'utf8')
  const enReadme = await readFile(resolve(ROOT, 'README.en.md'), 'utf8')
  assert.match(zhReadme, /README\.en\.md/)
  assert.doesNotMatch(zhReadme, /README\.zh-CN\.md/)
  assert.match(zhReadme, /img\.shields\.io/)
  assert.match(zhReadme, /操作历史/)
  assert.match(zhReadme, /16/)
  assert.ok(zhReadme.includes(pkg.engines.dsh))
  assert.match(zhReadme, /不兼容 DSH `0\.2\.x`/)
  assert.match(zhReadme, /exchange_forward_draft/)
  assert.match(zhReadme, /exchange_create_folder/)
  assert.doesNotMatch(zhReadme, removedToolsRe)
  assert.doesNotMatch(zhReadme, /0\.2\.0-rc\.?1/)
  assert.doesNotMatch(zhReadme, /0\.2\.3-alpha\.2/)

  assert.match(enReadme, /README\.md/)
  assert.doesNotMatch(enReadme, /README\.zh-CN\.md/)
  assert.match(enReadme, /img\.shields\.io/)
  assert.match(enReadme, /Activity History/i)
  assert.match(enReadme, /16/)
  assert.ok(enReadme.includes(pkg.engines.dsh))
  assert.match(enReadme, /incompatible with DSH `0\.2\.x`/i)
  assert.match(enReadme, /exchange_forward_draft/)
  assert.match(enReadme, /exchange_create_folder/)
  assert.doesNotMatch(enReadme, removedToolsRe)
  assert.doesNotMatch(enReadme, /0\.2\.0-rc\.?1/)
  assert.doesNotMatch(enReadme, /0\.2\.3-alpha\.2/)
})
