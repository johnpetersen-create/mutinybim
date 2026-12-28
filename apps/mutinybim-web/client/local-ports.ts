/** What the hosted app may take from the standalone editor's in-memory host. */
import type { EditorDataHost } from '@permitzip/bim-editor-host'

/**
 * The standalone host keeps change orders, and what kind of change a version
 * was, in this page's memory. Here a reload would lose them, so the hosted app
 * goes without that service until it can store them.
 */
export function withoutUnsavedRecords(data: EditorDataHost): Omit<EditorDataHost, 'changeOrders'> {
  const { changeOrders: _inMemoryOnly, ...kept } = data
  return kept
}
