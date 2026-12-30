// Spec 69 R2: every stdio writer that takes a path refuses `.obsidian/` and `.git/`. Exports also refuse links and
// paths outside the roots; design documents follow links.
// Through the spawned bin, with Obsidian closed (the disk route). Needs `npm run build:stdio` first.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'
import { makeTempDir } from './support/temp-dir.mjs'

let vault, outside, bin, frame

const at = (...parts) => path.join(vault, ...parts)
const json = (reply) => JSON.parse(reply.text)

before(async () => {
  const made = pluginVault()
  vault = fs.realpathSync(made.vault)
  outside = fs.realpathSync(makeTempDir('op-outside-'))
  fs.mkdirSync(at('.git'))
  bin = startBin(made.bin, await freePort())
  await bin.initialize()
  const created = await bin.tool('create_document', { path: 'screen.fig' })
  assert.equal(created.isError, false, created.text)
  const made1 = await bin.tool('create_shape', {
    document_id: 'screen.fig', type: 'FRAME', x: 0, y: 0, width: 40, height: 40, name: 'Home',
  })
  assert.equal(made1.isError, false, made1.text)
  frame = json(made1).id
})
after(() => bin?.stop())

/** The reply refused the write with `code`, and nothing under `.obsidian/` or `.git/` or outside changed. */
function refused(reply, code, ...absent) {
  assert.equal(reply.isError, true, reply.text)
  assert.equal(json(reply).code, code, reply.text)
  for (const file of absent) assert.equal(fs.existsSync(file), false, file)
}

const textTools = [
  ['export_svg', 'svg', () => ({})],
  ['get_jsx', 'jsx', () => ({ id: frame })],
]

for (const [name, ext, extra] of textTools) {
  const call = (target) => bin.tool(name, { document_id: 'screen.fig', path: target, ...extra() })

  test(`${name} writes an allowed path`, async () => {
    const reply = await call(`out/${name}.${ext}`)
    assert.equal(reply.isError, false, reply.text)
    const { written, byteLength } = json(reply)
    assert.equal(written, at('out', `${name}.${ext}`))
    assert.equal(fs.statSync(written).size, byteLength)
    // Writing again needs `overwrite`, and leaves no temp file behind.
    for (const target of [`out/${name}.${ext}`, written]) {
      fs.writeFileSync(written, 'keep')
      for (const overwrite of [undefined, false]) {
        refused(await bin.tool(name, { document_id: 'screen.fig', path: target, overwrite, ...extra() }), 'PATH_EXISTS')
      }
      assert.equal(fs.readFileSync(written, 'utf8'), 'keep')
      const replaced = await bin.tool(name, { document_id: 'screen.fig', path: target, overwrite: true, ...extra() })
      assert.equal(replaced.isError, false, replaced.text)
      assert.notEqual(fs.readFileSync(written, 'utf8'), 'keep')
    }
    // Without a path, `overwrite` changes nothing.
    assert.equal((await bin.tool(name, { document_id: 'screen.fig', overwrite: true, ...extra() })).isError, false)
    const listed = (await bin.call('tools/list', {})).result.tools.find((tool) => tool.name === name)
    assert.equal(listed.inputSchema.properties.overwrite.type, 'boolean')
    assert.deepEqual(fs.readdirSync(at('out')).filter((f) => f.includes('.tmp-')), [])
  })

  test(`${name} refuses .obsidian/ and .git/ in any case, relative or absolute`, async () => {
    for (const dir of ['.obsidian', '.git', '.Obsidian', '.GIT']) {
      refused(await call(`${dir}/y.${ext}`), 'PATH_OUTSIDE_EXPORT_ROOTS', at(dir, `y.${ext}`))
      refused(await call(at(dir, `z.${ext}`)), 'PATH_OUTSIDE_EXPORT_ROOTS', at(dir, `z.${ext}`))
    }
  })

  test(`${name} refuses a link and a path outside the roots`, async () => {
    fs.symlinkSync(at('.git'), at(`link-dir-${ext}`))
    fs.symlinkSync(path.join(outside, `leaf.${ext}`), at(`leaf.${ext}`))
    refused(await call(`link-dir-${ext}/y.${ext}`), 'PATH_SYMLINK_REJECTED', at('.git', `y.${ext}`))
    refused(await call(`leaf.${ext}`), 'PATH_SYMLINK_REJECTED', path.join(outside, `leaf.${ext}`))
    refused(await call(at(`leaf.${ext}`)), 'PATH_SYMLINK_REJECTED', path.join(outside, `leaf.${ext}`))
    refused(await call(path.join(outside, `a.${ext}`)), 'PATH_OUTSIDE_ALLOWED_ROOTS', path.join(outside, `a.${ext}`))
    refused(await call(`../a.${ext}`), 'PATH_TRAVERSAL', path.join(vault, '..', `a.${ext}`))
  })
}

