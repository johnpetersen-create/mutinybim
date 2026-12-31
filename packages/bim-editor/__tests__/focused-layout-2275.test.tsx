/** @jest-environment jsdom */
/**
 * #2275: the Focused layout. Tab visibility follows the model's trades, More
 * tabs lists the hidden ones and shows a picked one for the visit, the choice
 * is saved with the person's layout, the Project hub folds empty sections,
 * and F9 still hides everything on top of either layout.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Pencil from 'lucide-react/icons/pencil'
import { bindModelPacks, contribute, definePack, PackSet, unbindModelPacks } from '@permitzip/bim-kernel/packs'
import { registerAddonContributions } from '../src/editor/contributions/registry'
import { useRibbonFocus } from '../src/editor/layout/use-focused-ribbon'
import { CLASS_POINT, DEFAULT_SETTINGS, asRevision, disciplinesInUse, executeCommand, withUpgradePolicy, type ModelState } from '@permitzip/bim-kernel'
import { Ribbon } from '../src/editor/ribbon/Ribbon'
import { ToolDock } from '../src/editor/ribbon/Studio'
import { Appearance } from '../src/editor/ribbon/Appearance'
import { TooltipProvider } from '../src/ui/tooltip'
import { LayoutPrefsProviderFrom, WORKSPACE_SURFACE, useLayoutPrefs } from '../src/editor/layout/LayoutPrefsProvider'
import { FocusButton, WorkspaceBand, WorkspaceProvider } from '../src/editor/layout/Workspace'
import { FOCUSED_CORE_TABS, FOCUSED_PRESET_KEY_PREFIX, FOCUSED_ROLE_PRESETS, createUsedDisciplinesSelector, focusedHubItems, focusedTabs, parseFocusedPreset, readFocusedPresetFromCollapsed, sameDisciplines, withFocusedPresetInCollapsed } from '../src/editor/layout/focused-layout'
import { ModelStore, type ModelSnapshot } from '../src/editor/model-store'
import { ProjectHub } from '../src/editor/SurfaceRail'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import type { RibbonTab } from '../src/editor/ribbon/types'

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = jest.fn()
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
})

const command = (id: string) => ({ id, label: id, description: id, icon: Pencil, run: () => {}, testId: `cmd-${id}` })
const plain = (id: string, label = id): RibbonTab => ({ id, label, groups: [{ id: `${id}-g`, label, commands: [command(`${id}-c`)] }] })
const trade = (id: string, label = id): RibbonTab => ({ id, label, groups: [{ id: `${id}-g`, label, section: 'create', commands: [command(`${id}-c`)] }] })

const TABS: readonly RibbonTab[] = [
  plain('model', 'Model'), plain('annotate', 'Annotate'), plain('modify', 'Modify'), plain('views', 'Views'), plain('sheets', 'Sheets'),
  trade('architecture', 'Architecture'), trade('plumbing', 'Plumbing'), trade('electrical', 'Electrical'), trade('thirdparty', 'Landscape'),
  plain('manage', 'Manage'),
]
const DISCIPLINE = new Map([['architecture', 'architecture'], ['plumbing', 'plumbing'], ['electrical', 'electrical']])
const ids = (tabs: readonly RibbonTab[]) => tabs.map((t) => t.id)
const split = (over: Partial<Parameters<typeof focusedTabs>[0]> = {}) =>
  focusedTabs({ tabs: TABS, layout: 'focused', used: [], tabDiscipline: DISCIPLINE, revealed: new Set(), active: 'model', ...over })

describe('focusedTabs', () => {
  it('Full shows every tab and lists nothing under More tabs', () => {
    expect(split({ layout: 'full' })).toEqual({ shown: TABS, more: [] })
  })

  it('a blank model keeps the five core tabs; trades it does not draw and Manage go under More tabs, in ribbon order', () => {
    const { shown, more } = split({ used: [] })
    expect(ids(shown)).toEqual(['model', 'annotate', 'modify', 'views', 'sheets', 'thirdparty'])
    expect(ids(more)).toEqual(['architecture', 'plumbing', 'electrical', 'manage'])
    expect([...FOCUSED_CORE_TABS]).toEqual(['model', 'annotate', 'modify', 'views', 'sheets'])
  })

  it("shows a trade's tab exactly when the model draws its discipline", () => {
    expect(ids(split({ used: ['plumbing'] }).shown)).toContain('plumbing')
    expect(ids(split({ used: ['plumbing'] }).more)).toEqual(['architecture', 'electrical', 'manage'])
    // A discipline no tab declares shows nothing extra.
    expect(ids(split({ used: ['general', 'documentation'] }).more)).toEqual(['architecture', 'plumbing', 'electrical', 'manage'])
  })

  it('keeps the open tab, a picked tab and a contextual tab in view', () => {
    expect(ids(split({ active: 'electrical' }).shown)).toContain('electrical')
    expect(ids(split({ revealed: new Set(['manage']) }).shown)).toContain('manage')
    const contextual: RibbonTab = { ...plain('selection', 'Wall'), contextual: true }
    expect(ids(focusedTabs({ tabs: [...TABS, contextual], layout: 'focused', used: [], tabDiscipline: DISCIPLINE, revealed: new Set(), active: 'model' }).shown)).toContain('selection')
  })

  it("keeps an add-on's trade tab whose UI data names no discipline, since nothing says it is unused", () => {
    expect(ids(split({ tabDiscipline: new Map() }).shown)).toEqual(expect.arrayContaining(['architecture', 'plumbing', 'electrical', 'thirdparty']))
  })

  it('hides nothing while the model is not known yet', () => {
    expect(split({ used: null })).toEqual({ shown: TABS, more: [] })
  })
})

describe('focusedHubItems', () => {
  const items = [
    { id: 'pull-requests', count: null },
    { id: 'storybook', count: 0 },
    { id: 'schedule', count: 3 },
    { id: 'pricing', count: null },
    { id: 'governance', count: 0 },
  ] as const
  it('Full shows every section', () => {
    expect(focusedHubItems(items, 'full', null)).toEqual({ shown: items, more: [] })
  })
  it('Focused folds only counts of exactly zero; no count, a count still loading and the open section stay', () => {
    const { shown, more } = focusedHubItems(items, 'focused', null)
    expect(shown.map((i) => i.id)).toEqual(['pull-requests', 'schedule', 'pricing'])
    expect(more.map((i) => i.id)).toEqual(['storybook', 'governance'])
    expect(focusedHubItems(items, 'focused', 'storybook').shown.map((i) => i.id)).toContain('storybook')
    expect(focusedHubItems([{ id: 'schedule', count: 1 }], 'focused', null).more).toEqual([])
  })
})

function apply(model: ModelState, cmd: Parameters<typeof executeCommand>[1]): { model: ModelState; changed: Set<string> } {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd))
  if (!res.ok) throw new Error(res.error.message)
  const next = { ...res.model, revision: asRevision(model.revision + 1) }
  const changed = new Set<string>()
  for (const id of new Set([...Object.keys(model.elements), ...Object.keys(next.elements)])) if (model.elements[id] !== next.elements[id]) changed.add(id)
  return { model: next, changed }
}
const full = (m: ModelState) => disciplinesInUse(m.elements).disciplines.map((d) => d.discipline).sort()

describe('createUsedDisciplinesSelector', () => {
  it('follows edits one by one and always agrees with a full recount', () => {
    const select = createUsedDisciplinesSelector()
    expect(select({ model: null, changedIds: null, shapes: '', version: 0 }, undefined)).toBeNull()
    let model: ModelState = { modelId: 'f2275', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
    let version = 1
    let prev = select({ model, changedIds: null, shapes: '', version }, undefined)
    expect(prev).toEqual([])
    const steps: Parameters<typeof executeCommand>[1][] = [
      { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
      { type: 'create_element', elementId: 'w1', kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } },
      { type: 'delete_elements', ids: ['w1'] },
    ] as never
    for (const step of steps) {
      const next = apply(model, step)
      model = next.model
      version += 1
      const snap: ModelSnapshot = { model, changedIds: next.changed, shapes: '', version }
      const got = select(snap, prev ?? undefined)
      expect(got).toEqual(full(model))
      // The same list keeps the same array, so the ribbon does not redraw.
      if (prev && sameDisciplines(prev, got)) expect(got).toBe(prev)
      prev = got
    }
    // A wall came and went: its discipline came and went with it.
    expect(prev).toEqual(full(model))
  })

  it('recounts from scratch after a skipped snapshot or another model', () => {
    const select = createUsedDisciplinesSelector()
    const empty: ModelState = { modelId: 'a', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
    select({ model: empty, changedIds: null, shapes: '', version: 1 }, undefined)
    const withLevel = apply(empty, { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 } as never).model
    // Version 5 does not follow 1, and changedIds claims nothing changed: only a recount sees the level.
    expect(select({ model: withLevel, changedIds: new Set(), shapes: '', version: 5 }, [])).toEqual(full(withLevel))
    const other = { ...withLevel, modelId: 'b' }
    expect(select({ model: other, changedIds: new Set(), shapes: '', version: 6 }, undefined)).toEqual(full(other))
  })
})

function memoryPort(saved: { surface: string; collapsed: Record<string, boolean>; widthPx: number | null }[] = []) {
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response
  const save = jest.fn(async (input: { surface: string; collapsed: Record<string, boolean>; widthPx: number | null }) => {
    saved = [...saved.filter((s) => s.surface !== input.surface), input]
    return json({ ok: true })
  })
  return { port: { read: async () => json({ surfaces: saved }), save }, save, saved: () => saved }
}

function LayoutProbe() {
  const { layout, status } = useLayoutPrefs()
  return <output data-testid="layout">{status}:{layout}</output>
}

describe('the Layout choice', () => {
  afterEach(() => jest.useRealTimers())

  it('is Full by default, saves Focused with the workspace layout, and reads it back on the next visit', async () => {
    const mem = memoryPort()
    const first = render(
      <TooltipProvider>
        <LayoutPrefsProviderFrom port={mem.port as never}>
          <LayoutProbe />
          <Appearance />
        </LayoutPrefsProviderFrom>
      </TooltipProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:full'))
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }))
    const group = await screen.findByTestId('appearance-layout')
    fireEvent.click(within(group).getByTestId('layout-focused'))
    expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused')
    await waitFor(() => expect(mem.save).toHaveBeenCalled(), { timeout: 3000 })
    expect(mem.save.mock.calls.at(-1)?.[0]).toMatchObject({ surface: WORKSPACE_SURFACE, collapsed: { focused: true } })
    first.unmount()

    render(
      <LayoutPrefsProviderFrom port={mem.port as never}>
        <LayoutProbe />
      </LayoutPrefsProviderFrom>,
    )
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
  })

  it('a saved workspace row without the key, or with it false, is Full', async () => {
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: false }, widthPx: null }])
    render(
      <LayoutPrefsProviderFrom port={mem.port as never}>
        <LayoutProbe />
      </LayoutPrefsProviderFrom>,
    )
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:full'))
  })
})

describe('the ribbon in Focused', () => {
  async function focusedRibbon(used: readonly string[] | null, onValueChange = jest.fn()) {
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true }, widthPx: null }])
    const ui = (value: string) => (
      <TooltipProvider>
        <WorkspaceProvider>
          <LayoutPrefsProviderFrom port={mem.port as never}>
            <LayoutProbe />
            <FocusButton />
            <WorkspaceBand>
              <Ribbon tabs={TABS} value={value} onValueChange={onValueChange} focus={{ used, tabDiscipline: DISCIPLINE }} />
            </WorkspaceBand>
          </LayoutPrefsProviderFrom>
        </WorkspaceProvider>
      </TooltipProvider>
    )
    const view = render(ui('model'))
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    return { ...view, ui, onValueChange }
  }

  it('shows only the core tabs on a blank model and lists the rest under More tabs; picking one opens it for the visit', async () => {
    const { onValueChange, rerender, ui } = await focusedRibbon([])
    const tabs = within(screen.getByTestId('ribbon-tabs'))
    expect(tabs.queryByTestId('ribbon-tab-plumbing')).not.toBeInTheDocument()
    expect(tabs.queryByTestId('ribbon-tab-manage')).not.toBeInTheDocument()
    expect(tabs.getByTestId('ribbon-tab-model')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('ribbon-disciplines'), { key: 'ArrowDown' })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('More tabs')).toBeInTheDocument()
    expect(within(menu).getAllByTestId(/^ribbon-more-tab-/).map((n) => n.dataset.testid)).toEqual(['ribbon-more-tab-architecture', 'ribbon-more-tab-plumbing', 'ribbon-more-tab-electrical', 'ribbon-more-tab-manage'])
    fireEvent.click(within(menu).getByTestId('ribbon-more-tab-manage'))
    expect(onValueChange).toHaveBeenLastCalledWith('manage')
    // Picked once, it stays after the person moves to another tab.
    rerender(ui('model'))
    expect(within(screen.getByTestId('ribbon-tabs')).getByTestId('ribbon-tab-manage')).toBeInTheDocument()
  })

  it("shows a trade's tab once the model draws it", async () => {
    await focusedRibbon(['plumbing'])
    // Two trades shown (Plumbing, and the add-on tab with no declared discipline): they sit in the Disciplines menu.
    fireEvent.keyDown(screen.getByTestId('ribbon-disciplines'), { key: 'ArrowDown' })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: /Plumbing/ })).toBeInTheDocument()
    expect(within(menu).queryByTestId('ribbon-more-tab-plumbing')).not.toBeInTheDocument()
    expect(within(menu).getByTestId('ribbon-more-tab-electrical')).toBeInTheDocument()
  })

  it('F9 still hides the ribbon on top of Focused and brings it back', async () => {
    await focusedRibbon([])
    expect(screen.getByTestId('ribbon')).toBeVisible()
    act(() => {
      fireEvent.keyDown(window, { key: 'F9' })
    })
    expect(screen.getByTestId('ribbon').parentElement).toHaveClass('hidden')
    act(() => {
      fireEvent.keyDown(window, { key: 'F9' })
    })
    expect(screen.getByTestId('ribbon').parentElement).toHaveClass('contents')
    expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused')
  })

  it('a ribbon given no focus (another surface) shows every tab even when the person chose Focused', async () => {
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true }, widthPx: null }])
    render(
      <TooltipProvider>
        <LayoutPrefsProviderFrom port={mem.port as never}>
          <LayoutProbe />
          <Ribbon tabs={TABS} value="model" onValueChange={() => {}} />
        </LayoutPrefsProviderFrom>
      </TooltipProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    expect(within(screen.getByTestId('ribbon-tabs')).getByTestId('ribbon-tab-manage')).toBeInTheDocument()
    // Nor does it offer a Layout choice it would not follow.
    expect(screen.queryByRole('button', { name: 'Appearance' })).toBeNull()
  })

  it('the classic ribbon of the Building Model offers the Layout choice, without the palette a Studio window has', async () => {
    await focusedRibbon([])
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }))
    expect(await screen.findByTestId('appearance-layout')).toBeInTheDocument()
    expect(screen.queryByText('Workspace palette')).toBeNull()
    expect(screen.getByTestId('layout-focused')).toHaveAttribute('data-state', 'on')
  })
})

describe('the Project hub in Focused', () => {
  function hub(collapsed: Record<string, boolean>) {
    const store = new ModelStore()
    store.publish({ modelId: 'f2275-hub', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, null)
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed, widthPx: null }])
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <LayoutPrefsProviderFrom port={mem.port as never}>
            <LayoutProbe />
            <ProjectHub store={store} projectId="f2275-hub" open={{ kind: 'view', id: 'none' } as never} onOpen={() => {}} />
          </LayoutPrefsProviderFrom>
        </TooltipProvider>
      </EditorHostProvider>,
    )
  }

  it('folds the empty sections of a blank model under More, which opens them', async () => {
    hub({ focused: true })
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    const more = screen.getByTestId('rail-hub-more')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('rail-hub-storybook')).not.toBeVisible()
    fireEvent.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('rail-hub-storybook')).toBeVisible()
  })

  it('shows every section in Full', async () => {
    hub({})
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:full'))
    expect(screen.queryByTestId('rail-hub-more')).not.toBeInTheDocument()
    expect(screen.getByTestId('rail-hub-storybook')).toBeVisible()
  })
})

it('responds to a trade registration and removal without a model edit', async () => {
  const store = new ModelStore()
  store.publish({ modelId: 'blank', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, null)
  const tabs = [trade('late')]
  function LateTab() {
    const { layout } = useLayoutPrefs()
    const split = focusedTabs({ ...useRibbonFocus(store), layout, tabs, active: 'model', revealed: new Set() })
    return <output data-testid="late">{layout}:{split.more.length ? 'more' : 'shown'}</output>
  }
  const { port } = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true }, widthPx: null }])
  render(<LayoutPrefsProviderFrom port={port}><LateTab /></LayoutPrefsProviderFrom>)
  await waitFor(() => expect(screen.getByTestId('late')).toHaveTextContent('focused:shown'))
  let remove = () => {}
  act(() => {
    remove = registerAddonContributions({
      ribbon: [{ kind: 'ribbon-tab', id: 'late', addon: 'late', label: 'Late', discipline: 'mechanical', applies: () => true, load: async () => ({ build: () => null }) }],
      components: [],
    })
  })
  try {
    expect(screen.getByTestId('late')).toHaveTextContent('focused:more')
  } finally {
    act(() => remove())
  }
  expect(screen.getByTestId('late')).toHaveTextContent('focused:shown')
})

it('uses model packs and recounts unchanged placements after type, system or registry edits', () => {
  const pack = definePack({ id: 'xy', name: 'Drainage', kernel: '^1.2.0', version: '1.0.0' }, [
    contribute(CLASS_POINT, [
      { id: 'xy.pad', label: 'Pump base', parent: 'arch.slab', discipline: 'mechanical', recognize: { elementKinds: ['slab'], where: [{ path: 'param.xy.base', op: 'equals', value: 'pump' }] } },
      { id: 'xy.pipe', label: 'Storm pipe', parent: 'mep.pipe', discipline: 'civil', recognize: { elementKinds: ['run_segment'], where: [{ path: 'system.systemKind', op: 'equals', value: 'xy.storm' }] } },
    ]),
  ])
  const select = createUsedDisciplinesSelector()
  const modelId = 'focus-pinned-model'
  const pad = { id: 'pad', kind: 'slab', typeId: 'type' }
  const pipe = { id: 'pipe', kind: 'run_segment', systemId: 'sys', domain: 'pipe' }
  function step(version: number, changed: string[], base: string, systemKind: string) {
    const elements = { pad, pipe, type: { id: 'type', kind: 'element_type', values: { 'xy.base': base } }, sys: { id: 'sys', kind: 'mep_system', systemKind } } as unknown as ModelState['elements']
    const model = { modelId, elements, revision: asRevision(version), connections: [], settings: DEFAULT_SETTINGS }
    return select({ model, changedIds: new Set(changed), shapes: '', version }, undefined)
  }
  const baseline = step(1, [], 'pump', 'xy.storm')
  expect(baseline).not.toContain('civil')
  bindModelPacks(modelId, PackSet.create([pack]))
  try {
    expect(step(2, [], 'pump', 'xy.storm')).toEqual(expect.arrayContaining(['mechanical', 'civil']))
    expect(step(3, ['type'], 'empty', 'xy.storm')).not.toContain('mechanical')
    expect(step(4, ['sys'], 'empty', 'sanitary')).not.toContain('civil')
    expect(step(5, ['type', 'sys'], 'pump', 'xy.storm')).toEqual(expect.arrayContaining(['mechanical', 'civil']))
  } finally {
    unbindModelPacks(modelId)
  }
  expect(step(6, [], 'pump', 'xy.storm')).toEqual(baseline)
})

describe('the More tabs hint (where did it go?)', () => {
  function ribbonWith(mem: ReturnType<typeof memoryPort>, onValueChange = jest.fn()) {
    const view = render(
      <TooltipProvider>
        <LayoutPrefsProviderFrom port={mem.port as never}>
          <LayoutProbe />
          <Ribbon tabs={TABS} value="model" onValueChange={onValueChange} focus={{ used: [], tabDiscipline: DISCIPLINE }} />
        </LayoutPrefsProviderFrom>
      </TooltipProvider>,
    )
    return { ...view, onValueChange }
  }
  async function search(tool: string) {
    act(() => {
      fireEvent.keyDown(window, { key: '/' })
    })
    const input = await screen.findByPlaceholderText('Find a tool…')
    fireEvent.change(input, { target: { value: tool } })
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(tool) }))
    await waitFor(() => expect(screen.queryByPlaceholderText('Find a tool…')).toBeNull())
  }

  it('shows once in Focused when search opens a hidden tab, says where it lives, and never again once dismissed', async () => {
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true }, widthPx: null }])
    const first = ribbonWith(mem)
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    // A tab on the ribbon raises nothing.
    await search('model-c')
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()

    await search('electrical-c')
    expect(first.onValueChange).toHaveBeenLastCalledWith('electrical')
    const hint = screen.getByTestId('ribbon-more-tabs-hint')
    expect(hint).toHaveAttribute('role', 'status')
    expect(hint).toHaveTextContent(/Electrical is under More tabs/)
    fireEvent.click(within(hint).getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()
    await waitFor(() => expect(mem.saved().find((s) => s.surface === WORKSPACE_SURFACE)?.collapsed).toEqual({ focused: true, 'more-tabs-hint-seen': true }), { timeout: 3000 })

    // Another hidden tab this visit: no hint.
    await search('plumbing-c')
    expect(first.onValueChange).toHaveBeenLastCalledWith('plumbing')
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()
    first.unmount()

    // Nor on the next visit: the dismissal was saved with the layout.
    ribbonWith(mem)
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    await search('manage-c')
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()
  })

  it("in the Building Model's tool dock it floats beside the dock and names the Trades menu", async () => {
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true }, widthPx: null }])
    const onValueChange = jest.fn()
    render(
      <TooltipProvider>
        <LayoutPrefsProviderFrom port={mem.port as never}>
          <LayoutProbe />
          <ToolDock tabs={TABS} value="model" onValueChange={onValueChange} quick={[]} openLibrary={() => {}} focus={{ used: [], tabDiscipline: DISCIPLINE }} />
        </LayoutPrefsProviderFrom>
      </TooltipProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    await search('manage-c')
    expect(onValueChange).toHaveBeenLastCalledWith('manage')
    const hint = screen.getByTestId('ribbon-more-tabs-hint')
    expect(hint).toHaveTextContent(/Manage is under More tabs in the Trades menu/)
    expect(screen.getByTestId('ribbon-more-tabs-hint-anchor')).toContainElement(hint)
    // The shared bim-ui controls (themed by --mutiny-*), not the editor's legacy copies.
    for (const name of ['Show every tab', 'Got it']) expect(within(hint).getByRole('button', { name }).className).not.toMatch(/bg-background|--radius-md|hover:bg-muted/)
    expect(hint.className).not.toMatch(/group\/alert/)
    fireEvent.click(within(hint).getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()
  })

  it('leaves with the dock when a part or shape editor hides the model chrome, and comes back with it', async () => {
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true }, widthPx: null }])
    const onValueChange = jest.fn()
    const ui = (chromeHidden: boolean) => (
      <TooltipProvider>
        <LayoutPrefsProviderFrom port={mem.port as never}>
          <LayoutProbe />
          <div className={chromeHidden ? 'hidden' : 'contents'} inert={chromeHidden}>
            <ToolDock tabs={TABS} value="model" onValueChange={onValueChange} quick={[]} openLibrary={() => {}} focus={{ used: [], tabDiscipline: DISCIPLINE }} chromeHidden={chromeHidden} />
          </div>
        </LayoutPrefsProviderFrom>
      </TooltipProvider>
    )
    const { rerender } = render(ui(false))
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    await search('manage-c')
    expect(screen.getByTestId('ribbon-more-tabs-hint')).toBeInTheDocument()
    // Manage's New part opens the part editor: the hint is portaled outside the hidden, inert chrome, so it must go too.
    rerender(ui(true))
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show every tab' })).toBeNull()
    rerender(ui(false))
    expect(screen.getByTestId('ribbon-more-tabs-hint')).toBeInTheDocument()
  })

  it('never shows in Full', async () => {
    const mem = memoryPort()
    const { onValueChange } = ribbonWith(mem)
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:full'))
    await search('electrical-c')
    expect(onValueChange).toHaveBeenLastCalledWith('electrical')
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()
  })

  it('Show every tab switches to Full and closes the hint for good', async () => {
    const mem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true }, widthPx: null }])
    ribbonWith(mem)
    await waitFor(() => expect(screen.getByTestId('layout')).toHaveTextContent('ready:focused'))
    await search('manage-c')
    fireEvent.click(within(screen.getByTestId('ribbon-more-tabs-hint')).getByRole('button', { name: 'Show every tab' }))
    expect(screen.getByTestId('layout')).toHaveTextContent('ready:full')
    expect(screen.queryByTestId('ribbon-more-tabs-hint')).toBeNull()
    // Every tab is back: Manage was under More tabs.
    expect(within(screen.getByTestId('ribbon-tabs')).getByTestId('ribbon-tab-manage')).toBeInTheDocument()
    await waitFor(() => expect(mem.saved().find((s) => s.surface === WORKSPACE_SURFACE)?.collapsed).toEqual({ focused: false, 'more-tabs-hint-seen': true }), { timeout: 3000 })
  })
})

describe('Focused role presets (#2275 step 2)', () => {
  const ROLE_TABS: readonly RibbonTab[] = [
    plain('model', 'Model'),
    plain('annotate', 'Annotate'),
    plain('modify', 'Modify'),
    plain('views', 'Views'),
    plain('sheets', 'Sheets'),
    trade('architecture', 'Architecture'),
    trade('structural', 'Structural'),
    trade('mechanical', 'Mechanical'),
    trade('electrical', 'Electrical'),
    trade('plumbing', 'Plumbing'),
    trade('sprinkler', 'Fire Sprinkler'),
    trade('civil', 'Civil'),
    trade('coordinate', 'Coordinate'),
    plain('manage', 'Manage'),
  ]
  const ROLE_DISCIPLINE = new Map<string, string>([
    ['architecture', 'architecture'],
    ['structural', 'structure'],
    ['mechanical', 'mechanical'],
    ['electrical', 'electrical'],
    ['plumbing', 'plumbing'],
    ['sprinkler', 'fire_protection'],
    ['civil', 'civil'],
    ['coordinate', 'coordination'],
  ])
  const splitRole = (over: Partial<Parameters<typeof focusedTabs>[0]> = {}) =>
    focusedTabs({ tabs: ROLE_TABS, layout: 'focused', used: [], tabDiscipline: ROLE_DISCIPLINE, revealed: new Set(), active: 'sheets', ...over })

  it('orders and filters tabs for reviewer, architect, mep, structural and civil presets', () => {
    const reviewer = splitRole({ preset: 'reviewer', active: 'sheets' })
    expect(ids(reviewer.shown)).toEqual(['sheets', 'views', 'annotate', 'coordinate'])
    expect(ids(reviewer.more)).toEqual(['model', 'modify', 'architecture', 'structural', 'mechanical', 'electrical', 'plumbing', 'sprinkler', 'civil', 'manage'])

    // Graceful fallback when an optional add-on (e.g. coordinate) is not loaded.
    const reviewerNoCoord = focusedTabs({
      tabs: ROLE_TABS.filter((t) => t.id !== 'coordinate'),
      layout: 'focused',
      preset: 'reviewer',
      used: [],
      tabDiscipline: ROLE_DISCIPLINE,
      revealed: new Set(),
      active: 'sheets',
    })
    expect(ids(reviewerNoCoord.shown)).toEqual(['sheets', 'views', 'annotate'])

    const architect = splitRole({ preset: 'architect', active: 'model' })
    expect(ids(architect.shown)).toEqual(['architecture', 'model', 'annotate', 'views', 'sheets', 'modify'])
    expect(ids(architect.more)).toEqual(['structural', 'mechanical', 'electrical', 'plumbing', 'sprinkler', 'civil', 'coordinate', 'manage'])

    const mep = splitRole({ preset: 'mep', active: 'views' })
    expect(ids(mep.shown)).toEqual(['mechanical', 'electrical', 'plumbing', 'sprinkler', 'coordinate', 'views', 'sheets', 'modify', 'annotate'])
    expect(ids(mep.more)).toEqual(['model', 'architecture', 'structural', 'civil', 'manage'])

    const structural = splitRole({ preset: 'structural', active: 'model' })
    expect(ids(structural.shown)).toEqual(['structural', 'model', 'views', 'sheets', 'modify', 'annotate'])
    expect(ids(structural.more)).toEqual(['architecture', 'mechanical', 'electrical', 'plumbing', 'sprinkler', 'civil', 'coordinate', 'manage'])

    const civil = splitRole({ preset: 'civil', active: 'views' })
    expect(ids(civil.shown)).toEqual(['civil', 'views', 'sheets', 'modify', 'annotate'])
    expect(ids(civil.more)).toEqual(['model', 'architecture', 'structural', 'mechanical', 'electrical', 'plumbing', 'sprinkler', 'coordinate', 'manage'])

    // Data-driven via tabDiscipline: a third-party tab declaring discipline 'site' joins civil without hardcoding its id.
    const customSite = trade('grading_addon', 'Grading')
    const civilWithSite = focusedTabs({
      tabs: [...ROLE_TABS, customSite],
      layout: 'focused',
      preset: 'civil',
      used: [],
      tabDiscipline: new Map([...ROLE_DISCIPLINE, ['grading_addon', 'site']]),
      revealed: new Set(),
      active: 'views',
    })
    expect(ids(civilWithSite.shown).slice(0, 2)).toEqual(['civil', 'grading_addon'])
  })

  it('preserves critical invariants: Full ignores preset; active, contextual and revealed tabs are never hidden', () => {
    expect(splitRole({ layout: 'full', preset: 'reviewer' })).toEqual({ shown: ROLE_TABS, more: [] })
    expect(splitRole({ layout: 'full', preset: 'mep' })).toEqual({ shown: ROLE_TABS, more: [] })

    // Active tab stays visible in reviewer even though it is an authoring tab; Sheets still leads.
    const activeModel = splitRole({ preset: 'reviewer', active: 'model' })
    expect(ids(activeModel.shown)).toEqual(['sheets', 'views', 'annotate', 'coordinate', 'model'])
    expect(ids(activeModel.more)).not.toContain('model')

    // Revealed tab and contextual selection tab stay visible.
    const contextual: RibbonTab = { ...plain('selection', 'Wall'), contextual: true }
    const withRevealed = focusedTabs({
      tabs: [...ROLE_TABS, contextual],
      layout: 'focused',
      preset: 'reviewer',
      used: null,
      tabDiscipline: ROLE_DISCIPLINE,
      revealed: new Set(['manage']),
      active: 'sheets',
    })
    expect(ids(withRevealed.shown)).toEqual(['sheets', 'views', 'annotate', 'coordinate', 'manage', 'selection'])
  })

  it('focusedHubItems elevates RFIs, issues, sheets and governance first in reviewer preset even when count is 0', () => {
    const items = [
      { id: 'storybook', count: 2 },
      { id: 'schedule', count: 0 },
      { id: 'pricing', count: 1 },
      { id: 'coordination', count: 0 },
      { id: 'governance', count: 0 },
      { id: 'versions', count: 0 },
    ] as const
    const reviewer = focusedHubItems(items, 'focused', null, 'reviewer')
    expect(reviewer.shown.map((i) => i.id)).toEqual(['coordination', 'governance', 'storybook', 'pricing'])
    expect(reviewer.more.map((i) => i.id)).toEqual(['schedule', 'versions'])

    // Full ignores preset and keeps default order.
    expect(focusedHubItems(items, 'full', null, 'reviewer')).toEqual({ shown: items, more: [] })

    // Auto keeps exact existing behavior.
    const auto = focusedHubItems(items, 'focused', null, 'auto')
    expect(auto.shown.map((i) => i.id)).toEqual(['storybook', 'pricing'])
    expect(auto.more.map((i) => i.id)).toEqual(['schedule', 'coordination', 'governance', 'versions'])

    // Also supports explicit questions/issues/sheets hub item ids.
    const customItems = [
      { id: 'versions', count: 3 },
      { id: 'sheets', count: 0 },
      { id: 'issues', count: 0 },
      { id: 'questions', count: 0 },
    ] as const
    expect(focusedHubItems(customItems, 'focused', null, 'reviewer').shown.map((i) => i.id)).toEqual(['questions', 'issues', 'sheets', 'versions'])
  })

  it('parses, persists and falls back to auto on corrupt or unknown saved preset values', () => {
    expect(FOCUSED_ROLE_PRESETS.map((p) => p.id)).toEqual(['auto', 'reviewer', 'architect', 'mep', 'structural', 'civil'])
    expect(parseFocusedPreset('reviewer')).toBe('reviewer')
    expect(parseFocusedPreset('unknown-role')).toBe('auto')
    expect(parseFocusedPreset(null)).toBe('auto')
    expect(parseFocusedPreset(42)).toBe('auto')

    expect(readFocusedPresetFromCollapsed(undefined)).toBe('auto')
    expect(readFocusedPresetFromCollapsed({ [`${FOCUSED_PRESET_KEY_PREFIX}bogus`]: true })).toBe('auto')
    expect(readFocusedPresetFromCollapsed({ [`${FOCUSED_PRESET_KEY_PREFIX}reviewer`]: false })).toBe('auto')
    expect(readFocusedPresetFromCollapsed({ [`${FOCUSED_PRESET_KEY_PREFIX}reviewer`]: 'yes' })).toBe('auto')
    expect(readFocusedPresetFromCollapsed({ focused: true, [`${FOCUSED_PRESET_KEY_PREFIX}mep`]: true })).toBe('mep')

    const withReviewer = withFocusedPresetInCollapsed({ focused: true }, 'reviewer')
    expect(withReviewer).toEqual({ focused: true, [`${FOCUSED_PRESET_KEY_PREFIX}reviewer`]: true })
    const switchedToMep = withFocusedPresetInCollapsed(withReviewer, 'mep')
    expect(switchedToMep).toEqual({ focused: true, [`${FOCUSED_PRESET_KEY_PREFIX}mep`]: true })
    expect(withFocusedPresetInCollapsed(switchedToMep, 'auto')).toEqual({ focused: true })
  })

  it('UI picker switches Focused -> Reviewer -> MEP -> Full, persists preset, updates Hub order, and Tool Search still finds hidden tabs', async () => {
    function PresetProbe() {
      const { layout, focusedPreset, status } = useLayoutPrefs()
      return <output data-testid="preset-probe">{status}:{layout}:{focusedPreset}</output>
    }
    const store = new ModelStore()
    store.publish({ modelId: 'f2275-presets', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, null)
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    const mem = memoryPort()
    const onValueChange = jest.fn()
    const renderWorkspace = (activeTab: string) => (
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <LayoutPrefsProviderFrom port={mem.port as never}>
            <PresetProbe />
            <Ribbon tabs={ROLE_TABS} value={activeTab} onValueChange={onValueChange} focus={{ used: [], tabDiscipline: ROLE_DISCIPLINE }} />
            <ProjectHub store={store} projectId="f2275-presets" open={{ kind: 'view', id: 'none' } as never} onOpen={() => {}} />
          </LayoutPrefsProviderFrom>
        </TooltipProvider>
      </EditorHostProvider>
    )

    const view = render(renderWorkspace('sheets'))
    await waitFor(() => expect(screen.getByTestId('preset-probe')).toHaveTextContent('ready:full:auto'))

    // Open Appearance -> switch to Focused -> Role presets appear -> choose Reviewer.
    fireEvent.click(screen.getByTestId('appearance'))
    expect(screen.queryByTestId('appearance-layout-presets')).toBeNull()
    fireEvent.click(await screen.findByTestId('layout-focused'))
    const presetGroup = await screen.findByTestId('appearance-layout-presets')
    fireEvent.click(within(presetGroup).getByTestId('layout-preset-reviewer'))
    expect(screen.getByTestId('preset-probe')).toHaveTextContent('ready:focused:reviewer')

    // Ribbon puts Sheets first and tucks Model & authoring trade tabs under More tabs.
    const tabIds = within(screen.getByTestId('ribbon-tabs')).getAllByRole('tab').map((t) => t.dataset.testid)
    expect(tabIds[0]).toBe('ribbon-tab-sheets')
    expect(tabIds).not.toContain('ribbon-tab-model')
    expect(tabIds).not.toContain('ribbon-tab-manage')

    // Project Hub elevates RFIs & Submittals first and keeps it visible even on a blank model (count 0).
    const hubNav = screen.getByRole('navigation', { name: 'Project hub sections' })
    const firstHubButton = within(hubNav).getAllByRole('button')[0]
    expect(firstHubButton).toHaveAttribute('data-testid', 'rail-hub-coordination')
    expect(screen.getByTestId('rail-hub-coordination')).toBeVisible()

    // Tool Search still finds hidden Electrical tool and shows the #3886 hint naming the preset.
    fireEvent.click(screen.getByTestId('appearance'))
    await waitFor(() => expect(screen.queryByTestId('appearance-layout-presets')).toBeNull())
    act(() => {
      fireEvent.keyDown(window, { key: '/' })
    })
    const searchInput = await screen.findByPlaceholderText('Find a tool…')
    fireEvent.change(searchInput, { target: { value: 'electrical-c' } })
    fireEvent.click(await screen.findByRole('option', { name: /electrical-c/ }))
    await waitFor(() => expect(onValueChange).toHaveBeenLastCalledWith('electrical'))
    const hint = screen.getByTestId('ribbon-more-tabs-hint')
    expect(hint).toHaveTextContent(/Electrical is under More tabs/)
    expect(hint).toHaveTextContent(/Reviewer/)

    // Persists preset across remount.
    await waitFor(() => expect(mem.saved().find((s) => s.surface === WORKSPACE_SURFACE)?.collapsed).toMatchObject({ focused: true, [`${FOCUSED_PRESET_KEY_PREFIX}reviewer`]: true }), { timeout: 3000 })

    // Switch to MEP preset: MEP trade tabs sit in Disciplines above More tabs, Architecture/Structural/Civil sit under More tabs.
    fireEvent.click(screen.getByTestId('appearance'))
    const mepButton = await screen.findByTestId('layout-preset-mep')
    fireEvent.click(mepButton)
    expect(screen.getByTestId('preset-probe')).toHaveTextContent('ready:focused:mep')
    fireEvent.click(screen.getByTestId('appearance'))
    await waitFor(() => expect(screen.queryByTestId('appearance-layout-presets')).toBeNull())
    fireEvent.keyDown(screen.getByTestId('ribbon-disciplines'), { key: 'ArrowDown' })
    const discMenu = await screen.findByRole('menu')
    expect(within(discMenu).getByRole('menuitem', { name: /Mechanical/ })).toBeInTheDocument()
    expect(within(discMenu).getByRole('menuitem', { name: /Electrical/ })).toBeInTheDocument()
    expect(within(discMenu).getByRole('menuitem', { name: /Plumbing/ })).toBeInTheDocument()
    expect(within(discMenu).getByTestId('ribbon-more-tab-architecture')).toBeInTheDocument()
    expect(within(discMenu).getByTestId('ribbon-more-tab-civil')).toBeInTheDocument()
    fireEvent.keyDown(discMenu, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    // Switch back to Full: restores every tab and hides preset selector.
    fireEvent.click(screen.getByTestId('appearance'))
    const layoutGroup = await screen.findByTestId('appearance-layout')
    fireEvent.click(within(layoutGroup).getByTestId('layout-full'))
    expect(screen.getByTestId('preset-probe')).toHaveTextContent('ready:full:mep')
    expect(screen.queryByTestId('appearance-layout-presets')).toBeNull()
    expect(within(screen.getByTestId('ribbon-tabs')).getByTestId('ribbon-tab-manage')).toBeInTheDocument()
    expect(within(screen.getByTestId('ribbon-tabs')).getByTestId('ribbon-tab-model')).toBeInTheDocument()
    view.unmount()

    // Remount with saved corrupt preset key -> falls back cleanly to auto.
    const corruptMem = memoryPort([{ surface: WORKSPACE_SURFACE, collapsed: { focused: true, [`${FOCUSED_PRESET_KEY_PREFIX}corrupt`]: true }, widthPx: null }])
    render(
      <LayoutPrefsProviderFrom port={corruptMem.port as never}>
        <PresetProbe />
      </LayoutPrefsProviderFrom>,
    )
    await waitFor(() => expect(screen.getByTestId('preset-probe')).toHaveTextContent('ready:focused:auto'))
  })
})
