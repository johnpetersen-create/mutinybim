/**
 * @jest-environment jsdom
 *
 * Part position scrubbing is a drawing-only preview: the active sheet and its
 * printed PDF layer follow the selected part, while the source model remains
 * the saved pose.
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { buildSheetSceneFor, buildViewScene, setPartMeshProvider, type ModelState } from '@permitzip/bim-kernel'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { MeshCache } from '@permitzip/bim-geometry'
import { nodeManifoldEngine } from '../../bim-geometry/testing/node-manifold'
import { DrawingCanvas } from '../src/editor/views-sheets/DrawingCanvas'
import { privatePartPositionPreviewFor, withPrivatePartPositionPreview } from '../src/editor/views-sheets/private-part-position-preview'
import type { PartPositionPreview } from '../src/editor/inspector/PartPositionControls'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/editor/views-sheets/PrintedPdfLayer', () => ({
  PrintedPdfLayer: ({ scene }: { scene: { readonly primitives: readonly { readonly kind: string; readonly a?: unknown; readonly b?: unknown }[] } }) => {
    const React = jest.requireActual<typeof import('react')>('react')
    const geometry = scene.primitives.filter((primitive) => primitive.kind === 'line').map(({ a, b }) => [a, b])
    return React.createElement('div', { 'data-testid': 'printed-pdf-scene', 'data-scene-geometry': JSON.stringify(geometry) })
  },
}))
jest.mock('../src/editor/views-sheets/notes/note-fonts', () => ({ useNoteFonts: () => 'fallback' }))

let showcase: ModelState
const doorId = 'showcase-folding-door'

const title = { projectName: 'Preview test', projectNumber: '1', firmName: 'MutinyBIM' }

beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()))
  showcase = createShowcaseDemoModel('drawing-preview')
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

afterAll(() => setPartMeshProvider(null))

describe('private part position on a sheet', () => {
  it('changes the active sheet and Print Preview scene without changing the source model', () => {
    const model = showcase
    const basePart = model.elements[doorId]
    if (basePart?.kind !== 'part') throw new Error('missing FD-1')
    const preview: PartPositionPreview = { values: { fold_q: 0.67 } }
    const drawingModel = withPrivatePartPositionPreview(model, doorId, preview)
    const previewPart = drawingModel.elements[doorId]
    if (previewPart?.kind !== 'part') throw new Error('missing preview FD-1')
    expect(previewPart.values.fold_q).toBe(0.67)
    expect(basePart.values.fold_q).toBeUndefined()
    expect(drawingModel.revision).toBe(model.revision)
    expect(drawingModel.elements['sheet-a101']).toBe(model.elements['sheet-a101'])

    const baseScene = buildSheetSceneFor(model, 'sheet-a101', title)
    const previewScene = buildSheetSceneFor(drawingModel, 'sheet-a101', title)
    const lineGeometry = (scene: typeof baseScene) => scene.primitives.filter((primitive) => primitive.kind === 'line').map(({ a, b }) => [a, b])
    const baseGeometry = lineGeometry(baseScene)
    const previewGeometry = lineGeometry(previewScene)
    expect(previewGeometry).not.toEqual(baseGeometry)

    render(
      <TooltipProvider>
        <DrawingCanvas
        target={{ kind: 'sheet', sheetId: 'sheet-a101' }}
        model={model}
        privatePartPositionPreview={{ partId: doorId, preview }}
        sheetTitle={title}
        canEdit={false}
        blockedReason="Read only"
        submit={() => null}
        onOpenView={() => undefined}
        tool="select"
        printedPreview
        />
      </TooltipProvider>,
    )
    expect(screen.getByTestId('printed-pdf-scene')).toHaveAttribute('data-scene-geometry', JSON.stringify(previewGeometry))
    expect(screen.getByTestId('printed-pdf-scene')).not.toHaveAttribute('data-scene-geometry', JSON.stringify(baseGeometry))
  })

  it('renders standalone Print Preview from the private pose and clears it on cancel or view switch', () => {
    const model = showcase
    const basePart = model.elements[doorId]
    if (basePart?.kind !== 'part') throw new Error('missing FD-1')
    const preview: PartPositionPreview = { values: { fold_q: 0.67 } }
    const drawingModel = withPrivatePartPositionPreview(model, doorId, preview)
    const baseView = buildViewScene(model, 'view-plan-l1').scene
    const previewView = buildViewScene(drawingModel, 'view-plan-l1').scene
    const lineGeometry = (scene: typeof baseView) => scene.primitives.filter((primitive) => primitive.kind === 'line').map(({ a, b }) => [a, b])
    const baseGeometry = lineGeometry(baseView)
    const previewGeometry = lineGeometry(previewView)
    expect(previewGeometry).not.toEqual(baseGeometry)

    const canvas = (target: { kind: 'sheet'; sheetId: string } | { kind: 'detail'; viewId: string }, position?: { partId: string; preview: PartPositionPreview }) => (
      <TooltipProvider>
        <DrawingCanvas
          target={target}
          model={model}
          privatePartPositionPreview={position}
          sheetTitle={title}
          canEdit={false}
          blockedReason="Read only"
          submit={() => null}
          onOpenView={() => undefined}
          tool="select"
          printedPreview
        />
      </TooltipProvider>
    )
    const { rerender } = render(canvas({ kind: 'detail', viewId: 'view-plan-l1' }, { partId: doorId, preview }))
    expect(screen.getByTestId('printed-pdf-scene')).toHaveAttribute('data-scene-geometry', JSON.stringify(previewGeometry))
    expect(screen.getByTestId('printed-pdf-scene')).not.toHaveAttribute('data-scene-geometry', JSON.stringify(baseGeometry))

    rerender(canvas({ kind: 'detail', viewId: 'view-plan-l1' }))
    expect(screen.getByTestId('printed-pdf-scene')).toHaveAttribute('data-scene-geometry', JSON.stringify(baseGeometry))

    const baseSheet = buildSheetSceneFor(model, 'sheet-a101', title)
    rerender(canvas({ kind: 'sheet', sheetId: 'sheet-a101' }))
    expect(screen.getByTestId('printed-pdf-scene')).toHaveAttribute('data-scene-geometry', JSON.stringify(lineGeometry(baseSheet)))

    const bound = { partId: doorId, preview, targetKey: 'detail:view-plan-l1:model' }
    expect(privatePartPositionPreviewFor(bound, 'detail:view-plan-l1:model')).toBe(bound)
    expect(privatePartPositionPreviewFor(bound, 'sheet:sheet-a101:model')).toBeNull()

    const noPreview = withPrivatePartPositionPreview(model, doorId, null)
    expect(noPreview).toBe(model)
    expect(noPreview.elements[doorId]).toBe(basePart)
  })
})
