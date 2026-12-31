'use client'

import { Check, UserPlus } from 'lucide-react'
import type { EditorGuestLink } from '@permitzip/bim-editor-host'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { clockTime } from '../walk/link-end'
import type { GuestInvite } from './use-guest-link'

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What guests don't see or hear in the building, or null when it is all there. */
export function leftOutWords({ leftOut, linkedModels = 0 }: Pick<EditorGuestLink, 'leftOut' | 'linkedModels'>): string | null {
  const others = Object.values(leftOut.kinds).reduce((sum, n) => sum + n, 0)
  const parts = [
    ...(leftOut.fileParts ? [some(leftOut.fileParts, 'part that comes', 'parts that come') + ' from a file'] : []),
    ...(leftOut.pictures ? [some(leftOut.pictures, 'picture on a material', 'pictures on materials')] : []),
    ...(linkedModels ? [some(linkedModels, 'linked model')] : []),
    ...(others ? [some(others, 'item') + ' from add-ons that have no guest version'] : []),
  ]
  const words = [
    ...(parts.length > 0 ? [`Guests don't see ${parts.join(' or ')}.`] : []),
    ...(leftOut.lamps ? [`${some(leftOut.lamps, 'light shines', 'lights shine')} for guests as ${leftOut.lamps === 1 ? 'a plain one' : 'plain ones'}, because the shape of ${leftOut.lamps === 1 ? 'its' : 'their'} light is in a file.`] : []),
    ...(leftOut.sounds ? [`Guests don't hear ${some(leftOut.sounds, "of the game's sounds", "of the game's sounds")}, because ${leftOut.sounds === 1 ? 'it comes' : 'they come'} from a web address.`] : []),
  ]
  return words.length > 0 ? words.join(' ') : null
}

/** Beside the meeting it leads to: the only place a project is opened to people without an account, so it says all it does. */
export function InviteGuests({ invite: { bookingUrl, link, busy, copied, byHand, copy, endsSoon, keep, end } }: { readonly invite: GuestInvite }) {
  const missing = link && leftOutWords(link)
  const blurred = (act: () => void) => (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 0) e.currentTarget.blur()
    act()
  }
  return (
    <div className="flex flex-col gap-1.5 border-t pt-2" data-testid="meet-invite">
      <div className="flex gap-1">
        <Button size="sm" variant="outline" className="h-7 flex-1 px-2 text-xs" disabled={busy} data-testid="meet-invite-copy" onClick={blurred(copy)}>
          {copied ? <Check data-icon="inline-start" /> : <UserPlus data-icon="inline-start" />}
          {copied ? 'Link copied' : link?.open ? 'Copy guest link' : 'Invite guests'}
        </Button>
        {link && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-destructive" disabled={busy} data-testid="meet-invite-end" onClick={blurred(end)}>End link</Button>}
      </div>
      {bookingUrl && <Button asChild variant="outline" size="sm"><a href={bookingUrl} target="_blank" rel="noreferrer">Generate meeting link</a></Button>}
      {byHand && <Input readOnly autoFocus aria-label="Guest link" className="h-7 text-xs" value={byHand} onFocus={(e) => e.currentTarget.select()} />}
      <p className="text-muted-foreground">
        Anyone with this link can walk, play and talk in this building {link ? `until ${clockTime(link.expires)}` : 'for two hours'}, without an account.
        They get a copy of what the 3D view they start in shows, and what the view of each game shows, with the names shown on parts.
        They can play every game in this model. No drawings, notes or files. They may keep what they&apos;ve been sent.
      </p>
      {link && endsSoon && (
        <div className="flex items-center gap-2" role="status">
          <span className="flex-1">Every guest leaves at {clockTime(link.expires)}.</span>
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} data-testid="meet-invite-keep" onClick={blurred(keep)}>Keep open</Button>
        </div>
      )}
      {link?.direct && <p>Voice connects people directly, so guests and your team can see each other&apos;s internet address.</p>}
      {link && !link.open && <p role="status">This link no longer lets anyone in. {some(link.guests, 'guest is', 'guests are')} still here.</p>}
      {link?.open && link.guests > 0 && <p role="status">{some(link.guests, 'guest')} here.</p>}
      {missing && <p>{missing}</p>}
    </div>
  )
}
