// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react'
import { z } from 'zod'
import type { BimElement, ReconcileChoice } from '@permitzip/bim-kernel'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import { Button, Dialog, DialogHeader, DialogTitle, DialogDescription, DialogContent, NativeSelect, Input, Badge } from '@permitzip/bim-ui'
import type { ReviewComparisonSession } from './Reviews'

const words = z.string()
const sources = z.looseObject({ sources: z.array(z.looseObject({ id: words, name: words, canStage: z.boolean() })) })
const row = z.looseObject({
  id: words, label: words, kind: words, state: words, target: words.optional(), baseline: z.number().optional(),
  differences: z.array(z.looseObject({ path: words, before: words, after: words })),
  candidates: z.array(words), impacts: z.array(words), dependencies: z.array(words), blocked: z.boolean(), caution: words.optional(),
})
const record = z.custom<BimElement>(v => z.looseObject({ id: words, kind: words, version: z.number() }).safeParse(v).success)
const preview = z.looseObject({ canStage: z.boolean(), revision: z.number(), destination: z.number(), rows: z.array(row), missing: z.array(words),
  problems: z.array(words), removed: z.array(words), branches: z.array(words), records: z.array(record) })
type Preview = z.infer<typeof preview>
type Props = { destination: string; onComparison: (session: ReviewComparisonSession | null) => void; close: () => void }
const message = (e: unknown) => e instanceof Error ? e.message : 'Check your access and compare again.'

