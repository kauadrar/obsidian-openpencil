import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneGraph } from '@open-pencil/scene-graph'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { readPublishedLibraryRevision } from '@open-pencil/core/library'
import { executeComponentMcpCommand } from '../src/editor/components/mcp/handle.ts'

async function makeLibraryFile(builder) {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  builder(graph, page)
  const figma = new FigmaAPI(graph)
  return { graph, page, figma }
}

test('publish_library dry_run leaves graph unchanged, apply writes revision and chains previousRevisionId, key survives rename', async () => {
  const { graph, page, figma } = await makeLibraryFile((g, p) => {
    const btn = g.createNode('COMPONENT', p.id, { name: 'Button', width: 100, height: 40 })
    g.createNode('TEXT', btn.id, { name: 'Label', text: 'Click me', width: 80, height: 20 })
  })

  // Dry run
  const dry = await executeComponentMcpCommand(graph, figma, 'publish_library', {
    name: 'Design System',
    library_id: 'ds-main',
  })
  assert.equal(dry.mutates, false)
  assert.equal(dry.output.applied, false)
  assert.equal(dry.output.assetCount, 1)
  assert.ok(dry.output.planToken)
  assert.equal(await readPublishedLibraryRevision(graph), null)

  // Apply v1
  const pub1 = await executeComponentMcpCommand(graph, figma, 'publish_library', {
    name: 'Design System',
    library_id: 'ds-main',
    dry_run: false,
    plan_token: dry.output.planToken,
  })
  assert.equal(pub1.mutates, true)
  assert.equal(pub1.output.applied, true)
  assert.equal(pub1.output.previousRevisionId, null)
  const key1 = pub1.output.assets[0].key
  assert.ok(key1)

  // Rename component and re-publish v2 -> key stays identical, previousRevisionId links to v1
  const btn = [...graph.getAllNodes()].find((n) => n.type === 'COMPONENT')
  graph.updateNode(btn.id, { name: 'Primary Button' })

  const pub2 = await executeComponentMcpCommand(graph, figma, 'publish_library', {
    name: 'Design System',
    library_id: 'ds-main',
    dry_run: false,
  })
  assert.equal(pub2.output.previousRevisionId, pub1.output.revisionId)
  assert.equal(pub2.output.assets[0].key, key1)
  assert.equal(pub2.output.assets[0].name, 'Primary Button')

  // Round-trip through .fig bytes and confirm readPublishedLibraryRevision sees v2
  const bytes = await exportFigFile(graph, { documentName: 'design-system' })
  const reloaded = await parseFigFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  const rev = await readPublishedLibraryRevision(reloaded)
  assert.equal(rev?.manifest.revisionId, pub2.output.revisionId)
  assert.equal(rev?.manifest.assets.length, 1)
})

test('enable_library, list_libraries, disable, missing file, and sync_library lifecycle', async () => {
  const files = new Map()
  const readLibraryFile = async (path) => {
    const entry = files.get(path)
    return entry ? { data: entry, source: 'file' } : null
  }

  // Create and publish library v1
  const lib = await makeLibraryFile((g, p) => {
    const card = g.createNode('COMPONENT', p.id, { name: 'Card', width: 200, height: 120 })
    g.createNode('TEXT', card.id, { name: 'Title', text: 'Card Title', width: 160, height: 24 })
  })
  const pub1 = await executeComponentMcpCommand(lib.graph, lib.figma, 'publish_library', {
    name: 'UI Kit',
    library_id: 'ui-kit',
    dry_run: false,
  })
  files.set('design-system.fig', await exportFigFile(lib.graph, { documentName: 'design-system' }))

  // Consumer enables library
  const consumer = new SceneGraph()
  const consumerFigma = new FigmaAPI(consumer)
  const enabled = await executeComponentMcpCommand(
    consumer,
    consumerFigma,
    'enable_library',
    { library_path: 'design-system.fig' },
    { readLibraryFile },
  )
  assert.equal(enabled.output.libraryId, 'ui-kit')
  assert.equal(enabled.output.enabled, true)
  assert.equal(enabled.output.source, 'file')

  // list_libraries returns real data with status ok
  const listed = await executeComponentMcpCommand(
    consumer,
    consumerFigma,
    'list_libraries',
    {},
    { readLibraryFile },
  )
  assert.equal(listed.output.count, 1)
  assert.equal(listed.output.libraries[0].status, 'ok')
  assert.equal(listed.output.libraries[0].libraryId, 'ui-kit')
  assert.equal(listed.output.libraries[0].latestRevisionId, pub1.output.revisionId)

  // Publish v2 and run sync_library dry_run then apply
  const cardNode = [...lib.graph.getAllNodes()].find((n) => n.type === 'COMPONENT')
  lib.graph.updateNode(cardNode.id, { name: 'Card v2' })
  const pub2 = await executeComponentMcpCommand(lib.graph, lib.figma, 'publish_library', {
    name: 'UI Kit',
    library_id: 'ui-kit',
    dry_run: false,
  })
  files.set('design-system.fig', await exportFigFile(lib.graph, { documentName: 'design-system' }))

  const syncDry = await executeComponentMcpCommand(
    consumer,
    consumerFigma,
    'sync_library',
    { library_id: 'ui-kit' },
    { readLibraryFile },
  )
  assert.equal(syncDry.mutates, false)
  assert.equal(syncDry.output.applied, false)
  assert.equal(syncDry.output.toRevisionId, pub2.output.revisionId)
  assert.ok(syncDry.output.planToken)

  // Pin to v1 -> sync without revision_id skips moving forward
  await executeComponentMcpCommand(
    consumer,
    consumerFigma,
    'enable_library',
    { library_path: 'design-system.fig', revision_id: pub2.output.revisionId },
    { readLibraryFile },
  )
  const syncPinned = await executeComponentMcpCommand(
    consumer,
    consumerFigma,
    'sync_library',
    { library_id: 'ui-kit' },
    { readLibraryFile },
  )
  assert.equal(syncPinned.output.skippedPinned, true)

  // Disable library -> insert_library_component throws LIBRARY_NOT_ENABLED
  const disabled = await executeComponentMcpCommand(
    consumer,
    consumerFigma,
    'enable_library',
    { library_path: 'design-system.fig', enabled: false },
    { readLibraryFile },
  )
  assert.equal(disabled.output.enabled, false)
  await assert.rejects(
    () =>
      executeComponentMcpCommand(
        consumer,
        consumerFigma,
        'insert_library_component',
        { library_id: 'ui-kit', asset_key: pub1.output.assets[0].key },
        { readLibraryFile },
      ),
    /LIBRARY_NOT_ENABLED/,
  )

  // Delete library file -> list_libraries shows status: "missing"
  files.delete('design-system.fig')
  const listedMissing = await executeComponentMcpCommand(
    consumer,
    consumerFigma,
    'list_libraries',
    {},
    { readLibraryFile },
  )
  assert.equal(listedMissing.output.libraries[0].status, 'missing')
})

