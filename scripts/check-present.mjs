// Present layout check: drives the built editor in Chromium with a tall screen in a window shorter than it, and
// asserts that the top is reachable, the wheel scrolls the screen (so ON_SCROLL fires), and that the sticky top
// bar, the docked bottom bar and the MAX chip stay on screen. Run after `npm run build`.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'
import { createDocumentGraph } from '@open-pencil/core'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { writeNodeInteractions, writeNodeScrollSettings, writePagePrototypeData } from '../src/editor/prototype/persist.ts'

const paint = (r, g, b) => [{ type: 'SOLID', color: { r, g, b, a: 1 }, opacity: 1, visible: true }]

async function fixture(device) {
  const graph = createDocumentGraph()
  const page = graph.getPages()[0]
  const tall = graph.createNode('FRAME', page.id, { name: 'Tall', width: 390, height: 1400, fills: paint(1, 1, 1) })
  const layer = (name, props, behavior) => {
    const node = graph.createNode('RECTANGLE', tall.id, { name, ...props })
    if (behavior) writeNodeScrollSettings(graph, node.id, { scrollBehavior: behavior })
    return node
  }
  // Grey bands, so a scrolled screen looks different from an unscrolled one.
  layer('Band', { x: 0, y: 200, width: 390, height: 40, fills: paint(0.5, 0.5, 0.5) })
  layer('Top', { x: 0, y: 0, width: 390, height: 60, fills: paint(1, 0, 0) }, 'STICKY_SCROLLS')
  layer('Bottom', { x: 0, y: 1340, width: 390, height: 60, fills: paint(0, 0, 1), verticalConstraint: 'MAX' }, 'FIXED')
  layer('Chip', { x: 330, y: 1270, width: 40, height: 40, fills: paint(0, 1, 0), horizontalConstraint: 'MAX', verticalConstraint: 'MAX' }, 'FIXED')
  // A FIXED badge with a later, scrolling layer drawn over it.
  layer('Badge', { x: 20, y: 100, width: 40, height: 40, fills: paint(0, 1, 1) }, 'FIXED')
  const over = layer('Over', { x: 20, y: 100, width: 40, height: 40, fills: paint(1, 0, 1) })
  const sheet = graph.createNode('FRAME', page.id, { name: 'Sheet', x: 600, width: 100, height: 100, fills: paint(1, 1, 0) })
  writeNodeInteractions(graph, over.id, [{
    id: 'covered',
    trigger: { type: 'ON_CLICK' },
    action: { type: 'OPEN_OVERLAY', destinationId: sheet.id },
    animation: { type: 'INSTANT', durationMs: 0, easing: 'LINEAR' },
  }])
  writeNodeInteractions(graph, tall.id, [{
    id: 'scrolled',
    trigger: { type: 'ON_SCROLL', scrollThresholdPx: 100 },
    action: { type: 'OPEN_OVERLAY', destinationId: sheet.id },
    animation: { type: 'INSTANT', durationMs: 0, easing: 'LINEAR' },
  }])
  if (device) writePagePrototypeData(graph, page.id, { flows: [], settings: { devicePreset: device } })
  return Buffer.from(await exportFigFile(graph))
}

// An ON_CLICK NAVIGATE layer in a 1200px screen, clicked with the mouse below.
async function navigateFixture(behavior) {
  const graph = createDocumentGraph()
  const page = graph.getPages()[0]
  const long = graph.createNode('FRAME', page.id, { name: 'Long', width: 390, height: 1200, fills: paint(1, 1, 1) })
  const badge = graph.createNode('RECTANGLE', long.id, { name: 'Badge', x: 20, y: 500, width: 80, height: 60, fills: paint(0, 1, 1) })
  if (behavior !== 'SCROLLS') writeNodeScrollSettings(graph, badge.id, { scrollBehavior: behavior })
  const next = graph.createNode('FRAME', page.id, { name: 'Next', x: 600, width: 390, height: 844, fills: paint(1, 1, 0) })
  writeNodeInteractions(graph, badge.id, [{
    id: 'go',
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: next.id },
    animation: { type: 'INSTANT', durationMs: 0, easing: 'LINEAR' },
  }])
  return Buffer.from(await exportFigFile(graph))
}

