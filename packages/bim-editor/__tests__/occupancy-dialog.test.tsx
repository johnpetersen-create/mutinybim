/** The Spaces panel's table count beside the design count, and the dialog that saves why they differ. */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type Space } from '@permitzip/bim-kernel'
import { pinSpaceUse } from '@permitzip/bim-calc'
import { BUILTIN_SPACE_USES, SPACE_USE_LIBRARY_ID, SPACE_USE_RATE_TARGETS } from '@permitzip/bim-library'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { SpacesPanel } from '../src/editor/spaces/SpacesPanel'
import { spaceRows, tableCountText } from '../src/editor/spaces/space-rows'
import { occupancyCommand } from '../src/editor/spaces/occupancy-draft'
import { TooltipProvider } from '../src/ui/tooltip'

const L1 = asElementId('L1')
const GYM = asElementId('gym')
const FT = 304.8

function gym(extra: Partial<Space> = {}): Space {
  const row = BUILTIN_SPACE_USES.find((u) => u.id === 'gym_play_area')
  const use = row ? pinSpaceUse(SPACE_USE_LIBRARY_ID, row, SPACE_USE_RATE_TARGETS) : 'no gym use'
  if (typeof use === 'string') throw new Error(use)
  const outline = [{ x: 0, y: 0 }, { x: 100 * FT, y: 0 }, { x: 100 * FT, y: 50 * FT }, { x: 0, y: 50 * FT }]
  return { id: GYM, kind: 'space', version: 1, authoredRev: {}, number: '103', name: 'Gym', levelId: L1, use, bounds: { kind: 'outline', outline }, origin: { kind: 'drawn' }, ...extra }
}

function model(space: Space): ModelState {
  const elements: Record<string, BimElement> = { [L1]: { id: L1, kind: 'level', version: 1, authoredRev: {}, name: 'Level 1', elevationMm: 0 }, [space.id]: space }
  return { modelId: 'occupancy-panel', revision: asRevision(1), elements, connections: [], settings: DEFAULT_SETTINGS }
}

function open(m: ModelState, canEdit = true) {
  const submit = jest.fn((_command: Command, _label: string): string | null => null)
  const nothing = () => undefined
  render(
    <TooltipProvider>
      <SpacesPanel model={m} levelId={L1} levelName="Level 1" canEdit={canEdit} blockedReason="You can view this model, not edit it." submit={submit} drawing={false} onDrawSpace={nothing} onRedrawSpace={nothing} onStopDrawing={nothing} onAddUnderlay={nothing} onCalibrate={nothing} onClose={nothing} />
    </TooltipProvider>,
  )
  fireEvent.click(screen.getByTestId('spaces-occupancy'))
  return { submit, dialog: within(screen.getByTestId('occupancy-dialog')) }
}

const BASIS = { source: 'owner_count', justification: 'Classes are limited to 12 people' } as const

