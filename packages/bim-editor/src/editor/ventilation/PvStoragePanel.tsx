'use client'
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useState } from 'react'
import { BatteryCharging, CircleAlert, Flame, Sparkles, Sun, Zap } from 'lucide-react'
import type { ModelState } from '@permitzip/bim-kernel'
import {
  compareEnergySystemScenarios,
  optimizePvBatterySystem,
  type BatteryDispatchStrategy,
  type PvBatteryOptimizationResult,
  type SystemOptimizationObjective,
  type TariffConfig,
} from '@permitzip/bim-pack-thermal'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/table'

const FMT_INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const FMT_DEC1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const FMT_USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

export interface PvStoragePanelProps {
  readonly model: ModelState | null
}

function numOr(raw: string, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export function PvStoragePanel({ model }: PvStoragePanelProps) {
  const [roofUtilPct, setRoofUtilPct] = useState('65')
  const [batteryKwh, setBatteryKwh] = useState('20')
  const [strategy, setStrategy] = useState<BatteryDispatchStrategy>('self_consumption')
  const [hpCop, setHpCop] = useState('3.5')
  const [tariffMode, setTariffMode] = useState<'flat' | 'tou'>('flat')
  const [importRate, setImportRate] = useState('0.18')
  const [peakRate, setPeakRate] = useState('0.34')
  const [exportRate, setExportRate] = useState('0.06')
  const [objective, setObjective] = useState<SystemOptimizationObjective>('min_lifetime_cost')
  const [sizing, setSizing] = useState<{
    readonly source: symbol
    readonly objective: SystemOptimizationObjective
    readonly result?: PvBatteryOptimizationResult
    readonly error?: string
  } | null>(null)

  const parsedInputs = useMemo(() => {
    const util = numOr(roofUtilPct, 65, 5, 100) / 100
    const batt = numOr(batteryKwh, 20, 0, 5000)
    const cop = numOr(hpCop, 3.5, 1.5, 6.0)
    const imp = numOr(importRate, 0.18, 0.01, 2.0)
    const peak = numOr(peakRate, 0.34, 0.01, 3.0)
    const exp = numOr(exportRate, 0.06, 0, 2.0)

    const tariff: TariffConfig =
      tariffMode === 'tou'
        ? {
            currency: 'USD',
            importRate: {
              offPeak: imp,
              midPeak: Number(((imp + peak) * 0.5).toFixed(3)),
              peak,
              peakHours: [16, 17, 18, 19, 20],
              midPeakHours: [12, 13, 14, 15, 21],
              weekendOffPeak: true,
            },
            exportRate: exp,
          }
        : {
            currency: 'USD',
            importRate: imp,
            exportRate: exp,
          }

    return { util, batt, cop, tariff }
  }, [roofUtilPct, batteryKwh, hpCop, tariffMode, importRate, peakRate, exportRate])

  const evaluation = useMemo(() => {
    if (!model) return { error: 'Open a model to simulate rooftop PV, battery storage, and heat pumps.' }
    try {
      const comparison = compareEnergySystemScenarios(model, {
        pv: { roofUtilizationFraction: parsedInputs.util },
        heatPump: { enabled: true, ratedHeatingCop: parsedInputs.cop },
        battery: { capacityKwh: parsedInputs.batt, strategy },
        tariff: parsedInputs.tariff,
      })
      // Tie a recommendation to this exact model and input run without retaining a model snapshot.
      return { comparison, source: Symbol() }
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Unable to evaluate PV and storage simulation.' }
    }
  }, [model, parsedInputs, strategy])

  function handleRunOptimization() {
    if (!model || 'error' in evaluation) return
    try {
      const res = optimizePvBatterySystem(model, {
        pv: { roofUtilizationFraction: parsedInputs.util },
        heatPump: { ratedHeatingCop: parsedInputs.cop },
        battery: { capacityKwh: parsedInputs.batt, strategy },
        batterySizesKwh: [0, 10, 20, 40],
        strategies: ['self_consumption', 'tou_arbitrage', 'peak_shaving'],
        tariff: parsedInputs.tariff,
        objective,
      })
      setSizing({ source: evaluation.source, objective, result: res })
    } catch (err) {
      setSizing({ source: evaluation.source, objective, error: err instanceof Error ? err.message : 'Unable to compare system sizes.' })
    }
  }

  if ('error' in evaluation) {
    return (
      <Alert data-testid="pv-storage-error">
        <CircleAlert />
        <AlertTitle>PV &amp; Storage Simulation</AlertTitle>
        <AlertDescription>{evaluation.error}</AlertDescription>
      </Alert>
    )
  }

  const { comparison } = evaluation
  const currentSizing = sizing && sizing.source === evaluation.source && sizing.objective === objective ? sizing : null
  const optResult = currentSizing?.result
  const warnings = [...new Set([...comparison.warnings, ...(optResult?.warnings ?? [])])]
  const integrated = comparison.scenarios.find((s) => s.id === 'pv_heat_pump_battery') ?? comparison.scenarios.at(-1)
  const allBalanced = comparison.scenarios.every((s) => s.energyBalanced)

  return (
    <div className="flex flex-col gap-3" data-testid="pv-storage-panel">
      <Card size="sm">
        <CardHeader className="pb-1">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Sun className="h-3.5 w-3.5" />
              PV, Battery &amp; Heat Pump Inputs
            </CardTitle>
            <Badge variant={allBalanced ? 'outline' : 'destructive'} className="text-[11px]" data-testid="pv-energy-balance-badge">
              {allBalanced && integrated ? `${FMT_INT.format(integrated.result.weather.hours)}h Balanced` : 'Check Balance'}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
            <span>{comparison.weatherLabel}</span>
            <span>Zone {comparison.climateZone} · {integrated ? `${FMT_DEC1.format(integrated.result.roofAreaM2)} m² roof` : '0 m² roof'}</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Field>
              <FieldLabel htmlFor="pv-roof-util" className="text-[11px]">Roof utilization (%)</FieldLabel>
              <Input
                id="pv-roof-util"
                data-testid="pv-input-roof-util"
                type="number"
                min={5}
                max={100}
                step={5}
                value={roofUtilPct}
                onChange={(e) => { setRoofUtilPct(e.target.value); setSizing(null) }}
                className="h-7 text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="pv-battery-kwh" className="text-[11px]">Battery (kWh)</FieldLabel>
              <Input
                id="pv-battery-kwh"
                data-testid="pv-input-battery-kwh"
                type="number"
                min={0}
                max={5000}
                step={5}
                value={batteryKwh}
                onChange={(e) => { setBatteryKwh(e.target.value); setSizing(null) }}
                className="h-7 text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="pv-hp-cop" className="text-[11px]">Heat pump COP (7°C)</FieldLabel>
              <Input
                id="pv-hp-cop"
                data-testid="pv-input-hp-cop"
                type="number"
                min={1.5}
                max={6}
                step={0.1}
                value={hpCop}
                onChange={(e) => { setHpCop(e.target.value); setSizing(null) }}
                className="h-7 text-xs"
              />
            </Field>
            <Field>
              <FieldLabel className="text-[11px]">Battery dispatch</FieldLabel>
              <Select value={strategy} onValueChange={(v) => { setStrategy(v as BatteryDispatchStrategy); setSizing(null) }}>
                <SelectTrigger className="h-7 text-xs" data-testid="pv-select-strategy">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="self_consumption">Self-consumption</SelectItem>
                    <SelectItem value="tou_arbitrage">TOU arbitrage</SelectItem>
                    <SelectItem value="peak_shaving">Peak shaving</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Field>
              <FieldLabel className="text-[11px]">Tariff</FieldLabel>
              <Select value={tariffMode} onValueChange={(v) => { setTariffMode(v as 'flat' | 'tou'); setSizing(null) }}>
                <SelectTrigger className="h-7 text-xs" data-testid="pv-select-tariff-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="flat">Flat</SelectItem>
                    <SelectItem value="tou">TOU</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="pv-import-rate" className="text-[11px]">
                {tariffMode === 'tou' ? 'Off-peak ($/kWh)' : 'Import ($/kWh)'}
              </FieldLabel>
              <Input
                id="pv-import-rate"
                data-testid="pv-input-import-rate"
                type="number"
                min={0.01}
                max={2}
                step={0.01}
                value={importRate}
                onChange={(e) => { setImportRate(e.target.value); setSizing(null) }}
                className="h-7 text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="pv-export-rate" className="text-[11px]">Export ($/kWh)</FieldLabel>
              <Input
                id="pv-export-rate"
                data-testid="pv-input-export-rate"
                type="number"
                min={0}
                max={2}
                step={0.01}
                value={exportRate}
                onChange={(e) => { setExportRate(e.target.value); setSizing(null) }}
                className="h-7 text-xs"
              />
            </Field>
            {tariffMode === 'tou' ? (
              <Field>
                <FieldLabel htmlFor="pv-peak-rate" className="text-[11px]">Peak 16–21h ($/kWh)</FieldLabel>
                <Input
                  id="pv-peak-rate"
                  data-testid="pv-input-peak-rate"
                  type="number"
                  min={0.01}
                  max={3}
                  step={0.01}
                  value={peakRate}
                  onChange={(e) => { setPeakRate(e.target.value); setSizing(null) }}
                  className="h-7 text-xs"
                />
              </Field>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {warnings.length > 0 && (
        <Alert data-testid="pv-storage-warnings">
          <CircleAlert />
          <AlertTitle>Review simulation assumptions</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {warnings.map(message => <li key={message}>{message}</li>)}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {integrated ? (
        <div className="grid grid-cols-2 gap-2" data-testid="pv-storage-kpis">
          <Card size="sm">
            <CardContent className="p-2.5 text-xs">
              <div className="flex items-center gap-1 text-muted-foreground"><Sun className="h-3 w-3" />PV Yield</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">{FMT_INT.format(integrated.pvGenerationKwh)} kWh/yr</div>
              <div className="text-[11px] text-muted-foreground">{FMT_DEC1.format(integrated.pvDcKw)} kW DC · {FMT_INT.format(integrated.result.annual.specificYieldKwhPerKwp)} kWh/kWp</div>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardContent className="p-2.5 text-xs">
              <div className="flex items-center gap-1 text-muted-foreground"><BatteryCharging className="h-3 w-3" />Self-Use</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">{FMT_DEC1.format(integrated.selfConsumptionPct)}% / {FMT_DEC1.format(integrated.selfSufficiencyPct)}%</div>
              <div className="text-[11px] text-muted-foreground">Self-cons · Self-suff</div>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardContent className="p-2.5 text-xs">
              <div className="flex items-center gap-1 text-muted-foreground"><Flame className="h-3 w-3" />Heat Pump</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">
                {integrated.result.heatPump.seasonalHeatingCop !== null ? `SCOP ${FMT_DEC1.format(integrated.result.heatPump.seasonalHeatingCop)}` : 'No electric heating COP'}
              </div>
              <div className="text-[11px] text-muted-foreground">{FMT_INT.format(integrated.result.heatPump.totalHeatPumpElecKwh)} kWh elec/yr</div>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardContent className="p-2.5 text-xs">
              <div className="flex items-center gap-1 text-muted-foreground"><Zap className="h-3 w-3" />25-Yr NPV</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">{FMT_USD.format(integrated.totalLifetimeCostNpv)}</div>
              <div className="text-[11px] text-muted-foreground">
                Yr 1 bill {FMT_USD.format(integrated.year1NetEnergyCost)}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      <Card size="sm">
        <CardHeader className="pb-1">
          <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Scenario Comparison
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto p-2">
          <Table data-testid="pv-scenario-table">
            <TableHeader>
              <TableRow className="text-[11px]">
                <TableHead>System</TableHead>
                <TableHead className="text-right">Import</TableHead>
                <TableHead className="text-right">Export</TableHead>
                <TableHead className="text-right">Self-Suff</TableHead>
                <TableHead className="text-right">Yr 1</TableHead>
                <TableHead className="text-right">25-Yr NPV</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {comparison.scenarios.map((row) => (
                <TableRow key={row.id} className="text-[11px] tabular-nums">
                  <TableCell className="font-medium">{row.label}</TableCell>
                  <TableCell className="text-right">{FMT_INT.format(row.gridImportKwh)}</TableCell>
                  <TableCell className="text-right">{FMT_INT.format(row.gridExportKwh)}</TableCell>
                  <TableCell className="text-right">{FMT_DEC1.format(row.selfSufficiencyPct)}%</TableCell>
                  <TableCell className="text-right">{FMT_USD.format(row.year1NetEnergyCost)}</TableCell>
                  <TableCell className="text-right">{FMT_USD.format(row.totalLifetimeCostNpv)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader className="pb-1">
          <CardTitle className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5" />
            Sizing Optimization
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-xs">
          <div className="flex flex-col gap-2">
            <Field className="min-w-0">
              <FieldLabel className="text-[11px]">Objective</FieldLabel>
              <Select value={objective} onValueChange={(v) => setObjective(v as SystemOptimizationObjective)}>
                <SelectTrigger className="h-7 w-full text-xs" data-testid="pv-select-objective">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="min_lifetime_cost">Min 25-yr lifetime cost</SelectItem>
                    <SelectItem value="max_npv_savings">Max NPV savings</SelectItem>
                    <SelectItem value="max_self_sufficiency">Max self-sufficiency</SelectItem>
                    <SelectItem value="min_grid_import">Min grid import</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Button size="sm" variant="secondary" className="w-full" onClick={handleRunOptimization} data-testid="pv-run-optimize">
              Optimize System Sizing
            </Button>
          </div>

          {currentSizing?.error && <p role="alert">{currentSizing.error}</p>}
          {optResult ? (
            <div className="rounded-md border bg-muted/40 p-2.5 text-xs" data-testid="pv-optimize-result">
              <div className="font-semibold">
                Recommended: {FMT_DEC1.format(optResult.recommended.pvDcKw)} kW PV + {FMT_INT.format(optResult.recommended.batteryCapacityKwh)} kWh ({optResult.recommended.strategy.replace(/_/g, ' ')})
              </div>
              <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                <span>25-Yr NPV: {FMT_USD.format(optResult.recommended.totalLifetimeCostNpv)}</span>
                <span>NPV Savings: {FMT_USD.format(optResult.recommended.npvSavingsVsBaseline)}</span>
                <span>Self-Sufficiency: {FMT_DEC1.format(optResult.recommended.selfSufficiencyPct)}%</span>
                <span>
                  Payback: {optResult.recommended.simplePaybackYears !== null ? `${FMT_DEC1.format(optResult.recommended.simplePaybackYears)} yr` : '—'}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                Evaluated {optResult.evaluatedCount} configurations on the same hourly timeline.
              </div>
            </div>
          ) : null}

          <p className="text-[11px] text-muted-foreground">
            Core physics excludes country-specific subsidies and policy rules; apply local incentives via script <code>economics.costAdjustments</code>.
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