/** A link at `vault/name` to `target`; returns a check that it is still the same link. */
function link(target, name) {
  fs.symlinkSync(target, at(name))
  return () => assert.equal(fs.readlinkSync(at(name)), target, name)
}

const edit = (document_id) => bin.tool('update_node', { document_id, id: frame, name: 'Changed' })

test('create_document and disk edits work through a linked folder inside the vault', async () => {
  fs.mkdirSync(at('shared'))
  const stillLinked = link(at('shared'), 'designs')
  const created = await bin.tool('create_document', { path: 'designs/new.fig' })
  assert.equal(created.isError, false, created.text)
  fs.copyFileSync(at('screen.fig'), at('shared', 'copy.fig'))
  const reply = await edit('designs/copy.fig')
  assert.equal(reply.isError, false, reply.text)
  assert.notDeepEqual(fs.readFileSync(at('shared', 'copy.fig')), fs.readFileSync(at('screen.fig')))
  stillLinked()
})

test('disk edits follow a linked folder or file that leads outside the vault', async () => {
  const folder = path.join(outside, 'team')
  fs.mkdirSync(folder)
  const inFolder = path.join(folder, 'a.fig')
  const leaf = path.join(outside, 'leaf.fig')
  fs.copyFileSync(at('screen.fig'), inFolder)
  fs.copyFileSync(at('screen.fig'), leaf)
  const folderLinked = link(folder, 'team')
  const leafLinked = link(leaf, 'leaf.fig')
  for (const [document, real] of [['team/a.fig', inFolder], ['leaf.fig', leaf]]) {
    const reply = await edit(document)
    assert.equal(reply.isError, false, reply.text)
    assert.notDeepEqual(fs.readFileSync(real), fs.readFileSync(at('screen.fig')), document)
  }
  folderLinked()
  leafLinked()
  assert.deepEqual(fs.readdirSync(folder), ['a.fig'])
})

test('create_document and disk edits refuse .obsidian/ and .git/, named or reached through a link', async () => {
  const hidden = at('.obsidian', 'hidden.fig')
  const inGit = at('.git', 'hidden.fig')
  fs.copyFileSync(at('screen.fig'), hidden)
  fs.copyFileSync(at('screen.fig'), inGit)
  link(at('.obsidian'), 'config')
  link(inGit, 'sneaky.fig')
  link(at('.git', 'dangling.fig'), 'later.fig')
  const bytes = fs.readFileSync(at('screen.fig'))
  for (const document of ['.obsidian/hidden.fig', '.GIT/hidden.fig', 'config/hidden.fig', 'sneaky.fig']) {
    refused(await edit(document), 'PATH_OUTSIDE_EXPORT_ROOTS')
  }
  for (const target of ['.obsidian/new.fig', '.GIT/new.fig', 'config/new.fig', 'later.fig']) {
    refused(await bin.tool('create_document', { path: target }), 'PATH_OUTSIDE_EXPORT_ROOTS', at(target), at('.git', 'dangling.fig'))
  }
  assert.deepEqual(fs.readFileSync(hidden), bytes)
  assert.deepEqual(fs.readFileSync(inGit), bytes)
})

test('verify_screens does not write its report through a link', async () => {
  fs.mkdirSync(at('artifacts'))
  const victim = path.join(outside, 'victim.json')
  fs.writeFileSync(victim, 'keep')
  fs.symlinkSync(victim, at('artifacts', 'verify-report.json'))
  const reply = await bin.tool('verify_screens', { document_id: 'screen.fig', ids: [frame], artifacts_dir: 'artifacts' })
  refused(reply, 'PATH_SYMLINK_REJECTED')
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep')
})

test('the export tools refuse the same folders', async () => {
  for (const dir of ['.obsidian', '.Git']) {
    const calls = [
      ['export_image', { path: `${dir}/a.png` }, at(dir, 'a.png')],
      ['export_pdf', { path: `${dir}/a.pdf` }, at(dir, 'a.pdf')],
      ['export_frames', { output_dir: `${dir}/frames` }, at(dir, 'frames')],
      ['verify_screens', { ids: [frame], artifacts_dir: `${dir}/report` }, at(dir, 'report')],
    ]
    for (const [name, args, target] of calls) {
      refused(await bin.tool(name, { document_id: 'screen.fig', ...args }), 'PATH_OUTSIDE_EXPORT_ROOTS', target)
    }
  }
})

