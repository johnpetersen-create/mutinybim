/** @jest-environment jsdom */
/** Set up house framing on a real model: a 16 ft x 12 ft floor on two walls, proposed, applied as one edit, and kept the next time. */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { DEFAULT_SETTINGS, type Command, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { floorFramingOf, isFloorFraming } from '@permitzip/bim-pack-structural'
import { Log } from '../../bim-kernel/__tests__/a13a-fixtures'
import { HouseFramingDialog } from '../src/editor/structural/HouseFramingDialog'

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
