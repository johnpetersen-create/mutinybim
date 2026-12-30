/**
 * @jest-environment jsdom
 *
 * A linked model's category controls: a services model in colour stays in
 * colour when one thing about it changes, every category a view changed has a
 * row to put it back, and the linked model's card brings hidden categories
 * back where there are no view properties.
 */
import '@testing-library/jest-dom'
import { useState } from 'react'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { asElementId, linkedContextSolids, type Command, type LinkedSurfaceElement, type LinkedSurfaceSource, type ReferenceCategoryDisplay, type ReferenceDisplay, type ViewElement } from '@permitzip/bim-kernel'
import { PackSet } from '@permitzip/bim-kernel/packs'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import type { ReferenceTone } from '../../bim-viewer-3d/src/reference-tone-plan'
import { LinkedModelDisplayFields, LinkedModelDisplaySelect } from '../src/editor/linked-display/LinkedModelDisplayControls'
import { linkedPickVisibility } from '../src/editor/linked-display/linked-pick-visibility'
import { makeLinkedDisplay, useLinkedDisplay } from '../src/editor/linked-display/use-linked-display'
import { twoLevels, type Log } from '../../bim-kernel/__tests__/a13a-fixtures'

const LINK = 'link'
const hidden = { visible: false } as const

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  // An open select scrolls to its choice, which jsdom doesn't do.
  Element.prototype.scrollIntoView ??= () => {}
})

function displayOf(stored: ReferenceDisplay | undefined, discipline = 'mep', surface: '3d' | 'drawing' = '3d') {
  const saved: ReferenceDisplay[] = []
  const labels: string[] = []
  const display = makeLinkedDisplay({
    targetLabel: 'this view', surface, discipline: () => discipline, stored: () => stored,
    save: (_id, next, label) => { saved.push(next); labels.push(label) },
  })
  return { display, saved, labels }
}

describe('a link nobody has changed keeps its look when one thing changes', () => {
  it('a services model in 3D stays in colour', () => {
    const { display, saved } = displayOf(undefined)
    display.setCategory(LINK, 'Services', 'IFCVALVE', hidden)
    display.setTransparency(LINK, 'Services', 50)
    display.setVisible(LINK, 'Services', false)
    display.setPreset(LINK, 'Services', 'hidden')
    expect(saved.map((d) => d.halftone)).toEqual([false, false, false, false])
    const back = displayOf(saved[3])
    back.display.setVisible(LINK, 'Services', true)
    expect(back.saved[0]).toEqual({ visible: true, halftone: false })
  })

  it('reads Normal in 3D for services, Halftone for architecture and on every drawing', () => {
    expect(displayOf(undefined).display.entry(LINK).preset).toBe('normal')
    expect(displayOf(undefined, 'architecture').display.entry(LINK).preset).toBe('halftone')
    expect(displayOf(undefined, 'mep', 'drawing').display.entry(LINK).preset).toBe('halftone')
  })

  it('architecture in 3D and any link on a drawing still start halftone', () => {
    for (const [discipline, surface] of [['architecture', '3d'], ['architecture', 'drawing'], ['mep', 'drawing']] as const) {
      const { display, saved } = displayOf(undefined, discipline, surface)
      display.setCategory(LINK, 'Link', 'IFCDOOR', hidden)
      display.setVisible(LINK, 'Link', false)
      display.setPreset(LINK, 'Link', 'hidden')
      expect(saved.map((d) => d.halftone)).toEqual([true, true, true])
    }
  })
})

const view3d: ViewElement = {
  id: asElementId('v3d'), kind: 'view', version: 1, authoredRev: {}, name: '3D', viewType: 'three_d',
  cropMin: { x: 0, y: 0 }, cropMax: { x: 1000, y: 1000 }, props: {},
}

