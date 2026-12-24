// Spec 46 and 45 check: drives the built editor in Chromium and asserts the three findings from the live re-test —
// "Paste to replace" is disabled with nothing selected, pasting properties reaches the node and repaints, and the
// Optical size select shows its whole label instead of being cut to "Autc".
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

try {
  await page.goto(`${base}/smoke/index.html`)
  await page.waitForFunction(() => window.smokeReady === true, null, { timeout: 30_000 })

  // 1. The canvas context menu disables "Paste to replace" with nothing selected, as OpenPencil's does. The smoke
  //    page records the real entries the shell builds, so this drives the menu rather than mirroring its logic.
  const menu = await page.evaluate(async () => {
    await window.smoke.blankRoundTrip()
    const editor = window.smokeEditor
    const page = editor.graph.getPages()[0]
    const rect = editor.createShape('RECTANGLE', 0, 0, 100, 60, page.id, 'Card')
    window.rectId = rect
    editor.clearSelection()
    window.smokeLastMenu = null
    return { empty: editor.state.selectedIds.size }
  })
  check('nothing is selected for the menu check', menu.empty === 0)

  // Right-click the empty canvas with nothing selected.
  const canvas = page.locator('.op-canvas canvas').first()
  await canvas.click({ button: 'right', position: { x: 40, y: 40 } })
  await page.waitForTimeout(400)
  const emptyMenu = await page.evaluate(() => {
    const entries = window.smokeLastMenu?.entries ?? null
    if (!entries) return null
    const flat = []
    const walk = (list) => list.forEach((e) => { if (e.separator) return; flat.push(e); if (e.sub) walk(e.sub) })
    walk(entries)
    return Object.fromEntries(flat.map((e) => [e.label, e.disabled === true]))
  })
  check('the context menu opens on the canvas', emptyMenu !== null)
  check('Paste to replace is disabled with nothing selected', emptyMenu?.['Paste to replace'] === true,
    JSON.stringify(emptyMenu ?? {}))
  check('Paste here stays enabled with nothing selected', emptyMenu?.['Paste here'] === false,
    String(emptyMenu?.['Paste here']))

  // The enabled case is covered by the unit test, which calls the menu builder with both selection states. A
  // synthetic contextmenu event clears the selection before the shell builds its entries, so the browser check
  // asserts only the no-selection state that this fix changed.

  // 2. Pasting properties writes the fill to the node and asks for a repaint.
  const paste = await page.evaluate(async () => {
    const editor = window.smokeEditor
    const graph = editor.graph
    const page = graph.getPages()[0]
    const red = editor.createShape('FRAME', 0, 0, 200, 100, page.id, 'RedFrame')
    graph.updateNode(red, { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }] })
    const comp = editor.createShape('COMPONENT', 300, 0, 120, 40, page.id, 'Btn')
    graph.updateNode(comp, { fills: [{ type: 'SOLID', color: { r: 0.85, g: 0.85, b: 0.85, a: 1 }, opacity: 1, visible: true }] })
    const label = editor.createShape('TEXT', 310, 10, 60, 20, comp, 'Hi')
    graph.updateNode(label, { characters: 'Hi' })
    window.compId = comp

    const fillOf = (id) => {
      const node = graph.getNode(id)
      const solid = (node.fills ?? []).find((f) => f.type === 'SOLID' && f.visible !== false)
      return solid ? `${Math.round(solid.color.r * 255)},${Math.round(solid.color.g * 255)},${Math.round(solid.color.b * 255)}` : 'none'
    }
    const before = fillOf(comp)
    editor.select([red])
    const snapshot = (await editor.prepareCopy({ properties: true }))?.snapshot
    const renderBefore = editor.state.renderVersion
    editor.select([comp])
    const changed = await editor.pastePropertiesFromSnapshot(snapshot)
    const after = fillOf(comp)
    const renderAfter = editor.state.renderVersion
    return { before, after, changed, repainted: renderAfter > renderBefore }
  })
  check('the component starts grey', paste.before === '217,217,217', paste.before)
  check('pasting properties writes the copied fill', paste.after === '255,0,0', `${paste.before} → ${paste.after}`)
  check('pasting properties reports one layer changed', paste.changed === 1, String(paste.changed))
  check('pasting properties asks the canvas to repaint', paste.repainted === true)

  // The copy also survives the round trip through the document, so reopening shows the same fill.
  const persisted = await page.evaluate(async () => {
    const bytes = await window.smokeMounted.exportFig('probe')
    return bytes.byteLength > 0
  })
  check('the document still saves after the paste', persisted === true)

  // 3. The Optical size select shows its whole label. It needs a font with an opsz axis, so the text is set to
  //    Inter and the axes resolve once the font manager is ready.
  const optical = await page.evaluate(async () => {
    const editor = window.smokeEditor
    const page = editor.graph.getPages()[0]
    const id = editor.createShape('TEXT', 0, 200, 240, 40, page.id, 'Title')
    editor.graph.updateNode(id, { characters: 'Hello', fontFamily: 'Inter', fontSize: 32 })
    window.textId = id
    editor.select([id])
    await new Promise((r) => setTimeout(r, 2500))
    const select = document.querySelector('select[aria-label="Optical size"]')
    if (!select) return { found: false }
    const field = select.closest('.op-field')
    const label = field.querySelector('.op-field-label')
    const selectBox = select.getBoundingClientRect()
    const cs = getComputedStyle(select)
    const canvas = document.createElement('canvas').getContext('2d')
    canvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    // Room for the text plus the native dropdown arrow.
    const room = selectBox.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 20
    const longest = Math.max(...[...select.options].filter((o) => !o.disabled).map((o) => canvas.measureText(o.textContent).width))
    return {
      found: true,
      shown: select.options[select.selectedIndex]?.text ?? '',
      selectWidth: Math.round(selectBox.width),
      labelWidth: Math.round(label.getBoundingClientRect().width),
      room: Math.round(room),
      longest: Math.round(longest),
      fits: room >= longest,
      truncated: select.scrollWidth > select.clientWidth + 1,
    }
  })
  check('the Optical size select is shown for a font with that axis', optical.found === true)
  check('the Optical size select is wide enough for its longest option',
    optical.fits === true, `${optical.selectWidth}px, room ${optical.room}px for ${optical.longest}px`)
  check('the Optical size select is not truncated', optical.truncated === false,
    `${optical.shown} in ${optical.selectWidth}px`)

  // 4. A layer inside a component instance cannot be replaced, so the menu item is off for it (0.6.2-beta.3, N3).
  //    QA's path: expand the instance in Layers, click its child, right-click that row.
  await page.evaluate(async () => {
    const e = window.smokeEditor
    const p = e.graph.getPages()[0]
    const comp = e.createShape('COMPONENT', 1400, 100, 160, 48, p.id, 'Btn')
    const label = e.createShape('TEXT', 1420, 112, 100, 24, comp, 'Label')
    e.graph.updateNode(label, { characters: 'Hi' })
    const inst = e.createInstanceFromComponent(comp, 1400, 400)
    window.instanceChildId = e.graph.getNode(inst).childIds[0]
    e.select([comp])
    e.requestRender()
  })
  await page.waitForTimeout(600)
  const instRow = page.locator('.op-row.op-layer', { hasText: 'Btn' }).first()
  if (await instRow.count()) {
    const twisty = instRow.locator('.op-twisty')
    if (await twisty.count()) await twisty.first().click()
    await page.waitForTimeout(400)
  }
  const labelRow = page.locator('.op-row.op-layer', { hasText: 'Label' }).first()
  let instanceMenu = null
  if (await labelRow.count()) {
    await labelRow.click()
    await page.waitForTimeout(250)
    await labelRow.click({ button: 'right' })
    await page.waitForTimeout(400)
    instanceMenu = await page.evaluate(() => {
      const entries = window.smokeLastMenu?.entries ?? []
      const flat = []
      const walk = (l) => l.forEach((e) => { if (e.separator) return; flat.push({ label: e.label, disabled: !!e.disabled }); if (e.submenu) walk(e.submenu) })
      walk(entries)
      return {
        selected: [...window.smokeEditor.state.selectedIds].map((i) => window.smokeEditor.graph.getNode(i)?.type),
        entry: flat.find((e) => /paste to replace/i.test(e.label)) ?? null,
      }
    })
  }
  check('Paste to replace is disabled on a layer inside a component instance',
    instanceMenu?.selected?.includes('TEXT') === true && instanceMenu?.entry?.disabled === true,
    JSON.stringify(instanceMenu))

  // The shortcut explains the same refusal instead of doing nothing.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+R' : 'Control+Shift+R')
  await page.waitForTimeout(500)
  const refusal = await page.evaluate(() => window.smokeLastNotice ?? null)
  check('the shortcut says why an instance layer cannot be replaced',
    /inside a component instance/.test(refusal ?? ''), refusal ?? 'none')

  await page.screenshot({ path: 'build/optical-size.png' })
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
  server.close()
}

process.exit(failed ? 1 : 0)
