// Export ZIP and preview check (spec 43): drives the built editor in Chromium and asserts the three findings from
// the live re-test — an empty layer reports "Nothing to export" without a console error, the preview image sits in
// the middle of its checkerboard, and "+" starts a row at 2x PNG as OpenPencil does.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.json': 'application/json' }
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
  try {
    const body = await readFile(join(process.cwd(), path))
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } })
const consoleErrors = []
const pageErrors = []
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))
page.on('pageerror', (e) => pageErrors.push(e.message))

let failed = false
function check(name, cond, detail) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failed = true
}

/** The export rows' scales, read from the fields, plus what the document stores. */
const rows = () => page.evaluate(() => {
  const scales = [...document.querySelectorAll('.op-export-scale input')].map((i) => i.value)
  const node = window.smokeEditor.getSelectedNode()
  return { ui: scales, stored: (node?.exportSettings ?? []).map((s) => `${s.scale}${s.format}`) }
})

try {
  await page.goto(`${base}/smoke/index.html`)
  await page.waitForFunction(() => window.smokeReady === true, null, { timeout: 30_000 })
  await page.evaluate(async () => {
    await window.smoke.blankRoundTrip()
    const editor = window.smokeEditor
    const page = editor.graph.getPages()[0]
    // A fully invisible layer renders no bytes, which is the "Nothing to export" path.
    const invisible = editor.createShape('RECTANGLE', 0, 0, 1, 1, page.id, 'Invisible')
    editor.graph.updateNode(invisible, { visible: false, opacity: 0, fills: [], strokes: [] })
    // A wide visible layer for the preview.
    const wide = editor.createShape('RECTANGLE', 0, 200, 300, 150, page.id, 'Wide')
    editor.graph.updateNode(wide, {
      fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.5, b: 0.9, a: 1 }, opacity: 1, visible: true }],
    })
    window.invisibleId = invisible
    window.wideId = wide
    editor.select([invisible])
  })
  await page.waitForTimeout(400)

  // 1. "+" starts a row at 2x PNG, not 4x. The SDK's own addSetting doubles the last scale, which made a fresh
  //    layer's first row 4x once the list already ended at 2x.
  await page.locator('button[title="Add export setting"]').click()
  await page.waitForTimeout(400)
  const first = await rows()
  check('the first export row starts at 2x PNG', first.ui[0] === '2x' && first.stored[0] === '2png',
    `${first.ui.join(', ')} / ${first.stored.join(', ')}`)
  await page.locator('button[title="Add export setting"]').click()
  await page.waitForTimeout(400)
  const second = await rows()
  check('a second row follows the SDK doubling', second.ui[1] === '4x', second.ui.join(', '))

  // 2. An empty layer says "Nothing to export" in the UI and stays silent in the console.
  const errorsBefore = consoleErrors.length
  await page.locator('.op-export-btn').click()
  await page.waitForTimeout(1500)
  const state = await page.evaluate(() => {
    const notes = [...document.querySelectorAll('.op-prop-note')].map((n) => n.textContent.trim())
    return { notes, nothing: notes.some((t) => t === 'Nothing to export') }
  })
  check('an empty layer reports "Nothing to export"', state.nothing, state.notes.join(' | ') || 'no notes')
  check('an empty layer logs no console error', consoleErrors.length === errorsBefore,
    consoleErrors.slice(errorsBefore).join(' | ') || 'none')

  // 3. The preview image is centred in its checkerboard at its own proportions.
  await page.evaluate(() => window.smokeEditor.select([window.wideId]))
  await page.waitForTimeout(400)
  // The visible layer needs its own export row before it has a preview to open.
  await page.locator('button[title="Add export setting"]').click()
  await page.waitForTimeout(400)
  await page.locator('.op-export-preview-toggle').click()
  await page.waitForTimeout(2000)
  const preview = await page.evaluate(() => {
    const box = document.querySelector('.op-export-preview')
    const img = box?.querySelector('img')
    if (!box || !img) return null
    const br = box.getBoundingClientRect()
    const ir = img.getBoundingClientRect()
    const cs = getComputedStyle(box)
    return {
      display: cs.display,
      objectFit: getComputedStyle(img).objectFit,
      left: Math.round(ir.left - br.left),
      right: Math.round(br.right - ir.right),
      top: Math.round(ir.top - br.top),
      bottom: Math.round(br.bottom - ir.bottom),
      // Proportions kept: the drawn box matches the image's own aspect ratio within a pixel.
      ratioKept: Math.abs(ir.width / ir.height - img.naturalWidth / img.naturalHeight) < 0.05,
    }
  })
  check('the preview is a flex box', preview?.display === 'flex', preview?.display ?? 'no preview')
  check('the preview keeps the image proportions', preview?.objectFit === 'contain' && preview?.ratioKept === true,
    `object-fit ${preview?.objectFit}`)
  check('the preview image is centred horizontally',
    !!preview && Math.abs(preview.left - preview.right) <= 2, `${preview?.left}px left, ${preview?.right}px right`)
  check('the preview image is centred vertically',
    !!preview && Math.abs(preview.top - preview.bottom) <= 2, `${preview?.top}px top, ${preview?.bottom}px bottom`)

  // A tall, narrow layer is the shape that exposed the bug: with only max-width the image hugs the left edge and
  // leaves all the checkerboard on the right.
  await page.evaluate(() => {
    const editor = window.smokeEditor
    const page = editor.graph.getPages()[0]
    const tall = editor.createShape('RECTANGLE', 400, 0, 60, 300, page.id, 'Tall')
    editor.graph.updateNode(tall, {
      fills: [{ type: 'SOLID', color: { r: 0.9, g: 0.3, b: 0.2, a: 1 }, opacity: 1, visible: true }],
    })
    window.tallId = tall
    editor.select([tall])
  })
  await page.waitForTimeout(400)
  await page.locator('button[title="Add export setting"]').click()
  await page.waitForTimeout(400)
  if (!(await page.locator('.op-export-preview-toggle[aria-expanded="true"]').count())) {
    await page.locator('.op-export-preview-toggle').click()
  }
  await page.waitForTimeout(2000)
  const narrow = await page.evaluate(() => {
    const box = document.querySelector('.op-export-preview')
    const img = box?.querySelector('img')
    if (!box || !img) return null
    const br = box.getBoundingClientRect()
    const ir = img.getBoundingClientRect()
    return {
      boxWidth: Math.round(br.width),
      imageWidth: Math.round(ir.width),
      left: Math.round(ir.left - br.left),
      right: Math.round(br.right - ir.right),
    }
  })
  check('a narrow preview image is centred, not hugging the left edge',
    !!narrow && Math.abs(narrow.left - narrow.right) <= 2,
    narrow ? `${narrow.imageWidth}px wide in ${narrow.boxWidth}px: ${narrow.left}px left, ${narrow.right}px right` : 'no preview')

  await page.locator('.op-export-preview').screenshot({ path: 'build/export-preview.png' })
  check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
  server.close()
}

process.exit(failed ? 1 : 0)
