'use client'
// SPDX-License-Identifier: Apache-2.0
import { useMemo, useRef, useState } from 'react'
import {
  Building2, ChartColumn, ChevronDown, Coins, Droplet, Fan, Gauge, Layers, Lightbulb, Monitor,
  Printer, Snowflake, Thermometer, Upload, Zap,
} from 'lucide-react'
import { projectParametersOf, unitSystemOf, type ModelState } from '@permitzip/bim-kernel'
import {
  DEFAULT_ELECTRICITY_RATE_USD_PER_KWH, DEFAULT_GAS_RATE_USD_PER_THERM,
  ENERGY_METER_LIMIT, energyPerformance, type EnergyPerformance, type ScenarioComparisonReport,
} from '@permitzip/bim-pack-thermal'
import {
  Alert, Button, Card, Dialog, DialogContent, DialogDescription, DialogTitle, Input, NativeSelect, Progress,
} from '@permitzip/bim-ui'
import { reportStyles } from './energy-report-styles'

type Props = {
  projectName?: string
  model: ModelState
  comparison: ScenarioComparisonReport
  presets?: readonly { id: string; label: string; evaluate: () => ScenarioComparisonReport }[]
}
type Month = EnergyPerformance['months'][number]
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const decimal = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const usd = (n: number) => '$' + whole.format(n)
const endUseIcons = new Map([
  ['Heating', Thermometer], ['Cooling', Snowflake], ['Lighting', Lightbulb],
  ['Water heating', Droplet], ['Fans & pumps', Fan], ['Equipment', Monitor],
])

function Metrics({ data, metric }: { data: EnergyPerformance; metric: boolean }) {
  const metrics = [
    { Icon: Zap, name: 'Annual energy', value: whole.format(data.totalSiteKwh), unit: 'kWh' },
    { Icon: Coins, name: 'Annual cost', value: usd(data.annualCostUsd), unit: 'USD' },
    { Icon: Layers, name: 'Energy intensity', value: decimal.format(metric ? data.siteEuiKwhPerM2Yr : data.siteEuiKbtuPerFt2Yr),
      unit: metric ? 'kWh/m²·yr' : 'kBtu/ft²·yr' },
    { Icon: Gauge, name: 'Peak demand', value: data.peakDemandKw === null ? 'Unavailable' : decimal.format(data.peakDemandKw),
      unit: data.peakDemandKw === null ? '' : 'kW' },
  ]
  return <Card className="ep-metrics" aria-label="Annual results">
    {metrics.map(({ Icon, name, value, unit }) => <div key={name}>
      <span><Icon />{name}</span>
      <strong className={unit ? '' : 'ep-missing'}>{value} <small>{unit}</small></strong>
    </div>)}
  </Card>
}

function monthSummary(m: Month) {
  return m.month + ' · ' + whole.format(m.totalKwh) + ' kWh total · ' + whole.format(m.electricityKwh) +
    ' kWh electricity · ' + whole.format(m.gasKwh) + ' kWh natural gas'
}

