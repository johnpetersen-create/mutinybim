// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { type BimElement, type ReconcileChoice, reconciliationDependencies } from '@permitzip/bim-kernel'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import { Button, Dialog, DialogHeader, DialogTitle, DialogDescription, DialogContent, NativeSelect, Input, Badge } from '@permitzip/bim-ui'
import type { ReviewComparisonSession } from './Reviews'

const words = z.string()
const origin = z.object({ modelId: words, revision: z.number() }).nullish()
const sync = z.object({
  tracking: z.enum(['unlinked', 'tracking', 'untracked']).optional(),
  head: z.number().nullable(), reviewed: z.object({ revision: z.number(), destinationRevision: z.number() }).nullable(),
  accepted: z.object({ earliest: z.number(), latest: z.number(), objects: z.number() }).nullable(),
  upstreamRevisions: z.number().nullable(), localRevisions: z.number().nullable(),
})
const sources = z.looseObject({ sources: z.array(z.looseObject({ id: words, name: words, canStage: z.boolean(), sync: sync.optional() })) })
const row = z.looseObject({
  id: words, label: words, kind: words, state: words, target: words.optional(), baseline: z.number().optional(),
  differences: z.array(z.looseObject({ path: words, before: words, after: words })),
  candidates: z.array(words), impacts: z.array(words), dependencies: z.array(words), blocked: z.boolean(), keepOnly: z.boolean().optional(), inherited: z.boolean().optional(), warning: words.optional(), caution: words.optional(),
})
const record = z.custom<BimElement>(v => z.looseObject({ id: words, kind: words, version: z.number() }).safeParse(v).success)
const impact = z.object({
  branchId: words, total: z.number(), truncated: z.boolean(),
  sample: z.array(z.object({ id: words, kind: words, nearby: z.boolean() })),
})
const handoff = z.discriminatedUnion('action', [
  z.looseObject({ action: z.literal('useSnapshot'), snapshot: words }),
  z.looseObject({ action: z.enum(['fork', 'requestPermission', 'compareLatest', 'unavailable']) }),
])
const preview = z.looseObject({ sync, handoff: handoff.optional(), snapshot: words.optional(), upstream: origin, forkBase: origin, canStage: z.boolean(), revision: z.number(), destination: z.number(), rows: z.array(row), missing: z.array(words),
  branchScope: z.object({ kind: z.enum(['mapped', 'adopted']), objects: z.number(), maxBranches: z.number(), sampleLimit: z.number() }).optional(),
  branchCheck: words.optional(), branchImpacts: z.array(impact).optional(),
  problems: z.array(words), removed: z.array(words), branches: z.array(words), records: z.array(record) })
type Preview = z.infer<typeof preview>
type Props = { destination: string; onComparison: (session: ReviewComparisonSession | null) => void; close: () => void }
const message = (e: unknown) => e instanceof Error ? e.message : 'Check your access and compare again.'