it.each([true, false])('unticking and ticking a services model keeps its colour at once (can edit: %s)', (canEdit) => {
  const sent: Record<string, ReferenceDisplay>[] = []
  const submit = (command: Command) => {
    sent.push((command as { props: { references: Record<string, ReferenceDisplay> } }).props.references)
    return null
  }
  const references = [{ id: LINK, discipline: 'mep' }]
  const { result, rerender } = renderHook(({ openView }) => useLinkedDisplay({
    viewer: null, references, openView, views: [], userId: 'u', userName: 'U', canEdit, blockedReason: 'Read only', submit, notify: jest.fn(),
  }), { initialProps: { openView: view3d } })
  // Before the model answers, this is the instant preview (or, without edit access, this tab's own).
  act(() => { result.current.setVisible(LINK, 'Services', false) })
  expect(result.current.entry(LINK).resolved).toMatchObject({ visible: false, halftone: false })
  if (canEdit) rerender({ openView: { ...view3d, props: { references: sent[0] } } })
  act(() => { result.current.setVisible(LINK, 'Services', true) })
  expect(result.current.entry(LINK).resolved).toMatchObject({ visible: true, halftone: false })
  expect(sent.map((r) => r[LINK]?.halftone)).toEqual(canEdit ? [false, false] : [])
})

