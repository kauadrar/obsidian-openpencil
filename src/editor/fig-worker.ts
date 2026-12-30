// The worker that parses a .fig file, so a large one does not freeze Obsidian (spec 71). The build puts this in place
// of the SDK's `kiwi/fig/session/client.js`, whose worker cannot start from the page's origin. When this one cannot
// start, or does not answer in time, the SDK parses on the main thread, as before, and warns once.
import workerUrl from '../../node_modules/@open-pencil/core/dist/kiwi/fig/session/worker.js?worker&url'
import { bootstrap, guardWorker, workerBlobUrl, type Deadlines } from './blob-worker.ts'

/**
 * A worker starts in tens of milliseconds, and parses in less time than the main thread takes, so both limits are
 * far above what a healthy one needs; they only end a worker that hangs.
 */
export const FIG_WORKER_DEADLINES: Deadlines = { startMs: 10_000, answerMs: 180_000 }

let source: string | null = null
let preparing: Promise<void> | null = null

/** Reads the worker's source. Call before parsing; a failure leaves the main thread to parse, and is tried again. */
export function prepareFigWorker(): Promise<void> {
  preparing ??= workerBlobUrl(workerUrl, bootstrap('graph')).then(
    (url) => {
      source = url
    },
    (error) => {
      preparing = null
      console.warn('[openpencil] the .fig parse worker could not be read', error)
    },
  )
  return preparing
}

/** A new worker for each parse, so one that failed is never used again. */
export function createFigSessionWorker(): Worker {
  if (!source) throw new Error('FIG session workers are unavailable')
  return guardWorker(new Worker(source, { type: 'module' }), FIG_WORKER_DEADLINES)
}
