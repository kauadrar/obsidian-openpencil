// Spec 34: a drag over the client config snippet selects part of it. Checks the rules that allow selection, in the
// stylesheet and on the element, and runs a real click-and-drag in headless Chromium over the plugin's stylesheet with a
// user-select: none ancestor (as Obsidian's setting rows may have). Needs `npm run build` for the bundle check only.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const css = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')
const main = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8')

test('the snippet is selectable in the stylesheet and on the element', () => {
  assert.match(css, /\.setting-item \.openpencil-mcp-snippet[\s\S]*?user-select: text/)
  assert.match(css, /\.openpencil-mcp-snippet code[\s\S]*?user-select: text/)
  assert.match(main, /pre\.style\.userSelect = 'text'/)
})

test('a drag over the snippet selects part of it, even under a user-select: none ancestor', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } })
    await page.setContent(`<style>${css}</style>
      <div class="setting-item" style="user-select: none"><div class="setting-name">Client config snippet</div>
      <pre class="openpencil-mcp-snippet" id="p" style="user-select: text"><code>{
  "mcpServers": { "openpencil-obsidian": { "command": "node", "args": ["/x/bin/openpencil-mcp.mjs", "--port", "3978"] } }
}</code></pre></div>`)
    const box = await page.locator('#p').boundingBox()
    await page.mouse.move(box.x + 6, box.y + 14)
    await page.mouse.down()
    await page.mouse.move(box.x + 160, box.y + 40, { steps: 8 })
    await page.mouse.up()
    const sel = await page.evaluate(() => String(window.getSelection()))
    assert.ok(sel.length > 0, 'a drag highlights text')
    assert.ok(sel.length < 200, 'only the dragged part is highlighted')
  } finally {
    await browser.close()
  }
})
