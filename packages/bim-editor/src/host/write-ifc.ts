import type { EditorIfcExportScope } from '@permitzip/bim-editor-host'
import { IFC_SCHEMA } from '@permitzip/bim-ifc'
import { asElementId, type ModelState } from '@permitzip/bim-kernel'
import { exportTo, type ExportArtifactRow, type ExportScope } from '@permitzip/bim-kernel/formats'

function toKernelScope(scope?: EditorIfcExportScope): ExportScope {
  if (!scope || scope.kind === 'model') return { kind: 'model' }
  if (scope.kind === 'level') return { kind: 'level', levelId: asElementId(scope.levelId) }
  return { kind: 'view', viewId: asElementId(scope.viewId) }
}

/**
 * The IFC writer as a script's `documents.exportModel(ctx, { format: "ifc" })` runs it: the whole saved model
 * or one level/view, as an outside reader may see it (no private notes), through the kernel's export point
 * inside the model's own pack set. Loaded only when someone exports, so the writer stays out of the editor's
 * first bundle.
 */
export function writeIfc(
  model: ModelState,
  project: { readonly id: string; readonly name: string; readonly number?: string },
  timeStamp: string,
  fileName: string,
  scope?: EditorIfcExportScope,
): { readonly bytes: Uint8Array; readonly row: ExportArtifactRow; readonly schema: string } {
  const { bytes, row } = exportTo('ifc', {
    // exportTo applies the shared outside-audience projection before the writer runs.
    model,
    project: { id: project.id, name: project.name, ...(project.number ? { number: project.number } : {}) },
    timeStamp,
    scope: toKernelScope(scope),
    fileName,
  })
  return { bytes, row, schema: IFC_SCHEMA }
}
