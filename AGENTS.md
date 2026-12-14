# Mail Assistant Repository Rules

## 1. Dual-Remote Sync (GitHub + Gitee)
- This repository maintains two remotes that must stay synchronized whenever pushing branches or tags:
  - `origin`: `https://github.com/FashionChen111/Mail-Assistant-Plugin.git`
  - `gitee`: `https://gitee.com/chongfengshi/Mail-Assistant-Plugin.git`
- After pushing any branch or release tag to `origin`, push the matching refs/tags to `gitee` as well (using system keychain credentials; release tags `v*` also trigger `.github/workflows/release.yml` to sync `main`, `dist-0.2.2-rc3`, `market`, and the tag to Gitee via `GITEE_TOKEN` when configured).
- **Never** hardcode, commit, or echo plaintext tokens in repository files, git remote URLs, or command logs.

## 2. Release & Update System Invariants
- Every release version bump must keep all 6 version references synchronized and verified via `npm test`:
  - `package.json` (`version`, `"license": "MIT"`, and `"LICENSE"` in `files`)
  - `package-lock.json`
  - `README.md` & `README.en.md` (compatibility table and `Mail-Assistant-DSH-0.2.2-rc.3-v<ver>.tgz` references)
  - `tests/unit/manifest.test.js`
  - `tests/unit/changelog.test.js`
  - `src/changelog.js` (newest-first bilingual `zh`/`en` entry matching the released version so the post-upgrade "What's New" modal shows accurate notes)
- Never commit pre-bundled `dist/ews.cjs` on `main`; it belongs only in generated `.tgz` tarballs (`npm run pack:release`) and the `dist-0.2.2-rc3` branch built by `scripts/build-dist.mjs`.
- In `src/updater.js`, do **not** append cache-busting query params (`_ts`) to `gitee.com/.../raw/...` URLs (Gitee signed 302 redirects time out with extra query params); prefer Gitee API v5 (`encoding: "base64"`) with bare `/raw/` fallback.

## 3. Core Plugin Safety Boundaries
- Strictly draft-only and recoverable-delete-only (`Send`, `SendAndSaveCopy`, `Reply` must never appear in `src/`, and `exchange_delete_email` with `permanent: true` must always fail closed with `PERM_001`).
- Keep `Mail Assistant` tool access strictly scoped by `@mail` mention activation and folder ACLs (applied consistently across both single-folder and all-permitted-folder searches).

## 4. Branch Maintenance Policy
- Active branch to maintain: `main` only (development & release trunk), plus CI-managed `dist-0.2.2-rc3` and `market`.
- Archived / unmaintained branches: `0.2.2-rc3`, `0.2.0-rc1`, `0.2.3-alpha.2`, and `codex` are kept as historical snapshots only — do **not** sync, backport changes to them, or re-introduce them into active docs unless explicitly requested by the user.