export function Reconciliation({ destination, onComparison, close }: Props) {
  const endpoint = '/api/models/' + encodeURIComponent(destination) + '/reconcile'
  const [options, setOptions] = useState<z.infer<typeof sources>>()
  const [source, setSource] = useState('')
  const [revision, setRevision] = useState('')
  const [name, setName] = useState('Reconcile native changes')
  const [data, setData] = useState<Preview>()
  const [choices, setChoices] = useState(new Map<string, ReconcileChoice>())
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [showing, setShowing] = useState(false)
  const [page, setPage] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void readAnswer(fetch(endpoint, { signal: controller.signal }), sources, 'list sources').then(result => {
      setOptions(result)
      setSource(result.sources[0]?.id ?? '')
    }).catch(e => { if (!controller.signal.aborted) setError(message(e)) })
    return () => controller.abort()
  }, [endpoint])
  function reset() {
    setData(undefined)
    setReady(false)
    setChoices(new Map())
    setError('')
    setPage(0)
  }
  async function request(stage = false) {
    setBusy(true)
    setError('')
    try {
      const response = fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source, revision: revision === '' ? null : Number(revision), destination: data?.destination,
          choices: [...choices.values()], name: stage ? name : undefined }) })
      if (stage) {
        const result = await readAnswer(response, z.looseObject({ branch: words }), 'create the branch')
        location.assign('/m/' + encodeURIComponent(destination) + '?branch=' + encodeURIComponent(result.branch) + '&view=3d')
        return
      }
      const result = await readAnswer(response, preview, 'compare models')
      setData(result)
      setRevision(String(result.revision))
      setReady(true)
    } catch (e) { setError(message(e)); setReady(false) } finally { setBusy(false) }
  }
  function choose(c: ReconcileChoice) {
    setReady(false)
    setChoices(new Map(choices).set(c.id, c))
  }
  function dependencies() {
    if (!data) return
    const byId = new Map(data.rows.map(r => [r.id, r]))
    const next = new Map(choices)
    const queue = new Set([...next.values()].filter(c => c.action === 'adopt').map(c => c.id))
    for (const id of queue) for (const dep of byId.get(id)?.dependencies ?? []) {
      const r = byId.get(dep)
      if (!r || r.state === 'accepted' || r.state === 'local edits' || next.has(dep) || r.blocked || r.state === 'ambiguous' || r.state === 'conflict') continue
      next.set(dep, { id: dep, action: r.target ? 'keep' : 'adopt' })
      if (!r.target) queue.add(dep)
    }
    setChoices(next)
    setReady(false)
  }
  function compare(p: Preview) {
    setShowing(true)
    const back = () => { onComparison(null); setShowing(false) }
    onComparison({ close: back, details: back, detailsLabel: 'Back to choices', review: {
      modelId: destination, revision: p.destination, branchId: null,
      comparison: { native: true, title: name, summary: 'Proposed changes from revision ' + p.revision,
        changes: p.records.map(after => ({ id: after.id, after, label: after.kind + ' · ' + after.id, rationale: 'Check connected work before merging.' })) },
    } })
  }
  const rows = data?.rows.filter(r => [r.id, r.label, r.kind, r.state, r.target, choices.get(r.id)?.action].join(' ').toLowerCase().includes(filter.toLowerCase())) ?? []
  const canStage = data?.canStage ?? options?.sources.find(m => m.id === source)?.canStage
  const valid = ready && data && data.records.length > 0 && !data.missing.length && !data.problems.length
  return <Dialog open={!showing} onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
      <DialogHeader><DialogTitle>Reconcile another model</DialogTitle>
        <DialogDescription>Compare with Main. Previewing changes leaves both models unchanged. Check engineering calculations and clearances before merging.</DialogDescription>
      </DialogHeader>
      <fieldset disabled={busy} className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-sm">Source model<NativeSelect value={source} onChange={e => { reset(); setSource(e.target.value); setRevision('') }}>
            {options?.sources.map(m => <option key={m.id} value={m.id}>{m.name}{!m.canStage && ' · Preview only'}</option>)}
          </NativeSelect></label>
          <label className="w-32 text-sm">Main revision<Input type="number" min="0" value={revision} placeholder="Latest" onChange={e => { reset(); setRevision(e.target.value) }} /></label>
          <Button disabled={!source} onClick={() => { reset(); setRevision('') }} variant="outline">Reset</Button>
          <Button disabled={!source} onClick={() => void request()}>{data ? 'Preview selection' : 'Compare'}</Button>
        </div>
        {options && !options.sources.length && <p>Choose another model you own or ask its owner for edit access.</p>}
        {canStage === false && <p role="status">Preview only. You can compare this shared model and inspect changes in 3D. To create a branch, use a source you own.</p>}
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">Checking model revisions…</p>}
        {data && <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge>Main r{data.destination}</Badge><span>{rows.length} objects</span>
            <Input className="w-60" aria-label="Filter objects" placeholder="Find a kind, ID or conflict" value={filter} onChange={e => { setFilter(e.target.value); setPage(0) }} />
            <Button variant="outline" size="sm" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
            <Button variant="outline" size="sm" disabled={(page + 1) * 25 >= rows.length} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
          <div className="max-h-[36vh] divide-y divide-(--mutiny-border) overflow-auto text-sm">
            {rows.slice(page * 25, page * 25 + 25).map(r => {
              const c = choices.get(r.id) ?? { id: r.id, action: 'defer' }
              return <div key={r.id} className="flex flex-wrap items-start gap-3 py-2">
                <div className="min-w-48 flex-1 break-words"><b>{r.kind} · {r.label}</b> <Badge variant="outline">{r.state}</Badge>
                  <p>{r.caution}{r.blocked && ' Reference only. Resolve in the source or defer.'}</p>
                  <details><summary>{r.differences.length} differences · {r.dependencies.length} dependencies · {r.impacts.length} affected</summary>
                    {r.differences.map(f => <p key={f.path}>{f.path} · {f.before} → {f.after}</p>)}
                    <p>Source {r.id} {r.baseline !== undefined && '· last reviewed r' + r.baseline}</p>
                    <p>Requires {r.dependencies.join(', ') || 'none'}</p><p>Check {r.impacts.join(', ') || 'layout and clearances'}</p>
                  </details>
                </div>
                <div className="w-56 break-all">{r.baseline !== undefined ? r.target : <NativeSelect aria-label={'Match ' + r.id}
                  value={c.target === null ? '+' : c.target ?? r.target ?? (r.state === 'ambiguous' ? '' : '+')}
                  onChange={e => choose({ ...c, target: e.target.value === '+' ? null : e.target.value })}>
                  {r.state === 'ambiguous' && <option disabled value="">Choose a match</option>}
                  {r.candidates.map(id => <option key={id} value={id}>{id}</option>)}<option value="+">New object</option>
                </NativeSelect>}</div>
                <div className="w-36"><NativeSelect aria-label={'Decision ' + r.id} disabled={r.blocked || r.state === 'accepted' || r.state === 'local edits'} value={c.action}
                  onChange={e => choose({ ...c, action: e.target.value === 'adopt' ? 'adopt' : e.target.value === 'keep' ? 'keep' : 'defer' })}>
                  <option value="defer">Defer</option><option value="keep" disabled={c.target === null || !(c.target || r.target)}>Keep local</option><option value="adopt">Adopt</option>
                </NativeSelect></div>
              </div>
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Button variant="outline" onClick={dependencies}>Include dependencies</Button>
            <span>Keep matched dependencies and adopt new ones. Resolve conflicts separately.</span>
          </div>
          {ready && <div className="text-sm" role="status">{data.records.length} {data.records.length === 1 ? 'object' : 'objects'} {canStage ? 'to stage' : 'in selection'}
            {!!data.missing.length && <p>Resolve dependencies first · {data.missing.join(', ')}</p>}
            {!!data.removed.length && <p>Missing from this revision. Retained locally for review · {data.removed.join(', ')}</p>}
            {data.problems.map(p => <p key={p}>{p}</p>)}
            {data.branches.map(b => <p key={b}>Recheck {b}</p>)}
          </div>}
          <div className="flex flex-wrap gap-2">{canStage && <Input className="min-w-40 flex-1" aria-label="Branch name" value={name} onChange={e => setName(e.target.value)} />}
            <Button variant="outline" disabled={!valid} onClick={() => compare(data)}>Compare in model</Button>
            {canStage && <Button disabled={!valid || !name.trim()} onClick={() => void request(true)}>Create review branch</Button>}
          </div>
        </>}
      </fieldset>
    </DialogContent>
  </Dialog>
}
