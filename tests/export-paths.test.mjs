import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ExportError,
  dedupeFrameFilenames,
  formatFrameFilename,
  readImageHeaderSize,
  resolveExportPath,
  resolveExportRoots,
  sanitizeFrameName,
  validateExportRoot,
} from '../src/stdio/export-paths.ts'
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/settings.ts'
import { makeTempDir, removeTempDir } from './support/temp-dir.mjs'

test('resolveExportPath enforces vault and extra roots on posix', () => {
  const vault = '/Users/alice/vault'
  const extra = '/Users/alice/exports'
  const roots = [vault, extra]

  assert.equal(resolveExportPath('out/a.png', roots, { platform: 'darwin', format: 'PNG', checkSymlinks: false }), '/Users/alice/vault/out/a.png')
  assert.equal(resolveExportPath('out/a', roots, { platform: 'darwin', format: 'PNG', checkSymlinks: false }), '/Users/alice/vault/out/a.png')
  assert.equal(resolveExportPath('/Users/alice/exports/b.jpg', roots, { platform: 'darwin', format: 'JPG', checkSymlinks: false }), '/Users/alice/exports/b.jpg')

  assert.throws(
    () => resolveExportPath('../outside.png', roots, { platform: 'darwin', format: 'PNG', checkSymlinks: false }),
    (err) => err instanceof ExportError && err.code === 'PATH_OUTSIDE_ALLOWED_ROOTS',
  )
  assert.throws(
    () => resolveExportPath('/etc/a.png', roots, { platform: 'darwin', format: 'PNG', checkSymlinks: false }),
    (err) => err instanceof ExportError && err.code === 'PATH_OUTSIDE_ALLOWED_ROOTS',
  )
  assert.throws(
    () => resolveExportPath('out/a.jpg', roots, { platform: 'darwin', format: 'PNG', checkSymlinks: false }),
    (err) => err instanceof ExportError && err.code === 'PATH_EXTENSION_MISMATCH',
  )
})

test('resolveExportPath enforces win32 rules: case-insensitive compare, reserved names, .. escape, UNC', () => {
  const roots = ['C:\\Users\\Alice\\Vault', 'D:\\SharedExports']

  assert.equal(
    resolveExportPath('d:\\sharedexports\\shot.png', roots, { platform: 'win32', format: 'PNG', checkSymlinks: false }),
    'd:\\sharedexports\\shot.png',
  )
  assert.equal(
    resolveExportPath('design\\screen.webp', roots, { platform: 'win32', format: 'WEBP', checkSymlinks: false }),
    'C:\\Users\\Alice\\Vault\\design\\screen.webp',
  )
  assert.throws(
    () => resolveExportPath('..\\..\\outside.png', roots, { platform: 'win32', format: 'PNG', checkSymlinks: false }),
    (err) => err instanceof ExportError && err.code === 'PATH_OUTSIDE_ALLOWED_ROOTS',
  )
  assert.throws(
    () => resolveExportPath('CON.png', roots, { platform: 'win32', format: 'PNG', checkSymlinks: false }),
    (err) => err instanceof ExportError && err.code === 'PATH_RESERVED_NAME',
  )
  assert.throws(
    () => resolveExportPath('sub\\LPT1\\a.png', roots, { platform: 'win32', format: 'PNG', checkSymlinks: false }),
    (err) => err instanceof ExportError && err.code === 'PATH_RESERVED_NAME',
  )
  assert.throws(
    () => resolveExportPath('\\\\server\\share\\a.png', roots, { platform: 'win32', format: 'PNG', checkSymlinks: false }),
    (err) => err instanceof ExportError && err.code === 'PATH_OUTSIDE_ALLOWED_ROOTS',
  )
})

test('resolveExportPath refuses symlinks inside allowed roots', () => {
  const root = makeTempDir('export-symlink-')
  const outside = makeTempDir('export-outside-')
  try {
    const link = path.join(root, 'escape')
    fs.symlinkSync(outside, link)
    assert.throws(
      () => resolveExportPath(path.join(link, 'a.png'), [fs.realpathSync(root)], { format: 'PNG' }),
      (err) => err instanceof ExportError && err.code === 'PATH_SYMLINK_REJECTED',
    )
  } finally {
    removeTempDir(root)
    removeTempDir(outside)
  }
})

