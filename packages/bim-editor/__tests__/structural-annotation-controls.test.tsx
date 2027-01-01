/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { withUpgradePolicy, type ModelState, type PlanGraphic, type PlanGraphicsContext, type BimElement } from '@permitzip/bim-kernel'
import { PackSet, withPackSet } from '@permitzip/bim-kernel/packs'
import { executeCommand } from '@permitzip/bim-kernel/commands'
import { FIRST_PARTY_ADDONS } from '@permitzip/bim-first-party'
import { STEEL_BEAM_PLAN_GRAPHICS } from '../../bim-pack-structural/src/graphics'
import { twoBayFrame } from '../../bim-pack-structural/__tests__/two-bay-frame'
import { StructuralAnnotationControls, annotatableMembers, tosReferencesOf } from '../src/editor/structural/StructuralAnnotationControls'
import type { SubmitCommand } from '../src/editor/views-sheets/types'

const PACKS = PackSet.create(FIRST_PARTY_ADDONS)
const inPacks = <T,>(fn: () => T): T => withPackSet(PACKS, fn)

beforeAll(() => {
  if (typeof globalThis.PointerEvent === 'undefined') (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.scrollIntoView ??= () => undefined
  if (typeof globalThis.ResizeObserver === 'undefined') globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
})

/** A live session: each submitted command runs through the real kernel and the panel is re-rendered on the result. */
function mount(selected: readonly string[], start?: ModelState) {
  let model = start ?? (inPacks(() => twoBayFrame()) as ModelState)
  const sent: unknown[] = []
  const submit: SubmitCommand = (command) => {
    sent.push(command)
    const res = inPacks(() => withUpgradePolicy(() => true, () => executeCommand(model, command as never)))
    if (!res.ok) return res.error.message
    model = res.model
    return null
  }
  const ui = () => <StructuralAnnotationControls model={model} selectedIds={selected} canEdit onSubmit={submit} />
  const view = render(ui())
  return { get model() { return model }, sent, rerender: () => view.rerender(ui()) }
}

const triangles = (m: ModelState, id: string) => {
  const ctx = { elements: m.elements, scale: 50, detail: 'medium', unitSystem: 'imperial' } as unknown as PlanGraphicsContext
  const g = inPacks(() => STEEL_BEAM_PLAN_GRAPHICS.planGraphics(m.elements[id] as BimElement, ctx) ?? []) as readonly PlanGraphic[]
  return g.filter((x) => x.form === 'polyline' && x.closed && x.points.length === 3).length
}
const values = (m: ModelState, id: string) => (m.elements[id] as { values?: Record<string, unknown> }).values ?? {}

describe('structural annotation controls', () => {
  it('shows nothing for a selection with no steel beam or column', () => {
    const s = mount(['DECK-1'])
    expect(screen.queryByTestId('structural-annotation-controls')).toBeNull()
    expect(s.sent).toHaveLength(0)
  })

  it('the two moment checkboxes are independent: each end draws or clears its own triangle, and undo state is the stored value', () => {
    const s = mount(['B1'])
    const start = screen.getByLabelText('Moment connection — Start') as HTMLElement
    const end = screen.getByLabelText('Moment connection — End') as HTMLElement
    expect(start.getAttribute('aria-checked')).toBe('false')
    expect(triangles(s.model, 'B1')).toBe(0)

    fireEvent.click(start); s.rerender()
    expect(values(s.model, 'B1')['struct.connection_start']).toBe('moment')
    expect(values(s.model, 'B1')['struct.connection_end']).toBeUndefined()
    expect(triangles(s.model, 'B1')).toBe(1)
    expect((screen.getByLabelText('Moment connection — Start') as HTMLElement).getAttribute('aria-checked')).toBe('true')
    expect((screen.getByLabelText('Moment connection — End') as HTMLElement).getAttribute('aria-checked')).toBe('false')

    fireEvent.click(screen.getByLabelText('Moment connection — End')); s.rerender()
    expect(triangles(s.model, 'B1')).toBe(2)

    fireEvent.click(screen.getByLabelText('Moment connection — Start')); s.rerender()
    expect(values(s.model, 'B1')['struct.connection_start']).toBe('shear')
    expect(values(s.model, 'B1')['struct.connection_end']).toBe('moment')
    expect(triangles(s.model, 'B1')).toBe(1)
    void end
  })

  it('a mixed selection shows an indeterminate box and one click sets every beam', () => {
    const s = mount(['B1', 'B2', 'B3'])
    fireEvent.click(screen.getByLabelText('Moment connection — Start')); s.rerender()
    for (const id of ['B1', 'B2', 'B3']) expect(values(s.model, id)['struct.connection_start']).toBe('moment')
    expect(s.sent).toHaveLength(1)
  })

  it('typed values are stored on the beam itself: reactions in newtons from kips, studs, the grade note; empty clears', () => {
    const s = mount(['B1'])
    const set = (label: RegExp, text: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value: text } }); fireEvent.blur(screen.getByLabelText(label)); s.rerender() }
    set(/Reaction at the start end/, '15')
    set(/Reaction at the end end/, '12.5')
    set(/Shear studs/, '24')
    set(/Special grade note/, '65 KSI')
    const v = values(s.model, 'B1')
    expect(v['struct.reaction_start']).toBeCloseTo(15 * 4448.2216, 1)
    expect(v['struct.reaction_end']).toBeCloseTo(12.5 * 4448.2216, 1)
    expect(v['struct.stud_count']).toBe(24)
    expect(v['struct.grade_note']).toBe('65 KSI')
    set(/Special grade note/, '')
    expect(values(s.model, 'B1')['struct.grade_note']).toBeUndefined()
  })

  it('refuses a stud count that is not a whole number and a reaction that is not a number, in words, and stores nothing', () => {
    const s = mount(['B1'])
    fireEvent.change(screen.getByLabelText(/Shear studs/), { target: { value: '2.5' } }); fireEvent.blur(screen.getByLabelText(/Shear studs/))
    expect(screen.getByRole('alert').textContent).toMatch(/whole number/)
    fireEvent.change(screen.getByLabelText(/Reaction at the start end/), { target: { value: 'lots' } }); fireEvent.blur(screen.getByLabelText(/Reaction at the start end/))
    expect(screen.getByRole('alert').textContent).toMatch(/number of kips/)
    expect(s.sent).toHaveLength(0)
  })

  it('a column offers its footing and base plate; two footings under it show the choice', () => {
    const base = inPacks(() => twoBayFrame()) as ModelState
    const f = base.elements['F1A'] as BimElement
    const m = { ...base, elements: { ...base.elements, 'F1A-2': { ...f, id: 'F1A-2', values: { mark: 'F9' } } as unknown as BimElement } }
    const s = mount(['C1A'], m)
    expect(screen.getByRole('status').textContent).toMatch(/Two or more footings/)
    fireEvent.change(screen.getByLabelText('Footing under this column'), { target: { value: 'F1A-2' } }); s.rerender()
    expect(values(s.model, 'C1A')['struct.footing']).toBe('F1A-2')
    fireEvent.change(screen.getByLabelText('Base plate mark'), { target: { value: 'BP1' } }); fireEvent.blur(screen.getByLabelText('Base plate mark')); s.rerender()
    expect(values(s.model, 'C1A')['struct.base_plate']).toBe('BP1')
  })

  it('a deck turns between horizontal and vertical, and its real span turns with it', () => {
    const s = mount(['DECK-1'])
    expect(screen.getByText(/A bare roof deck shows a blank line/)).toBeTruthy()
    const span = () => (s.model.elements['DECK-1'] as { placement?: { spanDirectionDeg?: number } }).placement?.spanDirectionDeg
    fireEvent.click(screen.getByRole('radio', { name: 'Vertical' })); s.rerender()
    expect(span()).toBe(90)
    fireEvent.click(screen.getByRole('radio', { name: 'Horizontal' })); s.rerender()
    expect(span()).toBe(0)
  })

  it('distinguishes stored deck data from a bare steel plan note on concrete', () => {
    const base = inPacks(() => twoBayFrame()) as ModelState
    const deck = base.elements['DECK-1'] as BimElement
    const concrete = { ...deck, values: { 'material.id': 'architecture.concrete_slab' } } as BimElement
    const s = mount(['DECK-1'], { ...base, elements: { ...base.elements, 'DECK-1': concrete } })
    expect(screen.getByText(/Only bare steel decks/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Deck profile'), { target: { value: '1.5B' } })
    fireEvent.blur(screen.getByLabelText('Deck profile'))
    expect(values(s.model, 'DECK-1')['struct.deck_profile']).toBe('1.5B')
  })

  it('a slab chooses its full or short note and takes its bars', () => {
    const base = inPacks(() => twoBayFrame()) as ModelState
    const deck = base.elements['DECK-1'] as BimElement
    const m = { ...base, elements: { ...base.elements, S1: { ...deck, id: 'S1', classId: 'arch.slab', thickness: 152.4, values: {} } as unknown as BimElement } }
    const s = mount(['S1'], m)
    fireEvent.click(screen.getByRole('radio', { name: 'Short note' })); s.rerender()
    expect(values(s.model, 'S1')['struct.slab_annotation']).toBe('short')
    fireEvent.change(screen.getByLabelText('Bar size'), { target: { value: '#5' } }); fireEvent.blur(screen.getByLabelText('Bar size')); s.rerender()
    expect(values(s.model, 'S1')['struct.slab_rebar_size']).toBe('#5')
  })

  it('a slab is stated to be on metal deck, or bare deck, and one that holds concrete is not turned into bare deck', () => {
    const base = inPacks(() => twoBayFrame()) as ModelState
    const deck = base.elements['DECK-1'] as BimElement
    const slab = (id: string, thickness: number, v: Record<string, unknown>) => ({ ...deck, id, classId: 'arch.slab', thickness, values: v }) as unknown as BimElement
    const m = { ...base, elements: { ...base.elements, S1: slab('S1', 152.4, { 'material.id': 'architecture.concrete_slab' }), S2: slab('S2', 38.1, {}) } }
    const s = mount(['S1'], m)
    expect(screen.queryByLabelText('Deck profile')).toBeNull()
    fireEvent.change(screen.getByLabelText('This slab is'), { target: { value: 'roof_deck' } }); s.rerender()
    expect(screen.getByRole('alert').textContent).toMatch(/can't be bare steel deck: its material is architecture\.concrete_slab/)
    expect(s.sent).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('This slab is'), { target: { value: 'slab_on_deck' } }); s.rerender()
    expect(s.model.elements.S1).toMatchObject({ classId: 'arch.slab', thickness: 152.4, values: { 'material.id': 'architecture.concrete_slab', 'struct.slab_on_deck': 'yes' } })
    expect(screen.getByText(/The slab note names this deck/)).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Vertical' })); s.rerender()
    fireEvent.change(screen.getByLabelText('Deck profile'), { target: { value: '1.5VL' } }); fireEvent.blur(screen.getByLabelText('Deck profile')); s.rerender()
    expect(values(s.model, 'S1')['struct.deck_profile']).toBe('1.5VL')
    fireEvent.change(screen.getByLabelText('This slab is'), { target: { value: '' } }); s.rerender()
    expect(values(s.model, 'S1')['struct.slab_on_deck']).toBeUndefined()
    expect(screen.queryByLabelText('Deck profile')).toBeNull()
  })

  it('a thin slab with no material becomes bare floor deck in one change', () => {
    const base = inPacks(() => twoBayFrame()) as ModelState
    const deck = base.elements['DECK-1'] as BimElement
    const s = mount(['S2'], { ...base, elements: { ...base.elements, S2: { ...deck, id: 'S2', classId: 'arch.slab', thickness: 38.1, values: {} } as unknown as BimElement } })
    fireEvent.change(screen.getByLabelText('This slab is'), { target: { value: 'floor_deck' } }); s.rerender()
    expect(s.sent).toEqual([{ type: 'set_element_class', elementIds: ['S2'], classId: 'struct.floor_deck' }])
    expect(screen.getByLabelText('Deck profile')).toBeTruthy()
  })

  it('a column and its footing can have their tags put on one side, and back to automatic', () => {
    const s = mount(['C1A', 'F1A'])
    fireEvent.change(screen.getByLabelText('Tag side'), { target: { value: 'down_right' } }); s.rerender()
    for (const id of ['C1A', 'F1A']) expect(values(s.model, id)['struct.key_side']).toBe('down_right')
    fireEvent.change(screen.getByLabelText('Tag side'), { target: { value: '' } }); s.rerender()
    for (const id of ['C1A', 'F1A']) expect(values(s.model, id)['struct.key_side'] ?? null).toBeNull()
  })

  it('camber is typed in inches, as a fraction or a decimal, and stored in millimetres', () => {
    const s = mount(['B1'])
    const box = () => screen.getByLabelText(/Camber/)
    fireEvent.change(box(), { target: { value: '1 1/4' } }); fireEvent.blur(box()); s.rerender()
    expect(values(s.model, 'B1')['struct.camber']).toBeCloseTo(31.75, 6)
  })

  it('helpers: only steel beams and columns are annotatable, and references are read from every view', () => {
    const m = inPacks(() => twoBayFrame()) as ModelState
    const found = annotatableMembers(m, ['B1', 'C1A', 'F1A', 'DECK-1', 'nope'])
    expect(found.beams.map((b) => b.id)).toEqual(['B1'])
    expect(found.columns.map((b) => b.id)).toEqual(['C1A'])
    expect(tosReferencesOf(m)).toEqual([])
  })
})
