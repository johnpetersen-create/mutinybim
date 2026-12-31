'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { BarChart3, RefreshCw, X } from 'lucide-react'
import { formatMoney } from '@permitzip/bim-units'
import {
  areaText,
  carbonFactorSourcesFor,
  designMetrics,
  designMetricsAtHistory,
  designMetricsCarbon,
  designMetricsChange,
  designMetricsCost,
  designMetricsEnergy,
  unitSystemOf,
  type BimElement,
  type CarbonFactorSourceDef,
  type DesignMetrics,
  type DesignMetricsCarbon,
  type DesignMetricsChange,
  type DesignMetricsCost,
  type DesignMetricsEnergy,
  type ModelState,
  type PricedTakeoff,
  type UnitSystem,
} from '@permitzip/bim-kernel'
import { STATE_AT_MAX_IDS } from '@permitzip/bim-sync/branch-limits'
import { Alert, AlertDescription, Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, FieldHint, Label, NativeSelect, Separator } from '@permitzip/bim-ui'
import { useEditorHost } from '@permitzip/bim-editor/host'
import type { EditorCarbonSourcePort } from '@permitzip/bim-editor-host'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { DELTA_MAX_CHANGED } from '../../contracts/bim/change-orders/delta-read'
import { priceBooksApiFrom } from '../../contracts/bim/cost-source/client'
import { priceWithBook } from '../../contracts/bim/cost-source/cost-source'
import type { PriceBookSummary, ReadablePriceBook } from '../../contracts/bim/cost-source/types'
import type { BranchChannel } from '../branches/useBranches'
import { channelHistoryReads } from '../change-orders/useQuantityDelta'
import { objectIdentity } from '../object-identity'
import { carbonSourcesApiFrom, type CarbonFactorSourceSummary } from './carbon-source-client'

/**
 * Live design metrics while editing (#2295): gross floor area by use and by
 * level, the floors left out and why, element counts, session-only cost and
 * A1–A3 embodied carbon (#2147), the latest recorded energy simulation with
 * explicit staleness tracking, and the change since the last saved version
 * (falling back to a session baseline when no saved version is available).
 *
 * All live figures come from the kernel's incremental edit-spine reads
 * (`designMetrics`, `designMetricsCarbon`, `designMetricsEnergy`,
 * `designMetricsAtHistory`), so edits move only the touched elements without
 * full-model rescans or synchronous energy runs. Cost and carbon factor
 * sources stay in this session: nothing is written to the model.
 */

const MM2_PER_M2 = 1_000_000
const KWH_PER_M2_TO_KBTU_PER_FT2 = 0.31699833
const area = (m2: number, units: UnitSystem): string => areaText(m2 * MM2_PER_M2, units)
const signed = (text: string, value: number): string => (value > 0 ? `+${text}` : value < 0 ? `−${text.replace(/^-/, '')}` : text)
const SHOWN = 6
const UNPRICED_SHOWN = 3

const FMT_INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const FMT_DEC1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const FMT_DEC2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

type SavedVersionEntry = Extract<VersionEntry, { kind: 'saved' }>

type Books =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly books: readonly PriceBookSummary[] }

type PickedBook =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading'; readonly id: string }
  | { readonly kind: 'error'; readonly id: string; readonly message: string }
  | { readonly kind: 'ready'; readonly id: string; readonly readable: ReadablePriceBook }

type CarbonList =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly sources: readonly CarbonFactorSourceSummary[] }

type PickedCarbon =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading'; readonly id: string }
  | { readonly kind: 'error'; readonly id: string; readonly message: string }
  | { readonly kind: 'ready'; readonly id: string; readonly source: CarbonFactorSourceDef }

type SavedBaselineState =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading'; readonly versionId: string; readonly name: string; readonly revision: number }
  | { readonly kind: 'unavailable'; readonly versionId: string; readonly name: string; readonly revision: number; readonly message: string }
  | {
      readonly kind: 'ready'
      readonly versionId: string
      readonly name: string
      readonly revision: number
      readonly model: ModelState
      readonly metrics: DesignMetrics
    }

