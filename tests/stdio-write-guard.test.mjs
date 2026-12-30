// Spec 69 R2: every stdio writer that takes a path refuses `.obsidian/`, `.git/`, links and paths outside the roots.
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
    // Writing again replaces the file, and leaves no temp file behind.
    assert.equal((await call(`out/${name}.${ext}`)).isError, false)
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
    refused(await call(at(`leaf.${ext}`)), 'PATH_SYMLINK_REFUSED', path.join(outside, `leaf.${ext}`))
    refused(await call(path.join(outside, `a.${ext}`)), 'PATH_OUTSIDE_ALLOWED_ROOTS', path.join(outside, `a.${ext}`))
    refused(await call(`../a.${ext}`), 'PATH_TRAVERSAL', path.join(vault, '..', `a.${ext}`))
  })
}

test('create_document refuses .obsidian/, .git/ and links', async () => {
  for (const target of ['.obsidian/new.fig', '.GIT/new.fig']) {
    refused(await bin.tool('create_document', { path: target }), 'PATH_OUTSIDE_EXPORT_ROOTS', at(target))
  }
  fs.symlinkSync(at('.git'), at('docs-link'))
  const reply = await bin.tool('create_document', { path: 'docs-link/new.fig' })
  assert.equal(reply.isError, true, reply.text)
  assert.equal(fs.existsSync(at('.git', 'new.fig')), false)
})

test('an edit on disk does not write a design in .obsidian/ or behind a link', async () => {
  const hidden = at('.obsidian', 'hidden.fig')
  const real = path.join(outside, 'real.fig')
  fs.copyFileSync(at('screen.fig'), hidden)
  fs.copyFileSync(at('screen.fig'), real)
  fs.symlinkSync(real, at('linked.fig'))
  const bytes = fs.readFileSync(at('screen.fig'))
  const edit = (document_id) => bin.tool('update_node', { document_id, id: frame, name: 'Changed' })
  refused(await edit('.obsidian/hidden.fig'), 'PATH_OUTSIDE_EXPORT_ROOTS')
  refused(await edit('linked.fig'), 'PATH_SYMLINK_REFUSED')
  assert.deepEqual(fs.readFileSync(hidden), bytes)
  assert.deepEqual(fs.readFileSync(real), bytes)
  const ok = await edit('screen.fig')
  assert.equal(ok.isError, false, ok.text)
})

test('verify_screens does not write its report through a link', async () => {
  fs.mkdirSync(at('artifacts'))
  const victim = path.join(outside, 'victim.json')
  fs.writeFileSync(victim, 'keep')
  fs.symlinkSync(victim, at('artifacts', 'verify-report.json'))
  const reply = await bin.tool('verify_screens', { document_id: 'screen.fig', ids: [frame], artifacts_dir: 'artifacts' })
  refused(reply, 'PATH_SYMLINK_REFUSED')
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
