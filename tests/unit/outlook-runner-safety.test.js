import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import {
  mapOutlookError,
  sanitizeOutlookErrorText,
  unsafeFolderMessage,
} from '../../src/outlook/errors.js'
import {
  createOsascriptRunner,
  parseFramedResponse,
  RESULT_START_MARKER,
  RESULT_END_MARKER,
} from '../../src/outlook/runner.js'

function createStubRunner({ stdout = '', stderr = '', exitCode = 0, exitSignal = null } = {}) {
  return createOsascriptRunner({
    platform: 'darwin',
    bridgeScript: '// STUB_BRIDGE\n',
    spawnFn() {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.stdin = new EventEmitter()
      child.stdin.end = () => {}
      child.exitCode = null
      child.killed = false
      child.kill = () => {
        child.killed = true
      }

      queueMicrotask(() => {
        if (stdout) {
          child.stdout.emit('data', Buffer.from(stdout, 'utf8'))
        }
        if (stderr) {
          child.stderr.emit('data', Buffer.from(stderr, 'utf8'))
        }
        child.exitCode = exitCode
        child.emit('close', exitCode, exitSignal)
      })
      return child
    },
  })
}

function assertNoLeak(err, forbiddenSubstrings) {
  const serialized = `${err?.message ?? ''}\n${JSON.stringify(err?.details ?? {})}`
  for (const token of forbiddenSubstrings) {
    assert.equal(
      serialized.includes(token),
      false,
      `Expected error output not to leak "${token}", got: ${serialized}`,
    )
  }
}

test('runner preserves email content containing RESULT_START_MARKER and RESULT_END_MARKER across multiline, CRLF, and single-line frames', async () => {
  const S = RESULT_START_MARKER
  const E = RESULT_END_MARKER

  const cases = [
    {
      name: 'subject contains START marker (multiline)',
      data: { subject: `Notice ${S} inside subject`, body: 'normal text' },
      buildStdout: (json) => `${S}\n${json}\n${E}\n`,
    },
    {
      name: 'body contains END marker (multiline)',
      data: { subject: 'normal', body: `before ${E} after` },
      buildStdout: (json) => `${S}\n${json}\n${E}\n`,
    },
    {
      name: 'body contains both markers and spoofed frame plus escaped quotes and backslashes',
      data: {
        subject: `${S} / ${E}`,
        body: `line1\n${S}\n{"ok":true,"data":{"spoofed":true}}\n${E}\nquote:" backslash:\\ trailing:\\" } {`,
      },
      buildStdout: (json) => `stray prefix\n${S}\n${json}\n${E}\nstray suffix\n`,
    },
    {
      name: 'no-newline single-line frame with markers inside data and inline noise',
      data: { subject: `inline ${S} ${E}`, body: `tail ${E} ${S}` },
      buildStdout: (json) => `prefix noise ${S}${json}${E} suffix noise`,
    },
    {
      name: 'CRLF frame with stray markers and broken braces in surrounding noise',
      data: { body: `value ${S} and ${E}` },
      buildStdout: (json) =>
        `warn: init ${S} { broken\r\nnoise ${S} "unclosed\r\n${S}\r\n${json}\r\n${E}\r\npost ${E} ${S}\r\n`,
    },
    {
      name: 'preceding noise has marker with unmatched quote before valid single-line frame',
      data: { body: `exact ${E} data` },
      buildStdout: (json) => `debug ${S} { "broken\n${S}${json}${E}`,
    },
    {
      name: 'many repeated START markers inside body complete quickly in linear time',
      data: { body: `${S} `.repeat(2000) + E },
      buildStdout: (json) => `${S}\n${json}\n${E}\n`,
    },
  ]

  for (const tc of cases) {
    const json = JSON.stringify({ ok: true, data: tc.data })
    const runner = createStubRunner({ stdout: tc.buildStdout(json), exitCode: 0 })
    const res = await runner.invoke({ op: 'getMessage' })
    assert.deepEqual(res.data, tc.data, `Failed case: ${tc.name}`)
  }
})

