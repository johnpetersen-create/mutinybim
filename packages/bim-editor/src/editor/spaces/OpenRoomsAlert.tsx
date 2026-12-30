'use client'

import { notClosedWords, openBoundedSpaces, type ElementId, type ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Button } from '../../ui/button'

/**
 * Rooms whose walls opened after an edit ("Office 101 is no longer closed: a
 * wall was moved or removed near the east side"). Each keeps its last
 * outline; Select picks the room and the wall that changed. Undo takes back
 * the edit that opened the room, and isn't offered when that wasn't yours.
 */
export function OpenRoomsAlert({ model, onSelect, undoOpened }: { readonly model: ModelState; readonly onSelect?: (ids: readonly ElementId[]) => void; readonly undoOpened?: (spaceId: ElementId) => (() => void) | undefined }) {
  const open = openBoundedSpaces(model.elements)
  if (open.length === 0) return null
  return (
    <Alert variant="destructive" data-testid="spaces-open-rooms">
      <AlertTitle>{open.length === 1 ? 'A room is no longer closed' : `${open.length} rooms are no longer closed`}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        {open.map((s) => {
          const culprit = s.bounds.kind === 'bounded' ? s.bounds.open?.elementId : undefined
          const undo = undoOpened?.(s.id)
          return (
            <div key={s.id} className="flex flex-wrap items-center gap-2" data-testid="spaces-open-room" data-space={s.id}>
              <span>{notClosedWords(model.elements, s)}. It keeps its last outline.</span>
              {onSelect ? (
                <Button size="sm" variant="outline" onClick={() => onSelect(culprit ? [s.id, culprit] : [s.id])}>
                  Select
                </Button>
              ) : null}
              {undo ? (
                <Button size="sm" variant="outline" onClick={undo}>
                  Undo
                </Button>
              ) : null}
            </div>
          )
        })}
      </AlertDescription>
    </Alert>
  )
}