function MonthlyChart({ months }: { months: Month[] }) {
  const [active, setActive] = useState<Month>()
  const max = Math.max(1, ...months.map(m => m.totalKwh))
  const scale = Math.pow(10, Math.floor(Math.log10(max / 6)))
  const step = Math.ceil(max / 6 / scale) * scale
  const ticks = Array.from({ length: 7 }, (_, i) => (6 - i) * step)
  return <Card className="ep-monthly" aria-label="Monthly energy use">
    <div className="ep-chart-heading">
      <h3>Monthly energy use</h3>
      <div className="ep-legend"><span><i className="ep-electric" />Electricity</span><span><i className="ep-gas" />Natural gas</span></div>
    </div>
    <div className="ep-plot">
      <span className="ep-axis">kWh</span>
      <div className="ep-ticks">{ticks.map(t => <span key={t}>{t.toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>)}</div>
      <div className="ep-bars">
        {ticks.map(t => <i key={t} style={{ bottom: (t / step / 6 * 100) + '%' }} />)}
        {months.map(m => <Button key={m.month} variant="ghost" aria-label={monthSummary(m)}
          onPointerEnter={() => setActive(m)} onPointerLeave={() => setActive(undefined)}
          onFocus={() => setActive(m)} onBlur={() => setActive(undefined)} onClick={() => setActive(m)}>
          <span className="ep-gas" style={{ height: (m.gasKwh / step / 6 * 100) + '%' }} />
          <span className="ep-electric" style={{ height: (m.electricityKwh / step / 6 * 100) + '%' }} />
          <span className="ep-month">{m.month.slice(0, 3)}</span>
        </Button>)}
      </div>
      {active && <div className="ep-tooltip">{monthSummary(active)}</div>}
    </div>
  </Card>
}

function EndUses({ data }: { data: EnergyPerformance }) {
  return <Card className="ep-uses">
    <h3>Energy by end use</h3>
    {data.endUses.length === 0 && <p>No energy use reported.</p>}
    {data.endUses.map(e => {
      const Icon = endUseIcons.get(e.name) ?? Layers
      return <div key={e.name} title={whole.format(e.kwh) + ' kWh'}>
        <Icon />
        <div>{e.name}<Progress aria-label={e.name} value={Math.min(100, e.percent)} /></div>
        <span>{decimal.format(e.percent)}%</span>
      </div>
    })}
    {data.endUses.some(e => e.name === 'Unallocated') &&
      <p>The meters don’t identify a use for all of the energy. See the assumptions for missing categories.</p>}
  </Card>
}

function Findings({ data }: { data: EnergyPerformance }) {
  const { peakMonths, energyChangeKwh, savingsUsd } = data
  const peak = Math.max(...data.months.map(m => m.totalKwh))
  const when = peakMonths.length === 12 ? 'All months have the same energy use' :
    peakMonths.length === 1 ? peakMonths[0] + ' has the highest energy use' : peakMonths.join(', ') + ' share the highest energy use'
  const change = (n: number, value: string) => n === 0 ? 'is unchanged' : 'is ' + value + (n < 0 ? ' lower' : ' higher')
  return <div className="ep-finding" role="status">
    <Lightbulb />
    <div>{energyChangeKwh !== null && savingsUsd !== null && <p>
      Compared with baseline, energy use {change(energyChangeKwh, whole.format(Math.abs(energyChangeKwh)) + ' kWh')} and
      annual cost {change(-savingsUsd, usd(Math.abs(savingsUsd)))}.
    </p>}
    {when}, at {whole.format(peak)} kWh.</div>
  </div>
}

function Basis({ data }: { data: EnergyPerformance }) {
  const [expanded, setExpanded] = useState(false)
  return <Card className="ep-basis">
    <Button variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      Model assumptions <ChevronDown className={expanded ? 'rotate-180' : ''} />
    </Button>
    <div className={expanded ? undefined : 'ep-collapsed'}>
      <p>{data.source === 'analytical_estimate'
        ? 'The estimate uses design loads, climate data, seasonal weights and 2,860 occupied hours per year. Heating and hot water use natural gas. Actual bills may differ.'
        : 'EnergyPlus facility meters from the selected CSV. Confirm the file covers this building, its weather year and all fuels. The import stays in this view only.'}</p>
      <p>Energy intensity divides annual site energy by the model’s conditioned area of {decimal.format(data.conditionedAreaM2)} m².
        Peak demand is the highest electrical load.</p>
      <p>Estimated charges use ${DEFAULT_ELECTRICITY_RATE_USD_PER_KWH}/kWh for electricity and ${DEFAULT_GAS_RATE_USD_PER_THERM.toFixed(2)}/therm for gas.
        Check these rates against the utility contract. Fixed fees, demand charges and taxes are excluded.</p>
      {data.warnings.map((w, i) => <p key={i}>{w}</p>)}
    </div>
  </Card>
}

function PrintMonths({ months }: { months: Month[] }) {
  return <div className="ep-print-months">
    {[months.slice(0, 6), months.slice(6)].map((half, i) => <table key={i}>
      <thead><tr><th>Month</th><th>Electricity</th><th>Gas</th><th>Total kWh</th></tr></thead>
      <tbody>{half.map(m => <tr key={m.month}>
        <th scope="row">{m.month}</th><td>{decimal.format(m.electricityKwh)}</td>
        <td>{decimal.format(m.gasKwh)}</td><td>{decimal.format(m.totalKwh)}</td>
      </tr>)}</tbody>
    </table>)}
  </div>
}

function Presentation({ model, projectName, comparison, presets }: Props) {
  const [choice, setChoice] = useState('baseline')
  const [file, setFile] = useState<{ name: string; data: EnergyPerformance }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const options = presets ?? comparison.scenarios.filter(s => s.changedElementIds.length > 0)
  const scenario = options.find(s => s.id === choice)
  const imported = choice === 'file' ? file : undefined
  const title = imported?.name ?? scenario?.label ?? 'Baseline'
  const result = useMemo(() => {
    try {
      if (imported) return imported.data
      if (!scenario || !('evaluate' in scenario)) return energyPerformance(comparison, scenario)
      const selected = scenario.evaluate()
      const row = selected.scenarios[0]
      if (!row?.changedElementIds.length) return 'This option makes no changes to this model. Choose another design.'
      return energyPerformance(selected, row)
    }
    catch (err) { return err instanceof Error ? err.message : 'Check the annual energy inputs.' }
  }, [comparison, scenario, imported])

  async function load(csv: File) {
    setBusy(true)
    setError('')
    try {
      if (csv.size > ENERGY_METER_LIMIT) throw new Error('Choose a meter file up to 16 MB.')
      const data = energyPerformance(comparison, undefined, await csv.text())
      setFile({ name: csv.name, data })
      setChoice('file')
    } catch (err) {
      setError(csv.name + ' could not be loaded. ' + (err instanceof Error ? err.message : 'Check the EnergyPlus meter CSV.'))
    } finally { setBusy(false) }
  }

  return <DialogContent className="ep-report" data-testid="energy-report" onKeyDown={e => e.stopPropagation()}>
    <style>{reportStyles}</style>
    <div className="ep-header">
      <Building2 /><strong>{projectParametersOf(model).values.project_name || projectName || model.modelId}</strong>
      <span>Model climate zone {comparison.climateZone}</span>
      <div className="ep-actions">
        <Input type="file" className="hidden" accept=".csv,text/csv" ref={input} aria-label="EnergyPlus meter CSV"
          onChange={e => { const csv = e.target.files?.[0]; e.target.value = ''; if (csv) void load(csv) }} />
        <Button variant="outline" disabled={busy} onClick={() => input.current?.click()} title="Choose an eplusmtr.csv with a full year of electricity or natural gas facility meters">
          <Upload />{busy ? 'Reading…' : 'Import EnergyPlus'}
        </Button>
        <Button disabled={busy || typeof result === 'string'} onClick={() => window.print()}><Printer />Print report</Button>
      </div>
    </div>
    <div className="ep-page">
      <div className="ep-heading">
        <div><DialogTitle>Energy performance</DialogTitle>
          <DialogDescription>{imported ? 'EnergyPlus meter results' : 'Annual model estimate'} · 12 months</DialogDescription>
        </div>
        <NativeSelect aria-label="Design scenario" value={imported ? 'file' : scenario?.id ?? 'baseline'} disabled={busy}
          onChange={e => { setChoice(e.target.value); setError('') }}>
          <option value="baseline">Baseline</option>
          {options.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          {file && <option value="file">{file.name}</option>}
        </NativeSelect>
        <strong className="ep-print-title">{title}</strong>
      </div>
      {error && <Alert variant="destructive">{error}</Alert>}
      {typeof result === 'string' ? <Alert>{result}</Alert> : <>
        <Metrics data={result} metric={unitSystemOf(model) === 'metric'} />
        <div className="ep-charts">
          <MonthlyChart key={choice} months={result.months} />
          <EndUses data={result} />
        </div>
        <Findings data={result} />
        <PrintMonths months={result.months} />
        <Basis data={result} />
      </>}
    </div>
  </DialogContent>
}

export function EnergyReportDialog({ onClose, ...props }: Props & { onClose: () => void }) {
  return <Dialog open onOpenChange={next => { if (!next) onClose() }}>
    <Presentation key={props.model.modelId + '-' + props.model.revision} {...props} />
  </Dialog>
}

export function EnergyReport({ model, comparison }: Props) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <Button ref={trigger} onClick={() => setOpen(true)}><ChartColumn />Present energy report</Button>
    {open && <EnergyReportDialog model={model} comparison={comparison} onClose={() => { setOpen(false); trigger.current?.focus() }} />}
  </>
}
