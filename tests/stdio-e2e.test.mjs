// The stdio MCP end to end (spec 34, 0.5.2 gate): spawns the built bin/openpencil-mcp.mjs over stdin/stdout, in a
// plugin-shaped vault with no Design/ folder. Creates a document, adds a TEXT shape, reads the page tree, saves, lists
// the vault's documents, then opens the saved file in a second process to prove the shape was written to disk.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

test('create, edit, save and list a .fig through the spawned stdio bin, anywhere in the vault', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const port = await freePort()
  const docPath = 'Notes/flow.fig' // not under Design/: the bin must accept any folder in the vault
  const s = startBin(bin, port)
  try {
    const init = await s.initialize()
    assert.equal(init.result.serverInfo.name, 'openpencil')

    const created = await s.tool('create_document', { path: docPath })
    assert.equal(created.isError, false, created.text)
    const file = path.join(vault, docPath)
    assert.ok(fs.existsSync(file), 'create_document writes the file under the vault root')

    const shape = await s.tool('create_shape', { document_id: docPath, type: 'TEXT', name: 'Hello', x: 0, y: 0, width: 400, height: 60 })
    assert.equal(shape.isError, false, shape.text)

    const tree = await s.tool('get_page_tree', { document_id: docPath })
    assert.equal(tree.isError, false, tree.text)
    assert.match(tree.text, /"type": "TEXT"/, 'the page tree has the TEXT shape')

    const saved = await s.tool('save_document', { path: docPath })
    assert.equal(saved.isError, false, saved.text)
    assert.ok(fs.statSync(file).size > 0, 'save_document leaves a non-empty file on disk')

    const listed = await s.tool('list_documents', {})
    assert.equal(listed.isError, false, listed.text)
    assert.match(listed.text, /flow\.fig/, 'list_documents lists the document')
  } finally {
    s.stop()
  }

  // A second process opens the saved file: the TEXT shape must come back from disk, not from memory.
  const again = startBin(bin, port)
  try {
    await again.initialize()
    // Obsidian is closed here, so no tab can open: open_document must say so, not report success.
    const opened = await again.tool('open_document', { path: docPath })
    assert.equal(opened.isError, true)
    assert.match(opened.text, /Obsidian is not running, so no tab was opened/)
    const tree = await again.tool('get_page_tree', { document_id: docPath })
    assert.match(tree.text, /"name": "Hello"/, 'the reopened file still has the TEXT shape')
  } finally {
    again.stop()
  }
})

test('calls sent before the previous reply still run in order: a create, then a shape and a tree on the new file', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const port = await freePort()
  const docPath = 'Pipelined/p.fig'
  const s = startBin(bin, port)
  try {
    await s.initialize()
    const [created, shape, tree] = await Promise.all([
      s.tool('create_document', { path: docPath }),
      s.tool('create_shape', { document_id: docPath, type: 'TEXT', name: 'Hi', x: 0, y: 0, width: 100, height: 20 }),
      s.tool('get_page_tree', { document_id: docPath }),
    ])
    assert.equal(created.isError, false, created.text)
    assert.equal(shape.isError, false, shape.text)
    assert.equal(tree.isError, false, tree.text)
    assert.match(tree.text, /"TEXT"/)
    assert.ok(fs.statSync(path.join(vault, docPath)).size > 0)
  } finally {
    s.stop()
  }
})