test('runner rejects truncated, malformed, non-envelope, and error outputs instead of treating them as success', async () => {
  const S = RESULT_START_MARKER
  const E = RESULT_END_MARKER

  const badOutputs = [
    { name: 'empty stdout', stdout: '' },
    { name: 'plain text without markers', stdout: 'some warning output\n' },
    { name: 'missing START marker', stdout: `{"ok":true,"data":{}}\n${E}\n` },
    { name: 'missing outer END marker even when data contains END marker', stdout: `${S}\n{"ok":true,"data":{"body":"${E}"}}\n` },
    { name: 'truncated mid-string after inner END marker', stdout: `${S}\n{"ok":true,"data":{"body":"before ${E} after` },
    { name: 'truncated mid-string with inner spoofed frame', stdout: `${S}\n{"ok":true,"data":{"body":"${S}\\n{\\"ok\\":true,\\"data\\":1}\\n${E}` },
    { name: 'garbage between JSON object and END marker', stdout: `${S}\n{"ok":true,"data":{"a":1}} CORRUPTED\n${E}\n` },
    { name: 'invalid JSON inside markers', stdout: `${S}\n{"ok":true,"data":}\n${E}\n` },
    { name: 'JSON array instead of envelope object', stdout: `${S}\n[1,2,3]\n${E}\n` },
    { name: 'JSON string instead of envelope object', stdout: `${S}\n"ok"\n${E}\n` },
    { name: 'JSON object missing boolean ok field', stdout: `${S}\n{"data":{"a":1}}\n${E}\n` },
    { name: 'JSON object with non-boolean ok field', stdout: `${S}\n{"ok":"true","data":{"a":1}}\n${E}\n` },
  ]

  for (const tc of badOutputs) {
    const runner = createStubRunner({ stdout: tc.stdout, exitCode: 0 })
    await assert.rejects(
      () => runner.invoke({ op: 'getMessage' }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.op === 'getMessage',
      `Expected rejection for malformed case: ${tc.name}`,
    )
  }

  // Structured bridge error frame with sensitive text must reject with mapped code and zero leak
  const errRunner = createStubRunner({
    stdout: `${S}\n${JSON.stringify({
      ok: false,
      error: { code: 'ITEM_NOT_FOUND', message: 'Cannot get confidential text QA_MESSAGE_BODY' },
    })}\n${E}\n`,
    exitCode: 0,
  })
  await assert.rejects(
    () => errRunner.invoke({ op: 'getMessage' }),
    (err) => {
      assert.equal(err instanceof ExchangeError, true)
      assert.equal(err.code, ERROR_CODES.EMAIL_001)
      assert.equal(err.details.op, 'getMessage')
      assert.equal(err.details.reason, 'item_not_found')
      assert.equal('detail' in err.details, false)
      assertNoLeak(err, ['QA_MESSAGE_BODY', 'confidential'])
      return true
    },
  )
})

test('runner refuses to succeed on non-zero exit code or signal termination even when stdout contains a valid ok frame', async () => {
  const S = RESULT_START_MARKER
  const E = RESULT_END_MARKER
  const okFrame = `${S}\n${JSON.stringify({ ok: true, data: { value: 'must-not-succeed' } })}\n${E}\n`

  // 1. Non-zero exit with unquoted confidential stderr -> NET_001, exitCode preserved, zero leak
  const nonZeroRunner = createStubRunner({
    stdout: okFrame,
    stderr: 'Cannot get confidential text QA_MESSAGE_BODY',
    exitCode: 1,
  })
  await assert.rejects(
    () => nonZeroRunner.invoke({ op: 'getMessage' }),
    (err) => {
      assert.equal(err instanceof ExchangeError, true)
      assert.equal(err.code, ERROR_CODES.NET_001)
      assert.equal(err.details.op, 'getMessage')
      assert.equal(err.details.exitCode, 1)
      assert.equal(err.details.category, 'osascript')
      assert.equal('detail' in err.details, false)
      assertNoLeak(err, ['QA_MESSAGE_BODY', 'confidential', 'Cannot get'])
      return true
    },
  )

  // 2. Non-zero exit with TCC stderr -> PERM_001, osaCode & exitCode preserved
  const tccNonZeroRunner = createStubRunner({
    stdout: okFrame,
    stderr: 'execution error: Not authorized to send Apple events to Microsoft Outlook. (-1743)',
    exitCode: 1,
  })
  await assert.rejects(
    () => tccNonZeroRunner.invoke({ op: 'listFolders' }),
    (err) => {
      assert.equal(err instanceof ExchangeError, true)
      assert.equal(err.code, ERROR_CODES.PERM_001)
      assert.equal(err.details.op, 'listFolders')
      assert.equal(err.details.category, 'automation_permission')
      assert.equal(err.details.osaCode, -1743)
      assert.equal(err.details.exitCode, 1)
      return true
    },
  )

  // 3. Non-zero exit with empty stderr -> NET_001, exitCode preserved
  const emptyStderrRunner = createStubRunner({
    stdout: okFrame,
    stderr: '',
    exitCode: 2,
  })
  await assert.rejects(
    () => emptyStderrRunner.invoke({ op: 'listMessages' }),
    (err) => {
      assert.equal(err instanceof ExchangeError, true)
      assert.equal(err.code, ERROR_CODES.NET_001)
      assert.equal(err.details.op, 'listMessages')
      assert.equal(err.details.exitCode, 2)
      return true
    },
  )

  // 4. Signal termination (exitCode === null, exitSignal === 'SIGTERM') -> NET_001, signal preserved
  const signalRunner = createStubRunner({
    stdout: okFrame,
    stderr: '',
    exitCode: null,
    exitSignal: 'SIGTERM',
  })
  await assert.rejects(
    () => signalRunner.invoke({ op: 'getMessage' }),
    (err) => {
      assert.equal(err instanceof ExchangeError, true)
      assert.equal(err.code, ERROR_CODES.NET_001)
      assert.equal(err.details.op, 'getMessage')
      assert.equal(err.details.signal, 'SIGTERM')
      assert.equal('exitCode' in err.details, false)
      return true
    },
  )

  // 5. Non-zero exit with structured ok:false error -> keeps mapped AUTH_001 and exitCode
  const structuredFailRunner = createStubRunner({
    stdout: `${S}\n${JSON.stringify({ ok: false, error: { code: 'ACCOUNT_NOT_FOUND' } })}\n${E}\n`,
    stderr: '',
    exitCode: 1,
  })
  await assert.rejects(
    () => structuredFailRunner.invoke({ op: 'listFolders' }),
    (err) => {
      assert.equal(err instanceof ExchangeError, true)
      assert.equal(err.code, ERROR_CODES.AUTH_001)
      assert.equal(err.details.op, 'listFolders')
      assert.equal(err.details.category, 'account_not_found')
      assert.equal(err.details.exitCode, 1)
      return true
    },
  )
})

test('real subprocess stand-in echoes marker payloads safely and blocks non-zero exit & unquoted stderr leaks', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-outlook-safety-test-'))
  try {
    const fakeBin = join(workDir, 'fake-osascript.mjs')
    const fakeScript = `#!/usr/bin/env node
import { readFileSync } from 'node:fs'

const req = JSON.parse(readFileSync(process.env.DSH_OUTLOOK_REQ_FILE, 'utf8'))
const S = ${JSON.stringify(RESULT_START_MARKER)}
const E = ${JSON.stringify(RESULT_END_MARKER)}

if (req.op === 'echo_multiline') {
  process.stdout.write('diag before\\n' + S + '\\n' + JSON.stringify({
    ok: true,
    data: { subject: req.subject, body: req.body },
  }) + '\\n' + E + '\\ndiag after\\n')
  process.exit(0)
} else if (req.op === 'echo_singleline') {
  process.stdout.write('warn ' + S + JSON.stringify({
    ok: true,
    data: { subject: req.subject, body: req.body },
  }) + E + ' tail')
  process.exit(0)
} else if (req.op === 'ok_then_crash') {
  process.stdout.write(S + '\\n' + JSON.stringify({ ok: true, data: { leaked: false } }) + '\\n' + E + '\\n')
  process.stderr.write('Cannot get confidential text QA_MESSAGE_BODY /Users/example/private.eml user@example.invalid\\n')
  process.exit(1)
} else if (req.op === 'ok_then_signal') {
  process.stdout.write(S + '\\n' + JSON.stringify({ ok: true, data: { x: 1 } }) + '\\n' + E + '\\n')
  process.kill(process.pid, 'SIGTERM')
} else if (req.op === 'stderr_leak_only') {
  process.stderr.write('Cannot get confidential text QA_MESSAGE_BODY for alice@example.invalid at /Users/example/mail.eml (-2700)\\n')
  process.exit(1)
}
`
    await writeFile(fakeBin, fakeScript, { mode: 0o700 })

    const runner = createOsascriptRunner({
      platform: 'darwin',
      osascriptPath: fakeBin,
      bridgeScript: '// SANITIZED_STANDIN\n',
      timeoutMs: 3000,
    })

    const trickySubject = `QA ${RESULT_START_MARKER} and ${RESULT_END_MARKER}`
    const trickyBody = `top\n${RESULT_START_MARKER}\n{"ok":true,"data":{"spoofed":1}}\n${RESULT_END_MARKER}\nbottom`

    const multiRes = await runner.invoke({
      op: 'echo_multiline',
      subject: trickySubject,
      body: trickyBody,
    })
    assert.deepEqual(multiRes.data, { subject: trickySubject, body: trickyBody })

    const singleRes = await runner.invoke({
      op: 'echo_singleline',
      subject: trickySubject,
      body: trickyBody,
    })
    assert.deepEqual(singleRes.data, { subject: trickySubject, body: trickyBody })

    await assert.rejects(
      () => runner.invoke({ op: 'ok_then_crash' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.op, 'ok_then_crash')
        assert.equal(err.details.exitCode, 1)
        assert.equal(err.details.category, 'osascript')
        assert.equal('detail' in err.details, false)
        assertNoLeak(err, ['QA_MESSAGE_BODY', '/Users/example', 'user@example.invalid', 'confidential'])
        return true
      },
    )

    await assert.rejects(
      () => runner.invoke({ op: 'ok_then_signal' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.op, 'ok_then_signal')
        assert.equal(err.details.signal, 'SIGTERM')
        return true
      },
    )

    await assert.rejects(
      () => runner.invoke({ op: 'stderr_leak_only' }),
      (err) => {
        assert.equal(err instanceof ExchangeError, true)
        assert.equal(err.code, ERROR_CODES.NET_001)
        assert.equal(err.details.op, 'stderr_leak_only')
        assert.equal(err.details.exitCode, 1)
        assert.equal(err.details.osaCode, -2700)
        assert.equal(err.details.category, 'osascript')
        assert.equal('detail' in err.details, false)
        assertNoLeak(err, ['QA_MESSAGE_BODY', 'alice@example.invalid', '/Users/example', 'confidential'])
        return true
      },
    )
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('mapOutlookError outputs only whitelisted diagnostics and never leaks raw exception text, paths, or email content', () => {
  // 1. Exact reproduction case from acceptance check
  const repro = mapOutlookError({ stderr: 'Cannot get confidential text QA_MESSAGE_BODY' })
  assert.equal(repro instanceof ExchangeError, true)
  assert.equal(repro.code, ERROR_CODES.NET_001)
  assert.equal(repro.details.category, 'osascript')
  assert.equal('detail' in repro.details, false)
  assertNoLeak(repro, ['QA_MESSAGE_BODY', 'confidential', 'Cannot get'])

  // 1b. Parenthesized negative number mid-sentence in confidential text is not extracted as osaCode
  const midNumber = mapOutlookError({ stderr: 'Cannot get confidential text (-987654) QA_MESSAGE_BODY' })
  assert.equal(midNumber.code, ERROR_CODES.NET_001)
  assert.equal('osaCode' in midNumber.details, false)
  assert.equal('detail' in midNumber.details, false)
  assertNoLeak(midNumber, ['QA_MESSAGE_BODY', '987654'])

  // 2. Unquoted paths, Windows paths, email addresses, and body text in message & stderr with unknown OSA code
  const mixed = mapOutlookError(
    {
      message: 'Unhandled failure on /Users/example/private/secret.eml for alice@example.invalid QA_SUBJECT_LEAK',
      stderr: 'Body preview QA_BODY_LEAK C:\\Users\\example\\mail.msg (-2700)',
    },
    { op: 'exportMime', exitCode: 1 },
  )
  assert.equal(mixed.code, ERROR_CODES.NET_001)
  assert.deepEqual(mixed.details, {
    op: 'exportMime',
    exitCode: 1,
    category: 'osascript',
    osaCode: -2700,
  })
  assertNoLeak(mixed, [
    '/Users/example',
    'secret.eml',
    'alice@example.invalid',
    'QA_SUBJECT_LEAK',
    'QA_BODY_LEAK',
    'mail.msg',
  ])

  // 3. Untrusted context keys, unsafe op values, and arbitrary reason strings are dropped/whitelisted
  const stripped = mapOutlookError(
    { code: 'FOLDER_DENIED', reason: 'Secret folder /Users/example/Payroll QA_FOLDER_SECRET' },
    {
      op: 'listMessages',
      exitCode: 0,
      size: 4096,
      limit_bytes: 2048,
      detail: 'RAW_DETAIL_LEAK',
      stderr: 'RAW_STDERR_LEAK',
      path: '/Users/example/secret',
      email: 'bob@example.invalid',
      subject: 'QA_SUBJ_LEAK',
    },
  )
  assert.equal(stripped.code, ERROR_CODES.PERM_001)
  assert.deepEqual(stripped.details, {
    op: 'listMessages',
    exitCode: 0,
    size: 4096,
    limit_bytes: 2048,
    reason: 'folder_denied',
  })
  assertNoLeak(stripped, [
    'QA_FOLDER_SECRET',
    'RAW_DETAIL_LEAK',
    'RAW_STDERR_LEAK',
    '/Users/example',
    'bob@example.invalid',
    'QA_SUBJ_LEAK',
  ])

  // 4. Unsafe op values (paths, emails, spaces, secrets) are rejected by op whitelist
  for (const badOp of ['/Users/example/x', 'user@example.invalid', 'Cannot get QA_MESSAGE_BODY', 'QA_MESSAGE_BODY']) {
    const res = mapOutlookError({ stderr: 'generic failure' }, { op: badOp })
    assert.equal('op' in res.details, false, `Expected unsafe op "${badOp}" to be omitted`)
    assertNoLeak(res, [badOp])
  }

  // 5. FOLDER_UNSAFE rejects arbitrary and prototype reason keys while preserving valid ones
  const validUnsafe = mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'separator_ambiguity' }, { op: 'listFolders' })
  assert.equal(validUnsafe.code, ERROR_CODES.PERM_001)
  assert.equal(validUnsafe.details.reason, 'separator_ambiguity')
  assert.match(validUnsafe.message, /分隔符/)

  const protoUnsafe = mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'constructor' }, { op: 'listFolders' })
  assert.equal(protoUnsafe.code, ERROR_CODES.PERM_001)
  assert.equal(protoUnsafe.details.reason, 'unsafe_folder')
  assert.equal(typeof protoUnsafe.message, 'string')
  assert.equal(unsafeFolderMessage('constructor'), '无法确认文件夹安全归属，出于安全策略已拒绝访问')

  const customUnsafe = mapOutlookError({ code: 'FOLDER_UNSAFE', reason: 'Secret QA_REASON' }, { op: 'listFolders' })
  assert.equal(customUnsafe.details.reason, 'unsafe_folder')
  assertNoLeak(customUnsafe, ['QA_REASON'])

  // 6. Recognized OSA errors keep error code, category, op, numeric diagnostics, and never leak payload text
  const missingItem = mapOutlookError(
    { stderr: 'execution error: Can\'t get message "Budget (-1200)" QA_MESSAGE_BODY. (-1728)' },
    { op: 'getMessage', exitCode: 1 },
  )
  assert.equal(missingItem.code, ERROR_CODES.EMAIL_001)
  assert.equal(missingItem.details.op, 'getMessage')
  assert.equal(missingItem.details.exitCode, 1)
  assert.equal(missingItem.details.osaCode, -1728)
  assert.equal('detail' in missingItem.details, false)
  assertNoLeak(missingItem, ['Budget', 'QA_MESSAGE_BODY'])

  const enoent = mapOutlookError(
    { code: 'ENOENT', message: 'spawn /Users/example/osascript ENOENT' },
    { op: 'listFolders' },
  )
  assert.equal(enoent.code, ERROR_CODES.NET_001)
  assert.equal(enoent.details.category, 'platform')
  assert.equal(enoent.details.op, 'listFolders')
  assertNoLeak(enoent, ['/Users/example'])

  // 7. Numeric diagnostics on size cap errors remain intact
  const tooLarge = mapOutlookError(
    { code: 'ATT_TOO_LARGE' },
    { op: 'exportAttachment', size: 12000, limit_bytes: 8192 },
  )
  assert.equal(tooLarge.code, ERROR_CODES.ATT_001)
  assert.deepEqual(tooLarge.details, {
    op: 'exportAttachment',
    size: 12000,
    limit_bytes: 8192,
    reason: 'att_too_large',
  })
})

