'use client'

import { useEffect, useRef } from 'react'
import { gridArcOf, isReferencePlane, type BimElement, type Command, type ModelState } from '@permitzip/bim-kernel'
import { CHORD_MS } from './create-similar'
import { typingInField } from './input/typing-in-field'

/**
 * Revit-style two-key chords and 2-click sessions for model Trim/Extend (`T R`)
 * and Align (`A L`).
 *
 * Both recognizers mirror `CreateSimilarChord` (`C S`) and `CopyChord` (`C C`):
 * any other key in between, a pause longer than `CHORD_MS`, modifier keys, or
 * typing in an input/textarea/select breaks the chord.
 */

/** Tracks the two-key chord `T` then `R` (Trim/Extend to Corner). */
export class TrimExtendChord {
  private armedAt: number | null = null

  press(key: string, now: number): boolean {
    const k = key.toLowerCase()
    if (k === 't') {
      this.armedAt = now
      return false
    }
    const done = k === 'r' && this.armedAt !== null && now - this.armedAt <= CHORD_MS
    this.armedAt = null
    return done
  }

  reset(): void {
    this.armedAt = null
  }
}

/** Tracks the two-key chord `A` then `L` (Align). */
export class AlignChord {
  private armedAt: number | null = null

  press(key: string, now: number): boolean {
    const k = key.toLowerCase()
    if (k === 'a') {
      this.armedAt = now
      return false
    }
    const done = k === 'l' && this.armedAt !== null && now - this.armedAt <= CHORD_MS
    this.armedAt = null
    return done
  }

  reset(): void {
    this.armedAt = null
  }
}

export interface TrimAlignChordOptions {
  /** Editing is live and a model/plan surface is active. */
  readonly active: boolean
  readonly onTrimExtend: () => void
  readonly onAlign: () => void
}

/**
 * Keyboard `T R` runs Trim/Extend to Corner and `A L` runs Align.
 * Listens in the capture phase so the second key never leaks into single-key tools.
 */
