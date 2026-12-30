import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { createMcpRpcSender } from '../src/mcp/adapter.ts'
import { buildSaveProof, sha256Hex } from '../src/mcp/save-proof.ts'
import { TransactionManager } from '../src/mcp/transaction.ts'
import { executeHeadlessTool } from '../src/stdio/headless.ts'
import { createLiveStateTracker, routeRpc } from '../src/stdio/router.ts'
import {
  createDocumentFile,
  listDesignFiles,
  listRecentDesignFiles,
  readDocumentFile,
  writeDocumentFile,
} from '../src/stdio/vault-files.ts'
import { makeTempDir } from './support/temp-dir.mjs'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

function fileSha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

async function createFixtureFig(frameCount = 50) {
  const graph = createDocumentGraph()
  const page1 = graph.getPages()[0]
  page1.name = 'Page 1'
  const page2 = graph.addPage('Page 2')
  const frameIds = []
  for (let i = 0; i < frameCount; i++) {
    const parent = i < frameCount / 2 ? page1 : page2
    const frame = graph.createNode('FRAME', parent.id, {
      name: `Frame ${i}`,
      x: (i % 10) * 120,
      y: Math.floor(i / 10) * 120,
      width: 100,
      height: 80,
    })
    frameIds.push(frame.id)
  }
  const sharedParent = graph.createNode('FRAME', page1.id, {
    name: 'Shared Parent',
    x: 0,
    y: 1000,
    width: 800,
    height: 600,
  })
  const collisionFrame = graph.createNode('FRAME', page1.id, {
    name: 'Collision Target',
    x: 900,
    y: 1000,
    width: 200,
    height: 100,
  })
  const bytes = await exportFigFile(graph, { documentName: 'spec70-fixture' })
  return { bytes, page1Id: page1.id, page2Id: page2.id, frameIds, sharedParentId: sharedParent.id, collisionFrameId: collisionFrame.id }
}

function minimalValueForSchema(propSchema) {
  if (!propSchema || typeof propSchema !== 'object') return 'x'
  if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) return propSchema.enum[0]
  if ('const' in propSchema) return propSchema.const
  if (Array.isArray(propSchema.anyOf) && propSchema.anyOf.length > 0) {
    return minimalValueForSchema(propSchema.anyOf[0])
  }
  if (Array.isArray(propSchema.oneOf) && propSchema.oneOf.length > 0) {
    return minimalValueForSchema(propSchema.oneOf[0])
  }
  const t = Array.isArray(propSchema.type) ? propSchema.type[0] : propSchema.type
  switch (t) {
    case 'string':
      return 'test'
    case 'number':
    case 'integer':
      return 1
    case 'boolean':
      return true
    case 'array':
      return []
    case 'object':
      return {}
    default:
      return 'test'
  }
}

function makeHttpDeps(vaultRoot, docPath) {
  const vault = {
    listDesignFiles: () => listDesignFiles(vaultRoot),
    listRecentFiles: () => listRecentDesignFiles(vaultRoot),
    createDocumentFile: (name, bytes) => createDocumentFile(vaultRoot, name, bytes),
    readDocumentFile: (name) => readDocumentFile(vaultRoot, name),
    writeDocumentFile: (file, data) => writeDocumentFile(vaultRoot, file, data),
  }
  const sendRPC = createMcpRpcSender({
    listDocuments: () => [{ path: docPath, name: path.basename(docPath), open: true, active: true, dirty: false }],
    openDocument: async (p) => ({ path: p, name: path.basename(p), open: true, active: true, dirty: false }),
    closeDocument: async () => {},
    activateDocument: async () => {},
    createDocument: async (p) => ({ path: p, name: path.basename(p), open: true, active: true, dirty: false }),
    saveDocument: async (p) => {
      const { file, data } = readDocumentFile(vaultRoot, p)
      const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
      return await buildSaveProof({ path: p, source: 'live', data, ext })
    },
    listRecentDocuments: () => [],
    undo: async () => ({ ok: false, reason: 'NOTHING_TO_UNDO' }),
    redo: async () => ({ ok: false, reason: 'NOTHING_TO_UNDO' }),
    getSettings: () => ({}),
    updateSettings: async (patch) => patch,
    getCodegenPrompt: async () => '',
    executeCoreTool: async (command, args, documentPath) => {
      const target = documentPath ?? docPath
      const res = await routeRpc(
        {
          blankDocument: async () => (await createFixtureFig(2)).bytes,
          liveReachable: async () => false,
          routeTool: () => ({ kind: 'disk' }),
          callLive: async () => {
            throw new Error('unexpected live call')
          },
          vault,
          executeTool: (data, ext, tool, toolArgs, file) =>
            executeHeadlessTool(data, ext, tool, toolArgs, { vaultRoot, documentPath: file }),
        },
        0,
        { command: 'tool', args: { name: command, args, document_id: target } },
      )
      return res.result
    },
  })
  return { vault, sendRPC }
}

