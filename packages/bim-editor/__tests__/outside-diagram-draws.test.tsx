import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, type Command, DIAGRAM_GRAPH_POINT, DIAGRAM_LAYOUT_POINT, asElementId, asRevision, buildViewScene, modelIdsOf, viewportFrameSize, type DiagramGraphDef, type DiagramLayoutRow, type DiagramNode, diagramNodes, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { contribute, definePack, PackSet, withPackSet } from '@permitzip/bim-kernel/packs'
import { bindPinnedPacks, installOptInPacks, releasePinnedPacks } from '../src/contracts/building-model/installed-packs'
import { DiagramLayer } from '../src/editor/diagrams/DiagramLayer'
import { DiagramProperties } from '../src/editor/diagrams/DiagramProperties'

/** An opt-in add-on's own live diagram, on a model that pins the add-on. Every name here is made up. */
const KIND = 'zzloop.loop'
const tank = asElementId('tank')
const GRAPH: DiagramGraphDef = {
  kind: KIND,
  build: () => ({ roots: [{ id: tank, elementId: tank, kind: 'equipment', labelKind: 'equipment', name: 'TK-1', lines: [{ text: 'TK-1' }], levelId: null, service: 'loop', children: [] }], warnings: [], reads: [tank] }),
}
const LAYOUT: DiagramLayoutRow = {
  kind: KIND, label: 'Loop diagram', check: () => null, layout: () => ({ refused: 'drawn from the model' }),
  layoutGraph: () => ({
    items: [{ shape: 'polyline', points: [{ x: -50, y: -5 }, { x: 50, y: -5 }, { x: 50, y: 5 }, { x: -50, y: 5 }], closed: true, weight: 'medium', nodeId: tank }],
    extent: { min: { x: -50, y: -5 }, max: { x: 50, y: 5 } },
    nodes: [{ id: tank, name: 'TK-1', center: { x: 0, y: 0 }, depth: 0, kind: 'tank' }],
  }),
}
/** A tree: one pump feeds two tanks, drawn in the order the view's hints give. */
const TREE = 'zzloop.tree'
const treeNode = (id: string, children: DiagramNode[] = []): DiagramNode => ({ id: asElementId(id), elementId: asElementId(id), kind: 'equipment', labelKind: 'equipment', name: id, lines: [{ text: id }], levelId: null, service: 'loop', children })
const TREE_GRAPH: DiagramGraphDef = {
  kind: TREE,
  ui: { treeOrdering: true },
  build: (_elements, hints) => ({ roots: [treeNode('pump', (hints.order?.pump ?? ['tank-a', 'tank-b']).map((id) => treeNode(id)))], warnings: [], reads: [] }),
}
const TREE_LAYOUT: DiagramLayoutRow = {
  kind: TREE, label: 'Loop tree', check: () => null, layout: () => ({ refused: 'drawn from the model' }),
  layoutGraph: (graph) => {
    const nodes = diagramNodes(graph).map((n, i) => ({ id: n.id, name: n.name, center: { x: i * 50, y: 0 }, depth: 0, kind: 'tank' }))
    return {
      items: nodes.map(({ id, center: { x } }) => ({ shape: 'polyline' as const, points: [{ x: x - 9, y: -9 }, { x: x + 9, y: -9 }, { x: x + 9, y: 9 }, { x: x - 9, y: 9 }], closed: true, weight: 'medium' as const, nodeId: id })),
      extent: { min: { x: -9, y: -9 }, max: { x: 109, y: 9 } }, nodes,
    }
  },
}
const LOOP = definePack({ id: 'zzloop', name: 'Test loop diagrams', version: '1.0.0', kernel: '^1.12.0' }, [contribute(DIAGRAM_GRAPH_POINT, [GRAPH, TREE_GRAPH]), contribute(DIAGRAM_LAYOUT_POINT, [LAYOUT, TREE_LAYOUT])])

const view: ViewElement = { id: asElementId('v-loop'), kind: 'view', version: 1, authoredRev: {}, name: 'Loop', viewType: 'detail', cropMin: { x: 0, y: 0 }, cropMax: { x: 1, y: 1 }, props: { diagram: { kind: KIND } } }
const model: ModelState = { modelId: 'outside-diagram-model', revision: asRevision(1), elements: { [view.id]: view }, connections: [], settings: { ...DEFAULT_SETTINGS, packs: [{ id: 'zzloop', version: '1.0.0' }] } }

describe("an opt-in add-on's live diagram, opened as a view", () => {
  let undo: () => void
  beforeEach(() => { undo = installOptInPacks([LOOP]) })
  afterEach(() => { releasePinnedPacks(model.modelId); undo() })

  it('draws, and its symbols select their model elements', () => {
    bindPinnedPacks(model)
    expect(buildViewScene(model, view.id).scene.primitives.length).toBeGreaterThan(0)
    expect(modelIdsOf(model, view.id, 'node:tank')).toEqual(['tank'])
  })

  it('keeps its size as a frame on a sheet', () => {
    bindPinnedPacks(model)
    const frame = viewportFrameSize(model, view, 1)
    releasePinnedPacks(model.modelId)
    const drawnWithTheAddOn = withPackSet(PackSet.create([LOOP]), () => viewportFrameSize(model, view, 1))
    expect(frame).toEqual(drawnWithTheAddOn)
    expect(frame.x).toBeGreaterThan(100)
  })

  it('can be clicked and dragged, and its panel names the kind', () => {
    const shared = { model, view, selectedIds: [], canEdit: true, blockedReason: '', submit: () => null, onSelect: jest.fn() }
    render(<svg><DiagramLayer {...shared} toPaper={(p) => p} toDrawing={(p) => p} paperOf={() => null} hint={jest.fn()} /></svg>)
    expect(screen.getByTestId('diagram-node-tank')).toBeInTheDocument()
    render(<DiagramProperties {...shared} />)
    expect(screen.getAllByText('Loop diagram').length).toBeGreaterThan(0)
  })

  it('moves a symbol later under what feeds it, and the order is still there when the model is opened again', () => {
    let current: ModelState = { ...model, elements: { [view.id]: { ...view, props: { diagram: { kind: TREE } } } } }
    const submit = (command: Command) => {
      const done = executeCommand(current, command)
      if (!done.ok) return done.error.message
      current = done.model
      return null
    }
    const panel = () => {
      const open = current.elements[view.id] as ViewElement
      return <DiagramProperties model={current} view={open} selectedIds={['tank-a']} canEdit blockedReason="" submit={submit} onSelect={jest.fn()} />
    }
    render(panel())
    expect(screen.getByTestId('diagram-earlier')).toBeDisabled()
    fireEvent.click(screen.getByTestId('diagram-later'))
    cleanup()

    current = JSON.parse(JSON.stringify(current)) as ModelState
    expect((current.elements[view.id] as ViewElement).props?.diagram?.hints?.order).toEqual({ pump: ['tank-b', 'tank-a'] })
    render(panel())
    expect(screen.getByTestId('diagram-later')).toBeDisabled()
    expect(screen.getByTestId('diagram-earlier')).toBeEnabled()
  })
})
