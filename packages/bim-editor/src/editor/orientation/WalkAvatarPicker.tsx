'use client'

import { useEffect, useState } from 'react'
import { ChevronDown, PersonStanding } from 'lucide-react'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { Button } from '../../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '../../ui/dropdown-menu'

/** Older viewers and test doubles lack some of these. */
export type AvatarViewer = Partial<Pick<ModelViewer3D, 'avatarChoices' | 'wearAvatar' | 'avatarNow' | 'avatarPlainHere' | 'onAvatarsChange'>>

/** The part type this person last chose to walk as, on this device, or `PLAIN_PERSON`. It applies in any model that has it. */
const STORAGE_KEY = 'mutinybim:walk-avatar:v1'
/** As long as an id may be when others are told it (`presenceSchema`). */
const MAX_ID = 200
const DEFAULT = 'default'
/** A row's value in the menu. An id may be any word, `default` too. */
const rowOf = (id: string) => `id:${id}`

function readChoice(): string | null {
  try {
    const id = window.localStorage.getItem(STORAGE_KEY)
    return id !== null && id.length <= MAX_ID ? id : null
  } catch {
    return null
  }
}

function rememberChoice(id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(STORAGE_KEY)
    else window.localStorage.setItem(STORAGE_KEY, id)
  } catch {
    // Private browsing: the choice lasts this walk.
  }
}

/** Who you walk as. Mounted while a walk runs, and puts on what was last chosen. */
export function WalkAvatarPicker({ viewer }: { viewer: AvatarViewer }) {
  const [chosen, setChosen] = useState(readChoice)
  // Read when the menu opens too: a script may have just saved a new avatar.
  const [choices, setChoices] = useState(() => viewer.avatarChoices?.() ?? [])
  const [now, setNow] = useState(() => viewer.avatarNow?.() ?? null)
  useEffect(() => {
    const look = () => {
      setChoices(viewer.avatarChoices?.() ?? [])
      setNow(viewer.avatarNow?.() ?? null)
    }
    viewer.wearAvatar?.(readChoice())
    look()
    return viewer.onAvatarsChange?.(look)
  }, [viewer])
  if (!viewer.avatarChoices || !viewer.wearAvatar) return null
  const worn = choices.find((c) => c.id === chosen)
  const wear = (value: string) => {
    const id = value === DEFAULT ? null : value.slice(rowOf('').length)
    setChosen(id)
    rememberChoice(id)
    viewer.wearAvatar?.(id, 'You')
    setNow(viewer.avatarNow?.() ?? null)
  }
  // Whoever chose nobody is one of the everyday people, and sees here which.
  const given = worn ? undefined : choices.find((c) => c.id === now)
  return (
    <DropdownMenu onOpenChange={(open) => open && setChoices(viewer.avatarChoices?.() ?? [])}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className="mt-2 w-full" aria-label="Avatar">
          <PersonStanding data-icon="inline-start" />
          <span className="truncate">{worn?.name ?? given?.name ?? 'Default person'}</span>
          <ChevronDown data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-80 w-64 overflow-y-auto"
        // Letters find a name in the list; they don't walk. Focus goes back to the walk, not the button.
        onKeyDown={(e) => {
          if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation()
        }}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Avatar</DropdownMenuLabel>
          {viewer.avatarPlainHere?.() && (
            <p className="px-2 pb-1.5 text-xs text-muted-foreground">This computer can’t draw this avatar, so you see the plain person. Others may see it in full.</p>
          )}
          <DropdownMenuRadioGroup value={worn ? rowOf(worn.id) : DEFAULT} onValueChange={wear}>
            <DropdownMenuRadioItem value={DEFAULT}>{given ? `Default: ${given.name}` : 'Default person'}</DropdownMenuRadioItem>
            {choices.map((c) => (
              <DropdownMenuRadioItem key={c.id} value={rowOf(c.id)}>
                {c.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