const BEHAVIORS = ['SCROLLS', 'FIXED', 'STICKY_SCROLLS']
const fixtures = { ...Object.fromEntries(await Promise.all(BEHAVIORS.map(async (b) => [b, await navigateFixture(b)]))), fit: await fixture('None (fit frame)'), phone: await fixture(null) }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.json': 'application/json' }
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/present.fig') return res.writeHead(200).end(fixtures[url.searchParams.get('device')])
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

const ck = await getCanvasKit()
let failed = false
function check(name, cond, detail) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failed = true
}

const browser = await chromium.launch()

async function pixel(page, x, y) {
  const image = ck.MakeImageFromEncoded(await page.screenshot({ clip: { x, y, width: 1, height: 1 } }))
  const [r, g, b] = image.readPixels(0, 0, {
    width: 1, height: 1, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB,
  })
  image.delete()
  // Scaled layers are filtered, so a solid colour can read a few levels off.
  return [r, g, b].map((channel) => (channel > 240 ? 255 : channel < 15 ? 0 : channel)).join()
}

/** The part of the Present screen inside the window: what the user can see of it. */
const layout = (page) => page.evaluate(() => {
  const root = document.querySelector('.op-present-root').getBoundingClientRect()
  const view = document.querySelector('.op-present-viewport')
  const r = view.getBoundingClientRect()
  const frame = document.querySelector('.op-present-frame').getBoundingClientRect()
  return {
    root: { left: root.left, top: root.top, right: root.right, bottom: root.bottom },
    view: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    frame: { left: frame.left, top: frame.top, width: frame.width, height: frame.height },
    scrollTop: view.scrollTop,
    overlay: Boolean(document.querySelector('.op-present-overlay-card')),
  }
})

