/**
 * Read-only wait-for-idle and step-capture primitives for browser drivers and
 * end-to-end screen checks observing `data-mutiny-idle` / `data-mutiny-busy`
 * on the editor root (`[data-mutiny-idle]`).
 *
 * Core contract (permitzip/mutinybim#3522):
 * - Read-only: only reads `data-mutiny-idle` and `data-mutiny-busy` attributes;
 *   never mutates page DOM or model state.
 * - Zero arbitrary fixed sleeps: resolves immediately once `data-mutiny-idle="true"`
 *   (or after `stableReads` consecutive idle observations if requested).
 * - Fail-closed timeout: when `timeoutMs` elapses before idle, returns
 *   `{ status: "not_idle", lastReason, elapsedMs, reads, screenshotSkipped: true }`
 *   and strictly never invokes the screenshot callback.
 */

export const MUTINY_IDLE_ATTRIBUTE = 'data-mutiny-idle' as const
export const MUTINY_BUSY_ATTRIBUTE = 'data-mutiny-busy' as const
export const MUTINY_IDLE_SELECTOR = `[${MUTINY_IDLE_ATTRIBUTE}]` as const

export const MISSING_IDLE_ATTRIBUTE_REASON = 'missing-idle-attribute' as const
export const INVALID_IDLE_ATTRIBUTE_REASON = 'invalid-idle-attribute' as const
export const UNKNOWN_BUSY_REASON = 'unknown' as const
export const READ_ERROR_BUSY_REASON = 'read-error' as const

export const DEFAULT_EDITOR_IDLE_TIMEOUT_MS = 10_000
export const DEFAULT_EDITOR_IDLE_POLL_INTERVAL_MS = 50

/** Raw read-only attribute values sampled from `[data-mutiny-idle]`. */
export interface EditorIdleProbeSnapshot {
  /** Value of `data-mutiny-idle`, or `null` when no `[data-mutiny-idle]` element exists. */
  readonly idleAttr: string | null
  /** Value of `data-mutiny-busy`, or `null` when absent. */
  readonly busyAttr: string | null
}

/** Normalized interpretation of a single read-only attribute probe. */
export interface ParsedEditorIdleSnapshot {
  readonly idle: boolean
  readonly reason: string | null
  readonly missing: boolean
}

export interface EditorIdleClock {
  /** Current monotonic timestamp in milliseconds. */
  now(): number
  /** Wait for `ms` milliseconds on this clock. */
  sleep(ms: number): Promise<void>
}

export const SYSTEM_EDITOR_IDLE_CLOCK: EditorIdleClock = Object.freeze({
  now: () => Date.now(),
  sleep: (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms)
    }),
})

export interface EditorIdleWaitOptions {
  /** Maximum time to wait before returning `status: "not_idle"`. Defaults to `10_000` ms. */
  readonly timeoutMs?: number
  /** Poll interval in milliseconds for probe-based waiting. Defaults to `50` ms. */
  readonly pollIntervalMs?: number
  /**
   * Number of consecutive `"true"` observations required before settling.
   * Defaults to `1` (settles immediately on the first `"true"` read).
   */
  readonly stableReads?: number
  /** Injectable clock for deterministic unit tests. Defaults to `SYSTEM_EDITOR_IDLE_CLOCK`. */
  readonly clock?: EditorIdleClock
  /** Optional abort signal to stop waiting early (returns `not_idle` with the last reason). */
  readonly signal?: AbortSignal
}

export interface EditorIdleSettledResult {
  readonly status: 'idle'
  readonly elapsedMs: number
  readonly reads: number
}

export interface EditorNotIdleResult {
  readonly status: 'not_idle'
  readonly lastReason: string
  readonly elapsedMs: number
  readonly reads: number
  readonly screenshotSkipped: true
}

export type WaitForEditorIdleResult = EditorIdleSettledResult | EditorNotIdleResult

