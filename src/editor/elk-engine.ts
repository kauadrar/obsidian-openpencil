// Runs ELK in a worker, so Arrange on many layers does not block Obsidian (spec 72). A worker that cannot start,
// does not answer in time, or dies is stopped, and the same graph is laid out on the main thread, as before.
import type { Editor } from '@open-pencil/core'

/** The part of elkjs's `ELK` this module uses. */
export interface ElkEngine<Graph> {
  layout(graph: Graph): Promise<Graph>
}

export interface ElkWorker<Graph> {
  engine: ElkEngine<Graph>
  worker: Worker
}

export interface ElkHost<Graph> {
  /** An ELK that runs in a new worker. Rejects when the worker cannot be made. */
  startWorker(): Promise<ElkWorker<Graph>>
  /** ELK on this thread. */
  bundled(): Promise<ElkEngine<Graph>>
  /** How long a layout may take in the worker, its start included. */
  answerMs: number
}

export class ArrangeCancelled extends Error {
  override name = 'ArrangeCancelled'
  constructor() {
    super('Arrange was cancelled; nothing was moved')
  }
}

class WorkerFailed extends Error {
  override name = 'WorkerFailed'
}

/** Ends each layout now in a worker. */
const running = new Set<() => void>()

/** Stops the layouts now running in a worker, so their arranges move nothing. False when none was running. */
export function cancelLayouts(): boolean {
  if (running.size === 0) return false
  for (const cancel of running) cancel()
  running.clear()
  return true
}

/**
 * Makes a new Arrange in `editor` cancel the one still running there, which then ends quietly, so the two never
 * both write.
 */
export function cancellableArrange(editor: Pick<Editor, 'arrangeNodes'>): void {
  const arrange = editor.arrangeNodes
  let busy = 0
  editor.arrangeNodes = async (ids, options) => {
    if (busy > 0) cancelLayouts()
    busy++
    try {
      return await arrange(ids, options)
    } catch (error) {
      if (error instanceof ArrangeCancelled) return { layers: 0, groups: 0, connectors: 0 }
      throw error
    } finally {
      busy--
    }
  }
}

/** The layout function the SDK's arrangements call. */
export function createElkRunner<Graph>(host: ElkHost<Graph>): (graph: Graph) => Promise<Graph> {
  /** A started worker waiting for its next layout; one that fails or is cancelled is never put back. */
  let idle: ElkWorker<Graph> | null = null

  async function inWorker(graph: Graph, cancelled: Promise<never>): Promise<Graph> {
    let held: ElkWorker<Graph> | null = idle
    idle = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let done = false
    let fail: (error: Error) => void = () => {}
    const failed = new Promise<never>((_, reject) => {
      fail = reject
    })
    const onError = (event: Event) => fail(new WorkerFailed((event as ErrorEvent).message || "ELK's worker failed"))
    try {
      timer = setTimeout(() => fail(new WorkerFailed("ELK's worker did not answer in time")), host.answerMs)
      const layout = (async () => {
        try {
          held ??= await host.startWorker()
        } catch (error) {
          throw new WorkerFailed(error instanceof Error ? error.message : String(error))
        }
        // Cancelled or timed out while the worker was being made: it is not used.
        if (done) {
          held.worker.terminate()
          throw new ArrangeCancelled()
        }
        held.worker.addEventListener('error', onError)
        return held.engine.layout(graph)
      })()
      const result = await Promise.race([layout, failed, cancelled])
      held!.worker.removeEventListener('error', onError)
      if (idle) held!.worker.terminate()
      else idle = held
      return result
    } catch (error) {
      held?.worker.terminate()
      throw error
    } finally {
      done = true
      clearTimeout(timer)
    }
  }

  return async (graph) => {
    let cancel = () => {}
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(new ArrangeCancelled())
    })
    running.add(cancel)
    try {
      return await inWorker(graph, cancelled)
    } catch (error) {
      // ELK's own complaint about the graph would be the same on this thread.
      if (!(error instanceof WorkerFailed)) throw error
      console.warn('[openpencil] arranging on the main thread:', error.message)
      return (await host.bundled()).layout(graph)
    } finally {
      running.delete(cancel)
    }
  }
}