describe.each(['light', 'dark'] as const)('the category rows in %s mode', (scheme) => {
  function openRows(stored: ReferenceDisplay, canEdit = true) {
    const made = displayOf(stored)
    render(
      <MutinyThemeProvider colorScheme={scheme}>
        <LinkedModelDisplayFields display={made.display} references={[{ id: LINK, label: 'Services' }]} canEdit={canEdit} disabledHint={null} />
      </MutinyThemeProvider>,
    )
    const toggle = screen.getByRole('button', { name: /By category/ })
    fireEvent.click(toggle)
    return { ...made, toggle }
  }

  async function choose(row: string, choice: string) {
    fireEvent.keyDown(screen.getByRole('combobox', { name: row }), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: choice }))
  }

  it('a changed category outside the common ones has a row that clears it', async () => {
    const { saved, labels, toggle } = openRows({ visible: true, halftone: false, categories: { IFCPIPESEGMENT: hidden, IFCMADEUPTHING: { halftone: true } } })
    expect(toggle).toHaveTextContent('By category (2 changed)')
    expect(screen.getByRole('combobox', { name: 'IFCMADEUPTHING of Services' })).toHaveTextContent('Halftone')
    expect(screen.getByRole('combobox', { name: 'Pipes of Services' })).toHaveTextContent('Hidden')
    await choose('Pipes of Services', 'Like the model')
    expect(saved).toEqual([{ visible: true, halftone: false, categories: { IFCMADEUPTHING: { halftone: true } } }])
    expect(labels).toEqual(['change how Services draws its pipes'])
  })

  it('counts what the view changed, not the classes that change covers', () => {
    expect(openRows({ visible: true, halftone: false, categories: { IFCWALL: hidden } }).toggle).toHaveTextContent('By category (1 changed)')
  })

  it('the Walls row also clears a leftover standard-case setting, which has a row of its own', async () => {
    const { saved } = openRows({ visible: true, halftone: false, categories: { IFCWALLSTANDARDCASE: hidden } })
    expect(screen.getByRole('combobox', { name: 'Walls (IFCWALLSTANDARDCASE only) of Services' })).toHaveTextContent('Hidden')
    await choose('Walls of Services', 'Halftone')
    expect(saved).toEqual([{ visible: true, halftone: false, categories: { IFCWALL: { halftone: true } } }])
  })

  const STANDARD = 'Walls (IFCWALLSTANDARDCASE only) of Services'
  const standard = (own: ReferenceCategoryDisplay, category: ReferenceCategoryDisplay = hidden): ReferenceDisplay => ({ visible: true, halftone: false, categories: { IFCWALL: category, IFCWALLSTANDARDCASE: own } })

  it.each([['Halftone', true], ['Full colour', false]])('walls shown inside a hidden category stay shown when set to %s', async (choice, halftone) => {
    const { saved } = openRows(standard({ visible: true, halftone: !halftone }))
    await choose(STANDARD, choice)
    expect(saved).toEqual([standard({ visible: true, halftone })])
  })

  it('an exception that only sets a colour reads Hidden while its category is hidden, and a colour brings it back', async () => {
    const { saved } = openRows(standard({ halftone: true }))
    expect(screen.getByRole('combobox', { name: STANDARD })).toHaveTextContent('Hidden')
    await choose(STANDARD, 'Halftone')
    expect(saved).toEqual([standard({ visible: true, halftone: true })])
  })

  it('a plain show inside a hidden category reads as the model draws, and Like its category still removes it', async () => {
    const { saved } = openRows(standard({ visible: true }))
    expect(screen.getByRole('combobox', { name: STANDARD })).toHaveTextContent('Full colour')
    await choose(STANDARD, 'Like its category')
    expect(saved).toEqual([{ visible: true, halftone: false, categories: { IFCWALL: hidden } }])
  })

  const FLOORS = 'Floors of Services'
  const FLOOR_EXCEPTION = 'Floors (IFCSLABSTANDARDCASE only) of Services'
  const slabs = (categories: ReferenceDisplay['categories']): ReferenceDisplay => ({ visible: true, halftone: false, ...(categories ? { categories } : {}) })
  const overhead = (row: string) => screen.getByRole('checkbox', { name: `Print overhead ${row}` })

  it.each<[string, ReferenceCategoryDisplay | undefined, ReferenceCategoryDisplay | undefined]>([
    ['on', undefined, { visible: true }],
    ['on, with a colour', { halftone: true }, { halftone: true, visible: true }],
    ['off', { visible: true }, undefined],
    ['off, with a colour', { halftone: true, visible: true }, { halftone: true }],
  ])('turning Print overhead %s keeps the exceptions', (_case, before, after) => {
    const kept = { IFCSLABSTANDARDCASE: hidden, IFCSLABELEMENTEDCASE: { halftone: false } }
    const { saved } = openRows(slabs({ ...(before ? { IFCSLAB: before } : {}), ...kept }))
    fireEvent.click(overhead('floors of Services'))
    expect(saved).toEqual([slabs({ ...(after ? { IFCSLAB: after } : {}), ...kept })])
  })

  it("an exception's own overhead tick changes nothing else in it", () => {
    const { saved } = openRows(slabs({ IFCSLAB: { halftone: true }, IFCSLABSTANDARDCASE: { visible: true } }))
    fireEvent.click(overhead('floors (IFCSLABSTANDARDCASE only) of Services'))
    expect(saved).toEqual([slabs({ IFCSLAB: { halftone: true } })])
  })

  it('a colour chosen for the category still clears its exceptions', async () => {
    const { saved } = openRows(slabs({ IFCSLABSTANDARDCASE: hidden }))
    await choose(FLOORS, 'Halftone')
    expect(saved).toEqual([slabs({ IFCSLAB: { halftone: true } })])
  })

  it.each<[string, ReferenceCategoryDisplay]>([
    ['its overhead request', { visible: true }],
    ['its overhead request and colour', { visible: true, halftone: false }],
    ['its colour', { halftone: false }],
  ])('Like its category removes an exception with %s', async (_case, own) => {
    const { saved } = openRows(slabs({ IFCSLAB: { halftone: true }, IFCSLABSTANDARDCASE: own }))
    await choose(FLOOR_EXCEPTION, 'Like its category')
    expect(saved).toEqual([slabs({ IFCSLAB: { halftone: true } })])
  })

  it('an exception goes back to its category, and a category to the model', async () => {
    openRows(slabs({ IFCSLAB: { halftone: true }, IFCSLABSTANDARDCASE: { halftone: false } }))
    const choices = async (row: string) => {
      fireEvent.keyDown(screen.getByRole('combobox', { name: row }), { key: 'ArrowDown' })
      const names = (await screen.findAllByRole('option')).map((o) => o.textContent)
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
      return names
    }
    expect(await choices(FLOOR_EXCEPTION)).toEqual(['Like its category', 'Halftone', 'Full colour', 'Hidden'])
    expect(await choices(FLOORS)).toEqual(['Like the model', 'Halftone', 'Full colour', 'Hidden'])
  })

  it.each<[string, ReferenceCategoryDisplay, string]>([
    ['prints overhead', { visible: true }, 'Follows Floors'],
    ['is hidden', hidden, 'On because Floors is Hidden'],
  ])("an exception's overhead tick is locked and says why when its category %s", (_case, category, reason) => {
    openRows(slabs({ IFCSLAB: category, IFCSLABSTANDARDCASE: { visible: true, halftone: true } }))
    const tick = overhead('floors (IFCSLABSTANDARDCASE only) of Services')
    expect(tick).toBeChecked()
    expect(tick).toBeDisabled()
    expect(screen.getByText(reason)).toBeVisible()
    expect(tick).toHaveAccessibleDescription(reason)
  })

  it('a tick that can be changed gives no reason', () => {
    openRows(slabs({ IFCSLABSTANDARDCASE: { visible: true } }))
    const tick = overhead('floors (IFCSLABSTANDARDCASE only) of Services')
    expect(tick).toBeEnabled()
    expect(tick).not.toHaveAttribute('aria-describedby')
  })

  it('a setting that changes nothing is not counted and has no row', () => {
    const { toggle } = openRows({ visible: true, halftone: false, categories: { IFCPUMP: {}, IFCWALLSTANDARDCASE: { visible: true } } })
    expect(toggle).toHaveTextContent(/^By category$/)
    expect(screen.queryByRole('combobox', { name: STANDARD })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Pumps of Services' })).toBeNull()
  })
})

