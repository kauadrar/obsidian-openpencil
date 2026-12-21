// The editor's component styles must reach the page. Vite writes every SFC <style> block into a separate
// assets/style-*.css, and the plugin imports only editor.js, so that file went unloaded and every scoped
// style (the Variables dialog, the batch rename dialog, the layout guides) rendered unstyled.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const editorDir = path.join(root, 'build/editor')
const entry = path.join(editorDir, 'editor.js')

test('the editor bundle carries the component styles instead of a separate unloaded stylesheet', () => {
  assert.ok(fs.existsSync(entry), 'build/editor/editor.js is missing: run npm run build first')
  const assets = path.join(editorDir, 'assets')
  const stylesheets = fs.existsSync(assets)
    ? fs.readdirSync(assets).filter((name) => name.endsWith('.css'))
    : []
  assert.deepEqual(stylesheets, [], `a stylesheet no code loads was emitted: ${stylesheets.join(', ')}`)

  const code = fs.readFileSync(entry, 'utf8')
  // The scoped rules are inlined, and a <style> element is created once so they apply in Obsidian.
  assert.match(code, /\.op-variables-dialog\[data-v-[0-9a-f]+\]/, 'the Variables dialog styles are not in the bundle')
  assert.match(code, /\.op-batch-rename\[data-v-[0-9a-f]+\]/, 'the batch rename styles are not in the bundle')
  assert.match(code, /data-openpencil/, 'the bundle never adds its styles to the page')
  assert.match(code, /createElement\("style"\)|createElement\('style'\)/, 'no style element is created')
})

test('the dialog styles are not scoped under the editor shell, which a modal never gets', () => {
  const css = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')
  // The Variables modal is opened from the workspace, so its shell-level rules must not sit under .op-shell.
  const modalRules = css.split('\n').filter((line) => line.includes('.op-variables-modal'))
  assert.ok(modalRules.length > 0, 'the Variables modal has no shell-level styles')
  assert.ok(
    modalRules.every((line) => !line.trimStart().startsWith('.op-shell')),
    'a .op-variables-modal rule is nested under .op-shell, so it never applies',
  )
})
