# Pre-bundle EWS Dependencies for DSH 0.2.2-rc.3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the DSH / Tianwen Harness `routeScoped` module-resolver crash (`require("punycode/")` in `tough-cookie@4.1.4`) on the `main` / `0.2.2-rc3` branch by pre-bundling `ews-javascript-api` and its transitive dependencies into a self-contained `dist/ews.cjs` with zero runtime external dependencies.

**Architecture:** Use `esbuild` via `scripts/build-ews.mjs` (invoked automatically by npm `prepare` during `npm ci`, `npm install`, and `npm pack`) to bundle `ews-javascript-api` (which re-exports `XhrApi` from `@ewsjs/xhr`) into `dist/ews.cjs` and emit third-party license notices to `dist/ews-notices.txt`. Virtually inline optional dependencies (`supports-color`, `deasync`) with an esbuild plugin so the runtime bundle makes zero third-party `require()` calls, zero trailing-slash builtin calls (`punycode/`), and zero deprecated `punycode` builtin calls.

**Tech Stack:** Node.js (`^22.19.0 || >=24`, ESM + `node:test`), `esbuild@0.28.2`, `ews-javascript-api@0.15.3` (dev-only).

## Global Constraints

- Target DSH contract remains `>=0.2.2-rc.3 <0.3.0` (`package.json` version remains `1.4.1` until a dedicated release commit).
- Node engine remains `^22.19.0 || >=24`; `esbuild` target must be `node22`.
- Do NOT enable identifier minification (`minify: false`) because `ews-javascript-api` reflects on `constructor.name` (`TimeZoneTransitionGroup`, `MapiTypeConverterMapEntry`, `ComplexProperty`).
- Published tarball must ship `dist/ews.cjs` and `dist/ews-notices.txt` with zero runtime `dependencies` (`ews-javascript-api` and `@ewsjs/xhr` removed from `dependencies`).
- `dist/ews.cjs` must contain zero non-builtin `require()` calls, zero trailing-slash builtin requires (`<builtin>/`), and zero deprecated `punycode` / `node:punycode` requires.

## Review Focus

- `tough-cookie` trailing-slash `require("punycode/")` must be inlined from userland `punycode@2.3.1`, never falling back to Node's deprecated built-in `punycode` (no `DEP0040` warning).
- Optional dependencies (`supports-color`, `deasync`) must not trigger failed lookups in DSH's `routeScoped` resolver at load time; virtual esbuild stubs must be excluded from `dist/ews-notices.txt` `node_modules` directory parsing.
- `ews-javascript-api` class names (`constructor.name`) must survive bundling intact so XML/timezone/MAPI serialization continues to work.
- `npm pack` / `scripts/pack.mjs` must automatically build and include `dist/ews.cjs` and `dist/ews-notices.txt` even on a clean checkout where `/dist/` is gitignored.
- Packed tarball must import and instantiate `XhrApi` + `ExchangeService` in an isolated environment with zero `node_modules` installed and a strict DSH-like `Module._load` resolver guard.

---

### Task 1: Add Hardened EWS Pre-Bundler (`scripts/build-ews.mjs`) & Bundle Verification Tests

**Files:**
- Create: `tests/unit/build-ews.test.js`
- Create: `scripts/build-ews.mjs`
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `.gitignore`

**Interfaces:**
- Produces in `scripts/build-ews.mjs`:
  - `validateBundleImports(imports: Array<{ path: string }>, bundleCode: string): string[]` — validates esbuild metafile imports and static `require(...)` calls in `bundleCode`; throws on non-builtin imports, trailing-slash imports, or `punycode` / `node:punycode`; returns sorted builtin specifiers.
  - `buildEwsBundle(options?: { root?: string, outfile?: string, noticesFile?: string }): Promise<{ builtins: string[], packageCount: number }>` — bundles `ews-javascript-api` into `dist/ews.cjs` with `stub-optional-ews-dependencies` esbuild plugin, validates output, and writes `dist/ews-notices.txt`.

- [ ] **Step 1: Write failing unit tests in `tests/unit/build-ews.test.js`**
  - Test `validateBundleImports` rejects `punycode/`, `punycode`, `node:punycode`, `supports-color`, and `deasync`, and accepts standard Node built-ins (`node:http`, `https`, `crypto`).
  - Test `dist/ews.cjs` and `dist/ews-notices.txt` exist, pass `validateBundleImports`, include `punycode` & `tough-cookie` license notices, and export `ExchangeService` + `XhrApi`.
  - Test loading `dist/ews.cjs` in a child Node process with a strict `Module._load` hook simulating DSH `routeScoped` (throwing on any non-builtin, trailing-slash, or `punycode` require) and `--throw-deprecation` / warning capture confirming zero `DEP0040`, while instantiating `new ews.XhrApi({ gzip: true })`, `xhrApi.useNtlmAuthentication(...)`, and `new ews.ExchangeService(...)`.

- [ ] **Step 2: Run `node --test tests/unit/build-ews.test.js` to verify RED**
  - Expected: FAIL (`ERR_MODULE_NOT_FOUND` for `scripts/build-ews.mjs`).

