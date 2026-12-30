// export_svg and get_jsx with `path` (Spec 69 R2): the SDK would write the file with its own root check only, which
// allows `.obsidian/` and `.git/`. So the file is written here, under the guard export_image uses, and the SDK gets
// the reply it would have made.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spec69Error } from '../export/spec69.ts'
import { preflightVaultExportPath, writeVaultExportFileAtomic } from '../export/vault-write.ts'
import { resolveWriteTarget, writeExportFile } from './export-paths'

/** The tools whose `path` the SDK writes to, and the reply field holding the text. export_image/pdf are wrapped. */
const TEXT_OUTPUTS: Record<string, string> = { export_svg: 'svg', get_jsx: 'jsx' }

export interface FileOutputContext {
  vaultRoot: string
  allowedRoots: readonly string[]
  /** Configured vault-relative exportRoots, which bound a relative path. */
  exportRoots: readonly string[]
}

type Send = (body: Record<string, unknown>) => Promise<unknown>
type Refusal = { code: string; error?: string }

const refused = (payload: Refusal) => Object.assign(new Error(payload.error), { code: payload.code, payload })

/** Checks `target` before the tool runs, and returns what writes the text there. */
function prepareWrite(ctx: FileOutputContext, target: string, overwrite: boolean): (data: Uint8Array) => string {
  if (path.isAbsolute(target)) {
    const check = () => {
      const file = resolveWriteTarget(target, ctx.allowedRoots)
      if (!overwrite && existsSync(file)) throw refused(spec69Error('PATH_EXISTS', `File already exists: ${file}`, { path: file }))
      return file
    }
    check()
    return (data) => {
      const file = check()
      writeExportFile(file, data)
      return file
    }
  }
  const options = { overwrite, exportRoots: ctx.exportRoots }
  const preflight = preflightVaultExportPath(ctx.vaultRoot, target, options)
  if (!('targetPath' in preflight)) throw refused(preflight)
  return (data) => {
    const written = writeVaultExportFileAtomic(ctx.vaultRoot, target, data, options)
    if (!('bytes' in written)) throw refused(written)
    return preflight.targetPath
  }
}

/** Wraps the RPC sender the SDK's tools use: a text output with a `path` comes back as `{ written, byteLength }`. */
export function guardFileOutputs(ctx: FileOutputContext, send: Send): Send {
  return async (body) => {
    const call = body.command === 'tool' ? (body.args as { name?: string; args?: Record<string, unknown> }) : undefined
    const field = TEXT_OUTPUTS[call?.name ?? '']
    if (!field) return send(body)
    // `overwrite` is for the write here; a plugin that does not know it would refuse the call.
    const { overwrite, ...args } = call?.args ?? {}
    const forwarded = { ...body, args: { ...call, args } }
    const target = args.path
    if (typeof target !== 'string' || !target) return send(forwarded)

    const write = prepareWrite(ctx, target, overwrite === true)
    const reply = (await send(forwarded)) as { ok?: boolean; result?: Record<string, unknown> }
    const text = reply.result?.[field]
    if (reply.ok === false || typeof text !== 'string') return reply
    const data = Buffer.from(text, 'utf8')
    return { ...reply, result: { written: write(data), byteLength: data.length, target: reply.result?.target } }
  }
}
