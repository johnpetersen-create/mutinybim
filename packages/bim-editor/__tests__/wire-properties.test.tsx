import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { executeCommand, withUpgradePolicy, type Command } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { createElectricalDemoModel } from '@permitzip/bim-devserver/src/electrical-demo'
import { WireProperties, type WireSelection } from '../src/editor/electrical/WireProperties'
import { CircuitGraphicsFields } from '../src/editor/views-sheets/CircuitGraphicsFields'
import { fitWidthFor, resizeAboutPaperPoint } from '../src/editor/views-sheets/drawing-zoom'

installFirstPartyAddOns()

const wire: WireSelection = { kind: 'wire', at: { x: 5, y: 5 }, viewId: 'v-e103', name: 'HP-1', linkId: 'ckt-hp-1', a: 'lt-t3', b: 'lt-t2' }
const adjacent = { 'lt-t1|lt-t2': 0.8 }
const waypoints = { 'lt-t2|lt-t3': [{ x: 2500, y: 3000 }] }
const initial = {
  style: 'chamfered' as const, chamferRadiusMm: 1.5,
  hints: { 'ckt-hp-1': { chamferRadiiMm: adjacent, waypoints } },
}

function fixture() {
  let model = createElectricalDemoModel()
  function submit(command: Command) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command))
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
    return null
  }
  submit({ type: 'set_view_properties', viewId: wire.viewId, props: { circuitGraphics: initial } })
  const view = () => {
    const current = model.elements[wire.viewId]
    if (current?.kind !== 'view') throw new Error('Missing plan')
    return current
  }
  const bridge = { canEdit: true, blockedReason: 'Read only', submit: jest.fn(submit) }
  return {
    bridge, view,
    panel: () => <WireProperties model={model} wire={wire} bridge={bridge} />,
    defaults: () => <CircuitGraphicsFields view={view()} canEdit disabledHint={undefined}
      set={(props) => submit({ type: 'set_view_properties', viewId: wire.viewId, props })} />,
  }
}

test('hiding branch lines keeps home runs on until turned off separately', () => {
  const { view, defaults } = fixture()
  const { rerender } = render(defaults())
  fireEvent.click(screen.getByRole('checkbox', { name: 'Branch power lines' }))
  rerender(defaults())
  expect(screen.getByRole('checkbox', { name: 'Home runs' })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Power lines to switched lights' })).toBeDisabled()
  expect(view().props?.circuitGraphics).toEqual({ ...initial, showCircuits: false, homeRuns: true })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Home runs' }))
  expect(view().props?.circuitGraphics).toEqual({ ...initial, showCircuits: false, homeRuns: false })
})

test('Power lines to switched lights opt in without losing manual wire edits', () => {
  const { view, defaults } = fixture()
  const { rerender } = render(defaults())
  const extra = () => screen.getByRole('checkbox', { name: 'Power lines to switched lights' })
  expect(extra()).not.toBeChecked()
  fireEvent.click(extra())
  expect(view().props?.circuitGraphics).toEqual({ ...initial, showSwitchedFixturePower: true })
  rerender(defaults())
  expect(extra()).toBeChecked()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Switch legs & controls' }))
  rerender(defaults())
  expect(extra()).toBeDisabled()
  expect(view().props?.circuitGraphics).toEqual({ ...initial, showSwitchedFixturePower: true, switchLegs: false })
})

test('Properties edits one wire, preserves adjacent and pinned paths, and resets to the latest default', () => {
  const { panel, view, defaults, bridge } = fixture()
  const { rerender } = render(panel())
  const input = screen.getByRole('spinbutton', { name: /Wire radius/ })
  expect(input).toHaveAttribute('placeholder', '1.5')
  fireEvent.change(input, { target: { value: '0.75' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(bridge.submit).toHaveBeenCalledTimes(1)
  const saved = view().props?.circuitGraphics
  expect(saved?.hints?.[wire.linkId]).toEqual({ waypoints, chamferRadiiMm: { ...adjacent, 'lt-t2|lt-t3': 0.75 } })
  rerender(defaults())
  const viewField = screen.getByRole('spinbutton', { name: /Default wire radius/ })
  fireEvent.change(viewField, { target: { value: '2.25' } })
  fireEvent.blur(viewField)
  expect(view().props?.circuitGraphics).toEqual({ ...saved, chamferRadiusMm: 2.25 })
  rerender(panel())
  expect(screen.getByRole('spinbutton')).toHaveValue(0.75)
  fireEvent.click(screen.getByRole('button', { name: 'Reset to view default' }))
  expect(view().props?.circuitGraphics).toEqual({ ...initial, chamferRadiusMm: 2.25 })
  rerender(panel())
  expect(screen.getByRole('spinbutton')).toHaveAttribute('placeholder', '2.25')
  rerender(defaults())
  fireEvent.click(screen.getByRole('button', { name: 'Use automatic radius' }))
  expect(view().props?.circuitGraphics?.chamferRadiusMm).toBeUndefined()
  expect(view().props?.circuitGraphics?.hints).toEqual(initial.hints)
})

test('invalid, cancelled and read-only edits send no command', () => {
  const { panel, bridge } = fixture()
  const { rerender } = render(panel())
  const input = screen.getByRole('spinbutton')
  fireEvent.change(input, { target: { value: '-1' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByRole('alert')).toHaveTextContent('greater than zero')
  fireEvent.change(input, { target: { value: '3' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  fireEvent.blur(input)
  expect(input).toHaveValue(null)
  bridge.canEdit = false
  rerender(panel())
  expect(screen.getByRole('spinbutton')).toBeDisabled()
  expect(screen.getByRole('button', { name: /Reset/ })).toBeDisabled()
  expect(bridge.submit).not.toHaveBeenCalled()
})

test('opening Properties at high zoom keeps the selected wire in sight at the same paper scale', () => {
  const paper = { x: 915, y: 610 }
  const before = { w: 1112, h: 850 }
  const after = { w: 824, h: 850 }
  const selected = { x: 574, y: 255 }
  const original = { x: -6760, y: -2975, zoom: 11 }
  const resized = resizeAboutPaperPoint(original, before, after, paper, selected)
  const originalScale = fitWidthFor(before, paper) * original.zoom / paper.x
  const scale = fitWidthFor(after, paper) * resized.zoom / paper.x
  expect(scale).toBeCloseTo(originalScale)
  const x = resized.x + scale * selected.x
  expect(x).toBeGreaterThan(0)
  expect(x).toBeLessThan(after.w)
  expect(resized.y + scale * selected.y).toBeCloseTo(original.y + originalScale * selected.y)
})
