/**
 * @jest-environment jsdom
 *
 * A wall's recesses in Properties: each one is listed with what is wrong with it, and can be changed or removed there.
 */
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import * as kernel from '@permitzip/bim-kernel'
import type { Command, Wall, WallCut, WallRecess } from '@permitzip/bim-kernel'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { element, twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { ArchitectureProperties } from '../src/editor/architecture/ArchitectureProperties'

const IN = 25.4, FT = 304.8
/** As the model stores a length. */
const mm = (v: number) => Math.round(v * 1000) / 1000
const CABINET: WallRecess = { id: 'cabinet', kind: 'recess', face: 'left', fromMm: 8 * FT, toMm: 10 * FT, bottomMm: mm(3 * FT), topMm: mm(5.5 * FT), depthMm: 5.5 * IN }
const SHELVES: WallRecess = { id: 'shelves', kind: 'recess', face: 'right', toMm: 4 * FT, bottomMm: 0, topMm: mm(7 * FT), depthMm: 2 * IN }

/** A 20 ft wall `w` and a plain wall `other`, in Properties, with edits that land as they do in the app. */
function open(cuts: unknown, units: 'imperial' | 'metric' = 'imperial') {
  installFirstPartyAddOns()
  const m = twoLevels('wall-recess-properties')
  for (const [id, y] of [['w', 0], ['other', 9000]] as const) {
    m.ok({ type: 'create_element', kind: 'wall', elementId: id, levelId: 'L1', size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: 'line', start: { x: 0, y }, end: { x: 20 * FT, y } } })
  }
  const store = (id: string, list: unknown) => {
    const { cuts: _was, ...wall } = element(m.head, id) as Wall
    m.head = { ...m.head, elements: { ...m.head.elements, [id]: { ...wall, ...(list === undefined ? {} : { cuts: list as readonly WallCut[] }) } } }
  }
  store('w', cuts)
  if (units === 'metric') m.ok({ type: 'set_model_unit_system', unitSystem: 'metric', expected: 'imperial' })
  const sent: Command[] = []
  const notify = jest.fn()
  let ids: readonly string[] = ['w']
  let blocked: string | null = null
  let refusal: string | null = null
  const ui = () => (
    <ArchitectureProperties model={m.head} selectedIds={ids} editBlocked={blocked} notify={notify} submit={(command) => {
      sent.push(command)
      if (refusal !== null) return refusal
      const res = kernel.withUpgradePolicy(() => true, () => kernel.executeCommand(m.head, command))
      if (!res.ok) return res.error.message
      m.head = res.model
      return null
    }} />
  )
  const view = render(ui())
  const draw = () => view.rerender(ui())
  return {
    m, sent, notify, store, draw,
    select: (...next: string[]) => { ids = next; draw() },
    block: (why: string | null) => { blocked = why; draw() },
    /** Every edit is refused with this, as by a server that knows more. Null: no longer. */
    refuse: (why: string | null) => { refusal = why },
    /** An edit made elsewhere, by a script or someone else. */
    elsewhere: (command: object) => { m.ok({ ...command } as Parameters<typeof m.ok>[0]); draw() },
    stored: (id = 'w') => (element(m.head, id) as Wall).cuts,
  }
}
const field = () => screen.getByTestId('architecture-wall-recesses')
const row = (id: string) => within(field()).getByRole('group', { name: `Recess ${id}` })
const button = (name: string) => screen.getByRole('button', { name })
/** A box of the form: the wall has a Top of its own beside it. */
const box = (name: string) => within(screen.getByTestId('architecture-wall-recess-form')).getByLabelText<HTMLInputElement>(name)
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } })
const form = () => screen.queryByTestId('architecture-wall-recess-form')
const edit = (id: string) => { act(() => button(`Edit recess ${id}`).focus()); fireEvent.click(button(`Edit recess ${id}`)) }
/** The Face list, opened and picked from as a person does with the keyboard. */
const pickFace = (name: 'Left' | 'Right') => {
  fireEvent.keyDown(box('Face'), { key: 'ArrowDown' })
  const option = screen.getByRole('option', { name })
  act(() => option.focus())
  fireEvent.keyDown(option, { key: 'Enter' })
}