describe("the linked model's card", () => {
  const card = (stored: ReferenceDisplay, disabledReason: string | null = null) => {
    const made = displayOf(stored)
    const { container } = render(<LinkedModelDisplaySelect display={made.display} referenceId={LINK} label="Services" disabledReason={disabledReason} />)
    return { ...made, card: within(container) }
  }

  it('shows hidden categories again in one save and keeps their colours', () => {
    const { card: c, saved } = card({ visible: true, halftone: true, categories: { IFCWALL: { visible: false, halftone: false }, IFCDOOR: hidden, IFCSLAB: { visible: true } } })
    expect(c.getByTestId('linked-hidden-categories-note')).toHaveTextContent('2 categories hidden')
    fireEvent.click(c.getByTestId('linked-hidden-categories-show-all'))
    expect(saved).toEqual([{ visible: true, halftone: true, categories: { IFCWALL: { halftone: false }, IFCSLAB: { visible: true } } }])
  })

  it('counts one hidden category once, says nothing when none are, and is off without edit access', () => {
    expect(card({ visible: true, halftone: true, categories: { IFCWALL: hidden } }).card.getByTestId('linked-hidden-categories-note')).toHaveTextContent('1 category hidden')
    expect(card({ visible: true, halftone: true, categories: { IFCWALL: { halftone: false } } }).card.queryByTestId('linked-hidden-categories-note')).toBeNull()
    expect(card({ visible: true, halftone: true, categories: { IFCWALL: hidden } }, 'View only').card.getByTestId('linked-hidden-categories-show-all')).toBeDisabled()
  })
})