test('validateExportRoot rejects root, home, missing, and file paths', () => {
  const tmp = makeTempDir('export-validate-')
  try {
    const file = path.join(tmp, 'file.txt')
    fs.writeFileSync(file, 'hi')
    assert.equal(validateExportRoot('/', { platform: 'darwin', homeDir: os.homedir() }).ok, false)
    assert.equal(validateExportRoot(os.homedir(), { platform: process.platform, homeDir: os.homedir() }).ok, false)
    assert.equal(validateExportRoot(file).ok, false)
    assert.equal(validateExportRoot(path.join(tmp, 'does-not-exist')).ok, false)
    assert.equal(validateExportRoot('relative/path').ok, false)
    const okRes = validateExportRoot(tmp, { homeDir: '/different-home' })
    assert.equal(okRes.ok, true)
  } finally {
    removeTempDir(tmp)
  }
})

test('resolveExportRoots includes vault, configured roots, OPENPENCIL_MCP_ROOT, and temp openpencil-exports', () => {
  const vault = makeTempDir('roots-vault-')
  const extra = makeTempDir('roots-extra-')
  const envDir = makeTempDir('roots-env-')
  const logs = []
  try {
    const roots = resolveExportRoots(vault, {
      configuredRoots: [extra, '/'],
      envRoot: envDir,
      homeDir: '/not-these-dirs',
      log: (line) => logs.push(line),
    })
    assert.ok(roots.includes(fs.realpathSync(vault)))
    assert.ok(roots.includes(fs.realpathSync(extra)))
    assert.ok(roots.includes(fs.realpathSync(envDir)))
    assert.ok(roots.some((r) => r.endsWith('openpencil-exports')))
    assert.equal(roots.includes('/'), false)
    assert.ok(logs.some((l) => l.includes('EXPORT_ROOT_INVALID')))
  } finally {
    removeTempDir(vault)
    removeTempDir(extra)
    removeTempDir(envDir)
  }
})

test('frame name sanitizing, pattern formatting, and collision deduplication', () => {
  assert.equal(sanitizeFrameName('CON'), '_CON')
  assert.equal(sanitizeFrameName('a/b:c'), 'abc')
  assert.equal(sanitizeFrameName('   '), 'frame')
  assert.equal(sanitizeFrameName('trailing... '), 'trailing')
  assert.equal(Array.from(sanitizeFrameName('🚀'.repeat(150))).length, 120)

  assert.equal(
    formatFrameFilename('{index:02}-{name}', { index: 1, total: 8, id: '1:2', name: 'Home', page: 'Main' }, 'PNG'),
    '01-Home.png',
  )
  assert.equal(
    formatFrameFilename('{page}-{id}-{name}', { index: 2, total: 10, id: '1:42', name: 'Card', page: 'Flow 1' }, 'JPG'),
    'Flow 1-1-42-Card.jpg',
  )
  assert.throws(
    () => formatFrameFilename('{unknown}-{name}', { index: 1, total: 1, id: '1:1', name: 'A', page: 'P' }, 'PNG'),
    (err) => err instanceof ExportError && err.code === 'BAD_NAME_PATTERN',
  )
  assert.throws(
    () => formatFrameFilename('{index:bad}', { index: 1, total: 1, id: '1:1', name: 'A', page: 'P' }, 'PNG'),
    (err) => err instanceof ExportError && err.code === 'BAD_NAME_PATTERN',
  )

  assert.deepEqual(dedupeFrameFilenames(['Home.png', 'home.png', 'Home.png']), ['Home.png', 'home-2.png', 'Home-3.png'])
})

test('readImageHeaderSize reads PNG dimensions from IHDR', () => {
  const png = Buffer.alloc(24)
  png.writeUInt32BE(0x89504e47, 0)
  png.writeUInt32BE(3000, 16)
  png.writeUInt32BE(2000, 20)
  assert.deepEqual(readImageHeaderSize(png, 'PNG'), { width: 3000, height: 2000 })
})

test('settings sanitize exportRoots safely', () => {
  assert.deepEqual(DEFAULT_SETTINGS.exportRoots, [])
  assert.deepEqual(sanitizeSettings({ exportRoots: [' /a ', '', 42, '/b'] }).exportRoots, ['/a', '/b'])
  assert.deepEqual(sanitizeSettings({ exportRoots: 'bad' }).exportRoots, [])
})
