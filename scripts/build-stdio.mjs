// Builds the stdio MCP bridge (spec 34): bin/openpencil-mcp.mjs, plus the two runtime files it reads beside itself
// (taffy.wasm for the layout engine, and css-tree's patch.json). Run after `npm install`. The output is a build
// product and is not committed.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { build } from 'esbuild'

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
  logLevel: 'warning',
})

mkdirSync('bin', { recursive: true })
mkdirSync('data', { recursive: true })
const files = [
  ['node_modules/@open-pencil/taffy/dist/taffy.wasm', 'bin/taffy.wasm'],
  ['node_modules/css-tree/data/patch.json', 'data/patch.json'],
]
for (const [from, to] of files) {
  if (!existsSync(from)) throw new Error(`Missing runtime file for the stdio bridge: ${from}`)
  copyFileSync(from, to)
}
console.log('built bin/openpencil-mcp.mjs with bin/taffy.wasm and data/patch.json')
