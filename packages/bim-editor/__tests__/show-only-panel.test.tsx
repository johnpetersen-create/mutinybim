/**
 * @jest-environment jsdom
 *
 * Show only in View properties and in a view template: the choices are the model's own, and the panel says what is left
 * out whenever a view doesn't show everything, whoever set it and whether or not its add-on is still on.
 */
import { useState } from 'react'
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { DEFAULT_SETTINGS, DISCIPLINE_POINT, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState, type ViewElement, type ViewTemplateElement } from '@permitzip/bim-kernel'
import { PackSet, bindModelPacks, contribute, unbindModelPacks, withDefaultModelStatePacks } from '@permitzip/bim-kernel/packs'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { followLinkedFiles, linkedLeavesOut } from '../src/editor/linked-display/linked-show-only'
import { UnidentifiedField, useUnidentified } from '../src/editor/views-sheets/ShowOnlyField'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'

const MODEL = 'show-only-panel'
const SHELL = { id: 'firm:shell', label: 'Shell and core', display: { colour: '#112233' }, importedClasses: [{ entity: 'IfcWall' }] }
const REST = 'Other disciplines’ objects are left out, on screen and in print. An object with no clear discipline still shows.'

beforeAll(() => {
  installFirstPartyAddOns()
  globalThis.ResizeObserver ??= class ResizeObserver { observe() {} unobserve() {} disconnect() {} }
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
})
beforeEach(() => bindModelPacks(MODEL, PackSet.create([], { firm: [contribute(DISCIPLINE_POINT, [SHELL])] })))
afterEach(() => { cleanup(); unbindModelPacks(MODEL) })

const send = (m: ModelState, command: unknown) => withDefaultModelStatePacks(m, () => withUpgradePolicy(() => true, () => executeCommand(m, command as Command)))
const run = (m: ModelState, ...commands: unknown[]): ModelState => commands.reduce<ModelState>((at, command) => {
  const r = send(at, command)
  if (!r.ok) throw new Error(r.error.message)
  return { ...r.model, revision: asRevision(at.revision + 1) }
}, m)
const only = (...showOnlyDisciplines: string[]) => ({ type: 'set_view_properties', viewId: 'v', props: { showOnlyDisciplines } })
const template = (props: object, locks = ['discipline']) => [
  { type: 'create_view_template', viewTemplateId: 'vt', name: 'Pipes for site', locks, props },
  { type: 'set_view_properties', viewId: 'v', props: { viewTemplateId: 'vt' } },
]
const modelOf = (viewType = 'floor_plan') => run(
  { modelId: MODEL, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: 'create_level', levelId: 'l', name: 'Level 1', elevationMm: 0 },
  { type: 'create_view', viewId: 'v', name: 'Plan', viewType, props: viewType === 'floor_plan' ? { level: 'Level 1' } : viewType === 'schedule' ? { schedule: { category: 'air_terminal', columns: [{ field: 'mark' }] } } : {} },
)

function open(start: ModelState, canEdit = true, scheme: 'light' | 'dark' = 'light', references: readonly { readonly id: string; readonly label: string }[] = []) {
  let latest = start
  function Panel() {
    const [model, setModel] = useState(start)
    return (
      <ViewPropertiesPanel
        model={model} elements={model.elements} view={model.elements.v as ViewElement} canEdit={canEdit} blockedReason="Read only"
        submit={(command) => {
          const r = send(latest, command)
          if (!r.ok) return r.error.message
          latest = { ...r.model, revision: asRevision(latest.revision + 1) }
          setModel(latest)
          return null
        }}
        references={references} display="model" onDisplay={() => {}} onRename={() => {}}
      />
    )
  }
  render(
    <MutinyThemeProvider colorScheme={scheme}>
      <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}><TooltipProvider><Panel /></TooltipProvider></EditorHostProvider>
    </MutinyThemeProvider>,
  )
  return { props: () => (latest.elements.v as ViewElement).props, stored: () => (latest.elements.v as ViewElement).props?.showOnlyDisciplines, template: () => (latest.elements.vt as ViewTemplateElement).props }
}
const field = () => screen.getByTestId('vp-show-only')
/** Long, as a slow machine may take: a test waits for the thing itself. */
const LONG = { timeout: 60_000 }
jest.setTimeout(90_000)
const notice = () => screen.queryByTestId('view-shows-only')
async function choose(testId: string, choice: string) {
  fireEvent.keyDown(screen.getByTestId(testId), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: choice }))
}

