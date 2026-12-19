// The empty document a new file starts from (spec 34, spec 35): .fig is the core's own blank design; .pen is the blank
// pen.dev document (version 2.21, no children), the shape the core's .pen reader validates. The core cannot write .pen,
// so this template is shipped as text. Node-only.
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'

const BLANK_PEN = '{\n  "version": "2.21",\n  "children": []\n}\n'

/** The bytes of an empty document for `path`: .pen gets the blank template, anything else gets an empty .fig. */
export async function blankDocumentBytes(path: string): Promise<Uint8Array> {
  if (path.toLowerCase().endsWith('.pen')) return new TextEncoder().encode(BLANK_PEN)
  return new Uint8Array(await exportFigFile(createDocumentGraph('design', 'light'), { documentName: 'Untitled' }))
}
