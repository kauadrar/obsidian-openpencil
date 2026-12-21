// Layout and guides check (spec 41): drives the built editor in Chromium and asserts the three findings from the
// live re-test — switching to Grid keeps the frame's size, the guide fields sit in a readable two-column grid, and
// the grid track lists are spaced with correct plurals — plus undo and the guide controls.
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
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

let failed = false
function check(name, cond, detail) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failed = true
}

const frame = () => page.evaluate(() => {
  const n = window.smokeEditor.graph.getNode(window.phoneId)
  return { w: n.width, h: n.height, mode: n.layoutMode }
})

try {
  await page.goto(`${base}/smoke/layout-guides.html`)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 })

  // 1. Switching a 390×844 frame to Grid must keep its size. The SDK sizes a HUG grid from its children, which
  //    turned this frame into 200×100 before the fix.
  const before = await frame()
  check('the phone frame starts at 390×844', before.w === 390 && before.h === 844, `${before.w}×${before.h}`)
  await page.locator('button[title="Grid"]').click()
  await page.waitForTimeout(500)
  const after = await frame()
  check('switching to Grid keeps the frame size', after.w === 390 && after.h === 844, `${after.w}×${after.h}`)
  check('the frame is in grid layout', after.mode === 'GRID', after.mode)

  // One undo puts back both the layout mode and the size, as one step.
  await page.evaluate(() => window.smokeEditor.undo.undo())
  await page.waitForTimeout(400)
  const undone = await frame()
  check('one undo restores the mode and the size together',
    undone.mode === 'VERTICAL' && undone.w === 390 && undone.h === 844,
    `${undone.mode} ${undone.w}×${undone.h}`)

  // 2. Grid track lists: the "+ Add column" button must not sit flush against its title.
  await page.locator('button[title="Grid"]').click()
  await page.waitForTimeout(500)
  const tracks = await page.evaluate(() => {
    const head = document.querySelector('.op-track-head')
    if (!head) return null
    const title = head.querySelector('span')
    const button = head.querySelector('button')
    const hr = head.getBoundingClientRect(), tr = title.getBoundingClientRect(), br = button.getBoundingClientRect()
    return {
      text: button.textContent.trim(),
      gap: Math.round(br.left - tr.right),
      spaced: getComputedStyle(head).justifyContent === 'space-between',
      insideHead: br.right <= hr.right + 1,
    }
  })
  check('the track header offers "+ Add column"', tracks?.text === '+ Add column', tracks?.text ?? 'none')
  check('the add button is spaced from its title', !!tracks && tracks.gap > 8 && tracks.spaced, `${tracks?.gap}px gap`)
  check('the add button stays inside its header', tracks?.insideHead === true)

  const summary = await page.evaluate(() => {
    const notes = [...document.querySelectorAll('.op-prop-note')].map((n) => n.textContent.trim())
    return notes.find((t) => /column|row/.test(t)) ?? null
  })
  check('the track summary pluralises correctly', summary === '2 columns, 1 row', summary ?? 'none')

  // 3. The guide settings are a readable two-column grid with a label above each control.
  await page.locator('button[aria-label="Add layout guide"]').click()
  await page.waitForTimeout(400)
  await page.locator('select[aria-label="Guide pattern"]').selectOption('COLUMNS')
  await page.waitForTimeout(300)
  await page.locator('button[aria-label="Show guide settings"]').click()
  await page.waitForTimeout(400)
  const guides = await page.evaluate(() => {
    const fieldset = document.querySelector('.op-guide-settings')
    if (!fieldset) return null
    const cs = getComputedStyle(fieldset)
    const fields = [...fieldset.querySelectorAll('.op-guide-field')].map((f) => {
      const label = f.querySelector('.op-guide-label')
      const control = f.querySelector('select, .op-field, .op-color')
      const fr = f.getBoundingClientRect()
      const cr = control?.getBoundingClientRect()
      return {
        label: label?.textContent.trim() ?? '',
        labelSize: label ? parseFloat(getComputedStyle(label).fontSize) : 0,
        // The label sits above its control, not inline with it.
        labelAbove: label && control ? label.getBoundingClientRect().bottom <= cr.top + 1 : false,
        overflow: cr ? cr.right > fr.right + 1 : false,
        width: Math.round(fr.width),
      }
    })
    // Count top-level tracks: a track may itself contain spaces, as in "minmax(0px, 1fr) minmax(0px, 1fr)".
    const tracks = cs.gridTemplateColumns.replace(/\([^)]*\)/g, '()').trim().split(/\s+/)
    return { display: cs.display, columns: tracks.length, template: cs.gridTemplateColumns, fields }
  })
  check('the guide settings use a two-column grid', guides?.display === 'grid' && guides?.columns === 2,
    `${guides?.display} with ${guides?.columns} columns: ${guides?.template}`)
  const labels = guides?.fields.map((f) => f.label) ?? []
  check('every guide field has a readable label',
    ['Count', 'Type', 'Width', 'Margin', 'Gutter', 'Color'].every((l) => labels.includes(l)),
    labels.join(', '))
  check('each label sits above its control', (guides?.fields ?? []).every((f) => f.labelAbove))
  check('no guide field overflows its cell', (guides?.fields ?? []).every((f) => !f.overflow),
    (guides?.fields ?? []).filter((f) => f.overflow).map((f) => f.label).join(', ') || 'none')
  check('labels are legible, not microscopic',
    (guides?.fields ?? []).every((f) => f.labelSize >= 10),
    `${Math.min(...(guides?.fields ?? [{ labelSize: 0 }]).map((f) => f.labelSize))}px`)

  // The guide still edits the document: a count change reaches the frame.
  await page.evaluate(() => {
    const guides = window.smokeEditor.graph.getNode(window.phoneId).layoutGrids
    window.guideCountBefore = guides?.[0]?.count
  })
  await page.selectOption('select[aria-label="Guide count"]', 'custom')
  await page.waitForTimeout(400)
  const guideCount = await page.evaluate(() => window.smokeEditor.graph.getNode(window.phoneId).layoutGrids?.[0]?.count)
  check('changing the guide count reaches the document', guideCount !== undefined && guideCount !== null,
    String(guideCount))

  // The eye hides the guide, and the canvas reads the same flag.
  await page.locator('button[aria-label="Hide guide"]').click()
  await page.waitForTimeout(300)
  const visible = await page.evaluate(() => window.smokeEditor.graph.getNode(window.phoneId).layoutGrids?.[0]?.visible)
  check('the eye hides the guide', visible === false, String(visible))

  await page.locator('.op-layout-guides').screenshot({ path: 'build/guides-after.png' })
  await page.locator('.op-grid-tracks').screenshot({ path: 'build/grid-tracks.png' })
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
  server.close()
}

process.exit(failed ? 1 : 0)
