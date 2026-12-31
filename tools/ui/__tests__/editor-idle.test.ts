/** @jest-environment jsdom */
import {
  buildReadMutinyIdleExpression,
  MISSING_IDLE_ATTRIBUTE_REASON,
  MUTINY_BUSY_ATTRIBUTE,
  MUTINY_IDLE_ATTRIBUTE,
  READ_MUTINY_IDLE_EXPRESSION,
  runStepAndCaptureWhenIdle,
  waitForMutinyIdle,
  type EditorIdleClock,
  type EditorIdleProbeSnapshot,
  type MutinyIdleCdpSessionLike,
  type MutinyIdlePageLike,
} from '../editor-idle'

function createFakeClock(startMs = 0): {
  readonly clock: EditorIdleClock
  readonly sleeps: number[]
} {
  let nowMs = startMs
  const sleeps: number[] = []
  return {
    clock: {
      now: () => nowMs,
      sleep: async (ms: number) => {
        sleeps.push(ms)
        nowMs += ms
      },
    },
    sleeps,
  }
}

function makeMockPage(
  snapshots: readonly (EditorIdleProbeSnapshot | null)[],
  screenshotImpl = jest.fn(async () => new Uint8Array([137, 80, 78, 71])),
): { readonly page: MutinyIdlePageLike<Uint8Array>; readonly screenshot: jest.Mock } {
  let index = 0
  const page: MutinyIdlePageLike<Uint8Array> = {
    evaluate: async <R, Arg>(_fn: (arg: Arg) => R | Promise<R>, _arg: Arg): Promise<R> => {
      const value = snapshots[Math.min(index, snapshots.length - 1)] ?? null
      index += 1
      return value as unknown as R
    },
    screenshot: screenshotImpl,
  }
  return { page, screenshot: screenshotImpl }
}

function makeMockCdp(
  snapshots: readonly (EditorIdleProbeSnapshot | null)[],
): MutinyIdleCdpSessionLike {
  let index = 0
  return {
    send: async (_method, _params) => {
      const value = snapshots[Math.min(index, snapshots.length - 1)] ?? null
      index += 1
      return { result: { value } }
    },
  }
}

describe('tools/ui/editor-idle browser driver helpers', () => {
  it('captures a screenshot immediately on idle with zero post-action sleep', async () => {
    const { clock, sleeps } = createFakeClock()
    const { page, screenshot } = makeMockPage([{ idleAttr: 'true', busyAttr: null }])

    const result = await runStepAndCaptureWhenIdle(page, {
      stepName: 'open-3d-view',
      timeoutMs: 5_000,
      pollIntervalMs: 50,
      clock,
    })

    expect(sleeps).toEqual([])
    expect(screenshot).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('idle')
    if (result.status === 'idle') {
      expect(result.stepName).toBe('open-3d-view')
      expect(result.elapsedMs).toBe(0)
      expect(result.screenshotTaken).toBe(true)
      expect(result.screenshot).toEqual(new Uint8Array([137, 80, 78, 71]))
    }
  })

  it('waits across loading-sheet -> drawing -> idle before invoking page.screenshot', async () => {
    const { clock, sleeps } = createFakeClock()
    const { page, screenshot } = makeMockPage([
      { idleAttr: 'false', busyAttr: 'loading-sheet' },
      { idleAttr: 'false', busyAttr: 'drawing' },
      { idleAttr: 'true', busyAttr: null },
    ])

    const result = await runStepAndCaptureWhenIdle(page, {
      stepName: 'switch-to-sheet-m101',
      timeoutMs: 5_000,
      pollIntervalMs: 25,
      clock,
    })

    expect(sleeps).toEqual([25, 25])
    expect(screenshot).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      status: 'idle',
      stepName: 'switch-to-sheet-m101',
      elapsedMs: 50,
      reads: 3,
      screenshotTaken: true,
    })
  })

  it('records not_idle with lastReason on timeout and strictly takes NO screenshot', async () => {
    const { clock } = createFakeClock()
    const { page, screenshot } = makeMockPage([
      { idleAttr: 'false', busyAttr: 'saving' },
      { idleAttr: 'false', busyAttr: 'drawing' },
    ])

    const result = await runStepAndCaptureWhenIdle(page, {
      stepName: 'stuck-3d-orbit',
      timeoutMs: 90,
      pollIntervalMs: 30,
      clock,
    })

    expect(screenshot).not.toHaveBeenCalled()
    expect(result).toEqual({
      status: 'not_idle',
      stepName: 'stuck-3d-orbit',
      lastReason: 'drawing',
      elapsedMs: 90,
      reads: 4,
      screenshotTaken: false,
      screenshotSkipped: true,
    })
  })

  it('records not_idle with missing-idle-attribute when [data-mutiny-idle] is missing on CDP target', async () => {
    const { clock } = createFakeClock()
    const cdp = makeMockCdp([null])
    const captureScreenshot = jest.fn(async () => 'never-taken')

    const result = await runStepAndCaptureWhenIdle(cdp, {
      stepName: 'non-editor-page',
      captureScreenshot,
      timeoutMs: 60,
      pollIntervalMs: 30,
      clock,
    })

    expect(captureScreenshot).not.toHaveBeenCalled()
    expect(result).toEqual({
      status: 'not_idle',
      stepName: 'non-editor-page',
      lastReason: MISSING_IDLE_ATTRIBUTE_REASON,
      elapsedMs: 60,
      reads: 3,
      screenshotTaken: false,
      screenshotSkipped: true,
    })
  })

  it('works with waitForMutinyIdle directly on CDP sessions', async () => {
    const { clock } = createFakeClock()
    const cdp = makeMockCdp([
      { idleAttr: 'false', busyAttr: 'fonts' },
      { idleAttr: 'true', busyAttr: null },
    ])

    const result = await waitForMutinyIdle(cdp, {
      timeoutMs: 500,
      pollIntervalMs: 20,
      clock,
    })

    expect(result).toEqual({
      status: 'idle',
      elapsedMs: 20,
      reads: 2,
    })
  })

  it('uses a strictly read-only DOM expression that reads only data-mutiny-idle and data-mutiny-busy', () => {
    document.body.innerHTML = `<div id="editor" ${MUTINY_IDLE_ATTRIBUTE}="false" ${MUTINY_BUSY_ATTRIBUTE}="loading-sheet" data-secret="do-not-expose"></div>`
    const beforeHtml = document.body.innerHTML

    // Evaluate the read-only expression against jsdom document.
    const snapshot = (0, eval)(READ_MUTINY_IDLE_EXPRESSION) as EditorIdleProbeSnapshot
    expect(snapshot).toEqual({ idleAttr: 'false', busyAttr: 'loading-sheet' })
    expect(Object.keys(snapshot).sort()).toEqual(['busyAttr', 'idleAttr'])
    expect(document.body.innerHTML).toBe(beforeHtml)

    // Custom selector support preserves exact read-only shape.
    const customExpr = buildReadMutinyIdleExpression('#editor')
    const customSnapshot = (0, eval)(customExpr) as EditorIdleProbeSnapshot
    expect(customSnapshot).toEqual({ idleAttr: 'false', busyAttr: 'loading-sheet' })
  })
})
