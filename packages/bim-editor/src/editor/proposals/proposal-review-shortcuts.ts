import { keyOwnedByPicker } from '../input/key-owned-by-picker'
import { typingInField } from '../input/typing-in-field'

/**
 * Keyboard review shortcuts for stepping through a proposal's changes (#2267):
 * - `J` / `K`: step to the next / previous change (clamped to queue bounds)
 * - `Y` / `N`: mark the focused change keep / drop
 *
 * Pure and DOM-safe so the reducer can be verified directly in unit tests as
 * well as through the drawer's capture-phase keydown listener.
 */

export interface ProposalReviewShortcutEvent {
  readonly key: string
  readonly metaKey?: boolean
  readonly ctrlKey?: boolean
  readonly altKey?: boolean
  readonly defaultPrevented?: boolean
  readonly isComposing?: boolean
  readonly repeat?: boolean
  readonly target?: EventTarget | null
}

export interface ProposalReviewShortcutState {
  /** Whether the proposal change review UI is open and active. */
  readonly open: boolean
  /** Whether a review decision is currently in flight (blocks keep/drop mutations). */
  readonly busy: boolean
  /** Ordered change IDs currently shown in the review queue. */
  readonly rowIds: readonly string[]
  /** Zero-based index of the currently focused change. */
  readonly currentIndex: number
  /** Optional IDs whose keep/drop state cannot be toggled by keyboard. */
  readonly lockedIds?: ReadonlySet<string>
  /** Optional override for modal dialog detection; defaults to querying DOM when available. */
  readonly dialogOpen?: boolean
}

export type ProposalReviewShortcutIntent =
  | { readonly type: 'step'; readonly index: number; readonly changed: boolean }
  | { readonly type: 'keep'; readonly id: string }
  | { readonly type: 'drop'; readonly id: string }

/** True when a keydown belongs to a text field, contentEditable host, picker, or modal dialog. */
export function isProposalReviewShortcutBlocked(target: EventTarget | null, dialogOpen?: boolean): boolean {
  if (typingInField(target) || keyOwnedByPicker(target)) return true
  if (typeof Element !== 'undefined' && target instanceof Element) {
    if (target.closest('[contenteditable]:not([contenteditable="false"])') !== null) return true
  }
  if (dialogOpen !== undefined) return dialogOpen
  return typeof document !== 'undefined' && document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
}

/** Map a keydown event and review queue state to a step/keep/drop intent, or `null` to ignore. */
export function resolveProposalReviewShortcut(
  event: ProposalReviewShortcutEvent,
  state: ProposalReviewShortcutState,
): ProposalReviewShortcutIntent | null {
  if (!state.open || state.rowIds.length === 0) return null
  if (event.defaultPrevented || event.isComposing || event.repeat) return null
  if (event.metaKey || event.ctrlKey || event.altKey) return null
  if (isProposalReviewShortcutBlocked(event.target ?? null, state.dialogOpen)) return null

  const currentIndex = Math.max(0, Math.min(state.rowIds.length - 1, state.currentIndex))
  const currentId = state.rowIds[currentIndex]
  if (!currentId) return null

  switch (event.key.toLowerCase()) {
    case 'j': {
      const nextIndex = Math.min(state.rowIds.length - 1, currentIndex + 1)
      return { type: 'step', index: nextIndex, changed: nextIndex !== currentIndex }
    }
    case 'k': {
      const nextIndex = Math.max(0, currentIndex - 1)
      return { type: 'step', index: nextIndex, changed: nextIndex !== currentIndex }
    }
    case 'y': {
      if (state.busy || state.lockedIds?.has(currentId)) return null
      return { type: 'keep', id: currentId }
    }
    case 'n': {
      if (state.busy || state.lockedIds?.has(currentId)) return null
      return { type: 'drop', id: currentId }
    }
    default:
      return null
  }
}
