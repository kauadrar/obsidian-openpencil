// Unit tests for the font tool patch (spec 49): the description must name only what the tool returns, the listing
// must carry installed faces and styles, and an unreadable system must say so rather than showing Inter alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import { FONT_TOOL_DESCRIPTION, installFontTool, installedFaces } from '../src/font-tool.ts'
import { installHostFonts } from '../src/host-fonts.ts'

const tool = () => ALL_TOOLS.find((t) => t.name === 'list_available_fonts')

test('the description names installed and bundled families, and never online ones', () => {
  installFontTool()
  const description = tool().description
  assert.equal(description, FONT_TOOL_DESCRIPTION)
  assert.match(description, /installed on this computer/)
  assert.match(description, /bundled Inter/)
  assert.doesNotMatch(description, /online/i)
  assert.doesNotMatch(description, /catalogue|catalog/i)
})

test('installing twice keeps one patch and one description', () => {
  installFontTool()
  const once = tool().execute
  installFontTool()
  assert.equal(tool().execute, once)
})

/** The installed families only, without the bundled Inter the listing also carries. */
const installedOnly = (filter) => installedFaces(filter).filter((f) => f.fontName.family !== 'Inter')

test('installed faces carry the family and each installed style', () => {
  installHostFonts({
    faces: [
      { family: 'Space Grotesk', style: 'Bold', weight: 700, italic: false, path: 'sg-bold.ttf' },
      { family: 'Space Grotesk', style: 'Regular', weight: 400, italic: false, path: 'sg.ttf' },
      { family: 'Georgia', style: 'Italic', weight: 400, italic: true, path: 'g-italic.ttf' },
    ],
  })
  assert.deepEqual(installedOnly(), [
    { fontName: { family: 'Georgia', style: 'Italic' } },
    { fontName: { family: 'Space Grotesk', style: 'Regular' } },
    { fontName: { family: 'Space Grotesk', style: 'Bold' } },
  ])
  // The same case-insensitive substring filter the families use.
  assert.deepEqual(installedOnly('grotesk'), [
    { fontName: { family: 'Space Grotesk', style: 'Regular' } },
    { fontName: { family: 'Space Grotesk', style: 'Bold' } },
  ])
  assert.deepEqual(installedOnly('nothing-matches'), [])
})

test('a bundled family reports its own faces, so Inter is never an empty list', () => {
  installHostFonts({ faces: [] })
  const inter = installedFaces('Inter')
  assert.ok(inter.length > 0, 'Inter has faces')
  assert.ok(inter.every((f) => f.fontName.family === 'Inter'))
  // Its real styles, not a single placeholder: the bundled variable font names all of them.
  const styles = new Set(inter.map((f) => f.fontName.style))
  for (const style of ['Regular', 'Bold', 'SemiBold', 'Medium']) assert.ok(styles.has(style), `Inter ${style}`)
})

test('the tool result carries the faces and, when fonts are unreadable, a note', async () => {
  installHostFonts({ faces: [] })
  installFontTool()
  const figma = { listAvailableFontsAsync: async () => [{ fontName: { family: 'Inter', style: 'Regular' } }] }
  const output = await tool().execute(figma, {})
  assert.deepEqual(output.fonts, ['Inter'])
  // Inter is still listed with its real faces; the note says the system fonts are missing.
  assert.ok(output.faces.length > 0)
  assert.ok(output.faces.every((f) => f.fontName.family === 'Inter'))
  assert.match(output.note ?? '', /only the bundled Inter/)
})

test('a readable system adds its faces and no note', async () => {
  installHostFonts({
    faces: [{ family: 'Space Grotesk', style: 'Bold', weight: 700, italic: false, path: 'sg.ttf' }],
  })
  const figma = { listAvailableFontsAsync: async () => [{ fontName: { family: 'Inter', style: 'Regular' } }] }
  const output = await tool().execute(figma, {})
  assert.equal(output.note, undefined)
  assert.deepEqual(output.faces.filter((f) => f.fontName.family === 'Space Grotesk'),
    [{ fontName: { family: 'Space Grotesk', style: 'Bold' } }])
})

test('the family list drops internal dot-prefixed families and online-only ones', async () => {
  installHostFonts({
    faces: [
      { family: '.SF Georgian', style: 'Regular', weight: 400, italic: false, path: 'sfg.ttf' },
      { family: '.Keyboard', style: 'Regular', weight: 400, italic: false, path: 'kb.ttf' },
      { family: 'Georgia', style: 'Regular', weight: 400, italic: false, path: 'g.ttf' },
    ],
  })
  installFontTool()
  const figma = {
    listAvailableFontsAsync: async () => [
      { fontName: { family: 'Inter', style: 'Regular' } },
      { fontName: { family: 'Georgia', style: 'Regular' } },
      { fontName: { family: '.Keyboard', style: 'Regular' } },
      { fontName: { family: '.SF Georgian', style: 'Regular' } },
    ],
  }
  const output = await tool().execute(figma, {})
  // The SDK sorts the families, so the order is its own; what matters is which ones survive.
  assert.deepEqual([...output.fonts].sort(), ['Georgia', 'Inter'])
  assert.equal(output.count, 2)
  assert.ok(output.faces.every((f) => !f.fontName.family.startsWith('.')))
})
