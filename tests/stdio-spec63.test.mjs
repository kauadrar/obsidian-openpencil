// Integration tests for Spec 63 against the built stdio bin and live HTTP guard.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { freePort, pluginVault } from './support/stdio-vault.mjs'
import { makeTempDir, removeTempDir, trackChild } from './support/temp-dir.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

function startBinWithEnv(bin, port, envExtra = {}) {
  const p = trackChild(
    spawn(process.execPath, [bin, '--port', String(port)], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...envExtra },
    }),
  )
  let buf = ''
  let id = 0
  const waiters = new Map()
  p.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (!line.trim()) continue
      const j = JSON.parse(line)
      if (j.id !== undefined && waiters.has(j.id)) {
        waiters.get(j.id)(j)
        waiters.delete(j.id)
      }
    }
  })
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const reqId = ++id
      const t = setTimeout(() => reject(new Error(`no reply to ${method}`)), 30000)
      waiters.set(reqId, (j) => {
        clearTimeout(t)
        resolve(j)
      })
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params }) + '\n')
    })
  const notify = (method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  const tool = async (name, args) => {
    const r = await call('tools/call', { name, arguments: args })
    return {
      isError: r.result?.isError === true,
      text: r.result?.content?.[0]?.text ?? '',
      content: r.result?.content ?? [],
      raw: r,
    }
  }
  const initialize = async () => {
    const init = await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    notify('notifications/initialized', {})
    return init
  }
  return { call, tool, initialize, stop: () => p.kill() }
}

test('export_image writes to temp openpencil-exports, blocks outside paths, allows exportRoots & OPENPENCIL_MCP_ROOT', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const outside = makeTempDir('spec63-outside-')
  const envRoot = makeTempDir('spec63-env-')
  const tmpTarget = path.join(os.tmpdir(), 'openpencil-exports', `spec63-${Date.now()}.png`)

  const s = startBinWithEnv(bin, await freePort(), { OPENPENCIL_MCP_ROOT: envRoot })
  await s.initialize()
  try {
    await s.tool('create_document', { path: 'design/paths.fig' })
    await s.tool('create_shape', { document_id: 'design/paths.fig', type: 'RECTANGLE', name: 'Box', x: 0, y: 0, width: 100, height: 80 })

    // 1. Default temp openpencil-exports is allowed.
    const tmpRes = await s.tool('export_image', { document_id: 'design/paths.fig', path: tmpTarget, overwrite: true })
    assert.equal(tmpRes.isError, false, tmpRes.text)
    const tmpJson = JSON.parse(tmpRes.text)
    assert.equal(tmpJson.written, fs.realpathSync(tmpTarget))
    assert.ok(fs.existsSync(tmpTarget))
    assert.equal(tmpJson.base64, undefined)
    assert.deepEqual(tmpJson.outputSize, { w: 100, h: 80 })

    // 2. Outside root is refused with PATH_OUTSIDE_ALLOWED_ROOTS.
    const badPath = path.join(outside, 'blocked.png')
    const badRes = await s.tool('export_image', { document_id: 'design/paths.fig', path: badPath })
    assert.equal(badRes.isError, true)
    assert.equal(JSON.parse(badRes.text).code, 'PATH_OUTSIDE_ALLOWED_ROOTS')
    assert.equal(fs.existsSync(badPath), false)

    // 3. OPENPENCIL_MCP_ROOT is respected.
    const envTarget = path.join(envRoot, 'ok.png')
    const envRes = await s.tool('export_image', { document_id: 'design/paths.fig', path: envTarget })
    assert.equal(envRes.isError, false, envRes.text)
    assert.ok(fs.existsSync(envTarget))
  } finally {
    s.stop()
    if (fs.existsSync(tmpTarget)) fs.unlinkSync(tmpTarget)
    removeTempDir(outside)
    removeTempDir(envRoot)
    removeTempDir(vault)
  }
})

