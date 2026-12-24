// Icons section check (spec 44): drives the built editor in Chromium and asserts the three findings from the live
// re-test — "Swap icon" opens a usable search panel, the tint really changes the icon and undoes, and the section's
// controls are styled rather than bare text.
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

/** The icon's own colour. Iconify icons paint some sets with a stroke and others with a fill, so both are read. */
const iconStroke = () => page.evaluate(() => {
  const graph = window.smokeEditor.graph
  let found = null
  const read = (color) => (color ? { r: Math.round(color.r * 255), g: Math.round(color.g * 255), b: Math.round(color.b * 255) } : null)
  const walk = (node) => {
    if (found) return
    for (const paint of [...(node.fills ?? []), ...(node.strokes ?? [])]) {
      const color = read(paint.color)
      if (color) { found = color; return }
    }
    for (const child of graph.getChildren(node.id)) walk(child)
  }
  walk(graph.getNode(window.iconId))
  return found
})

const iconBox = () => page.evaluate(() => {
  const node = window.smokeEditor.graph.getNode(window.iconId)
  return { name: node.name, x: node.x, y: node.y, width: node.width, height: node.height }
})

try {
  await page.goto(`${base}/smoke/index.html`)
  await page.waitForFunction(() => window.smokeReady === true, null, { timeout: 30_000 })
  const inserted = await page.evaluate(async () => {
    await window.smoke.blankRoundTrip()
    const editor = window.smokeEditor
    const id = await editor.insertIcon('lucide:star', { r: 0, g: 0, b: 0, a: 1 })
    window.iconId = id
    editor.select([id])
    return !!id
  })
  check('an icon can be inserted', inserted)
  await page.waitForTimeout(600)

  const start = await iconBox()
  check('the Icon section renders for the icon', (await page.locator('.op-icon-section').count()) > 0)

  // 1. "Swap icon" opens a search panel that is inside the viewport and the panel, not off the page bottom.
  await page.locator('.op-icon-section').scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  await page.locator('button', { hasText: 'Swap icon' }).click()
  await page.waitForTimeout(700)
  const opened = await page.evaluate(() => {
    const panel = document.querySelector('.op-icon-swap')
    if (!panel) return { open: false }
    const r = panel.getBoundingClientRect()
    const design = document.querySelector('.op-design').getBoundingClientRect()
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Swap icon')
    const br = button.getBoundingClientRect()
    return {
      open: true,
      inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth,
      insidePanel: r.top >= design.top && r.bottom <= design.bottom,
      // It opens under its button, not somewhere else on the page.
      underButton: Math.abs(r.top - br.bottom) < 40,
      hasSearch: !!panel.querySelector('input[aria-label="Search icons"]'),
      width: Math.round(r.width),
      parentPositioned: getComputedStyle(panel.parentElement).position !== 'static',
    }
  })
  check('Swap icon opens the panel', opened.open === true)
  check('the swap panel is inside the viewport', opened.inViewport === true)
  check('the swap panel stays inside the Design panel', opened.insidePanel === true)
  check('the swap panel opens under its button', opened.underButton === true)
  check('the swap panel is anchored, not floating off the page', opened.parentPositioned === true)
  check('the swap panel has a search field', opened.hasSearch === true)
  check('the swap panel is wide enough to read', (opened.width ?? 0) >= 200, `${opened.width}px`)

  // 2. Typing filters the results, and Escape closes without applying.
  await page.locator('.op-icon-swap input[aria-label="Search icons"]').fill('heart')
  await page.waitForTimeout(1500)
  const results = await page.evaluate(() =>
    [...document.querySelectorAll('.op-icon-swap .op-add-item span')].map((s) => s.textContent.trim()))
  check('searching filters to matching icons',
    results.length > 0 && results.every((n) => n.toLowerCase().includes('heart')),
    results.slice(0, 3).join(', ') || 'none')
  const beforeEscape = await iconBox()
  await page.locator('.op-icon-swap input[aria-label="Search icons"]').press('Escape')
  await page.waitForTimeout(400)
  const afterEscape = await page.evaluate(() => ({ open: !!document.querySelector('.op-icon-swap') }))
  const afterEscapeBox = await iconBox()
  check('Escape closes the swap panel', afterEscape.open === false)
  check('Escape applies nothing', afterEscapeBox.name === beforeEscape.name, afterEscapeBox.name)

  // 3. Choosing a result swaps the icon, keeping its position and size.
  await page.locator('button', { hasText: 'Swap icon' }).click()
  await page.waitForTimeout(700)
  await page.locator('.op-icon-swap input[aria-label="Search icons"]').fill('heart')
  await page.waitForTimeout(1500)
  await page.locator('.op-icon-swap .op-add-item').first().click()
  await page.waitForTimeout(2500)
  const swapped = await iconBox()
  check('choosing an icon swaps it', swapped.name !== start.name, `${start.name} → ${swapped.name}`)
  check('the swap keeps the position', swapped.x === start.x && swapped.y === start.y,
    `${start.x},${start.y} → ${swapped.x},${swapped.y}`)
  check('the swap keeps the size', swapped.width === start.width && swapped.height === start.height,
    `${start.width}×${start.height} → ${swapped.width}×${swapped.height}`)
  check('the swap panel closes after choosing', (await page.locator('.op-icon-swap').count()) === 0)

  // 4. The tint changes the icon on the canvas, and undo restores it.
  await page.evaluate(() => window.smokeEditor.select([window.iconId]))
  await page.waitForTimeout(400)
  const tintStart = await iconStroke()
  const hex = page.locator('.op-icon-section .op-hex').first()
  check('the Icon section has a colour field', (await hex.count()) > 0)
  if (await hex.count()) {
    await hex.click()
    await hex.fill('FF0000')
    await hex.press('Enter')
    await page.waitForTimeout(800)
    const tinted = await iconStroke()
    check('the tint changes the icon colour', tinted?.r === 255 && tinted?.g === 0 && tinted?.b === 0,
      `${JSON.stringify(tintStart)} → ${JSON.stringify(tinted)}`)
    await page.evaluate(() => window.smokeEditor.undo.undo())
    await page.waitForTimeout(600)
    const undone = await iconStroke()
    check('undo restores the icon colour', JSON.stringify(undone) === JSON.stringify(tintStart),
      `${JSON.stringify(tinted)} → ${JSON.stringify(undone)}`)
  }

  // 5. The section's links are styled, not bare text.
  const styled = await page.evaluate(() => {
    const button = [...document.querySelectorAll('.op-icon-section .op-text-btn')][0]
    if (!button) return null
    const cs = getComputedStyle(button)
    return { cursor: cs.cursor, color: cs.color, padding: parseFloat(cs.paddingTop), background: cs.backgroundColor }
  })
  check('the text buttons are styled', styled?.cursor === 'pointer' && styled?.padding >= 1,
    JSON.stringify(styled))

  // 6. The swap search takes focus on opening, so typing filters instead of reaching the canvas, and Escape closes
  //    it without dropping the selection (the 0.6.2-beta.1 report).
  await page.locator('.op-icon-section').scrollIntoViewIfNeeded()
  await page.locator('button', { hasText: 'Swap icon' }).click()
  await page.waitForTimeout(700)
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName)
  check('opening the swap search focuses it', focused === 'Search icons', focused)
  // The field keeps the last query by design, so clear it before typing (an earlier step left "heart").
  await page.locator('.op-icon-swap input[aria-label="Search icons"]').fill('')
  await page.keyboard.type('he')
  await page.waitForTimeout(300)
  const typed = await page.evaluate(() => document.querySelector('.op-icon-swap input[aria-label="Search icons"]')?.value ?? null)
  check('typing reaches the search field', typed === 'he', typed)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const closed = await page.evaluate(() => ({
    open: !!document.querySelector('.op-icon-swap'),
    selected: window.smokeEditor.getSelectedNodes().length,
  }))
  check('Escape closes the search and keeps the selection',
    closed.open === false && closed.selected > 0, JSON.stringify(closed))

  // 7. Previews carry the panel's colour, so they are not black on the dark panel.
  const painted = await page.evaluate(() => {
    const img = document.querySelector('.op-icon-section .op-icon-preview')
    const src = img?.getAttribute('src')
    return src ? decodeURIComponent(src).includes('color=') : false
  })
  check('the icon preview carries a colour, not black', painted === true, String(painted))

  // 8. An empty field prompts for a query, and only a query with no hits says nothing matched. The field kept the
  //    last query by design, so it is cleared after opening.
  await page.locator('button', { hasText: 'Swap icon' }).click()
  await page.waitForTimeout(500)
  const field = page.locator('.op-icon-swap input[aria-label="Search icons"]')
  await field.fill('')
  await page.waitForTimeout(600)
  const blank = await page.evaluate(() => {
    const panel = document.querySelector('.op-icon-swap')
    return { status: panel?.querySelector('.op-icon-status')?.textContent?.trim() ?? null, text: panel?.textContent ?? '' }
  })
  check('an empty query prompts instead of claiming no match',
    !/No icons match/.test(blank.text) && /Type to search/.test(blank.status ?? ''), blank.status ?? 'none')

  await field.fill('zzzznotanicon')
  await page.waitForTimeout(2200)
  const miss = await page.evaluate(() => document.querySelector('.op-icon-swap .op-icon-status')?.textContent?.trim() ?? null)
  check('a query with no hits says so', /No icons match/.test(miss ?? ''), miss ?? 'none')

  // Clearing it returns to the prompt, not the no-match line.
  await field.fill('')
  await page.waitForTimeout(600)
  const cleared = await page.evaluate(() => document.querySelector('.op-icon-swap .op-icon-status')?.textContent?.trim() ?? null)
  check('clearing the query returns to the prompt', /Type to search/.test(cleared ?? ''), cleared ?? 'none')
  await page.keyboard.press('Escape')

  // 9. The swap panel stays inside the Design panel and clears the status bar at the narrow window sizes QA used
  //    (0.6.2-beta.3, N1). The panel was clipped 8-10px on the left and its last row sat behind the status bar.
  for (const [w, h] of [[1920, 1040], [1366, 728], [1024, 700]]) {
    await page.setViewportSize({ width: w, height: h })
    await page.waitForTimeout(400)
    await page.evaluate(() => {
      const field = document.querySelector('.op-icon-swap input[aria-label="Search icons"]')
      if (field) field.value = ''
    })
    await page.locator('.op-icon-section').scrollIntoViewIfNeeded()
    const open = await page.evaluate(() => !!document.querySelector('.op-icon-swap'))
    if (!open) await page.locator('button', { hasText: 'Swap icon' }).click()
    await page.waitForTimeout(500)
    await page.locator('.op-icon-swap input[aria-label="Search icons"]').fill('heart')
    await page.waitForTimeout(1700)
    const fit = await page.evaluate(() => {
      const panel = document.querySelector('.op-icon-swap')
      const design = document.querySelector('.op-design')
      const results = document.querySelector('.op-icon-results')
      results.scrollTop = results.scrollHeight
      const items = [...document.querySelectorAll('.op-icon-swap .op-add-item')]
      const last = items.at(-1)
      const pr = panel.getBoundingClientRect(), dr = design.getBoundingClientRect(), lr = last.getBoundingClientRect()
      const hit = document.elementFromPoint(Math.round(lr.left + lr.width / 2), Math.round(lr.top + lr.height / 2))
      return {
        clippedLeft: Math.round(dr.left - pr.left),
        overflowsRight: Math.round(pr.right - dr.right),
        lastClearOfBar: lr.bottom <= dr.bottom - 1,
        clickable: !!hit && (last === hit || last.contains(hit)),
      }
    })
    check(`the swap panel fits the ${w}x${h} window`,
      fit.clippedLeft === 0 && fit.overflowsRight <= 0, JSON.stringify(fit))
    check(`the last result is clear of the status bar and clickable at ${w}x${h}`,
      fit.lastClearOfBar && fit.clickable, JSON.stringify(fit))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
  }
  await page.setViewportSize({ width: 1400, height: 950 })

  await page.screenshot({ path: 'build/icon-section.png' })
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
  server.close()
}

process.exit(failed ? 1 : 0)