// --- Spec 67 P1-A1 to P1-A9 ---

test('P1-A1 & P1-A2: deterministic libraryId and dry-run -> apply succeeds without PLAN_STALE', async () => {
  const { graph, page, figma } = await makeLibraryFile((g, p) => {
    g.createNode('COMPONENT', p.id, { name: 'Button', width: 100, height: 40 })
  })
  const ctx = { documentPath: 'Design/System.fig', documentName: 'System' }

  const dry1 = await executeComponentMcpCommand(graph, figma, 'publish_library', {}, ctx)
  const dry2 = await executeComponentMcpCommand(graph, figma, 'publish_library', {}, ctx)
  assert.equal(dry1.output.libraryId, dry2.output.libraryId)
  assert.equal(dry1.output.planToken, dry2.output.planToken)
  assert.match(dry1.output.libraryId, /^lib-[0-9a-f]+$/)

  const applied = await executeComponentMcpCommand(
    graph,
    figma,
    'publish_library',
    { dry_run: false, plan_token: dry1.output.planToken },
    ctx,
  )
  assert.equal(applied.output.applied, true)
  assert.equal(applied.output.libraryId, dry1.output.libraryId)
  assert.equal(applied.output.assetCount, dry1.output.assetCount)
})

test('P1-A3: 2 COMPONENT_SETs + 2 standalone COMPONENTs across 2 pages match exactly between dry run and apply', async () => {
  const { graph, page, figma } = await makeLibraryFile((g, p) => {
    const p2 = g.addPage('Icons')
    const f = new FigmaAPI(g)
    const s1a = g.createNode('COMPONENT', p.id, { name: 'State=A', width: 80, height: 32 })
    const s1b = g.createNode('COMPONENT', p.id, { name: 'State=B', width: 80, height: 32 })
    f.combineAsVariants([f.getNodeById(s1a.id), f.getNodeById(s1b.id)], f.getNodeById(p.id)).name = 'Button'

    const s2a = g.createNode('COMPONENT', p.id, { name: 'State=On', width: 40, height: 24 })
    const s2b = g.createNode('COMPONENT', p.id, { name: 'State=Off', width: 40, height: 24 })
    f.combineAsVariants([f.getNodeById(s2a.id), f.getNodeById(s2b.id)], f.getNodeById(p.id)).name = 'Toggle'

    g.createNode('COMPONENT', p.id, { name: 'Badge', width: 60, height: 20 })
    g.createNode('COMPONENT', p2.id, { name: 'IconStar', width: 24, height: 24 })
  })
  const ctx = { documentPath: 'ui/kit.fig' }

  const dry = await executeComponentMcpCommand(graph, figma, 'publish_library', {}, ctx)
  assert.equal(dry.output.assetCount, 4)

  const applied = await executeComponentMcpCommand(
    graph,
    figma,
    'publish_library',
    { dry_run: false, plan_token: dry.output.planToken },
    ctx,
  )
  assert.equal(applied.output.assetCount, 4)
  assert.deepEqual(
    applied.output.assets.map((a) => a.key),
    dry.output.assets.map((a) => a.key),
  )
})

