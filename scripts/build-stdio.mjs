// Builds the stdio MCP bridge (spec 34): bin/openpencil-mcp.mjs, plus the two runtime files it reads beside itself
// (taffy.wasm for the layout engine, and css-tree's patch.json). Run after `npm install`. The output is a build
// product and is not committed.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { build } from 'esbuild'
import { applyCorePatch, corePath, STDIO_PATCHES } from './core-patches.mjs'

const patched = new Set()
const patchCore = {
  name: 'openpencil-patch-core',
  setup({ onLoad, onEnd }) {
    onLoad({ filter: /[\\/]@open-pencil[\\/]core[\\/]dist[\\/].*\.js$/ }, ({ path }) => {
      const patch = STDIO_PATCHES.find((candidate) => path.replace(/\\/g, '/').endsWith(corePath(candidate)))
      if (!patch) return null
      patched.add(patch)
      return { contents: applyCorePatch(patch, readFileSync(path, 'utf8')), loader: 'js' }
    })
    onEnd(({ errors }) => {
      const missed = STDIO_PATCHES.filter((patch) => !patched.has(patch))
      if (errors.length === 0 && missed.length > 0) throw new Error(`Not bundled, so not patched: ${missed.map(corePath).join(', ')}`)
    })
  },
}

const banner = [
  '#!/usr/bin/env node',
  'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
].join('\n')

await build({
  entryPoints: ['src/stdio/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: 'bin/openpencil-mcp.mjs',
  banner: { js: banner },
  external: ['fsevents'],
  plugins: [patchCore],
  logLevel: 'warning',
})

// css-tree's lazy require('mdn-data/css/*.json') calls are rewritten to the copies shipped in ../data/mdn-data.
const out = 'bin/openpencil-mcp.mjs'
let code = readFileSync(out, 'utf8')
const before = code.split('"mdn-data/css/').length - 1
// Any alias of css-tree's own version read (require4, require5, ...) points at the shipped copy.
code = code.replace(/(require\d*)\("\.\.\/package\.json"\)/g, '$1("../data/css-tree-package.json")')
code = code.replace(/"mdn-data\/css\/([a-z-]+\.json)"/g, '"../data/mdn-data/css/$1"')
if (before === 0) throw new Error('no mdn-data requires found to rewrite; the bundle changed')
writeFileSync(out, code)
console.log(`rewrote ${before} mdn-data requires to ../data/mdn-data`)

// css-tree reads its own version from ../package.json. Ship a minimal copy under data/ (never the project's package.json),
// with the installed version, and point the bundle at it.
const cssTreeVersion = JSON.parse(readFileSync('node_modules/css-tree/package.json', 'utf8')).version
mkdirSync('data', { recursive: true })
writeFileSync('data/css-tree-package.json', JSON.stringify({ name: 'css-tree', version: cssTreeVersion }) + '\n')

mkdirSync('bin', { recursive: true })
mkdirSync('data', { recursive: true })
// css-tree reads mdn-data's JSON with require at load time. Ship those files beside the bin, under data/mdn-data/css,
// so the bundle needs no node_modules.
const files = [
  ['node_modules/@open-pencil/taffy/dist/taffy.wasm', 'bin/taffy.wasm'],
  ['node_modules/@open-pencil/canvaskit/dist/canvaskit.wasm', 'bin/canvaskit.wasm'],
  // HarfBuzz reads glyph outlines and shapes text for every face; without its wasm beside the bin, text loads no
  // font and falls back, which hid installed fonts (spec 49).
  ['node_modules/harfbuzzjs/dist/harfbuzz.wasm', 'bin/harfbuzz.wasm'],
  ['node_modules/css-tree/data/patch.json', 'data/patch.json'],
  ['node_modules/mdn-data/css/at-rules.json', 'data/mdn-data/css/at-rules.json'],
  ['node_modules/mdn-data/css/properties.json', 'data/mdn-data/css/properties.json'],
  ['node_modules/mdn-data/css/syntaxes.json', 'data/mdn-data/css/syntaxes.json'],
]
for (const [from, to] of files) {
  if (!existsSync(from)) throw new Error(`Missing runtime file for the stdio bridge: ${from}`)
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}
console.log('built bin/openpencil-mcp.mjs with bin/taffy.wasm and data/patch.json')
