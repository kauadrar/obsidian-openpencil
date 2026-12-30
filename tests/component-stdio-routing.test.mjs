import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as v from 'valibot'
import { SceneGraph } from '@open-pencil/scene-graph'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import { routeRpc } from '../src/stdio/router.ts'
import { routeTool } from '../src/stdio/route.ts'
import { executeHeadlessTool } from '../src/stdio/headless.ts'
import { createDocumentFile, listDesignFiles, listRecentDesignFiles, readDocumentFile, writeDocumentFile } from '../src/stdio/vault-files.ts'
import { COMPONENT_MCP_TOOLS, ENHANCED_CORE_COMPONENT_TOOLS } from '../src/editor/components/mcp/tools.ts'

test('stdio routeRpc handles Spec 61 component & cross-file library tools on disk', async () => {
  const vaultRoot = mkdtempSync(join(tmpdir(), 'openpencil-spec61-'))
  try {
    const libGraph = new SceneGraph()
    const libPage = libGraph.getPages()[0]
    libGraph.createNode('COMPONENT', libPage.id, { name: 'Avatar', width: 48, height: 48 })
    writeFileSync(join(vaultRoot, 'design-system.fig'), await exportFigFile(libGraph, { documentName: 'design-system' }))

    const appGraph = new SceneGraph()
    const appPage = appGraph.getPages()[0]
    appGraph.updateNode(appPage.id, { name: 'Components' })
    appGraph.createNode('COMPONENT', appPage.id, { name: 'Header', width: 320, height: 64 })
    writeFileSync(join(vaultRoot, 'app.fig'), await exportFigFile(appGraph, { documentName: 'app' }))

    const deps = {
      liveReachable: async () => false,
      routeTool,
      callLive: async () => {
        throw new Error('should not call live')
      },
      vault: {
        listDesignFiles: () => listDesignFiles(vaultRoot),
        listRecentFiles: () => listRecentDesignFiles(vaultRoot),
        createDocumentFile: (name, bytes) => createDocumentFile(vaultRoot, name, bytes),
        readDocumentFile: (name) => readDocumentFile(vaultRoot, name),
        writeDocumentFile: (file, data) => writeDocumentFile(vaultRoot, file, data),
      },
      executeTool: (data, ext, tool, args, documentPath) =>
        executeHeadlessTool(data, ext, tool, args, { vaultRoot, documentPath }),
      blankDocument: async () => exportFigFile(new SceneGraph(), { documentName: 'blank' }),
    }

    const pub = await routeRpc(deps, 0, {
      command: 'tool',
      args: { name: 'publish_library', document_id: 'design-system.fig', args: { name: 'DS', dry_run: false } },
    })
    assert.equal(pub.ok, true)
    assert.equal(pub.result.assetCount, 1)

    const en = await routeRpc(deps, 0, {
      command: 'tool',
      args: { name: 'enable_library', document_id: 'app.fig', args: { library_path: 'design-system.fig' } },
    })
    assert.equal(en.ok, true)
    assert.equal(en.result.enabled, true)

    const listed = await routeRpc(deps, 0, {
      command: 'tool',
      args: { name: 'list_components', document_id: 'app.fig', args: { page: 'components' } },
    })
    assert.equal(listed.ok, true)
    assert.equal(listed.result.count, 1)
    assert.equal(listed.result.components[0].page, 'Components')

    // Sequential headless calls preserve replaced-ID tracking per normalized file path (BUG-1).
    const convGraph = new SceneGraph()
    const convPage = convGraph.getPages()[0]
    const f1 = convGraph.createNode('FRAME', convPage.id, { name: 'Chip A', width: 80, height: 32 })
    const f2 = convGraph.createNode('FRAME', convPage.id, { name: 'Chip B', width: 80, height: 32 })
    writeFileSync(join(vaultRoot, 'convert.fig'), await exportFigFile(convGraph, { documentName: 'convert' }))

    const conv = await routeRpc(deps, 0, {
      command: 'tool',
      args: { name: 'convert_to_components', document_id: 'convert.fig', args: { ids: [f1.id, f2.id] } },
    })
    assert.equal(conv.ok, true)
    const newId1 = conv.result.replacedIds[f1.id]
    assert.ok(newId1)

    await assert.rejects(
      () =>
        routeRpc(deps, 0, {
          command: 'tool',
          args: { name: 'combine_as_variants', document_id: 'convert.fig', args: { ids: [f1.id, f2.id] } },
        }),
      new RegExp(`NODE_ID_REPLACED:.*${f1.id}.*${newId1}`),
    )
  } finally {
    rmSync(vaultRoot, { recursive: true, force: true })
  }
})

