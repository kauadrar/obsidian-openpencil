// Workers for Obsidian (specs 71 and 72). The editor's files are served from another origin than the page, so
// `new Worker(url)` throws SecurityError there. A worker started from a blob URL of the same source runs, so the
// source is read once and the blob kept. Each worker gets a start and an answer deadline: one that never starts or
// never answers is stopped and reported as failed, and the caller falls back to the main thread.

export interface Deadlines {
  startMs: number
  /** Left out when the caller times each answer itself. */
  answerMs?: number
}

/** What a guarded worker tells the page about itself, beside the messages of its own protocol. */
export const STARTED = 'openpencil:started'
export const ANSWERED = 'openpencil:answered'

/** Put before a worker's source: says it started, and says when a message of type `answerType` leaves by a port. */
export function bootstrap(answerType?: string): string {
  const started = `self.postMessage(${JSON.stringify(STARTED)});\n`
  if (!answerType) return started
  return (
    `{ const post = MessagePort.prototype.postMessage;\n` +
    `  MessagePort.prototype.postMessage = function (message, ...rest) {\n` +
    `    if (message && message.type === ${JSON.stringify(answerType)}) self.postMessage(${JSON.stringify(ANSWERED)});\n` +
    `    return post.call(this, message, ...rest);\n` +
    `  };\n}\n` +
    started
  )
}

/**
 * Obsidian's workers have Node's `module` but no `exports`. ELK's worker takes `module` to mean CommonJS and writes
 * to `exports`, so it needs one to start.
 */
export const COMMONJS_EXPORTS = 'var exports = {};\n'

/**
 * Stops a worker that does not start within `startMs`, or does not answer within `answerMs` of starting, and fires
 * its `error` event, as a worker that failed to load would.
 */
export function guardWorker(worker: Worker, deadlines: Deadlines): Worker {
  let timer: ReturnType<typeof setTimeout> | undefined
  const terminate = worker.terminate.bind(worker)
  const stop = () => clearTimeout(timer)
  const expire = (message: string) => () => {
    terminate()
    const event = new Event('error')
    Object.defineProperty(event, 'message', { value: message })
    worker.dispatchEvent(event)
  }
  timer = setTimeout(expire('The worker did not start in time'), deadlines.startMs)
  worker.addEventListener('message', (event: MessageEvent) => {
    if (event.data === STARTED) {
      stop()
      if (deadlines.answerMs !== undefined) timer = setTimeout(expire('The worker did not answer in time'), deadlines.answerMs)
    } else if (event.data === ANSWERED) stop()
  })
  worker.addEventListener('error', stop)
  worker.terminate = () => {
    stop()
    terminate()
  }
  return worker
}

/**
 * The blob URL of a worker built to the file `url`, with `prefix` before its source. The files it imports beside
 * itself are made blobs too, since a blob has no folder to resolve them against.
 */
export async function workerBlobUrl(url: string, prefix: string, read = readText): Promise<string> {
  const blobOf = (source: string) => URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  let source = await read(url)
  const imported = new Set([...source.matchAll(/import\((["'`])(\.\/[\w.-]+\.js)\1\)/g)].map((match) => match[2]!))
  for (const file of imported) {
    const blob = blobOf(await read(new URL(file, url).href))
    for (const quote of ['"', "'", '`']) source = source.replaceAll(`${quote}${file}${quote}`, `"${blob}"`)
  }
  return blobOf(prefix + source)
}

async function readText(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not read ${url}: ${response.status}`)
  return response.text()
}
