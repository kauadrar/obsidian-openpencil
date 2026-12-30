import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SceneGraph } from '@open-pencil/scene-graph'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { routeRpc } from '../src/stdio/router.ts'
import { routeTool } from '../src/stdio/route.ts'
import { executeHeadlessTool } from '../src/stdio/headless.ts'
import { createDocumentFile, listDesignFiles, listRecentDesignFiles, readDocumentFile, writeDocumentFile } from '../src/stdio/vault-files.ts'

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
        writeDocumentFile,
      },
      executeTool: (data, ext, tool, args) => executeHeadlessTool(data, ext, tool, args, { vaultRoot }),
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
  } finally {
    rmSync(vaultRoot, { recursive: true, force: true })
  }
})
