import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { OUTLOOK_BRIDGE_SCRIPT } from '../../src/outlook/bridge-script.js'
import { parseFramedResponse } from '../../src/outlook/runner.js'

const IS_DARWIN = process.platform === 'darwin'

function extractWriteUtf8Helper() {
  const match = OUTLOOK_BRIDGE_SCRIPT.match(/function isObjCNil[\s\S]*?function writeUtf8ToPrecreatedFile[\s\S]*?\n  \}/)
  assert.ok(match, 'isObjCNil and writeUtf8ToPrecreatedFile must exist in OUTLOOK_BRIDGE_SCRIPT')
  return match[0]
}

function runJxaFoundation(script, envOverrides = {}) {
  const res = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-'], {
    input: script,
    encoding: 'utf8',
    timeout: 15_000,
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      ...envOverrides,
    },
  })
  return {
    exitCode: res.status,
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  }
}

test('real macOS Foundation: writeUtf8ToPrecreatedFile truncates, writes UTF-8, preserves 0600, and closes real NSFileHandle via property access', { skip: !IS_DARWIN }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-foundation-ok-'))
  try {
    await chmod(dir, 0o700)
    const outPath = join(dir, 'sample.eml')
    await writeFile(outPath, 'STALE_TRAILING_BYTES_'.repeat(16), { mode: 0o600 })
    await chmod(outPath, 0o600)

    const helperSrc = extractWriteUtf8Helper()
    const payload = [
      'From: Fake Sender <fake@example.test>',
      'To: Fake Recipient <recipient@example.test>',
      'Subject: =?UTF-8?B?5rWL6K+V?= 中文 🚀',
      'Message-ID: <fake-foundation-1@example.test>',
      '',
      'Line 1: ASCII + 中文 + emoji 🚀',
      'Line 2: embedded\u0000nul-byte preserved',
    ].join('\r\n')
    const expectedBytes = Buffer.byteLength(payload, 'utf8')

    // 1a. Unwrapped direct call against real global $ Foundation objects
    const directJxa = `
ObjC.import('Foundation');
function bridgeError(code, message, reason) {
  var err = new Error(String(message || code));
  err.__bridgeCode = String(code);
  if (reason) err.__bridgeReason = String(reason);
  return err;
}
${helperSrc}
try {
  var written = writeUtf8ToPrecreatedFile(${JSON.stringify(outPath)}, ${JSON.stringify(payload)}, 65536);
  JSON.stringify({ ok: true, written: written });
} catch (err) {
  JSON.stringify({
    ok: false,
    code: err && err.__bridgeCode ? String(err.__bridgeCode) : 'JS_ERROR',
    message: String(err && err.message ? err.message : err)
  });
}
`
    const run = runJxaFoundation(directJxa)
    assert.equal(run.exitCode, 0, `osascript failed: ${run.stderr}`)
    const result = JSON.parse(run.stdout.trim())
    assert.equal(result.ok, true, `unexpected JXA error: ${result.message}`)
    assert.equal(result.written, expectedBytes)

    const diskContent = await readFile(outPath, 'utf8')
    assert.equal(diskContent, payload)
    const info = await stat(outPath)
    assert.equal(info.size, expectedBytes)
    assert.equal(info.mode & 0o777, 0o600)

    // 1b. Capture the real NSConcreteFileHandle via lexical $ delegate and prove its kernel fd is closed after write
    const fdCheckJxa = `
ObjC.import('Foundation');
function bridgeError(code, message, reason) {
  var err = new Error(String(message || code));
  err.__bridgeCode = String(code);
  if (reason) err.__bridgeReason = String(reason);
  return err;
}
var real$ = $;
var capturedHandle = null;
var fdBefore = -1;
(function ($) {
  ${helperSrc}
  var written = writeUtf8ToPrecreatedFile(${JSON.stringify(outPath)}, 'Short overwrite 中文', 4096);
  var fdStillOpen = false;
  try {
    Number(capturedHandle.fileDescriptor);
    fdStillOpen = true;
  } catch (_closedErr) {
    fdStillOpen = false;
  }
  return JSON.stringify({
    ok: true,
    written: written,
    captured: capturedHandle !== null && !capturedHandle.isNil(),
    fdBefore: fdBefore,
    fdStillOpen: fdStillOpen
  });
})({
  NSUTF8StringEncoding: real$.NSUTF8StringEncoding,
  NSString: real$.NSString,
  NSFileHandle: {
    fileHandleForWritingAtPath: function (p) {
      capturedHandle = real$.NSFileHandle.fileHandleForWritingAtPath(p);
      fdBefore = Number(capturedHandle.fileDescriptor);
      return capturedHandle;
    }
  }
});
`
    const fdRun = runJxaFoundation(fdCheckJxa)
    assert.equal(fdRun.exitCode, 0, fdRun.stderr)
    const fdRes = JSON.parse(fdRun.stdout.trim())
    assert.equal(fdRes.ok, true)
    assert.equal(fdRes.captured, true)
    assert.ok(fdRes.fdBefore >= 0, `expected valid open fd, got ${fdRes.fdBefore}`)
    assert.equal(fdRes.fdStillOpen, false, 'real NSConcreteFileHandle fd must be closed after write')
    assert.equal(await readFile(outPath, 'utf8'), 'Short overwrite 中文')

    // Empty string write should truncate existing file to 0 bytes cleanly
    const emptyJxa = `
ObjC.import('Foundation');
function bridgeError(code, message) {
  var err = new Error(String(message || code));
  err.__bridgeCode = String(code);
  return err;
}
${helperSrc}
try {
  var written = writeUtf8ToPrecreatedFile(${JSON.stringify(outPath)}, '', 1024);
  JSON.stringify({ ok: true, written: written });
} catch (err) {
  JSON.stringify({ ok: false, code: err && err.__bridgeCode, message: String(err && err.message || err) });
}
`
    const emptyRun = runJxaFoundation(emptyJxa)
    assert.equal(emptyRun.exitCode, 0, emptyRun.stderr)
    const emptyRes = JSON.parse(emptyRun.stdout.trim())
    assert.deepEqual(emptyRes, { ok: true, written: 0 })
    assert.equal(await readFile(outPath, 'utf8'), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('real macOS Foundation: writeUtf8ToPrecreatedFile enforces UTF-8 maxBytes and handles ObjC nil / invalid targets cleanly', { skip: !IS_DARWIN }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-foundation-edge-'))
  try {
    await chmod(dir, 0o700)
    const outPath = join(dir, 'guarded.eml')
    const roPath = join(dir, 'readonly.eml')
    const missingPath = join(dir, 'does-not-exist.eml')
    await writeFile(outPath, 'ORIGINAL_UNTOUCHED', { mode: 0o600 })
    await writeFile(roPath, 'READONLY', { mode: 0o400 })
    await chmod(roPath, 0o400)

    const helperSrc = extractWriteUtf8Helper()
    const jxa = `
ObjC.import('Foundation');
function bridgeError(code, message) {
  var err = new Error(String(message || code));
  err.__bridgeCode = String(code);
  return err;
}
${helperSrc}
function capture(fn) {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    return {
      ok: false,
      code: err && err.__bridgeCode ? String(err.__bridgeCode) : 'JS_ERROR',
      message: String(err && err.message ? err.message : err)
    };
  }
}
JSON.stringify({
  tooLargeUtf8: capture(function () { return writeUtf8ToPrecreatedFile(${JSON.stringify(outPath)}, '中中', 4); }),
  missingFile: capture(function () { return writeUtf8ToPrecreatedFile(${JSON.stringify(missingPath)}, 'abc', 1024); }),
  readonlyFile: capture(function () { return writeUtf8ToPrecreatedFile(${JSON.stringify(roPath)}, 'abc', 1024); }),
  directoryTarget: capture(function () { return writeUtf8ToPrecreatedFile(${JSON.stringify(dir)}, 'abc', 1024); }),
  emptyPath: capture(function () { return writeUtf8ToPrecreatedFile('', 'abc', 1024); }),
  loneSurrogate: capture(function () { return writeUtf8ToPrecreatedFile(${JSON.stringify(outPath)}, 'a\\ud800b', 1024); })
});
`
    const run = runJxaFoundation(jxa)
    assert.equal(run.exitCode, 0, run.stderr)
    const res = JSON.parse(run.stdout.trim())

    assert.equal(res.tooLargeUtf8.ok, false)
    assert.equal(res.tooLargeUtf8.code, 'MIME_TOO_LARGE')
    assert.equal(await readFile(outPath, 'utf8'), 'ORIGINAL_UNTOUCHED')

    assert.equal(res.missingFile.ok, false)
    assert.equal(res.missingFile.code, 'WRITE_FAILED')

    assert.equal(res.readonlyFile.ok, false)
    assert.equal(res.readonlyFile.code, 'WRITE_FAILED')

    assert.equal(res.directoryTarget.ok, false)
    assert.equal(res.directoryTarget.code, 'WRITE_FAILED')

    assert.equal(res.emptyPath.ok, false)
    assert.equal(res.emptyPath.code, 'WRITE_FAILED')

    assert.equal(res.loneSurrogate.ok, false)
    assert.equal(res.loneSurrogate.code, 'WRITE_FAILED')
  } finally {
    await chmod(join(dir, 'readonly.eml'), 0o600).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
})

test('real macOS Foundation: writeUtf8ToPrecreatedFile closes real NSFileHandle even when truncateFileAtOffset or writeData throws', { skip: !IS_DARWIN }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-foundation-errclose-'))
  try {
    await chmod(dir, 0o700)
    const targetPath = join(dir, 'target.eml')
    await writeFile(targetPath, 'INITIAL', { mode: 0o600 })
    await chmod(targetPath, 0o600)

    const helperSrc = extractWriteUtf8Helper()
    const jxa = `
ObjC.import('Foundation');
function bridgeError(code, message) {
  var err = new Error(String(message || code));
  err.__bridgeCode = String(code);
  return err;
}
function isFdOpen(handle) {
  try {
    Number(handle.fileDescriptor);
    return true;
  } catch (_e) {
    return false;
  }
}

var real$ = $;
var activeOpenFn = null;
function makeIsolatedWriter($) {
  ${helperSrc}
  return writeUtf8ToPrecreatedFile;
}
var writeWithMockOpen = makeIsolatedWriter({
  NSUTF8StringEncoding: real$.NSUTF8StringEncoding,
  NSString: real$.NSString,
  NSFileHandle: {
    fileHandleForWritingAtPath: function (p) {
      return activeOpenFn(p);
    }
  }
});

var out = {};

// Case 1: Real read-only NSConcreteFileHandle -> truncateFileAtOffset(0) throws ObjC exception -> finally must close real fd!
var readHandle = real$.NSFileHandle.fileHandleForReadingAtPath(${JSON.stringify(targetPath)});
out.case1OpenBefore = isFdOpen(readHandle);
activeOpenFn = function () { return readHandle; };
try {
  writeWithMockOpen(${JSON.stringify(targetPath)}, 'fake mime body', 1024);
  out.case1Ok = true;
} catch (err) {
  out.case1Ok = false;
  out.case1Code = err && err.__bridgeCode ? String(err.__bridgeCode) : 'JS_ERROR';
}
out.case1OpenAfter = isFdOpen(readHandle);

// Case 2: truncateFileAtOffset succeeds on real writable NSFileHandle, writeData throws -> finally must still close real fd!
var realWriteHandle = real$.NSFileHandle.fileHandleForWritingAtPath(${JSON.stringify(targetPath)});
out.case2OpenBefore = isFdOpen(realWriteHandle);
var closeGetterHits = 0;
activeOpenFn = function () {
  return {
    isNil: function () { return false; },
    truncateFileAtOffset: function (off) { realWriteHandle.truncateFileAtOffset(off); },
    writeData: function () { throw new Error('simulated disk full'); },
    get closeFile() {
      closeGetterHits += 1;
      return realWriteHandle.closeFile;
    }
  };
};
try {
  writeWithMockOpen(${JSON.stringify(targetPath)}, 'fake mime body 2', 1024);
  out.case2Ok = true;
} catch (err) {
  out.case2Ok = false;
  out.case2Code = err && err.__bridgeCode ? String(err.__bridgeCode) : 'JS_ERROR';
}
out.case2CloseHits = closeGetterHits;
out.case2OpenAfter = isFdOpen(realWriteHandle);

// Case 3: writeData succeeds, closeFile getter throws -> must report WRITE_FAILED (not silently succeed)
var realWriteHandle3 = real$.NSFileHandle.fileHandleForWritingAtPath(${JSON.stringify(targetPath)});
activeOpenFn = function () {
  return {
    isNil: function () { return false; },
    truncateFileAtOffset: function (off) { realWriteHandle3.truncateFileAtOffset(off); },
    writeData: function (d) { realWriteHandle3.writeData(d); },
    get closeFile() {
      void realWriteHandle3.closeFile;
      throw new Error('simulated close error');
    }
  };
};
try {
  writeWithMockOpen(${JSON.stringify(targetPath)}, 'fake mime body 3', 1024);
  out.case3Ok = true;
} catch (err) {
  out.case3Ok = false;
  out.case3Code = err && err.__bridgeCode ? String(err.__bridgeCode) : 'JS_ERROR';
}

JSON.stringify(out);
`
    const run = runJxaFoundation(jxa)
    assert.equal(run.exitCode, 0, run.stderr)
    const res = JSON.parse(run.stdout.trim())

    assert.equal(res.case1OpenBefore, true)
    assert.equal(res.case1Ok, false)
    assert.equal(res.case1Code, 'WRITE_FAILED')
    assert.equal(res.case1OpenAfter, false, 'real NSConcreteFileHandle fd must be closed after truncate failure')

    assert.equal(res.case2OpenBefore, true)
    assert.equal(res.case2Ok, false)
    assert.equal(res.case2Code, 'WRITE_FAILED')
    assert.equal(res.case2CloseHits, 1)
    assert.equal(res.case2OpenAfter, false, 'real NSConcreteFileHandle fd must be closed after writeData failure')

    assert.equal(res.case3Ok, false)
    assert.equal(res.case3Code, 'WRITE_FAILED')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('real macOS Foundation: OUTLOOK_BRIDGE_SCRIPT handles nil env/reqFile and completes getItemMime with shadowed fake Application (never touches Outlook)', { skip: !IS_DARWIN }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-foundation-bootstrap-'))
  try {
    await chmod(dir, 0o700)

    // Wrap OUTLOOK_BRIDGE_SCRIPT so Application() can NEVER invoke real macOS Outlook
    const guardedScript = `(function () {
      function Application() {
        throw new Error('FORBIDDEN_REAL_OUTLOOK_ACCESS');
      }
      return ${OUTLOOK_BRIDGE_SCRIPT};
    })();`

    // 1. Missing DSH_OUTLOOK_REQ_FILE env var -> INTERNAL_ERROR (not OSA_ERROR JSON Parse error on "undefined")
    const missingEnvRun = runJxaFoundation(guardedScript, {})
    assert.equal(missingEnvRun.exitCode, 0, missingEnvRun.stderr)
    const missingEnvParsed = parseFramedResponse(missingEnvRun.stdout)
    assert.equal(missingEnvParsed?.ok, false)
    assert.equal(missingEnvParsed?.error?.code, 'INTERNAL_ERROR')

    // 2. Non-existent DSH_OUTLOOK_REQ_FILE path -> INTERNAL_ERROR (not OSA_ERROR JSON Parse error on "undefined")
    const missingFileRun = runJxaFoundation(guardedScript, {
      DSH_OUTLOOK_REQ_FILE: join(dir, 'nonexistent-req.json'),
    })
    assert.equal(missingFileRun.exitCode, 0, missingFileRun.stderr)
    const missingFileParsed = parseFramedResponse(missingFileRun.stdout)
    assert.equal(missingFileParsed?.ok, false)
    assert.equal(missingFileParsed?.error?.code, 'INTERNAL_ERROR')

    // 3. End-to-end getItemMime inside real osascript + real Foundation with shadowed fake Application
    const reqPath = join(dir, 'request.json')
    const outPath = join(dir, 'payload.eml')
    await writeFile(outPath, 'OLD_STALE_BUFFER_DATA', { mode: 0o600 })
    await chmod(outPath, 0o600)
    await writeFile(reqPath, JSON.stringify({
      op: 'getItemMime',
      accountEmail: 'fake@example.test',
      folderLocalId: 201,
      messageLocalId: 1001,
      allowedFolderLocalIds: [201],
      outputPath: outPath,
      maxBytes: 1024 * 1024,
    }), { mode: 0o600 })

    const fakeMime = [
      'From: Fake Bot <bot@example.test>',
      'To: Fake User <fake@example.test>',
      'Subject: Save Email Foundation Verification 中文',
      'Message-ID: <foundation-e2e-1001@example.test>',
      '',
      'Offline fake MIME body for Foundation verification.',
    ].join('\r\n')

    const e2eScript = `(function () {
      function Application(name) {
        if (name !== 'Microsoft Outlook') throw new Error('unexpected app: ' + name);
        var fakeAcc = {
          id: function () { return 2; },
          emailAddress: function () { return 'fake@example.test'; },
          mailFolders: (function () {
            var fn = function () { return [fakeFolder]; };
            fn.byId = function (id) { return Number(id) === 201 ? fakeFolder : null; };
            return fn;
          })()
        };
        var fakeMsg = {
          id: function () { return 1001; },
          account: function () { return fakeAcc; },
          folder: function () { return fakeFolder; },
          exchangeId: function () { return 'EX-FAKE-1001'; },
          isPartiallyDownloaded: function () { return false; },
          source: function () { return ${JSON.stringify(fakeMime)}; },
          headers: function () { return 'Message-ID: <foundation-e2e-1001@example.test>\\r\\n'; },
          subject: function () { return 'Save Email Foundation Verification 中文'; },
          timeReceived: function () { return new Date('2026-12-12T10:00:00.000Z'); },
          modificationDate: function () { return new Date('2026-12-12T10:00:00.000Z'); }
        };
        var fakeFolder = {
          id: function () { return 201; },
          account: function () { return fakeAcc; },
          messages: {
            byId: function (id) {
              if (Number(id) !== 1001) return null;
              return fakeMsg;
            }
          }
        };
        return {
          running: function () { return true; },
          exchangeAccounts: function () { return [fakeAcc]; },
          mailFolders: { byId: function (id) { return Number(id) === 201 ? fakeFolder : null; } },
          messages: { byId: function (id) { return Number(id) === 1001 ? fakeMsg : null; } }
        };
      }
      return ${OUTLOOK_BRIDGE_SCRIPT};
    })();`

    const e2eRun = runJxaFoundation(e2eScript, { DSH_OUTLOOK_REQ_FILE: reqPath })
    assert.equal(e2eRun.exitCode, 0, e2eRun.stderr)
    const e2eParsed = parseFramedResponse(e2eRun.stdout)
    assert.equal(e2eParsed?.ok, true, `unexpected bridge error: ${JSON.stringify(e2eParsed)}`)
    assert.equal(e2eParsed.data.size, Buffer.byteLength(fakeMime, 'utf8'))
    assert.equal(e2eParsed.data.internetMessageId, '<foundation-e2e-1001@example.test>')
    assert.equal(await readFile(outPath, 'utf8'), fakeMime)
    assert.equal((await stat(outPath)).mode & 0o777, 0o600)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
