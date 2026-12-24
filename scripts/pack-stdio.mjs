// Packs the stdio MCP files (bin/openpencil-mcp.mjs, bin/taffy.wasm, data/...) into one gzip payload embedded in
// main.js, so BRAT and the plugin store (which install only main.js, manifest.json and styles.css) still get the
// bin. The plugin unpacks it into the plugin folder on first use (src/unpack.ts).
//
// Payload layout before gzip: [u32 LE header length][header JSON: [{ path, size }]][file bytes…]
// Run after build:stdio. Fails the build if a required file is missing.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const required = [
  'bin/openpencil-mcp.mjs',
  'bin/taffy.wasm',
  'bin/canvaskit.wasm',
  'bin/harfbuzz.wasm',
  'data/patch.json',
  'data/css-tree-package.json',
  'data/mdn-data/css/at-rules.json',
  'data/mdn-data/css/properties.json',
  'data/mdn-data/css/syntaxes.json',
]
for (const f of required) {
  if (!existsSync(f)) throw new Error(`Missing ${f}: run npm run build:stdio before packing the stdio files`)
}

const header = []
const bodies = []
for (const path of required) {
  const bytes = readFileSync(path)
  header.push({ path, size: bytes.length })
  bodies.push(bytes)
}
const headerBytes = Buffer.from(JSON.stringify(header))
const len = Buffer.alloc(4)
len.writeUInt32LE(headerBytes.length)
const raw = Buffer.concat([len, headerBytes, ...bodies])
const gz = gzipSync(raw, { level: 9 })
const id = createHash('sha256').update(raw).digest('hex').slice(0, 16)

mkdirSync('build', { recursive: true })
writeFileSync(
  'build/stdio-payload.js',
  `export const PAYLOAD_ID = ${JSON.stringify(id)}\nexport const PAYLOAD = ${JSON.stringify(gz.toString('base64'))}\n`,
)
console.log(`packed ${required.length} stdio files: ${(raw.length / 1e6).toFixed(1)} MB → ${(gz.length / 1e6).toFixed(1)} MB gzip (id ${id})`)
