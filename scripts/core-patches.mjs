// Rewrites to @open-pencil/core that the plugin needs. The editor build (vite.config.ts) and the stdio bin
// (build-stdio.mjs) bundle the SDK separately, so both apply these. A build stops if the SDK no longer reads this way.

/**
 * A flow or tree of layers with no connectors runs the way its command says. ELK sees each as a graph of its own
 * and packs those side by side, so "top to bottom" gave a row. They are chained in the order they stand.
 */
const arrangeUnconnectedInOrder = {
  name: 'arrange-unconnected-in-order',
  file: 'layout/arrange/layers.js',
  find: /\bedges\n\t\};/,
  replacement: `edges: edges.length > 0 || (options.layout !== "flow" && options.layout !== "tree") ? edges : ((along) => {
    const back = options.direction === "RL" || options.direction === "BT" ? -1 : 1;
    const across = along === "x" ? "y" : "x";
    const order = [...top].sort((a, b) => back * (a[along] - b[along] || a[across] - b[across]));
    return order.slice(1).map((node, i) => ({ id: "order-" + i, from: order[i].id, to: node.id }));
  })(options.direction === "LR" || options.direction === "RL" ? "x" : "y")
\t};`,
}

/** The `arrange` tool says what a flow does with its gap: ranks get half as much again. */
const arrangeGapDescription = {
  name: 'arrange-gap-description',
  file: 'tools/structure/arrange.js',
  find: /Spacing between layers \(default: 40\)/,
  replacement: 'Spacing between layers (default: 40; ranks of a flow get half as much again)',
}

/**
 * Auto arrange runs on the main thread in the editor. OpenPencil starts ELK in a Web Worker loaded from the bundle's
 * folder, which Obsidian serves from another origin than the page, and unlike the SDK's other workers it has no
 * fallback, so every Arrange command failed. Without a worker factory the SDK uses ELK's bundled build instead.
 */
const elkOnMainThread = {
  name: 'elk-on-main-thread',
  file: 'layout/arrange/elk.js',
  find: /createElkLayout\(typeof Worker === "undefined" \? null : \(\) => new Worker\([^;]*\);/,
  replacement: 'createElkLayout(null);',
}

/** Node has no `Worker` global, so the stdio bin needs no ELK rewrite. */
export const STDIO_PATCHES = [arrangeUnconnectedInOrder, arrangeGapDescription]
export const EDITOR_PATCHES = [...STDIO_PATCHES, elkOnMainThread]

export const corePath = (patch) => `/@open-pencil/core/dist/${patch.file}`

export function applyCorePatch(patch, code) {
  if (!patch.find.test(code)) throw new Error(`${patch.find} not found in @open-pencil/core/dist/${patch.file}; check ${patch.name}`)
  return code.replace(patch.find, () => patch.replacement)
}

/**
 * A .fig parsed whole in a worker keeps its original file and records, as one parsed on the main thread does, so a
 * save patches that file instead of writing a new one from the layers alone (spec 71). Two rewrites: keep a copy of
 * the bytes, since the worker takes them, then register it with the graph the worker sends back.
 */
const figWorkerKeepsBytes = {
  name: 'fig-worker-keeps-bytes',
  file: 'io/formats/fig/read.js',
  find: /worker\.postMessage\(request, \[buffer, channel\.port2\]\);/,
  replacement: `if (options.populate !== "first-page" && options.populate !== "none") kept = buffer.slice(0);
\t\tworker.postMessage(request, [buffer, channel.port2]);`,
}
const figWorkerKeepsArchive = {
  name: 'fig-worker-keeps-archive',
  file: 'io/formats/fig/read.js',
  find: /makeDuplicateResourcesLocal\(graph, e\.data\.archiveInfo\?\.duplicateResources \?\? \[\]\);/,
  replacement: `const { checkpoint, archiveInfo } = e.data;
\t\t\t\t\tif (kept && checkpoint && archiveInfo) {
\t\t\t\t\t\tregisterReaderRecovery(graph, kept, checkpoint);
\t\t\t\t\t\tconst archive = localFigArchive(kept, () => archiveInfo);
\t\t\t\t\t\tregisterFigArchive(graph, archive);
\t\t\t\t\t\tregisterOriginalArchiveRequest(graph, () => archive.original());
\t\t\t\t\t}
\t\t\t\t\tmakeDuplicateResourcesLocal(graph, archiveInfo?.duplicateResources ?? []);`,
}
const figWorkerDeclaresBytes = {
  name: 'fig-worker-declares-bytes',
  file: 'io/formats/fig/read.js',
  find: /const channel = new MessageChannel\(\);\n/,
  replacement: 'const channel = new MessageChannel();\n\t\tlet kept = null;\n',
}
export const FIG_WORKER_PATCHES = [figWorkerDeclaresBytes, figWorkerKeepsBytes, figWorkerKeepsArchive]