export interface CaptureStepAfterEditorIdleOptions<TScreenshot = unknown> extends EditorIdleWaitOptions {
  /** Optional step label preserved in the structured result for traces. */
  readonly stepName?: string
  /** Optional action to execute before waiting for the editor to become idle. */
  readonly runStep?: () => void | Promise<void>
  /** Read-only probe returning the current `data-mutiny-idle` / `data-mutiny-busy` attributes. */
  readonly readState: () => EditorIdleProbeSnapshot | null | Promise<EditorIdleProbeSnapshot | null>
  /**
   * Screenshot callback invoked ONLY after the editor settles to `status: "idle"`.
   * Strictly NEVER called when waiting times out with `status: "not_idle"`.
   */
  readonly captureScreenshot?: () => TScreenshot | Promise<TScreenshot>
}

export interface CapturedIdleStepResult<TScreenshot = unknown> {
  readonly status: 'idle'
  readonly stepName?: string
  readonly elapsedMs: number
  readonly reads: number
  readonly screenshotTaken: boolean
  readonly screenshot?: TScreenshot
}

export interface SkippedNotIdleStepResult {
  readonly status: 'not_idle'
  readonly stepName?: string
  readonly lastReason: string
  readonly elapsedMs: number
  readonly reads: number
  readonly screenshotTaken: false
  readonly screenshotSkipped: true
}

export type CaptureStepAfterEditorIdleResult<TScreenshot = unknown> =
  | CapturedIdleStepResult<TScreenshot>
  | SkippedNotIdleStepResult

/**
 * Parse a read-only attribute snapshot from `[data-mutiny-idle]`.
 * Fails closed: anything other than exact `idleAttr === "true"` is treated as not idle.
 */
export function parseEditorIdleAttributes(
  snapshot: EditorIdleProbeSnapshot | null | undefined,
): ParsedEditorIdleSnapshot {
  if (!snapshot || snapshot.idleAttr === null) {
    return { idle: false, reason: MISSING_IDLE_ATTRIBUTE_REASON, missing: true }
  }
  const idleAttr = snapshot.idleAttr.trim()
  const busyAttr = snapshot.busyAttr?.trim() || null
  if (idleAttr === 'true') {
    return { idle: true, reason: null, missing: false }
  }
  if (idleAttr === 'false') {
    return { idle: false, reason: busyAttr ?? UNKNOWN_BUSY_REASON, missing: false }
  }
  return { idle: false, reason: busyAttr ?? INVALID_IDLE_ATTRIBUTE_REASON, missing: false }
}

/**
 * Read `data-mutiny-idle` and `data-mutiny-busy` from a live DOM root without
 * mutating any element or exposing model data.
 */
export function readEditorIdleFromRoot(
  root: ParentNode | Element | null | undefined,
  selector: string = MUTINY_IDLE_SELECTOR,
): EditorIdleProbeSnapshot | null {
  if (!root) return null
  let target: Element | null = null
  if (
    'hasAttribute' in root &&
    typeof root.hasAttribute === 'function' &&
    selector === MUTINY_IDLE_SELECTOR &&
    root.hasAttribute(MUTINY_IDLE_ATTRIBUTE)
  ) {
    target = root
  } else if ('querySelector' in root && typeof root.querySelector === 'function') {
    target = root.querySelector(selector)
  }
  if (!target) return null
  return {
    idleAttr: target.getAttribute(MUTINY_IDLE_ATTRIBUTE),
    busyAttr: target.getAttribute(MUTINY_BUSY_ATTRIBUTE),
  }
}

function validateWaitOptions(options: EditorIdleWaitOptions): {
  readonly timeoutMs: number
  readonly pollIntervalMs: number
  readonly stableReads: number
  readonly clock: EditorIdleClock
  readonly signal: AbortSignal | undefined
} {
  const timeoutMs = options.timeoutMs ?? DEFAULT_EDITOR_IDLE_TIMEOUT_MS
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_EDITOR_IDLE_POLL_INTERVAL_MS
  const stableReads = options.stableReads ?? 1
  const clock = options.clock ?? SYSTEM_EDITOR_IDLE_CLOCK

  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError('timeoutMs must be a finite number >= 0.')
  }
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
    throw new RangeError('pollIntervalMs must be a finite number > 0.')
  }
  if (!Number.isInteger(stableReads) || stableReads < 1) {
    throw new RangeError('stableReads must be an integer >= 1.')
  }

  return { timeoutMs, pollIntervalMs, stableReads, clock, signal: options.signal }
}

