import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import { openPencil } from '@open-pencil/core/node/vite'

/**
 * Swaps one SDK module for the plugin's own copy. The SDK's canvas input imports the marquee rule by a relative
 * path (`./transform/marquee.js` from `canvas/`, `./marquee.js` from `canvas/transform/`), so a plain alias on the
 * bare package path never sees it. This resolves any import that lands on the SDK's file to `replacement` (spec 50).
 */
function replaceSdkModule(fileName: string, replacement: string): Plugin {
  const target = `/@open-pencil/vue/dist/${fileName}`
  return {
    name: `openpencil-replace-${fileName.replace(/\W+/g, '-')}`,
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer || !importer.includes('/@open-pencil/vue/dist/')) return null
      const resolved = await this.resolve(source, importer, { skipSelf: true })
      if (!resolved || !resolved.id.replace(/\\/g, '/').endsWith(target)) return null
      return replacement
    },
  }
}

/** Rewrites one expression in a module of @open-pencil/core. The build stops if the SDK no longer reads this way. */
function patchCore(name: string, file: string, find: RegExp, replacement: string): Plugin {
  let replaced = false
  return {
    name: `openpencil-${name}`,
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').endsWith(`/@open-pencil/core/dist/${file}`)) return null
      if (!find.test(code)) this.error(`${find} not found in @open-pencil/core/dist/${file}; check ${name}`)
      replaced = true
      return { code: code.replace(find, () => replacement), map: null }
    },
    buildEnd(error) {
      if (!error && !replaced) this.error(`@open-pencil/core/dist/${file} was not built; check ${name}`)
    },
  }
}

/**
 * Runs auto arrange on the main thread. OpenPencil starts ELK in a Web Worker loaded from this bundle's folder,
 * which Obsidian serves from another origin than the page, and unlike the SDK's other workers it has no fallback,
 * so every Arrange command failed. Without a worker factory the SDK uses ELK's bundled build instead.
 */
function elkOnMainThread(): Plugin {
  const factory = /createElkLayout\(typeof Worker === "undefined" \? null : \(\) => new Worker\([^;]*\);/
  return patchCore('elk-on-main-thread', 'layout/arrange/elk.js', factory, 'createElkLayout(null);')
}

/**
 * Makes a flow or a tree of layers with no connectors run the way its command says. ELK sees each as a graph of
 * its own and packs those side by side, so "top to bottom" gave a row. They are chained in the order they stand.
 */
function arrangeUnconnectedInOrder(): Plugin {
  const edges = `edges: edges.length > 0 || (options.layout !== "flow" && options.layout !== "tree") ? edges : ((along) => {
    const back = options.direction === "RL" || options.direction === "BT" ? -1 : 1;
    const across = along === "x" ? "y" : "x";
    const order = [...top].sort((a, b) => back * (a[along] - b[along] || a[across] - b[across]));
    return order.slice(1).map((node, i) => ({ id: "order-" + i, from: order[i].id, to: node.id }));
  })(options.direction === "LR" || options.direction === "RL" ? "x" : "y")
\t};`
  return patchCore('arrange-unconnected-in-order', 'layout/arrange/layers.js', /\bedges\n\t\};/, edges)
}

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
  plugins: [
    replaceSdkModule('canvas/transform/marquee.js', fileURLToPath(new URL('./src/editor/marquee.ts', import.meta.url))),
    elkOnMainThread(),
    arrangeUnconnectedInOrder(),
    vue(),
    openPencil({ inject: false }),
    inlineComponentStyles(),
  ],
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
