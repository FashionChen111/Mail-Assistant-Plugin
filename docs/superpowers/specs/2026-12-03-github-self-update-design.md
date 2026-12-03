# GitHub Market Index & In-Panel One-Click Update — Design Spec

## Intent & Why
Users currently install Mail Assistant (`@local/dsh-exchange`) from local `.tgz` release tarballs. Because DSH `0.2.2-rc.3`'s `pluginManager.updateBundle` only supports npm registry packages or Git packages pinned to a 40-char commit SHA, `.tgz` users must manually download each new tarball, uninstall the old version, and reinstall the new one — and the Mail Assistant panel itself does not even show its current version or whether a newer version is available.

Without requiring an npm account or private npm registry, we want:
1. Mail Assistant's own UI panel to display the **current installed version**, **check & compare against the latest published version**, and provide a **one-click Update button** (verified end-to-end on the user's local `天问 Harness.app` DSH test machine).
2. A **GitHub-native distribution mechanism** (`dist-0.2.2-rc3` pre-bundled runtime branch + `market` branch hosting a DSH `format: 1` `market-index.json`) that requires zero build-script approvals (`prepare` & `devDependencies` stripped), zero external runtime npm dependencies, and works both with Mail Assistant's in-panel Update button (`pluginManager.updateBundle`) and with DSH's native `plugin-market` Discover UI.

## Feasibility Verified Against Local `天问 Harness.app` (v0.7.0 / DSH `0.2.2-rc.3`)
- Verified in `/Applications/天问 Harness.app/Contents/Resources/app.asar` and `deepseek-harness-0.2.2-rc.3`:
  - `@deepseek-ai/dsh-plugin-manager` (`ctx.get('pluginManager')`) is bundled in `@deepseek-ai/dsh-base` (always available in `twen-dsh` and standard web/desktop profiles).
  - `pluginManager.updateBundle('@local/dsh-exchange', targetVersion, { spec })` supports `planGitUpdate` with `git+https://github.com/FashionChen111/Mail-Assistant-Plugin.git#<40-char-sha>` when the installed copy was installed from a pinned commit of the same repository origin, executing atomically inside `pluginManager`'s own host fiber (network check → remove old → install new → HMR reload → automatic restore on failure).
  - `https://raw.githubusercontent.com/FashionChen111/Mail-Assistant-Plugin/...` is reachable (`HTTP/2 200`).
  - Stripping `scripts.prepare` and `devDependencies` while committing pre-bundled `dist/ews.cjs` + `dist/ews-notices.txt` to a dedicated `dist-0.2.2-rc3` branch avoids `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` and keeps `main` completely free of 5 MB build artifacts.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - **Clean GitHub distribution tooling (`scripts/build-dist.mjs` + `.github/workflows/release.yml`):**
    - Generate a clean runtime-only tree (exact `package.json#files` plus stripped runtime `package.json` with no `prepare` script and no `devDependencies`) for branch `dist-0.2.2-rc3`.
    - Generate/update a DSH `format: 1`-compliant `market-index.json` on branch `market` listing versions in descending SemVer order with `{ version, publishTimestamp, source: { type: 'git', url: 'https://github.com/FashionChen111/Mail-Assistant-Plugin', commit }, engines: { dsh } }`.
    - Automate publishing `dist-0.2.2-rc3` and updating `market/market-index.json` on every `v*` tag push in `.github/workflows/release.yml` (alongside the existing `.tgz` GitHub Release).
  - **Backend version & update service (`src/updater.js` + `src/routes.js`):**
    - Expose `pluginVersion` in `GET /dsh-exchange/api/status` (read from `package.json`) so the UI shows the current version immediately on load.
    - Add `GET /dsh-exchange/api/update/check`: fetches `market-index.json` (strict HTTPS + 256 KiB cap + timeout), validates `format: 1`, strictly pins allowed repo origin to `https://github.com/FashionChen111/Mail-Assistant-Plugin`, compares SemVer without external deps, inspects `pluginManager.listBundles()` to classify `installMode` (`'git' | 'registry' | 'tarball' | 'unknown'`), and returns `{ ok, currentVersion, latestVersion, updateAvailable, installMode, canOneClickUpdate, targetSpec, publishedAt, releaseUrl, checkedAt }`.
    - Add `POST /dsh-exchange/api/update/apply`: trust-fenced, re-checks latest version & trusted spec server-side (never trusts client-supplied `spec`), invokes `pluginManager.updateBundle('@local/dsh-exchange', latestVersion, ...)` when `canOneClickUpdate` is true, guards against duplicate concurrent updates, and returns `202 Accepted` (or immediate error if refused quickly) so the host fiber completes remove → install → HMR reload cleanly.
  - **In-panel Version & Update UI (`client.js`):**
    - Render a compact version & update bar visible in all 3 panel entry points (Sidebar shortcut, Settings, Plugins config) showing `vX.Y.Z` + **Check for updates** (`检查更新`) button.
    - When `updateAvailable === true` and `canOneClickUpdate === true`: show **Update to vX.Y.Z** (`一键更新到 vX.Y.Z`) button with inline confirmation → triggers `/dsh-exchange/api/update/apply` → polls `/dsh-exchange/api/status` until the new version is live → displays completion banner with a Refresh button.
    - When `updateAvailable === true` and `installMode === 'tarball'` (legacy `.tgz` users): clearly show current vs latest version plus **Copy Git install URL (enables one-click updates)** (`复制 Git 安装地址（重装一次后永久一键更新）`) and **Open GitHub Releases** (`前往下载最新安装包`).
    - Bilingual EN/ZH copy and full dark/light `--dsw-alias-*` styling.
  - **Local DSH test-machine verification:**
    - End-to-end verification on the user's local `天问 Harness.app` (using a safe test cycle verifying Git install → Check Updates → One-Click Update hot-swap while preserving `~/.dsh/dsh-exchange/` config & credentials).
