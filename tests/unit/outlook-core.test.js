import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ERROR_CODES, ExchangeError } from '../../src/errors.js'
import {
  encodeFolderId,
  parseFolderId,
  encodeMessageId,
  parseMessageId,
  hashExchangeId,
  encodeConversationId,
  parseConversationId,
  encodeAttachmentId,
  parseAttachmentId,
  parseEmailAddressInput,
  parseRfcHeaders,
  normalizeThreadSubject,
  plainTextToHtml,
  prependReplyHtml,
} from '../../src/outlook/ids.js'
import { mapOutlookError, sanitizeOutlookErrorText } from '../../src/outlook/errors.js'
import { buildValidatedOutlookFolderTree, isDescendantFolderId } from '../../src/outlook/folders.js'
import {
  createOsascriptRunner,
  RESULT_START_MARKER,
  RESULT_END_MARKER,
} from '../../src/outlook/runner.js'

test('outlook ids encode, parse, and validate folder, message, conversation, and attachment identifiers', () => {
  const fId = encodeFolderId(12, 45)
  assert.deepEqual(parseFolderId(fId), { accountId: 12, folderLocalId: 45 })
  assert.equal(parseFolderId('invalid'), null)
  assert.equal(parseFolderId('ol:f:v1:abc:45'), null)
  assert.equal(parseFolderId('ol:f:v1:12:-1'), null)

  // Message ID without exchangeId (e.g., brand-new unsynced draft)
  const draftId = encodeMessageId({ accountId: 12, folderLocalId: 45, messageLocalId: 98765 })
  assert.deepEqual(parseMessageId(draftId), {
    accountId: 12,
    folderLocalId: 45,
    messageLocalId: 98765,
    exchangeIdHash: '',
  })

  // Message ID with exchangeId -> deterministic 16-char hash suffix
  const msgId = encodeMessageId({
    accountId: 12,
    folderLocalId: 41,
    messageLocalId: 12345,
    exchangeId: 'AAMkADExMjM0NTY3ODkw',
  })
  const parsedMsg = parseMessageId(msgId)
  assert.equal(parsedMsg.accountId, 12)
  assert.equal(parsedMsg.folderLocalId, 41)
  assert.equal(parsedMsg.messageLocalId, 12345)
  assert.equal(parsedMsg.exchangeIdHash, hashExchangeId('AAMkADExMjM0NTY3ODkw'))
  assert.equal(parsedMsg.exchangeIdHash.length, 16)
  assert.equal(parseMessageId('ol:m:v1:12:41:12345:not-hex!'), null)

  // Conversation ID round-trip
  const convId = encodeConversationId({
    accountId: 12,
    cid: 777,
    tid: 888,
    guid: 'guid-1',
    tidx: 'AQHXYZ123456789012345678901234',
    mid: '<m2@corp.com>',
    refs: ['<m1@corp.com>'],
    subj: 'widevine l1 issue',
  })
  const parsedConv = parseConversationId(convId)
  assert.equal(parsedConv.accountId, 12)
  assert.equal(parsedConv.cid, 777)
  assert.equal(parsedConv.tid, 888)
  assert.equal(parsedConv.guid, 'guid-1')
  assert.equal(parsedConv.tidx, 'AQHXYZ123456789012345678901234')
  assert.equal(parsedConv.mid, '<m2@corp.com>')
  assert.deepEqual(parsedConv.refs, ['<m1@corp.com>'])
  assert.equal(parsedConv.subj, 'widevine l1 issue')
  assert.equal(parseConversationId('bad-conv-id'), null)

  // Attachment ID round-trip
  const attId = encodeAttachmentId(0, 'report.pdf', 'application/pdf', 2048)
  const parsedAtt = parseAttachmentId(attId)
  assert.equal(parsedAtt.index, 0)
  assert.equal(parsedAtt.fingerprint.length, 12)
  assert.equal(parseAttachmentId('bad-att'), null)
})

