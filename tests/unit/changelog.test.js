import test from 'node:test'
import assert from 'node:assert/strict'
import { RELEASE_NOTES, getReleaseNote } from '../../src/changelog.js'

test('RELEASE_NOTES entries define valid bilingual titles and highlights newest-first', () => {
  assert.ok(Array.isArray(RELEASE_NOTES) && RELEASE_NOTES.length >= 10)
  assert.equal(RELEASE_NOTES[0].version, '4.0.0')

  for (const entry of RELEASE_NOTES) {
    assert.ok(entry.version && entry.date)
    assert.ok(typeof entry.title?.zh === 'string' && entry.title.zh.length > 0)
    assert.ok(typeof entry.title?.en === 'string' && entry.title.en.length > 0)
    assert.ok(Array.isArray(entry.highlights?.zh) && entry.highlights.zh.length > 0)
    assert.ok(Array.isArray(entry.highlights?.en) && entry.highlights.en.length > 0)
  }
})

test('getReleaseNote returns cloned entries for known versions and falls back safely for unknown versions', () => {
  const v400 = getReleaseNote('4.0.0')
  for (const language of ['zh', 'en']) {
    const notes = v400.highlights[language].join('\n')
    assert.match(notes, /0\.3\.0-rc\.4/)
    assert.match(notes, /0\.2\.x/)
    assert.match(notes, /@mail/)
  }

  const v310 = getReleaseNote('3.1.0')
  assert.equal(v310.version, '3.1.0')
  assert.match(v310.highlights.zh.join('\n'), /本地索引|目录层级|ParentView/)

  const v200 = getReleaseNote('2.0.0')
  assert.equal(v200.version, '2.0.0')
  assert.match(v200.title.zh, /热更新|更新/)
  assert.match(v200.highlights.zh.join('\n'), /更新说明弹窗/)

  const v160 = getReleaseNote('1.6.0')
  assert.equal(v160.version, '1.6.0')
  assert.ok(v160.highlights.en.length > 0)

  // Returned object must be detached from RELEASE_NOTES
  v200.highlights.zh.push('mutated')
  assert.equal(getReleaseNote('2.0.0').highlights.zh.includes('mutated'), false)

  const v210 = getReleaseNote('2.1.0')
  assert.equal(v210.version, '2.1.0')
  assert.match(v210.highlights.zh.join('\n'), /全部有权限|全邮箱/)

  const v230 = getReleaseNote('2.3.0')
  assert.equal(v230.version, '2.3.0')
  assert.match(v230.highlights.zh.join('\n'), /exchange_save_email|本地备份/)

  const v231 = getReleaseNote('2.3.1')
  assert.equal(v231.version, '2.3.1')
  assert.match(v231.highlights.zh.join('\n'), /备份历史|backup-history\.jsonl/)

  const unknown = getReleaseNote('9.9.9')
  assert.equal(unknown.version, '9.9.9')
  assert.deepEqual(unknown.highlights.zh, getReleaseNote(RELEASE_NOTES[0].version).highlights.zh)
})
