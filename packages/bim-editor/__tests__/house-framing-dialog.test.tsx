/** @jest-environment jsdom */
/** Set up house framing on a real model: a 16 ft x 12 ft floor on two walls, proposed, applied as one edit, and kept the next time. */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { DEFAULT_SETTINGS, type Command, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { floorFramingOf, isFloorFraming } from '@permitzip/bim-pack-structural'
import { Log } from '../../bim-kernel/__tests__/a13a-fixtures'
import { HouseFramingDialog } from '../src/editor/structural/HouseFramingDialog'
import { quickHouseCommand, type HouseDraft } from '../src/editor/structural/house-framing'
import { useStructuralWorkflow } from '../src/editor/structural/use-structural-workflow'

beforeAll(() => installFirstPartyAddOns())
const IN = 25.4

function start(): Log {
  const log = new Log({ modelId: 'house-dialog', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS })
  log.ok({ type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 } as never)
  log.ok({ type: 'create_level', levelId: 'L2', name: 'Level 2', elevationMm: 120 * IN } as never)
  const wall = (id: string, x: number) => log.ok({ type: 'create_element', elementId: id, levelId: 'L1', kind: 'wall', placement: { kind: 'line', start: { x: x * IN, y: 0 }, end: { x: x * IN, y: 144 * IN } }, size: { thicknessMm: 5.5 * IN, heightMm: 110 * IN } } as never)
  wall('wW', 2.75)
  wall('wE', 189.25)
  const o = (x: number, y: number) => ({ x: x * IN, y: y * IN })
  log.ok({ type: 'create_element', elementId: 'FL', levelId: 'L2', kind: 'slab', placement: { kind: 'area', outline: [o(0, 0), o(192, 0), o(192, 144), o(0, 144)] }, size: { thicknessMm: 0.75 * IN } } as never)
  return log
}
const submitTo = (log: Log) => jest.fn((command: Command) => { const r = log.submit(JSON.parse(JSON.stringify(command)) as never); return r.ok ? null : r.message })
const show = (model: ModelState, submit: ReturnType<typeof submitTo>, editBlocked: string | null = null) => <HouseFramingDialog open onOpenChange={jest.fn()} model={model} editBlocked={editBlocked} submit={submit} />
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(`house-${id}`), { target: { value } })
const click = (id: string) => fireEvent.click(screen.getByTestId(id))

