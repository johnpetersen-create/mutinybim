/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { ROUTING_PIPE_HEADINGS_FEATURE, validateModel, type Command } from '@permitzip/bim-kernel'
import { CW, COPPER, K15Model } from '../../bim-kernel/__tests__/k15-fixtures'
import { savedPlumbingSettings } from '@permitzip/bim-pack-plumbing'
import { PlumbingSystemsDialog } from '../src/editor/plumbing/PlumbingSystemsDialog'

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false
  HTMLElement.prototype.setPointerCapture ??= () => undefined
  HTMLElement.prototype.releasePointerCapture ??= () => undefined
  HTMLElement.prototype.scrollIntoView ??= () => undefined
})

it('persists the per-system opt-in and null reset through the actual dialog, without moving the pipe', async () => {
  const model = new K15Model()
  const route = (prefix: string, angle: number): Command => ({
    type: 'route_run', idPrefix: prefix, levelId: 'lvl-1', domain: 'pipe', size: COPPER(1), system: CW,
    elevationMm: 2500, points: [{ x: 0, y: 0 }, { x: 4000, y: 4000 * Math.tan(angle * Math.PI / 180) }],
  })
  model.ok(route('straight', 0))
  const submit = jest.fn((command: Command) => { model.ok(command); return null })
  const dialog = (serverFeatures: readonly string[], editBlocked: string | null = null) => (
    <PlumbingSystemsDialog open onOpenChange={jest.fn()} tab="systems" model={model.head} editBlocked={editBlocked} submit={submit} serverFeatures={serverFeatures} />
  )
  const features = [ROUTING_PIPE_HEADINGS_FEATURE]
  const { rerender } = render(dialog(features))
  const choose = async (name: string) => {
    fireEvent.keyDown(screen.getByTestId('plumbing-system-headings'), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name }))
  }
  await choose('Any heading')
  expect(submit.mock.calls[0]?.[0]).toMatchObject({ type: 'set_system_design', systemId: CW.id, design: { pipe: { planHeadings: 'any' } } })
  expect(model.el(CW.id)).toMatchObject({ design: { pipe: { planHeadings: 'any' } } })
  model.ok(route('skew', 10))
  const before = model.seg('skew-s1')
  expect(validateModel(model.head)).toEqual([])
  rerender(dialog(features))
  await choose('Standard')
  expect(submit.mock.calls[1]?.[0]).toMatchObject({ type: 'set_system_design', systemId: CW.id, design: { pipe: { planHeadings: null } } })
  expect(model.el(CW.id)).toMatchObject({ design: { pipe: { planHeadings: null } } })
  expect(model.seg('skew-s1')).toEqual(before)
  expect(validateModel(model.head)).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'unsupported_geometry', elementIds: ['skew-s1'] })]))
  rerender(dialog([]))
  expect(screen.getByTestId('plumbing-system-headings')).toBeDisabled()
  expect(screen.getByText('Requires a newer server.')).toBeVisible()
  rerender(dialog(features, 'Read only'))
  expect(screen.getByTestId('plumbing-system-headings')).toBeDisabled()
  expect(submit).toHaveBeenCalledTimes(2)
})

it('keeps the project settings it does not show when one is changed or cleared, and undo restores them all', async () => {
  const saved = {
    type: 'plumbing_settings' as const, name: 'Project' as const, sizingMode: 'check' as const, demandCurve: 'ashrae_d' as const,
    pipeInsulation: [{ systemKinds: ['domestic_hot_water' as const], belowNominalIn: 48, thicknessIn: 1 }],
    pipeInsulationSource: 'Firm spec', flowTest: { staticPsi: 70, residualPsi: 55, testGpm: 900 }, flowTests: { [CW.id]: { staticPsi: 65, residualPsi: 50, testGpm: 800 } },
    dhwr: { deltaTF: 10 }, dhwrBySystem: { [CW.id]: { deltaTF: 8 } }, cleanoutSpacingFt: 80, cleanoutSpacingBySize: [{ maxNominalIn: 3, spacingFt: 40 }],
    codeRules: { codeBasis: 'UPC 2021', cleanouts: { maxSpacingFt: 75 } },
  }
  const model = new K15Model()
  model.ok({ type: 'save_catalog_entry', entry: saved })
  const settings = () => savedPlumbingSettings(model.head.elements)
  const dialog = (tab: 'project' | 'insulation') => (
    <PlumbingSystemsDialog key={tab} open onOpenChange={jest.fn()} tab={tab} model={model.head} editBlocked={null} submit={(command) => { model.ok(command); return null }} />
  )
  const { rerender } = render(dialog('project'))
  fireEvent.click(screen.getByTestId('plumbing-project-auto-size'))
  expect(settings()).toEqual({ ...saved, sizingMode: 'auto' })

  model.ok({ type: 'undo', revision: model.head.revision })
  expect(settings()).toEqual(saved)

  rerender(dialog('project'))
  fireEvent.keyDown(screen.getByTestId('plumbing-project-demand-curve'), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: 'From the building type' }))
  const { demandCurve: _curve, ...noCurve } = saved
  expect(settings()).toEqual(noCurve)

  rerender(dialog('insulation'))
  fireEvent.click(screen.getByRole('button', { name: 'Remove this row' }))
  const { pipeInsulation: _rows, ...noRows } = noCurve
  expect(settings()).toEqual(noRows)
})