- **Non-Goals:**
  - Silent background auto-update without user click (explicit user-triggered Check & Update button first; can add an opt-in toggle later if desired).
  - Publishing to public npm or corporate private npm registry.
  - Changing the `codex` branch (`DSH 0.2.0-rc.1`) or `0.2.3-alpha.2` branch.
  - Touching any existing Exchange EWS security boundaries (draft-only, zero permanent delete, folder ACL, credential isolation).
- **Anti-Goals:**
  - Never committing `dist/ews.cjs` onto `main`.
  - Never accepting an arbitrary third-party repository URL or client-supplied install `spec` in `/dsh-exchange/api/update/apply`.
  - Never breaking headless/minimal DSH profiles where `pluginManager` or `webServer` is absent (always read `pluginManager` optionally via `ctx.get('pluginManager')`).
  - Never deleting or overwriting user Exchange config/credentials in `~/.dsh/dsh-exchange/` during an update.

## Constraints
- Target branch: `main` (DSH `>=0.2.2-rc.3 <0.3.0`, Node `^22.19.0 || >=24`).
- Zero new runtime or dev npm dependencies (SemVer comparison and market-index validation implemented in pure Node.js ESM).
- `client.js` remains a classic script (`window.__ModuleLoader__.load`), `require('react')` only, document-relative fetch URLs (`dsh-exchange/api/...`).
- All new HTTP routes must enforce `checkTrustFence`, strict HTTP method checks, `content-type: application/json` + 64 KiB body cap on `POST`, and `cache-control: no-store`.
- Existing unit (`npm test`) and integration (`npm run test:integration`) suites must pass with zero regressions.

## Approaches Considered
1. **GitHub pre-bundled distribution branch (`dist-0.2.2-rc3`) + DSH `format: 1` `market-index.json` (`market` branch) + in-panel Version & One-Click Update UI (Chosen):** Zero npm account/private registry needed, zero pnpm build-script approvals, genuine one-click host-managed hot-update with rollback on `天问 Harness.app`, backwards-compatible migration guidance for legacy `.tgz` installs, and compatible with DSH's native Plugin Market.
2. **In-panel GitHub Releases version check banner only (Rejected):** Still forces users to manually download `.tgz`, uninstall old version, and reinstall new version every release.
3. **Publish to npm registry (Deferred):** User wants to validate the pure-GitHub path first without relying on npm publishing.

## Left to the Builder
- Exact pure-JS SemVer 2.0.0 comparator and `market-index.json` schema validation helpers in `src/updater.js`.
- Exact polling interval/timeout tuning in `client.js` during HMR update reload and exact EN/ZH copy wording.
- Exact `scripts/build-dist.mjs` CLI options for local dry-run / testing vs GitHub Actions publishing.
