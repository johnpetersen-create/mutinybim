import { toast } from 'sonner'
import type { ModelSession, SentEdit } from './model-session'

/** How long a notice stays after "wait a moment": the usual few seconds would close it before the second press. */
const WAIT_MS = 20_000

const NOT_OPEN = "The model this change was made in isn't open, so it can't be undone here. Nothing was undone."

/**
 * The notice after an edit. Its Undo takes back that edit or nothing, and says why. While the edit is still saving
 * the notice stays, so the person can press Undo again.
 */
export function noticeWithUndo(title: string, edit: SentEdit, session: () => ModelSession | null): void {
  let presses = 0
  const show = (id?: string | number, description?: string) => {
    const shown = toast(title, {
      id,
      description,
      // A millisecond longer each time: the toast only starts its time again when the length changes.
      ...(description === undefined ? {} : { duration: WAIT_MS + presses++ }),
      action: {
        label: 'Undo',
        onClick: (event) => {
          const open = session()
          const refused = open ? open.undoEdit(edit) : { message: NOT_OPEN, wait: false }
          if (!refused) return
          if (!refused.wait) {
            toast.error(refused.message)
            return
          }
          // Keeps the notice from closing on this press.
          event.preventDefault()
          show(shown, refused.message)
        },
      },
    })
  }
  show()
}