function readClockNow(clock: EditorIdleClock): number {
  const value = clock.now()
  if (!Number.isFinite(value)) {
    throw new RangeError('EditorIdleClock.now() must return a finite millisecond timestamp.')
  }
  return value
}

/**
 * Wait until `readState()` reports `data-mutiny-idle="true"` (for `stableReads`
 * consecutive reads), or until `timeoutMs` expires.
 *
 * Returns `{ status: "idle", elapsedMs, reads }` when settled, or
 * `{ status: "not_idle", lastReason, elapsedMs, reads, screenshotSkipped: true }`
 * on timeout or abort.
 */
export async function waitForEditorIdle(
  readState: () => EditorIdleProbeSnapshot | null | Promise<EditorIdleProbeSnapshot | null>,
  options: EditorIdleWaitOptions = {},
): Promise<WaitForEditorIdleResult> {
  const { timeoutMs, pollIntervalMs, stableReads, clock, signal } = validateWaitOptions(options)
  const startMs = readClockNow(clock)

  let reads = 0
  let consecutiveIdle = 0
  let lastReason: string = MISSING_IDLE_ATTRIBUTE_REASON

  for (;;) {
    let parsed: ParsedEditorIdleSnapshot
    try {
      const snapshot = await readState()
      parsed = parseEditorIdleAttributes(snapshot)
    } catch {
      parsed = { idle: false, reason: READ_ERROR_BUSY_REASON, missing: false }
    }
    reads += 1

    const nowMs = readClockNow(clock)
    const elapsedMs = Math.max(0, nowMs - startMs)

    if (parsed.idle) {
      consecutiveIdle += 1
      if (consecutiveIdle >= stableReads) {
        return Object.freeze({
          status: 'idle' as const,
          elapsedMs,
          reads,
        })
      }
    } else {
      consecutiveIdle = 0
      lastReason = parsed.reason ?? UNKNOWN_BUSY_REASON
    }

    const remainingMs = timeoutMs - elapsedMs
    if (signal?.aborted || remainingMs <= 0) {
      return Object.freeze({
        status: 'not_idle' as const,
        lastReason: parsed.idle ? UNKNOWN_BUSY_REASON : lastReason,
        elapsedMs,
        reads,
        screenshotSkipped: true as const,
      })
    }

    const stepMs = Math.min(pollIntervalMs, remainingMs)
    await clock.sleep(stepMs)
    if (readClockNow(clock) <= nowMs) {
      throw new Error('EditorIdleClock.sleep() did not advance clock.now().')
    }
  }
}

export interface WaitForEditorIdleInDomOptions {
  /** CSS selector locating the editor root. Defaults to `[data-mutiny-idle]`. */
  readonly selector?: string
  /** Maximum time to wait before returning `status: "not_idle"`. Defaults to `10_000` ms. */
  readonly timeoutMs?: number
  /** Optional abort signal to cancel observation early. */
  readonly signal?: AbortSignal
}

/**
 * Observe a live DOM subtree with `MutationObserver` until `[data-mutiny-idle]`
 * settles to `"true"`, with zero polling interval and zero fixed sleep.
 * Falls back to `not_idle` with `lastReason` when `timeoutMs` expires.
 */
