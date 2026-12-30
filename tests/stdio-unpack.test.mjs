// The stdio payload round trip (spec 34, BRAT install): build/stdio-payload.js, unpacked into an empty plugin folder,
// must recreate bin/ and data/ byte for byte, and a second run must leave them alone. Also refuses paths that leave the
// folder. Needs `npm run build` first (it writes build/stdio-payload.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { makeTempDir, removeTempDir } from './support/temp-dir.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ready = fs.existsSync(path.join(repo, 'build/stdio-payload.js'))

/** Bundles src/unpack.ts into a real module file, with Obsidian's normalizePath stubbed. Returns its path. */
async function bundleUnpack() {
  const dir = makeTempDir('unpack-mod-')
  const outfile = path.join(dir, 'unpack.mjs')
  await build({
    entryPoints: [path.join(repo, 'src/unpack.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    outfile,
    logLevel: 'silent',
    plugins: [
      {
        name: 'obsidian-stub',
        setup(b) {
          b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const normalizePath = (p) => p.replace(/\\\\/g, "/").replace(/\\/+/g, "/")',
            loader: 'js',
          }))
        },
      },
    ],
  })
  return outfile
}

/** A DataAdapter over a real folder: the unpack runs against disk. */
function diskAdapter(root) {
  // The unpack passes the adapter the full path it means (the plugin folder is already absolute), so use it as given.
  const abs = (p) => (path.isAbsolute(p) ? p : path.join(root, p))
  return {
    exists: async (p) => fs.existsSync(abs(p)),
    read: async (p) => fs.readFileSync(abs(p), 'utf8'),
    write: async (p, data) => {
      fs.mkdirSync(path.dirname(abs(p)), { recursive: true })
      fs.writeFileSync(abs(p), data)
    },
    writeBinary: async (p, data) => {
      fs.mkdirSync(path.dirname(abs(p)), { recursive: true })
      fs.writeFileSync(abs(p), Buffer.from(data))
    },
    mkdir: async (p) => fs.mkdirSync(abs(p), { recursive: true }),
    rmdir: async (p) => fs.rmSync(abs(p), { recursive: true, force: true }),
  }
}

test('the stdio payload unpacks into bin/ and data/, byte for byte, and a second run leaves it alone', { skip: !ready && 'run npm run build first' }, async () => {
  const mod = await import(pathToFileURL(await bundleUnpack()).href)
  const plugin = makeTempDir('plugin-fresh-')
  try {
    const adapter = diskAdapter(plugin)
    await mod.ensureStdioUnpacked(adapter, plugin)
    for (const f of ['bin/openpencil-mcp.mjs', 'bin/taffy.wasm', 'data/patch.json', 'data/mdn-data/css/at-rules.json']) {
      assert.ok(fs.existsSync(path.join(plugin, f)), `${f} is unpacked`)
      assert.ok(fs.readFileSync(path.join(plugin, f)).equals(fs.readFileSync(path.join(repo, f))), `${f} matches the built file`)
    }
    const marker = fs.readFileSync(path.join(plugin, 'bin/.payload-id'), 'utf8')
    const stamp = fs.statSync(path.join(plugin, 'bin/openpencil-mcp.mjs')).mtimeMs
    await new Promise((r) => setTimeout(r, 20))
    await mod.ensureStdioUnpacked(adapter, plugin)
    assert.equal(fs.readFileSync(path.join(plugin, 'bin/.payload-id'), 'utf8'), marker)
    assert.equal(fs.statSync(path.join(plugin, 'bin/openpencil-mcp.mjs')).mtimeMs, stamp, 'a second run leaves the files alone')
  } finally {
    removeTempDir(plugin)
  }
})

test('a payload path that tries to leave the folder is refused', async () => {
  const mod = await import(pathToFileURL(await bundleUnpack()).href)
  for (const bad of ['../x', 'a\\b', '/abs', 'C:/x']) {
    assert.throws(() => mod.safeRelativePath(bad), /Unexpected path/, bad)
  }
  assert.equal(mod.safeRelativePath('bin/openpencil-mcp.mjs'), 'bin/openpencil-mcp.mjs')
})
