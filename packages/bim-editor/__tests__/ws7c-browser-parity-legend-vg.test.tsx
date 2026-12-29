/**
 * @jest-environment jsdom
 *
 * Verifies Batch 1 editor UX fixes:
 * 1. ViewPropertiesPanel removes the duplicate per-category `Hidden lines by category` block
 *    and points engineers cleanly to Visibility / Graphics (Categories).
 * 2. CategoryGraphicsTable deduplicates legacy load-only system aliases (`Cold water`, `Hot water`, `Gas`)
 *    in favour of canonical drawn systems (`Domestic cold water`, `Domestic hot water`, `Natural gas`)
 *    and enables working `Hidden` checkboxes across all model categories (view categories, classes, services).
 * 3. DrawingCanvas renders expanded structured calc tables and live legends with interactive hit-test
 *    bounds (`drawn-field_block`) and zero raw pipe-delimited text in the browser SVG.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  asElementId,
  asRevision,
  buildCategoryRegistry,
  DEFAULT_SETTINGS,
  executeCommand,
  firstPartyServiceRegistry,
  type Command,
  type ModelState,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'
import { CategoryGraphicsTable } from '../src/editor/graphics/CategoryGraphicsTable'
import { graphicsPatch, hiddenLineViewCategory } from '../src/editor/graphics/category-graphics-patch'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'

function makeEmptyModel(modelId: string): ModelState {
  return { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
}

function run(model: ModelState, ...cmds: Command[]): ModelState {
  let cur = model
  for (const cmd of cmds) {
    const res = executeCommand(cur, cmd)
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${JSON.stringify(res)}`)
    cur = res.model
  }
  return cur
}

// jsdom lacks ResizeObserver & scrollIntoView
beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = jest.fn()
  }
})

describe('Batch 1 Editor UX: Unified Visibility Graphics, Hidden Lines, and Browser Sheet Parity', () => {
  test('ViewPropertiesPanel removes redundant Hidden lines by category block and links to Visibility / Graphics', () => {
    const model = makeEmptyModel('m-vg-1')
    const view: ViewElement = {
      id: asElementId('v-plumb-1'),
      kind: 'view',
      name: 'Level 1 — Plumbing Plan',
      viewType: 'floor_plan',
      version: 0,
      authoredRev: {},
      cropMin: { x: 0, y: 0 },
      cropMax: { x: 10000, y: 10000 },
      props: {
        discipline: 'plumbing',
        visualStyle: 'hidden_line',
        showHiddenLines: false,
        hiddenLineCategories: ['pipe'],
      },
    }
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <ViewPropertiesPanel
            elements={{ ...model.elements, [view.id]: view }}
            view={view}
            canEdit
            blockedReason=""
            submit={jest.fn(() => null)}
            display="drawing"
            onDisplay={jest.fn()}
            onRename={jest.fn()}
            references={[]}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )

    // Redundant duplicate block is gone
    expect(screen.queryByTestId('vp-hidden-lines-by-category')).not.toBeInTheDocument()
    // View-level control and Visibility / Graphics jump link remain
    expect(screen.getByLabelText(/Show hidden lines/i)).toBeInTheDocument()
    const linkBtn = screen.getByTestId('vp-open-visibility-graphics')
    expect(linkBtn).toBeInTheDocument()
    expect(linkBtn).toHaveTextContent(/Visibility \/ Graphics \(Categories\).*1 active/i)
  })

  test('CategoryGraphicsTable deduplicates legacy load-only system rows and enables Hidden checkboxes across model categories', () => {
    const services = firstPartyServiceRegistry().rows
    const categories = buildCategoryRegistry({ services })
    const view: ViewElement = {
      id: asElementId('v-plumb-2'),
      kind: 'view',
      name: 'Plumbing Plan',
      viewType: 'floor_plan',
      version: 0,
      authoredRev: {},
      cropMin: { x: 0, y: 0 },
      cropMax: { x: 10000, y: 10000 },
      props: { discipline: 'plumbing', visualStyle: 'hidden_line', showHiddenLines: false, hiddenLineCategories: [] },
    }
    const onPatch = jest.fn(() => null)
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <CategoryGraphicsTable view={view} services={services} canEdit onPatch={onPatch} />
      </EditorHostProvider>,
    )

    // Canonical drawn systems are present
    expect(screen.getByTestId('graphics-row-pipe')).toBeInTheDocument()
    expect(screen.getByTestId('graphics-row-service:domestic_cold_water')).toBeInTheDocument()
    expect(screen.getByTestId('graphics-row-service:domestic_hot_water')).toBeInTheDocument()
    expect(screen.getByTestId('graphics-row-service:natural_gas')).toBeInTheDocument()

    // Duplicate legacy load-only aliases are filtered out
    expect(screen.queryByTestId('graphics-row-service:cold_water')).not.toBeInTheDocument()
    expect(screen.queryByTestId('graphics-row-service:hot_water')).not.toBeInTheDocument()
    expect(screen.queryByTestId('graphics-row-service:gas')).not.toBeInTheDocument()

    // Hidden column checkboxes exist across view categories, class subcategories, AND drawn services (not just 1 of 16!)
    expect(screen.getByTestId('graphics-hidden-pipe')).toBeInTheDocument()
    expect(screen.getByTestId('graphics-hidden-mep.plumbing_fixture')).toBeInTheDocument()
    expect(screen.getByTestId('graphics-hidden-service:domestic_cold_water')).toBeInTheDocument()
    expect(screen.getByTestId('graphics-hidden-service:natural_gas')).toBeInTheDocument()

    // Clicking Hidden on a plumbing fixture class row toggles hiddenLineCategories via its governing view category ('equipment')
    fireEvent.click(screen.getByTestId('graphics-hidden-mep.plumbing_fixture'))
    expect(onPatch).toHaveBeenCalledWith(
      { hiddenLineCategories: ['equipment'] },
      expect.stringMatching(/dash hidden/i),
    )

    // Clicking Hidden on a service row toggles hiddenLineCategories via 'pipe'
    fireEvent.click(screen.getByTestId('graphics-hidden-service:domestic_cold_water'))
    expect(onPatch).toHaveBeenCalledWith(
      { hiddenLineCategories: ['pipe'] },
      expect.stringMatching(/dash hidden/i),
    )

    // Verify helper directly + global showHiddenLines uncheck transition
    expect(hiddenLineViewCategory('mep.plumbing_fixture', categories, services)).toBe('equipment')
    expect(hiddenLineViewCategory('service:domestic_cold_water', categories, services)).toBe('pipe')
    expect(hiddenLineViewCategory('drafting:detail_lines', categories, services)).toBeNull()
    const uncheckFromGlobal = graphicsPatch(
      { props: { showHiddenLines: true } },
      'service:domestic_cold_water',
      { field: 'hiddenLines', value: false },
      categories,
      services,
    )
    expect(uncheckFromGlobal.showHiddenLines).toBe(false)
    expect(uncheckFromGlobal.hiddenLineCategories).not.toContain('pipe')
    expect(uncheckFromGlobal.hiddenLineCategories).toContain('duct')
  })

  test('DrawingCanvas renders expanded calc table and live Legend with clickable hit-test boxes and zero raw pipe text', () => {
    let model = makeEmptyModel('m-canvas-parity')
    model = run(
      model,
      { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
      {
        type: 'route_run',
        idPrefix: 'cw',
        levelId: 'L1',
        domain: 'pipe',
        size: { shape: 'pipe', nominalMm: 25.4, material: 'copper' },
        elevationMm: 500,
        system: { id: 'sys-cw', kind: 'domestic_cold_water', name: 'Domestic Cold Water' },
        points: [
          { x: 0, y: 1000 },
          { x: 2000, y: 1000 },
        ],
      },
      { type: 'create_sheet', sheetId: 'sheet-p101', number: 'P-101', name: 'WATER PLAN & CALCS' },
      {
        type: 'add_field_block',
        itemId: 'blk-calc',
        sheetId: 'sheet-p101',
        at: { x: 265, y: 315 },
        textSize: 1.85,
        block: {
          title: 'WATER PRESSURE LOSS CALCULATION',
          template: [
            'Line | Value | Unit | How',
            'Supply pressure | 65 | psi | from the model',
            'Friction factor | 0.02 |  | typed',
            'Result: Residual = 42 psi',
            'PASS: Adequate pressure',
          ].join('\n'),
        },
      },
      {
        type: 'add_field_block',
        itemId: 'blk-legend',
        sheetId: 'sheet-p101',
        at: { x: 40, y: 40 },
        block: {
          title: 'PLUMBING LEGEND',
          template: 'Live Legend',
          table: { kind: 'legend', discipline: 'plumbing' },
        },
      },
    )

    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    const { container } = render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <DrawingCanvas
            target={{ kind: 'sheet', sheetId: 'sheet-p101' }}
            model={model}
            sheetTitle={{ projectName: 'Canvas Parity', projectNumber: '2026-001', firmName: 'PermitZIP' }}
            canEdit
            blockedReason=""
            submit={jest.fn(() => null)}
            onOpenView={jest.fn()}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )

    // Both the expanded calc table AND live legend have clickable hit-test overlays on the sheet!
    const fieldBlockHits = screen.getAllByTestId('drawn-field_block')
    expect(fieldBlockHits).toHaveLength(2)
    const ids = fieldBlockHits.map((el) => el.getAttribute('data-item-id')).sort()
    expect(ids).toEqual(['blk-calc', 'blk-legend'])

    // Browser SVG renders formatted table & live legend — zero raw pipe-delimited lines!
    const html = container.innerHTML
    expect(html).toContain('WATER PRESSURE LOSS CALCULATION')
    expect(html).toContain('SYSTEM LINE LEGEND')
    expect(html).toContain('DOMESTIC COLD WATER')
    expect(html).not.toContain('LINE | VALUE | UNIT | HOW')
    expect(html).not.toContain('| |')
  })
})