describe.each(['light', 'dark'] as const)('in %s mode', (scheme) => {
  it('sets one discipline, says so above the sections, and goes back to everything', async () => {
    const panel = open(modelOf(), true, scheme)
    expect(field()).toHaveTextContent('Everything')
    expect(notice()).toBeNull()
    await choose('vp-show-only', 'Plumbing')
    expect(panel.stored()).toEqual(['plumbing'])
    expect(field()).toHaveTextContent('Plumbing')
    expect(notice()).toHaveTextContent(`Shows only Plumbing${REST}`)
    await choose('vp-show-only', 'Everything')
    expect(panel.stored()).toBeUndefined()
    expect(notice()).toBeNull()
  })
})

it("offers the model's own disciplines, by name", async () => {
  const panel = open(modelOf())
  await choose('vp-show-only', 'Shell and core')
  expect(panel.stored()).toEqual(['firm:shell'])
  expect(notice()).toHaveTextContent('Shows only Shell and core')
})

it('names every discipline a script chose, and still says so with the sections folded', () => {
  open(run(modelOf('three_d'), only('plumbing', 'fire_protection')))
  expect(field()).toHaveTextContent('Plumbing, Fire protection')
  fireEvent.click(screen.getByTestId('vp-toggle-all-sections'))
  expect(notice()).toHaveTextContent('Shows only Plumbing, Fire protection')
})

