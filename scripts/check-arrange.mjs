// Auto arrange check: runs every Arrange command in the built editor (build/editor) with the Worker constructor
// throwing, as it does in Obsidian, and asserts that each one moves overlapping layers apart as one undo step.
// Run after `npm run build`.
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

const COMMANDS = ['Spread', 'Compact', 'Pack', 'FlowDown', 'FlowRight', 'TreeDown', 'TreeRight', 'Radial', 'Network']
  .map((name) => `selection.arrange${name}`)

let failed = false
function check(name, cond, detail) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failed = true
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  await page.addInitScript(() => {
    window.Worker = class {
      constructor() {
        throw new DOMException("Failed to construct 'Worker': cross-origin script (as in Obsidian)", 'SecurityError')
      }
    }
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.goto(`http://127.0.0.1:${server.address().port}/smoke/index.html`)
  await page.waitForFunction(() => window.smokeReady === true, null, { timeout: 30_000 })
  const opened = await page.evaluate(() => window.smoke.blankRoundTrip())
  check('the editor opens', opened.ok, opened.error)

  for (const command of COMMANDS) {
    errors.length = 0
    const result = await page.evaluate(async (command) => {
      const editor = window.smokeEditor
      const pageId = editor.state.currentPageId
      for (const id of [...editor.graph.getNode(pageId).childIds]) editor.graph.deleteNode(id)
      const ids = [0, 1, 2, 3].map((i) =>
        editor.graph.createNode('RECTANGLE', pageId, { name: `A${i}`, x: i * 10, y: i * 10, width: 100, height: 80 }).id)
      const boxes = () => ids.map((id) => {
        const { x, y, width, height } = editor.graph.getNode(id)
        return { x, y, width, height }
      })
      const overlaps = (list) => list.some((a, i) => list.slice(i + 1).some((b) =>
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height))
      editor.select(ids)
      const before = JSON.stringify(boxes())
      window.smokeMounted.runCommand(command)
      for (let i = 0; i < 100 && overlaps(boxes()); i++) await new Promise((r) => setTimeout(r, 50))
      const apart = !overlaps(boxes())
      const after = boxes()
      editor.undoAction()
      return { apart, after, undone: JSON.stringify(boxes()) === before }
    }, command)
    check(`${command} moves the layers apart`, result.apart, result.apart ? undefined : errors.join('; ') || JSON.stringify(result.after))
    check(`${command} undoes in one step`, result.apart && result.undone)
    check(`${command} logs no error`, errors.length === 0, errors.join('; '))
  }
  // A flow or tree runs the way its command says, with the layers joined by connectors or not, from the palette
  // command and from the in-plugin `arrange` tool alike.
  for (const [command, mode, direction, axis] of
    [['FlowDown', 'flow', 'TB', 'y'], ['FlowRight', 'flow', 'LR', 'x'], ['TreeDown', 'tree', 'TB', 'y'], ['TreeRight', 'tree', 'LR', 'x']]) {
    for (const [joined, via] of [[true, 'command'], [false, 'command'], [false, 'tool']]) {
      const boxes = await page.evaluate(async ({ command, mode, direction, joined, via }) => {
        const editor = window.smokeEditor
        const pageId = editor.state.currentPageId
        for (const id of [...editor.graph.getNode(pageId).childIds]) editor.graph.deleteNode(id)
        const ids = [0, 1, 2, 3].map((i) =>
          editor.graph.createNode('RECTANGLE', pageId, { name: `A${i}`, x: i * 10, y: i * 10, width: 100, height: 80 }).id)
        if (joined) {
          for (let i = 1; i < ids.length; i++) {
            editor.graph.createNode('CONNECTOR', pageId, {
              connectorStart: { nodeId: ids[i - 1], magnet: 'AUTO' }, connectorEnd: { nodeId: ids[i], magnet: 'AUTO' },
            })
          }
        }
        editor.select(ids)
        const read = () => ids.map((id) => ({ x: editor.graph.getNode(id).x, y: editor.graph.getNode(id).y }))
        const before = JSON.stringify(read())
        if (via === 'tool') {
          const mod = await import(new URL('../build/editor/editor.js', location.href).href)
          await mod.executeEditorTool(editor, 'arrange', { ids, mode, direction })
        } else {
          window.smokeMounted.runCommand(`selection.arrange${command}`)
          for (let i = 0; i < 100 && JSON.stringify(read()) === before; i++) await new Promise((r) => setTimeout(r, 50))
        }
        return read()
      }, { command, mode, direction, joined, via })
      const cross = axis === 'x' ? 'y' : 'x'
      const inOrder = boxes.every((box, i) => i === 0 || (box[axis] > boxes[i - 1][axis] && box[cross] === boxes[0][cross]))
      check(`${command} runs along ${axis}, ${joined ? 'joined' : 'unconnected'}, by ${via}`, inOrder, JSON.stringify(boxes))
    }
  }
} finally {
  await browser.close()
  server.close()
}
process.exit(failed ? 1 : 0)
