// The build puts this in place of the SDK's `layout/arrange/elk.js`, whose worker cannot start from the page's
// origin (spec 72). The behaviour is in elk-engine.ts.
import ELK, { type ELK as Engine, type ElkNode } from 'elkjs/lib/elk-api.js'
import workerUrl from 'elkjs/lib/elk-worker.min.js?url'
import { bootstrap, COMMONJS_EXPORTS, guardWorker, workerBlobUrl } from './blob-worker.ts'
import { createElkRunner } from './elk-engine.ts'

/** A worker starts in well under this; the answer limit is far above what thousands of layers take. */
const START_MS = 10_000
const ANSWER_MS = 120_000

let source: Promise<string> | null = null

export const layoutWithElk = createElkRunner<ElkNode>({
  async startWorker() {
    // On Android the editor's files are blobs and its workers are refused; see android/blob-loader.ts.
    if ('__opMap' in globalThis) throw new Error('ELK workers are unavailable')
    source ??= workerBlobUrl(workerUrl, bootstrap() + COMMONJS_EXPORTS).catch((error) => {
      source = null
      throw error
    })
    const worker = guardWorker(new Worker(await source), { startMs: START_MS })
    const engine: Engine = new ELK({ workerFactory: () => worker })
    return { engine, worker }
  },
  async bundled() {
    const { default: Bundled } = await import('elkjs/lib/elk.bundled.js')
    return new Bundled()
  },
  answerMs: ANSWER_MS,
})
