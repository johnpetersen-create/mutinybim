'use client'

import { useEffect, useState } from 'react'
import { ChevronDown, PersonStanding } from 'lucide-react'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { Button } from '../../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '../../ui/dropdown-menu'

/** Older viewers and test doubles have neither. */
export type AvatarViewer = Partial<Pick<ModelViewer3D, 'avatarChoices' | 'wearAvatar'>>

/** The part type this person last chose to walk as, on this device. It applies in any model that has it. */
const STORAGE_KEY = 'mutinybim:walk-avatar:v1'
/** As long as an id may be when others are told it (`presenceSchema`). */
const MAX_ID = 200
const DEFAULT = 'default'

function readChoice(): string | null {
  try {
    const id = window.localStorage.getItem(STORAGE_KEY)
    return id && id.length <= MAX_ID ? id : null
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
  useEffect(() => {
    viewer.wearAvatar?.(readChoice())
  }, [viewer])
  if (!viewer.avatarChoices || !viewer.wearAvatar) return null
  const worn = choices.find((c) => c.id === chosen)
  const wear = (value: string) => {
    const id = value === DEFAULT ? null : value
    setChosen(id)
    rememberChoice(id)
    viewer.wearAvatar?.(id, 'You')
  }
  return (
    <DropdownMenu onOpenChange={(open) => open && setChoices(viewer.avatarChoices?.() ?? [])}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className="mt-2 w-full" aria-label="Avatar">
          <PersonStanding data-icon="inline-start" />
          <span className="truncate">{worn?.name ?? 'Default person'}</span>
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
          <DropdownMenuRadioGroup value={worn?.id ?? DEFAULT} onValueChange={wear}>
            <DropdownMenuRadioItem value={DEFAULT}>Default person</DropdownMenuRadioItem>
            {choices.map((c) => (
              <DropdownMenuRadioItem key={c.id} value={c.id}>
                {c.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
