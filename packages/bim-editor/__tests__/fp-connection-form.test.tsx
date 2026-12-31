// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react'
import { asRevision, contentDigestOfSync, utf8Bytes, asConnectionId, asElementId, buildSheetBaseScene, builtinFormTemplate, canonicalJson, type ModelState } from '@permitzip/bim-kernel'
import { fpSupplyCommand, fpTeeCommand } from '@permitzip/bim-first-party'
import { applyCommand as apply, fixture } from '../../bim-first-party/__tests__/fp-fixture'
import { FormScheduleViewer } from '../src/editor/schedules/FormScheduleViewer'
import { TooltipProvider } from '../src/ui/tooltip'

function connectedForm() {
  const base = fixture(0)
  const tee = apply(base, fpTeeCommand(base, 'tee-b-f1', 0.35, 1.25, 'Synthetic T1'))
  const wet = apply(tee, fpSupplyCommand(tee, 's', { staticPsi: 80, residualPsi: 40, residualGpm: 100, source: 'Synthetic A' }))
  const kind = 'fp_balanced_study'
  const formSchedule = { kind, elementId: 's', template: builtinFormTemplate(kind) }
  return apply(wet, { type: 'batch_documents', label: 'Study', commands: [
    { type: 'create_sheet', sheetId: 'sheet', number: 'FP-101', name: 'Study', titleBlock: 'ansi_b_mutinybim' },
    { type: 'create_view', viewId: 'view', viewType: 'schedule', name: 'Live form', props: { formSchedule } },
    { type: 'place_viewport', viewportId: 'vp', sheetId: 'sheet', viewId: 'view', center: { x: 170, y: 100 } },
  ] })
}

function editor(model: ModelState) {
  const view = model.elements.view
  if (view?.kind !== 'view' || !view.props?.formSchedule) throw Error('Missing schedule')
  return <TooltipProvider>
    <FormScheduleViewer model={model} view={view} form={view.props.formSchedule} submit={jest.fn()} editBlocked={null} onShowInModel={jest.fn()} />
  </TooltipProvider>
}

function printed(model: ModelState) {
  return buildSheetBaseScene(model, 'sheet', { projectName: 'Study' }).primitives
    .map(p => p.kind === 'text' ? p.text : '').join('').replace(/\s/g, '')
}

it('removes stale supply margin in the live viewer and printable sheet on a connection-only change', () => {
  const model = connectedForm()
  const ui = render(editor(model))
  const page = printed(model)
  expect(page).toMatch(/Margin[1-9]/i)
  const margin = screen.getByText(/Available .*Margin [1-9]/i).textContent
  const bad = { ...model, connections: [...model.connections, { id: asConnectionId('bad'),
    a: { elementId: asElementId('QA-1'), end: 'inlet' }, b: { elementId: asElementId('fp-supply-s'), end: 'in' } }] }
  expect(bad.elements).toBe(model.elements)
  ui.rerender(editor(bad))
  expect(screen.getByTestId('form-schedule-problem')).toHaveTextContent('SUPPLY_BINDING')
  expect(screen.queryByText(/Available .*Margin/i)).toBeNull()
  expect(printed(bad)).not.toMatch(/Margin[1-9]/i)
  const fixed = { ...bad, connections: [...model.connections] }
  const reopened: ModelState = JSON.parse(canonicalJson(fixed))
  for (const restored of [fixed, reopened]) {
    ui.rerender(editor(restored))
    expect(screen.queryByTestId('form-schedule-problem')).toBeNull()
    expect(screen.getByText(/Available .*Margin/i).textContent).toEqual(margin)
    expect(printed(restored)).toEqual(page)
  }
  expect(printed({ ...model, storedFlows: new Set<string>() })).not.toMatch(/Margin[1-9]/i)
  expect(printed(model)).toEqual(page)
})

it('refreshes the printed snapshot prefix on a revision-only change', () => {
  const m = connectedForm()
  const next = { ...m, revision: asRevision(m.revision + 1) }
  const prefix = (state: ModelState) => contentDigestOfSync(utf8Bytes(canonicalJson(state)), 'sha512').slice(0,23)
  expect(printed(m)).toContain(prefix(m))
  expect(printed(next)).toContain(prefix(next))
  expect(printed(next)).not.toContain(prefix(m))
  expect(printed(m)).toContain(prefix(m))
})

it('keeps the ordinary sheet cache across a revision-only change', () => {
  const m = apply(fixture(0), { type: 'create_sheet', sheetId: 'ordinary', number: 'S-000', name: 'Control', titleBlock: 'ansi_b_mutinybim' })
  const next = { ...m, revision: asRevision(m.revision + 1) }
  const draw = (state: ModelState) => buildSheetBaseScene(state, 'ordinary', { projectName: 'Study' })
  expect(draw(next)).toBe(draw(m))
})