- [ ] **Step 3: Update `.gitignore` and `package.json`, install `esbuild@0.28.2`, and implement `scripts/build-ews.mjs`**
  - Add `/dist/` to `.gitignore`.
  - Move `ews-javascript-api: "0.15.3"` from `dependencies` to `devDependencies`, remove `@ewsjs/xhr` and empty `dependencies` from `package.json`, add `"esbuild": "0.28.2"` to `devDependencies`, add `"prepare": "node scripts/build-ews.mjs"` to `scripts`, and add `"dist/ews.cjs"` and `"dist/ews-notices.txt"` to `files`.
  - Implement `scripts/build-ews.mjs` exporting `validateBundleImports` and `buildEwsBundle` (auto-executing when invoked as CLI entry).
  - Run `npm install` to update `package-lock.json` and trigger `prepare` to generate `dist/ews.cjs` and `dist/ews-notices.txt`.

- [ ] **Step 4: Run `node --test tests/unit/build-ews.test.js` to verify GREEN**
  - Expected: PASS (all tests in `build-ews.test.js` pass with zero warnings).

- [ ] **Step 5: Commit Task 1**
  - `git add .gitignore package.json package-lock.json scripts/build-ews.mjs tests/unit/build-ews.test.js`
  - `git commit -m "build(ews): pre-bundle EWS dependencies with zero external requires"`

---

### Task 2: Switch `src/ews/connection.js` to `dist/ews.cjs` & Update Manifest, Pack, and README Contracts

**Files:**
- Modify: `tests/unit/manifest.test.js`
- Modify: `tests/unit/pack.test.js`
- Modify: `src/ews/connection.js:1-6`
- Modify: `README.md`
- Modify: `README.zh-CN.md`

**Interfaces:**
- Consumes: `dist/ews.cjs` default CJS export containing `ExchangeService`, `XhrApi`, `ExchangeVersion`, `WebCredentials`, `Uri`, etc.

- [ ] **Step 1: Update `tests/unit/manifest.test.js` and `tests/unit/pack.test.js` first (TDD RED)**
  - `manifest.test.js`: assert `pkg.dependencies === undefined`, `pkg.devDependencies['ews-javascript-api'] === '0.15.3'`, `pkg.devDependencies.esbuild === '0.28.2'`, `pkg.files` includes `'dist/ews.cjs'` and `'dist/ews-notices.txt'`, and `pkg.scripts.prepare === 'node scripts/build-ews.mjs'`.
  - `pack.test.js`: inspect generated tarball via `tar -tzf` and `tar -xOf`, asserting `package/dist/ews.cjs` and `package/dist/ews-notices.txt` are packaged and packed `package/package.json` has `dependencies === undefined`.

- [ ] **Step 2: Run `node --test tests/unit/manifest.test.js tests/unit/pack.test.js` and verify `src/ews/connection.js` still imports unbundled packages (RED check)**
  - Verify `manifest.test.js` & `pack.test.js` cover the new invariants and confirm `src/ews/connection.js` still needs switching.

- [ ] **Step 3: Update `src/ews/connection.js`, `README.md`, and `README.zh-CN.md`**
  - In `src/ews/connection.js`, replace `import * as ews from 'ews-javascript-api'` and `import * as xhrModule from '@ewsjs/xhr'` with `import ews from '../../dist/ews.cjs'` and `const { XhrApi } = ews`.
  - Update `README.md` and `README.zh-CN.md` compatibility matrix / install notes to reflect pre-bundled EWS (zero runtime npm dependencies) on `main` / `0.2.2-rc3`.

- [ ] **Step 4: Run full unit and integration test suites**
  - Run: `npm test && npm run test:integration`
  - Expected: All unit tests PASS, mock HTTPS NTLM EWS SOAP integration test PASS (zero failures).

- [ ] **Step 5: Commit Task 2**
  - `git add src/ews/connection.js tests/unit/manifest.test.js tests/unit/pack.test.js README.md README.zh-CN.md`
  - `git commit -m "fix(ews): load pre-bundled dist/ews.cjs and verify packaged tarball"`

---

### Task 3: End-to-End Clean Verification & Release Tarball Build

**Files:**
- Build artifact (gitignored): `Mail-Assistant-DSH-0.2.2-rc.3-v1.4.1.tgz`

- [ ] **Step 1: Delete `/dist`, run fresh `npm ci`, and verify `prepare` regenerates `dist/ews.cjs` and `dist/ews-notices.txt`**
- [ ] **Step 2: Run full `npm test` and `npm run test:integration`**
- [ ] **Step 3: Run `npm run pack:release` to produce `Mail-Assistant-DSH-0.2.2-rc.3-v1.4.1.tgz`**
- [ ] **Step 4: Extract the generated `.tgz` into an isolated temp directory with ZERO `node_modules`, and verify loading `package/src/ews/connection.js` under a strict DSH `routeScoped` resolver hook succeeds with zero third-party requires and zero `DEP0040` warnings**
- [ ] **Step 5: Record exact file path, size, and SHA-256 of the built `.tgz`**
