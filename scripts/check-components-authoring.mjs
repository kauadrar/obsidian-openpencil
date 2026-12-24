// Component authoring check (spec 40): drives the built editor in Chromium and asserts the four findings from the
// live re-test — the Behaviour "+" opens a usable list, a new variant value appears at once, the conflict message
// wraps, and the variant rows are styled — plus the eight behaviour kinds OpenPencil lists.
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

const values = () => page.evaluate(() =>
  [...document.querySelectorAll('.op-variant-value input')].map((i) => i.value))

try {
  await page.goto(`${base}/smoke/components-authoring.html`)
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 })

  // 1. The authoring sections render for a component set, with its Size property and both values.
  const sections = await page.evaluate(() => ({
    authoring: !!document.querySelector('.op-component-authoring'),
    variants: !!document.querySelector('.op-variants'),
    behaviour: !!document.querySelector('.op-behaviour'),
  }))
  check('the authoring sections render for a component set',
    sections.authoring && sections.variants && sections.behaviour, JSON.stringify(sections))
  check('the Size property lists its declared values', JSON.stringify(await values()) === '["Small","Large"]',
    (await values()).join(', '))

  // 2. The Behaviour "+" opens a list inside the panel, and every item is hit-testable.
  await page.locator('.op-behaviour').scrollIntoViewIfNeeded()
  await page.waitForTimeout(150)
  await page.locator('button[aria-label="Add behaviour"]').click()
  await page.waitForTimeout(250)
  const menu = await page.evaluate(() => {
    const el = document.querySelector('.op-behaviour .op-add-menu')
    if (!el) return { open: false }
    const panel = document.querySelector('.op-design').getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const items = [...el.querySelectorAll('.op-add-item')]
    return {
      open: true,
      items: items.map((b) => b.textContent.trim()),
      insidePanel: r.top >= panel.top && r.bottom <= panel.bottom,
      // Every item must be the element a click at its centre lands on, or the click does nothing.
      allClickable: items.every((b) => {
        const br = b.getBoundingClientRect()
        const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2)
        return hit === b || b.contains(hit)
      }),
      above: el.classList.contains('is-above'),
    }
  })
  check('the Behaviour + opens a list', menu.open === true)
  check('the list offers the eight kinds OpenPencil lists',
    JSON.stringify(menu.items) === JSON.stringify(['Button', 'Text field', 'Textarea', 'Number field', 'Toggle', 'Switch', 'Checkbox', 'Radio']),
    (menu.items ?? []).join(', '))
  check('the list stays inside the panel', menu.insidePanel === true, menu.above ? 'opened upward' : 'opened downward')
  check('every behaviour item is clickable', menu.allClickable === true)

  // Choosing Checkbox, which the first six-kind list never offered, must actually add it.
  await page.locator('.op-add-menu .op-add-item', { hasText: 'Checkbox' }).click()
  await page.waitForTimeout(400)
  const added = await page.evaluate(() => ({
    label: document.querySelector('.op-behaviour .op-prop-note')?.textContent.trim() ?? null,
    states: document.querySelectorAll('.op-states-table tbody tr').length,
  }))
  check('choosing Checkbox adds that behaviour', added.label === 'Checkbox', added.label ?? 'none')
  check('the states table appears for the new behaviour', added.states === 6, `${added.states} rows`)

  // 3. A new variant value appears at once, and a duplicate is refused without adding anything.
  const newValue = page.locator('input[aria-label="New value"]').first()
  await newValue.fill('Medium')
  await newValue.press('Enter')
  await page.waitForTimeout(400)
  check('a new variant value appears without a reload', (await values()).includes('Medium'), (await values()).join(', '))
  const stored = await page.evaluate(() =>
    window.smokeEditor.getComponentSetPropertyDefs(window.smokeSetId).find((d) => d.name === 'Size')?.variantOptions ?? [])
  check('the new value is saved on the property', stored.includes('Medium'), stored.join(', '))

  await newValue.fill('Medium')
  await newValue.press('Enter')
  await page.waitForTimeout(300)
  check('a duplicate value is not added twice', (await values()).filter((v) => v === 'Medium').length === 1,
    (await values()).join(', '))

  // 4. A variant conflict names its variants and the whole message stays readable inside the panel.
  await page.evaluate(() => {
    const e = window.smokeEditor
    const setId = window.smokeSetId
    const variant = [...e.graph.getAllNodes()].find((n) => n.type === 'COMPONENT' && n.parentId === setId)
    e.select([variant.id])
    const cloneId = e.duplicateVariant(variant.id)
    const size = e.getComponentSetPropertyDefs(setId).find((d) => d.name === 'Size')
    e.setVariantPropertyValue(cloneId, size.id, 'Small')
  })
  await page.waitForTimeout(500)
  const diag = await page.evaluate(() => {
    const ul = document.querySelector('.op-variant-diagnostics')
    if (!ul) return { present: false }
    const cs = getComputedStyle(ul)
    return {
      present: true,
      text: ul.textContent.replace(/\s+/g, ' ').trim(),
      whiteSpace: cs.whiteSpace,
      overflowWrap: cs.overflowWrap,
      cut: ul.scrollWidth > ul.clientWidth + 1,
      widerThanPanel: ul.getBoundingClientRect().right > document.querySelector('.op-design').getBoundingClientRect().right + 1,
    }
  })
  check('a variant conflict is reported', diag.present === true)
  // 0.6.2-beta.2: duplicates are named by the values they share, once, instead of "Size=Small / Size=Small".
  check('the conflict names the shared values once',
    /2 variants share Size=Small/.test(diag.text ?? '') && !/Size=Small.*Size=Small/.test(diag.text ?? ''),
    diag.text?.slice(0, 80) ?? 'none')
  // N2 (0.6.2-beta.3): the amber was 1.8:1 on the light panel, so the message was unreadable. Both themes must
  // keep 4.5:1 or more.
  const contrast = await page.evaluate(() => {
    const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return [p[0], p[1], p[2], p[3] ?? 1] }
    const over = (fg, bg) => { const a = fg[3]; return [0, 1, 2].map((i) => Math.round(fg[i] * a + bg[i] * (1 - a))) }
    const lum = (c) => { const s = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }); return 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2] }
    const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b); const [hi, lo] = L1 > L2 ? [L1, L2] : [L2, L1]; return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100 }
    const measure = () => {
      const ul = document.querySelector('.op-variant-diagnostics')
      if (!ul) return null
      const shell = document.querySelector('.op-shell')
      const bg = over(parse(getComputedStyle(ul).backgroundColor), parse(getComputedStyle(shell).backgroundColor))
      return ratio(parse(getComputedStyle(ul).color), bg)
    }
    const light = (() => { document.body.classList.add('theme-light'); return measure() })()
    const dark = (() => { document.body.classList.remove('theme-light'); document.body.classList.add('theme-dark'); return measure() })()
    document.body.classList.remove('theme-dark')
    return { light, dark }
  })
  check('the conflict message reads in the light theme', (contrast.light ?? 0) >= 4.5, `${contrast.light}:1`)
  check('the conflict message reads in the dark theme', (contrast.dark ?? 0) >= 4.5, `${contrast.dark}:1`)
  check('the conflict message wraps instead of being cut',
    diag.whiteSpace === 'normal' && diag.overflowWrap === 'anywhere' && !diag.cut && !diag.widerThanPanel,
    diag.text?.slice(0, 80) ?? 'none')

  // 5. The authoring rows are styled, not stacked as bare inline elements.
  const styled = await page.evaluate(() => {
    const row = document.querySelector('.op-variant-prop')
    const values = document.querySelector('.op-variant-values')
    return row && values
      ? { rowDisplay: getComputedStyle(row).display, valuesDisplay: getComputedStyle(values).display }
      : null
  })
  check('the variant rows use the authoring layout', styled?.rowDisplay === 'flex' && styled?.valuesDisplay === 'flex',
    JSON.stringify(styled))

  await page.screenshot({ path: 'build/components-authoring.png' })
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
  server.close()
}

process.exit(failed ? 1 : 0)
