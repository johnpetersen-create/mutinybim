import { CHART_SIZE_MM, chartSource, paperSizeText, type BimElement, type ChartDefinition, type UnitSystem } from '@permitzip/bim-kernel'

/** What a chart view reads and how big it prints. It has no scale, crop, discipline or linked models to set. */
export function ChartViewFacts({ chart, elements, units }: { chart: ChartDefinition; elements: Readonly<Record<string, BimElement>> | undefined; units: UnitSystem }) {
  const size = chart.size ?? CHART_SIZE_MM.default
  const reads = chart.sources.map((s) => {
    const viewId = s.params?.viewId
    const view = typeof viewId === 'string' ? elements?.[viewId] : undefined
    return view?.kind === 'view' && !view.deleted ? view.name : (chartSource(s.source)?.label ?? s.source)
  })
  return (
    <div className="flex flex-col gap-1.5 text-xs" data-testid="chart-view-facts">
      <p className="min-w-0 break-words">Reads: {[...new Set(reads)].join(', ')}</p>
      <p className="text-muted-foreground">{paperSizeText(size.x, size.y, units)} on paper. Drag its corners on a sheet to resize it.</p>
      <p className="text-muted-foreground">It redraws when what it reads changes. To change what it shows, use a script (charts.update).</p>
    </div>
  )
}
