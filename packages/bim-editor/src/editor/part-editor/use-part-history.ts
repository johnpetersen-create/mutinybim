import { useEffect, useRef } from 'react'
import { pickerOwnsKey } from '../escape-step'

// Canvas clicks, pointer capture and removing a focused handle can all leave
// focus on <body>. Claim only history shortcuts while this editor is mounted,
// before they bubble to the drawing's independent undo stack.
export function usePartHistory(undo: () => void, redo: () => void, blocked = false) {
  const typing = useRef<Element | null>(null)
  useEffect(() => {
    const finish = () => { typing.current = null }
    function history(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.isComposing || !(event.metaKey || event.ctrlKey)) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      if (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]')) return
      // A picker has no history. Consume the shortcut so the browser cannot
      // undo the last text edit and the part cannot undo its last operation.
      event.preventDefault()
      event.stopPropagation()
      finish()
      if (!blocked && !pickerOwnsKey(event.target)) (key === 'y' || event.shiftKey ? redo : undo)()
    }
    window.addEventListener('focusout', finish, true)
    window.addEventListener('keydown', history, true)
    return () => {
      window.removeEventListener('focusout', finish, true)
      window.removeEventListener('keydown', history, true)
    }
  }, [undo, redo, blocked])

  // A run of keystrokes in one field is a single part edit. Native text undo
  // still works until the user leaves the field.
  return () => {
    const field = document.activeElement
    const same = field !== null && field === typing.current
    typing.current = field instanceof HTMLInputElement && ['text','number','search'].includes(field.type)
      || field instanceof HTMLTextAreaElement ? field : null
    return same
  }
}