async function run(device, zoom, size) {
  console.log(`\n${device === 'fit' ? 'None (fit frame)' : 'inferred iPhone 14'}, ${zoom}, window ${size.width}×${size.height}`)
  const page = await browser.newPage({ viewport: size })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${base}/smoke/present.html?device=${device}`)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 })
  await page.keyboard.press('ControlOrMeta+Shift+Enter')
  await page.waitForSelector('.op-present-img')
  // The start notice would sit over the pixels sampled below; a click dismisses it.
  const toast = page.locator('.op-present-toast')
  if (await toast.isVisible()) await toast.click()
  if (zoom === '100%') await page.keyboard.press('Shift+Digit1')
  await page.waitForTimeout(500)

  const start = await layout(page)
  const inside = start.view.top >= start.root.top && start.view.left >= start.root.left &&
    start.view.bottom <= start.root.bottom + 0.5 && start.view.right <= start.root.right + 0.5
  check('the whole screen viewport is inside the Present view', inside, JSON.stringify({ view: start.view, root: start.root }))
  check('the top of the frame is not clipped', start.frame.top >= start.root.top && start.frame.left >= start.root.left,
    `frame top ${start.frame.top}`)

  const toolbar = await page.evaluate(() => document.querySelector('.op-present-controls').getBoundingClientRect().top)
  check('the toolbar is below the screen', toolbar >= start.view.bottom, `toolbar top ${toolbar}, screen bottom ${start.view.bottom}`)

  const scale = start.frame.width / 390
  const cx = (start.view.left + start.view.right) / 2
  const scrollable = await page.evaluate(() => {
    const v = document.querySelector('.op-present-viewport')
    return v.scrollHeight - v.clientHeight
  })
  const badge = await pixel(page, start.view.left + 40 * scale, start.view.top + 120 * scale)
  check(scrollable > 100 ? 'the FIXED badge is on top before any scroll' : 'a frame that cannot scroll keeps its layer order',
    badge === (scrollable > 100 ? '0,255,255' : '255,0,255'), badge)
  await page.mouse.click(start.view.left + 40 * scale, start.view.top + 120 * scale)
  await page.waitForTimeout(300)
  const tapped = (await layout(page)).overlay
  check(scrollable > 100 ? 'the badge takes the click from the layer under it' : 'the layer on top takes the click',
    tapped === !(scrollable > 100), `overlay ${tapped}`)
  if (tapped) await page.keyboard.press('Escape')
  if (scrollable > 100) {
    await page.mouse.move(cx, (start.view.top + start.view.bottom) / 2)
    await page.mouse.wheel(0, 500)
    await page.waitForTimeout(700)
    const after = await layout(page)
    check('the wheel scrolls the screen', after.scrollTop > 100, `scrollTop ${after.scrollTop}`)
    check('ON_SCROLL fired', after.overlay)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
    const view = (await layout(page)).view
    const top = await pixel(page, view.left + 4, view.top + 4)
    check('the sticky top bar stays at the top', top === '255,0,0', top)
    check('the FIXED bottom bar stays at the bottom', await pixel(page, view.left + 20, view.bottom - 10) === '0,0,255')
    // The chip keeps its distance from the right (20) and bottom (90) edges.
    check('the MAX chip stays docked', await pixel(page, view.right - 40 * scale, view.bottom - 110 * scale) === '0,255,0')
    await page.keyboard.press('r')
    await page.waitForTimeout(400)
    check('Restart returns the screen to the top', (await layout(page)).scrollTop === 0)
    if (zoom === '100%') {
      await page.mouse.move(cx, (view.top + view.bottom) / 2)
      await page.mouse.wheel(0, 500)
      await page.waitForTimeout(500)
      await page.keyboard.press('Escape')
      await page.keyboard.press('Shift+Digit0')
      await page.waitForTimeout(500)
      const fitted = await layout(page)
      const bottom = await pixel(page, fitted.view.left + 20, fitted.view.bottom - 10)
      check('the bottom bar stays at the bottom after switching to fit', bottom === '0,0,255',
        `${bottom}, scrollTop ${fitted.scrollTop}`)
    }
  } else {
    check('a screen that cannot scroll is shown whole', start.frame.height <= start.view.bottom - start.view.top + 0.5,
      `frame ${start.frame.height}, view ${start.view.bottom - start.view.top}`)
  }
  check('no page errors', errors.length === 0, errors.join('; '))
  await page.close()
}

async function clickBadge(behavior, zoom, scrolled) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } })
  await page.goto(`${base}/smoke/present.html?device=${behavior}`)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 })
  await page.keyboard.press('ControlOrMeta+Shift+Enter')
  await page.waitForSelector('.op-present-img')
  const toast = page.locator('.op-present-toast')
  if (await toast.isVisible()) await toast.click()
  if (zoom === '100%') await page.keyboard.press('Shift+Digit1')
  await page.waitForTimeout(500)
  const start = await layout(page)
  if (scrolled) {
    await page.mouse.move((start.view.left + start.view.right) / 2, (start.view.top + start.view.bottom) / 2)
    await page.mouse.wheel(0, 250)
    await page.waitForTimeout(500)
  }
  const { view, scrollTop } = await layout(page)
  const scale = start.frame.width / 390
  // Where the badge is drawn: it stays put when FIXED and moves with the screen otherwise (it has not stuck yet).
  const y = behavior === 'FIXED' ? 530 : 530 - scrollTop
  const at = { x: view.left + 60 * scale, y: view.top + y * scale }
  const drawn = await pixel(page, at.x, at.y)
  await page.mouse.click(at.x, at.y)
  await page.waitForTimeout(500)
  const shown = await page.locator('.op-present-frame .op-present-img').first().getAttribute('alt')
  check(`${behavior} badge, ${zoom}, ${scrolled ? `scrolled ${scrollTop}px` : 'not scrolled'}: a mouse click navigates`,
    drawn === '0,255,255' && shown === 'Next' && (!scrolled || scrollTop > 100), `pixel ${drawn}, shows ${shown}`)
  await page.close()
}

try {
  for (const behavior of BEHAVIORS) {
    for (const zoom of ['fit', '100%']) {
      for (const scrolled of [false, true]) await clickBadge(behavior, zoom, scrolled)
    }
  }
  for (const device of ['fit', 'phone']) {
    for (const zoom of ['fit', '100%']) await run(device, zoom, { width: 1024, height: 700 })
  }
  for (const zoom of ['fit', '100%']) await run('fit', zoom, { width: 360, height: 700 })
  await run('phone', '100%', { width: 640, height: 700 })
} finally {
  await browser.close()
  server.close()
}
process.exit(failed ? 1 : 0)