export function UpdateCount({ destination }: { destination: string }) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const url = '/api/models/' + encodeURIComponent(destination) + '/reconcile?updates=1'
    void readAnswer(fetch(url, { signal: controller.signal }), sources, 'check updates')
      .then(result => setCount(result.sources.filter(m => m.sync?.upstreamRevisions).length))
      .catch(() => { /* Source picker can retry without blocking the menu. */ })
    return () => controller.abort()
  }, [destination])
  return count ? <Badge className="ml-auto" aria-label={count + " updated sources"}>{count}</Badge> : null
}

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
      setSource(result.sources.find(m => m.sync?.upstreamRevisions)?.id ?? result.sources[0]?.id ?? '')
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
  async function request(stage = false, snapshot = data?.snapshot) {
    setBusy(true)
    setError('')
    try {
      const response = fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source, snapshot, revision: revision === '' ? null : Number(revision), destination: data?.destination, expectedOrigin: snapshot ? { modelId: source, revision: Number(revision) } : data?.upstream, expectedForkBase: data?.forkBase,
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
  async function markReviewed(p: Preview) {
    setBusy(true)
    setError('')
    try {
      await readAnswer(fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source, revision: p.revision, destination: p.destination, expectedOrigin: p.snapshot ? null : p.upstream, expectedForkBase: p.forkBase,
          markReviewed: true, choices: [] }) }), z.object({ reviewed: z.literal(true) }), 'save the review marker')
      const reviewed = { revision: p.upstream?.revision ?? p.revision, destinationRevision: p.destination }
      const status = { ...p.sync, tracking: "tracking" as const, reviewed, localRevisions: 0,
        upstreamRevisions: p.sync.head == null ? null : Math.max(0, p.sync.head - Math.max(reviewed.revision, p.sync.accepted?.latest ?? 0)) }
      setData({ ...p, sync: status })
      if (options) setOptions({ sources: options.sources.map(m => m.id === (p.upstream?.modelId ?? source) ? { ...m, sync: status } : m) })
    } catch (e) { setError(message(e)); setReady(false) } finally { setBusy(false) }
  }
  async function stopTracking(p: Preview) {
    setBusy(true)
    setError('')
    try {
      const tracked = p.upstream?.modelId ?? source
      await readAnswer(fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: tracked, destination: p.destination, unlink: true }) }),
        z.object({ unlinked: z.literal(true) }), 'stop tracking this source')
      setData({ ...p, sync: { ...p.sync, tracking: 'unlinked', reviewed: null, upstreamRevisions: null, localRevisions: null } })
      if (options) setOptions({ sources: options.sources.map(m => m.id === tracked ? { ...m, sync: undefined } : m) })
    } catch (e) { setError(message(e)); setReady(false) } finally { setBusy(false) }
  }
  function choose(c: ReconcileChoice) {
    setReady(false)
    setChoices(new Map(choices).set(c.id, c))
  }
  function dependencies() {
    if (!data) return
    try {
      const expanded = reconciliationDependencies(data.rows, [...choices.values()])
      setChoices(new Map(expanded.map(c => [c.id, c])))
      setError('')
      setReady(false)
    } catch (e) { setError(message(e)) }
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
            {options?.sources.map(m => <option key={m.id} value={m.id}>{m.name}{m.sync?.upstreamRevisions ? ' · +' + m.sync.upstreamRevisions + ' upstream' : m.sync ? ' · Tracked' : ''}{!m.canStage && ' · Shared'}</option>)}
          </NativeSelect></label>
          <label className="w-32 text-sm">Main revision<Input type="number" min="0" value={revision} placeholder="Latest" onChange={e => { reset(); setRevision(e.target.value) }} /></label>
          <Button disabled={!source} onClick={() => { reset(); setRevision('') }} variant="outline">Reset</Button>
          <Button disabled={!source} onClick={() => void request()}>{data ? 'Preview selection' : 'Compare'}</Button>
        </div>
        {options && !options.sources.length && <p>Choose another model you own or ask its owner for edit access.</p>}
        {canStage === false && <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span>Preview only.</span>
          {!data?.handoff && <span>Compare to check for a retained copy of this revision.</span>}
          {data?.handoff?.action === 'requestPermission' && <>
            <Button asChild size="sm" variant="outline"><a href={'/models/' + encodeURIComponent(source) + '/share'} target="_blank" rel="noopener noreferrer">Check or request fork permission</a></Button>
            <span>Use your personal share for r{data.revision}. After approval, preview again.</span>
          </>}
          {data?.handoff?.action === 'compareLatest' && <span>No retained copy of r{data.revision}. Reset and compare the latest Main to check fork access.</span>}
          {data?.handoff?.action === 'unavailable' && <span>Could not verify fork access. Check My models and try again.</span>}
          {data?.handoff?.action === 'fork' && <>
            <Button asChild size="sm" variant="outline"><a href={'/models/' + encodeURIComponent(source) + '/fork'} target="_blank" rel="noopener noreferrer">Fork to My models</a></Button>
            <span>After saving a copy, return here and preview your selection again.</span>
          </>}
          {data?.handoff?.action === 'useSnapshot' && <>
            <Button size="sm" onClick={() => { if (data.handoff?.action === 'useSnapshot') void request(false, data.handoff.snapshot) }}>Use retained snapshot</Button>
            <span>Preview these decisions using your copy of r{data.revision}. Later edits in the copy stay separate.</span>
          </>}
        </div>}
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">Checking model revisions…</p>}
        {data && <>
          <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
            <b>{data.sync.head == null ? 'Upstream unavailable' : 'Upstream r' + data.sync.head}</b>
            {data.forkBase && <span>Forked from r{data.forkBase.revision} · inherited matches use the original snapshot{!data.sync.reviewed && data.sync.localRevisions != null && ' · ' + data.sync.localRevisions + ' local revisions since fork'}</span>}
            {data.sync.reviewed && <span>Reviewed r{data.sync.reviewed.revision} against Main r{data.sync.reviewed.destinationRevision} · {data.sync.localRevisions ?? 'Unknown'} local revisions since</span>}
            {data.sync.accepted && <span>{data.sync.accepted.objects} accepted matches on Main · r{data.sync.accepted.earliest}–{data.sync.accepted.latest}</span>}
            {!!data.sync.upstreamRevisions && <Badge>{data.sync.upstreamRevisions} newer upstream</Badge>}
            {(!data.sync.reviewed || (data.upstream?.revision ?? data.revision) >= data.sync.reviewed.revision &&
              ((data.upstream?.revision ?? data.revision) !== data.sync.reviewed.revision || data.destination !== data.sync.reviewed.destinationRevision)) &&
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void markReviewed(data)}>{data.sync.tracking === 'unlinked' ? 'Resume tracking and mark reviewed' : 'Mark reviewed for me'}</Button>}
            {data.sync.tracking === 'tracking' && <Button variant="outline" size="sm" onClick={() => void stopTracking(data)}>Stop tracking for me</Button>}
            {data.sync.tracking === 'unlinked' && <span>Updates hidden for you. Accepted matches and access are unchanged.</span>}
            <span>Marking reviewed leaves object decisions open.</span>
          </div>
          {data.upstream && <p role="status">Fork snapshot r0 tracks upstream r{data.upstream.revision}. Later snapshots of the same source reuse reviewed matches.</p>}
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
                <div className="min-w-48 flex-1 break-words"><b>{r.kind} · {r.label}</b> <Badge variant="outline">{r.inherited && r.state === 'accepted' ? 'inherited' : r.state}</Badge>
                  <p>{r.warning} {r.caution}{r.blocked && !r.keepOnly && ' Reference only. Resolve in the source or defer.'}</p>
                  <details><summary>{r.differences.length} {r.differences.length === 1 ? 'difference' : 'differences'} · {r.dependencies.length} {r.dependencies.length === 1 ? 'dependency' : 'dependencies'} · {r.impacts.length} affected</summary>
                    {r.differences.map(f => <p key={f.path}>{f.path} · {f.before} → {f.after}</p>)}
                    <p>Source {r.id} {r.baseline !== undefined && (r.inherited ? '· forked at r' : '· last reviewed r') + r.baseline}</p>
                    <p>Requires {r.dependencies.join(', ') || 'none'}</p><p>Check {r.impacts.join(', ') || 'layout and clearances'}</p>
                  </details>
                </div>
                <div className="w-56 break-all">{r.baseline !== undefined ? r.target : <NativeSelect aria-label={'Match ' + r.id}
                  value={c.target === null ? '+' : c.target ?? r.target ?? (r.state === 'ambiguous' ? '' : '+')}
                  onChange={e => choose({ ...c, target: e.target.value === '+' ? null : e.target.value })}>
                  {r.state === 'ambiguous' && <option disabled value="">Choose a match</option>}
                  {r.candidates.map(id => <option key={id} value={id}>{id}</option>)}<option value="+">New object</option>
                </NativeSelect>}</div>
                <div className="w-36"><NativeSelect aria-label={'Decision ' + r.id} disabled={(r.blocked && !r.keepOnly) || r.state === 'accepted' || r.state === 'local edits'} value={c.action}
                  onChange={e => choose({ ...c, action: e.target.value === 'adopt' ? 'adopt' : e.target.value === 'keep' ? 'keep' : 'defer' })}>
                  <option value="defer">Defer</option><option value="keep" disabled={c.target === null || !(c.target || r.target)}>Keep local</option><option value="adopt" disabled={r.keepOnly}>Adopt</option>
                </NativeSelect></div>
              </div>
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Button variant="outline" onClick={dependencies}>Include dependencies</Button>
            <span>Keep matches and adopt new dependencies. Review updated, ambiguous and conflicting dependencies separately.</span>
          </div>
          {ready && <div className="text-sm" role="status">{data.records.length} {data.records.length === 1 ? 'object' : 'objects'} {canStage ? 'to stage' : 'in selection'}
            {!!data.missing.length && <p>Resolve dependencies first · {data.missing.join(', ')}</p>}
            {!!data.removed.length && <p>Missing from this revision. Retained locally for review · {data.removed.join(', ')}</p>}
            {data.problems.map(p => <p key={p}>{p}</p>)}
            {data.branchScope && data.branchScope.objects > 0 && <>
              <p className="mt-2 font-medium">Engineering review · {data.branchScope.kind === 'mapped'
                ? 'Previously matched updates, conflicts and removals' : 'Selected adoptions'} ({data.branchScope.objects})</p>
              <p>Open branches checked · {data.branchImpacts?.length ?? 0} (limit {data.branchScope.maxBranches}).
                {' '}Showing up to {data.branchScope.sampleLimit} affected IDs per branch.</p>
              {data.branchCheck !== 'checked' && <p>Branch check incomplete · {data.branchCheck}. Review remaining branches separately.</p>}
            </>}
            {data.branches.map((b, i) => {
              const hit = data.branchImpacts?.[i]
              if (!hit?.total) return <p key={b}>Recheck {b}</p>
              return <details key={hit.branchId}>
                <summary className="cursor-pointer">Recheck {b} · {hit.sample.length} of {hit.total} shown{hit.truncated ? ' (sample)' : ''}</summary>
                <ul className="pl-4">{hit.sample.map(object => <li key={object.id}>
                  {object.kind} · {object.id} · {object.nearby ? 'nearby in plan' : 'linked by reference'}
                </li>)}</ul>
              </details>
            })}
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
