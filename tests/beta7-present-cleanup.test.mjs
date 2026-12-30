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
  assert.match(shell, /function clearObsidianTooltips\(\): void \{[\s\S]*?activeEl\.blur\(\)[\s\S]*?document\.querySelectorAll\('\.tooltip'\)/)
  assert.match(shell, /function openPresent\(\): void \{[\s\S]*?clearObsidianTooltips\(\)[\s\S]*?presentOpen\.value = true/)
  assert.match(shell, /function closePresent\(\): void \{[\s\S]*?clearObsidianTooltips\(\)[\s\S]*?presentOpen\.value = false/)

  const css = readFileSync('src/styles.css', 'utf8')
  assert.match(css, /\.op-shell \.op-present-root\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;[^}]*background-color:\s*#1e1e1e;/)
  assert.match(css, /\.theme-light \.op-shell \.op-present-root\s*\{[^}]*background-color:\s*#f5f5f5;/)
  assert.match(css, /\.op-shell \.op-present-controls\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*max\(16px,\s*env\(safe-area-inset-bottom\)\);[^}]*left:\s*50%;[^}]*transform:\s*translateX\(-50%\);/)
  assert.match(css, /\.theme-light \.op-shell \.op-present-controls\s*\{/)
  assert.match(css, /@media \(max-width: 640px\)\s*\{[\s\S]*?\.op-shell \.op-present-controls\.is-hidden\s*\{\s*opacity:\s*1;/)
  assert.match(css, /@media \(max-width: 640px\)\s*\{[\s\S]*?bottom:\s*max\(38px,\s*env\(safe-area-inset-bottom\)\);/)
  assert.match(css, /\.op-shell \.op-present-toast\s*\{/)
})

test('PresentView avoids tooltip overlap, shows subtle toast, and defaults backdrop to theme', () => {
  const present = readFileSync('src/editor/prototype/present/PresentView.vue', 'utf8')
  assert.match(present, /ref="rootEl"[\s\S]*?tabindex="-1"/)
  assert.match(present, /aria-modal="true"/)
  assert.doesNotMatch(present, /class="op-present-root"[\s\S]*?aria-label="Present"/)
  assert.match(present, /rootEl\.value\?\.focus\(\{ preventScroll: true \}\)/)
  assert.match(present, /data-tooltip-position="top"/)
  assert.match(present, /const backgroundColor = rawBg && rawBg\.toUpperCase\(\) !== '#FFFFFF' \? rawBg : undefined/)
  assert.match(present, /class="op-present-toast"/)
  assert.match(present, /isCompactViewport\(\)/)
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
