import { createElement, Fragment } from 'react'
import { toast } from 'sonner'
import type { ModelSession, SentEdit } from './model-session'

/** How long a notice stays after "wait a moment", or with a warning to read: longer than the usual few seconds. */
const LONG_MS = 20_000

const NOT_OPEN = "The model this change was made in isn't open, so it can't be undone here. Nothing was undone."

/** Refused undos share one message, however often Undo is pressed. */
export const UNDO_REFUSED = { id: 'undo-refused' }

/** A label as the title of a notice. */
export const noticeTitle = (label: string) => (label === 'edit' ? 'Your change' : `${label.charAt(0).toUpperCase()}${label.slice(1)}`)

/** Take back this edit and no other, or say why not. */
export function undoOrSay(edit: SentEdit, session: ModelSession | null): void {
  const refused = session ? session.undoEdit(edit) : { message: NOT_OPEN }
  if (refused) toast.error(refused.message, UNDO_REFUSED)
}

/**
 * The notice after an edit, one for each edit: what it did, what to look at (`edit.note`), and an Undo that takes back
 * that edit or nothing, and says why. While the edit is still saving the notice stays, so the person can press Undo again.
 */
export function noticeWithUndo(title: string, edit: SentEdit, session: () => ModelSession | null): void {
  let presses = 0
  const show = (wait?: string) => {
    // Each in an element of its own: a screen reader then reads only what is new, not the warning again.
    const description = createElement(Fragment, null, edit.note && createElement('span', null, edit.note), edit.note && wait && ' ', wait && createElement('span', null, wait))
    toast(title, {
      id: edit.key,
      // A millisecond longer each time: the toast only starts its time again when the length changes.
      ...(edit.note === undefined && wait === undefined ? {} : { description, duration: LONG_MS + presses++ }),
      action: {
        label: 'Undo',
        onClick: (event) => {
          const open = session()
          const refused = open ? open.undoEdit(edit) : { message: NOT_OPEN, wait: false }
          if (!refused) return
          if (!refused.wait) {
            toast.error(refused.message, UNDO_REFUSED)
            return
          }
          // Keeps the notice from closing on this press.
          event.preventDefault()
          show(refused.message)
        },
      },
    })
  }
  show()
}
