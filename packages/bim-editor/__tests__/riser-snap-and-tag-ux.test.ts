import { asElementId, asRevision, tagLines, viewOnPaper, type BimElement, type DrawingItem, type ModelState, type RunSegment, type ViewElement, type ViewFrame } from '@permitzip/bim-kernel'
import { snapDiagramDrag, DIAGRAM_ALIGN_SNAP_MM, type DiagramRect } from '../src/editor/diagrams/diagram-snap'
import { computeRunTagSlideCommand } from '../src/editor/view-input/ModelDrawingLayer'
import { freeEndCommand, leaderAnchorCommand } from '../src/editor/views-sheets/tag-elbow/tag-elbow-commands'

function makeModel(modelId: string): { model: ModelState; elements: Record<string, BimElement> } {
  const elements: Record<string, BimElement> = {}
  const model: ModelState = {
    modelId,
    revision: asRevision(1),
    elements,
    connections: [],
    settings: {
      minStraightMm: 50,
      tapEndClearanceMm: 100,
      minTapSpacingMm: 150,
      connectorToleranceMm: 25,
    },
  }
  return { model, elements }
}

describe('Riser alignment snapping (snapDiagramDrag)', () => {
  const wc1: DiagramRect = { id: 'wc-1', x: 20, y: 100, w: 12, h: 10 }
  const stackA: DiagramRect = { id: 'stack-a', x: 60, y: 40, w: 8, h: 12 }
  const wc3: DiagramRect = { id: 'wc-3', x: 58, y: 112, w: 12, h: 10 }

  test('snaps horizontally to neighboring fixture row and vertically to stack column with guides', () => {
    // Drag WC-3 close to WC-1's Y row (diff 1.5 mm) and Stack A's center X (64 vs 64 + 1.2)
    const res = snapDiagramDrag(wc3, { x: 1.2, y: -10.5 }, [wc1, stackA, wc3])
    expect(res.snappedX).toBe(true)
    expect(res.snappedY).toBe(true)
    expect(wc3.x + wc3.w / 2 + res.delta.x).toBeCloseTo(stackA.x + stackA.w / 2, 4)
    expect(wc3.y + wc3.h / 2 + res.delta.y).toBeCloseTo(wc1.y + wc1.h / 2, 4)
    expect(res.guides.some((g) => g.axis === 'x' && g.targetId === 'stack-a')).toBe(true)
    expect(res.guides.some((g) => g.axis === 'y' && g.targetId === 'wc-1')).toBe(true)
  })

  test('does not snap beyond tolerance or when disabled (Alt freehand)', () => {
    const far = snapDiagramDrag(wc3, { x: 15, y: 20 }, [wc1, stackA, wc3])
    expect(far.snappedX).toBe(false)
    expect(far.snappedY).toBe(false)
    expect(far.guides).toHaveLength(0)

    const alt = snapDiagramDrag(wc3, { x: 1.0, y: -11.0 }, [wc1, stackA, wc3], { disabled: true })
    expect(alt.snappedX).toBe(false)
    expect(alt.snappedY).toBe(false)
    expect(alt.delta).toEqual({ x: 1.0, y: -11.0 })
    expect(DIAGRAM_ALIGN_SNAP_MM).toBeGreaterThan(0)
  })
})

