// Blend mode and shared styles check (spec 42): drives the built editor in Chromium and asserts the three findings
// from the live re-test — the blend select shows PASS_THROUGH instead of going blank, the layer and fill selects
// offer the same modes OpenPencil lists, and the shared style pickers are visible and laid out.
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

// The 18 modes OpenPencil lists, in its order; PASS_THROUGH is the 19th and belongs to containers only.
const OP_MODES = ['Normal', 'Darken', 'Multiply', 'Plus darker', 'Color burn', 'Lighten', 'Screen', 'Plus lighter',
  'Color dodge', 'Overlay', 'Soft light', 'Hard light', 'Difference', 'Exclusion', 'Hue', 'Saturation', 'Color',
  'Luminosity']

const blendSelect = () => page.evaluate(() => {
  const select = document.querySelector('select[aria-label="Blend mode"]')
  if (!select) return null
  const node = window.smokeEditor.getSelectedNode()
  return {
    nodeType: node?.type,
    nodeBlend: node?.blendMode,
    value: select.value,
    shown: select.options[select.selectedIndex]?.text ?? null,
    index: select.selectedIndex,
    options: [...select.options].map((o) => ({ value: o.value, text: o.textContent.trim() })),
  }
})

try {
  await page.goto(`${base}/smoke/blend-shared-styles.html`)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 })

  // 1. A rectangle carries PASS_THROUGH by default, and the select must show it rather than going blank.
  const rect = await blendSelect()
  check('the blend select is present for a rectangle', rect !== null)
  check('the rectangle holds the SDK default blend', rect?.nodeBlend === 'PASS_THROUGH', String(rect?.nodeBlend))
  check('the blend select shows the layer value, not a blank', rect?.index >= 0 && rect?.value === 'PASS_THROUGH',
    `value "${rect?.value}", shown "${rect?.shown}"`)
  check('the shown text is "Pass through"', rect?.shown === 'Pass through', String(rect?.shown))

  // 2. The layer list carries all 18 OpenPencil modes plus Pass through, so every value can be displayed.
  const layerLabels = (rect?.options ?? []).map((o) => o.text).filter((t) => t !== 'Pass through')
  check('the layer list offers all 18 OpenPencil modes',
    OP_MODES.every((m) => layerLabels.includes(m)),
    `${layerLabels.length} modes, missing ${OP_MODES.filter((m) => !layerLabels.includes(m)).join(', ') || 'none'}`)
  check('the layer list offers Pass through', (rect?.options ?? []).some((o) => o.value === 'PASS_THROUGH'))

  // The list is complete for the SDK's union: every BlendMode value has an option.
  const sdkModes = ['NORMAL', 'DARKEN', 'MULTIPLY', 'LINEAR_BURN', 'COLOR_BURN', 'LIGHTEN', 'SCREEN', 'LINEAR_DODGE',
    'COLOR_DODGE', 'OVERLAY', 'SOFT_LIGHT', 'HARD_LIGHT', 'DIFFERENCE', 'EXCLUSION', 'HUE', 'SATURATION', 'COLOR',
    'LUMINOSITY', 'PASS_THROUGH']
  const optionValues = (rect?.options ?? []).map((o) => o.value)
  check('every SDK blend mode has an option', sdkModes.every((m) => optionValues.includes(m)),
    sdkModes.filter((m) => !optionValues.includes(m)).join(', ') || 'all present')

  // Changing the mode still writes to the document.
  await page.selectOption('select[aria-label="Blend mode"]', 'MULTIPLY')
  await page.waitForTimeout(300)
  const multiplied = await page.evaluate(() => window.smokeEditor.getSelectedNode()?.blendMode)
  check('choosing Multiply writes the layer blend', multiplied === 'MULTIPLY', String(multiplied))
  // And back to Pass through, which used to be unreachable from a rectangle because the option was absent.
  const passThroughOption = await page.evaluate(() => {
    const select = document.querySelector('select[aria-label="Blend mode"]')
    return select ? [...select.options].some((o) => o.value === 'PASS_THROUGH') : false
  })
  check('Pass through is offered on a rectangle', passThroughOption)
  if (passThroughOption) {
    await page.selectOption('select[aria-label="Blend mode"]', 'PASS_THROUGH')
    await page.waitForTimeout(300)
    const passed = await page.evaluate(() => window.smokeEditor.getSelectedNode()?.blendMode)
    check('Pass through can be chosen again', passed === 'PASS_THROUGH', String(passed))
  }

  // 3. The fill blend select keeps Pass through out, as the spec requires for fills.
  const fill = await page.evaluate(() => {
    const select = document.querySelector('select[aria-label="Fill blend mode"]')
    if (!select) return null
    return { options: [...select.options].map((o) => o.textContent.trim()), value: select.value }
  })
  check('the fill blend list exists', fill !== null)
  check('the fill blend list has no Pass through', !!fill && !fill.options.includes('Pass through'),
    fill?.options.length ? `${fill.options.length} options` : 'none')
  check('the fill blend list offers all 18 modes',
    !!fill && OP_MODES.every((m) => fill.options.includes(m)),
    fill ? `${fill.options.length} of ${OP_MODES.length}` : 'none')

  // 4. The shared style pickers are visible and laid out, not a collapsed run of text.
  const pickers = await page.evaluate(() => [...document.querySelectorAll('.op-style-picker')].map((p) => {
    const label = p.querySelector('.op-style-label')
    const current = p.querySelector('.op-style-current')
    const select = p.querySelector('.op-style-select')
    const box = p.getBoundingClientRect()
    return {
      label: label?.textContent ?? '',
      current: current?.textContent ?? '',
      display: getComputedStyle(p).display,
      width: Math.round(box.width),
      height: Math.round(box.height),
      // The label and the status must not overlap, or the picker reads as one run-on string.
      overlaps: label && current ? label.getBoundingClientRect().right > current.getBoundingClientRect().left + 1 : false,
      selectWidth: select ? Math.round(select.getBoundingClientRect().width) : 0,
      options: select ? [...select.options].map((o) => o.textContent.trim()) : [],
    }
  }))
  const labels = pickers.map((p) => p.label)
  check('a Fill style picker is shown', labels.includes('Fill style'), labels.join(', ') || 'none')
  check('the Stroke style picker is still shown', labels.includes('Stroke style'), labels.join(', '))
  check('the pickers use a real layout', pickers.every((p) => p.display === 'grid' && p.width > 100),
    pickers.map((p) => `${p.label}:${p.display} ${p.width}px`).join(', '))
  check('a picker label does not overlap its status', pickers.every((p) => !p.overlaps))
  // F2 (0.6.2-beta.2): the select was 73px in a 219px picker, so "None" showed as "N" and a style name as "B".
  // It now spans the picker's row; the name it shows must fit.
  check('every style select is wide enough to read its value',
    pickers.every((p) => p.selectWidth >= 150),
    pickers.map((p) => `${p.label}:${p.selectWidth}px`).join(', '))
  const fillPicker = pickers.find((p) => p.label === 'Fill style')
  check('the Fill style picker lists the document style',
    !!fillPicker && fillPicker.options.includes('Brand/Fill'), fillPicker?.options.join(', ') ?? 'none')
  check('the Fill style picker offers None to detach', !!fillPicker && fillPicker.options.includes('None'))

  // Applying the style through the picker reaches the document.
  await page.evaluate(() => window.smokeEditor.select([window.rectId]))
  await page.waitForTimeout(300)
  const select = page.locator('.op-style-picker select[aria-label="Fill style"]')
  const hasSelect = (await select.count()) > 0
  check('the Fill style picker has a select to choose from', hasSelect)
  if (hasSelect) {
    await select.selectOption({ label: 'Brand/Fill' })
    await page.waitForTimeout(400)
    const applied = await page.evaluate(() => window.smokeEditor.getSelectedNode()?.fillStyleId ?? null)
    check('choosing a style binds it to the layer', applied !== null, String(applied))
  }

  await page.screenshot({ path: 'build/blend-shared-styles.png' })
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
  server.close()
}

process.exit(failed ? 1 : 0)
