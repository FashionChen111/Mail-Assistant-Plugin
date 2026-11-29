import { cp, mkdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const src = join(root, 'adapters/codex')
const marketplaceRoot = join(root, 'dist/codex')
const pluginRoot = join(marketplaceRoot, 'mail-assistant-ews')
const marketplaceConfig = join(marketplaceRoot, '.agents/plugins')
const require = createRequire(import.meta.url)
const dshLlm = join(pluginRoot, 'node_modules/@deepseek-ai/dsh-llm')

await rm(pluginRoot, { recursive: true, force: true })
await cp(join(src, 'plugin'), pluginRoot, { recursive: true })
await Promise.all([
  mkdir(marketplaceConfig, { recursive: true }),
  mkdir(join(pluginRoot, 'assets'), { recursive: true }),
  mkdir(dshLlm, { recursive: true }),
])

await Promise.all([
  cp(join(src, 'marketplace.json'), join(marketplaceConfig, 'marketplace.json')),
  cp(join(src, 'README.md'), join(pluginRoot, 'README.md')),
  cp(join(root, 'icon.svg'), join(pluginRoot, 'assets/icon.svg')),
  cp(join(root, 'dist/ews-notices.txt'), join(pluginRoot, 'ews-notices.txt')),
  cp(require.resolve('@deepseek-ai/dsh-llm/package.json'), join(dshLlm, 'package.json')),
  // The public DSH error classes live in a package that reads its own package.json at runtime.
  build({
    entryPoints: [require.resolve('@deepseek-ai/dsh-llm')],
    outfile: join(dshLlm, 'lib/index.js'),
    platform: 'node',
    target: 'node22',
    format: 'esm',
    bundle: true,
    legalComments: 'external',
  }),
  build({
    absWorkingDir: root,
    entryPoints: {
      hook: join(src, 'hook.js'),
      mail: join(src, 'cli-entry.js'),
      settings: join(src, 'settings-cli.js'),
    },
    outdir: pluginRoot,
    chunkNames: 'runtime/[name]-[hash]',
    assetNames: 'runtime/[name]',
    outExtension: { '.js': '.mjs' },
    platform: 'node',
    target: 'node22',
    format: 'esm',
    splitting: true,
    bundle: true,
    external: ['@deepseek-ai/dsh-llm'],
    plugins: [{
      name: 'copy-ews-runtime',
      setup({ onLoad }) {
        onLoad({ filter: /[/\\]dist[/\\]ews\.cjs$/ }, async ({ path }) => ({ contents: await readFile(path), loader: 'copy' }))
      },
    }],
    legalComments: 'external',
  }),
  build({
    absWorkingDir: root,
    entryPoints: [join(src, 'settings-ui.js')],
    outfile: join(pluginRoot, 'settings-ui.js'),
    platform: 'browser',
    bundle: true,
    minify: true,
    legalComments: 'external',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
])
