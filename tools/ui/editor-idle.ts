// SPDX-License-Identifier: Apache-2.0
//
// Browser / Playwright / CDP screen-driver helper for MutinyBIM's read-only
// `data-mutiny-idle` readiness contract (permitzip/mutinybim#3522).
//
// Core invariants:
// - Read-only: reads ONLY `data-mutiny-idle` and `data-mutiny-busy` from
//   `[data-mutiny-idle]`. Never mutates DOM, never acts as a control, and
//   exposes no model data.
// - No fixed post-action sleeps: resolves immediately once the editor reports
//   `data-mutiny-idle="true"`.
// - Fail-closed timeout: on timeout returns `{ status: "not_idle", lastReason,
//   elapsedMs, reads, screenshotSkipped: true }` and strictly skips taking a
//   screenshot for that step.

import {
  captureStepAfterEditorIdle,
  MUTINY_BUSY_ATTRIBUTE,
  MUTINY_IDLE_ATTRIBUTE,
  MUTINY_IDLE_SELECTOR,
  waitForEditorIdle,
  type CaptureStepAfterEditorIdleResult,
  type EditorIdleProbeSnapshot,
  type EditorIdleWaitOptions,
  type WaitForEditorIdleResult,
} from '@permitzip/bim-editor/editor/idle-wait'

export {
  DEFAULT_EDITOR_IDLE_POLL_INTERVAL_MS,
  DEFAULT_EDITOR_IDLE_TIMEOUT_MS,
  INVALID_IDLE_ATTRIBUTE_REASON,
  MISSING_IDLE_ATTRIBUTE_REASON,
  MUTINY_BUSY_ATTRIBUTE,
  MUTINY_IDLE_ATTRIBUTE,
  MUTINY_IDLE_SELECTOR,
  READ_ERROR_BUSY_REASON,
  UNKNOWN_BUSY_REASON,
  type CaptureStepAfterEditorIdleResult,
  type EditorIdleClock,
  type EditorIdleProbeSnapshot,
  type EditorIdleSettledResult,
  type EditorIdleWaitOptions,
  type EditorNotIdleResult,
  type WaitForEditorIdleResult,
} from '@permitzip/bim-editor/editor/idle-wait'

/**
 * Minimal structural interface matching Playwright `Page` (or any browser page
 * adapter supporting `evaluate`) without requiring a runtime Playwright import.
 */
