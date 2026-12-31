/** @jest-environment jsdom */
import {
  EDITOR_BUSY_REASONS,
  type EditorBusyReason,
} from '../src/editor/idle'
import {
  captureStepAfterEditorIdle,
  INVALID_IDLE_ATTRIBUTE_REASON,
  MISSING_IDLE_ATTRIBUTE_REASON,
  MUTINY_BUSY_ATTRIBUTE,
  MUTINY_IDLE_ATTRIBUTE,
  parseEditorIdleAttributes,
  READ_ERROR_BUSY_REASON,
  readEditorIdleFromRoot,
  UNKNOWN_BUSY_REASON,
  waitForEditorIdle,
  waitForEditorIdleInDom,
  type EditorIdleClock,
  type EditorIdleProbeSnapshot,
} from '../src/editor/idle-wait'
import {
  captureStepAfterEditorIdle as exportedCaptureStepAfterEditorIdle,
  waitForEditorIdle as exportedWaitForEditorIdle,
  waitForEditorIdleInDom as exportedWaitForEditorIdleInDom,
} from '../src/index'

function createFakeClock(startMs = 1_000): {
  readonly clock: EditorIdleClock
  readonly sleeps: number[]
  advance(ms: number): void
} {
  let currentMs = startMs
  const sleeps: number[] = []
  return {
    clock: {
      now: () => currentMs,
      sleep: async (ms: number) => {
        sleeps.push(ms)
        currentMs += ms
      },
    },
    sleeps,
    advance(ms: number) {
      currentMs += ms
    },
  }
}

