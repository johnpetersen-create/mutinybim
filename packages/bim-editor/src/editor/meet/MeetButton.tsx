'use client'

import { Mic, MicOff, Users } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import type { MeetRoom } from './room'
import type { Meet } from './use-meet'

/** The project's one Meet control: start, join the one that is on, or show the one you are in. */
export function MeetButton({ meet, panelOpen, onTogglePanel }: { readonly meet: Meet; readonly panelOpen: boolean; readonly onTogglePanel: () => void }) {
  if (!meet.available && !meet.room) return null
  if (meet.room) return <InMeeting room={meet.room} open={panelOpen} onToggle={onTogglePanel} />
  const on = meet.people > 0
  if (!on && !meet.canStart) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="sm" variant={on ? 'default' : 'outline'} className="h-7 px-2 text-xs" disabled={meet.joining} data-testid="meet"
          onClick={(e) => {
            // Space jumps while walking; a focused button would take it.
            if (e.detail > 0) e.currentTarget.blur()
            meet.join()
          }}>
          <Users data-icon="inline-start" />
          {meet.joining ? 'Joining…' : on ? `Meeting · ${meet.people} · Join` : 'Meet'}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{on ? 'Talk while you walk. Your microphone starts off.' : 'Walk this model together and talk. Anyone who can open the project can join.'}</TooltipContent>
    </Tooltip>
  )
}

/** Stays in the header, so a live microphone always shows, whatever is hidden over the model. */
function InMeeting({ room, open, onToggle }: { readonly room: MeetRoom; readonly open: boolean; readonly onToggle: () => void }) {
  const muted = useSyncExternalStore(room.subscribe, () => room.snapshot()?.muted ?? true, () => true)
  const people = useSyncExternalStore(room.subscribe, () => room.snapshot()?.people.length ?? 1, () => 1)
  return (
    <Button size="sm" variant="secondary" className="h-7 px-2 text-xs" aria-expanded={open} data-testid="meet-in"
      aria-label={`Meeting, ${people} ${people === 1 ? 'person' : 'people'}, your microphone is ${muted ? 'off' : 'on'}`}
      onClick={(e) => {
        if (e.detail > 0) e.currentTarget.blur()
        onToggle()
      }}>
      {muted ? <MicOff data-icon="inline-start" /> : <Mic data-icon="inline-start" className="text-(--mutiny-selection)" />}
      Meeting · {people}
    </Button>
  )
}