test('parseEmailAddressInput, parseRfcHeaders, normalizeThreadSubject, and HTML helpers handle edge cases safely', () => {
  assert.deepEqual(parseEmailAddressInput('Alice & Bob <alice@corp.com>'), {
    name: 'Alice & Bob',
    address: 'alice@corp.com',
  })
  assert.deepEqual(parseEmailAddressInput('"PM, Cert" <pm@corp.com>'), {
    name: 'PM, Cert',
    address: 'pm@corp.com',
  })
  assert.deepEqual(parseEmailAddressInput('bob@corp.com'), {
    address: 'bob@corp.com',
  })

  const rawHeaders = [
    'From: alice@corp.com',
    'Message-ID: <msg-3@corp.com>',
    'In-Reply-To: <msg-2@corp.com>',
    'References: <msg-1@corp.com>',
    ' <msg-2@corp.com>',
    'Thread-Index: AQHabcdefghijklmnopqrstuv1234567890==',
    'Thread-Topic: Widevine Cert',
  ].join('\r\n')
  const parsed = parseRfcHeaders(rawHeaders)
  assert.equal(parsed.messageId, '<msg-3@corp.com>')
  assert.deepEqual(parsed.references, ['<msg-1@corp.com>', '<msg-2@corp.com>'])
  assert.equal(parsed.threadIndexRoot, 'AQHabcdefghijklmnopqrstuv12345')
  assert.equal(parsed.threadTopic, 'Widevine Cert')

  assert.equal(normalizeThreadSubject('RE: Fwd: 回复： [JIRA] Widevine L1  Update '), '[jira] widevine l1 update')
  assert.equal(plainTextToHtml('Hi <Team> & "All"\r\nLine 2'), '<div>Hi &lt;Team&gt; &amp; &quot;All&quot;<br/>Line 2</div>')

  const prependedFull = prependReplyHtml('<div>My reply</div>', '<html><head><style>p{}</style></head><body class="x"><p>Quoted</p></body></html>')
  assert.equal(
    prependedFull,
    '<html><head><style>p{}</style></head><body class="x"><div>My reply</div><br/><p>Quoted</p></body></html>',
  )
  const prependedFrag = prependReplyHtml('<div>My reply</div>', '<p>Quoted</p>')
  assert.equal(prependedFrag, '<div>My reply</div><br/><p>Quoted</p>')
})

test('mapOutlookError maps structured bridge errors, macOS OSA codes, and sanitizes sensitive payloads', () => {
  const tcc = mapOutlookError(new Error('execution error: Not authorized to send Apple events to Microsoft Outlook. (-1743)'))
  assert.equal(tcc instanceof ExchangeError, true)
  assert.equal(tcc.code, ERROR_CODES.PERM_001)
  assert.match(tcc.message, /自动化/)

  const notRunning = mapOutlookError({ code: 'OUTLOOK_NOT_RUNNING', message: 'not running' })
  assert.equal(notRunning.code, ERROR_CODES.NET_001)
  assert.match(notRunning.message, /未运行/)

  const notFoundAcc = mapOutlookError({ code: 'ACCOUNT_NOT_FOUND', message: 'missing account' })
  assert.equal(notFoundAcc.code, ERROR_CODES.AUTH_001)
  assert.match(notFoundAcc.message, /Exchange 账号/)

  const newOutlook = mapOutlookError(new Error('execution error: Microsoft Outlook got an error: AppleEvent handler failed. (-1708)'))
  assert.equal(newOutlook.code, ERROR_CODES.NET_001)
  assert.match(newOutlook.message, /经典版/)

  const partial = mapOutlookError({ code: 'PARTIALLY_DOWNLOADED', message: 'partial' })
  assert.equal(partial.code, ERROR_CODES.EMAIL_001)
  assert.match(partial.message, /未完整下载|部分/)

  const alreadyDeleted = mapOutlookError({ code: 'ALREADY_IN_DELETED_ITEMS', message: 'in trash' })
  assert.equal(alreadyDeleted.code, ERROR_CODES.PERM_001)
  assert.match(alreadyDeleted.message, /已删除项目/)

  const sanitized = sanitizeOutlookErrorText('Failed on /Users/secret/file.eml with body "TOP_SECRET_BODY" (-1728)')
  assert.doesNotMatch(sanitized, /\/Users\/secret/)
  assert.doesNotMatch(sanitized, /TOP_SECRET_BODY/)
})