export interface DesignMetricsBaselineInfo {
  readonly kind: 'none' | 'saved' | 'session'
  readonly revision: number | null
  readonly label: string
  readonly status?: 'loading' | 'unavailable'
  readonly message?: string
}

const NO_COST = '__no_cost__'
const NO_CARBON = '__no_carbon__'

/** Format an embodied carbon mass in kgCO2e or tCO2e. */
export function formatCarbonKg(kgCo2e: number): string {
  const abs = Math.abs(kgCo2e)
  const sign = kgCo2e < 0 ? '−' : ''
  if (abs >= 100_000) return `${sign}${FMT_DEC1.format(abs / 1000)} tCO₂e`
  if (abs >= 1_000) return `${sign}${FMT_DEC2.format(abs / 1000)} tCO₂e`
  return `${sign}${FMT_INT.format(Math.round(abs))} kgCO₂e`
}

/** Format a recorded Site EUI value in the user's display unit system. */
export function formatSiteEui(value: number, unit: string, units: UnitSystem): string {
  const norm = unit.trim().toLowerCase()
  const isMetricUnit = norm === 'kwh/m2' || norm === 'kwh/m2.yr' || norm === 'kwh/m²' || norm === 'kwh/m²·yr'
  const isUsUnit = norm === 'kbtu/ft2' || norm === 'kbtu/ft2.yr' || norm === 'kbtu/ft²' || norm === 'kbtu/ft²·yr'
  if (units === 'metric') {
    if (isMetricUnit) return `${FMT_DEC1.format(value)} kWh/m²·yr`
    if (isUsUnit) return `${FMT_DEC1.format(value / KWH_PER_M2_TO_KBTU_PER_FT2)} kWh/m²·yr`
  } else {
    if (isUsUnit) return `${FMT_DEC1.format(value)} kBtu/ft²·yr`
    if (isMetricUnit) return `${FMT_DEC1.format(value * KWH_PER_M2_TO_KBTU_PER_FT2)} kBtu/ft²·yr`
  }
  return `${FMT_DEC1.format(value)} ${unit}`
}

/** Latest saved version entry on or before `model.revision` for the same model. */
export function latestSavedVersionFor(versions: readonly VersionEntry[] | null | undefined, model: Pick<ModelState, 'modelId' | 'revision'> | null): SavedVersionEntry | null {
  if (!versions || !model) return null
  for (const entry of versions) {
    if (
      entry.kind === 'saved' &&
      entry.version.modelId === model.modelId &&
      entry.version.revision === entry.revision &&
      Number.isSafeInteger(entry.revision) &&
      entry.revision >= 0 &&
      entry.revision <= model.revision
    ) {
      return entry
    }
  }
  return null
}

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

/** Estimates live A1–A3 embodied carbon with a session-bound factor source; `not_bound` without one. */
export function carbonOf(model: ModelState, source: CarbonFactorSourceDef | null): DesignMetricsCarbon | { readonly state: 'error'; readonly message: string } {
  if (!source) return designMetricsCarbon(model, undefined)
  try {
    return designMetricsCarbon(model, source)
  } catch (err) {
    return { state: 'error', message: err instanceof Error ? err.message : 'Embodied carbon could not be estimated.' }
  }
}

async function readSavedMetricsBaseline(
  channel: BranchChannel,
  model: ModelState,
  saved: SavedVersionEntry,
): Promise<{ readonly model: ModelState; readonly metrics: DesignMetrics }> {
  if (saved.revision === model.revision) {
    return { model, metrics: designMetrics(model) }
  }
  const reads = channelHistoryReads(channel)
  const changedIds = await reads.changedBetween(saved.revision, model.revision)
  if (changedIds.length > DELTA_MAX_CHANGED) {
    throw new Error(`${changedIds.length.toLocaleString('en-US')} elements changed since r${saved.revision}; set a session baseline instead.`)
  }
  const before: Record<string, BimElement | null> = {}
  for (let i = 0; i < changedIds.length; i += STATE_AT_MAX_IDS) {
    const chunk = changedIds.slice(i, i + STATE_AT_MAX_IDS)
    Object.assign(before, await reads.stateAt(saved.revision, chunk, false))
  }
  return designMetricsAtHistory(model, { revision: saved.revision, changedIds, before })
}

