/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { SheetScene } from '@permitzip/bim-kernel'
import { PrintedPdfLayer, RENDER_TIMEOUT_MS } from '../src/editor/views-sheets/PrintedPdfLayer'

const mockScenePdfBytes = jest.fn<Promise<Uint8Array>, [SheetScene, string, string | undefined, unknown]>()
const mockRender = jest.fn()
const mockGetDocument = jest.fn()

jest.mock('../src/editor/views-sheets/print-sheet', () => ({
  scenePdfBytes: (...args: [SheetScene, string, string | undefined, unknown]) => mockScenePdfBytes(...args),
}))

jest.mock('@permitzip/bim-editor/assets/pdf-worker', () => ({
  PDF_WORKER_SRC: '/pdf.worker.min.mjs',
}))

jest.mock('react-pdf', () => ({
  pdfjs: {
    GlobalWorkerOptions: { workerSrc: '' },
    getDocument: (...args: unknown[]) => mockGetDocument(...args),
  },
}))

function sceneAt(revision: number): SheetScene {
  return { paper: { x: 914.4, y: 609.6 }, revision, primitives: [], details: [], tags: [], dimensions: [], schedule: [] }
}

describe('PrintedPdfLayer memory lifecycle', () => {
  const createdScratchCanvases: HTMLCanvasElement[] = []
  let origCreateElement: typeof document.createElement

  beforeEach(() => {
    jest.useFakeTimers()
    mockScenePdfBytes.mockReset()
    mockRender.mockReset()
    mockGetDocument.mockReset()
    createdScratchCanvases.length = 0

    origCreateElement = document.createElement.bind(document)
    jest.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tagName, options)
      if (tagName.toLowerCase() === 'canvas') {
        createdScratchCanvases.push(el as HTMLCanvasElement)
      }
      return el
    }) as typeof document.createElement)

    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: jest.fn(),
    } as unknown as CanvasRenderingContext2D)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  async function flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve()
    }
  }

  it('reuses built PDF bytes and pdf.js document across zooms, zeroes offscreen scratch canvases, and releases the live canvas on unmount', async () => {
    const destroyTask = jest.fn().mockResolvedValue(undefined)
    mockScenePdfBytes.mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    mockRender.mockImplementation(() => ({ promise: Promise.resolve(), cancel: jest.fn() }))
    mockGetDocument.mockReturnValue({
      promise: Promise.resolve({
        getPage: jest.fn().mockResolvedValue({
          getViewport: ({ scale }: { scale: number }) => ({ width: 2592 * scale, height: 1728 * scale }),
          render: mockRender,
        }),
      }),
      destroy: destroyTask,
    })

    const scene = sceneAt(10)
    const { rerender, unmount } = render(<PrintedPdfLayer scene={scene} title="E-101" widthPx={1200} />)

    await act(async () => {
      jest.advanceTimersByTime(200)
      await flushMicrotasks()
    })
    expect(screen.getByTestId('printed-pdf-status').textContent).toContain('Rev 10')
    expect(mockScenePdfBytes).toHaveBeenCalledTimes(1)
    expect(mockScenePdfBytes.mock.calls[0]?.[2]).toBeUndefined()
    expect(mockGetDocument).toHaveBeenCalledTimes(1)
    expect(mockRender).toHaveBeenCalledTimes(1)

    // Zooming the same sheet re-rasterizes page 1 without rebuilding the PDF or reloading pdf.js.
    rerender(<PrintedPdfLayer scene={scene} title="E-101" widthPx={4800} frame="zoom-2" />)
    await act(async () => {
      jest.advanceTimersByTime(200)
      await flushMicrotasks()
    })
    expect(mockScenePdfBytes).toHaveBeenCalledTimes(1)
    expect(mockGetDocument).toHaveBeenCalledTimes(1)
    expect(mockRender).toHaveBeenCalledTimes(2)

    // Offscreen scratch canvases were zeroed immediately after copy.
    const liveCanvas = screen.getByTestId('printed-pdf') as HTMLCanvasElement
    const scratch = createdScratchCanvases.filter((c) => c !== liveCanvas)
    expect(scratch.length).toBeGreaterThanOrEqual(2)
    for (const c of scratch) {
      expect(c.width).toBe(0)
      expect(c.height).toBe(0)
    }
    expect(liveCanvas.width).toBeGreaterThan(0)

    // Unmounting destroys the pdf.js loading task and zeroes the live canvas backing store.
    unmount()
    expect(destroyTask).toHaveBeenCalledTimes(1)
    expect(liveCanvas.width).toBe(0)
    expect(liveCanvas.height).toBe(0)
  })

  it('rebuilds the whole-page cache when the title changes at the same revision and zoom', async () => {
    const scene = sceneAt(12)
    const destroy = jest.fn().mockResolvedValue(undefined)
    mockScenePdfBytes.mockResolvedValue(new Uint8Array([37]))
    mockRender.mockImplementation(() => ({ promise: Promise.resolve(), cancel: jest.fn() }))
    mockGetDocument.mockReturnValue({
      promise: Promise.resolve({ getPage: async () => ({ getViewport: () => ({ width: 2592, height: 1728 }), render: mockRender }) }),
      destroy,
    })
    const tick = () => act(async () => { jest.advanceTimersByTime(200); await flushMicrotasks() })
    const { rerender, unmount } = render(<PrintedPdfLayer scene={scene} title="Before" widthPx={1000} />)
    await tick()
    rerender(<PrintedPdfLayer scene={scene} title="After" widthPx={1000} />)
    await tick()
    expect(mockRender).toHaveBeenCalledTimes(2)
    expect(destroy).toHaveBeenCalledTimes(1)
    rerender(<PrintedPdfLayer scene={scene} title="After" widthPx={1000} frame="pan" />)
    await tick()
    expect(mockRender).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('lets a slow document continue, retries in place, and cancels the earlier loading task', async () => {
    const destroy = jest.fn().mockResolvedValue(undefined)
    mockScenePdfBytes.mockResolvedValue(new Uint8Array([37]))
    mockRender.mockImplementation(() => ({ promise: Promise.resolve(), cancel: jest.fn() }))
    mockGetDocument.mockReturnValueOnce({ promise: new Promise(() => {}), destroy })
      .mockReturnValueOnce({
        promise: Promise.resolve({ getPage: async () => ({ getViewport: () => ({ width: 2592, height: 1728 }), render: mockRender }) }),
        destroy,
      })
    const { unmount } = render(<PrintedPdfLayer scene={sceneAt(13)} title="M-301" widthPx={1000} />)
    await act(async () => { jest.advanceTimersByTime(200); await flushMicrotasks() })
    await act(async () => { jest.advanceTimersByTime(RENDER_TIMEOUT_MS); await flushMicrotasks() })
    expect(screen.getByTestId('printed-pdf-status').textContent).toContain('Still preparing')
    expect(destroy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Retry preview'))
    await act(async () => { jest.advanceTimersByTime(200); await flushMicrotasks() })
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(mockScenePdfBytes).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('printed-pdf-status').textContent).toContain('Rev 13')
    unmount()
  })

  it('destroys a pending pdf.js loadingTask if unmounted before the document finishes loading', async () => {
    const destroyTask = jest.fn().mockResolvedValue(undefined)
    mockScenePdfBytes.mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    mockGetDocument.mockReturnValue({
      // Never resolves before unmount.
      promise: new Promise(() => {}),
      destroy: destroyTask,
    })

    const { unmount } = render(<PrintedPdfLayer scene={sceneAt(11)} title="E-102" widthPx={1200} />)
    await act(async () => {
      jest.advanceTimersByTime(200)
      await flushMicrotasks()
    })
    expect(mockGetDocument).toHaveBeenCalledTimes(1)

    unmount()
    expect(destroyTask).toHaveBeenCalledTimes(1)
  })

  it('skips PDF rebuilds while the browser tab is hidden and renders once when visible again', async () => {
    const origVis = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    let visibility: DocumentVisibilityState = 'hidden'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })

    const destroyTask = jest.fn().mockResolvedValue(undefined)
    mockScenePdfBytes.mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    mockRender.mockImplementation(() => ({ promise: Promise.resolve(), cancel: jest.fn() }))
    mockGetDocument.mockReturnValue({
      promise: Promise.resolve({
        getPage: jest.fn().mockResolvedValue({
          getViewport: ({ scale }: { scale: number }) => ({ width: 2592 * scale, height: 1728 * scale }),
          render: mockRender,
        }),
      }),
      destroy: destroyTask,
    })

    try {
      const { rerender, unmount } = render(<PrintedPdfLayer scene={sceneAt(20)} title="M-201" widthPx={1200} />)
      await act(async () => {
        jest.advanceTimersByTime(500)
        await flushMicrotasks()
      })
      // Background tab received revisions 20 -> 21 -> 22 without touching pdf-lib or pdf.js.
      rerender(<PrintedPdfLayer scene={sceneAt(21)} title="M-201" widthPx={1200} />)
      rerender(<PrintedPdfLayer scene={sceneAt(22)} title="M-201" widthPx={1200} />)
      await act(async () => {
        jest.advanceTimersByTime(500)
        await flushMicrotasks()
      })
      expect(mockScenePdfBytes).not.toHaveBeenCalled()
      expect(mockGetDocument).not.toHaveBeenCalled()

      // Switching back to the tab builds and renders only the latest revision once.
      visibility = 'visible'
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await act(async () => {
        jest.advanceTimersByTime(200)
        await flushMicrotasks()
      })
      expect(mockScenePdfBytes).toHaveBeenCalledTimes(1)
      expect(mockRender).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('printed-pdf-status').textContent).toContain('Rev 22')
      unmount()
    } finally {
      if (origVis) Object.defineProperty(document, 'visibilityState', origVis)
      else delete (document as unknown as { visibilityState?: unknown }).visibilityState
    }
  })
})