beforeAll(() => {
  // Radix's list asks for these, which jsdom lacks.
  Object.assign(Element.prototype, { scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {} })
})
beforeEach(() => void jest.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => jest.restoreAllMocks())

describe('the list', () => {
  it('shows nothing on a wall without recesses', () => {
    open(undefined)
    expect(screen.queryByTestId('architecture-wall-recesses')).toBeNull()
  })

  it('says each one\'s face, depth and place in feet and inches, and which end it runs to', () => {
    open([CABINET, SHELVES])
    expect(row('cabinet')).toHaveTextContent(`Left face, 0'-5 1/2" deep8'-0" to 10'-0" along the wall, 3'-0" to 5'-6" above its foot`)
    expect(row('shelves')).toHaveTextContent(`Right face, 0'-2" deepWall's start to 4'-0" along the wall`)
  })

  it('says them in millimetres in a metric model', () => {
    open([{ ...CABINET, fromMm: 2400, toMm: 3000, bottomMm: 900, topMm: 1700, depthMm: 140 }], 'metric')
    expect(row('cabinet').textContent?.replace(/\u00a0/g, ' ')).toContain('Left face, 140 mm deep2 400 mm to 3 000 mm along the wall, 900 mm to 1 700 mm above its foot')
  })

  it('says under each one what is wrong with it, and names an overlap on both', () => {
    open([CABINET, { ...CABINET, id: 'deep', fromMm: 0, toMm: 600, depthMm: 199 }, { ...CABINET, id: 'over', fromMm: 9 * FT, toMm: 12 * FT }])
    expect(within(row('deep')).getByRole('alert')).toHaveTextContent("Recess deep isn't cut, because it would leave almost no wall behind it.")
    expect(within(row('cabinet')).getByRole('alert')).toHaveTextContent('Recess cabinet overlaps recess over on the same face.')
    expect(within(row('over')).getByRole('alert')).toHaveTextContent('Recess over overlaps recess cabinet on the same face.')
  })
})

