'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { BarChart3, RefreshCw, X } from 'lucide-react'
import { formatMoney } from '@permitzip/bim-units'
import {
  areaText,
  designMetrics,
  designMetricsChange,
  designMetricsCost,
  unitSystemOf,
  type DesignMetrics,
  type DesignMetricsChange,
  type DesignMetricsCost,
  type ModelState,
  type PricedTakeoff,
  type UnitSystem,
} from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, FieldHint, Label, NativeSelect, Separator } from '@permitzip/bim-ui'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { objectIdentity } from '../object-identity'
import { priceBooksApiFrom } from '../../contracts/bim/cost-source/client'
import { priceWithBook } from '../../contracts/bim/cost-source/cost-source'
import type { PriceBookSummary, ReadablePriceBook } from '../../contracts/bim/cost-source/types'

/**
 * Live design metrics while editing (#2295): gross floor area by use and by
 * level, the floors left out and why, element counts and, when a price book is
 * picked, a cost. The figures come from the kernel's design metrics read,
 * which carries edit by edit (only the floors an edit touched are measured
 * again), so the strip moves with every edit, undo and pack change without a
 * full recount. The price book stays in this session: nothing is written to
 * the model. The same read feeds `documents.designMetrics` and sheet G-012.
 */

const MM2_PER_M2 = 1_000_000
const area = (m2: number, units: UnitSystem): string => areaText(m2 * MM2_PER_M2, units)
const signed = (text: string, value: number): string => (value > 0 ? `+${text}` : value < 0 ? `−${text.replace(/^-/, '')}` : text)
const SHOWN = 6
const UNPRICED_SHOWN = 3

type Books =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly books: readonly PriceBookSummary[] }

type Picked =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading'; readonly id: string }
  | { readonly kind: 'error'; readonly id: string; readonly message: string }
  | { readonly kind: 'ready'; readonly id: string; readonly readable: ReadablePriceBook }

const NO_COST = '__no_cost__'

/** The metrics of a model for its current pack set; null when the read fails (the strip says why). */
export function useDesignMetrics(model: ModelState | null): { readonly metrics: DesignMetrics | null; readonly problem: string | null } {
  // The kernel memoises per record set and pack set and carries across revisions, so this is
  // cheap on every render; keying on the model object also re-reads after a pack switch.
  return useMemo(() => {
    if (!model) return { metrics: null, problem: null }
    try {
      return { metrics: designMetrics(model), problem: null }
    } catch (err) {
      return { metrics: null, problem: err instanceof Error ? err.message : String(err) }
    }
  }, [model])
}

/** Prices the metrics with a price book the reader may read; `not_bound` without one. */
export function costOf(model: ModelState, metrics: DesignMetrics, readable: ReadablePriceBook | null): DesignMetricsCost | { readonly state: 'error'; readonly message: string } {
  if (!readable) return designMetricsCost(metrics, undefined)
  try {
    const priced: PricedTakeoff = priceWithBook(model, readable)
    return designMetricsCost(metrics, { priced })
  } catch (err) {
    return { state: 'error', message: err instanceof Error ? err.message : 'The takeoff could not be priced.' }
  }
}

export function DesignMetricsStrip({ projectId, model }: { readonly projectId: string; readonly model: ModelState | null }) {
  const [open, setOpen] = useState(false)
  const costSource = useEditorHost().data.costSource
  if (!open) {
    return (
      <div className="pointer-events-auto absolute bottom-12 right-3 z-10">
        <Button variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="design-metrics-open" aria-expanded={false}>
          <BarChart3 aria-hidden />
          Metrics
        </Button>
      </div>
    )
  }
  // Remount before rendering a different context. A book ID can exist in multiple
  // projects or accounts. The selection, pending reads and baseline belong together.
  const context = JSON.stringify([projectId, model?.modelId, costSource ? objectIdentity(costSource) : null])
  return <DesignMetricsOpen key={context} costSource={costSource} projectId={projectId} model={model} onClose={() => setOpen(false)} />
}

