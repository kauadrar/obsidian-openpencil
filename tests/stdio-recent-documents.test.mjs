// list_recent_documents through the real tool layer (spec 37): the spawned bin answers, and its output matches the
// `files` schema the SDK declares for this tool (node_modules/@open-pencil/mcp, recentFilesResultSchema). Before the fix
// the bin returned `documents`, and the SDK failed with 'Invalid key: Expected "files"'. Needs `npm run build:stdio`.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import * as v from 'valibot'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

// The schema the SDK validates list_recent_documents output with.
const recentFilesResultSchema = v.object({
  files: v.array(v.object({ path: v.string(), name: v.string(), updated_at: v.string() })),
})

test('list_recent_documents returns the declared files shape, newest first, and drops hidden folders', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBin(bin, await freePort())
  try {
    await s.initialize()
    const empty = await s.tool('list_recent_documents', {})
    assert.equal(empty.isError, false, empty.text)
    assert.deepEqual(v.parse(recentFilesResultSchema, JSON.parse(empty.text)).files, [], 'an empty vault gives an empty list')

    // The .fig goes through create_document. The .pen is placed on disk: the core cannot write .pen files, and this test
    // only checks the list, which reads names and times.
    const made = await s.tool('create_document', { path: 'older.fig' })
    assert.equal(made.isError, false, made.text)
    fs.writeFileSync(path.join(vault, 'newer.pen'), '{}')
    // Set the times explicitly so the order does not depend on the clock.
    fs.utimesSync(path.join(vault, 'older.fig'), new Date('2026-01-01'), new Date('2026-01-01'))
    fs.utimesSync(path.join(vault, 'newer.pen'), new Date('2026-06-01'), new Date('2026-06-01'))
    fs.mkdirSync(path.join(vault, '.obsidian', 'hidden'), { recursive: true })
    fs.copyFileSync(path.join(vault, 'older.fig'), path.join(vault, '.obsidian', 'hidden', 'skip.fig'))

    const listed = await s.tool('list_recent_documents', {})
    assert.equal(listed.isError, false, listed.text)
    const { files } = v.parse(recentFilesResultSchema, JSON.parse(listed.text))
    assert.deepEqual(
      files.map((f) => f.path),
      ['newer.pen', 'older.fig'],
      'newest first, and nothing under .obsidian',
    )
    assert.equal(files[0].name, 'newer.pen')
    assert.equal(files[0].updated_at, new Date('2026-06-01').toISOString())
  } finally {
    s.stop()
  }
})

test('list_recent_documents lists at most 20 files', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBin(bin, await freePort())
  try {
    await s.initialize()
    const made = await s.tool('create_document', { path: 'seed.fig' })
    assert.equal(made.isError, false, made.text)
    for (let i = 0; i < 24; i++) fs.copyFileSync(path.join(vault, 'seed.fig'), path.join(vault, `copy-${i}.fig`))
    const listed = await s.tool('list_recent_documents', {})
    assert.equal(listed.isError, false, listed.text)
    assert.equal(v.parse(recentFilesResultSchema, JSON.parse(listed.text)).files.length, 20)
  } finally {
    s.stop()
  }
})