export function DesignMetricsStrip({
  projectId,
  model,
  versions,
  channel = null,
  historySupported = false,
}: {
  readonly projectId: string
  readonly model: ModelState | null
  readonly versions?: readonly VersionEntry[] | null
  readonly channel?: BranchChannel | null
  readonly historySupported?: boolean
}) {
  const [open, setOpen] = useState(false)
  const hostData = useEditorHost().data
  const costSource = hostData.costSource
  const carbonSource = hostData.carbonSource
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
  // Remount before rendering a different context. A book or factor-source ID can exist in
  // multiple projects or accounts. The selection, pending reads and baseline belong together.
  const context = JSON.stringify([
    projectId,
    model?.modelId,
    costSource ? objectIdentity(costSource) : null,
    carbonSource ? objectIdentity(carbonSource) : null,
    channel ? objectIdentity(channel) : null,
  ])
  return (
    <DesignMetricsOpen
      key={context}
      costSource={costSource}
      carbonSource={carbonSource}
      projectId={projectId}
      model={model}
      versions={versions}
      channel={channel}
      historySupported={historySupported}
      onClose={() => setOpen(false)}
    />
  )
}

function DesignMetricsOpen({
  costSource,
  carbonSource,
  projectId,
  model,
  versions,
  channel,
  historySupported,
  onClose,
}: {
  readonly costSource: Parameters<typeof priceBooksApiFrom>[0]
  readonly carbonSource: EditorCarbonSourcePort | undefined
  readonly projectId: string
  readonly model: ModelState | null
  readonly versions?: readonly VersionEntry[] | null
  readonly channel: BranchChannel | null
  readonly historySupported: boolean
  readonly onClose: () => void
}) {
  const api = useMemo(() => priceBooksApiFrom(costSource), [costSource])
  const carbonApi = useMemo(() => carbonSourcesApiFrom(carbonSource), [carbonSource])
  const { metrics, problem } = useDesignMetrics(model)
  const energy = useMemo<DesignMetricsEnergy | null>(() => (model ? designMetricsEnergy(model) : null), [model])

  const [books, setBooks] = useState<Books>({ kind: 'idle' })
  const [picked, setPicked] = useState<PickedBook>({ kind: 'none' })
  const [carbonList, setCarbonList] = useState<CarbonList>({ kind: 'idle' })
  const [pickedCarbon, setPickedCarbon] = useState<PickedCarbon>({ kind: 'none' })
  const [sessionBaseline, setSessionBaseline] = useState<{
    readonly metrics: DesignMetrics
    readonly cost: DesignMetricsCost
    readonly carbon: DesignMetricsCarbon
  } | null>(null)
  const [savedBaseline, setSavedBaseline] = useState<SavedBaselineState>({ kind: 'none' })

  // Registered pack-level carbon factor sources (if any active add-on supplies them).
  const packCarbonSources = useMemo<readonly CarbonFactorSourceDef[]>(() => {
    try {
      return carbonFactorSourcesFor(model)
    } catch {
      return []
    }
  }, [model])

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

  useEffect(() => {
    let live = true
    setCarbonList({ kind: 'loading' })
    carbonApi
      .list(projectId)
      .then((r) => live && setCarbonList({ kind: 'ready', sources: r.sources }))
      .catch((err: unknown) => live && setCarbonList({ kind: 'error', message: err instanceof Error ? err.message : 'The connection dropped.' }))
    return () => {
      live = false
    }
  }, [carbonApi, projectId])

  const allCarbonSummaries = useMemo<readonly CarbonFactorSourceSummary[]>(() => {
    const out: CarbonFactorSourceSummary[] = []
    const seen = new Set<string>()
    if (carbonList.kind === 'ready') {
      for (const s of carbonList.sources) {
        seen.add(s.id)
        out.push(s)
      }
    }
    for (const s of packCarbonSources) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
      out.push({ id: s.id, name: s.name, version: s.version, illustrative: s.illustrative === true, ...(s.note ? { note: s.note } : {}) })
    }
    return out
  }, [carbonList, packCarbonSources])

  const readBook = useCallback(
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

  const readCarbon = useCallback(
    (id: string) => {
      if (id === NO_CARBON) return setPickedCarbon({ kind: 'none' })
      const fromPack = packCarbonSources.find((s) => s.id === id)
      if (fromPack) {
        setPickedCarbon({ kind: 'ready', id, source: fromPack })
        return
      }
      const pending = { kind: 'loading', id } as const
      setPickedCarbon(pending)
      carbonApi
        .read(id, projectId)
        .then((source) => setPickedCarbon((p) => (p === pending ? { kind: 'ready', id, source } : p)))
        .catch((err: unknown) => setPickedCarbon((p) => (p === pending ? { kind: 'error', id, message: err instanceof Error ? err.message : 'The carbon factor source did not load.' } : p)))
    },
    [carbonApi, packCarbonSources, projectId],
  )

  const latestSaved = useMemo(() => latestSavedVersionFor(versions, model), [versions, model])
  const latestSavedId = latestSaved?.version.versionId ?? null
  const latestSavedRev = latestSaved?.revision ?? null

  // Load the latest saved version's metrics baseline once per saved version; reuse across edits!
  useEffect(() => {
    if (!latestSaved || !model) {
      setSavedBaseline((prev) => (prev.kind === 'none' ? prev : { kind: 'none' }))
      return
    }
    if (savedBaseline.kind === 'ready' && savedBaseline.versionId === latestSaved.version.versionId && savedBaseline.revision === latestSaved.revision) {
      return
    }
    if (latestSaved.revision === model.revision) {
      try {
        setSavedBaseline({
          kind: 'ready',
          versionId: latestSaved.version.versionId,
          name: latestSaved.label,
          revision: latestSaved.revision,
          model,
          metrics: designMetrics(model),
        })
      } catch (err) {
        setSavedBaseline({
          kind: 'unavailable',
          versionId: latestSaved.version.versionId,
          name: latestSaved.label,
          revision: latestSaved.revision,
          message: err instanceof Error ? err.message : 'Could not read metrics at the saved version.',
        })
      }
      return
    }
    if (!channel || !historySupported) {
      setSavedBaseline({
        kind: 'unavailable',
        versionId: latestSaved.version.versionId,
        name: latestSaved.label,
        revision: latestSaved.revision,
        message: 'Revision history reads are unavailable here; set a session baseline to track edits.',
      })
      return
    }
    let live = true
    setSavedBaseline({ kind: 'loading', versionId: latestSaved.version.versionId, name: latestSaved.label, revision: latestSaved.revision })
    void readSavedMetricsBaseline(channel, model, latestSaved).then(
      ({ model: savedModel, metrics: savedMetrics }) => {
        if (!live) return
        setSavedBaseline({
          kind: 'ready',
          versionId: latestSaved.version.versionId,
          name: latestSaved.label,
          revision: latestSaved.revision,
          model: savedModel,
          metrics: savedMetrics,
        })
      },
      (err: unknown) => {
        if (!live) return
        setSavedBaseline({
          kind: 'unavailable',
          versionId: latestSaved.version.versionId,
          name: latestSaved.label,
          revision: latestSaved.revision,
          message: err instanceof Error ? err.message : 'Could not read the last saved version.',
        })
      },
    )
    return () => {
      live = false
    }
    // Intentionally keyed on saved version identity + channel/history availability so edits do not re-fetch history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestSavedId, latestSavedRev, channel, historySupported])

  // A different or reloaded book is a new readable object, so the cost is read again.
  const readable = picked.kind === 'ready' ? picked.readable : null
  const activeCarbonSource = pickedCarbon.kind === 'ready' ? pickedCarbon.source : null
  const cost = useMemo(() => (model && metrics ? costOf(model, metrics, readable) : null), [model, metrics, readable])
  const carbon = useMemo(() => (model ? carbonOf(model, activeCarbonSource) : null), [model, activeCarbonSource])

  const savedBaselineReady =
    savedBaseline.kind === 'ready' && latestSaved && savedBaseline.versionId === latestSaved.version.versionId && savedBaseline.revision === latestSaved.revision
      ? savedBaseline
      : null

  const savedCost = useMemo(
    () => (savedBaselineReady ? costOf(savedBaselineReady.model, savedBaselineReady.metrics, readable) : null),
    [savedBaselineReady, readable],
  )
  const savedCarbon = useMemo(
    () => (savedBaselineReady ? carbonOf(savedBaselineReady.model, activeCarbonSource) : null),
    [savedBaselineReady, activeCarbonSource],
  )

  const baselineInfo = useMemo<DesignMetricsBaselineInfo>(() => {
    if (sessionBaseline) {
      return {
        kind: 'session',
        revision: sessionBaseline.metrics.basis.revision,
        label: `Since session baseline (r${sessionBaseline.metrics.basis.revision})`,
      }
    }
    if (savedBaselineReady) {
      return {
        kind: 'saved',
        revision: savedBaselineReady.revision,
        label: `Since saved "${savedBaselineReady.name}" (r${savedBaselineReady.revision})`,
      }
    }
    if (savedBaseline.kind === 'loading') {
      return {
        kind: 'saved',
        revision: savedBaseline.revision,
        label: `Reading saved "${savedBaseline.name}" (r${savedBaseline.revision})…`,
        status: 'loading',
      }
    }
    if (savedBaseline.kind === 'unavailable') {
      return {
        kind: 'none',
        revision: null,
        label: 'No baseline set',
        status: 'unavailable',
        message: savedBaseline.message,
      }
    }
    return { kind: 'none', revision: null, label: 'No saved version · set session baseline' }
  }, [sessionBaseline, savedBaselineReady, savedBaseline])

  const change = useMemo((): DesignMetricsChange | null => {
    if (!metrics || !cost || cost.state === 'error' || !carbon || carbon.state === 'error') return null
    if (sessionBaseline) {
      return designMetricsChange(
        { ...sessionBaseline.metrics, cost: sessionBaseline.cost, carbon: sessionBaseline.carbon },
        { ...metrics, cost, carbon },
      )
    }
    if (savedBaselineReady && savedCost && savedCost.state !== 'error' && savedCarbon && savedCarbon.state !== 'error') {
      return designMetricsChange(
        { ...savedBaselineReady.metrics, cost: savedCost, carbon: savedCarbon },
        { ...metrics, cost, carbon },
      )
    }
    return null
  }, [sessionBaseline, savedBaselineReady, savedCost, savedCarbon, metrics, cost, carbon])

  const canCaptureSession = Boolean(metrics && cost && cost.state !== 'error' && carbon && carbon.state !== 'error')

  return (
    <div className="pointer-events-auto absolute bottom-12 right-3 z-10 max-h-[calc(100%-15rem)] w-80 overflow-y-auto">
      <DesignMetricsPanel
        units={unitSystemOf(model)}
        metrics={metrics}
        problem={problem}
        cost={cost}
        carbon={carbon}
        energy={energy}
        change={change}
        baseline={baselineInfo}
        hasSavedBaseline={Boolean(savedBaselineReady)}
        onClose={onClose}
        onSetBaseline={
          canCaptureSession && metrics && cost && cost.state !== 'error' && carbon && carbon.state !== 'error'
            ? () => setSessionBaseline({ metrics, cost, carbon })
            : undefined
        }
        onClearBaseline={sessionBaseline ? () => setSessionBaseline(null) : undefined}
        priceBook={
          <Field>
            <Label htmlFor="design-metrics-book">Cost from</Label>
            <div className="flex items-center gap-1.5">
              <NativeSelect
                id="design-metrics-book"
                data-testid="design-metrics-book"
                value={picked.kind === 'none' ? NO_COST : picked.id}
                onChange={(e) => readBook(e.target.value)}
                disabled={books.kind !== 'ready'}
              >
                <option value={NO_COST}>No cost (pick a price book)</option>
                {books.kind === 'ready' && books.books.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </NativeSelect>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Read the price book again"
                title="Read the price book again"
                disabled={picked.kind === 'none' || picked.kind === 'loading'}
                onClick={() => picked.kind !== 'none' && readBook(picked.id)}
                data-testid="design-metrics-book-reload"
              >
                <RefreshCw aria-hidden />
              </Button>
            </div>
            <FieldHint>
              {books.kind === 'loading' && 'Reading the price books you may use…'}
              {books.kind === 'error' && `The price books did not load: ${books.message}`}
              {books.kind === 'ready' && books.books.length === 0 && 'No price book is shared with this project.'}
              {picked.kind === 'loading' && 'Reading the price book…'}
              {picked.kind === 'error' && `The price book did not load: ${picked.message}`}
              {books.kind === 'ready' && books.books.length > 0 && picked.kind !== 'loading' && picked.kind !== 'error' && 'Stays in this session; never written to the model.'}
            </FieldHint>
          </Field>
        }
        carbonPicker={
          <Field>
            <Label htmlFor="design-metrics-carbon-source">Carbon from</Label>
            <div className="flex items-center gap-1.5">
              <NativeSelect
                id="design-metrics-carbon-source"
                data-testid="design-metrics-carbon-source"
                value={pickedCarbon.kind === 'none' ? NO_CARBON : pickedCarbon.id}
                onChange={(e) => readCarbon(e.target.value)}
                disabled={carbonList.kind === 'loading' && allCarbonSummaries.length === 0}
              >
                <option value={NO_CARBON}>No carbon (pick a factor source)</option>
                {allCarbonSummaries.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Read the carbon factor source again"
                title="Read the carbon factor source again"
                disabled={pickedCarbon.kind === 'none' || pickedCarbon.kind === 'loading'}
                onClick={() => pickedCarbon.kind !== 'none' && readCarbon(pickedCarbon.id)}
                data-testid="design-metrics-carbon-reload"
              >
                <RefreshCw aria-hidden />
              </Button>
            </div>
            <FieldHint>
              {carbonList.kind === 'loading' && allCarbonSummaries.length === 0 && 'Reading available carbon factor sources…'}
              {carbonList.kind === 'error' && `Carbon factor sources did not load: ${carbonList.message}`}
              {carbonList.kind === 'ready' && allCarbonSummaries.length === 0 && 'No carbon factor source is configured for this project.'}
              {pickedCarbon.kind === 'loading' && 'Reading carbon factor source…'}
              {pickedCarbon.kind === 'error' && `Carbon factor source did not load: ${pickedCarbon.message}`}
              {allCarbonSummaries.length > 0 && pickedCarbon.kind !== 'loading' && pickedCarbon.kind !== 'error' && 'Session-only A1–A3 factors; never written to the model.'}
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
  carbon,
  energy,
  change,
  baseline,
  baselineRevision,
  hasSavedBaseline = false,
  priceBook,
  carbonPicker,
  onClose,
  onSetBaseline,
  onClearBaseline,
}: {
  readonly units: UnitSystem
  readonly metrics: DesignMetrics | null
  readonly problem: string | null
  readonly cost: DesignMetricsCost | { readonly state: 'error'; readonly message: string } | null
  readonly carbon?: DesignMetricsCarbon | { readonly state: 'error'; readonly message: string } | null
  readonly energy?: DesignMetricsEnergy | null
  readonly change: DesignMetricsChange | null
  readonly baseline?: DesignMetricsBaselineInfo
  /** Legacy prop kept for standalone callers when `baseline` is omitted. */
  readonly baselineRevision?: number | null
  readonly hasSavedBaseline?: boolean
  readonly priceBook?: React.ReactNode
  readonly carbonPicker?: React.ReactNode
  readonly onClose?: () => void
  readonly onSetBaseline?: () => void
  readonly onClearBaseline?: () => void
}) {
  const g = metrics?.grossArea
  const notes = metrics ? [metrics.grossArea.untagged, metrics.notMeasured, metrics.demolished, metrics.grossArea.existing].filter((l) => l.count > 0) : []
  const kinds = metrics ? Object.entries(metrics.counts.byKind).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)) : []
  const resolvedBaseline: DesignMetricsBaselineInfo = baseline ?? {
    kind: baselineRevision != null ? 'session' : 'none',
    revision: baselineRevision ?? null,
    label: baselineRevision == null ? 'No baseline set' : `Since r${baselineRevision}`,
  }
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
        {(carbonPicker || carbon) && (
          <>
            <Separator />
            {carbonPicker}
            {carbon && <CarbonLine carbon={carbon} />}
          </>
        )}
        {energy && (
          <>
            <Separator />
            <EnergyLine energy={energy} units={units} />
          </>
        )}
        <Separator />
        <div className="flex flex-col gap-1.5" data-testid="design-metrics-since">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center gap-1.5">
                {resolvedBaseline.kind !== 'none' && (
                  <Badge variant={resolvedBaseline.kind === 'saved' ? 'secondary' : 'outline'} data-testid="design-metrics-baseline-kind">
                    {resolvedBaseline.kind === 'saved' ? 'Saved' : 'Session'}
                  </Badge>
                )}
                <span className="truncate text-xs text-(--mutiny-muted)" data-testid="design-metrics-baseline-label" title={resolvedBaseline.label}>
                  {resolvedBaseline.label}
                </span>
              </div>
              {resolvedBaseline.status === 'unavailable' && resolvedBaseline.message && (
                <p className="text-xs text-(--mutiny-muted)" data-testid="design-metrics-baseline-note">{resolvedBaseline.message}</p>
              )}
            </div>
            <div className="flex shrink-0 gap-1">
              {onSetBaseline && (
                <Button variant="outline" size="sm" onClick={onSetBaseline} data-testid="design-metrics-set-baseline">
                  {resolvedBaseline.kind === 'session' ? 'Reset here' : 'Set baseline'}
                </Button>
              )}
              {onClearBaseline && (
                <Button variant="ghost" size="sm" onClick={onClearBaseline} data-testid="design-metrics-clear-baseline">
                  {hasSavedBaseline ? 'Use saved' : 'Clear'}
                </Button>
              )}
            </div>
          </div>
          {change && <ChangeLines change={change} units={units} showCarbon={Boolean(carbon && carbon.state === 'estimated')} />}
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

function CarbonLine({ carbon }: { readonly carbon: DesignMetricsCarbon | { readonly state: 'error'; readonly message: string } }) {
  if (carbon.state === 'error') {
    return (
      <Alert variant="destructive" data-testid="design-metrics-carbon">
        <AlertDescription>No carbon estimate: {carbon.message}</AlertDescription>
      </Alert>
    )
  }
  if (carbon.state === 'not_bound') {
    return <p className="text-xs text-(--mutiny-muted)" data-testid="design-metrics-carbon">{carbon.message}</p>
  }
  return (
    <div className="flex flex-col gap-1" data-testid="design-metrics-carbon">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-(--mutiny-muted)">Embodied carbon (A1–A3)</span>
        <span className="text-base font-semibold tabular-nums" data-testid="design-metrics-carbon-total">
          {formatCarbonKg(carbon.totalKgCo2e)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {carbon.source.illustrative && (
          <Badge variant="outline" data-testid="design-metrics-carbon-illustrative">Illustrative</Badge>
        )}
        {carbon.coverage !== 'complete' && (
          <Badge variant="outline" data-testid="design-metrics-carbon-coverage">
            {carbon.coverage === 'partial' ? 'Partly estimated' : 'Nothing estimated'}
          </Badge>
        )}
      </div>
      {(carbon.biogenicKgCo2e !== null || carbon.moduleDKgCo2e !== null) && (
        <p className="text-xs text-(--mutiny-muted) tabular-nums" data-testid="design-metrics-carbon-separate">
          {[
            carbon.biogenicKgCo2e !== null ? `Biogenic: ${formatCarbonKg(carbon.biogenicKgCo2e)}` : null,
            carbon.moduleDKgCo2e !== null ? `Module D: ${formatCarbonKg(carbon.moduleDKgCo2e)}` : null,
          ]
            .filter(Boolean)
            .join(' · ')}{' '}
          (not netted into A1–A3)
        </p>
      )}
      {carbon.existingElementCount > 0 && (
        <p className="text-xs text-(--mutiny-muted)" data-testid="design-metrics-carbon-existing">
          {carbon.existingElementCount.toLocaleString('en-US')} {carbon.existingElementCount === 1 ? 'element was' : 'elements were'} there before the job, not in this total.
        </p>
      )}
      {carbon.byMaterial.length > 0 && (
        <MetricList
          title="By material"
          testId="design-metrics-carbon-materials"
          rows={carbon.byMaterial.map((m) => ({
            key: m.materialId,
            label: m.material ?? m.materialId,
            value: formatCarbonKg(m.kgCo2e),
          }))}
        />
      )}
      {carbon.notEstimated.length > 0 && (
        <div className="flex flex-col gap-0.5 text-xs text-(--mutiny-muted)" data-testid="design-metrics-carbon-uncovered">
          <span>
            No carbon estimate for {carbon.notEstimated.length} {carbon.notEstimated.length === 1 ? 'group' : 'groups'}, not counted as zero:
          </span>
          <ul className="flex flex-col">
            {carbon.notEstimated.slice(0, UNPRICED_SHOWN).map((u) => (
              <li key={u.identity} className="truncate" title={u.reason}>
                {u.what} ({u.elementCount.toLocaleString('en-US')}): {u.reason}
              </li>
            ))}
            {carbon.notEstimated.length > UNPRICED_SHOWN && <li>and {(carbon.notEstimated.length - UNPRICED_SHOWN).toLocaleString('en-US')} more</li>}
          </ul>
        </div>
      )}
    </div>
  )
}

function EnergyLine({ energy, units }: { readonly energy: DesignMetricsEnergy; readonly units: UnitSystem }) {
  if (energy.state === 'none') {
    return (
      <div className="flex flex-col gap-0.5" data-testid="design-metrics-energy">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-(--mutiny-muted)">Energy</span>
          <Badge variant="outline" data-testid="design-metrics-energy-status">No run</Badge>
        </div>
        <p className="text-xs text-(--mutiny-muted)">{energy.message}</p>
      </div>
    )
  }
  const stale = energy.freshness === 'stale'
  return (
    <div className="flex flex-col gap-1" data-testid="design-metrics-energy">
      <div className="flex items-center justify-between gap-2">
        <span className="text-(--mutiny-muted)">Energy</span>
        <div className="flex items-center gap-1.5">
          {energy.siteEui && (
            <span className="text-sm font-semibold tabular-nums" data-testid="design-metrics-energy-eui">
              {formatSiteEui(energy.siteEui.value, energy.siteEui.unit, units)}
            </span>
          )}
          <Badge variant={stale ? 'destructive' : 'secondary'} data-testid="design-metrics-energy-status">
            {stale ? 'Stale' : 'Current'}
          </Badge>
        </div>
      </div>
      {energy.annualEnergy && (
        <p className="text-xs text-(--mutiny-muted) tabular-nums" data-testid="design-metrics-energy-annual">
          Annual site energy: {FMT_INT.format(Math.round(energy.annualEnergy.value))} {energy.annualEnergy.unit}
        </p>
      )}
      <p className="text-xs text-(--mutiny-muted)" data-testid="design-metrics-energy-source">
        {energy.sourceWords}
      </p>
      {stale && (
        <p className="text-xs text-(--mutiny-muted)" data-testid="design-metrics-energy-stale-note">
          Watched envelope, space, or building inputs changed since this run; re-run simulation to refresh.
        </p>
      )}
    </div>
  )
}

function ChangeLines({ change, units, showCarbon }: { readonly change: DesignMetricsChange; readonly units: UnitSystem; readonly showCarbon: boolean }) {
  const g = change.grossArea
  const c = change.cost
  const cb = change.carbon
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
      {(showCarbon || !('withheld' in cb)) && (
        <li className="flex justify-between gap-2" data-testid="design-metrics-carbon-change">
          <span>Carbon</span>
          <span className="tabular-nums">
            {'withheld' in cb ? cb.withheld : signed(formatCarbonKg(Math.abs(cb.kgCo2e)), cb.kgCo2e)}
          </span>
        </li>
      )}
    </ul>
  )
}
