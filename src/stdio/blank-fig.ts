// The empty document a new .fig starts from (spec 34): the core's own blank design, exported as .fig bytes. This is the
// same document the plugin creates, built with the core so the stdio bin needs no editor. Node-only.
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'

/** The bytes of an empty .fig. Built once per call. */
export async function blankFigBytes(): Promise<Uint8Array> {
  return new Uint8Array(await exportFigFile(createDocumentGraph('design', 'light'), { documentName: 'Untitled' }))
}
