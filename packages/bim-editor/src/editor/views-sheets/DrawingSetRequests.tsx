'use client'

import { clientOnly as dynamic } from '@permitzip/bim-editor/client-only'
import { useEffect } from 'react'
import { toast } from 'sonner'
import type { ModelState, Sheet } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import type { BrowserSetSource } from './print-sheet'
import type { SaveState } from './DrawingSetDialogs'
import type { PanelRequest } from './ViewsSheetsPanel'
import type { SubmitCommand } from './types'
import { drawingSetsUnavailableReason } from '../host-capability-reasons'

const ArrangeSheetDialog = dynamic(() => import('./DrawingSetDialogs').then((m) => m.ArrangeSheetDialog), { ssr: false })
const RevisionsDialog = dynamic(() => import('./DrawingSetDialogs').then((m) => m.RevisionsDialog), { ssr: false })
const PrintSetDialog = dynamic(() => import('./DrawingSetDialogs').then((m) => m.PrintSetDialog), { ssr: false })
const IssueSetDialog = dynamic(() => import('./DrawingSetDialogs').then((m) => m.IssueSetDialog), { ssr: false })
const IfcExportDialog = dynamic(() => import('../ifc-export/IfcExportDialog').then((m) => m.IfcExportDialog), { ssr: false })
const Export3dDialog = dynamic(() => import('../export-3d/Export3dDialog').then((m) => m.Export3dDialog), { ssr: false })

const NO_MODEL_SERVER = "Printing and issuing a set needs the model server, which isn't connected for this project. Reload, or ask an admin to connect it."

/** The drawing-set dialogs a Views & Sheets or ribbon request opens (arrange, revisions, print set, issue set, IFC export). */
export function DrawingSetRequests({
  request,
  onDone,
  onRequest,
  projectId,
  projectName = '',
  projectNumber = null,
  modelId,
  model,
  sheets,
  selectedIds = [],
  readSavedExportModel,
  browserPrintInputs,
  meshReferenceIds,
  save,
  canEdit,
  blockedReason,
  submit,
}: {
  request: PanelRequest | null
  onDone: () => void
  onRequest: (request: PanelRequest) => void
  projectId: string
  /** Project details used for IFC and 3D exports. */
  projectName?: string
  projectNumber?: string | null
  /** Null when no model server serves this project (fixtures only). */
  modelId: string | null
  model: ModelState | null
  sheets: readonly Sheet[]
  selectedIds?: readonly string[]
  readSavedExportModel: (shownModelId: string | null) => ModelState | null
  browserPrintInputs?: Omit<BrowserSetSource, 'readSaved'>
  meshReferenceIds?: readonly string[]
  save: SaveState
  canEdit: boolean
  blockedReason: string
  submit: SubmitCommand
}) {
  const host = useEditorHost()
  const needsServer = request?.kind === 'print_set' || request?.kind === 'issue_set'
  // Prefer a recorded server print. A browser download never enables Issue set.
  const browser = request?.kind === 'print_set' && host.capabilities.browserPrintSets && !host.data.drawingSets && browserPrintInputs
    ? { ...browserPrintInputs, readSaved: () => readSavedExportModel(model?.modelId ?? null) }
    : null
  const setsUnavailable = browser ? null : drawingSetsUnavailableReason(host.data, host.capabilities)
  useEffect(() => {
    if (!needsServer) return
    if (setsUnavailable) {
      toast.info(setsUnavailable)
      onDone()
    } else if (!modelId || !model) {
      toast.error(NO_MODEL_SERVER)
      onDone()
    }
  }, [needsServer, setsUnavailable, modelId, model, onDone])

  if (!request) return null
  if (request.kind === 'export_3d') {
    const saved = readSavedExportModel(model?.modelId ?? null)
    if (saved) return <Export3dDialog
      model={saved}
      isCurrentSavedModel={() => readSavedExportModel(saved.modelId) === saved}
      referenceIds={meshReferenceIds}
      projectName={projectName}
      selectedIds={selectedIds}
      onClose={onDone}
    />
    return <Dialog open onOpenChange={(open) => { if (!open) onDone() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export 3D Model / AutoCAD DWG</DialogTitle>
          <DialogDescription>A complete saved model is not available in this editor yet. Open the full model or reconnect to prepare an export.</DialogDescription>
        </DialogHeader>
        <DialogFooter><Button type="button" onClick={onDone}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  }
  if (!model) return null
  switch (request.kind) {
    case 'arrange_sheet':
      return <ArrangeSheetDialog model={model} sheet={request.sheet} onCancel={onDone} submit={submit} />
    case 'sheet_revisions':
      return <RevisionsDialog sheet={request.sheet} allSheets={sheets} onCancel={onDone} submit={submit} />
    case 'print_set':
      return modelId && !setsUnavailable ? <PrintSetDialog browser={browser} projectId={projectId} modelId={modelId} model={model} save={save} onCancel={onDone} /> : null
    case 'issue_set':
      return modelId && !setsUnavailable ? (
        <IssueSetDialog projectId={projectId} modelId={modelId} model={model} save={save} canIssue={canEdit} blockedReason={blockedReason} onCancel={onDone} onPrintAgain={() => onRequest({ kind: 'print_set' })} />
      ) : null
    case 'export_ifc':
      return <IfcExportDialog projectId={projectId} modelId={modelId} pendingEdits={save.pending} readSavedModel={() => readSavedExportModel(model.modelId)} projectName={projectName} projectNumber={projectNumber} onClose={onDone} />
    default:
      return null
  }
}