export interface MutinyIdlePageLike<TScreenshot = Uint8Array> {
  evaluate<R, Arg = unknown>(pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R>
  screenshot?(options?: Readonly<Record<string, unknown>>): Promise<TScreenshot>
}

/**
 * Minimal structural interface matching Chrome DevTools Protocol `CDPSession`
 * (`Runtime.evaluate`).
 */
export interface MutinyIdleCdpSessionLike {
  send(
    method: 'Runtime.evaluate',
    params: {
      readonly expression: string
      readonly returnByValue: true
      readonly awaitPromise?: false
    },
  ): Promise<{
    readonly result?: { readonly value?: unknown }
    readonly exceptionDetails?: unknown
  }>
}

export type MutinyIdleDriverTarget<TScreenshot = Uint8Array> =
  | MutinyIdlePageLike<TScreenshot>
  | MutinyIdleCdpSessionLike

export interface WaitForMutinyIdleOptions extends EditorIdleWaitOptions {
  /** CSS selector locating the editor root. Defaults to `[data-mutiny-idle]`. */
  readonly selector?: string
}

export interface RunStepAndCaptureWhenIdleOptions<TScreenshot = Uint8Array>
  extends WaitForMutinyIdleOptions {
  /** Optional step label recorded in the result for QC traces. */
  readonly stepName?: string
  /** Optional browser action executed before waiting for idle. */
  readonly runStep?: () => void | Promise<void>
  /**
   * Custom screenshot callback invoked ONLY when `data-mutiny-idle` settles to `"true"`.
   * If omitted and `target` is a Playwright-style page with `.screenshot()`, uses `target.screenshot(screenshotOptions)`.
   */
  readonly captureScreenshot?: () => TScreenshot | Promise<TScreenshot>
  /** Forwarded to `page.screenshot(screenshotOptions)` when `captureScreenshot` is not provided. */
  readonly screenshotOptions?: Readonly<Record<string, unknown>>
}

/**
 * Read-only JS expression for CDP `Runtime.evaluate` that inspects ONLY
 * `data-mutiny-idle` and `data-mutiny-busy` on the matched editor root.
 */
export function buildReadMutinyIdleExpression(selector: string = MUTINY_IDLE_SELECTOR): string {
  const safeSelector = JSON.stringify(selector)
  return `(() => { const el = document.querySelector(${safeSelector}); if (!el) return null; return { idleAttr: el.getAttribute(${JSON.stringify(MUTINY_IDLE_ATTRIBUTE)}), busyAttr: el.getAttribute(${JSON.stringify(MUTINY_BUSY_ATTRIBUTE)}) }; })()`
}

export const READ_MUTINY_IDLE_EXPRESSION = buildReadMutinyIdleExpression(MUTINY_IDLE_SELECTOR)

function normalizeProbeValue(raw: unknown): EditorIdleProbeSnapshot | null {
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const idleAttr = typeof record.idleAttr === 'string' ? record.idleAttr : null
  const busyAttr = typeof record.busyAttr === 'string' ? record.busyAttr : null
  return { idleAttr, busyAttr }
}

function isPageLike<TScreenshot>(
  target: MutinyIdleDriverTarget<TScreenshot>,
): target is MutinyIdlePageLike<TScreenshot> {
  return 'evaluate' in target && typeof target.evaluate === 'function'
}

/**
 * Read-only probe for Playwright-compatible `Page` instances.
 */
export async function readMutinyIdleFromPage<TScreenshot = Uint8Array>(
  page: MutinyIdlePageLike<TScreenshot>,
  selector: string = MUTINY_IDLE_SELECTOR,
): Promise<EditorIdleProbeSnapshot | null> {
  const raw = await page.evaluate(
    ({ sel, idleAttrName, busyAttrName }) => {
      const el = document.querySelector(sel)
      if (!el) return null
      return {
        idleAttr: el.getAttribute(idleAttrName),
        busyAttr: el.getAttribute(busyAttrName),
      }
    },
    {
      sel: selector,
      idleAttrName: MUTINY_IDLE_ATTRIBUTE,
      busyAttrName: MUTINY_BUSY_ATTRIBUTE,
    },
  )
  return normalizeProbeValue(raw)
}

/**
 * Read-only probe for raw Chrome DevTools Protocol sessions.
 */
export async function readMutinyIdleFromCdp(
  cdp: MutinyIdleCdpSessionLike,
  selector: string = MUTINY_IDLE_SELECTOR,
): Promise<EditorIdleProbeSnapshot | null> {
  const response = await cdp.send('Runtime.evaluate', {
    expression: buildReadMutinyIdleExpression(selector),
    returnByValue: true,
    awaitPromise: false,
  })
  if (response.exceptionDetails !== undefined) {
    throw new Error('CDP Runtime.evaluate failed while reading editor idle state.')
  }
  return normalizeProbeValue(response.result?.value)
}

/**
 * Wait for a Playwright `Page` or CDP session to observe `data-mutiny-idle="true"`
 * on `[data-mutiny-idle]` within `timeoutMs`.
 *
 * Returns `{ status: "idle", elapsedMs, reads }` when settled, or
 * `{ status: "not_idle", lastReason, elapsedMs, reads, screenshotSkipped: true }`
 * on timeout.
 */
export async function waitForMutinyIdle<TScreenshot = Uint8Array>(
  target: MutinyIdleDriverTarget<TScreenshot>,
  options: WaitForMutinyIdleOptions = {},
): Promise<WaitForEditorIdleResult> {
  const selector = options.selector ?? MUTINY_IDLE_SELECTOR
  const readState = isPageLike(target)
    ? () => readMutinyIdleFromPage(target, selector)
    : () => readMutinyIdleFromCdp(target, selector)
  return waitForEditorIdle(readState, options)
}

/**
 * Run an optional browser step, wait for `[data-mutiny-idle="true"]` with a
 * time limit, and take a screenshot ONLY when the editor settles to idle.
 * On `not_idle` timeout, returns `{ status: "not_idle", lastReason,
 * screenshotTaken: false, screenshotSkipped: true }` and strictly takes NO
 * screenshot for that step.
 */
export async function runStepAndCaptureWhenIdle<TScreenshot = Uint8Array>(
  target: MutinyIdleDriverTarget<TScreenshot>,
  options: RunStepAndCaptureWhenIdleOptions<TScreenshot> = {},
): Promise<CaptureStepAfterEditorIdleResult<TScreenshot>> {
  const selector = options.selector ?? MUTINY_IDLE_SELECTOR
  const readState = isPageLike(target)
    ? () => readMutinyIdleFromPage(target, selector)
    : () => readMutinyIdleFromCdp(target, selector)

  const captureScreenshot =
    options.captureScreenshot ??
    (isPageLike(target) && typeof target.screenshot === 'function'
      ? () => target.screenshot!(options.screenshotOptions)
      : undefined)

  return captureStepAfterEditorIdle({
    ...(options.stepName !== undefined ? { stepName: options.stepName } : {}),
    ...(options.runStep !== undefined ? { runStep: options.runStep } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
    ...(options.stableReads !== undefined ? { stableReads: options.stableReads } : {}),
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    readState,
    ...(captureScreenshot !== undefined ? { captureScreenshot } : {}),
  })
}
