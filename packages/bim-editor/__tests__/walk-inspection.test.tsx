import { act, fireEvent, render, screen } from '@testing-library/react'
import { WalkInspection } from '../src/editor/walk/WalkInspection'
import { triggerBlobDownload } from '../src/editor/download'
import { toast } from 'sonner'

jest.mock('../src/editor/download', () => ({ triggerBlobDownload: jest.fn() }))
jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }))

const key = (code: string, extra = {}) => fireEvent.keyDown(document.body, { code, ...extra })
const start = { x: 100, y: 80, z: 2500 }
const end = { x: 400, y: 480, z: 1300 }
const png = new Blob(['walk'], { type: 'image/png' })

function setup() {
  const fillText = jest.fn()
  const drawing: Partial<CanvasRenderingContext2D> = {
    canvas: document.createElement('canvas'), getTransform: jest.fn().mockReturnValue({ d: 1 }), setTransform: jest.fn(), clearRect: jest.fn(),
    beginPath: jest.fn(), arc: jest.fn(), stroke: jest.fn(), fill: jest.fn(), moveTo: jest.fn(), lineTo: jest.fn(),
    measureText: jest.fn().mockReturnValue({ width: 90 }), roundRect: jest.fn(), fillText,
  }
  const ctx = drawing as CanvasRenderingContext2D
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx)
  const off = jest.fn()
  const viewer = {
    walkMeasurePoint: jest.fn<null | typeof start, []>(() => null),
    canvasPointOf: jest.fn((x: number, y: number) => ({ x, y })),
    onWalkFrame: jest.fn((paint: () => void) => { paint(); return off }),
    captureWalkPhoto: jest.fn(async (draw?: (ctx: CanvasRenderingContext2D) => void) => {
      draw?.(ctx)
      return png
    }),
  }
  const page = render(<WalkInspection viewer={viewer} units="metric" />)
  return { ...page, viewer, off, fillText }
}

afterEach(() => {
  jest.restoreAllMocks()
  jest.clearAllMocks()
})

test.each(['dialog', 'alertdialog', 'menu', 'spinbutton', 'combobox'])('numeric keys belong to the focused %s during Walk', async role => {
  const { viewer } = setup()
  const { getByText } = render(<div role={role}><button>Choose value</button></div>)
  const target = getByText('Choose value')
  await act(async () => {
    for (const code of ['Digit4', 'Digit5']) expect(fireEvent.keyDown(target, { code })).toBe(true)
  })
  expect(viewer.captureWalkPhoto).not.toHaveBeenCalled()
  expect(viewer.walkMeasurePoint).not.toHaveBeenCalled()
  key('Digit5')
  expect(viewer.walkMeasurePoint).toHaveBeenCalledTimes(1)
})

test('a native dialog also owns its number keys', () => {
  const { viewer } = setup()
  const { getByText } = render(<dialog open><button>Confirm</button></dialog>)
  fireEvent.keyDown(getByText('Confirm'), { code: 'Digit5' })
  expect(viewer.walkMeasurePoint).not.toHaveBeenCalled()
})

test('offset picks show height and horizontal span separately from 3D length, on screen and in the photo', async () => {
  const { viewer, fillText, off, rerender } = setup()
  viewer.walkMeasurePoint.mockReturnValueOnce(start).mockReturnValueOnce(end)
  fireEvent.click(screen.getByRole('button', { name: /Measure/ }))
  expect(screen.getByRole('button', { name: /Set end/ })).toBeInTheDocument()
  key('Digit5', { repeat: true })
  key('Digit5')
  const result = screen.getByRole('status')
  expect(result).toHaveTextContent(/Length 1\s?300 mm/)
  expect(result).toHaveTextContent('Horizontal 500 mm')
  expect(result).toHaveTextContent(/Height 1\s?200 mm/)
  expect(viewer.canvasPointOf).toHaveBeenCalledWith(400, 480, 1300)
  fillText.mockClear()
  await act(async () => { key('Digit4') })
  expect(fillText.mock.calls.map(([text]) => text).join(' ')).toMatch(/Horizontal\s+500 mm Height\s+1\s?200 mm/)
  expect(triggerBlobDownload).toHaveBeenCalledWith(png, expect.stringMatching(/^Walk-.*\.png$/))
  rerender(<WalkInspection viewer={viewer} units="imperial" />)
  expect(result).toHaveTextContent('3\'')
  fireEvent.click(screen.getByRole('button', { name: /Clear/ }))
  expect(off).toHaveBeenCalled()
  expect(screen.queryByRole('status')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Photo/ })) })
  expect(viewer.captureWalkPhoto).toHaveBeenLastCalledWith(undefined)
})

test('a replacement viewer cannot reuse the previous model’s measurements or photo labels', async () => {
  const { viewer, rerender } = setup()
  viewer.walkMeasurePoint.mockReturnValueOnce(start).mockReturnValueOnce(end)
  key('Digit5')
  key('Digit5')
  expect(screen.getByRole('status')).toBeInTheDocument()
  const next = { ...viewer, captureWalkPhoto: jest.fn(async () => png) }
  rerender(<WalkInspection viewer={next} units="metric" />)
  expect(screen.queryByRole('status')).toBeNull()
  await act(async () => { key('Digit4') })
  expect(next.captureWalkPhoto).toHaveBeenCalledWith(undefined)
})

test('a miss and a repeated point keep the first pick, cancel clears it, and shortcut handling ends with Walk', () => {
  const { viewer, unmount } = setup()
  viewer.walkMeasurePoint.mockReturnValueOnce(start).mockReturnValueOnce(null).mockReturnValueOnce(start)
  key('Digit5')
  key('Digit5')
  key('Digit5')
  expect(toast).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel measurement' }))
  expect(screen.getByRole('button', { name: /Measure/ })).toBeInTheDocument()
  key('Digit4', { ctrlKey: true })
  key('Digit4', { repeat: true })
  const { getByRole } = render(<input />)
  fireEvent.keyDown(getByRole('textbox'), { code: 'Digit4' })
  unmount()
  key('Digit4')
  key('Digit5')
  expect(viewer.captureWalkPhoto).not.toHaveBeenCalled()
  expect(viewer.walkMeasurePoint).toHaveBeenCalledTimes(3)
})

test('an encoder failure is reported and allows another photo', async () => {
  const { viewer } = setup()
  viewer.captureWalkPhoto.mockRejectedValueOnce(new Error('View still loading'))
  await act(async () => { key('Digit4') })
  expect(toast.error).toHaveBeenCalledWith('View still loading')
  expect(triggerBlobDownload).not.toHaveBeenCalled()
  await act(async () => { key('Digit4') })
  expect(triggerBlobDownload).toHaveBeenCalledTimes(1)
})