test('P1-A4: 0 eligible nodes returns assetCount 0 on dry run and LIBRARY_NO_ASSETS on apply', async () => {
  const { graph, page, figma } = await makeLibraryFile((g, p) => {
    g.createNode('FRAME', p.id, { name: 'NotAComponent', width: 100, height: 100 })
  })
  const rootBefore = JSON.stringify(graph.getNode(graph.rootId)?.pluginData ?? [])

  const dry = await executeComponentMcpCommand(graph, figma, 'publish_library', {}, { documentPath: 'empty.fig' })
  assert.equal(dry.output.assetCount, 0)
  assert.equal(dry.output.applied, false)

  await assert.rejects(
    () =>
      executeComponentMcpCommand(
        graph,
        figma,
        'publish_library',
        { dry_run: false, plan_token: dry.output.planToken },
        { documentPath: 'empty.fig' },
      ),
    /LIBRARY_NO_ASSETS/,
  )
  assert.equal(JSON.stringify(graph.getNode(graph.rootId)?.pluginData ?? []), rootBefore)
})

test('P1-A5: different doc paths produce different deterministic lib-<hex> IDs', async () => {
  const make = () =>
    makeLibraryFile((g, p) => {
      g.createNode('COMPONENT', p.id, { name: 'Card', width: 100, height: 100 })
    })
  const a = await make()
  const b = await make()
  const dryA = await executeComponentMcpCommand(a.graph, a.figma, 'publish_library', {}, { documentPath: 'A.fig' })
  const dryB = await executeComponentMcpCommand(b.graph, b.figma, 'publish_library', {}, { documentPath: 'B.fig' })
  assert.match(dryA.output.libraryId, /^lib-[0-9a-f]+$/)
  assert.match(dryB.output.libraryId, /^lib-[0-9a-f]+$/)
  assert.notEqual(dryA.output.libraryId, dryB.output.libraryId)
})

test('P1-A6: renaming document after first publish keeps stored libraryId and chains previousRevisionId', async () => {
  const { graph, page, figma } = await makeLibraryFile((g, p) => {
    g.createNode('COMPONENT', p.id, { name: 'Chip', width: 64, height: 24 })
  })
  const pub1 = await executeComponentMcpCommand(
    graph,
    figma,
    'publish_library',
    { dry_run: false },
    { documentPath: 'old-name.fig', documentName: 'old-name' },
  )
  const pub2 = await executeComponentMcpCommand(
    graph,
    figma,
    'publish_library',
    { dry_run: false },
    { documentPath: 'new-name.fig', documentName: 'new-name' },
  )
  assert.equal(pub2.output.libraryId, pub1.output.libraryId)
  assert.equal(pub2.output.previousRevisionId, pub1.output.revisionId)
})

test('P1-A7: adding a COMPONENT_SET after dry run causes apply to fail with PLAN_STALE and leaves doc unchanged', async () => {
  const { graph, page, figma } = await makeLibraryFile((g, p) => {
    g.createNode('COMPONENT', p.id, { name: 'Button', width: 100, height: 40 })
  })
  const dry = await executeComponentMcpCommand(graph, figma, 'publish_library', {}, { documentPath: 'stale.fig' })
  const c1 = graph.createNode('COMPONENT', page.id, { name: 'State=A', width: 50, height: 20 })
  const c2 = graph.createNode('COMPONENT', page.id, { name: 'State=B', width: 50, height: 20 })
  figma.combineAsVariants([figma.getNodeById(c1.id), figma.getNodeById(c2.id)], figma.getNodeById(page.id))

  const rootBefore = JSON.stringify(graph.getNode(graph.rootId)?.pluginData ?? [])
  const countBefore = graph.getAllNodes().length

  await assert.rejects(
    () =>
      executeComponentMcpCommand(
        graph,
        figma,
        'publish_library',
        { dry_run: false, plan_token: dry.output.planToken },
        { documentPath: 'stale.fig' },
      ),
    /PLAN_STALE/,
  )
  assert.equal(JSON.stringify(graph.getNode(graph.rootId)?.pluginData ?? []), rootBefore)
  assert.equal(graph.getAllNodes().length, countBefore)
})

test('P1-A8 & P1-A9: explicit library_id is preserved and unknown asset_ids throws LIBRARY_ASSET_MISSING', async () => {
  const { graph, page, figma } = await makeLibraryFile((g, p) => {
    g.createNode('COMPONENT', p.id, { name: 'Button', width: 100, height: 40 })
  })
  const dry = await executeComponentMcpCommand(graph, figma, 'publish_library', { library_id: 'ui-kit' })
  assert.equal(dry.output.libraryId, 'ui-kit')
  const applied = await executeComponentMcpCommand(graph, figma, 'publish_library', {
    library_id: 'ui-kit',
    dry_run: false,
    plan_token: dry.output.planToken,
  })
  assert.equal(applied.output.libraryId, 'ui-kit')

  await assert.rejects(
    () => executeComponentMcpCommand(graph, figma, 'publish_library', { asset_ids: ['does-not-exist'] }),
    /LIBRARY_ASSET_MISSING/,
  )
})