test('buildValidatedOutlookFolderTree enforces account binding and rejects separator ambiguity, unknown parent, cycles, and duplicate paths', () => {
  const tree = buildValidatedOutlookFolderTree({
    accountId: 12,
    rootFolderId: 1,
    rawFolders: [
      { localId: 10, parentLocalId: 1, accountId: 12, name: '收件箱' },
      { localId: 11, parentLocalId: 1, accountId: 12, name: '认证项目' },
      { localId: 12, parentLocalId: 11, accountId: 12, name: 'Widevine' },
      { localId: 13, parentLocalId: 1, accountId: 12, name: '已删除项目' },
      { localId: 14, parentLocalId: 13, accountId: 12, name: '子回收' },
      // Cross-account folder -> must never appear in safeFolders and must be marked cross_account
      { localId: 90, parentLocalId: 1, accountId: 99, name: 'OtherAccountInbox' },
      // Path separator ambiguity (/ and \) and descendant
      { localId: 20, parentLocalId: 1, accountId: 12, name: 'HR/Salary' },
      { localId: 21, parentLocalId: 20, accountId: 12, name: 'ChildOfSlash' },
      { localId: 22, parentLocalId: 1, accountId: 12, name: 'Finance\\Secret' },
      // Unknown parent (missing parentLocalId 999) and its child
      { localId: 30, parentLocalId: 999, accountId: 12, name: 'Orphan' },
      { localId: 31, parentLocalId: 30, accountId: 12, name: 'OrphanChild' },
      // Cycle
      { localId: 40, parentLocalId: 41, accountId: 12, name: 'CycleA' },
      { localId: 41, parentLocalId: 40, accountId: 12, name: 'CycleB' },
      // Duplicate path (case-insensitive) and child under one duplicate
      { localId: 50, parentLocalId: 1, accountId: 12, name: 'Projects' },
      { localId: 51, parentLocalId: 1, accountId: 12, name: 'projects' },
      { localId: 52, parentLocalId: 50, accountId: 12, name: 'SubProj' },
    ],
  })

  assert.deepEqual(
    tree.safeFolders.map((f) => f.path),
    ['收件箱', '认证项目', '认证项目/Widevine', '已删除项目', '已删除项目/子回收'],
  )

  assert.equal(tree.unsafeByLocalId.get(90)?.reason, 'cross_account')
  assert.equal(tree.unsafeByLocalId.get(20)?.reason, 'separator_ambiguity')
  assert.equal(tree.unsafeByLocalId.get(21)?.reason, 'separator_ambiguity')
  assert.equal(tree.unsafeByLocalId.get(22)?.reason, 'separator_ambiguity')
  assert.equal(tree.unsafeByLocalId.get(30)?.reason, 'unknown_parent')
  assert.equal(tree.unsafeByLocalId.get(31)?.reason, 'unknown_parent')
  assert.equal(tree.unsafeByLocalId.get(40)?.reason, 'cycle')
  assert.equal(tree.unsafeByLocalId.get(41)?.reason, 'cycle')
  assert.equal(tree.unsafeByLocalId.get(50)?.reason, 'duplicate_path')
  assert.equal(tree.unsafeByLocalId.get(51)?.reason, 'duplicate_path')
  assert.equal(tree.unsafeByLocalId.get(52)?.reason, 'duplicate_path')

  // Descendant check for Deleted Items guard
  assert.equal(isDescendantFolderId(tree, 13, 13), true)
  assert.equal(isDescendantFolderId(tree, 14, 13), true)
  assert.equal(isDescendantFolderId(tree, 10, 13), false)
})