export function useTrimAlignChords(opts: TrimAlignChordOptions): void {
  const latest = useRef(opts)
  useEffect(() => {
    latest.current = opts
  })
  useEffect(() => {
    const tr = new TrimExtendChord()
    const al = new AlignChord()
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || typingInField(e.target) || !latest.current.active) {
        tr.reset()
        al.reset()
        return
      }
      if (tr.press(e.key, e.timeStamp)) {
        al.reset()
        e.preventDefault()
        e.stopImmediatePropagation()
        latest.current.onTrimExtend()
        return
      }
      if (al.press(e.key, e.timeStamp)) {
        tr.reset()
        e.preventDefault()
        e.stopImmediatePropagation()
        latest.current.onAlign()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}

export type TrimExtendMode = 'corner' | 'single'

export type TrimExtendCommand = Extract<Command, { type: 'trim_extend_runs' }>
export type AlignElementsCommand = Extract<Command, { type: 'align_elements' }>

export type TrimExtendStepResult =
  | { readonly status: 'need_second'; readonly primaryId: string; readonly hint: string }
  | { readonly status: 'ready'; readonly command: TrimExtendCommand; readonly undoLabel: string; readonly hint: string }
  | { readonly status: 'refused'; readonly reason: string }

/** Trim and align work to straight lines, as the kernel's own refusal says. */
function arcGridReason(el: BimElement | undefined): string | null {
  return el?.kind === 'grid' && gridArcOf(el) ? `Grid line ${el.label} is drawn on an arc, and this works to straight lines. Click a straight grid line or a reference plane.` : null
}

function isValidTrimPrimary(el: BimElement | undefined, mode: TrimExtendMode): boolean {
  if (!el) return false
  if (el.kind === 'run_segment') return true
  if (mode === 'single') {
    return el.kind === 'wall' || el.kind === 'grid' || isReferencePlane(el)
  }
  return false
}

/**
 * Pure 2-click state machine for Trim/Extend (`corner` or `single`).
 * First pick locks `primaryId`; second pick produces the exact kernel
 * `trim_extend_runs` command and resets for the next pair.
 */
export class TrimExtendSession {
  readonly mode: TrimExtendMode
  private _primaryId: string | null = null

  constructor(mode: TrimExtendMode = 'corner') {
    this.mode = mode
  }

  get primaryId(): string | null {
    return this._primaryId
  }

  get step(): 1 | 2 {
    return this._primaryId === null ? 1 : 2
  }

  initialHint(): string {
    return this.mode === 'corner'
      ? 'Trim/Extend to Corner (TR): click the first pipe or duct run. Esc to stop.'
      : 'Trim/Extend Single: click the boundary run, wall, or grid line first. Esc to stop.'
  }

  pick(elementId: string, model?: Pick<ModelState, 'elements'>): TrimExtendStepResult {
    if (!elementId) return { status: 'refused', reason: 'Click a straight pipe, duct, or conduit run.' }
    const el = model?.elements[elementId]
    if (this._primaryId === null) {
      const arc = this.mode === 'single' ? arcGridReason(el) : null
      if (arc) return { status: 'refused', reason: arc }
      if (model && !isValidTrimPrimary(el, this.mode)) {
        return {
          status: 'refused',
          reason:
            this.mode === 'corner'
              ? 'Trim/Extend to Corner works on straight pipe, duct, or conduit runs. Click a straight run.'
              : 'Trim/Extend boundary must be a straight run, wall, grid line, or reference plane.',
        }
      }
      this._primaryId = elementId
      return {
        status: 'need_second',
        primaryId: elementId,
        hint:
          this.mode === 'corner'
            ? 'First run picked. Now click the second run to join or trim to a corner. Esc to cancel.'
            : 'Boundary picked. Now click the run to trim or extend to it. Esc to cancel.',
      }
    }
    if (elementId === this._primaryId) {
      return { status: 'refused', reason: 'Pick a different second run to trim or extend.' }
    }
    if (model && el?.kind !== 'run_segment') {
      return { status: 'refused', reason: 'The second element must be a straight pipe, duct, or conduit run.' }
    }
    const primaryId = this._primaryId
    this._primaryId = null
    const command: TrimExtendCommand = {
      type: 'trim_extend_runs',
      mode: this.mode,
      primaryId,
      targetIds: [elementId],
    }
    return {
      status: 'ready',
      command,
      undoLabel: this.mode === 'corner' ? 'trim/extend runs to corner' : 'trim/extend run to boundary',
      hint:
        this.mode === 'corner'
          ? 'Trimmed/extended to corner. Click another first run, or Esc to stop.'
          : 'Trimmed/extended to boundary. Click another boundary, or Esc to stop.',
    }
  }

  reset(): void {
    this._primaryId = null
  }
}

export type AlignAxis = 'center' | 'x' | 'y' | 'elevation'

export type AlignStepResult =
  | { readonly status: 'need_target'; readonly referenceId: string; readonly hint: string }
  | { readonly status: 'ready'; readonly command: AlignElementsCommand; readonly undoLabel: string; readonly hint: string }
  | { readonly status: 'refused'; readonly reason: string }

function isValidAlignReference(el: BimElement | undefined): boolean {
  if (!el) return false
  return (
    el.kind === 'run_segment' ||
    el.kind === 'wall' ||
    el.kind === 'grid' ||
    el.kind === 'part' ||
    el.kind === 'column' ||
    el.kind === 'level' ||
    isReferencePlane(el)
  )
}

function isValidAlignTarget(el: BimElement | undefined): boolean {
  if (!el) return false
  return el.kind === 'run_segment' || el.kind === 'part' || el.kind === 'wall'
}

/**
 * Pure 2-click state machine for Align (`AL`).
 * First pick locks `referenceId`; second pick produces the exact kernel
 * `align_elements` command (default `axis: "center"`) and resets for the next pair.
 */
export class AlignSession {
  readonly axis: AlignAxis
  private _referenceId: string | null = null

  constructor(axis: AlignAxis = 'center') {
    this.axis = axis
  }

  get referenceId(): string | null {
    return this._referenceId
  }

  get step(): 1 | 2 {
    return this._referenceId === null ? 1 : 2
  }

  initialHint(): string {
    return 'Align (AL): click the reference run, wall, grid, or part first. Esc to stop.'
  }

  pick(elementId: string, model?: Pick<ModelState, 'elements'>): AlignStepResult {
    if (!elementId) return { status: 'refused', reason: 'Click an element to align.' }
    const el = model?.elements[elementId]
    if (this._referenceId === null) {
      const arc = arcGridReason(el)
      if (arc) return { status: 'refused', reason: arc }
      if (model && !isValidAlignReference(el)) {
        return { status: 'refused', reason: 'Reference must be a straight run, wall, grid, part, column, or reference plane.' }
      }
      if (el?.kind === 'level' && this.axis !== 'elevation') {
        return { status: 'refused', reason: `${el.name} is a level, so it only sets a height. Click a run, wall, grid, column or part to line up with.` }
      }
      this._referenceId = elementId
      return {
        status: 'need_target',
        referenceId: elementId,
        hint: 'Reference picked. Now click the run, part, or wall to align to it. Esc to cancel.',
      }
    }
    if (elementId === this._referenceId) {
      return { status: 'refused', reason: 'Pick a different element to align to the reference.' }
    }
    if (model && !isValidAlignTarget(el)) {
      return { status: 'refused', reason: 'Only straight runs, parts, and walls can be aligned.' }
    }
    const referenceId = this._referenceId
    this._referenceId = null
    const command: AlignElementsCommand = {
      type: 'align_elements',
      referenceId,
      elementIds: [elementId],
      axis: this.axis,
    }
    return {
      status: 'ready',
      command,
      undoLabel: 'align element',
      hint: 'Aligned to reference. Click another reference, or Esc to stop.',
    }
  }

  reset(): void {
    this._referenceId = null
  }
}