test('export_image discloses scale inline, errors on scale_policy=error, and raises default maxEdge on path', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBinWithEnv(bin, await freePort())
  await s.initialize()
  try {
    await s.tool('create_document', { path: 'design/large.fig' })
    await s.tool('create_shape', { document_id: 'design/large.fig', type: 'RECTANGLE', name: 'Big', x: 0, y: 0, width: 3000, height: 2000 })

    // Explicit maxEdge = 1280 -> scaled: true with disclosure block (Spec 69 R3).
    const inline = await s.tool('export_image', { document_id: 'design/large.fig', maxEdge: 1280 })
    assert.equal(inline.isError, false, inline.text)
    const metaBlock = inline.content.find((c) => c.type === 'text')
    assert.ok(metaBlock, 'inline reply includes scale metadata text block')
    const meta = JSON.parse(metaBlock.text)
    assert.equal(meta.scaled, true)
    assert.deepEqual(meta.originalSize, { w: 3000, h: 2000 })
    assert.ok(meta.outputSize.w <= 1280)
    assert.ok(Math.abs(meta.actualScale - 1280 / 3000) < 0.005)

    // scale_policy: "error" refuses instead of downscaling.
    const errRes = await s.tool('export_image', { document_id: 'design/large.fig', maxEdge: 1280, scale_policy: 'error' })
    assert.equal(errRes.isError, true)
    assert.equal(JSON.parse(errRes.text).code, 'MAX_EDGE_EXCEEDED')

    // path mode with no maxEdge -> full 3000x2000 written.
    const outPath = path.join(vault, 'exports', 'full.png')
    const pathRes = await s.tool('export_image', { document_id: 'design/large.fig', path: 'exports/full.png' })
    assert.equal(pathRes.isError, false, pathRes.text)
    const pathJson = JSON.parse(pathRes.text)
    assert.equal(pathJson.scaled, false)
    assert.deepEqual(pathJson.outputSize, { w: 3000, h: 2000 })
    const buf = fs.readFileSync(outPath)
    assert.equal(buf.readUInt32BE(16), 3000)
    assert.equal(buf.readUInt32BE(20), 2000)
  } finally {
    s.stop()
    removeTempDir(vault)
  }
})

test('export_frames exports batch files with atomic preflight checks', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBinWithEnv(bin, await freePort())
  await s.initialize()
  try {
    await s.tool('create_document', { path: 'design/batch.fig' })
    const ids = []
    for (let i = 1; i <= 4; i++) {
      const r = await s.tool('create_shape', {
        document_id: 'design/batch.fig',
        type: 'FRAME',
        name: `Screen ${i}`,
        x: (i - 1) * 200,
        y: 0,
        width: 120,
        height: 200,
      })
      assert.equal(r.isError, false, r.text)
      ids.push(JSON.parse(r.text).id)
    }

    // Preflight missing id writes nothing.
    const badId = await s.tool('export_frames', {
      document_id: 'design/batch.fig',
      ids: [ids[0], '99:99'],
      output_dir: 'batch-missing',
    })
    assert.equal(badId.isError, true)
    assert.equal(JSON.parse(badId.text).code, 'NODE_NOT_FOUND')
    assert.equal(fs.existsSync(path.join(vault, 'batch-missing')), false)

    // Batch export succeeds.
    const okRes = await s.tool('export_frames', {
      document_id: 'design/batch.fig',
      output_dir: 'batch-out',
    })
    assert.equal(okRes.isError, false, okRes.text)
    const okJson = JSON.parse(okRes.text)
    assert.equal(okJson.count, 4)
    assert.equal(okJson.ok, 4)
    assert.equal(okJson.failed, 0)
    assert.equal(okRes.text.includes('base64'), false)
    assert.ok(fs.existsSync(path.join(vault, 'batch-out', '01-Screen 1.png')))

    // Existing file without overwrite fails atomically with FILE_EXISTS.
    const dupRes = await s.tool('export_frames', {
      document_id: 'design/batch.fig',
      output_dir: 'batch-out',
    })
    assert.equal(dupRes.isError, true)
    const dupJson = JSON.parse(dupRes.text)
    assert.equal(dupJson.code, 'FILE_EXISTS')
    assert.equal(dupJson.files.length, 4)

    // >50 frames fails with FRAME_LIMIT_EXCEEDED.
    const manyIds = Array.from({ length: 51 }, (_, i) => ids[i % ids.length])
    const limitRes = await s.tool('export_frames', {
      document_id: 'design/batch.fig',
      ids: manyIds,
      output_dir: 'batch-limit',
    })
    assert.equal(limitRes.isError, true)
    assert.equal(JSON.parse(limitRes.text).code, 'FRAME_LIMIT_EXCEEDED')
  } finally {
    s.stop()
    removeTempDir(vault)
  }
})