function DesignMetricsOpen({ costSource, projectId, model, onClose }: {
  readonly costSource: Parameters<typeof priceBooksApiFrom>[0]
  readonly projectId: string
  readonly model: ModelState | null
  readonly onClose: () => void
}) {
  const api = useMemo(() => priceBooksApiFrom(costSource), [costSource])
  const { metrics, problem } = useDesignMetrics(model)
  const [books, setBooks] = useState<Books>({ kind: 'idle' })
  const [picked, setPicked] = useState<Picked>({ kind: 'none' })
  const [baseline, setBaseline] = useState<{ readonly metrics: DesignMetrics; readonly cost: DesignMetricsCost } | null>(null)

  useEffect(() => {
    let live = true
    setBooks({ kind: 'loading' })
    api
      .list(projectId)
      .then((r) => live && setBooks({ kind: 'ready', books: r.books }))
      .catch((err: unknown) => live && setBooks({ kind: 'error', message: err instanceof Error ? err.message : 'The connection dropped.' }))
    return () => {
      live = false
    }
  }, [api, projectId])

  const read = useCallback(
    (id: string) => {
      if (id === NO_COST) return setPicked({ kind: 'none' })
      const pending = { kind: 'loading', id } as const
      setPicked(pending)
      api
        .read(id, projectId)
        .then((readable) => setPicked((p) => (p === pending ? { kind: 'ready', id, readable } : p)))
        .catch((err: unknown) => setPicked((p) => (p === pending ? { kind: 'error', id, message: err instanceof Error ? err.message : 'The book did not load.' } : p)))
    },
    [api, projectId],
  )

  // A different or reloaded book is a new readable object, so the cost is read again.
  const readable = picked.kind === 'ready' ? picked.readable : null
  const cost = useMemo(() => (model && metrics ? costOf(model, metrics, readable) : null), [model, metrics, readable])
  const change = useMemo((): DesignMetricsChange | null => {
    if (!baseline || !metrics || !cost || cost.state === 'error') return null
    return designMetricsChange({ ...baseline.metrics, cost: baseline.cost }, { ...metrics, cost })
  }, [baseline, metrics, cost])

  return (
    <div className="pointer-events-auto absolute bottom-12 right-3 z-10 max-h-[calc(100%-15rem)] w-80 overflow-y-auto">
      <DesignMetricsPanel
        units={unitSystemOf(model)}
        metrics={metrics}
        problem={problem}
        cost={cost}
        change={change}
        baselineRevision={baseline?.metrics.basis.revision ?? null}
        onClose={onClose}
        onSetBaseline={metrics && cost && cost.state !== 'error' ? () => setBaseline({ metrics, cost }) : undefined}
        onClearBaseline={baseline ? () => setBaseline(null) : undefined}
        priceBook={
          <Field>
            <Label htmlFor="design-metrics-book">Cost from</Label>
            <div className="flex items-center gap-1.5">
              <NativeSelect
                id="design-metrics-book"
                data-testid="design-metrics-book"
                value={picked.kind === 'none' ? NO_COST : picked.id}
                onChange={(e) => read(e.target.value)}
                disabled={books.kind !== 'ready'}
              >
                <option value={NO_COST}>No cost (pick a price book)</option>
                {books.kind === 'ready' && books.books.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </NativeSelect>
              <Button variant="ghost" size="icon-sm" aria-label="Read the price book again" title="Read the price book again" disabled={picked.kind === 'none' || picked.kind === 'loading'} onClick={() => picked.kind !== 'none' && read(picked.id)} data-testid="design-metrics-book-reload">
                <RefreshCw aria-hidden />
              </Button>
            </div>
            <FieldHint>
              {books.kind === 'loading' && 'Reading the price books you may use…'}
              {books.kind === 'error' && `The price books did not load: ${books.message}`}
              {books.kind === 'ready' && books.books.length === 0 && 'No price book is shared with this project.'}
              {picked.kind === 'loading' && 'Reading the price book…'}
              {picked.kind === 'error' && `The price book did not load: ${picked.message}`}
              {(books.kind === 'ready' && books.books.length > 0 && picked.kind !== 'loading' && picked.kind !== 'error') && 'Stays in this session; never written to the model.'}
            </FieldHint>
          </Field>
        }
      />
    </div>
  )
}

export function DesignMetricsPanel({
  units,
  metrics,
  problem,
  cost,
  change,
  baselineRevision,
  priceBook,
  onClose,
  onSetBaseline,
  onClearBaseline,
}: {
  readonly units: UnitSystem
  readonly metrics: DesignMetrics | null
  readonly problem: string | null
  readonly cost: DesignMetricsCost | { readonly state: 'error'; readonly message: string } | null
  readonly change: DesignMetricsChange | null
  readonly baselineRevision: number | null
  readonly priceBook?: React.ReactNode
  readonly onClose?: () => void
  readonly onSetBaseline?: () => void
  readonly onClearBaseline?: () => void
}) {
  const g = metrics?.grossArea
  const notes = metrics ? [metrics.grossArea.untagged, metrics.notMeasured, metrics.demolished].filter((l) => l.count > 0) : []
  const kinds = metrics ? Object.entries(metrics.counts.byKind).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)) : []
  return (
    <Card className="gap-3 p-3" data-testid="design-metrics" aria-label="Design metrics">
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="text-sm">Design metrics</CardTitle>
        <div className="flex items-center gap-1.5">
          {metrics && <Badge variant="secondary" data-testid="design-metrics-revision">r{metrics.basis.revision}</Badge>}
          {onClose && (
            <Button variant="ghost" size="icon-sm" aria-label="Close design metrics" onClick={onClose} data-testid="design-metrics-close">
              <X aria-hidden />
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="gap-2">
        {problem && (
          <Alert variant="destructive">
            <AlertDescription>The metrics could not be read: {problem}</AlertDescription>
          </Alert>
        )}
        {g && (
          <>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-(--mutiny-muted)">Gross area</span>
              <span className="text-base font-semibold tabular-nums" data-testid="design-metrics-gross">{area(g.total.value, units)}</span>
            </div>
            <p className="text-xs text-(--mutiny-muted)">
              {g.floors} {g.floors === 1 ? 'floor' : 'floors'} · {(metrics?.counts.total ?? 0).toLocaleString('en-US')} elements
            </p>
            {g.byUse.length > 0 && (
              <MetricList title="By use" testId="design-metrics-by-use" rows={g.byUse.map((u) => ({ key: u.use, label: u.use.replace(/_/g, ' '), value: area(u.area.value, units) }))} />
            )}
            {g.byLevel.length > 0 && (
              <MetricList title="By level" testId="design-metrics-by-level" rows={g.byLevel.map((l) => ({ key: l.levelId ?? '(none)', label: l.level ?? (l.levelId ? `${l.levelId} (level gone)` : 'On no level'), value: area(l.area.value, units) }))} />
            )}
            {notes.length > 0 && (
              <Alert data-testid="design-metrics-notes">
                <AlertDescription>
                  <ul className="flex flex-col gap-1 text-xs">
                    {notes.map((n) => <li key={n.message}>{n.message}</li>)}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {kinds.length > 0 && (
              <MetricList title="Elements" testId="design-metrics-kinds" rows={kinds.map(([k, n]) => ({ key: k, label: k.replace(/_/g, ' '), value: n.toLocaleString('en-US') }))} />
            )}
          </>
        )}
        <Separator />
        {priceBook}
        {cost && <CostLine cost={cost} />}
        <Separator />
        <div className="flex flex-col gap-1.5" data-testid="design-metrics-since">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-(--mutiny-muted)">{baselineRevision === null ? 'No baseline set' : `Since r${baselineRevision}`}</span>
            <div className="flex gap-1">
              {onSetBaseline && <Button variant="outline" size="sm" onClick={onSetBaseline} data-testid="design-metrics-set-baseline">{baselineRevision === null ? 'Set baseline' : 'Reset here'}</Button>}
              {onClearBaseline && <Button variant="ghost" size="sm" onClick={onClearBaseline}>Clear</Button>}
            </div>
          </div>
          {change && <ChangeLines change={change} units={units} />}
        </div>
      </CardContent>
    </Card>
  )
}

function MetricList({ title, rows, testId }: { readonly title: string; readonly rows: readonly { key: string; label: string; value: string }[]; readonly testId: string }) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, SHOWN)
  return (
    <div className="flex flex-col gap-0.5" data-testid={testId}>
      <span className="text-xs font-medium text-(--mutiny-muted)">{title}</span>
      <ul className="flex flex-col">
        {shown.map((r) => (
          <li key={r.key} className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate">{r.label}</span>
            <span className="tabular-nums">{r.value}</span>
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && (
        <Button variant="link" size="sm" className="h-6 self-start px-0 text-xs" onClick={() => setAll((a) => !a)}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </Button>
      )}
    </div>
  )
}

function CostLine({ cost }: { readonly cost: DesignMetricsCost | { readonly state: 'error'; readonly message: string } }) {
  if (cost.state === 'error') {
    return (
      <Alert variant="destructive" data-testid="design-metrics-cost">
        <AlertDescription>No cost: {cost.message}</AlertDescription>
      </Alert>
    )
  }
  if (cost.state === 'not_bound') return <p className="text-xs text-(--mutiny-muted)" data-testid="design-metrics-cost">{cost.message}</p>
  return (
    <div className="flex flex-col gap-1" data-testid="design-metrics-cost">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-(--mutiny-muted)">Cost</span>
        <span className="text-base font-semibold tabular-nums" data-testid="design-metrics-cost-total">{formatMoney(cost.total)}</span>
      </div>
      {cost.coverage !== 'complete' && (
        <Badge variant="outline" className="self-start" data-testid="design-metrics-coverage">{cost.coverage === 'partial' ? 'Partly priced' : 'Nothing priced'}</Badge>
      )}
      {cost.unpriced.length > 0 && (
        <div className="flex flex-col gap-0.5 text-xs text-(--mutiny-muted)" data-testid="design-metrics-unpriced">
          <span>
            No price for {cost.unpriced.length} {cost.unpriced.length === 1 ? 'group' : 'groups'}, not counted as zero:
          </span>
          <ul className="flex flex-col">
            {cost.unpriced.slice(0, UNPRICED_SHOWN).map((u) => (
              <li key={u.what} className="truncate" title={u.reason}>
                {u.what}
                {u.elementCount ? ` (${u.elementCount.toLocaleString('en-US')})` : ''}: {u.reason}
              </li>
            ))}
            {cost.unpriced.length > UNPRICED_SHOWN && <li>and {(cost.unpriced.length - UNPRICED_SHOWN).toLocaleString('en-US')} more</li>}
          </ul>
        </div>
      )}
    </div>
  )
}

function ChangeLines({ change, units }: { readonly change: DesignMetricsChange; readonly units: UnitSystem }) {
  const g = change.grossArea
  const c = change.cost
  return (
    <ul className="flex flex-col gap-0.5 text-xs" data-testid="design-metrics-change">
      <li className="flex justify-between gap-2">
        <span>Gross area</span>
        <span className="tabular-nums">{'withheld' in g ? g.withheld : signed(area(Math.abs(g.total.value), units), g.total.value)}</span>
      </li>
      {!('withheld' in g) && g.byUse.map((u) => (
        <li key={u.use} className="flex justify-between gap-2 text-(--mutiny-muted)">
          <span>{u.use.replace(/_/g, ' ')}</span>
          <span className="tabular-nums">{signed(area(Math.abs(u.area.value), units), u.area.value)}</span>
        </li>
      ))}
      <li className="flex justify-between gap-2">
        <span>Cost</span>
        <span className="tabular-nums">{'withheld' in c ? c.withheld : signed(formatMoney({ ...c.amount, minor: Math.abs(c.amount.minor) }), c.amount.minor)}</span>
      </li>
    </ul>
  )
}
