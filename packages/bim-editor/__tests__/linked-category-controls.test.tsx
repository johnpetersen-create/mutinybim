/**
 * @jest-environment jsdom
 *
 * A linked model's category controls: a services model in colour stays in
 * colour when one thing about it changes, every category a view changed has a
 * row to put it back, and the linked model's card brings hidden categories
 * back where there are no view properties.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { asElementId, type Command, type ReferenceCategoryDisplay, type ReferenceDisplay, type ViewElement } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { LinkedModelDisplayFields, LinkedModelDisplaySelect } from '../src/editor/linked-display/LinkedModelDisplayControls'
import { linkedPickVisibility } from '../src/editor/linked-display/linked-pick-visibility'
import { makeLinkedDisplay, useLinkedDisplay } from '../src/editor/linked-display/use-linked-display'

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