describe('changing one', () => {
  it('sends the whole form as one edit', () => {
    const p = open([CABINET, SHELVES])
    edit('cabinet')
    pickFace('Right')
    type('Start', '12')
    type('End', '14 ft 6 in')
    type('Depth', '4"')
    fireEvent.click(button('Apply'))
    p.draw()
    expect(p.sent).toHaveLength(1)
    expect(p.stored()).toEqual([{ ...CABINET, face: 'right', fromMm: mm(12 * FT), toMm: mm(14.5 * FT), depthMm: 4 * IN }, SHELVES])
    expect(form()).toBeNull()
    // Its own edit is no one else's change.
    expect(field()).not.toHaveTextContent('while you were editing')
  })

  it('sends a change of face alone', () => {
    const p = open([CABINET])
    edit('cabinet')
    pickFace('Right')
    fireEvent.click(button('Apply'))
    expect(p.stored()).toEqual([{ ...CABINET, face: 'right' }])
  })

  it('reads metres and millimetres in a metric model', () => {
    const p = open([CABINET], 'metric')
    edit('cabinet')
    type('Start', '1200')
    type('End', '1.8 m')
    fireEvent.click(button('Apply'))
    expect(p.stored()).toEqual([{ ...CABINET, fromMm: 1200, toMm: 1800 }])
  })

  it('keeps the exact stored length of a box nobody changed, and an end left open', () => {
    const odd = { ...SHELVES, toMm: 1234.567, topMm: 2001.234, depthMm: 51.111 }
    const p = open([odd])
    edit('shelves')
    expect(box('Start')).toHaveValue('')
    expect(box('Start')).toHaveAttribute('placeholder', "Wall's start")
    type('Bottom', '1')
    fireEvent.click(button('Apply'))
    expect(p.stored()).toEqual([{ ...odd, bottomMm: FT }])
    expect(p.stored()?.[0]).not.toHaveProperty('fromMm')
  })

  it('closes an open end when a length is typed, and opens it again when the box is cleared', () => {
    const p = open([SHELVES])
    edit('shelves')
    type('Start', '1')
    fireEvent.click(button('Apply'))
    p.draw()
    expect(p.stored()).toEqual([{ ...SHELVES, fromMm: FT }])
    edit('shelves')
    type('Start', ' ')
    type('End', '')
    fireEvent.click(button('Apply'))
    expect(p.stored()).toEqual([{ id: 'shelves', kind: 'recess', face: 'right', bottomMm: 0, topMm: mm(7 * FT), depthMm: 2 * IN }])
  })

  it('sends nothing when nothing changed, or on Cancel', () => {
    const p = open([CABINET])
    edit('cabinet')
    fireEvent.click(button('Apply'))
    expect(form()).toBeNull()
    edit('cabinet')
    type('Depth', '4"')
    fireEvent.click(button('Cancel'))
    expect(form()).toBeNull()
    expect(p.sent).toEqual([])
    edit('cabinet')
    expect(box('Depth')).toHaveValue(`0'-5 1/2"`)
  })

  it('points at a box that doesn\'t read, and keeps what was typed when the model refuses', () => {
    const p = open([CABINET, SHELVES])
    edit('cabinet')
    type('Top', '')
    fireEvent.click(button('Apply'))
    expect(field()).toHaveTextContent('Top: a length is needed.')
    type('Top', 'tall')
    fireEvent.click(button('Apply'))
    expect(field()).toHaveTextContent(`Top: "tall" doesn't read as a length. Type feet and inches`)
    expect(box('Top')).toBeInvalid()
    expect(box('Top')).toHaveAccessibleDescription(/^Top: "tall" doesn't read as a length/)
    expect(box('Start')).toBeValid()
    expect(box('Start')).not.toHaveAccessibleDescription(/doesn't read/)
    expect(p.sent).toEqual([])
    type('Top', '30')
    fireEvent.click(button('Apply'))
    expect(field()).toHaveTextContent(/would run past the edge of the wall/)
    // Under the form, not under the recesses after it.
    expect(row('cabinet')).toHaveTextContent(/would run past the edge of the wall/)
    expect(p.notify).toHaveBeenCalledWith(expect.stringMatching(/past the edge/), 'error')
    expect(box('Top')).toHaveValue('30')
    expect(p.stored()).toEqual([CABINET, SHELVES])
  })
})

describe('removing one', () => {
  it('takes out only that one, and the list goes with the last', () => {
    const p = open([CABINET, SHELVES])
    fireEvent.click(button('Remove recess cabinet'))
    p.draw()
    expect(p.sent).toEqual([{ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: null }])
    expect(p.stored()).toEqual([SHELVES])
    fireEvent.click(button('Remove recess shelves'))
    p.draw()
    expect(p.stored()).toBeUndefined()
    expect(screen.queryByTestId('architecture-wall-recesses')).toBeNull()
  })

  it('says why when the model refuses, until the next edit goes through', () => {
    const p = open([CABINET, SHELVES])
    p.refuse('The model is busy.')
    fireEvent.click(button('Remove recess cabinet'))
    expect(within(field()).getByRole('alert')).toHaveTextContent('The model is busy.')
    expect(p.notify).toHaveBeenCalledWith('The model is busy.', 'error')
    expect(p.stored()).toEqual([CABINET, SHELVES])
    p.refuse(null)
    fireEvent.click(button('Remove recess shelves'))
    p.draw()
    expect(p.stored()).toEqual([CABINET])
    expect(field()).not.toHaveTextContent('The model is busy.')
  })

  it('waits while a form is open, on every row', () => {
    open([CABINET, SHELVES])
    edit('cabinet')
    expect(button('Remove recess shelves')).toBeDisabled()
    expect(button('Edit recess shelves')).toBeDisabled()
    fireEvent.click(button('Cancel'))
    expect(button('Remove recess shelves')).toBeEnabled()
  })
})

describe('while the form is open', () => {
  const typed = (p: ReturnType<typeof open>) => { edit('cabinet'); type('Depth', '4"'); return p }

  it('keeps what was typed through an edit to the rest of the wall or to another recess', () => {
    const p = typed(open([CABINET, SHELVES]))
    p.elsewhere({ type: 'set_element_thickness', elementIds: ['w'], thicknessMm: 250 })
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'shelves', cut: null })
    // The same recess read again from the server is a new object with the same values.
    p.store('w', structuredClone(p.stored()))
    p.draw()
    expect(box('Depth')).toHaveValue('4"')
    fireEvent.click(button('Apply'))
    expect(p.stored()).toEqual([{ ...CABINET, depthMm: 4 * IN }])
    expect((element(p.m.head, 'w') as Wall).thickness).toBe(250)
  })

  it('leaves the cursor in its box when a recess above it is removed, and takes it from nowhere else later', () => {
    const p = open([CABINET, SHELVES])
    edit('shelves')
    act(() => box('Depth').focus())
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: null })
    expect(box('Depth')).toHaveFocus()
    fireEvent.click(button('Cancel'))
    expect(button('Edit recess shelves')).toHaveFocus()
    act(() => button('Remove recess shelves').focus())
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'shelves', cut: null })
    expect(screen.queryByTestId('architecture-wall-recesses')).toBeNull()
    const { id: _id, ...back } = SHELVES
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'shelves', cut: back })
    expect(button('Edit recess shelves')).not.toHaveFocus()
  })

  it('keeps reading typed lengths in the units they were shown in', () => {
    const p = typed(open([CABINET]))
    p.elsewhere({ type: 'set_model_unit_system', unitSystem: 'metric', expected: 'imperial' })
    type('Start', '7')
    fireEvent.click(button('Apply'))
    expect(p.stored()).toEqual([{ ...CABINET, fromMm: mm(7 * FT), depthMm: 4 * IN }])
  })

  it.each([
    ['changed', { ...CABINET, topMm: mm(6 * FT) }],
    ['changed', { ...CABINET, face: 'right' as const }],
    ['removed', null],
  ])('closes and says so when that recess was %s elsewhere', (word, next) => {
    const p = typed(open([CABINET]))
    const { id: _id, ...cut } = next ?? CABINET
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: next && cut })
    expect(form()).toBeNull()
    expect(field()).toHaveTextContent(`Recess cabinet was ${word} while you were editing it, so the form closed. What you typed wasn't saved.`)
    if (next) expect(row('cabinet')).toHaveTextContent('while you were editing it')
    expect(p.sent).toEqual([])
    expect(p.stored()).toEqual(next ? [next] : undefined)
  })

  it.each<[string, unknown[]]>([
    ['another recess with its name turns up', [CABINET, { ...CABINET, topMm: mm(6 * FT) }]],
    ['it is now a cut this version doesn\'t know', [{ ...CABINET, kind: 'groove' }]],
  ])('closes and says so when %s', (_what, cuts) => {
    const p = typed(open([CABINET]))
    p.store('w', cuts)
    p.draw()
    expect(form()).toBeNull()
    expect(field()).toHaveTextContent('Recess cabinet was changed while you were editing it')
  })

  it('closes when the wall\'s start moves, which moves the recess along it', () => {
    const p = typed(open([CABINET]))
    p.elsewhere({ type: 'move_line_end', elementId: 'w', end: 'start', to: { x: -FT, y: 0 } })
    expect(p.stored()).toMatchObject([{ fromMm: mm(9 * FT), toMm: mm(11 * FT) }])
    expect(form()).toBeNull()
  })

  it('drops the word that it closed when Edit opens again, or when a removed recess is back', () => {
    const p = typed(open([CABINET, SHELVES]))
    const { id: _id, ...cut } = CABINET
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: { ...cut, depthMm: 100 } })
    expect(field()).toHaveTextContent('while you were editing it')
    edit('cabinet')
    expect(field()).not.toHaveTextContent('while you were editing it')
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: null })
    expect(field()).toHaveTextContent('Recess cabinet was removed while you were editing it')
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut })
    expect(row('cabinet')).toBeInTheDocument()
    expect(field()).not.toHaveTextContent('while you were editing it')
  })

  it.each(['in a box', 'in the open Face list', 'elsewhere'])('leaves the keyboard in the list if it was in the form when that closed by itself: %s', (where) => {
    const p = typed(open([CABINET, SHELVES]))
    if (where === 'in a box') act(() => box('Depth').focus())
    else if (where === 'elsewhere') act(() => (document.activeElement as HTMLElement).blur())
    else {
      fireEvent.keyDown(box('Face'), { key: 'ArrowDown' })
      act(() => screen.getByRole('option', { name: 'Right' }).focus())
    }
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: null })
    if (where === 'elsewhere') expect(document.body).toHaveFocus()
    else expect(field()).toHaveFocus()
  })

  it('does so the second time a form closes by itself too, still on Face', () => {
    const p = open([CABINET])
    const { id: _id, ...cut } = CABINET
    for (const depthMm of [100, 90]) {
      edit('cabinet')
      expect(box('Face')).toHaveFocus()
      p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: { ...cut, depthMm } })
      expect(form()).toBeNull()
      expect(field()).toHaveFocus()
    }
  })

  it('does so while the person is in another window, which blurs the box without leaving it', () => {
    const p = typed(open([CABINET, SHELVES]))
    act(() => box('Depth').focus())
    fireEvent.blur(box('Depth'))
    expect(box('Depth')).toHaveFocus()
    p.elsewhere({ type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: null })
    expect(field()).toHaveFocus()
  })

  it('goes with the wall', () => {
    const p = typed(open([CABINET]))
    p.elsewhere({ type: 'delete_elements', ids: ['w'], policy: 'cascade' })
    expect(form()).toBeNull()
  })

  it('never applies to another wall, though it has a recess just like it, nor to several', () => {
    const p = open([CABINET])
    p.store('other', [CABINET])
    typed(p)
    p.select('other')
    expect(form()).toBeNull()
    expect(row('cabinet')).toHaveTextContent(`0'-5 1/2" deep`)
    p.select('w', 'other')
    expect(screen.queryByTestId('architecture-wall-recesses')).toBeNull()
    p.select('w')
    expect(form()).toBeNull()
    expect(p.sent).toEqual([])
  })

  it('can\'t be applied once editing is blocked, and works again after', () => {
    const p = typed(open([CABINET]))
    p.block('Reconnecting')
    expect(button('Apply')).toBeDisabled()
    fireEvent.keyDown(box('Depth'), { key: 'Enter' })
    expect(p.sent).toEqual([])
    p.block(null)
    fireEvent.click(button('Apply'))
    expect(p.stored()).toEqual([{ ...CABINET, depthMm: 4 * IN }])
  })
})

