// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { startTransition, useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { asRevision, formRoute, type FormRoute, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { applyCommand as apply } from '../../bim-first-party/__tests__/fp-fixture'
import { formOf, marked, metric, wetMain } from '../../bim-first-party/__tests__/fp-route-fixture'
import { FormScheduleViewer } from '../src/editor/schedules/FormScheduleViewer'
import { layoutRoute, placeLabels, shortNames, VIEW } from '../src/editor/schedules/form-route-layout'
import { RoutePinProvider } from '../src/editor/schedules/pinned-routes'
import { TooltipProvider } from '../src/ui/tooltip'

const OUTLETS = 'fp_balanced_study'
const base = wetMain(30, 9000, [{ at: 3000, side: 2000 }, { at: 6000, drop: 800 }])
const tied = wetMain(0, 6000, [{ at: 3000, side: 3000 }])
/** The same model with a rougher pipe: other pressures, one revision on. */
const rougher = apply(base, { type: 'set_system_design', systemId: 's', design: { pipe: { hazenC: 100, frictionMethod: 'hazen_williams' } } })

function routed(model: ModelState): FormRoute {
  const out = formRoute(model, formOf(OUTLETS))
  if ('refused' in out) throw Error(out.refused)
  return out.route
}
const entry = (model: ModelState) => routed(model).marks.find((m) => m.kind === 'entry')!.note

const show = jest.fn()
function editor(model: ModelState, kind = OUTLETS, viewId = 'view') {
  const form = formOf(kind)
  const view = { id: viewId, kind: 'view', viewType: 'schedule', name: 'Live form', props: { formSchedule: form } } as unknown as ViewElement
  return <TooltipProvider>
    <FormScheduleViewer model={model} view={view} form={form} submit={jest.fn()} editBlocked={null} onShowInModel={show} />
  </TooltipProvider>
}
const live = () => screen.getByTestId('form-route-live')
const pinned = () => screen.getByTestId('form-route-pinned')
const press = (within_: HTMLElement, name: RegExp) => fireEvent.click(within(within_).getByRole('button', { name }))
const pin = () => press(live(), /^Pin/)

