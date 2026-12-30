import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

function listFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listFiles(full))
    else out.push(full)
  }
  return out
}

test('desktop Preview mode is completely removed from src/', () => {
  assert.equal(existsSync('src/editor/PreviewPill.vue'), false)
  const forbidden = [
    'PreviewPill',
    'enterPreview',
    'exitPreview',
    'resetPreview',
    'togglePreview',
    'isPreviewing',
    'TOGGLE_PREVIEW',
    'op-preview-mode',
    'op-preview-pill',
  ]
  for (const file of listFiles('src')) {
    const text = readFileSync(file, 'utf8')
    for (const token of forbidden) {
      assert.equal(text.includes(token), false, `${file} must not contain ${token}`)
    }
  }
})

test('PresentView fills full .op-shell and hides sidebar, canvas, and DesignPanel', () => {
  const shell = readFileSync('src/editor/Shell.vue', 'utf8')
  const mainIdx = shell.indexOf('<main v-show="!presentOpen" class="op-canvas">')
  const designIdx = shell.indexOf('<DesignPanel v-if="!previewOnly" v-show="!presentOpen" />')
  const presentIdx = shell.indexOf('<PresentView v-if="presentOpen"')
  assert.ok(mainIdx !== -1, 'main.op-canvas must hide via v-show="!presentOpen"')
  assert.ok(designIdx !== -1, 'DesignPanel must remain gated by !previewOnly and hide via v-show="!presentOpen"')
  assert.ok(presentIdx > designIdx, 'PresentView must be a direct child of .op-shell after DesignPanel')
  assert.match(shell, /function openPresent\(\): void \{[\s\S]*?activeEl\.blur\(\)[\s\S]*?presentOpen\.value = true/)

  const css = readFileSync('src/styles.css', 'utf8')
  assert.match(css, /\.op-shell \.op-present-root\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/)
  assert.match(css, /\.op-shell \.op-present-controls\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*max\(16px,\s*env\(safe-area-inset-bottom\)\);[^}]*left:\s*50%;[^}]*transform:\s*translateX\(-50%\);/)
  assert.match(css, /\.theme-light \.op-shell \.op-present-controls\s*\{/)
})

test('mobile read-only mode provides a touch-friendly Present button and blocks OPEN_LINK', () => {
  const shell = readFileSync('src/editor/Shell.vue', 'utf8')
  assert.match(shell, /v-if="previewOnly"[\s\S]*?class="op-preview-present-btn"[\s\S]*?@click="openPresent"/)
  assert.match(shell, /<ConnectionLayer v-if="!previewOnly && prototypeMode"/)
  assert.match(shell, /<DesignPanel v-if="!previewOnly"/)

  const present = readFileSync('src/editor/prototype/present/PresentView.vue', 'utf8')
  assert.match(present, /if \(act\.type === 'OPEN_LINK'\)\s*\{\s*if \(props\.mobile\) return/)
  assert.match(present, /'is-mobile': Boolean\(mobile\)/)

  const css = readFileSync('src/styles.css', 'utf8')
  assert.match(css, /\.op-shell \.op-preview-present-btn\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/)
  assert.match(css, /\.op-shell \.op-present-root\.is-mobile \.op-present-controls button/)
})