describe('people in a space', () => {
  beforeAll(async () => {
    await loadAddOns()
  }, 60_000)

  it('the list says the table count, and what an entered one still needs', () => {
    const text = (extra: Partial<Space>) => spaceRows(model(gym(extra))).map(tableCountText)
    expect(text({})).toEqual(['Table 35'])
    expect(text({ occupants: 12 })).toEqual(['Table 35, no reason'])
    expect(text({ occupants: 12, occupantsBasis: BASIS })).toEqual(['Table 35, needs approval'])
    expect(text({ occupants: 12, occupantsBasis: { ...BASIS, approval: { status: 'approved', by: 'Code official', tablePeople: 35 } } })).toEqual(['Table 35'])
    expect(text({ occupants: 12, occupantsBasis: { ...BASIS, approval: { status: 'approved', by: 'Code official', tablePeople: 32 } } })).toEqual(['Table 35, needs approval again'])
    expect(text({ occupants: 12, occupantsBasis: { ...BASIS, approval: { status: 'approved', by: 'Code official' } } })).toEqual(['Table 35, confirm approval'])
    expect(text({ occupants: 40, occupantsBasis: BASIS })).toEqual(['Table 35'])
    expect(text({ use: undefined })).toEqual(['No table count'])
  })

  it('shows the category, density, citation and both counts, and saves the count with its reason as one edit the kernel accepts', () => {
    const m = model(gym({ occupants: 12 }))
    const { submit, dialog } = open(m)
    expect(dialog.getByTestId('occupancy-table-count').textContent).toBe('35')
    expect(dialog.getByText('7 per 1,000 sq ft')).toBeTruthy()
    expect(dialog.getByText(/^IMC 2021 Table 403\.3\.1\.1.*\(not verified\)$/)).toBeTruthy()
    expect(dialog.getByTestId('occupancy-statement').textContent).toContain('12 people entered, 23 fewer than the table\'s 35. No justification recorded.')
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(dialog.getByTestId('occupancy-error').textContent).toContain('Say why this count stands.')
    expect(submit).not.toHaveBeenCalled()
    fireEvent.change(dialog.getByLabelText('Justification'), { target: { value: ' Classes are limited to 12 people ' } })
    fireEvent.change(dialog.getByLabelText('Reference'), { target: { value: 'Owner letter 4' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    const command = submit.mock.calls[0]?.[0]
    expect(command).toEqual({ type: 'edit_space', spaceId: 'gym', occupants: 12, occupantsBasis: { ...BASIS, reference: 'Owner letter 4', approval: { status: 'required' } } })
    expect(command && withUpgradePolicy(() => true, () => executeCommand(m, command)).ok).toBe(true)
  })

  const approved = { ...BASIS, reference: 'Letter 4', approval: { status: 'approved', by: 'Code official', date: '2026-03-02' } } as const

  it('requires a new reason and approval when the design count changes', () => {
    const { submit, dialog } = open(model(gym({ occupants: 12, occupantsBasis: approved })))
    fireEvent.change(dialog.getByLabelText('Design count'), { target: { value: '8' } })
    expect(dialog.getByText('Fewer people than the table needs approval.')).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(submit).not.toHaveBeenCalled()
    const justification = 'Eight fixed places'
    fireEvent.change(dialog.getByLabelText('Justification'), { target: { value: justification } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(submit).toHaveBeenCalledWith({
      type: 'edit_space', spaceId: 'gym', occupants: 8,
      occupantsBasis: { source: 'owner_count', justification, approval: { status: 'required' } },
    }, 'Set occupants')
  })

  it('keeps the reason and approval when only the count formatting changes', () => {
    const { submit, dialog } = open(model(gym({ occupants: 12, occupantsBasis: approved })))
    fireEvent.change(dialog.getByLabelText('Design count'), { target: { value: '012' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(submit).toHaveBeenCalledWith({ type: 'edit_space', spaceId: 'gym', occupants: 12, occupantsBasis: approved }, 'Set occupants')
  })

  it('goes back to the table count', () => {
    const { submit, dialog } = open(model(gym({ occupants: 12, occupantsBasis: BASIS })))
    fireEvent.click(dialog.getByRole('button', { name: 'Use the table count' }))
    expect(submit).toHaveBeenCalledWith({ type: 'edit_space', spaceId: 'gym', occupants: null }, 'Occupants from the use')
  })

  it('an approval the table outgrew says so, is kept when another field is saved, and is renewed by its new date', () => {
    const approval = { status: 'approved', by: 'Code official', date: '2026-03-02', tablePeople: 32 } as const
    const m = model(gym({ occupants: 12, occupantsBasis: { ...BASIS, approval } }))
    const { submit, dialog } = open(m)
    expect(dialog.getByTestId('occupancy-statement').textContent).toContain('Approved for a table count of 32 by Code official 2026-03-02; the table now gives 35. Needs approval again')
    expect(dialog.getByTestId('occupancy-approval-note').textContent).toBe("This approval was for a lower table count. Once the count is approved, enter the new approval's date.")
    const saved = () => {
      const command = submit.mock.calls.at(-1)?.[0]
      const r = command && withUpgradePolicy(() => true, () => executeCommand(m, command))
      if (!r?.ok) throw new Error('refused')
      return r.model.elements[GYM]
    }
    fireEvent.change(dialog.getByLabelText('Reference'), { target: { value: 'Owner letter 4' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(saved()).toMatchObject({ occupantsBasis: { reference: 'Owner letter 4', approval } })
    fireEvent.click(screen.getByTestId('spaces-occupancy'))
    const again = within(screen.getByTestId('occupancy-dialog'))
    fireEvent.change(again.getByLabelText('Date'), { target: { value: '2026-04-06' } })
    expect(again.queryByTestId('occupancy-approval-note')).toBeNull()
    fireEvent.click(again.getByRole('button', { name: 'Save' }))
    expect(saved()).toMatchObject({ occupants: 12, occupantsBasis: { approval: { ...approval, date: '2026-04-06', tablePeople: 35 } } })
  })

  it('a viewer can read it and not change it', () => {
    const { dialog } = open(model(gym({ occupants: 12, occupantsBasis: BASIS })), false)
    expect(dialog.getByLabelText<HTMLInputElement>('Design count').disabled).toBe(true)
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
  })

  it('refuses a count that is not whole people, and an approval with nobody named', () => {
    const draft = { people: '12', source: 'owner_count', justification: 'x', reference: '', approval: 'approved', by: '', date: '' } as const
    expect(occupancyCommand(GYM, draft)).toBe('Say who approved it.')
    expect(occupancyCommand(GYM, { ...draft, people: '1.5' })).toBe('The design count is a whole number of people.')
    expect(occupancyCommand(GYM, { ...draft, by: 'Code official', date: '2026-03-02' })).toMatchObject({ occupantsBasis: { approval: { status: 'approved', by: 'Code official', date: '2026-03-02' } } })
  })
})