describe('the drawing', () => {
  it.each([0, 37, 90, 211])('fits the view with labels that never cross a pipe or each other, turned %i degrees', (deg) => {
    const route = routed(wetMain(deg, 12000, [{ at: 1500, side: 2500 }, { at: 3000, side: -2500 }, { at: 4500, side: 2500 }, { at: 6000, side: -2500 }, { at: 7500, drop: 900 }]))
    const drawn = layoutRoute(route, { profile: false, to: null })!
    expect(drawn.edges).toHaveLength(route.sections.length)
    for (const e of drawn.edges) for (const p of [e.a, e.b]) {
      expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(VIEW.width)
      expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(drawn.height)
    }
    const labels = placeLabels(drawn, 'flow')
    expect(labels.length).toBeGreaterThan(route.sections.length)
    labels.forEach((l, i) => {
      expect(l.x - l.w / 2).toBeGreaterThanOrEqual(0); expect(l.x + l.w / 2).toBeLessThanOrEqual(VIEW.width)
      for (const other of labels.slice(i + 1)) expect(Math.abs(l.x - other.x) >= (l.w + other.w) / 2 || Math.abs(l.y - other.y) >= l.h).toBe(true)
      for (const e of drawn.edges) for (let t = 0; t <= 1; t += 0.01) {
        const x = e.a.x + (e.b.x - e.a.x) * t, y = e.a.y + (e.b.y - e.a.y) * t
        expect(Math.abs(x - l.x) < l.w / 2 - 1 && Math.abs(y - l.y) < l.h / 2 - 1).toBe(false)
      }
    })
  })

  it('shows a vertical run as a riser in plan and as a drop in profile', () => {
    const route = routed(base)
    const plan = layoutRoute(route, { profile: false, to: null })!
    expect(plan.edges.filter((e) => e.vertical).map((e) => e.section.id)).toEqual([expect.stringMatching(/^arm2/)])
    const profile = layoutRoute(route, { profile: true, to: 'H2' })!
    const last = profile.edges.at(-1)!
    expect(last.vertical).toBe(false)
    expect(last.b.y).toBeGreaterThan(last.a.y)
    expect(profile.edges.map((e) => e.section.id)).toEqual(['main-s1', 'main-s1', last.section.id])
    expect(profile.distanceMm).toBeCloseTo(6800, 2)
    render(editor(base))
    expect(within(live()).getByRole('button', { name: /^arm2.*vertical/ })).toBeInTheDocument()
  })

  it('profiles the path to the outlet a person picks', () => {
    render(editor(base))
    fireEvent.click(within(live()).getByRole('button', { name: /^Outlet H1/ }))
    fireEvent.click(within(live()).getByRole('radio', { name: 'Profile' }))
    expect(live()).toHaveTextContent(/Entry to H1/)
    expect(within(live()).queryByRole('button', { name: /^Outlet H2/ })).toBeNull()
  })

  it('says in words which outlets govern, and that they tie', () => {
    const ui = render(editor(tied))
    expect(live()).toHaveTextContent(/Governing outlets: H0 and H1 \(tied\)/)
    expect(within(live()).getAllByRole('button', { name: /^Outlet .*governs/ })).toHaveLength(2)
    ui.rerender(editor(base))
    expect(live()).toHaveTextContent(/Governing outlet: H\d\b/)
    expect(live()).not.toHaveTextContent(/tied/)
  })

  it('names outlets that share a mark by the id the schedule prints', () => {
    render(editor(marked(tied, 'SP-1', ['H0', 'H1'])))
    expect(live()).toHaveTextContent(/Governing outlets: H0 and H1 \(tied\)/)
    for (const id of ['H0', 'H1']) expect(within(live()).getByRole('button', { name: new RegExp(`^Outlet ${id}, mark SP-1, `) })).toBeInTheDocument()
    fireEvent.click(within(live()).getByRole('button', { name: /^Outlet H1/ }))
    fireEvent.click(within(live()).getByRole('radio', { name: 'Profile' }))
    expect(live()).toHaveTextContent(/Entry to H1:/)
    expect(within(live()).getByRole('group', { name: /from the entry to H1$/ })).toBeInTheDocument()
  })

  it('keeps both ends of a long name on the drawing, so two like ones differ', () => {
    const route = routed(tied)
    const long = { ...route, marks: route.marks.map((m) => (m.kind === 'outlet' ? { ...m, label: `outlet-on-the-main-${m.id}` } : m)) }
    const names = placeLabels(layoutRoute(long, { profile: false, to: null })!, 'flow').filter((l) => l.key.startsWith('mark') && l.text.startsWith('outlet')).map((l) => l.text)
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
    for (const name of names) expect(name).toMatch(/^outlet.*….*H[01]$/)
  })

  it.each([
    ['one letter in the middle', 'L01-zone-A-head-001', 'L01-zone-B-head-001'],
    ['a letter deep in the middle', 'building-1-level-01-zone-A-riser-3-head-001', 'building-1-level-01-zone-B-riser-3-head-001'],
    ['only its length', 'a'.repeat(20), 'a'.repeat(21)],
    ['a short name that looks shortened', 'L01-zone-A-head-001', 'L01-zone-…ad-001'],
  ])('draws two outlets apart when their names differ in %s', (_, one, two) => {
    const route = routed(tied)
    const long = { ...route, marks: route.marks.map((m) => (m.kind === 'outlet' ? { ...m, label: m.id === 'H0' ? one : two } : m)) }
    const outlets = new Set(route.marks.flatMap((m) => (m.kind === 'outlet' ? [m.id] : [])))
    const names = placeLabels(layoutRoute(long, { profile: false, to: null })!, 'flow').filter((l) => l.key.startsWith('mark') && outlets.has(l.id)).map((l) => l.text)
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
  })

  it('shortens every name in a drawing to its own text, and leaves short ones alone', () => {
    const heads = ['A', 'B', 'C'].flatMap((zone) => ['001', '002', '101'].map((n) => `L01-zone-${zone}-head-${n}`))
    // No one cut tells these three apart, so they are written out.
    const far = ['x-y', 'x-z', 'w-y'].map((s) => `building-${s[0]}-aaaaaaaaaaaaaaaaaaaa-${s[2]}-outlet`)
    const all = [...heads, ...far, 'H1', 'riser-1']
    const short = shortNames([...all, 'H1'])
    expect(new Set(all.map((name) => short.get(name))).size).toBe(all.length)
    expect(short.get('H1')).toBe('H1')
    for (const name of far) expect(short.get(name)).toBe(name)
    for (const name of heads) expect(short.get(name)!.length).toBeLessThanOrEqual(16)
    expect(short.get('L01-zone-B-head-101')).toBe('L01-zone-B…d-101')
    // A name nothing else is like keeps the plain cut.
    expect(shortNames(['L01-zone-A-head-001']).get('L01-zone-A-head-001')).toBe('L01-zone-…ad-001')
  })

  it('is one tab stop, moved through with the arrow keys, and selects with Enter', () => {
    render(editor(base))
    const items = within(within(live()).getByRole('group', { name: /plan/i })).getAllByRole('button')
    expect(items.filter((i) => i.getAttribute('tabindex') === '0')).toHaveLength(1)
    const first = items[0]!
    act(() => first.focus())
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(items[1]).toHaveFocus()
    expect(items[1]).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(items[1]!, { key: 'Enter' })
    expect(items[1]).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(items[1]!, { key: 'End' })
    expect(items.at(-1)).toHaveFocus()
  })

  it('follows the units of the model', () => {
    const ui = render(editor(base))
    fireEvent.click(within(live()).getByRole('radio', { name: 'Outlet pressure' }))
    expect(live()).toHaveTextContent(/Outlet pressure, psi/)
    ui.rerender(editor(metric(base)))
    expect(live()).toHaveTextContent(/Outlet pressure, kPa/)
    expect(live()).not.toHaveTextContent(/psi/)
  })

  it('refuses a partial copy in the schedule’s own words', () => {
    render(editor({ ...base, partialRead: true }))
    expect(live()).toHaveTextContent('INCOMPLETE_SCOPE Complete model and connections required')
    expect(within(live()).queryByRole('button')).toBeNull()
  })

  it('lights the pipe or outlet of the value picked in the schedule', () => {
    render(editor(base))
    fireEvent.click(within(screen.getByTestId('form-schedule-row-1')).getByRole('button', { name: /^Flow gpm/ }))
    expect(within(live()).getByRole('button', { name: /^Outlet H1/ })).toHaveAttribute('aria-pressed', 'true')
  })
})