test('createOsascriptRunner enforces darwin platform, isolates untrusted payload in 0600 file, cleans up temp dirs, and handles timeout/abort/size caps', async () => {
  // 1. Non-darwin platform rejected immediately without spawning
  let spawnCount = 0
  const nonMacRunner = createOsascriptRunner({
    platform: 'linux',
    spawnFn() {
      spawnCount += 1
      throw new Error('should not spawn on linux')
    },
  })
  await assert.rejects(
    () => nonMacRunner.invoke({ op: 'listFolders' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.category === 'platform',
  )
  assert.equal(spawnCount, 0)

  // 2. Pre-aborted signal throws raw AbortError with 0 spawns
  const preAc = new AbortController()
  const preAbortErr = new DOMException('cancelled', 'AbortError')
  preAc.abort(preAbortErr)
  const preAbortRunner = createOsascriptRunner({
    platform: 'darwin',
    spawnFn() {
      spawnCount += 1
      throw new Error('should not spawn when aborted')
    },
  })
  await assert.rejects(
    () => preAbortRunner.invoke({ op: 'listFolders' }, { signal: preAc.signal }),
    (err) => err === preAbortErr && !(err instanceof ExchangeError),
  )
  assert.equal(spawnCount, 0)

  // 3. Real subprocess test using a local fake node executable (never touches real osascript or Outlook)
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-outlook-runner-test-'))
  try {
    const fakeBin = join(workDir, 'fake-osascript.mjs')
    const fakeScript = `#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const reqFile = process.env.DSH_OUTLOOK_REQ_FILE
const stdinText = readFileSync(0, 'utf8')
const req = JSON.parse(readFileSync(reqFile, 'utf8'))
const fileMode = statSync(reqFile).mode & 0o777
const dirMode = statSync(dirname(reqFile)).mode & 0o777

if (req.op === 'hang') {
  setTimeout(() => {}, 30000)
} else if (req.op === 'flood') {
  process.stdout.write('X'.repeat(50000))
  process.exit(0)
} else if (req.op === 'bridge_error') {
  process.stdout.write('\\n${RESULT_START_MARKER}\\n' + JSON.stringify({
    ok: false,
    error: { code: 'ACCOUNT_NOT_FOUND', message: 'missing' },
  }) + '\\n${RESULT_END_MARKER}\\n')
  process.exit(0)
} else if (req.op === 'write_output') {
  writeFileSync(req.outputPath, Buffer.from(req.payloadText, 'utf8'))
  process.stdout.write('stray warning line\\n${RESULT_START_MARKER}\\n' + JSON.stringify({
    ok: true,
    data: {
      argv: process.argv.slice(2),
      stdinHasUserSecret: stdinText.includes('SECRET_USER_INPUT'),
      fileMode,
      dirMode,
      reqDir: dirname(reqFile),
      outMode: statSync(req.outputPath).mode & 0o777,
      leakedSecretEnv: Boolean(process.env.DSH_EXCHANGE_PASSWORD),
    },
  }) + '\\n${RESULT_END_MARKER}\\ntrailing noise\\n')
  process.exit(0)
} else if (req.op === 'tcc_fail') {
  process.stderr.write('execution error: Not authorized to send Apple events to Microsoft Outlook. (-1743)\\n')
  process.exit(1)
}
`
    await writeFile(fakeBin, fakeScript, { mode: 0o700 })

    const runner = createOsascriptRunner({
      platform: 'darwin',
      osascriptPath: fakeBin,
      bridgeScript: '// STATIC_BRIDGE_SCRIPT_ONLY\n',
      timeoutMs: 2000,
      maxStdoutBytes: 8192,
      maxOutputFileBytes: 16,
      env: { ...process.env, DSH_EXCHANGE_PASSWORD: 'SUPER_SECRET_SHOULD_NOT_LEAK' },
    })

    // 3a. Normal call with untrusted user content + output file -> fixed argv, 0600 file in 0700 dir, cleaned up!
    const okRes = await runner.invoke(
      {
        op: 'write_output',
        subject: 'SECRET_USER_INPUT $(rm -rf /) `whoami` "quoted"',
        payloadText: 'hello-bytes',
      },
      { expectOutputFile: true, precreateOutputFile: true },
    )
    assert.deepEqual(okRes.data.argv, ['-l', 'JavaScript', '-'])
    assert.equal(okRes.data.stdinHasUserSecret, false)
    assert.equal(okRes.data.leakedSecretEnv, false)
    assert.equal(okRes.data.fileMode, 0o600)
    assert.equal(okRes.data.dirMode, 0o700)
    assert.equal(okRes.data.outMode, 0o600)
    assert.equal(okRes.outputBuffer.toString('utf8'), 'hello-bytes')
    // Temp dir must be deleted after invoke returns
    await assert.rejects(() => stat(okRes.data.reqDir))

    // 3b. Output file exceeding maxOutputFileBytes -> ATT_001
    await assert.rejects(
      () => runner.invoke(
        { op: 'write_output', payloadText: '0123456789abcdef_OVERFLOW' },
        { expectOutputFile: true, precreateOutputFile: true, outputTooLargeCode: 'ATT_TOO_LARGE' },
      ),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.ATT_001,
    )

    // 3c. Structured bridge error mapped cleanly
    await assert.rejects(
      () => runner.invoke({ op: 'bridge_error' }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
    )

    // 3d. macOS TCC stderr mapped cleanly
    await assert.rejects(
      () => runner.invoke({ op: 'tcc_fail' }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.PERM_001,
    )

    // 3e. Stdout cap enforced
    await assert.rejects(
      () => runner.invoke({ op: 'flood' }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.category === 'output_limit',
    )

    // 3f. Timeout kills hung child and maps to NET_001 timeout
    const shortTimeoutRunner = createOsascriptRunner({
      platform: 'darwin',
      osascriptPath: fakeBin,
      bridgeScript: '// STATIC\n',
      timeoutMs: 120,
    })
    const t0 = Date.now()
    await assert.rejects(
      () => shortTimeoutRunner.invoke({ op: 'hang' }),
      (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001 && err.details.category === 'timeout',
    )
    assert.ok(Date.now() - t0 < 2000)

    // 3g. In-flight AbortSignal kills hung child and rejects with raw AbortError
    const ac = new AbortController()
    const inflightAbort = new DOMException('aborted mid-flight', 'AbortError')
    setTimeout(() => ac.abort(inflightAbort), 60)
    await assert.rejects(
      () => runner.invoke({ op: 'hang' }, { signal: ac.signal }),
      (err) => err === inflightAbort && !(err instanceof ExchangeError),
    )
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})