it('says what is missing, proposes with reasons, stores one edit, then keeps it', () => {
  const log = start()
  const submit = submitTo(log)
  const view = render(show(log.head, submit))
  click('house-framing-propose')
  expect(screen.getByTestId('house-framing-refusal').textContent).toMatch(/State the stock/)
  type('floors-joistSize', '2x10')
  click('house-framing-propose')
  expect(screen.getByTestId('house-framing-refusal').textContent).toMatch(/state joist spacing/)
  type('floors-spacingMm', '16')
  type('floors-maxSpanMm', "16'")
  click('house-framing-propose')
  expect(screen.getByTestId('house-framing-refusal').textContent).toMatch(/reads as 16'.*Write inches as 16"/)
  type('floors-spacingMm', '16"')
  click('house-framing-propose')
  const item = screen.getByTestId('house-item-floor:FL')
  expect(item.dataset.action).toBe('frame')
  expect(item.textContent).toMatch(/Joists run at 0°/)
  expect(within(item).getByRole('checkbox').getAttribute('aria-checked')).toBe('true')
  expect(submit).not.toHaveBeenCalled()
  click('house-framing-apply')
  expect(screen.queryByTestId('house-framing-refusal')).toBeNull()
  expect(submit).toHaveBeenCalledTimes(1)
  const set = Object.values(log.head.elements).find(isFloorFraming)!
  expect(floorFramingOf(log.head.elements, set)!.complete).toBe(true)
  view.rerender(show(log.head, submit))
  click('house-framing-propose')
  expect(screen.getByTestId('house-item-floor:FL').dataset.action).toBe('keep')
  expect(screen.getByTestId('house-framing-apply')).toHaveProperty('disabled', true)
})

it('stores nothing when unticked or view only', () => {
  const log = start()
  const submit = submitTo(log)
  const view = render(show(log.head, submit))
  type('floors-joistSize', '2x10'); type('floors-spacingMm', '16"'); type('floors-maxSpanMm', "16'")
  click('house-framing-propose')
  fireEvent.click(within(screen.getByTestId('house-item-floor:FL')).getByRole('checkbox'))
  expect(screen.getByTestId('house-framing-apply')).toHaveProperty('disabled', true)
  view.rerender(show(log.head, submit, 'View only'))
  expect(screen.getByTestId('house-framing-apply')).toHaveProperty('disabled', true)
  expect(submit).not.toHaveBeenCalled()
})

it('previews remembered settings on reopening without writing and forgets on request', () => {
  const log = start()
  const submit = submitTo(log)
  let saved: HouseDraft | null = null
  const remember = (draft: HouseDraft | null) => { saved = draft }
  const dialog = (draft?: HouseDraft) => <HouseFramingDialog open onOpenChange={jest.fn()} model={log.head}
    editBlocked={null} submit={submit} savedDraft={draft} onRemember={remember} />
  const view = render(dialog())
  fireEvent.click(screen.getByLabelText(/Remember these settings/))
  type('floors-joistSize', '2x10'); type('floors-spacingMm', '16"'); type('floors-maxSpanMm', "16'")
  click('house-framing-propose')
  expect(saved).not.toBeNull()
  expect(submit).not.toHaveBeenCalled()
  const profile = saved as HouseDraft | null
  view.unmount()
  render(dialog(profile ?? undefined))
  expect(screen.getByTestId('house-framing-saved-preview')).toBeTruthy()
  expect(screen.getByTestId('house-item-floor:FL').dataset.action).toBe('frame')
  expect(submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText(/Remember these settings/))
  expect(saved).toBeNull()
  click('house-framing-apply')
  expect(submit).toHaveBeenCalledTimes(1)
})

it('applies a saved proposal in one edit and leaves existing framing alone', () => {
  const log = start()
  const submit = submitTo(log)
  const draft: HouseDraft = { floors: { joistSize: '2x10', spacingMm: '16"', maxSpanMm: "16'" }, roofs: {}, walls: {} }
  expect(quickHouseCommand(log.head, { floors: {}, roofs: {}, walls: {} })).toHaveProperty('refused')
  const plan = quickHouseCommand(log.head, draft)
  expect(plan).toHaveProperty('command')
  if ('refused' in plan) throw new Error(plan.refused)
  expect(plan.count).toBe(1)
  expect(submit(plan.command)).toBeNull()
  expect(quickHouseCommand(log.head, draft)).toHaveProperty('refused')
  expect(submit).toHaveBeenCalledTimes(1)
})

it('enables the ribbon action only after saving and applies without reopening the dialog', () => {
  const log = start()
  const submit = submitTo(log)
  let workflow: ReturnType<typeof useStructuralWorkflow>
  function Harness() {
    workflow = useStructuralWorkflow({ model: log.head, editBlocked: null, submit })
    return <><button onClick={workflow.ribbon.houseFraming.run}>Setup</button>{workflow.overlay}</>
  }
  const view = render(<Harness />)
  expect(workflow!.ribbon.quickHouseFraming.blocked).toMatch(/Save/)
  fireEvent.click(screen.getByText('Setup'))
  fireEvent.click(screen.getByLabelText(/Remember these settings/))
  type('floors-joistSize', '2x10'); type('floors-spacingMm', '16"'); type('floors-maxSpanMm', "16'")
  click('house-framing-propose')
  expect(workflow!.ribbon.quickHouseFraming.blocked).toBeNull()
  expect(submit).not.toHaveBeenCalled()
  fireEvent.keyDown(document, { key: 'Escape' })
  act(() => workflow!.ribbon.quickHouseFraming.run())
  expect(submit).toHaveBeenCalledTimes(1)
  view.unmount()
})

it('scopes remembered setup and open proposals to the current copy, model and units', () => {
  const model = start().head
  const generation = '7c2a0a09-1d25-4045-b1ab-f610944267dd'
  const submit = jest.fn((_command: Command) => null)
  let workflow: ReturnType<typeof useStructuralWorkflow>
  function Harness({ current = model, scope = 'main', copy = generation }: { current?: ModelState; scope?: string; copy?: string }) {
    workflow = useStructuralWorkflow({ model: current, modelCopy: { scope, generation: copy }, editBlocked: null, submit })
    return <><button onClick={workflow.ribbon.houseFraming.run}>Setup</button>{workflow.overlay}</>
  }
  const view = render(<Harness />)
  fireEvent.click(screen.getByText('Setup'))
  fireEvent.click(screen.getByLabelText(/Remember these settings/))
  type('floors-joistSize', '2x10'); type('floors-spacingMm', '16"'); type('floors-maxSpanMm', "16'")
  click('house-framing-propose')
  expect(screen.getByTestId('house-framing-apply')).toHaveProperty('disabled', false)
  view.rerender(<Harness current={{ ...model }} />)
  expect(screen.getByTestId('house-framing-apply')).toHaveProperty('disabled', true)
  for (const changed of [
    <Harness scope="branch" />,
    <Harness copy="28c18678-3c52-4c7f-abde-671ec6feb535" />,
    <Harness current={{ ...model, modelId: 'other' }} />,
    <Harness current={{ ...model, settings: { ...model.settings, unitSystem: 'metric' } }} />,
  ]) {
    view.rerender(changed)
    expect(screen.getByTestId('house-floors-joistSize')).toHaveProperty('value', '')
    expect(screen.queryByTestId('house-framing-saved-preview')).toBeNull()
    expect(workflow!.ribbon.quickHouseFraming.blocked).toMatch(/Save/)
    act(() => workflow!.ribbon.quickHouseFraming.run())
    expect(submit).not.toHaveBeenCalled()
    view.rerender(<Harness />)
    expect(screen.getByTestId('house-framing-saved-preview')).toBeTruthy()
  }
  click('house-framing-apply')
  expect(screen.getByTestId('house-framing-notice').textContent).toMatch(/submitted/)
  fireEvent.keyDown(document, { key: 'Escape' })
  act(() => workflow!.ribbon.quickHouseFraming.run())
  expect(submit).toHaveBeenCalledTimes(2)
  for (const [command] of submit.mock.calls) expect(command).toMatchObject({
    type: 'batch_edits', expectedHeadRevision: model.revision, expectedRevision: model.revision, exactCopy: { generation },
  })
})
