// The RPC router for the stdio bin (spec 34). Each call goes to the plugin's live session when Obsidian is open, and to
// the .fig on disk otherwise. The router takes its dependencies as arguments, so it loads on its own and the test runner
// can exercise the routing without starting the bin. The bin supplies the real implementations (main.ts).

import type { Route } from './route-types'

export interface RouterDeps {
  liveReachable: (port: number) => Promise<boolean>
  routeTool: (tool: string, live: boolean) => Route
  callLive: (port: number, tool: string, args: unknown) => Promise<unknown>
  documentPath: (root: string, name: unknown) => string
  runOnDisk: (tool: string, args: Record<string, unknown>, file: string) => Promise<unknown>
}

/**
 * One RPC from the tool layer. A core tool arrives as command 'tool' with its name, arguments and document inside args.
 * Live calls carry the document to the plugin, which uses it to pick the document; disk calls read the file it names.
 */
export async function routeRpc(
  deps: RouterDeps,
  port: number,
  root: string,
  body: Record<string, unknown>,
  file?: string,
): Promise<unknown> {
  const command = typeof body.command === 'string' ? body.command : ''
  const outer = (body.args ?? {}) as Record<string, unknown>
  const tool = command === 'tool' ? String(outer.name ?? '') : command
  const args = command === 'tool' ? ((outer.args ?? {}) as Record<string, unknown>) : outer
  const document = command === 'tool' ? outer.document_id : args.document_id
  const live = await deps.liveReachable(port)
  const route = deps.routeTool(tool, live)
  if (route.kind === 'live') {
    const liveArgs = command === 'tool' && document !== undefined ? { ...args, document_id: document } : args
    return { ok: true, result: await deps.callLive(port, tool, liveArgs) }
  }
  if (route.kind === 'unavailable') throw new Error(route.message)
  const target = file ?? deps.documentPath(root, document ?? args.path)
  const output = await deps.runOnDisk(tool, args, target)
  return { ok: true, result: output }
}
