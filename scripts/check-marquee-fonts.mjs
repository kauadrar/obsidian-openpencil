// Spec 50 and 49 check: drives the built editor in Chromium and asserts the marquee selects a partly covered frame,
// and that the font picker lists the fonts installed on this computer. The old code selected nothing on a partial
// drag, and listed Inter alone.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'
import { loadSystemFonts, readFontFile } from '../src/host-font-scan.ts'
import { groupFamilies } from '../src/host-fonts.ts'

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.json': 'application/json' }

// The catalog the plugin's main.ts reads before mounting, so the check drives the real path.
const catalog = await loadSystemFonts()
const families = groupFamilies(catalog.faces)
console.log(`installed: ${families.length} families, ${catalog.faces.length} faces`)

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/host-fonts.json') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(catalog))
    return
  }
  if (url.pathname.startsWith('/host-font/')) {
    const file = decodeURIComponent(url.pathname.slice('/host-font/'.length))
    const bytes = await readFontFile(file)
    if (!bytes) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': 'font/ttf' }).end(Buffer.from(bytes))
    return
  }
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '')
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

/** Escapes a family name for an exact-match regular expression. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

let failed = false
function check(name, cond, detail) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failed = true
}

try {
  await page.goto(`${base}/smoke/marquee-fonts.html`)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 })

  const canvas = page.locator('.op-canvas canvas').first()
  const box = await canvas.boundingBox()
  const selected = () => page.evaluate(() => [...window.smokeEditor.state.selectedIds])
  const ids = await page.evaluate(() => window.ids)

  // The editor fits the viewport to the content, so pin the transform before a drag: screen = canvas + offset.
  const ZOOM = 1
  const pinViewport = () =>
    page.evaluate((zoom) => {
      const editor = window.smokeEditor
      editor.state.zoom = zoom
      editor.state.panX = 100
      editor.state.panY = 100
      editor.requestRender()
    }, ZOOM)

  // Screen point for a canvas point, through the pinned transform.
  const screenFor = async (cx, cy) => {
    const p = await page.evaluate(([x, y]) => {
      const editor = window.smokeEditor
      const canvas = document.querySelector('.op-canvas canvas')
      const rect = canvas.getBoundingClientRect()
      return {
        x: x * editor.state.zoom + editor.state.panX + rect.left,
        y: y * editor.state.zoom + editor.state.panY + rect.top,
      }
    }, [cx, cy])
    return p
  }

  const drag = async (from, to) => {
    await pinViewport()
    const a = await screenFor(from[0], from[1])
    const b = await screenFor(to[0], to[1])
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 10 })
    await page.waitForTimeout(150)
  }

  // 1. A drag from empty page space across the top 20% of "Compare" (100..500 × 100..400) selects it, though the
  //    rectangle covers only its top strip. The old rule needed full enclosure and selected nothing.
  await drag([20, 95], [200, 140])
  const during = await selected()
  check('a partly covered frame is selected during the drag', during.includes(ids.frame), JSON.stringify(during))
  const marquee = await page.evaluate(() => window.smokeEditor.state.marquee)
  check('the marquee rectangle is drawn', !!marquee && marquee.width > 0, JSON.stringify(marquee))
  await page.mouse.up()
  await page.waitForTimeout(150)
  check('the selection stays after the drag', (await selected()).includes(ids.frame))

  // 2. Dragging back off every layer clears the selection while the drag continues.
  await drag([20, 95], [200, 140])
  const onLayer = await selected()
  const back = await screenFor(20, 95)
  await page.mouse.move(back.x, back.y, { steps: 8 })
  await page.waitForTimeout(200)
  const offLayer = await selected()
  await page.mouse.up()
  check('a drag onto a layer selects it', onLayer.includes(ids.frame), JSON.stringify(onLayer))
  check('a drag back off every layer clears the selection', offLayer.length === 0, JSON.stringify(offLayer))

  // 3. A page-level drag selects top-level layers, never a frame's children.
  await drag([90, 90], [520, 420])
  await page.mouse.up()
  await page.waitForTimeout(150)
  const whole = await selected()
  check('a page-level drag selects the frame, not its children',
    whole.includes(ids.frame) && whole.length === 1, JSON.stringify(whole))

  // 4. A drag inside the frame selects its children instead.
  await drag([120, 130], [350, 270])
  await page.mouse.up()
  await page.waitForTimeout(150)
  const inner = await selected()
  check('a drag inside the frame selects its children', inner.length > 0 && !inner.includes(ids.frame), JSON.stringify(inner))

  // 5. A plain click on empty canvas clears the selection.
  await pinViewport()
  const empty = await screenFor(600, 600)
  await page.mouse.click(empty.x, empty.y)
  await page.waitForTimeout(150)
  check('a click on empty canvas clears the selection', (await selected()).length === 0)

  // 6. The font picker lists the fonts installed on this computer, not Inter alone.
  await page.evaluate(() => {
    const editor = window.smokeEditor
    const page = editor.graph.getPages()[0]
    const id = editor.createShape('TEXT', 40, 700, 300, 60, page.id, 'Label')
    editor.graph.updateNode(id, { characters: 'Hello' })
    editor.select([id])
  })
  await page.waitForTimeout(500)
  await page.locator('.op-font-picker-trigger').click()
  await page.waitForTimeout(500)
  const picker = await page.evaluate(() => {
    const names = [...document.querySelectorAll('.op-font-picker-row .op-font-picker-name')]
      .map((n) => n.textContent.trim()).filter(Boolean)
    return {
      count: names.length,
      all: names,
      first: names.slice(0, 5),
      badges: [...new Set([...document.querySelectorAll('.op-font-picker-badge')].map((b) => b.textContent.trim()))],
      hasSystemBadge: [...document.querySelectorAll('.op-font-picker-badge')].some((b) => b.textContent.trim() === 'system'),
      note: document.querySelector('.op-font-picker-note')?.textContent?.trim() ?? null,
    }
  })
  // Which families a machine has varies: CI's Linux runner ships a handful and no Georgia. Assert what the fix
  // guarantees (the installed families appear, marked system) and drive the search with one this machine really
  // has, so the check passes on every platform.
  check('the picker lists the installed families', picker.count > 1, `${picker.count} families: ${picker.first?.join(', ')}`)
  check('installed families are marked as system fonts', picker.hasSystemBadge, picker.badges.join(','))
  check('Inter stays listed first', picker.first?.[0] === 'Inter', picker.first?.join(', '))

  // Any installed family works; Georgia when the machine has it, else the first non-bundled one.
  const target = picker.all.find((name) => /georgia/i.test(name)) ?? picker.all.find((name) => name !== 'Inter')
  if (target) {
    await page.locator('.op-font-picker-search').fill(target)
    await page.waitForTimeout(300)
    const filtered = await page.evaluate(() =>
      [...document.querySelectorAll('.op-font-picker-row .op-font-picker-name')].map((n) => n.textContent.trim()))
    check('searching finds an installed family', filtered.includes(target), filtered.join(', '))

    // Choosing it sets the layer's family, which is what the renderer draws from. The name is matched exactly:
    // a substring match would take "DejaVu Sans Mono" for "DejaVu Sans".
    const row = page.locator('.op-font-picker-row').filter({
      has: page.locator('.op-font-picker-name', { hasText: new RegExp(`^${escapeRegExp(target)}$`) }),
    })
    await row.first().click()
    await page.waitForTimeout(400)
    const applied = await page.evaluate(() => {
      const node = window.smokeEditor.getSelectedNode()
      return { family: node?.fontFamily, style: node?.fontStyle }
    })
    check('choosing an installed family sets it on the layer', applied.family === target, JSON.stringify(applied))
  } else {
    check('the machine has an installed family to search for', false, 'only Inter is installed')
  }

  const realErrors = errors.filter((e) => !/Failed to load resource|favicon/i.test(e))
  check('no console errors', realErrors.length === 0, realErrors.slice(0, 2).join(' | '))
} finally {
  await browser.close()
  server.close()
}

console.log(failed ? 'FAILED' : 'PASSED')
process.exit(failed ? 1 : 0)
