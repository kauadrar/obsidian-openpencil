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

test('installed faces carry the family and each installed style', () => {
  installHostFonts({
    faces: [
      { family: 'Space Grotesk', style: 'Bold', weight: 700, italic: false, path: 'sg-bold.ttf' },
      { family: 'Space Grotesk', style: 'Regular', weight: 400, italic: false, path: 'sg.ttf' },
      { family: 'Georgia', style: 'Italic', weight: 400, italic: true, path: 'g-italic.ttf' },
    ],
  })
  assert.deepEqual(installedFaces(), [
    { fontName: { family: 'Georgia', style: 'Italic' } },
    { fontName: { family: 'Space Grotesk', style: 'Regular' } },
    { fontName: { family: 'Space Grotesk', style: 'Bold' } },
  ])
  // The same case-insensitive substring filter the families use.
  assert.deepEqual(installedFaces('grotesk'), [
    { fontName: { family: 'Space Grotesk', style: 'Regular' } },
    { fontName: { family: 'Space Grotesk', style: 'Bold' } },
  ])
  assert.deepEqual(installedFaces('nothing-matches'), [])
})

test('the tool result carries the faces and, when fonts are unreadable, a note', async () => {
  installHostFonts({ faces: [] })
  installFontTool()
  const figma = { listAvailableFontsAsync: async () => [{ fontName: { family: 'Inter', style: 'Regular' } }] }
  const output = await tool().execute(figma, {})
  assert.deepEqual(output.fonts, ['Inter'])
  assert.deepEqual(output.faces, [])
  assert.match(output.note ?? '', /only the bundled Inter/)
})

test('a readable system adds its faces and no note', async () => {
  installHostFonts({
    faces: [{ family: 'Space Grotesk', style: 'Bold', weight: 700, italic: false, path: 'sg.ttf' }],
  })
  const figma = { listAvailableFontsAsync: async () => [{ fontName: { family: 'Inter', style: 'Regular' } }] }
  const output = await tool().execute(figma, {})
  assert.equal(output.note, undefined)
  assert.deepEqual(output.faces, [{ fontName: { family: 'Space Grotesk', style: 'Bold' } }])
})
