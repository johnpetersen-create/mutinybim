import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { PartTypeDefinition } from '@permitzip/bim-kernel'
import { blankDraft } from '../part-editor/draft'
import { CatalogViewport } from './CatalogViewport'

const port: PartTypeDefinition['connectors'][number] = {
  id: 'p1', label: 'Inlet', domain: 'pipe', systemKind: 'domestic_cold_water', flowDirection: 'in', endType: 'threaded',
  shape: 'round', diameter: 20, position: [50, 0, 0], direction: [1, 0, 0],
}

test.each([
  { change: 'removes it', connectors: [] },
  { change: 'replaces it at the same index', connectors: [{ ...port, id: 'p2', label: 'Outlet' }] },
])('a held connection cannot edit the draft after undo $change', ({ connectors }) => {
  HTMLElement.prototype.setPointerCapture ??= () => undefined
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const errors = jest.fn((e: ErrorEvent) => e.preventDefault())
  window.addEventListener('error', errors)
  const update = jest.fn()
  const def: PartTypeDefinition = { ...blankDraft().definition, model: undefined, geometry: [{ kind: 'box', center: [0, 0, 0], size: [100, 100, 100] }], connectors: [port] }
  const view = (d: PartTypeDefinition) => <CatalogViewport def={d} solid={undefined} port={0} placing={false} snapMm={10}
    onDimension={jest.fn()} select={jest.fn()} clear={jest.fn()} update={update} add={jest.fn()} />
  const { rerender } = render(view(def))
  const host = screen.getByTestId('catalog-viewport')
  const pointer = (target: Element, kind: string, x: number, y: number) => {
    const event = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: x, clientY: y })
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
    fireEvent(target, event)
  }
  // The default view is 800 by 540 with the part in the middle.
  pointer(screen.getByTestId('catalog-port-0'), 'pointerdown', 500, 270)
  pointer(host, 'pointermove', 400, 270)
  expect(screen.getByText(/^Inlet · (?!Move onto)/)).toBeInTheDocument()

  rerender(view({ ...def, connectors }))
  expect(screen.queryByText(/^Outlet ·/)).not.toBeInTheDocument()
  pointer(host, 'pointermove', 405, 275)
  pointer(host, 'pointerup', 405, 275)
  expect(errors).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()

  rerender(view(def))
  pointer(screen.getByTestId('catalog-port-0'), 'pointerdown', 500, 270)
  pointer(host, 'pointermove', 400, 270)
  pointer(host, 'pointerup', 400, 270)
  expect(update).toHaveBeenCalledTimes(1)
  window.removeEventListener('error', errors)
})