it('forgets the route selection when another schedule opens', () => {
  const ui = render(editor(base))
  fireEvent.click(within(live()).getByRole('button', { name: /^Outlet H1/ }))
  expect(within(live()).getByRole('button', { name: /^Outlet H1/ })).toHaveAttribute('aria-pressed', 'true')
  ui.rerender(editor(base, 'fp_loss_detail', 'other'))
  expect(within(live()).getByRole('button', { name: /^Outlet H1/ })).toHaveAttribute('aria-pressed', 'false')
})

describe('a pinned result', () => {
  it('keeps what was pinned when the model changes, beside the live one', () => {
    const ui = render(editor(base))
    expect(screen.queryByTestId('form-route-pinned')).toBeNull()
    pin()
    expect(pinned()).toHaveTextContent(/Same model snapshot as the live result/)
    ui.rerender(editor(rougher))
    expect(entry(rougher)).not.toBe(entry(base))
    expect(live()).toHaveTextContent(entry(rougher))
    expect(pinned()).toHaveTextContent(entry(base))
    expect(pinned()).toHaveTextContent(/Out of date/)
    expect(pinned()).toHaveTextContent(`revision ${base.revision}`)
  })

  it('is out of date for another snapshot at the same revision', () => {
    const swapped = { ...rougher, revision: base.revision }
    const ui = render(editor(base))
    pin()
    ui.rerender(editor(swapped))
    expect(live()).toHaveTextContent(`Revision ${base.revision}`)
    expect(live()).toHaveTextContent(entry(rougher))
    expect(pinned()).toHaveTextContent(entry(base))
    expect(pinned()).toHaveTextContent(/Out of date/)
    // The same content read again from storage is the same snapshot.
    ui.rerender(editor(JSON.parse(JSON.stringify(base)) as ModelState))
    expect(pinned()).toHaveTextContent(/Same model snapshot/)
  })

  it('stays as pinned through a rollback to an earlier revision', () => {
    const later = apply(rougher, { type: 'set_system_design', systemId: 's', design: { pipe: { hazenC: 140, frictionMethod: 'hazen_williams' } } })
    const ui = render(editor(rougher))
    pin()
    ui.rerender(editor(later))
    ui.rerender(editor(base))
    expect(base.revision).toBeLessThan(rougher.revision)
    expect(live()).toHaveTextContent(entry(base))
    expect(pinned()).toHaveTextContent(entry(rougher))
    expect(pinned()).toHaveTextContent(/Out of date/)
    ui.rerender(editor(rougher))
    expect(pinned()).toHaveTextContent(/Same model snapshot/)
  })

  it('never lets a late, older result replace the newer one', () => {
    let set!: (m: ModelState) => void
    function Host() {
      const [model, setModel] = useState(base)
      set = setModel
      return editor(model)
    }
    render(<Host />)
    act(() => {
      startTransition(() => set(base))
      set(rougher)
    })
    expect(live()).toHaveTextContent(entry(rougher))
    expect(live()).toHaveTextContent(`Revision ${rougher.revision}`)
    // Solving the older snapshot again, later, leaves the newer one's answer alone.
    const newer = routed(rougher).snapshot
    routed({ ...base, elements: { ...base.elements } })
    expect(routed(rougher).snapshot).toBe(newer)
    expect(live()).toHaveTextContent(entry(rougher))
  })

  it('outlives a refusal, marked, while the live result goes', () => {
    const ui = render(editor(base))
    pin()
    ui.rerender(editor({ ...base, partialRead: true }))
    expect(live()).toHaveTextContent('INCOMPLETE_SCOPE')
    expect(live()).not.toHaveTextContent(entry(base))
    expect(pinned()).toHaveTextContent(entry(base))
    expect(pinned()).toHaveTextContent(/No live result to compare/)
  })

  it('stays while the schedule is closed, for the same system only, until unpinned', () => {
    const ui = render(<RoutePinProvider>{editor(base)}</RoutePinProvider>)
    pin()
    ui.rerender(<RoutePinProvider>{null}</RoutePinProvider>)
    ui.rerender(<RoutePinProvider>{editor({ ...rougher, revision: asRevision(9) }, 'fp_loss_detail')}</RoutePinProvider>)
    expect(pinned()).toHaveTextContent(entry(base))
    press(pinned(), /^Unpin/)
    expect(screen.queryByTestId('form-route-pinned')).toBeNull()
  })

  it('keeps identical model ids in separate editor sessions apart', () => {
    const ui = render(<RoutePinProvider key="one">{editor(base)}</RoutePinProvider>)
    pin()
    expect(pinned()).toHaveTextContent(entry(base))
    ui.rerender(<RoutePinProvider key="two">{editor(rougher)}</RoutePinProvider>)
    expect(screen.queryByTestId('form-route-pinned')).toBeNull()
    ui.unmount()
    render(editor(base))
    expect(screen.queryByTestId('form-route-pinned')).toBeNull()
  })

  it('shows its value beside the live one when a cell is picked', () => {
    const ui = render(editor(base))
    pin()
    ui.rerender(editor(rougher))
    fireEvent.click(within(screen.getByTestId('form-schedule-row-1')).getByRole('button', { name: /^Entry psi/ }))
    expect(kept()).toHaveTextContent(`Pinned at revision ${base.revision}`)
  })

  const kept = () => screen.getByTestId('form-cell-pinned')
  const digest = (model: ModelState) => routed(model).snapshot.slice(0, 23)

  it('is marked out of date beside a picked cell, even at the same revision', () => {
    const swapped = { ...rougher, revision: base.revision }
    const ui = render(editor(base))
    pin()
    fireEvent.click(within(screen.getByTestId('form-schedule-row-1')).getByRole('button', { name: /^Entry psi/ }))
    expect(kept()).toHaveTextContent(/Same model snapshot/)
    expect(kept()).not.toHaveTextContent(/Out of date/)
    ui.rerender(editor(swapped))
    expect(kept()).toHaveTextContent(/Out of date/)
    expect(kept()).toHaveTextContent(digest(base))
    expect(digest(swapped)).not.toBe(digest(base))
    expect(screen.getByTestId('form-cell-source')).toHaveTextContent(digest(swapped))
    // Its own value stays as it was pinned.
    expect(kept()).toHaveTextContent(entry(base).split(' ')[0]!)
    ui.rerender(editor({ ...base, partialRead: true }))
    expect(kept()).toHaveTextContent(/No live result to compare/)
    expect(kept()).toHaveTextContent(entry(base).split(' ')[0]!)
    ui.rerender(editor(JSON.parse(JSON.stringify(base)) as ModelState))
    expect(kept()).toHaveTextContent(/Same model snapshot/)
  })

  it('says it is out of date when the live schedule has lost the picked row', () => {
    const two = wetMain(0, 6000, [{ at: 3000, side: 3000 }, { at: 4500, side: 2000 }])
    const ui = render(editor(two))
    pin()
    fireEvent.click(within(screen.getByTestId('form-schedule-row-2')).getByRole('button', { name: /^Flow gpm/ }))
    ui.rerender(editor(tied))
    expect(screen.getByTestId('form-cell-source')).toHaveTextContent(/no longer in the schedule/)
    expect(kept()).toHaveTextContent(/Out of date/)
  })

  it('keeps its own units beside a metric live value', () => {
    const ui = render(editor(metric(base)))
    pin()
    fireEvent.click(within(screen.getByTestId('form-schedule-row-1')).getByRole('button', { name: /^Entry kPa/ }))
    expect(kept()).toHaveTextContent(/before rounding [\d.]+ kPa/)
    ui.rerender(editor(base))
    expect(kept()).toHaveTextContent(/before rounding [\d.]+ kPa/)
    expect(kept()).toHaveTextContent(/Out of date/)
  })
})
