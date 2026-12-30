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
 * Says on the graph when an arrangement's moves are being written, all in one go (spec 72, AC-72-01).
 * Not `isApplyingLayout`: that flag also stops the moved fields from being saved back into a .fig.
 */
const arrangeMarksApply = {
  name: 'arrange-marks-apply',
  file: 'layout/arrange/layers.js',
  find: /async function arrangeLayers\(graph, ids, options, commit = \(apply\) => apply\(\)\) \{/,
  replacement: `async function arrangeLayers(graph, ids, options, record = (apply) => apply()) {
\tconst commit = (apply) => record(() => {
\t\tgraph.openpencilArranging = true;
\t\ttry {
\t\t\tapply();
\t\t} finally {
\t\t\tgraph.openpencilArranging = false;
\t\t}
\t});`,
}

/**
 * The panels keep a copy of every selected layer, and read it again after each layer an arrangement moves. With
 * thousands selected that held the page for minutes. While an arrangement's moves are written, or undo or redo
 * replays a step, the copy stays as it was; the render each asks for afterwards makes it anew.
 */
const selectionCopyWaitsForArrange = {
  name: 'selection-copy-waits-for-arrange',
  pkg: 'vue',
  file: 'editor/selection-state/nodes.js',
  find: /editor\.state\.currentPageId;\n\t\treturn selectedNodesAsShown/,
  replacement: `editor.state.currentPageId;
\t\tif (previous && (editor.graph.openpencilArranging || editor.undo.isReplaying)) return previous;
\t\treturn selectedNodesAsShown`,
}

/** Node has no `Worker` global, so the stdio bin lays out with ELK's bundled build as the SDK ships it. */
export const STDIO_PATCHES = [arrangeUnconnectedInOrder, arrangeGapDescription]
export const EDITOR_PATCHES = [...STDIO_PATCHES, arrangeMarksApply, selectionCopyWaitsForArrange]

export const corePath = (patch) => `/@open-pencil/${patch.pkg ?? 'core'}/dist/${patch.file}`

export function applyCorePatch(patch, code) {
  if (!patch.find.test(code)) throw new Error(`${patch.find} not found in ${corePath(patch)}; check ${patch.name}`)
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
