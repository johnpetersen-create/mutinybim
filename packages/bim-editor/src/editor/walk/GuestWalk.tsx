'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { modelEnvelopeSchema, PLAY_MODEL_ID, unitSystemOf } from '@permitzip/bim-kernel'
import { Progress } from '../../ui/progress'
import { useModelLamps } from '../lighting/use-model-lamps'
import type { MeetInput } from '../meet/use-meet'
import { GuestSession, type GuestLine, type GuestState } from './guest-session'
import { clockTime, useEndsSoon } from './link-end'
import { useWalk } from './use-walk'
import { GuestTour } from '../preview/GuestTour'
import { WalkShell } from './WalkShell'

/** The same guest projection as a live visit, loaded once for a release. */
export const frozenWalk = z.looseObject({
  model: modelEnvelopeSchema.refine(model => model.modelId === PLAY_MODEL_ID),
  startViewId: z.string().nullable(),
})

interface Props {
  readonly wireframe?: boolean | undefined
  readonly onWalk?: (() => void) | undefined
  readonly line: GuestLine
  readonly relay?: MeetInput['relay']
  readonly voiceWorker?: MeetInput['voiceWorker']
  /** Out for good, and why. */
  readonly onOut: (why: string) => void
}

/** A guest's whole page: the building, and the walk everyone else has. What a walk can do is in `useWalk` and `WalkShell`. */
export default function GuestWalk({ wireframe, onWalk, line, relay, voiceWorker, onOut }: Props) {
  const place = useRef<HTMLDivElement | null>(null)
  const [session, setSession] = useState<GuestSession | null>(null)
  const latest = useRef(onOut)
  useEffect(() => { latest.current = onOut })
  useEffect(() => {
    if (!place.current) return
    const next = new GuestSession(place.current, line, (why) => latest.current(why))
    setSession(next)
    return () => next.dispose()
  }, [line])
  return (
    <main data-walk-loading={!session ? '' : undefined} className="relative min-h-0 flex-1 overflow-hidden bg-background text-foreground">
      <div ref={place} className="absolute inset-0" data-testid="guest-building" />
      {session && <Inside wireframe={wireframe} onWalk={onWalk} session={session} relay={relay} voiceWorker={voiceWorker} />}
    </main>
  )
}

function Inside({ wireframe, onWalk, session, relay, voiceWorker }: Pick<Props, 'wireframe' | 'onWalk' | 'relay' | 'voiceWorker'> & { readonly session: GuestSession }) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot)
  const { viewer, model, view, views, ready, me, online } = state
  const nothing = useCallback(() => undefined, [])
  const walk = useWalk({
    viewer, me, view, views, ready, showModel: nothing,
    session: session.walks, branch: null, online, denied: false,
    ...(relay ? { relay, relayInside: true } : {}),
    ...(voiceWorker ? { voiceWorker } : {}),
    joinOnly: true, joinOnOpen: !session.frozen, onJoined: nothing,
  })
  useModelLamps(viewer, model)
  // On their feet even when no meeting is on.
  useEffect(() => { if (ready && !onWalk) viewer?.enterWalk() }, [ready, viewer, onWalk])
  if (onWalk && ready && viewer && model) return <GuestTour wireframe={wireframe} viewer={viewer} model={model} onWalk={onWalk} />
  return (
    <>
      {ready && model && <WalkShell walk={walk} shown units={unitSystemOf(model)} alone solo={session.frozen} />}
      {(!session.frozen || !ready || state.problem) && <Status state={state} />}
    </>
  )
}

function Status({ state: { ready, online, arrived, problem, model, endsAt } }: { readonly state: GuestState }) {
  const endsSoon = useEndsSoon(endsAt)
  if (!ready) {
    return (
      <div role="status" data-walk-loading={!problem ? '' : undefined} className="absolute inset-0 z-40 grid place-content-center gap-3 bg-background text-center text-sm">
        {problem ?? (model ? 'Building the 3D model…' : 'Getting the building…')}
        {!problem && <Progress value={model ? 100 : arrived * 100} className="w-56" aria-label="Loading" />}
      </div>
    )
  }
  const note = problem ?? (!online ? 'The connection dropped. Coming back…' : endsSoon && endsAt !== null ? `This link ends at ${clockTime(endsAt)}. Ask the host to keep it open.` : null)
  return note && <p role="status" className="absolute left-1/2 top-3 z-40 -translate-x-1/2 rounded-lg border bg-background/95 px-3 py-1.5 text-xs shadow-md">{note}</p>
}
