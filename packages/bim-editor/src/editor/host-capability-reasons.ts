import type { EditorDataHost, EditorHostCapabilities } from '@permitzip/bim-editor-host'
import { unavailableWords } from '@permitzip/bim-editor/host/unavailable'

/**
 * Why a ribbon or panel command can't run where the editor runs, worked out
 * from the host's ports BEFORE anyone presses it: the command shows disabled
 * with these words as its tooltip instead of failing with "not available
 * here" after the press. Null: the host serves it.
 */

export const IFC_EXPORT_SERVICE = 'Export IFC'
export const DRAWING_SETS_SERVICE = 'Printing and issuing sets'

/** Export IFC needs the host's `ifcExport` port (it writes and keeps the files). */
export function ifcExportUnavailableReason(data: Pick<EditorDataHost, 'ifcExport'>, host?: EditorHostCapabilities | null): string | null {
  if (data.ifcExport) return null
  return `${unavailableWords(IFC_EXPORT_SERVICE, host)} A connected AI can still write the IFC file with a script: documents.exportModel with format "ifc".`
}

/** Stored prints and formal issues require the host's drawing-set service. */
export function drawingSetsUnavailableReason(data: Pick<EditorDataHost, 'drawingSets'>, host?: EditorHostCapabilities | null): string | null {
  if (data.drawingSets) return null
  return unavailableWords(host?.browserPrintSets ? 'Issuing sets' : DRAWING_SETS_SERVICE, host)
}