describe('Pipe tag drag promotion & leader dot anchor command', () => {
  test('dragging an untagged fuel-gas pipe promotes to pipe_size (keeps material, never switches to LF)', () => {
    const { model, elements } = makeModel('m-drag-gas')
    const levelId = asElementId('lvl-1')
    const gasSysId = asElementId('sys-gas')
    const segId = asElementId('seg-gas-1')
    const viewId = asElementId('view-plan-1')
    const rev: Readonly<Record<string, number>> = {}
    elements[levelId] = { id: levelId, kind: 'level', name: 'Level 1', elevationMm: 0, version: 1, authoredRev: rev }
    elements[gasSysId] = { id: gasSysId, kind: 'mep_system', domain: 'pipe', name: 'Natural Gas', systemKind: 'natural_gas', graphics: { lineCode: 'G' }, version: 1, authoredRev: rev }
    const seg: RunSegment = {
      id: segId,
      kind: 'run_segment',
      domain: 'pipe',
      systemId: gasSysId,
      levelId,
      start: { x: 0, y: 0, z: 2600 },
      end: { x: 3353, y: 0, z: 2600 },
      size: { shape: 'pipe', nominalMm: 31.75, material: 'black_steel' },
      flow: 0,
      links: {},
      branches: [],
      version: 1,
      authoredRev: rev,
    }
    elements[segId] = seg
    const view: ViewElement = { id: viewId, kind: 'view', name: 'L1 Gas Plan', viewType: 'floor_plan', cropMin: { x: -1000, y: -1000 }, cropMax: { x: 5000, y: 5000 }, props: { level: 'Level 1', scale: 48 }, version: 1, authoredRev: rev }
    elements[viewId] = view
    const frame: ViewFrame = { center: { x: 150, y: 100 }, size: { x: 300, y: 200 }, scale: 48, modelCenter: { x: 1500, y: 0 } }
    const vop = viewOnPaper(model, view, frame)

    // Pull the label perpendicular off the pipe so a leader is attached
    const res = computeRunTagSlideCommand(
      model,
      vop,
      segId,
      { x: 150, y: 80 },
      null,
      { text: '1¼" black steel', template: 'pipe_size', allowLeader: true },
      () => asElementId('new-tag-1'),
    )
    expect(res).not.toBeNull()
    expect(res!.command.type).toBe('add_drawing_item')
    if (res!.command.type === 'add_drawing_item') {
      expect(res!.command.tag?.template).toBe('pipe_size')
      expect(tagLines(model, res!.command.tag!)).toEqual(['1¼" black steel'])
    }
  })

  test('free end moves and resets independently of the tag head, hand elbow, host station and style', () => {
    const item: DrawingItem = {
      id: asElementId('tag-2'), kind: 'drawing_item', ownerId: asElementId('view-1'), shape: 'tag',
      points: [{ x: 1200, y: 3000 }], version: 1, authoredRev: {},
      tag: { elementId: 'seg-1', styleId: 'pipe-material', template: 'pipe_size', leader: true, anchorT: 0.4, elbow: { x: 840, y: 3000 } },
    }
    const freeEnd = { x: 845.75, y: 135 }
    const move = freeEndCommand(item, freeEnd)
    expect(move?.command).toEqual({ type: 'update_drawing_item', itemId: item.id, tag: { ...item.tag, freeEnd } })
    if (move?.command.type !== 'update_drawing_item') throw new Error('Expected a tag update')
    const free = { ...item, tag: move.command.tag }
    expect(freeEndCommand(free, null)?.command).toEqual({ type: 'update_drawing_item', itemId: item.id, tag: item.tag })
    expect(freeEndCommand(item, null)).toBeNull()
  })

  test('leaderAnchorCommand updates anchorT with leader=true and elbow=auto while preserving tag style', () => {
    const rev: Readonly<Record<string, number>> = {}
    const item: DrawingItem = {
      id: asElementId('tag-1'),
      kind: 'drawing_item',
      ownerId: asElementId('view-1'),
      shape: 'tag',
      points: [{ x: 1000, y: 2000 }],
      tag: { elementId: asElementId('seg-1'), styleId: 'pipe-material', template: 'pipe_size', leader: true, showDetailRef: true },
      version: 1,
      authoredRev: rev,
    }
    const cmd = leaderAnchorCommand(item, { anchorT: 0.72 })
    expect(cmd).not.toBeNull()
    expect(cmd!.command).toEqual({
      type: 'update_drawing_item',
      itemId: item.id,
      tag: {
        elementId: asElementId('seg-1'),
        styleId: 'pipe-material',
        template: 'pipe_size',
        leader: true,
        showDetailRef: true,
        elbow: 'auto',
        anchorT: 0.72,
      },
    })
  })
})