describe('a wall that takes no edits', () => {
  const locked = (why: RegExp) => {
    expect(row('cabinet')).toHaveTextContent('Left face')
    expect(button('Edit recess cabinet')).toBeDisabled()
    expect(button('Remove recess cabinet')).toBeDisabled()
    expect(field()).toHaveTextContent(why)
  }
  it('is only read by someone who can only view', () => {
    open([CABINET]).block('You can view this model but not edit it')
    locked(/You can view this model but not edit it/)
  })
  it.each<[string, object, RegExp]>([
    ['itself', { type: 'lock_elements', elementIds: ['w'], state: 'existing', reason: 'survey' }, /locked as existing conditions \(survey\)/],
    ['from the locks bar', { type: 'set_element_locks', ids: ['w'], locked: true }, /is locked, so it can't be changed/],
    ['by its category', { type: 'lock_category', category: 'walls', locked: true }, /locked category/],
  ])('is only read when it is locked %s, and the model would refuse it too', (_how, lock, why) => {
    const p = open([CABINET])
    p.elsewhere(lock)
    locked(why)
    expect(kernel.withUpgradePolicy(() => true, () => kernel.executeCommand(p.m.head, { type: 'set_wall_cut', wallId: 'w', cutId: 'cabinet', cut: null }))).toMatchObject({ ok: false, error: { code: 'locked' } })
  })
})

describe('damaged data', () => {
  it('names two by one name and lets neither be changed, but still the one beside them', () => {
    open([CABINET, { ...CABINET, depthMm: 199 }, SHELVES])
    expect(within(field()).getAllByRole('group', { name: 'Recess cabinet' })).toHaveLength(2)
    expect(field()).toHaveTextContent('Another recess has the same name, so neither can be changed here.')
    expect(field()).toHaveTextContent("Recess cabinet isn't cut")
    expect(screen.queryByRole('button', { name: /recess cabinet/ })).toBeNull()
    expect(button('Edit recess shelves')).toBeEnabled()
  })

  it('offers no form for one that can\'t be read, but removes just that one', () => {
    const p = open([{ ...CABINET, depthMm: 'x' }, SHELVES])
    expect(row('cabinet')).toHaveTextContent("Recess cabinet isn't cut, because it can't be read.")
    expect(row('cabinet')).not.toHaveTextContent('NaN')
    expect(screen.queryByRole('button', { name: 'Edit recess cabinet' })).toBeNull()
    fireEvent.click(button('Remove recess cabinet'))
    expect(p.stored()).toEqual([SHELVES])
  })

  it('names entries without a name, a kind of cut it doesn\'t know and a name no edit takes, and touches none of them', () => {
    open([null, { ...CABINET, id: { a: 1 } }, { id: 'slot', kind: 'groove' }, { ...CABINET, id: 'north cabinet' }])
    expect(field()).toHaveTextContent("One of them isn't cut, because it can't be read.")
    expect(row('slot')).toHaveTextContent("this version doesn't know that kind of cut")
    expect(row('north cabinet')).toHaveTextContent("Its name has characters an edit can't use")
    expect(within(field()).queryByRole('button')).toBeNull()
  })

  it('offers edits only for names the command accepts, including the length boundary', () => {
    const id = 'A.-_' + '1'.repeat(36)
    open([{ ...CABINET, id }, { ...SHELVES, id: id + 'x' }])
    for (const cutId of [id, id + 'x']) {
      const canRemove = kernel.commandSchema.safeParse({ type: 'set_wall_cut', wallId: 'w', cutId, cut: null }).success
      expect(!!within(row(cutId)).queryByRole('button', { name: 'Remove recess ' + cutId })).toBe(canRemove)
    }
  })

  it('counts the problems it doesn\'t list', () => {
    open(Array.from({ length: 8 }, () => null))
    expect(field()).toHaveTextContent('And 2 more problems. Run the model checks to see them all.')
  })

  it.each([['a word', 'cuts'], ['a record', { a: 1 }]])('survives %s in place of the list', (_what, cuts) => {
    open(cuts)
    expect(field()).toHaveTextContent("One of them isn't cut, because it can't be read.")
  })

  it('lists no more than a wall can have, and counts the rest', () => {
    open(Array.from({ length: kernel.WALL_CUTS_MAX + 3 }, (_, i) => ({ ...CABINET, id: `r${i}` })))
    expect(within(field()).getAllByTestId('architecture-wall-recess')).toHaveLength(kernel.WALL_CUTS_MAX)
    expect(field()).toHaveTextContent('And 3 more.')
  })
})

describe('from the keyboard', () => {
  it('starts in the form, applies on Enter, and goes back to Edit', () => {
    const p = open([CABINET])
    edit('cabinet')
    expect(box('Face')).toHaveFocus()
    type('Depth', '4"')
    fireEvent.keyDown(box('Depth'), { key: 'Enter' })
    p.draw()
    expect(p.stored()).toEqual([{ ...CABINET, depthMm: 4 * IN }])
    expect(button('Edit recess cabinet')).toHaveFocus()
  })

  it('leaves on Esc without clearing the selection or sending anything', () => {
    const clearSelection = jest.fn()
    window.addEventListener('keydown', clearSelection)
    const p = open([CABINET])
    edit('cabinet')
    type('Depth', '4"')
    fireEvent.keyDown(box('Depth'), { key: 'Escape' })
    window.removeEventListener('keydown', clearSelection)
    expect(form()).toBeNull()
    expect(clearSelection).not.toHaveBeenCalled()
    expect(p.sent).toEqual([])
    expect(button('Edit recess cabinet')).toHaveFocus()
  })

  it('only closes the Face list on the first Esc', () => {
    open([CABINET])
    edit('cabinet')
    fireEvent.keyDown(box('Face'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(form()).not.toBeNull()
  })

  it('stays in the list after Remove, and every control has a name', () => {
    const p = open([CABINET, SHELVES])
    fireEvent.click(button('Remove recess cabinet'))
    p.draw()
    expect(field()).toHaveFocus()
    edit('shelves')
    for (const control of field().querySelectorAll('button, input')) expect(control).toHaveAccessibleName()
    expect(within(field()).getAllByRole('textbox').map((el) => (el as HTMLInputElement).labels?.[0]?.textContent)).toEqual(['Start', 'End', 'Bottom', 'Top', 'Depth'])
  })
})
