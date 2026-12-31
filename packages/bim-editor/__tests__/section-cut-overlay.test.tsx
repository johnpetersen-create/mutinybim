// SPDX-License-Identifier: Apache-2.0
/** The camera holds still while a section line, a grip or a crop box is dragged, and moves again however the drag ends. */
import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, type ViewElement } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { CropBoxOverlay } from '../src/editor/views-sheets/CropBoxOverlay'
import { SectionCutOverlay } from '../src/editor/views-sheets/SectionCutOverlay'

const setNavigationEnabled = jest.fn<void, [boolean]>()
const point = (x: number, y: number) => ({ x, y })
const viewer = { onCameraChange: () => () => undefined, setNavigationEnabled, canvasPointOf: point, planPointAt: point } as Partial<ModelViewer3D> as ModelViewer3D
const cut = { start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, direction: 1 as const, depthMm: 3000 }
const box = { min: point(0, 0), max: point(9000, 9000) }
const base = { kind: 'view', partition: { level: 'L1', zone: 'Z1', discipline: 'general' }, version: 1, authoredRev: {}, cropMin: box.min, cropMax: box.max } as const
const section: ViewElement = { ...base, id: asElementId('s1'), name: 'S1', viewType: 'section', props: { section: cut } }
const plan: ViewElement = { ...base, id: asElementId('p1'), name: 'Plan', viewType: 'floor_plan' }

const sections = (drawing: boolean) => (
  <SectionCutOverlay viewer={viewer} elevationMm={0} drawing={drawing} sections={drawing ? [] : [section]} suggestedName="S2"
    onOpenSection={() => undefined} onCreate={() => null} onCancel={() => undefined} onFarClip={() => null} />
)
const crop = <CropBoxOverlay viewer={viewer} view={plan} crop={box} elevationMm={0} canEdit blockedReason="" submit={() => null} />

const drags = [
  ['a new section line', sections(true), 'section-overlay', 'section-overlay'],
  ["a section's far clip", sections(false), 'section-far-clip-S1', 'section-overlay'],
  ['a crop box grip', crop, 'crop-handle-ne', 'crop-overlay'],
] as const

// jsdom's pointer events carry no button.
const press = (el: Element) => fireEvent(el, new MouseEvent('pointerdown', { bubbles: true, button: 0 }))

beforeEach(() => {
  setNavigationEnabled.mockClear()
  Element.prototype.setPointerCapture = () => undefined
})

describe.each(drags)('dragging %s', (_name, overlay, grip, surface) => {
  it('holds the camera until release', () => {
    render(overlay)
    press(screen.getByTestId(grip))
    expect(setNavigationEnabled.mock.calls).toEqual([[false]])
    fireEvent.pointerUp(screen.getByTestId(surface))
    expect(setNavigationEnabled.mock.calls).toEqual([[false], [true]])
  })

  it('keeps the browser from dragging selected text instead, which would cancel it', () => {
    render(overlay)
    press(screen.getByTestId(grip))
    expect(fireEvent.dragStart(screen.getByTestId(grip))).toBe(false)
  })

  it('gives the camera back on Esc', () => {
    render(overlay)
    press(screen.getByTestId(grip))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(setNavigationEnabled.mock.calls).toEqual([[false], [true]])
  })

  it('gives the camera back when the overlay closes mid-drag', () => {
    const { unmount } = render(overlay)
    press(screen.getByTestId(grip))
    unmount()
    expect(setNavigationEnabled.mock.calls).toEqual([[false], [true]])
  })

  it('leaves the camera alone when nothing was dragged', () => {
    const { unmount } = render(overlay)
    fireEvent.keyDown(window, { key: 'Escape' })
    unmount()
    expect(setNavigationEnabled).not.toHaveBeenCalled()
  })
})
