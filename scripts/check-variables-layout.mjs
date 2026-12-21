// Layout check for the Variables dialog (spec 39): the modal keeps one width and height while the table is
// filtered, every mode column is fully readable, and the dialog's controls use Obsidian's theme variables.
// Serves the repo the way the smoke test does and drives the built editor bundle in Chromium.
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
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

let failed = false
function check(name, cond, detail) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failed = true
}

const box = () => page.evaluate(() => {
  const modal = document.querySelector('.op-variables-modal')
  const layout = document.querySelector('.op-variables-layout')
  const r = modal.getBoundingClientRect()
  return { w: Math.round(r.width), h: Math.round(r.height), layoutH: Math.round(layout?.getBoundingClientRect().height ?? 0) }
})

try {
  await page.goto(`${base}/smoke/variables-layout.html`)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 })

  // 1. No mode header is cut mid-word: each header renders its full text, and the table scrolls instead of clipping.
  const headers = await page.evaluate(() => {
    const scroll = document.querySelector('.op-variables-scroll')
    return [...document.querySelectorAll('.op-variables-scroll thead th')].map((th) => {
      const r = th.getBoundingClientRect()
      return {
        text: th.textContent.trim(),
        truncated: th.scrollWidth > th.clientWidth + 1,
        beyond: r.right > scroll.getBoundingClientRect().right + 1,
      }
    })
  })
  check('all mode headers render', headers.map((h) => h.text).filter(Boolean).join(', ').includes('Mode 3'),
    headers.map((h) => h.text).filter(Boolean).join(', '))
  check('no mode header is cut mid-word', headers.every((h) => !h.truncated),
    headers.filter((h) => h.truncated).map((h) => h.text).join(', ') || 'none')
  const scrollable = await page.evaluate(() => {
    const scroll = document.querySelector('.op-variables-scroll')
    const over = scroll.scrollWidth > scroll.clientWidth + 1
    if (!over) return { over: false, reveals: true }
    scroll.scrollLeft = scroll.scrollWidth
    const sr = scroll.getBoundingClientRect()
    const last = [...document.querySelectorAll('.op-variables-scroll thead th')].filter((th) => th.textContent.trim()).at(-1)
    return { over: true, reveals: last.getBoundingClientRect().right <= sr.right + 1 }
  })
  check('a wide table scrolls to its last mode', scrollable.reveals,
    scrollable.over ? 'scrolled to the end' : 'fits without scrolling')

  // 2. Filtering to nothing keeps the dialog the same size and shows the empty-state line.
  const before = await box()
  await page.fill('.op-variables-search', 'zzz')
  await page.waitForTimeout(200)
  const after = await box()
  const empty = await page.textContent('.op-variables-empty-line')
  check('the empty state explains the missing rows', empty?.trim() === 'No variables in this collection', empty?.trim())
  check('filtering does not resize the modal', before.w === after.w && before.h === after.h,
    `${before.w}×${before.h} → ${after.w}×${after.h}`)

  // 3. Adding a mode keeps the width, and the new column is still fully readable.
  await page.fill('.op-variables-search', '')
  await page.waitForTimeout(150)
  await page.click('button[aria-label="Add mode"]')
  await page.waitForTimeout(250)
  const grown = await box()
  const headers4 = await page.evaluate(() => {
    const scroll = document.querySelector('.op-variables-scroll')
    scroll.scrollLeft = scroll.scrollWidth
    const sr = scroll.getBoundingClientRect()
    return [...document.querySelectorAll('.op-variables-scroll thead th')]
      .filter((th) => th.textContent.trim())
      .map((th) => ({
        text: th.textContent.trim(),
        truncated: th.scrollWidth > th.clientWidth + 1,
        visible: th.getBoundingClientRect().right <= sr.right + 1,
      }))
  })
  check('adding a mode does not change the modal width', before.w === grown.w, `${before.w} → ${grown.w}`)
  check('the fourth mode header is readable', headers4.some((h) => h.text === 'Mode 4') && headers4.every((h) => !h.truncated),
    headers4.map((h) => h.text).join(', '))

  // 4. Controls follow the theme, not the browser's default light borders.
  const theme = await page.evaluate(() => {
    const input = document.querySelector('.op-variables-search')
    const cs = getComputedStyle(input)
    const button = document.querySelector('.op-variables-toolbar button')
    return { inputBg: cs.backgroundColor, inputBorder: cs.borderTopColor, buttonBg: getComputedStyle(button).backgroundColor }
  })
  check('inputs take the theme surface and border',
    theme.inputBg !== 'rgb(255, 255, 255)' || theme.inputBorder !== 'rgb(118, 118, 118)', JSON.stringify(theme))
  check('buttons take the theme surface', theme.buttonBg !== 'rgb(239, 239, 239)', theme.buttonBg)

  // 5. The switch attribute and Applies when controls exist and write to the document.
  const wiring = await page.evaluate(() => {
    const attrs = [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label'))
    return {
      switchAttribute: attrs.includes('Switch attribute'),
      appliesWhen: attrs.some((a) => a?.startsWith('Applies when for')),
      defaultToggle: !!document.querySelector('input[name="default-mode"]'),
    }
  })
  check('the Switch attribute field is present', wiring.switchAttribute)
  check('each mode has an Applies when control', wiring.appliesWhen)
  check('the default mode can be picked', wiring.defaultToggle)

  await page.fill('input[aria-label="Switch attribute"]', 'data-theme')
  await page.locator('input[aria-label="Switch attribute"]').blur()
  await page.waitForTimeout(200)
  const stored = await page.evaluate(() => window.smokeEditor?.getCollection?.('col:check')?.modeAttribute ?? null)
  check('the switch attribute is saved on the collection', stored === 'data-theme', String(stored))

  await page.selectOption('select[aria-label="Applies when for Mode 3"]', 'custom')
  await page.waitForTimeout(200)
  const conditionField = await page.locator('input[aria-label="Condition for Mode 3"]').count()
  check('choosing Custom CSS reveals a condition field', conditionField === 1, String(conditionField))
  await page.fill('input[aria-label="Condition for Mode 3"]', '[data-theme="dark"]')
  await page.locator('input[aria-label="Condition for Mode 3"]').blur()
  await page.waitForTimeout(200)
  const condition = await page.evaluate(() =>
    window.smokeEditor?.getCollection?.('col:check')?.modes.find((m) => m.name === 'Mode 3')?.condition ?? null)
  check('the condition is saved on the mode', condition === '[data-theme="dark"]', String(condition))

  await page.screenshot({ path: 'build/variables-dialog.png', fullPage: false })
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))

  // 6. The same dialog in a dark theme: text and inputs must stay legible against the modal surface.
  await page.evaluate(() => {
    // The smoke page declares its stand-in variables on <body>, so the dark values must land there too.
    const s = document.body.style
    s.setProperty('--background-primary', '#1e1e1e')
    s.setProperty('--background-secondary', '#262626')
    s.setProperty('--background-modifier-border', '#3a3a3a')
    s.setProperty('--background-modifier-hover', '#333')
    s.setProperty('--text-normal', '#e8e8e8')
    s.setProperty('--text-muted', '#9a9a9a')
    s.setProperty('--interactive-accent', '#8b5cf6')
    s.background = '#111'
  })
  await page.waitForTimeout(200)
  const dark = await page.evaluate(() => {
    const input = document.querySelector('.op-variables-search')
    const label = document.querySelector('.op-variables-label')
    const cs = getComputedStyle(input)
    return {
      inputBg: cs.backgroundColor,
      inputText: cs.color,
      labelText: label ? getComputedStyle(label).color : null,
    }
  })
  const lum = (c) => {
    const [r, g, b] = c.match(/\d+/g).map(Number)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  }
  check('the input follows the dark surface', lum(dark.inputBg) < 0.35, dark.inputBg)
  check('input text stays light on the dark surface', lum(dark.inputText) > 0.6, dark.inputText)
  check('labels stay readable in the dark theme', dark.labelText !== null && lum(dark.labelText) > 0.4, String(dark.labelText))
  await page.screenshot({ path: 'build/variables-dialog-dark.png', fullPage: false })
} finally {
  await browser.close()
  server.close()
}

process.exit(failed ? 1 : 0)
