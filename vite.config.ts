import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import { openPencil } from '@open-pencil/core/node/vite'

/**
 * Vite writes the components' scoped styles into a separate `assets/style-*.css` file, and nothing loads that
 * file in Obsidian: the plugin imports only `editor.js`, and the plugin's own styles.css holds the shell's look.
 * So every scoped block (the Variables dialog, the batch rename dialog, the layout guides) went unstyled at
 * runtime. This folds that stylesheet into the entry chunk, which adds one `<style>` when the editor loads.
 * The styles are inert until a component mounts, so injecting them once at load costs nothing.
 */
function inlineComponentStyles(): Plugin {
  return {
    name: 'openpencil-inline-component-styles',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const stylesheet = Object.values(bundle).find(
        (file) => file.type === 'asset' && file.fileName.endsWith('.css'),
      )
      if (!stylesheet || stylesheet.type !== 'asset') return
      const entry = Object.values(bundle).find((file) => file.type === 'chunk' && file.isEntry)
      if (!entry || entry.type !== 'chunk') return
      const css = typeof stylesheet.source === 'string'
        ? stylesheet.source
        : new TextDecoder().decode(stylesheet.source)
      delete bundle[stylesheet.fileName]
      entry.code =
        `const __opStyles = ${JSON.stringify(css)};\n` +
        `if (typeof document !== 'undefined' && !document.querySelector('style[data-openpencil]')) {\n` +
        `  const el = document.createElement('style');\n` +
        `  el.setAttribute('data-openpencil', '');\n` +
        `  el.textContent = __opStyles;\n` +
        `  document.head.appendChild(el);\n` +
        `}\n` +
        entry.code
    },
  }
}

// Builds the editor as an ES module (dist/editor/editor.js) plus its WASM/font assets.
// Obsidian's main.js loads it with a dynamic import() from the plugin folder, so every
// `new URL('./x.wasm', import.meta.url)` inside OpenPencil resolves next to the bundle.
export default defineConfig({
  base: './',
  plugins: [vue(), openPencil({ inject: false }), inlineComponentStyles()],
  resolve: {
    alias: {
      '#mcp': fileURLToPath(new URL('./node_modules/@open-pencil/mcp/src', import.meta.url)),
      'node:buffer': fileURLToPath(new URL('./src/mcp/buffer-shim.ts', import.meta.url)),
    },
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'build/editor',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: false,
    minify: true,
    cssCodeSplit: false,
    modulePreload: false,
    rolldownOptions: {
      input: { editor: 'src/editor/index.ts' },
      preserveEntrySignatures: 'exports-only',
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  worker: { format: 'es' },
})