// --- Spec 67 P2-A1, P2-A2, P2-A6 ---

test('P2-A1, P2-A2, P2-A6: combine_as_variants schema owns name in COMPONENT_MCP_TOOLS for both HTTP and stdio', async () => {
  const entry = COMPONENT_MCP_TOOLS.find((t) => t.name === 'combine_as_variants')
  assert.ok(entry, 'combine_as_variants must be in COMPONENT_MCP_TOOLS')
  assert.ok(ENHANCED_CORE_COMPONENT_TOOLS.includes('combine_as_variants'))
  assert.equal(
    entry.description,
    'Combine two or more COMPONENT nodes that share a parent into one COMPONENT_SET. Optional name sets the COMPONENT_SET name.',
  )

  const jsonSchema = toolStandardJSONSchema(entry.schema)['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
  assert.equal(jsonSchema.properties.name.type, 'string')
  assert.equal(jsonSchema.properties.name.maxLength, 100)

  // Verify both HTTP (src/editor/index.ts) and stdio (src/stdio/main.ts) disable core copy and register COMPONENT_MCP_TOOLS.
  const editorSrc = readFileSync(new URL('../src/editor/index.ts', import.meta.url), 'utf8')
  const stdioSrc = readFileSync(new URL('../src/stdio/main.ts', import.meta.url), 'utf8')
  assert.ok(editorSrc.includes('ENHANCED_CORE_COMPONENT_TOOLS'))
  assert.ok(editorSrc.includes('registerComponentMcpTools('))
  assert.ok(stdioSrc.includes('ENHANCED_CORE_COMPONENT_TOOLS'))
  assert.ok(stdioSrc.includes('registerComponentMcpTools('))

  // Runtime validation + stdio routing roundtrip (P2-A2) and headless execution (P2-A1).
  const parsed = v.safeParse(entry.schema, { ids: ['a', 'b'], name: 'Button' })
  assert.equal(parsed.success, true)

  const vaultRoot = mkdtempSync(join(tmpdir(), 'openpencil-spec67-p2-'))
  try {
    const graph = new SceneGraph()
    const page = graph.getPages()[0]
    const c1 = graph.createNode('COMPONENT', page.id, { name: 'Variant=Primary', width: 80, height: 32 })
    const c2 = graph.createNode('COMPONENT', page.id, { name: 'Variant=Secondary', width: 80, height: 32 })
    const figBytes = await exportFigFile(graph, { documentName: 'buttons' })
    writeFileSync(join(vaultRoot, 'buttons.fig'), figBytes)

    const deps = {
      liveReachable: async () => false,
      routeTool,
      callLive: async () => {
        throw new Error('should not call live')
      },
      vault: {
        listDesignFiles: () => listDesignFiles(vaultRoot),
        listRecentFiles: () => listRecentDesignFiles(vaultRoot),
        createDocumentFile: (name, bytes) => createDocumentFile(vaultRoot, name, bytes),
        readDocumentFile: (name) => readDocumentFile(vaultRoot, name),
        writeDocumentFile: (file, data) => writeDocumentFile(vaultRoot, file, data),
      },
      executeTool: (data, ext, tool, args, documentPath) =>
        executeHeadlessTool(data, ext, tool, args, { vaultRoot, documentPath }),
      blankDocument: async () => exportFigFile(new SceneGraph(), { documentName: 'blank' }),
    }

    const res = await routeRpc(deps, 0, {
      command: 'tool',
      args: { name: 'combine_as_variants', document_id: 'buttons.fig', args: { ids: [c1.id, c2.id], name: 'Button' } },
    })
    assert.equal(res.ok, true)
    assert.equal(res.result.name, 'Button')
    const savedBytes = readFileSync(join(vaultRoot, 'buttons.fig'))
    const reloaded = await parseFigFile(savedBytes.buffer.slice(savedBytes.byteOffset, savedBytes.byteOffset + savedBytes.byteLength))
    assert.equal(reloaded.getNode(res.result.id)?.name, 'Button')
  } finally {
    rmSync(vaultRoot, { recursive: true, force: true })
  }
})
