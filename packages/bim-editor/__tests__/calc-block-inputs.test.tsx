/** The three number boxes of a water pressure loss calculation save only a changed, readable value, and otherwise show the saved one. */
import { fireEvent, render, screen } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type DrawingItem, type FieldBlockSpec, type ModelState } from '@permitzip/bim-kernel'
import { CalcBlockProperties } from '../src/editor/calc-sheets/CalcBlockProperties'
import { TooltipProvider } from '../src/ui/tooltip'

type Options = Readonly<Record<string, string | number | boolean>>
const model: ModelState = { modelId: 'calc-inputs', revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
const BOXES = [['Static (psi)', 'supplyPsi'], ['Vel. limit (fps)', 'maxVelocityFps'], ['Loss limit (psi)', 'maxFrictionPsi']] as const

function setup(first: Options) {
  let options = first
  const save = jest.fn((next: Options, _label: string) => { options = next })
  const panel = () => {
    const block = { template: 'calc', calc: { template: 'water_pressure_loss', options } } as unknown as FieldBlockSpec
    return (
      <TooltipProvider>
        <CalcBlockProperties item={{ id: 'item' } as DrawingItem} block={block} model={model} canEdit blockedReason="" freshness={null} onEditOptions={save} onDelete={() => undefined} />
      </TooltipProvider>
    )
  }
  const { rerender } = render(panel())
  return { save, show: (next: Options = options) => { options = next; rerender(panel()) } }
}

it.each(BOXES)('%s', (label, key) => {
  const { save, show } = setup({ hunterCurve: 'ashrae_a', [key]: 60 })
  const leave = (typed?: string) => {
    if (typed !== undefined) fireEvent.input(box(label), { target: { value: typed } })
    fireEvent.blur(box(label))
    show()
  }
  leave()
  leave('60.0')
  leave('-5')
  leave('0')
  expect(save).not.toHaveBeenCalled()
  expect(box(label).value).toBe('60')

  leave('65.5')
  expect(save.mock.calls).toEqual([[{ hunterCurve: 'ashrae_a', [key]: 65.5 }, expect.any(String)]])
  // Undo.
  show({ hunterCurve: 'ashrae_a', [key]: 60 })
  expect(box(label).value).toBe('60')
  leave()
  expect(save).toHaveBeenCalledTimes(1)

  leave('')
  expect(save).toHaveBeenLastCalledWith({ hunterCurve: 'ashrae_a' }, expect.any(String))
  leave()
  expect(save).toHaveBeenCalledTimes(2)
})

it('keeps the saved number when the browser cannot read what was typed', () => {
  const { save } = setup({ supplyPsi: 60 })
  const supply = box('Static (psi)')
  // A browser gives "-" as blank and flags it; jsdom has no such text.
  Object.defineProperty(supply, 'validity', { value: { badInput: true } })
  fireEvent.input(supply, { target: { value: '' } })
  fireEvent.blur(supply)
  expect(save).not.toHaveBeenCalled()
  expect(supply.value).toBe('60')
})

it("keeps what is being typed when someone else edits, and leaves their number alone if the text ends as it started", () => {
  const { save, show } = setup({ supplyPsi: 60 })
  const supply = box('Static (psi)')
  fireEvent.input(supply, { target: { value: '601' } })
  show({ supplyPsi: 70, maxFrictionPsi: 12 })
  expect(supply.value).toBe('601')
  fireEvent.input(supply, { target: { value: '60.0' } })
  fireEvent.blur(supply)
  expect(save).not.toHaveBeenCalled()
  expect(supply.value).toBe('70')
  fireEvent.input(supply, { target: { value: '80' } })
  fireEvent.blur(supply)
  expect(save).toHaveBeenCalledWith({ supplyPsi: 80, maxFrictionPsi: 12 }, expect.any(String))
})

it('saves nothing when someone else has already saved the number typed', () => {
  const { save, show } = setup({ supplyPsi: 60 })
  const supply = box('Static (psi)')
  fireEvent.input(supply, { target: { value: '70' } })
  show({ supplyPsi: 70 })
  fireEvent.blur(supply)
  expect(save).not.toHaveBeenCalled()
  expect(supply.value).toBe('70')
})

it('counts text the browser cannot read yet as typing', () => {
  const { save, show } = setup({})
  const supply = box('Static (psi)')
  // The first character of ".5": the box still reads as blank.
  fireEvent.input(supply)
  show({ supplyPsi: 70 })
  expect(supply.value).toBe('')
  fireEvent.input(supply, { target: { value: '.5' } })
  fireEvent.blur(supply)
  expect(save).toHaveBeenCalledWith({ supplyPsi: 0.5 }, expect.any(String))
})