describe('Show all changes only what was hidden', () => {
  const showAll = (categories: ReferenceDisplay['categories'], surface: '3d' | 'drawing') => {
    const { display, saved } = displayOf({ visible: true, halftone: true, categories }, 'architecture', surface)
    display.showHiddenCategories(LINK, 'Studio')
    return saved[0]
  }

  it.each(['3d', 'drawing'] as const)('every other entry comes back as it was stored (%s)', (surface) => {
    const others: ReferenceDisplay['categories'] = {
      IFCPUMP: {}, IFCDOOR: { visible: true }, IFCDOORSTANDARDCASE: { visible: true }, IFCWINDOW: { visible: true, halftone: false },
      IFCSLAB: { visible: true }, IFCSLABSTANDARDCASE: { visible: true }, IFCPLATESTANDARDCASE: { visible: true },
    }
    expect(showAll({ ...others, IFCWALL: hidden, IFCROOF: { visible: false, halftone: true } }, surface)).toEqual({ visible: true, halftone: true, categories: { ...others, IFCROOF: { halftone: true } } })
  })
})

/** A view of a real model, its linked model's panel, and what the view prints. */
function savedView(initial: ReferenceDisplay) {
  const log: Log = twoLevels('linked-show-all')
  log.ok({ type: 'create_3d_view', viewId: 'v3', name: '3D', lookFrom: 'south_west', cropBox: { center: { x: 0, y: 0, z: 5000 }, halfSize: { x: 9000, y: 9000, z: 5000 }, rotationDeg: 0 }, references: { [LINK]: initial } })
  const view = () => {
    const v = log.head.elements.v3
    if (v?.kind !== 'view') throw new Error('expected the view')
    return v
  }
  const stored = () => view().props?.references?.[LINK]
  const at = (ifcClass: string, z0: number): LinkedSurfaceElement => ({ globalId: ifcClass, name: ifcClass, ifcClass, kind: 'other', box: [0, 0, z0, 1000, 200, z0 + 500] }) as LinkedSurfaceElement
  const source = { linkId: LINK, modelId: 'studio.ifc', label: 'Studio', discipline: 'architecture', elements: [at('IfcWallStandardCase', 0), at('IfcSlab', 8000), at('IfcSlabStandardCase', 8000)] } as LinkedSurfaceSource
  const printed = () => linkedContextSolids([source], view(), { min: { x: -9000, y: -9000, z: 0 }, max: { x: 9000, y: 9000, z: 10000 } }).map((x) => x.owner.slice(`linked:${LINK}:`.length))
  let redraw = () => {}
  function Panel() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    const display = useLinkedDisplay({
      viewer: null, references, openView: view(), views: [view()], userId: 'u', userName: 'U', canEdit: true, blockedReason: '', notify: jest.fn(),
      submit: (command) => {
        log.ok(command)
        redraw()
        return null
      },
    })
    return (
      <MutinyThemeProvider colorScheme="light">
        <LinkedModelDisplayFields display={display} references={[{ id: LINK, label: 'Studio' }]} canEdit disabledHint={null} />
      </MutinyThemeProvider>
    )
  }
  const references = [{ id: LINK, discipline: 'architecture' }]
  render(<Panel />)
  fireEvent.click(screen.getByRole('button', { name: /By category/ }))
  const undoLast = () => {
    const revision = log.log.at(-1)?.revision
    act(() => { log.ok({ type: 'undo', revision }); redraw() })
  }
  return { log, stored, printed, undoLast }
}