test('disk edits work through a relative link to a sibling folder in the vault', async () => {
  fs.mkdirSync(at('Design'))
  fs.mkdirSync(at('realdir'))
  fs.copyFileSync(at('screen.fig'), at('realdir', 'inner.fig'))
  fs.symlinkSync('../realdir', at('Design', 'linkdir'))
  const reply = await bin.tool('create_page', { document_id: 'Design/linkdir/inner.fig', name: 'Added' })
  assert.equal(reply.isError, false, reply.text)
  assert.notDeepEqual(fs.readFileSync(at('realdir', 'inner.fig')), fs.readFileSync(at('screen.fig')))
  assert.equal(fs.lstatSync(at('Design', 'linkdir')).isSymbolicLink(), true)
  // Batch exports refuse a linked folder with the same code as the other export writers.
  const frames = await bin.tool('export_frames', { document_id: 'screen.fig', output_dir: 'Design/linkdir' })
  refused(frames, 'PATH_SYMLINK_REJECTED', at('realdir', 'Home.png'))
})

test('a --vault spelled through a link takes both spellings and still refuses paths outside', async () => {
  const alias = path.join(outside, 'vault-alias')
  fs.symlinkSync(vault, alias)
  const plugin = at('.obsidian', 'plugins', 'openpencil', 'bin', 'openpencil-mcp.mjs')
  const aliased = startBin(plugin, await freePort(), ['--vault', alias])
  try {
    await aliased.initialize()
    for (const [target, created] of [['aliased/a.fig', 'a.fig'], [path.join(alias, 'aliased', 'b.fig'), 'b.fig'], [at('aliased', 'c.fig'), 'c.fig']]) {
      const reply = await aliased.tool('create_document', { path: target })
      assert.equal(reply.isError, false, reply.text)
      assert.equal(fs.existsSync(at('aliased', created)), true, target)
    }
    for (const document_id of ['aliased/a.fig', path.join(alias, 'aliased', 'b.fig'), at('aliased', 'c.fig')]) {
      const reply = await aliased.tool('create_page', { document_id, name: 'Added' })
      assert.equal(reply.isError, false, reply.text)
    }
    const out = path.join(outside, 'screen.fig')
    fs.copyFileSync(at('screen.fig'), out)
    refused(await aliased.tool('create_page', { document_id: out, name: 'No' }), 'PATH_OUTSIDE_ALLOWED_ROOTS')
    assert.deepEqual(fs.readFileSync(out), fs.readFileSync(at('screen.fig')))
    refused(await aliased.tool('create_document', { path: path.join(alias, '.obsidian', 'no.fig') }), 'PATH_OUTSIDE_EXPORT_ROOTS', at('.obsidian', 'no.fig'))
  } finally {
    aliased.stop()
  }
})

test('create_document follows a linked folder in the vault that leads outside it, and nothing else outside', async () => {
  const folder = path.join(outside, 'cloud')
  fs.mkdirSync(path.join(folder, '.GIT'), { recursive: true })
  fs.mkdirSync(path.join(folder, '.obsidian'))
  const stillLinked = link(folder, 'cloud')
  const create = (target) => bin.tool('create_document', { path: target })
  for (const [target, created] of [['cloud/new', 'new.fig'], [at('cloud', 'deep', 'two.fig'), 'deep/two.fig']]) {
    const reply = await create(target)
    assert.equal(reply.isError, false, reply.text)
    assert.deepEqual(json(reply), { created: true })
    assert.equal(fs.existsSync(path.join(folder, created)), true, target)
  }
  assert.equal((await bin.tool('create_page', { document_id: 'cloud/new.fig', name: 'Two' })).isError, false)
  const again = await create('cloud/new.fig')
  assert.equal(again.isError, true, again.text)
  assert.match(json(again).error, /already exists/)

  for (const dir of ['.GIT', '.obsidian']) {
    refused(await create(`cloud/${dir}/no.fig`), 'PATH_OUTSIDE_EXPORT_ROOTS', path.join(folder, dir, 'no.fig'))
  }
  for (const target of [path.join(folder, 'no.fig'), '../no.fig', 'cloud/../../no.fig', '/etc/no.fig']) {
    refused(await create(target), 'PATH_OUTSIDE_ALLOWED_ROOTS', path.join(folder, 'no.fig'))
  }
  // A link that leads nowhere is not a folder the user placed.
  link(path.join(outside, 'gone'), 'nowhere')
  refused(await create('nowhere/no.fig'), 'PATH_OUTSIDE_ALLOWED_ROOTS', path.join(outside, 'gone'))
  stillLinked()
})