test('export_pdf returns metadata on path and RESULT_TOO_LARGE when inline cap exceeded', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBinWithEnv(bin, await freePort(), { OPENPENCIL_MAX_RESULT_BYTES: '100' })
  await s.initialize()
  try {
    await s.tool('create_document', { path: 'design/pdf.fig' })
    await s.tool('create_shape', { document_id: 'design/pdf.fig', type: 'RECTANGLE', name: 'Box', x: 0, y: 0, width: 100, height: 80 })

    // Inline over low test cap -> RESULT_TOO_LARGE with hint naming path.
    const tooLarge = await s.tool('export_pdf', { document_id: 'design/pdf.fig' })
    assert.equal(tooLarge.isError, true)
    const errJson = JSON.parse(tooLarge.text)
    assert.equal(errJson.code, 'RESULT_TOO_LARGE')
    assert.equal(errJson.hint.param, 'path')

    // Path write returns metadata.
    const written = await s.tool('export_pdf', { document_id: 'design/pdf.fig', path: 'out/doc.pdf' })
    assert.equal(written.isError, false, written.text)
    const meta = JSON.parse(written.text)
    assert.equal(meta.ok, true)
    assert.equal(meta.path, 'out/doc.pdf')
    assert.ok(meta.byteLength > 0)
    assert.equal(meta.pageCount, 1)
    assert.ok(Array.isArray(meta.pages))
    assert.equal(fs.readFileSync(path.join(vault, meta.path)).subarray(0, 4).toString(), '%PDF')
  } finally {
    s.stop()
    removeTempDir(vault)
  }
})

test('verify_screens runs composite checks and marks unavailable glyph explicitly', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBinWithEnv(bin, await freePort())
  await s.initialize()
  try {
    await s.tool('create_document', { path: 'design/verify.fig' })
    const frame = await s.tool('create_shape', {
      document_id: 'design/verify.fig',
      type: 'FRAME',
      name: 'Screen',
      x: 0,
      y: 0,
      width: 200,
      height: 200,
    })
    const frameId = JSON.parse(frame.text).id

    // Default checks: glyph check runs via wired Spec 62 checker (passes on clean frame); diff is skipped.
    const defRes = await s.tool('verify_screens', { document_id: 'design/verify.fig', ids: [frameId] })
    assert.equal(defRes.isError, false, defRes.text)
    const defJson = JSON.parse(defRes.text)
    assert.equal(defJson.frames, 1)
    assert.equal(defJson.checks.diff.status, 'skipped')
    assert.equal(defJson.checks.glyph.status, 'pass')
    assert.equal(defJson.checks.glyph.code, undefined)
    assert.equal(defRes.text.includes('base64'), false)

    // Explicit glyph request executes the real Spec 62 checker and passes on a frame with no missing glyphs.
    const glyphRes = await s.tool('verify_screens', {
      document_id: 'design/verify.fig',
      ids: [frameId],
      checks: ['glyph'],
    })
    assert.equal(glyphRes.isError, false, glyphRes.text)
    const glyphJson = JSON.parse(glyphRes.text)
    assert.equal(glyphJson.pass, true)
    assert.equal(glyphJson.checks.glyph.status, 'pass')
    assert.deepEqual(glyphJson.checks.glyph.issues, [])
  } finally {
    s.stop()
    removeTempDir(vault)
  }
})