it('still says so, and lets go, when the add-on of the chosen discipline is off', async () => {
  const model = run(modelOf(), only('firm:shell'))
  unbindModelPacks(MODEL)
  const panel = open(model)
  expect(notice()).toHaveTextContent(/Shows only .*shell.* \(not in this model's add-ons\)/i)
  expect(field()).toHaveTextContent(/shell.*not in this model's add-ons/i)
  await choose('vp-show-only', 'Everything')
  expect(panel.stored()).toBeUndefined()
})

it('says which template holds it, and can’t be changed under it', () => {
  open(run(modelOf(), only('structure'), ...template({ showOnlyDisciplines: ['plumbing'] })))
  expect(notice()).toHaveTextContent('Shows only Plumbing')
  expect(notice()).toHaveTextContent('Set by view template “Pipes for site”.')
  expect(field()).toBeDisabled()
  expect(screen.getAllByText('Controlled by view template "Pipes for site". Edit template or detach to change here.').length).toBeGreaterThan(0)
})

it("is the view's own where its template leaves it open, and the template's where that says Everything", async () => {
  const panel = open(run(modelOf(), only('structure'), ...template({ discipline: 'plumbing' })))
  expect(notice()).toHaveTextContent('Shows only Structure')
  expect(notice()).not.toHaveTextContent('Set by view template')
  await choose('vp-show-only', 'Electrical')
  expect(panel.stored()).toEqual(['electrical'])
  cleanup()
  open(run(modelOf(), only('structure'), ...template({ showOnlyDisciplines: ['all'] })))
  expect(notice()).toBeNull()
  expect(field()).toHaveTextContent('Everything')
  expect(field()).toBeDisabled()
})

it('can’t be changed by someone who may only read, and still says what is shown', () => {
  open(run(modelOf(), only('plumbing')), false)
  expect(field()).toBeDisabled()
  expect(notice()).toHaveTextContent('Shows only Plumbing')
})

it('is not claimed for a table, which leaves nothing out', () => {
  open(run(modelOf('schedule'), only('plumbing')))
  expect(notice()).toBeNull()
})

it('is set, saved and cleared in a template, whose other settings still save when the add-on is off', async () => {
  const bound = run(modelOf(), ...template({ discipline: 'plumbing' }))
  const manage = async () => {
    fireEvent.click(screen.getByTestId('vp-template-manage'))
    const dialog = await screen.findByTestId('manage-view-templates-dialog')
    if (!within(dialog).queryByTestId('vt-prop-show-only')) fireEvent.click(within(dialog).getByTestId('vt-prop-group-toggle-discipline'))
  }
  const panel = open(bound)
  await manage()
  expect(screen.getByTestId('vt-prop-show-only')).toHaveTextContent('Each view’s own')
  await choose('vt-prop-show-only', 'Shell and core')
  fireEvent.click(screen.getByTestId('vt-manage-save'))
  expect(panel.template().showOnlyDisciplines).toEqual(['firm:shell'])
  unbindModelPacks(MODEL)
  fireEvent.change(screen.getByTestId('vt-prop-browser-group'), { target: { value: 'Site' } })
  fireEvent.click(screen.getByTestId('vt-manage-save'))
  expect(panel.template()).toMatchObject({ browserGroup: 'Site', showOnlyDisciplines: ['firm:shell'] })
  await choose('vt-prop-show-only', 'Everything')
  fireEvent.click(screen.getByTestId('vt-manage-save'))
  expect(panel.template().showOnlyDisciplines).toEqual(['all'])
  await choose('vt-prop-show-only', 'Each view’s own')
  fireEvent.click(screen.getByTestId('vt-manage-save'))
  expect(panel.template()).not.toHaveProperty('showOnlyDisciplines')
})

it('says nothing on a drafted detail, which has no objects to leave out', () => {
  open(run(modelOf('detail'), only('plumbing')))
  expect(notice()).toBeNull()
})

describe('objects with no clear discipline', () => {
  const box = () => screen.queryByTestId('vp-show-unidentified')
  // Check the name of this checkbox directly. Rebuilding every label's controls
  // across the full editor on each count update is very expensive in jsdom.
  const expectCount = (n: number) => waitFor(() => {
    expect(box()).toHaveAccessibleName(`Objects with no clear discipline (${n})`)
  }, LONG)
  const hide = { type: 'set_view_properties', viewId: 'v', props: { showOnlyUnidentified: false } }
  /** Walls filed under no discipline. */
  const withNobodys = (count: number, base = modelOf()) => {
    const m = run(base, ...Array.from({ length: count }, (_, i) => ({ type: 'create_element', elementId: `w${i}`, kind: 'wall', levelId: 'l', placement: { kind: 'line', start: { x: 0, y: i * 1000 }, end: { x: 4000, y: i * 1000 } } })))
    return { ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, el]) => [id, el.kind === 'wall' ? { ...el, partition: { ...el.partition, discipline: 'general' } } : el])) } as ModelState
  }

  it.each(['light', 'dark'] as const)('have a box under Show only that says how many there are and hides them (%s)', async (scheme) => {
    const panel = open(withNobodys(3), true, scheme)
    expect(box()).toBeNull()
    await choose('vp-show-only', 'Plumbing')
    await expectCount(3)
    expect(box()).toBeChecked()
    fireEvent.click(screen.getByTestId('vp-show-unidentified'))
    expect(panel.props()).toMatchObject({ showOnlyDisciplines: ['plumbing'], showOnlyUnidentified: false })
    expect(box()).not.toBeChecked()
    expect(notice()).toHaveTextContent('So are objects with no clear discipline (3).')
    fireEvent.click(screen.getByTestId('vp-show-unidentified'))
    expect(panel.props()?.showOnlyUnidentified).toBe(true)
    expect(notice()).toHaveTextContent('An object with no clear discipline still shows.')
    await choose('vp-show-only', 'Everything')
    expect([box(), panel.props()?.showOnlyUnidentified]).toEqual([null, undefined])
  })

  it('have no box when there are none, unless it is off', async () => {
    const none = run(modelOf(), only('plumbing'))
    const { result } = renderHook(() => useUnidentified(none, { showOnlyDisciplines: ['plumbing'] }, []))
    open(none)
    await waitFor(() => expect(result.current).toBe(0), LONG)
    expect(box()).toBeNull()
    cleanup()
    open(run(none, hide))
    await expectCount(0)
    expect(box()).not.toBeChecked()
  })

  it('are counted after the edit that asks for them, which never waits for it', async () => {
    open(withNobodys(2))
    await choose('vp-show-only', 'Plumbing')
    expect(notice()).toHaveTextContent('Shows only Plumbing')
    expect(box()).toBeNull()
    await expectCount(2)
    expect(box()).toBeChecked()
  })

  it('are counted a little at a time, and start over at the next edit', async () => {
    const props = { showOnlyDisciplines: ['plumbing'] }, first = withNobodys(3), wall = first.elements.w0 as (typeof first.elements)[string]
    let clock = 0, read = 0, at = 0, edit = () => {}
    // Each object read takes a millisecond, on any machine. The person's edit comes in while the first few are counted.
    const slow = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`s${i}`, Object.defineProperty({ ...wall, id: `s${i}` }, 'deleted', { get: () => { clock++; if (read++ === 0) setTimeout(() => act(() => { at = read; edit() })); return false } })]))
    const now = performance.now
    performance.now = () => clock
    try {
      const seen: unknown[] = []
      const { result, rerender } = renderHook(({ model }: { model: ModelState }) => { const n = useUnidentified(model, props, []); seen.push(n); return n }, { initialProps: { model: { ...first, elements: slow } as ModelState } })
      edit = () => rerender({ model: first })
      await waitFor(() => expect(result.current).toBe(3), LONG)
      expect(at).toBeGreaterThan(0)
      expect(at).toBeLessThan(2000)
      expect(read).toBe(at)
      expect(seen).not.toContain(2000)
    } finally { performance.now = now }
  })

  it('have a box without a number when edits keep coming, so that it can be turned off', () => {
    jest.useFakeTimers()
    try {
      const props = { showOnlyDisciplines: ['plumbing'] }, model = withNobodys(2), again = () => ({ ...model })
      const Box = ({ at }: { at: ModelState }) => <UnidentifiedField id="box" props={props} count={useUnidentified(at, props, [])} disabled={false} onChange={() => {}} />
      const { rerender } = render(<Box at={model} />), pass = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })
      for (let i = 0; i < 9; i++) { pass(200); rerender(<Box at={again()} />) }
      expect(screen.queryByTestId('box')).toBeNull()
      pass(200)
      expect(screen.getByLabelText('Objects with no clear discipline')).toBeEnabled()
      rerender(<Box at={again()} />)
      expect(screen.getByLabelText('Objects with no clear discipline')).toBeEnabled()
      pass(400)
      expect(screen.getByLabelText('Objects with no clear discipline (2)')).toBeEnabled()
    } finally { jest.useRealTimers() }
  })

  it('are the template’s to show or hide where it says so', async () => {
    open(run(withNobodys(2), only('plumbing'), ...template({ showOnlyUnidentified: false })))
    expect(box()).toBeDisabled()
    expect(box()).not.toBeChecked()
    expect(field()).toBeEnabled()
  })

  it('are saved in a template beside its Show only', async () => {
    const panel = open(run(modelOf(), ...template({ showOnlyDisciplines: ['plumbing'] })))
    fireEvent.click(screen.getByTestId('vp-template-manage'))
    const dialog = await screen.findByTestId('manage-view-templates-dialog')
    if (!within(dialog).queryByTestId('vt-prop-show-only')) fireEvent.click(within(dialog).getByTestId('vt-prop-group-toggle-discipline'))
    fireEvent.click(within(dialog).getByTestId('vt-prop-show-unidentified'))
    fireEvent.click(screen.getByTestId('vt-manage-save'))
    expect(panel.template()).toMatchObject({ showOnlyDisciplines: ['plumbing'], showOnlyUnidentified: false })
  })

  it('go into a template updated from a view that shows them, whatever the template said', () => {
    const panel = open(run(modelOf(), only('plumbing'), { type: 'create_view_template', viewTemplateId: 'vt', name: 'Pipes for site', locks: ['discipline'], props: { showOnlyDisciplines: ['structure'], showOnlyUnidentified: false } }))
    fireEvent.click(screen.getByTestId('vp-template-manage'))
    fireEvent.click(screen.getByTestId('vt-manage-sync-from-view'))
    expect(panel.template()).toMatchObject({ showOnlyDisciplines: ['plumbing'], showOnlyUnidentified: true })
  })

  describe('in linked files', () => {
    type File = Parameters<ReturnType<typeof linkedLeavesOut>>[0]
    const file = (proxies: number, wait: Promise<void> = Promise.resolve()) => ({ getItemsOfCategories: async () => { await wait; return { IFCBUILDINGELEMENTPROXY: Array.from({ length: proxies }, (_, i) => i), IFCWALL: [900_000] } }, getItemsIdsWithGeometry: async () => [...Array(proxies).keys(), 900_000], getItemsData: async (ids: readonly number[]) => ids.map(() => ({})) }) as unknown as File
    const references = [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }]
    let tell: (id: string, model: File | null, converted?: readonly number[]) => void, close: () => void
    const follow = (modelId = MODEL) => followLinkedFiles(modelId, { onReferencesChanged: (listener) => {
      tell = (id, model, converted = []) => act(() => listener(id, model as Parameters<typeof listener>[1], converted))
      return () => {}
    } })
    const ask = (referenceId: string, model: File, modelId = MODEL) => act(async () => { await linkedLeavesOut({ showOnlyDisciplines: ['plumbing'] }, undefined, { modelId, referenceId })(model) })
    const label = () => screen.getByText(/^Objects with no clear discipline/).textContent
    const says = (count: string) => waitFor(() => expect(label()).toBe(`Objects with no clear discipline${count}`), LONG)
    beforeEach(() => { close = follow() })
    afterEach(() => act(() => close()))

    it('are counted once each file the view shows is loaded', async () => {
      const one = file(4), two = file(1200)
      open(run(withNobodys(1), only('plumbing')), true, 'light', references)
      await says('')
      tell('one', one)
      await ask('one', one)
      expect(label()).toBe('Objects with no clear discipline')
      tell('two', two)
      await ask('two', two)
      expect(label()).toBe('Objects with no clear discipline (1,205)')
      cleanup()
      open(run(withNobodys(1), only('plumbing'), { type: 'set_view_properties', viewId: 'v', props: { references: { two: { visible: false } } } }), true, 'light', references)
      await says(' (5)')
    })

    it('count once when the model has its own copy', async () => {
      const one = file(4)
      open(run(withNobodys(1), only('plumbing')), true, 'light', [references[0] as (typeof references)[number]])
      tell('one', one)
      await ask('one', one)
      await says(' (5)')
      tell('one', one, [0, 1, 900_000])
      expect(label()).toBe('Objects with no clear discipline (3)')
      tell('one', one)
      expect(label()).toBe('Objects with no clear discipline (5)')
    })

    it('are forgotten with a file that is replaced, one still being read too, and with its model', async () => {
      let answer = () => {}
      const old = file(4), slow = file(70, new Promise((done) => { answer = done })), next = file(9)
      open(run(withNobodys(1), only('plumbing')), true, 'light', [references[0] as (typeof references)[number]])
      tell('one', old)
      await ask('one', old)
      await says(' (5)')
      tell('one', null)
      expect(label()).toBe('Objects with no clear discipline')
      tell('one', slow)
      const late = linkedLeavesOut({ showOnlyDisciplines: ['plumbing'] }, undefined, { modelId: MODEL, referenceId: 'one' })(slow)
      tell('one', null)
      tell('one', next)
      await act(async () => { answer(); await late })
      expect(label()).toBe('Objects with no clear discipline')
      await ask('one', next)
      expect(label()).toBe('Objects with no clear discipline (10)')
      // Another model with a link of the same id says nothing of this one.
      const other = follow('another model')
      tell('one', old)
      await ask('one', old, 'another model')
      expect(label()).toBe('Objects with no clear discipline (10)')
      act(other)
      act(() => close())
      expect(label()).toBe('Objects with no clear discipline')
    })
  })
})
