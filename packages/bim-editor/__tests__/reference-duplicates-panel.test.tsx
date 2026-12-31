/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  quantityHandoff,
  withUpgradePolicy,
  type Command,
  type Level,
  type ModelState,
} from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { ReferenceDuplicatesPanel } from '../src/editor/schedules/ReferenceDuplicatesPanel'

const digestA = `sha256:${'1a'.repeat(32)}`
const digestB = `sha256:${'2b'.repeat(32)}`
const digestU = `sha256:${'3c'.repeat(32)}`

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

function buildModelWithOverlap(): ModelState {
  const level: Level = { kind: 'level', id: asElementId('L1'), version: 1, authoredRev: {}, name: 'Level 1', elevationMm: 0 }
  let m: ModelState = {
    modelId: 'dup-ui-demo',
    revision: asRevision(0),
    elements: { L1: level },
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
  const run = (cmd: Command) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(m, cmd))
    if (!res.ok) throw new Error(res.error.message)
    m = res.model
  }
  run({
    type: 'place_underlay',
    underlayId: 'sheet-a',
    levelId: 'L1',
    source: { format: 'pdf', provider: 'demo', ref: 'a101', page: 1, name: 'A-101 Overall', sourceDigest: digestA },
  })
  run({
    type: 'calibrate_underlay',
    underlayId: 'sheet-a',
    expectedDigest: digestA,
    calibration: { method: 'two_points', a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
    modelAt: { x: 0, y: 0 },
  })
  run({
    type: 'place_underlay',
    underlayId: 'sheet-b',
    levelId: 'L1',
    source: { format: 'pdf', provider: 'demo', ref: 'a401', page: 1, name: 'A-401 Enlarged', sourceDigest: digestB },
  })
  run({
    type: 'calibrate_underlay',
    underlayId: 'sheet-b',
    expectedDigest: digestB,
    calibration: { method: 'two_points', a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 2_500 },
    modelAt: { x: 2_000, y: 1_000 },
  })
  run({
    type: 'place_underlay',
    underlayId: 'sheet-unreg',
    levelId: 'L1',
    source: { format: 'pdf', provider: 'demo', ref: 'sketch', page: 1, name: 'Sketch SK-1', sourceDigest: digestU },
  })
  run({
    type: 'record_reference_measurement',
    underlayId: 'sheet-a',
    measurementId: 'm-a',
    label: 'Room 101 (A-101)',
    expectedDigest: digestA,
    expectedMmPerUnit: 100,
    kind: 'area',
    pageSize: { x: 400, y: 300 },
    points: rect(20, 10, 70, 50),
  })
  run({
    type: 'record_reference_measurement',
    underlayId: 'sheet-b',
    measurementId: 'm-b',
    label: 'Room 101 (A-401)',
    expectedDigest: digestB,
    expectedMmPerUnit: 25,
    kind: 'area',
    pageSize: { x: 400, y: 300 },
    points: rect(0, 0, 200, 160),
  })
  return m
}

function InteractiveSubject() {
  const [model, setModel] = useState<ModelState>(() => buildModelWithOverlap())
  const report = quantityHandoff(model)
  const submit = (cmd: Command) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd))
    if (!res.ok) return res.error.message
    setModel(res.model)
    return null
  }
  return <ReferenceDuplicatesPanel report={report} submit={submit} editBlocked={null} disabled={false} />
}

it.each(['light', 'dark'] as const)(
  'displays cross-sheet duplicates, unregistered sheet warnings, and records human decisions in %s theme',
  (colorScheme) => {
    render(
      <MutinyThemeProvider colorScheme={colorScheme} data-testid="dup-theme">
        <InteractiveSubject />
      </MutinyThemeProvider>,
    )
    expect(screen.getByTestId('dup-theme')).toHaveAttribute('data-mutiny-scheme', colorScheme)
    expect(screen.getByTestId('duplicates-unresolved-badge')).toHaveTextContent('1 unresolved duplicate')
    expect(screen.getByTestId('duplicates-unregistered-badge')).toHaveTextContent('1 unregistered sheet')
    expect(screen.getByTestId('duplicates-incomplete-warning')).toHaveTextContent('Sketch SK-1')
    expect(screen.getByTestId('reference-active-totals')).toHaveTextContent('40 m²')

    // Buttons stay disabled until a reason is entered
    const keepEnlarged = screen.getByRole('button', { name: 'Keep Room 101 (A-401)' })
    expect(keepEnlarged).toBeDisabled()

    fireEvent.change(screen.getByRole('textbox', { name: /Decision reason/ }), {
      target: { value: 'Enlarged sheet A-401 governs this room.' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: /Reviewer/ }), {
      target: { value: 'A. Estimator' },
    })
    expect(keepEnlarged).toBeEnabled()
    fireEvent.click(keepEnlarged)

    // After decision: resolved, active total drops from 40 m² to 20 m², audit note visible
    expect(screen.queryByTestId('duplicates-unresolved-badge')).toBeNull()
    expect(screen.getByTestId('duplicates-resolved-badge')).toHaveTextContent('1 resolved')
    expect(screen.getByTestId('reference-active-totals')).toHaveTextContent('20 m²')
    expect(screen.getByTestId('reference-active-totals')).toHaveTextContent('1 excluded by duplicate decision')
    expect(screen.getByTestId('duplicate-pair-decision-note')).toHaveTextContent('Enlarged sheet A-401 governs this room. (A. Estimator)')

    // Reopening restores unresolved state and 40 m² active total
    fireEvent.change(screen.getByRole('textbox', { name: /Decision reason/ }), {
      target: { value: 'Re-checking sheet scale.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(screen.getByTestId('duplicates-unresolved-badge')).toHaveTextContent('1 unresolved duplicate')
    expect(screen.getByTestId('reference-active-totals')).toHaveTextContent('40 m²')
  },
)