it('an overhead request on one class outlives Show all on another category, through every save and undo', async () => {
  const v = savedView({ visible: true, halftone: true, categories: { IFCSLABSTANDARDCASE: { visible: true } } })
  const tickFloors = () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Print overhead floors of Studio' })) }
  const steps: [string, () => void | Promise<void>, string[]][] = [
    ['tick Print overhead on Floors', tickFloors, ['IfcWallStandardCase', 'IfcSlab', 'IfcSlabStandardCase']],
    ['hide Walls', async () => {
      fireEvent.keyDown(screen.getByRole('combobox', { name: 'Walls of Studio' }), { key: 'ArrowDown' })
      fireEvent.click(await screen.findByRole('option', { name: 'Hidden' }))
    }, ['IfcSlab', 'IfcSlabStandardCase']],
    ['Show all', () => { fireEvent.click(screen.getByTestId('linked-hidden-categories-show-all')) }, ['IfcWallStandardCase', 'IfcSlab', 'IfcSlabStandardCase']],
    ['untick Print overhead on Floors', tickFloors, ['IfcWallStandardCase', 'IfcSlabStandardCase']],
  ]
  expect(v.printed()).toEqual(['IfcWallStandardCase', 'IfcSlabStandardCase'])
  for (const [step, run, prints] of steps) {
    const before = { stored: v.stored(), printed: v.printed() }
    const saves = v.log.log.length
    await run()
    expect([step, v.log.log.length - saves]).toEqual([step, 1])
    const after = { stored: v.stored(), printed: v.printed() }
    expect([step, after.printed]).toEqual([step, prints])
    v.undoLast()
    expect([step, { stored: v.stored(), printed: v.printed() }]).toEqual([step, before])
    v.undoLast() // Undoing the undo puts the step back.
    expect([step, { stored: v.stored(), printed: v.printed() }]).toEqual([step, after])
  }
  expect(v.stored()).toEqual({ visible: true, halftone: true, categories: { IFCSLABSTANDARDCASE: { visible: true } } })
})

describe('a colour chosen for a class whose category prints overhead', () => {
  const EXCEPTION = 'Floors (IFCSLABSTANDARDCASE only) of Studio'
  const recolour = async (own: ReferenceCategoryDisplay) => {
    const v = savedView({ visible: true, halftone: true, categories: { IFCSLABSTANDARDCASE: own } })
    const tickFloors = () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Print overhead floors of Studio' })) }
    tickFloors()
    const before = v.stored()
    fireEvent.keyDown(screen.getByRole('combobox', { name: EXCEPTION }), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: 'Full colour' }))
    const chosen = v.stored()
    v.undoLast()
    expect(v.stored()).toEqual(before)
    v.undoLast() // Undoing the undo puts the colour back.
    expect(v.stored()).toEqual(chosen)
    tickFloors()
    return v
  }

  it('keeps its own overhead request', async () => {
    const v = await recolour({ visible: true, halftone: true })
    expect(v.printed()).toEqual(['IfcWallStandardCase', 'IfcSlabStandardCase'])
    expect(v.stored()?.categories).toEqual({ IFCSLABSTANDARDCASE: { visible: true, halftone: false } })
  })

  it('gains no overhead request from its category', async () => {
    const v = await recolour({ halftone: true })
    expect(v.printed()).toEqual(['IfcWallStandardCase'])
    expect(v.stored()?.categories).toEqual({ IFCSLABSTANDARDCASE: { halftone: false } })
  })
})

describe('right-click › Hide category', () => {
  const pick = (ifcClass: string) => ({ referenceLabel: 'Architect', referenceId: LINK, globalId: null, properties: { ifcClass } })
  const hideCategory = (ifcClass: string, stored: ReferenceDisplay) => {
    const made = displayOf(stored, 'architecture')
    return { ...made, action: linkedPickVisibility(pick(ifcClass), made.display, jest.fn(), jest.fn()).hideCategory }
  }

  it.each([['IfcWallStandardCase', 'IFCWALL', 'walls'], ['IfcFurniture', 'IFCFURNISHINGELEMENT', 'furniture']])('on %s names and hides the whole category', (ifcClass, category, noun) => {
    const { action, saved } = hideCategory(ifcClass, { visible: true, halftone: true, categories: { [ifcClass.toUpperCase()]: { halftone: false } } })
    expect(action.label).toBe(`Hide category (${category}: all ${noun}) in this view`)
    action.run()
    expect(saved).toEqual([{ visible: true, halftone: true, categories: { [category]: hidden } }])
  })

  it('on a plain wall says that every wall goes, and on a class that covers no other just names it', () => {
    const untouched: ReferenceDisplay = { visible: true, halftone: true }
    expect(hideCategory('IfcWall', untouched).action.label).toBe('Hide category (IFCWALL: all walls) in this view')
    expect(hideCategory('IfcOpeningElement', untouched).action.label).toBe('Hide category (IFCOPENINGELEMENT: all openings) in this view')
    expect(hideCategory('IfcPipeSegment', untouched).action.label).toBe('Hide category (IFCPIPESEGMENT) in this view')
  })

  it('is blocked when the category already hides the picked class', () => {
    expect(hideCategory('IfcWallStandardCase', { visible: true, halftone: true, categories: { IFCWALL: hidden } }).action.blocked).toMatch(/already hidden/)
  })
})