test('sanitizeOutlookErrorText returns only whitelisted diagnostic tokens and never echoes arbitrary text', () => {
  assert.equal(sanitizeOutlookErrorText('Cannot get confidential text QA_MESSAGE_BODY'), '')
  assert.equal(sanitizeOutlookErrorText('Error for alice@example.invalid on /Users/example/secret.eml'), '')

  const withKnownOsa = sanitizeOutlookErrorText(
    'Failed on /Users/example/secret.eml for alice@example.invalid with QA_MESSAGE_BODY (-1728)',
  )
  assert.match(withKnownOsa, /-1728/)
  assert.doesNotMatch(withKnownOsa, /\/Users\/example|alice@example\.invalid|QA_MESSAGE_BODY|Failed/)

  const withUnknownOsa = sanitizeOutlookErrorText('Unquoted QA_MESSAGE_BODY (-2700)')
  assert.match(withUnknownOsa, /-2700/)
  assert.doesNotMatch(withUnknownOsa, /QA_MESSAGE_BODY|Unquoted/)
})

test('parseFramedResponse handles direct boundary edge cases including overlapping noise and inner markers in error envelopes', () => {
  const S = RESULT_START_MARKER
  const E = RESULT_END_MARKER

  assert.equal(parseFramedResponse(''), null)
  assert.equal(parseFramedResponse(null), null)
  assert.equal(parseFramedResponse(undefined), null)

  // Overlapping marker text in prefix noise (shares "__" boundary)
  const overlapStdout = `${S.slice(0, -2)}${S}{"ok":true,"data":{"k":"${S}${E}"}}${E}`
  assert.deepEqual(parseFramedResponse(overlapStdout), {
    ok: true,
    data: { k: `${S}${E}` },
  })

  // Structured ok:false envelope whose message embeds both markers still parses as the outer error frame
  const errEnvelope = { ok: false, error: { code: 'ITEM_NOT_FOUND', message: `x ${S} ${E} y` } }
  assert.deepEqual(
    parseFramedResponse(`${S}\n${JSON.stringify(errEnvelope)}\n${E}\n`),
    errEnvelope,
  )

  // Deeply nested arrays/objects with unicode and escaped sequences next to markers
  const complexEnvelope = {
    ok: true,
    data: {
      items: [
        { subject: `中文 ${S} \\" \\\\ ${E}`, tags: ['{', '}', E, S] },
      ],
    },
  }
  assert.deepEqual(
    parseFramedResponse(`noise\n${S}${JSON.stringify(complexEnvelope)}${E}tail`),
    complexEnvelope,
  )
})
