import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url))
const OPTIONAL_STUB_NAMESPACE = 'optional-stub'
const STATIC_REQUIRE_RE = /\brequire\(\s*(['"])([^'"]+)\1\s*\)/g

const stubOptionalDependencies = {
  name: 'stub-optional-ews-dependencies',
  setup(buildApi) {
    // Virtually inline optional runtime dependencies (debug's `supports-color` and
    // http-cookie-agent's `deasync`) so dist/ews.cjs triggers zero external module
    // lookups inside DSH's profile resolver.
    buildApi.onResolve({ filter: /^(?:supports-color|deasync)$/ }, (args) => ({
      path: args.path,
      namespace: OPTIONAL_STUB_NAMESPACE,
    }))
    buildApi.onLoad({ filter: /^supports-color$/, namespace: OPTIONAL_STUB_NAMESPACE }, () => ({
      contents: 'module.exports = false;\n',
      loader: 'js',
    }))
    buildApi.onLoad({ filter: /^deasync$/, namespace: OPTIONAL_STUB_NAMESPACE }, () => ({
      contents: 'module.exports = function deasyncStub() { throw new Error("Optional dependency deasync is not bundled"); };\n',
      loader: 'js',
    }))
  },
}

export function validateBundleImports(imports = [], bundleCode = '') {
  const specifiers = new Set()
  for (const entry of imports) {
    if (entry && typeof entry.path === 'string') {
      specifiers.add(entry.path)
    }
  }
  if (typeof bundleCode === 'string' && bundleCode.length > 0) {
    for (const match of bundleCode.matchAll(STATIC_REQUIRE_RE)) {
      specifiers.add(match[2])
    }
  }

  const invalid = []
  for (const spec of specifiers) {
    if (spec.endsWith('/')) {
      invalid.push(`trailing-slash require "${spec}"`)
      continue
    }
    if (spec === 'punycode' || spec === 'node:punycode') {
      invalid.push(`deprecated builtin "${spec}"`)
      continue
    }
    if (!isBuiltin(spec)) {
      invalid.push(`non-builtin dependency "${spec}"`)
    }
  }

  if (invalid.length > 0) {
    throw new Error(`Invalid EWS bundle imports: ${invalid.sort().join(', ')}`)
  }

  return [...specifiers].sort()
}

export async function buildEwsBundle({
  root = DEFAULT_ROOT,
  outfile = 'dist/ews.cjs',
  noticesFile = 'dist/ews-notices.txt',
} = {}) {
  const req = createRequire(join(root, 'package.json'))

  // DSH's profile resolver (routeScoped) crashes on tough-cookie's `require("punycode/")`.
  // Pre-bundling inlines userland punycode@2.3.1 and all EWS transitive deps into dist/ews.cjs.
  // Set keepNames=true (and minify=false) because ews-javascript-api reflects on `constructor.name`.
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: [req.resolve('ews-javascript-api')],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    minify: false,
    keepNames: true,
    legalComments: 'eof',
    plugins: [stubOptionalDependencies],
    metafile: true,
  })

  const outputMeta = metafile.outputs[outfile]
  if (!outputMeta) {
    throw new Error(`Missing esbuild metafile output for ${outfile}`)
  }
  const bundleCode = await readFile(join(root, outfile), 'utf8')
  const builtins = validateBundleImports(outputMeta.imports, bundleCode)

  const packageDirs = new Set()
  for (const input of Object.keys(metafile.inputs)) {
    if (input.startsWith(`${OPTIONAL_STUB_NAMESPACE}:`)) continue
    const match = input.match(/(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/)
    if (!match) throw new Error(`Unexpected EWS bundle input: ${input}`)
    packageDirs.add(match[0])
  }

  const notices = await Promise.all([...packageDirs].sort().map(async (packageDir) => {
    const dir = join(root, packageDir)
    const { name, version, license } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    const legalFiles = (await readdir(dir)).filter((file) => /^(licen[cs]e|notice|copying)([-.]|$)/i.test(file))
    const texts = await Promise.all(legalFiles.sort().map((file) => readFile(join(dir, file), 'utf8')))
    if (texts.length === 0) {
      const readme = await readFile(join(dir, 'README.md'), 'utf8')
      const start = readme.search(/^(?:#{1,6} )?license\s*$/im)
      if (start === -1) throw new Error(`Missing license notice for ${name}@${version}`)
      texts.push(readme.slice(start))
    }
    return [`${name}@${version} (${license})`, ...texts].join('\n\n')
  }))
  await writeFile(join(root, noticesFile), notices.join('\n\n---\n\n'))

  return { builtins, packageCount: packageDirs.size }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildEwsBundle()
}