test('the canvas is told to leave out what the open view does, and nothing in the free model', () => {
  const tones: ReferenceTone[] = []
  const viewer = { setReferenceTone: async (_id: string, tone: ReferenceTone) => { tones.push(tone) } } as unknown as ModelViewer3D
  const view = (...showOnlyDisciplines: string[]) => ({ id: asElementId('v'), kind: 'view', viewType: '3d', name: 'V', props: { showOnlyDisciplines } }) as unknown as ViewElement
  const views: ViewElement[] = [], submit = () => null, notify = () => {}
  const packs = PackSet.create([])
  const { rerender } = renderHook(({ openView, set }: { openView: ViewElement | null; set: PackSet }) => useLinkedDisplay({
    // A new list each time, as after any edit.
    viewer, references: [{ id: LINK, discipline: 'mep' }], openView, views, packs: set, userId: 'u', userName: 'U', canEdit: true, blockedReason: '', submit, notify,
  }), { initialProps: { openView: view('plumbing') as ViewElement | null, set: packs } })
  const last = () => tones.at(-1)?.leavesOut
  const plumbing = last()
  expect(plumbing).toBeDefined()
  // The same choice is the same question, so the canvas doesn't read or paint again.
  rerender({ openView: view('plumbing'), set: packs })
  expect(last()).toBe(plumbing)
  const hiding = { ...view('plumbing'), props: { showOnlyDisciplines: ['plumbing'], showOnlyUnidentified: false } } as unknown as ViewElement
  rerender({ openView: hiding, set: packs })
  expect(last()).toBeDefined()
  expect(last()).not.toBe(plumbing)
  rerender({ openView: view('plumbing'), set: PackSet.create([]) })
  expect(last()).not.toBe(plumbing)
  rerender({ openView: view('all'), set: packs })
  expect(last()).toBeUndefined()
  rerender({ openView: view('structure'), set: packs })
  expect(last()).toBeDefined()
  rerender({ openView: null, set: packs })
  expect(last()).toBeUndefined()
})

test('a display that fails after a file has loaded is said, and the files are followed only while the model is open', () => {
  const said: string[] = [], follows: string[] = []
  const viewer = { setReferenceTone: async () => {}, onReferenceToneFailed: null, onReferencesChanged: () => { follows.push('on'); return () => follows.push('off') } } as unknown as ModelViewer3D
  const views: ViewElement[] = [], references = [{ id: LINK, discipline: 'mep' as const }]
  const { rerender, unmount } = renderHook(({ modelId }: { modelId: string }) => useLinkedDisplay({
    viewer, references, openView: null, views, modelId, userId: 'u', userName: 'U', canEdit: true, blockedReason: '', submit: () => null, notify: (message, kind) => said.push(`${kind}: ${message}`),
  }), { initialProps: { modelId: 'a' } })
  viewer.onReferenceToneFailed?.(LINK, new Error('the reader stopped'))
  expect(said).toEqual(["error: The linked model's display couldn't be applied in the canvas. Its printed drawing still follows the setting."])
  rerender({ modelId: 'a' })
  expect(follows).toEqual(['on'])
  rerender({ modelId: 'b' })
  unmount()
  expect(follows).toEqual(['on', 'off', 'on', 'off'])
})