describe('waitForEditorIdle & captureStepAfterEditorIdle', () => {
  it('is re-exported from the @permitzip/bim-editor root barrel', () => {
    expect(exportedWaitForEditorIdle).toBe(waitForEditorIdle)
    expect(exportedWaitForEditorIdleInDom).toBe(waitForEditorIdleInDom)
    expect(exportedCaptureStepAfterEditorIdle).toBe(captureStepAfterEditorIdle)
  })

  it('settles immediately with zero sleep when data-mutiny-idle is already true and invokes screenshot once', async () => {
    const { clock, sleeps } = createFakeClock()
    const runStep = jest.fn()
    const captureScreenshot = jest.fn(async () => 'png-bytes-1')

    const result = await captureStepAfterEditorIdle({
      stepName: 'open-plan',
      runStep,
      readState: () => ({ idleAttr: 'true', busyAttr: null }),
      captureScreenshot,
      timeoutMs: 5_000,
      pollIntervalMs: 50,
      clock,
    })

    expect(runStep).toHaveBeenCalledTimes(1)
    expect(captureScreenshot).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
    expect(result).toEqual({
      status: 'idle',
      stepName: 'open-plan',
      elapsedMs: 0,
      reads: 1,
      screenshotTaken: true,
      screenshot: 'png-bytes-1',
    })
  })

  it('waits across loading-sheet -> drawing -> idle transitions and captures screenshot only after idle', async () => {
    const { clock, sleeps } = createFakeClock()
    const timeline: EditorIdleProbeSnapshot[] = [
      { idleAttr: 'false', busyAttr: 'loading-sheet' },
      { idleAttr: 'false', busyAttr: 'drawing' },
      { idleAttr: 'true', busyAttr: null },
    ]
    const order: string[] = []
    let index = 0

    const result = await captureStepAfterEditorIdle({
      stepName: 'open-sheet-a101',
      runStep: () => {
        order.push('step')
      },
      readState: () => {
        const snapshot = timeline[Math.min(index, timeline.length - 1)]!
        order.push(`read:${snapshot.idleAttr}:${snapshot.busyAttr ?? 'none'}`)
        index += 1
        return snapshot
      },
      captureScreenshot: () => {
        order.push('screenshot')
        return 'sheet-png'
      },
      timeoutMs: 5_000,
      pollIntervalMs: 25,
      clock,
    })

    expect(result).toEqual({
      status: 'idle',
      stepName: 'open-sheet-a101',
      elapsedMs: 50,
      reads: 3,
      screenshotTaken: true,
      screenshot: 'sheet-png',
    })
    expect(sleeps).toEqual([25, 25])
    expect(order).toEqual([
      'step',
      'read:false:loading-sheet',
      'read:false:drawing',
      'read:true:none',
      'screenshot',
    ])
  })

  it('supports consecutive stableReads checks when a view briefly flaps idle -> drawing -> idle', async () => {
    const { clock } = createFakeClock()
    const timeline: EditorIdleProbeSnapshot[] = [
      { idleAttr: 'true', busyAttr: null },
      { idleAttr: 'false', busyAttr: 'drawing' },
      { idleAttr: 'true', busyAttr: null },
      { idleAttr: 'true', busyAttr: null },
    ]
    let index = 0

    const result = await waitForEditorIdle(
      () => timeline[Math.min(index++, timeline.length - 1)]!,
      { timeoutMs: 1_000, pollIntervalMs: 20, stableReads: 2, clock },
    )

    expect(result).toEqual({
      status: 'idle',
      elapsedMs: 60,
      reads: 4,
    })
  })

  it.each<EditorBusyReason>(EDITOR_BUSY_REASONS)(
    'returns not_idle with lastReason="%s" on timeout and strictly skips screenshot',
    async (reason) => {
      const { clock } = createFakeClock()
      const captureScreenshot = jest.fn(async () => 'must-not-capture')

      const result = await captureStepAfterEditorIdle({
        stepName: `stuck-${reason}`,
        readState: () => ({ idleAttr: 'false', busyAttr: reason }),
        captureScreenshot,
        timeoutMs: 100,
        pollIntervalMs: 40,
        clock,
      })

      expect(captureScreenshot).not.toHaveBeenCalled()
      expect(result).toEqual({
        status: 'not_idle',
        stepName: `stuck-${reason}`,
        lastReason: reason,
        elapsedMs: 100,
        reads: 4,
        screenshotTaken: false,
        screenshotSkipped: true,
      })
    },
  )

  it('returns not_idle with missing-idle-attribute when [data-mutiny-idle] is absent and takes no screenshot', async () => {
    const { clock } = createFakeClock()
    const captureScreenshot = jest.fn(async () => 'must-not-capture')

    const result = await captureStepAfterEditorIdle({
      stepName: 'missing-root',
      readState: () => null,
      captureScreenshot,
      timeoutMs: 60,
      pollIntervalMs: 30,
      clock,
    })

    expect(captureScreenshot).not.toHaveBeenCalled()
    expect(result).toEqual({
      status: 'not_idle',
      stepName: 'missing-root',
      lastReason: MISSING_IDLE_ATTRIBUTE_REASON,
      elapsedMs: 60,
      reads: 3,
      screenshotTaken: false,
      screenshotSkipped: true,
    })
  })

  it('fails closed on invalid attribute values, missing busy reason, or read exceptions', async () => {
    expect(parseEditorIdleAttributes({ idleAttr: 'maybe', busyAttr: null })).toEqual({
      idle: false,
      reason: INVALID_IDLE_ATTRIBUTE_REASON,
      missing: false,
    })
    expect(parseEditorIdleAttributes({ idleAttr: 'false', busyAttr: null })).toEqual({
      idle: false,
      reason: UNKNOWN_BUSY_REASON,
      missing: false,
    })

    const { clock } = createFakeClock()
    const captureScreenshot = jest.fn()
    const result = await captureStepAfterEditorIdle({
      readState: () => {
        throw new Error('detached frame')
      },
      captureScreenshot,
      timeoutMs: 50,
      pollIntervalMs: 25,
      clock,
    })

    expect(captureScreenshot).not.toHaveBeenCalled()
    expect(result).toEqual({
      status: 'not_idle',
      lastReason: READ_ERROR_BUSY_REASON,
      elapsedMs: 50,
      reads: 3,
      screenshotTaken: false,
      screenshotSkipped: true,
    })
  })

  it('reads [data-mutiny-idle] from a live DOM root without mutating it and wakes via MutationObserver', async () => {
    const host = document.createElement('div')
    const root = document.createElement('div')
    root.setAttribute(MUTINY_IDLE_ATTRIBUTE, 'false')
    root.setAttribute(MUTINY_BUSY_ATTRIBUTE, 'drawing')
    host.appendChild(root)

    expect(readEditorIdleFromRoot(host)).toEqual({
      idleAttr: 'false',
      busyAttr: 'drawing',
    })
    expect(readEditorIdleFromRoot(root)).toEqual({
      idleAttr: 'false',
      busyAttr: 'drawing',
    })

    const waitPromise = waitForEditorIdleInDom(host, { timeoutMs: 2_000 })

    // Flip to idle asynchronously; MutationObserver should settle immediately.
    queueMicrotask(() => {
      root.setAttribute(MUTINY_IDLE_ATTRIBUTE, 'true')
      root.removeAttribute(MUTINY_BUSY_ATTRIBUTE)
    })

    const settled = await waitPromise
    expect(settled.status).toBe('idle')
    expect(settled.reads).toBeGreaterThanOrEqual(2)
    // Read-only: attributes remain exactly as the editor set them.
    expect(root.getAttribute(MUTINY_IDLE_ATTRIBUTE)).toBe('true')
    expect(root.hasAttribute(MUTINY_BUSY_ATTRIBUTE)).toBe(false)
  })

  it('times out in waitForEditorIdleInDom with not_idle and lastReason when stuck', async () => {
    const host = document.createElement('div')
    const root = document.createElement('div')
    root.setAttribute(MUTINY_IDLE_ATTRIBUTE, 'false')
    root.setAttribute(MUTINY_BUSY_ATTRIBUTE, 'fonts')
    host.appendChild(root)

    const result = await waitForEditorIdleInDom(host, { timeoutMs: 25 })
    expect(result).toMatchObject({
      status: 'not_idle',
      lastReason: 'fonts',
      screenshotSkipped: true,
    })
  })
})
