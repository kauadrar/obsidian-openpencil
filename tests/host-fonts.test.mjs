// Unit tests for the installed-font listing (spec 49): the font file parser, the family grouping, the platform
// font folders, and the shape of the MCP result. The Windows report was fonts missing entirely; these cover the
// parser and the listing rule, which is what the stdio bridge and the plugin both use.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  facesInFile,
  fontInstances,
  fontMetrics,
  fontNames,
  groupFamilies,
  hostFontCatalog,
  hostFontFamilies,
  hostFontPath,
  installHostFonts,
  splitFamilyStyle,
  weightOfStyleName,
  NO_SYSTEM_FONTS_NOTE,
} from '../src/host-fonts.ts'
import { fontDirectories, isFontFile } from '../src/host-font-files.ts'

const ASSETS = 'node_modules/@open-pencil/core/assets'
const interSemiBold = async () => new Uint8Array(await readFile(`${ASSETS}/Inter-SemiBold.ttf`))
const interVariable = async () => new Uint8Array(await readFile(`${ASSETS}/InterVariable.ttf`))

test('a static font names its family and style', async () => {
  const names = fontNames(await interSemiBold())
  assert.deepEqual(names, { family: 'Inter', style: 'SemiBold' })
})

test('a font declares its weight and slant in OS/2', async () => {
  assert.deepEqual(fontMetrics(await interSemiBold()), { weight: 600, italic: false })
})

test('a static font is one face, with its declared weight', async () => {
  const faces = facesInFile(await interSemiBold(), 'Inter-SemiBold.ttf')
  assert.equal(faces.length, 1)
  assert.deepEqual(
    { family: faces[0].family, style: faces[0].style, weight: faces[0].weight, italic: faces[0].italic },
    { family: 'Inter', style: 'SemiBold', weight: 600, italic: false },
  )
  assert.equal(faces[0].path, 'Inter-SemiBold.ttf')
})

test('a variable font lists each named instance once, by its own name and weight', async () => {
  const instances = fontInstances(await interVariable())
  assert.ok(instances && instances.length >= 9, `expected the named instances, got ${instances?.length}`)
  const byName = new Map(instances.map((i) => [i.style, i.weight]))
  assert.equal(byName.get('Regular'), 400)
  assert.equal(byName.get('Bold'), 700)
  assert.equal(byName.get('SemiBold'), 600)
})

test('a variable font becomes one face per instance, not one face', async () => {
  const faces = facesInFile(await interVariable(), 'InterVariable.ttf')
  assert.ok(faces.length >= 9)
  const bold = faces.find((f) => f.style === 'Bold')
  assert.equal(bold?.weight, 700)
  // Every face points at the one file that draws it.
  assert.ok(faces.every((f) => f.path === 'InterVariable.ttf'))
})

test('a font file with no name table is skipped, not fatal', () => {
  assert.equal(fontNames(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])), null)
  assert.deepEqual(facesInFile(new Uint8Array(64), 'x.ttf'), [])
})

test('legacy family names split their style back out', () => {
  assert.deepEqual(splitFamilyStyle('Arial Bold'), { family: 'Arial', style: 'Bold' })
  assert.deepEqual(splitFamilyStyle('Helvetica Neue Italic'), { family: 'Helvetica Neue', style: 'Italic' })
  assert.equal(splitFamilyStyle('Georgia'), null)
  assert.equal(splitFamilyStyle('Space Grotesk'), null)
})

test('a style name stands for its weight, as the SDK reads it', () => {
  assert.equal(weightOfStyleName('Bold'), 700)
  assert.equal(weightOfStyleName('Bold Italic'), 700)
  assert.equal(weightOfStyleName('Regular'), 400)
  assert.equal(weightOfStyleName('SemiBold'), 600)
  assert.equal(weightOfStyleName('Display Bold'), 400) // a width name is not a weight
  assert.equal(weightOfStyleName('700'), 700)
})

test('families group their faces, one per style, sorted by family', () => {
  const families = groupFamilies([
    { family: 'Zed', style: 'Regular', weight: 400, italic: false, path: 'z.ttf' },
    { family: 'Able', style: 'Bold', weight: 700, italic: false, path: 'a-bold.ttf' },
    { family: 'Able', style: 'Regular', weight: 400, italic: false, path: 'a.ttf' },
    { family: 'Able', style: 'regular', weight: 400, italic: false, path: 'a-dup.ttf' },
  ])
  assert.deepEqual(families.map((f) => f.family), ['Able', 'Zed'])
  assert.deepEqual(families[0].faces.map((f) => f.style), ['Regular', 'Bold'])
})

test('the catalog keeps Inter when system fonts cannot be read, and says why', () => {
  installHostFonts({ faces: [] })
  assert.equal(hostFontFamilies().length, 0)
  assert.equal(hostFontCatalog().note, NO_SYSTEM_FONTS_NOTE)
  assert.match(hostFontCatalog().note ?? '', /only the bundled Inter/)
})

test('a face loads by its style name, else by the nearest weight in its slant', () => {
  installHostFonts({
    faces: [
      { family: 'Georgia', style: 'Regular', weight: 400, italic: false, path: 'g.ttf' },
      { family: 'Georgia', style: 'Bold', weight: 700, italic: false, path: 'g-bold.ttf' },
      { family: 'Georgia', style: 'Italic', weight: 400, italic: true, path: 'g-italic.ttf' },
    ],
  })
  assert.equal(hostFontPath('Georgia', 'Bold'), 'g-bold.ttf')
  assert.equal(hostFontPath('Georgia', 'bold'), 'g-bold.ttf')
  // A weight the family has no exact face for takes the nearest one in the same slant.
  assert.equal(hostFontPath('Georgia', 'Black', 900), 'g-bold.ttf')
  assert.equal(hostFontPath('Georgia', 'Bold Italic', 700, true), 'g-italic.ttf')
  assert.equal(hostFontPath('Missing', 'Regular'), null)
})

test('the installed catalog is what the picker and the tool read', () => {
  installHostFonts({
    faces: [{ family: 'Space Grotesk', style: 'Bold', weight: 700, italic: false, path: 'sg.ttf' }],
  })
  const families = hostFontFamilies()
  assert.deepEqual(families.map((f) => f.family), ['Space Grotesk'])
  assert.deepEqual(families[0].faces.map((f) => f.style), ['Bold'])
  // Faces present means no "unavailable" note.
  assert.equal(hostFontCatalog().note, undefined)
  installHostFonts({ faces: [] })
})

test('Windows reads its two font folders, macOS and Linux their own', () => {
  assert.deepEqual(fontDirectories('win32', { WINDIR: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'C:\\Users\\me'), [
    'C:\\Windows\\Fonts',
    'C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows\\Fonts',
  ])
  // WINDIR is absent on some systems; SystemRoot is the fallback.
  assert.equal(fontDirectories('win32', { SystemRoot: 'D:\\Win' }, 'C:\\Users\\me')[0], 'D:\\Win\\Fonts')
  assert.deepEqual(fontDirectories('darwin', {}, '/Users/me'), [
    '/System/Library/Fonts',
    '/Library/Fonts',
    '/Users/me/Library/Fonts',
  ])
  assert.ok(fontDirectories('linux', {}, '/home/me').includes('/usr/share/fonts'))
})

test('only single-font files are read, not collections', () => {
  assert.ok(isFontFile('Inter.ttf'))
  assert.ok(isFontFile('Georgia.OTF'))
  assert.ok(!isFontFile('Fonts.ttc'))
  assert.ok(!isFontFile('readme.txt'))
})
