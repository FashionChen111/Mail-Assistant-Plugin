import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { validateBundleImports } from '../../scripts/build-ews.mjs'

const execFileAsync = promisify(execFile)
const ROOT = resolve(import.meta.dirname, '../..')

test('validateBundleImports accepts Node built-ins and rejects externals, trailing-slash builtins, and deprecated punycode', () => {
  const builtins = validateBundleImports(
    [{ path: 'node:http' }, { path: 'https' }, { path: 'crypto' }],
    'const h = require("node:http"); const c = require("crypto");',
  )
  assert.deepEqual(builtins, ['crypto', 'https', 'node:http'])

  assert.throws(
    () => validateBundleImports([{ path: 'punycode/' }], 'require("punycode/")'),
    /punycode\//,
  )
  assert.throws(
    () => validateBundleImports([{ path: 'punycode' }], 'require("punycode")'),
    /punycode/,
  )
  assert.throws(
    () => validateBundleImports([{ path: 'node:punycode' }], 'require("node:punycode")'),
    /punycode/,
  )
  assert.throws(
    () => validateBundleImports([{ path: 'supports-color' }], 'require("supports-color")'),
    /supports-color/,
  )
  assert.throws(
    () => validateBundleImports([{ path: 'deasync' }], 'require("deasync")'),
    /deasync/,
  )
  assert.throws(
    () => validateBundleImports([{ path: 'http' }], 'const p = require("punycode/");'),
    /punycode\//,
  )
})

test('pre-bundled dist/ews.cjs and dist/ews-notices.txt satisfy zero-external-require and license notice rules', async () => {
  const bundleCode = await readFile(resolve(ROOT, 'dist/ews.cjs'), 'utf8')
  const notices = await readFile(resolve(ROOT, 'dist/ews-notices.txt'), 'utf8')

  const builtins = validateBundleImports([], bundleCode)
  assert.ok(builtins.includes('https') || builtins.includes('node:https'))
  assert.ok(!builtins.includes('punycode'))
  assert.ok(!builtins.includes('node:punycode'))
  assert.doesNotMatch(bundleCode, /require\(["'](?:punycode\/?|node:punycode|supports-color|deasync)["']\)/)

  assert.match(notices, /ews-javascript-api@0\.15\.3/)
  assert.match(notices, /@ewsjs\/xhr@/)
  assert.match(notices, /tough-cookie@/)
  assert.match(notices, /punycode@/)
})

test('dist/ews.cjs loads cleanly under a strict DSH routeScoped resolver guard with zero external requires and zero DEP0040 warnings', async () => {
  const bundlePath = resolve(ROOT, 'dist/ews.cjs')
  const probeScript = `
    const Module = require('node:module');
    const { isBuiltin } = Module;
    const origLoad = Module._load;
    const loaded = [];
    const warnings = [];
    process.on('warning', (w) => warnings.push(w.code + ':' + w.message));

    Module._load = function strictDshRouteScoped(request, parent, isMain) {
      if (parent && parent.filename === ${JSON.stringify(bundlePath)}) {
        loaded.push(request);
        if (request.endsWith('/')) {
          throw new TypeError('DSH routeScoped simulated crash: createRequire.resolve.paths is not iterable for ' + request);
        }
        if (request === 'punycode' || request === 'node:punycode') {
          throw new Error('Deprecated builtin punycode must not be required at runtime');
        }
        if (!isBuiltin(request)) {
          throw new Error('Unexpected non-builtin runtime require from dist/ews.cjs: ' + request);
        }
      }
      return origLoad.apply(this, arguments);
    };

    const ews = require(${JSON.stringify(bundlePath)});
    if (typeof ews.ExchangeService !== 'function') throw new Error('Missing ExchangeService');
    if (typeof ews.XhrApi !== 'function') throw new Error('Missing XhrApi');

    const xhrApi = new ews.XhrApi({ gzip: true, timeout: 5000 });
    xhrApi.useNtlmAuthentication('CORP\\\\tester', 'secret');
    const svc = new ews.ExchangeService(ews.ExchangeVersion.Exchange2013);
    svc.XHRApi = xhrApi;
    svc.Url = new ews.Uri('https://mail.example.com/EWS/Exchange.asmx');

    // Verify class names were preserved for ews-javascript-api constructor.name reflection.
    const msg = new ews.EmailMessage(svc);
    if (msg.constructor.name !== 'EmailMessage') {
      throw new Error('Unexpected constructor.name: ' + msg.constructor.name);
    }

    console.log(JSON.stringify({ loaded: [...new Set(loaded)].sort(), warnings }));
  `

  const { stdout, stderr } = await execFileAsync(process.execPath, ['-e', probeScript], {
    cwd: ROOT,
  })
  assert.equal(stderr.trim(), '', `Unexpected stderr: ${stderr}`)
  const result = JSON.parse(stdout.trim())
  assert.ok(result.loaded.length > 0, 'Expected Node built-ins to be loaded')
  assert.deepEqual(
    result.warnings.filter((w) => w.includes('DEP0040') || w.toLowerCase().includes('punycode')),
    [],
    `Unexpected punycode deprecation warnings: ${result.warnings.join('; ')}`,
  )
})
