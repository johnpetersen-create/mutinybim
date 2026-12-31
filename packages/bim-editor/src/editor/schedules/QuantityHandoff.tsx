'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { elementsOfKind, freezeQuantityHandoff, quantityHandoff, type HandoffAllowanceInput, type HandoffScopeItem, type ModelState } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button } from '../../ui/button'
import { Badge } from '../../ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Input } from '../../ui/input'
import { NativeSelect } from '@permitzip/bim-ui'
import type { SubmitCommand } from '../views-sheets/types'
import { ReferenceMeasurements } from '../spaces/ReferenceMeasurements'
import { observeReferencePdfs } from '../spaces/reference-pdf'
import { QuantityAllowancePreview } from './QuantityAllowancePreview'
import { ReferenceDuplicatesPanel } from './ReferenceDuplicatesPanel'

type Props = {
  readonly model: ModelState
  readonly projectId: string
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}

export function QuantityHandoffButton(props: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Quantity handoff</Button>
    {open && <QuantityHandoffDialog {...props} onClose={() => setOpen(false)} />}
  </>
}

function QuantityHandoffDialog({ model, projectId, submit, editBlocked, onClose }: Props & { readonly onClose: () => void }) {
  const host = useEditorHost()
  const underlays = useMemo(() => elementsOfKind(model.elements, 'drawing_underlay').filter((u) => u.source.format === 'pdf'), [model.elements])
  const [tab, setTab] = useState<'handoff' | 'reference'>('handoff')
  const [underlayId, setUnderlayId] = useState('')
  const [scope, setScope] = useState<readonly HandoffScopeItem[]>([])
  const [allowance, setAllowance] = useState<HandoffAllowanceInput>()
  const [checked, setChecked] = useState<{ readonly underlays: typeof underlays; readonly digests: ReadonlyMap<string, string> } | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [notice, setNotice] = useState('')
  const [label, setLabel] = useState('')
  const [modelKey, setModelKey] = useState('')
  const [referenceKey, setReferenceKey] = useState('')
  const [tolerance, setTolerance] = useState('')
  const active = useRef<AbortController | null>(null)
  const latest = useRef(model)
  latest.current = model
  const port = host.data.underlays
  const report = useMemo(() => quantityHandoff(model, { scope, allowance, observedDigests: checked?.underlays === underlays ? checked.digests : undefined }), [allowance, checked, model, scope, underlays])
  const checking = checked?.underlays !== underlays
  const selected = underlays.find((u) => u.id === underlayId) ?? underlays[0]
  useEffect(() => {
    const controller = new AbortController()
    void observeReferencePdfs(port, projectId, underlays, controller.signal).then((digests) => {
      if (!controller.signal.aborted) setChecked({ digests, underlays })
    })
    return () => { controller.abort(); active.current?.abort() }
  }, [port, projectId, underlays])

  function addScope() {
    if (!label.trim() || scope.length === 100) return
    const pdf = report.pdfMeasurements.find((r) => referenceValue(r) === referenceKey)
    setScope([...scope, {
      label: label.trim(),
      ...(modelKey ? { modelKey: decodeURIComponent(modelKey) } : {}),
      ...(pdf ? { reference: { underlayId: pdf.underlayId, measurementId: pdf.id } } : {}),
      ...(tolerance && Number.isFinite(Number(tolerance)) && Number(tolerance) >= 0 ? { tolerance: Number(tolerance) } : {}),
    }])
    setLabel('')
    setModelKey('')
    setReferenceKey('')
    setTolerance('')
  }

  async function download() {
    const controller = new AbortController()
    active.current = controller
    setDownloading(true)
    setNotice('')
    try {
      const observedDigests = await observeReferencePdfs(port, projectId, underlays, controller.signal)
      if (latest.current !== model) {
        setNotice('The model changed during this check. Review the current snapshot before downloading.')
        return
      }
      if (controller.signal.aborted) return
      const fresh = freezeQuantityHandoff(quantityHandoff(model, { scope, allowance, observedDigests }))
      if (fresh !== freezeQuantityHandoff(report)) {
        setChecked({ digests: observedDigests, underlays })
        setNotice('A source changed or could not be verified. Review the new status, then download again.')
        return
      }
      const url = URL.createObjectURL(new Blob([fresh], { type: 'application/json' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = `quantity-handoff-r${model.revision}.json`
        link.click()
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (err) {
      console.error('[quantity handoff] export failed', err)
      setNotice('The handoff could not be downloaded.')
    } finally { setDownloading(false) }
  }

  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>Quantity handoff</DialogTitle>
        <DialogDescription>Check the working model and traced PDF evidence separately. The download freezes what you see, including any unsaved edits. It is not an issued record and contains no rates or prices.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={tab === 'handoff' ? 'default' : 'outline'} aria-pressed={tab === 'handoff'} onClick={() => setTab('handoff')}>Preflight and export</Button>
        <Button size="sm" variant={tab === 'reference' ? 'default' : 'outline'} aria-pressed={tab === 'reference'} onClick={() => setTab('reference')}>PDF measurements</Button>
      </div>
      <div className="max-h-[65vh] space-y-3 overflow-y-auto p-1">
        {tab === 'reference' && (selected ? <>
          <NativeSelect aria-label="Reference PDF page" value={selected.id} onChange={(e) => setUnderlayId(e.target.value)}>
            {underlays.map((u) => <option key={u.id} value={u.id}>{u.source.name} · page {u.source.page}</option>)}
          </NativeSelect>
          <ReferenceMeasurements key={selected.id} projectId={projectId} underlay={selected} elements={model.elements} submit={submit} editBlocked={editBlocked} />
        </> : <p className="text-sm">No PDF underlays. Add a PDF page from the Spaces panel on a floor plan.</p>)}
        <div hidden={tab !== 'handoff'} className="space-y-3">
          <p className="text-sm">{report.modelQuantities.length} model quantity rows · revision {report.capture.revision} plus any working edits.</p>
          <div className="flex flex-wrap gap-1">
            {Object.entries(report.referenceCounts).map(([status, count]) => <Badge key={status} variant="secondary">{count} PDF {status}</Badge>)}
          </div>
          <p className="text-sm text-muted-foreground">PDF measurements never add to model totals. Pending, stale, omitted, and unverified rows are included as evidence only.</p>
          <ReferenceDuplicatesPanel report={report} submit={submit} editBlocked={editBlocked} disabled={downloading} />
          <QuantityAllowancePreview report={report} disabled={downloading} onPlan={setAllowance} />
          <h3 className="font-medium">Scope to check</h3>
          <p className="text-sm text-muted-foreground">
            {report.scopeDeclared ? 'Results apply only to the scope below.' : 'No scope declared. This snapshot cannot certify that everything is measured.'} Name an expected item and pick its evidence. Leave both blank to flag missing scope. To compare a PDF measurement with a model row, pick both.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Expected quantity" placeholder="Expected quantity" className="w-48" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} />
            <NativeSelect aria-label="Model quantity" className="max-w-60" value={modelKey} onChange={(e) => setModelKey(e.target.value)}>
              <option value="">No model row</option>
              {report.modelQuantities.map((r) => <option key={r.key} value={encodeURIComponent(r.key)}>{[r.label, r.measure, r.size, r.stageId, r.typeId].filter(Boolean).join(' · ')} · {r.value} {r.unit}</option>)}
            </NativeSelect>
            <NativeSelect aria-label="PDF quantity" className="max-w-60" value={referenceKey} onChange={(e) => setReferenceKey(e.target.value)}>
              <option value="">No PDF measurement</option>
              {report.pdfMeasurements.map((r) => <option key={referenceValue(r)} value={referenceValue(r)}>{r.label} · {r.value} {r.unit} · {r.status}</option>)}
            </NativeSelect>
            {modelKey && referenceKey && <Input type="number" min={0} step="any" aria-label="Tolerance in model row units" placeholder="Tolerance (0)" className="w-36" value={tolerance} onChange={(e) => setTolerance(e.target.value)} />}
            <Button size="sm" variant="outline" disabled={!label.trim() || scope.length === 100 || downloading} onClick={addScope}>Add scope item</Button>
          </div>
          <ul className="space-y-1">
            {report.scope.map((row, i) => <li key={i} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"><span>{row.label}</span><Badge variant="secondary">{row.status}</Badge>{row.variance !== undefined ? <span>Difference {row.variance} {row.unit}</span> : null}<Button size="sm" variant="ghost" aria-label={`Remove ${row.label}`} onClick={() => setScope(scope.filter((_, n) => i !== n))} disabled={downloading}>Remove</Button></li>)}
          </ul>
          {notice && <p role="status" className="text-sm">{notice}</p>}
          <Button size="sm" onClick={() => void download()} disabled={checking || downloading}>{checking || downloading ? 'Checking PDF sources…' : 'Download quantity snapshot (JSON)'}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
}

function referenceValue(row: { readonly underlayId: string; readonly id: string }): string {
  return JSON.stringify([row.underlayId, row.id])
}
