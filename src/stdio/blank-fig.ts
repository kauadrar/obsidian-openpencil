// The empty document a new file starts from (spec 34, spec 35): the core's own blank design, written as .fig or .pen
// bytes to match the extension. This is the same document the plugin creates, built with the core so the stdio bin
// needs no editor. Node-only.
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { penFormat } from '@open-pencil/core/io'

/** The bytes of an empty document for `path`: .pen gets the .pen format, anything else gets .fig. Built once per call. */
export async function blankDocumentBytes(path: string): Promise<Uint8Array> {
  const graph = createDocumentGraph('design', 'light')
  if (path.toLowerCase().endsWith('.pen')) {
    if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
    const written = await penFormat.writeDocument(graph, { documentName: 'Untitled' })
    return typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
  }
  return new Uint8Array(await exportFigFile(graph, { documentName: 'Untitled' }))
}
