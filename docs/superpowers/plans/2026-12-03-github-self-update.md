# GitHub Market Index & In-Panel One-Click Update Implementation Plan

**Goal:** Show the current installed version of Mail Assistant (`@local/dsh-exchange`) in its UI panel, check/compare against a trusted GitHub-hosted DSH `format: 1` `market-index.json`, provide a one-click Update button backed by DSH `pluginManager.updateBundle`, publish a pre-bundled zero-prepare runtime branch (`dist-0.2.2-rc3`) + `market` branch on `v1.6.0`, and verify end-to-end on the local `天问 Harness.app` runtime.

**Spec:** [docs/superpowers/specs/2026-12-03-github-self-update-design.md](../specs/2026-12-03-github-self-update-design.md)

## Tasks
1. **Task 1 (`src/updater.js`, `tests/unit/updater.test.js`):** Pure-JS SemVer 2.0.0 comparator, `format: 1` trusted `market-index.json` parser/validator, `pluginManager.listBundles()` install-mode detection, HTTPS/256 KiB-bounded index fetcher, and `createUpdateController` mutex calling `pluginManager.updateBundle`.
2. **Task 2 (`src/routes.js`, `tests/unit/routes-client.test.js`):** Expose `pluginVersion` in `GET /dsh-exchange/api/status`, plus trust-fenced `GET /dsh-exchange/api/update/check` and `POST /dsh-exchange/api/update/apply`.
3. **Task 3 (`client.js`, `tests/unit/routes-client.test.js`):** Compact in-panel Version & Update Bar (auto-check on load, manual Check button, One-Click Update with inline confirmation + HMR polling for `git`/`registry` installs, Copy Git Install URL + Release link for legacy `.tgz` installs, EN/ZH i18n).
4. **Task 4 (`scripts/build-dist.mjs`, `tests/unit/build-dist.test.js`, `package.json`, `.github/workflows/release.yml`, `README*`, `docs/DETAIL*`):** Runtime dist tree builder (strips `scripts` & `devDependencies` while retaining pre-bundled `dist/ews.cjs`), DSH `format: 1` `market-index.json` generator, automated release workflow publishing `dist-0.2.2-rc3` + `market`, and bilingual docs.
5. **Task 5 (Release & Local DSH Verification):** Bump to `v1.6.0`, pack `Mail-Assistant-DSH-0.2.2-rc.3-v1.6.0.tgz`, push `main`, `0.2.2-rc3`, `v1.6.0`, publish `dist-0.2.2-rc3` & `market`, validate `market-index.json` with DSH `0.2.2-rc.3` `parseMarketIndex`, and run real `天问 Harness.app` pnpm Git install + one-click update verification.