export function waitForEditorIdleInDom(
  root: ParentNode | Element,
  options: WaitForEditorIdleInDomOptions = {},
): Promise<WaitForEditorIdleResult> {
  const selector = options.selector ?? MUTINY_IDLE_SELECTOR
  const timeoutMs = options.timeoutMs ?? DEFAULT_EDITOR_IDLE_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError('timeoutMs must be a finite number >= 0.')
  }

  const startMs = Date.now()
  let reads = 0
  let lastReason: string = MISSING_IDLE_ATTRIBUTE_REASON

  const sample = (): ParsedEditorIdleSnapshot => {
    reads += 1
    const parsed = parseEditorIdleAttributes(readEditorIdleFromRoot(root, selector))
    if (!parsed.idle) {
      lastReason = parsed.reason ?? UNKNOWN_BUSY_REASON
    }
    return parsed
  }

  const initial = sample()
  if (initial.idle) {
    return Promise.resolve(
      Object.freeze({
        status: 'idle' as const,
        elapsedMs: Math.max(0, Date.now() - startMs),
        reads,
      }),
    )
  }

  if (timeoutMs === 0 || options.signal?.aborted) {
    return Promise.resolve(
      Object.freeze({
        status: 'not_idle' as const,
        lastReason,
        elapsedMs: Math.max(0, Date.now() - startMs),
        reads,
        screenshotSkipped: true as const,
      }),
    )
  }

  if (typeof MutationObserver === 'undefined') {
    return waitForEditorIdle(() => readEditorIdleFromRoot(root, selector), {
      timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
    })
  }

  return new Promise<WaitForEditorIdleResult>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let observer: MutationObserver | null = null

    const finish = (result: WaitForEditorIdleResult) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      observer?.disconnect()
      options.signal?.removeEventListener('abort', onAbort)
      resolve(Object.freeze(result))
    }

    const checkNow = () => {
      const parsed = sample()
      if (parsed.idle) {
        finish({
          status: 'idle',
          elapsedMs: Math.max(0, Date.now() - startMs),
          reads,
        })
      }
    }

    const onAbort = () => {
      const parsed = sample()
      finish(
        parsed.idle
          ? {
              status: 'idle',
              elapsedMs: Math.max(0, Date.now() - startMs),
              reads,
            }
          : {
              status: 'not_idle',
              lastReason,
              elapsedMs: Math.max(0, Date.now() - startMs),
              reads,
              screenshotSkipped: true,
            },
      )
    }

    observer = new MutationObserver(() => {
      checkNow()
    })
    observer.observe(root, {
      attributes: true,
      attributeFilter: [MUTINY_IDLE_ATTRIBUTE, MUTINY_BUSY_ATTRIBUTE],
      childList: true,
      subtree: true,
    })

    options.signal?.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => {
      const parsed = sample()
      finish(
        parsed.idle
          ? {
              status: 'idle',
              elapsedMs: Math.max(0, Date.now() - startMs),
              reads,
            }
          : {
              status: 'not_idle',
              lastReason,
              elapsedMs: Math.max(0, Date.now() - startMs),
              reads,
              screenshotSkipped: true,
            },
      )
    }, timeoutMs)
  })
}

/**
 * Execute an optional browser step, wait for `[data-mutiny-idle="true"]` with
 * a time limit, and invoke `captureScreenshot` ONLY when the editor settles to
 * idle. On timeout, records `status: "not_idle"` with `lastReason` and
 * strictly skips taking a screenshot for that step.
 */
export async function captureStepAfterEditorIdle<TScreenshot = unknown>(
  options: CaptureStepAfterEditorIdleOptions<TScreenshot>,
): Promise<CaptureStepAfterEditorIdleResult<TScreenshot>> {
  if (options.runStep) {
    await options.runStep()
  }

  const waitResult = await waitForEditorIdle(options.readState, options)

  if (waitResult.status === 'not_idle') {
    return Object.freeze({
      status: 'not_idle' as const,
      ...(options.stepName !== undefined ? { stepName: options.stepName } : {}),
      lastReason: waitResult.lastReason,
      elapsedMs: waitResult.elapsedMs,
      reads: waitResult.reads,
      screenshotTaken: false as const,
      screenshotSkipped: true as const,
    })
  }

  if (!options.captureScreenshot) {
    return Object.freeze({
      status: 'idle' as const,
      ...(options.stepName !== undefined ? { stepName: options.stepName } : {}),
      elapsedMs: waitResult.elapsedMs,
      reads: waitResult.reads,
      screenshotTaken: false,
    })
  }

  const screenshot = await options.captureScreenshot()
  return Object.freeze({
    status: 'idle' as const,
    ...(options.stepName !== undefined ? { stepName: options.stepName } : {}),
    elapsedMs: waitResult.elapsedMs,
    reads: waitResult.reads,
    screenshotTaken: true,
    screenshot,
  })
}