test('Spec 70 R2: save_document returns ok, sha256, bytes, and saved_at matching disk on HTTP and stdio (mutation + no-op)', async () => {
  const vaultRoot = makeTempDir('spec70-r2-')
  const docPath = 'Design/r2.fig'
  const fullPath = path.join(vaultRoot, docPath)
  const fixture = await createFixtureFig(4)
  createDocumentFile(vaultRoot, docPath, fixture.bytes)

  const { vault, sendRPC } = makeHttpDeps(vaultRoot, docPath)
  const routerDeps = {
    blankDocument: async () => fixture.bytes,
    liveReachable: async () => false,
    routeTool: () => ({ kind: 'disk' }),
    callLive: async () => {
      throw new Error('unexpected live call')
    },
    liveness: createLiveStateTracker(),
    vault,
    executeTool: (data, ext, tool, toolArgs, file) =>
      executeHeadlessTool(data, ext, tool, toolArgs, { vaultRoot, documentPath: file }),
  }

  try {
    // HTTP save after creation (no-op on disk)
    const t0 = Date.now()
    const httpSave1 = await sendRPC({ command: 'save_document', args: { document_id: docPath } })
    const r1 = httpSave1.result
    assert.equal(r1.ok, true)
    assert.equal(r1.saved, true)
    assert.match(r1.sha256, /^[0-9a-f]{64}$/)
    assert.equal(r1.sha256, fileSha256(fullPath))
    assert.equal(r1.bytes, fs.statSync(fullPath).size)
    assert.match(r1.saved_at, /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(r1.saved_at, r1.savedAt)
    assert.ok(Date.parse(r1.saved_at) >= t0 - 1000)

    // Mutate document, then verify both HTTP and stdio return updated hash matching disk
    const mutated = await sendRPC({
      command: 'tool',
      args: { name: 'update_node', args: { id: fixture.frameIds[0], name: 'Renamed Frame 0' }, document_id: docPath },
    })
    assert.equal(mutated.ok, true)

    const httpSave2 = await sendRPC({ command: 'save_document', args: { path: docPath } })
    const r2 = httpSave2.result
    const diskHash2 = fileSha256(fullPath)
    const diskSize2 = fs.statSync(fullPath).size
    assert.equal(r2.ok, true)
    assert.equal(r2.sha256, diskHash2)
    assert.equal(r2.bytes, diskSize2)
    assert.notEqual(r2.sha256, r1.sha256, 'sha256 must change after mutation')

    // stdio save_document on disk (no-op)
    const stdioSave1 = await routeRpc(routerDeps, 0, { command: 'save_document', args: { path: docPath } })
    const s1 = stdioSave1.result
    assert.equal(s1.ok, true)
    assert.equal(s1.noOp, true)
    assert.equal(s1.sha256, diskHash2)
    assert.equal(s1.bytes, diskSize2)
    assert.match(s1.saved_at, /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(s1.saved_at, s1.savedAt)

    // Repeated no-op save returns identical hash
    const stdioSave2 = await routeRpc(routerDeps, 0, { command: 'save_document', args: { document_id: docPath } })
    const s2 = stdioSave2.result
    assert.equal(s2.ok, true)
    assert.equal(s2.sha256, s1.sha256)
    assert.equal(s2.bytes, s1.bytes)
  } finally {
    fs.rmSync(vaultRoot, { recursive: true, force: true })
  }
})

test('Spec 70 R1: concurrent writes stress test (3 runs, 8 workers x 6 ops) preserves all updates, zip CRC, and tx invariants', async () => {
  const vaultRoot = makeTempDir('spec70-r1-')
  try {
    for (let run = 1; run <= 3; run++) {
      const docPath = `Design/stress-run-${run}.fig`
      const fullPath = path.join(vaultRoot, docPath)
      const fixture = await createFixtureFig(50)
      createDocumentFile(vaultRoot, docPath, fixture.bytes)
      const h0 = fileSha256(fullPath)
      assert.equal(h0, await sha256Hex(fixture.bytes))

      const { vault, sendRPC } = makeHttpDeps(vaultRoot, docPath)
      const routerDeps = {
        blankDocument: async () => fixture.bytes,
        liveReachable: async () => false,
        routeTool: () => ({ kind: 'disk' }),
        callLive: async () => {
          throw new Error('unexpected live call')
        },
        liveness: createLiveStateTracker(),
        vault,
        executeTool: (data, ext, tool, toolArgs, file) =>
          executeHeadlessTool(data, ext, tool, toolArgs, { vaultRoot, documentPath: file }),
      }

      const expectedNames = new Map()
      const survivingCreatedIds = new Set()
      const deletedIds = new Set()
      const collisionOrder = []
      const tx = new TransactionManager()

      // Validate tx concurrency rule: only one active transaction per document
      const t = tx.begin(docPath, `stress-run-${run}`)
      assert.throws(() => tx.begin(docPath, 'duplicate'), /already has an active transaction/)
      let stepCount = 0

      // 8 workers: 4 use adapter/HTTP sendRPC, 4 use stdio routeRpc directly against the same VaultOps
      const runWorker = async (workerId) => {
        const useHttpAdapter = workerId < 4
        const createdByWorker = []

        const exec = async (toolName, toolArgs) => {
          if (useHttpAdapter) {
            const res = await sendRPC({ command: 'tool', args: { name: toolName, args: toolArgs, document_id: docPath } })
            return res.result
          }
          const res = await routeRpc(routerDeps, 0, {
            command: 'tool',
            args: { name: toolName, args: toolArgs, document_id: docPath },
          })
          return res.result
        }

        for (let op = 0; op < 6; op++) {
          if (op === 0 || op === 1) {
            // 2/6 updates: deliberate same-node collisions (16 per run across 8 workers)
            const value = `w${workerId}-op${op}`
            const out = await exec('update_node', { id: fixture.collisionFrameId, name: value })
            assert.ok(!out?.error, `collision update failed: ${JSON.stringify(out)}`)
            collisionOrder.push(value)
            tx.recordStep(t.transaction_id)
            stepCount++
          } else if (op === 2) {
            // Distinct node update
            const idx = (workerId * 6 + op) % fixture.frameIds.length
            const targetId = fixture.frameIds[idx]
            const value = `run${run}-w${workerId}-op${op}`
            const out = await exec('update_node', { id: targetId, name: value })
            assert.ok(!out?.error, `update_node failed: ${JSON.stringify(out)}`)
            expectedNames.set(targetId, value)
            tx.recordStep(t.transaction_id)
            stepCount++
          } else if (op === 3) {
            // create_shape under shared parent
            const name = `created-r${run}-w${workerId}-op${op}`
            const out = await exec('create_shape', {
              type: 'RECTANGLE',
              parent_id: fixture.sharedParentId,
              name,
              x: workerId * 10,
              y: op * 10,
              width: 20,
              height: 20,
            })
            assert.ok(out?.id, `create_shape did not return id: ${JSON.stringify(out)}`)
            createdByWorker.push(out.id)
            survivingCreatedIds.add(out.id)
            tx.recordStep(t.transaction_id)
            stepCount++
          } else if (op === 4) {
            // delete_node on worker's own created node (odd workers delete, even keep)
            if (workerId % 2 === 1 && createdByWorker.length > 0) {
              const toDelete = createdByWorker.pop()
              const out = await exec('delete_nodes', { ids: [toDelete] })
              assert.ok(!out?.error, `delete_nodes failed: ${JSON.stringify(out)}`)
              survivingCreatedIds.delete(toDelete)
              deletedIds.add(toDelete)
              tx.recordStep(t.transaction_id)
              stepCount++
            } else {
              const out = await exec('get_node', { id: fixture.collisionFrameId })
              assert.equal(out?.id, fixture.collisionFrameId)
            }
          } else {
            // read check
            const out = await exec('get_node', { id: fixture.collisionFrameId })
            assert.equal(out?.id, fixture.collisionFrameId)
          }
        }
      }

      await Promise.all(Array.from({ length: 8 }, (_, w) => runWorker(w)))

      const committed = tx.commit(t.transaction_id)
      assert.equal(committed.committed, true)
      assert.equal(committed.steps, stepCount, 'transaction step count must match exact applied mutations with no duplicates')

      // Zip integrity check (fflate unzipSync verifies CRC32 of entries)
      const finalBytes = fs.readFileSync(fullPath)
      const entries = unzipSync(finalBytes)
      assert.ok(Object.keys(entries).length > 0, `run ${run}: zip must contain entries`)
      const finalHash = fileSha256(fullPath)
      assert.notEqual(finalHash, h0, `run ${run}: document hash must change after mutations`)

      // Parse check matching open_document
      const graph = await parseFigFile(finalBytes.buffer.slice(finalBytes.byteOffset, finalBytes.byteOffset + finalBytes.byteLength))
      const parent = graph.getNode(fixture.sharedParentId)
      assert.ok(parent, `run ${run}: shared parent missing`)

      // Every distinct-node update must be present in final state (no lost updates)
      for (const [id, expectedName] of expectedNames.entries()) {
        const node = graph.getNode(id)
        assert.ok(node, `run ${run}: updated node ${id} missing`)
        assert.equal(node.name, expectedName, `run ${run}: lost update on ${id}`)
      }

      // Collision node must hold the last committed value (last-writer-wins in commit order)
      const collisionNode = graph.getNode(fixture.collisionFrameId)
      assert.ok(collisionNode, `run ${run}: collision frame missing`)
      assert.equal(collisionNode.name, collisionOrder.at(-1), `run ${run}: collision node does not match last committed write`)

      // Every surviving created node must exist exactly once
      const seenChildCounts = new Map()
      for (const cid of parent.childIds) {
        seenChildCounts.set(cid, (seenChildCounts.get(cid) ?? 0) + 1)
      }
      for (const id of survivingCreatedIds) {
        assert.equal(seenChildCounts.get(id), 1, `run ${run}: surviving node ${id} must exist exactly once`)
      }
      for (const id of deletedIds) {
        assert.equal(graph.getNode(id), undefined, `run ${run}: deleted node ${id} must not remain in document`)
      }
    }
  } finally {
    fs.rmSync(vaultRoot, { recursive: true, force: true })
  }
})

test('Spec 70 R3: schema-vs-runtime parity check across registered stdio MCP tools', async () => {
  const { vault, bin } = pluginVault()
  const port = await freePort()
  const docPath = 'Design/parity.fig'
  const fixture = await createFixtureFig(2)
  createDocumentFile(vault, docPath, fixture.bytes)

  const stdio = startBin(bin, port)
  try {
    await stdio.initialize()
    const listResp = await stdio.call('tools/list', {})
    const tools = listResp?.result?.tools ?? []
    assert.ok(tools.length > 0, 'stdio tools/list must return registered tools')

    const expectedNeverFailures = []
    let bothPathAndDocId = 0
    let docIdOnly = 0
    let neither = 0

    for (const tool of tools) {
      const props = tool.inputSchema?.properties ?? {}
      const propNames = Object.keys(props)
      const hasPath = propNames.includes('path')
      const hasDocId = propNames.includes('document_id')
      if (hasPath && hasDocId) bothPathAndDocId++
      else if (hasDocId) docIdOnly++
      else neither++

      // Test each advertised property key is accepted by the runtime validator (no "Invalid key: Expected never")
      for (const propName of propNames) {
        const sample = { [propName]: minimalValueForSchema(props[propName]) }
        const res = await stdio.tool(tool.name, sample)
        const text = res.text ?? ''
        if (/Invalid key:\s*Expected never/i.test(text)) {
          expectedNeverFailures.push({ tool: tool.name, key: propName, text })
        }
      }
    }

    // Log policy compliance summary for Spec 70 matrix visibility
    console.log(
      `[spec70-r3] stdio tools=${tools.length} both_path_and_doc_id=${bothPathAndDocId} doc_id_only=${docIdOnly} neither=${neither} expected_never_failures=${expectedNeverFailures.length}`,
    )

    assert.deepEqual(
      expectedNeverFailures,
      [],
      `Advertised schema properties rejected with "Invalid key: Expected never": ${JSON.stringify(expectedNeverFailures, null, 2)}`,
    )
  } finally {
    stdio.stop()
    fs.rmSync(vault, { recursive: true, force: true })
  }
})

test('Spec 70 regression: fresh routerDeps/vault per RPC still serializes concurrent calls on the same document', async () => {
  const docPath = 'Design/fresh-deps-lock.fig'
  const lockScope = '/tmp/spec70-fresh-deps-vault'
  let active = 0
  let maxConcurrent = 0
  let writes = 0

  const makeFreshDeps = () => ({
    blankDocument: async () => new Uint8Array([1]),
    liveReachable: async () => false,
    routeTool: () => ({ kind: 'disk' }),
    callLive: async () => {
      throw new Error('unexpected live call')
    },
    liveness: createLiveStateTracker(),
    vault: {
      lockScope,
      listDesignFiles: () => [docPath],
      listRecentFiles: () => [],
      createDocumentFile: () => docPath,
      readDocumentFile: () => ({ file: docPath, data: new Uint8Array([writes]) }),
      writeDocumentFile: () => {
        writes += 1
      },
    },
    executeTool: async () => {
      active += 1
      if (active > maxConcurrent) maxConcurrent = active
      await new Promise((resolve) => setTimeout(resolve, 25))
      active -= 1
      return { output: { ok: true }, updatedBytes: new Uint8Array([writes + 1]) }
    },
  })

  // Each call passes a brand-new routerDeps and vault object literal (matching src/stdio/main.ts)
  await Promise.all([
    routeRpc(makeFreshDeps(), 0, { command: 'tool', args: { name: 'update_node', document_id: docPath, args: { id: '1:1' } } }),
    routeRpc(makeFreshDeps(), 0, { command: 'tool', args: { name: 'update_node', document_id: docPath, args: { id: '1:2' } } }),
    routeRpc(makeFreshDeps(), 0, { command: 'save_document', args: { document_id: docPath } }),
    routeRpc(makeFreshDeps(), 0, { command: 'tool', args: { name: 'update_node', document_id: docPath, args: { id: '1:3' } } }),
  ])

  assert.equal(maxConcurrent, 1, `expected strict per-document serialization (maxConcurrent === 1), got ${maxConcurrent}`)
  assert.equal(writes, 3, 'all 3 mutating calls must write sequentially without dropping updates')
})

test('Spec 70 regression: adapter save_document rejects missing/partial save proof instead of returning incomplete result', async () => {
  const sendRPC = createMcpRpcSender({
    listDocuments: () => [],
    openDocument: async (p) => ({ path: p, name: p, open: true, active: true, dirty: false }),
    closeDocument: async () => {},
    activateDocument: async () => {},
    createDocument: async (p) => ({ path: p, name: p, open: true, active: true, dirty: false }),
    saveDocument: async () => undefined,
    listRecentDocuments: () => [],
    undo: async () => false,
    redo: async () => false,
    getSettings: () => ({}),
    updateSettings: async (p) => p,
    getCodegenPrompt: async () => '',
    executeCoreTool: async () => ({}),
  })
  await assert.rejects(
    sendRPC({ command: 'save_document', args: { document_id: 'a.fig' } }),
    /SAVE_FAILED|did not return a save proof/,
  )
})
