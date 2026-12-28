import { CHORD_CONSUMED } from './chord-consumed'
import { keyOwnedByPicker } from './key-owned-by-picker'
import { typingInField } from './typing-in-field'

// The model and drawing listen in capture order, which changes when a view opens.
// A command that consumes the second key must also retire every other pending first key.
export function finishShortcut(event: KeyboardEvent) {
  event.preventDefault()
  event.stopImmediatePropagation()
  window.dispatchEvent(new Event(CHORD_CONSUMED))
}

export function onShortcutReset(reset: () => void, pointerDown: (event: PointerEvent) => void = reset) {
  window.addEventListener(CHORD_CONSUMED, reset)
  window.addEventListener('pointerdown', pointerDown, true)
  window.addEventListener('focusin', reset, true)
  window.addEventListener('blur', reset)
  return () => {
    window.removeEventListener(CHORD_CONSUMED, reset)
    window.removeEventListener('pointerdown', pointerDown, true)
    window.removeEventListener('focusin', reset, true)
    window.removeEventListener('blur', reset)
  }
}

export function shortcutBlocked(target: EventTarget | null) {
  return typingInField(target) || keyOwnedByPicker(target) ||
    document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
}

export function listenForChords(press: (event: KeyboardEvent) => void, reset: () => void, pointerDown?: (event: PointerEvent) => void) {
  const unsubscribe = onShortcutReset(reset, pointerDown)
  const onKey = (e: KeyboardEvent) => {
    if (e.repeat) return
    if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey ||
        !/^[a-z]$/i.test(e.key) || shortcutBlocked(e.target)) {
      reset()
      return
    }
    press(e)
  }
  window.addEventListener('keydown', onKey, true)
  return () => {
    reset()
    window.removeEventListener('keydown', onKey, true)
    unsubscribe()
  }
}
