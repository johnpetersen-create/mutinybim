import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { AskChange, AskPlace } from '@permitzip/bim-sync/meetings'
import type { ModelSession } from '../model-session'
import type { WalkLine } from '../walk/walk-line'
import type { Shown } from './proposed'
import type { MeetRoom, Relay } from './room'

const NO_CHANGES: readonly AskChange[] = []

export interface AskFrom {
  readonly place: AskPlace | undefined
  readonly example: string
}

type Target = { readonly kind: 'come' | 'follow'; readonly id: string }

export interface MeetInput {
  /** The open model's connection, kept through a dropped line and a change of branch. */
  readonly session: Pick<WalkLine, 'watchMeeting' | 'meet' | 'servesMeetings' | 'shareWalk' | 'followWalker' | 'comeToWalker' | 'hearWalker'> | null
  /** Asks this person's own assistant for a change. Absent for a guest, who has none here. */
  readonly asker?: Pick<ModelSession, 'mayAsk' | 'askPlace' | 'askExample' | 'showProposed'> | null
  /** Each branch has its own meeting. */
  readonly branch: string | null
  /** The line is up, to the branch shown. */
  readonly online: boolean
  /** The server refused this person: the line won't come back. */
  readonly denied: boolean
  readonly walking: boolean
  /** Put this person into Walk in the open model, on this spot of the room so nobody lands in anybody. */
  readonly goWalk: (place: number) => void
  readonly relay?: (signal: AbortSignal) => Promise<Relay>
  /** The relay answers only people who are already in the meeting. */
  readonly relayInside?: boolean
  /** A guest: joins a meeting that is on, and never starts one. */
  readonly joinOnly?: boolean
  readonly voiceWorker?: () => Worker
  /** The address asked to join on open. */
  readonly joinOnOpen: boolean
  readonly onJoined: () => void
  /** Somebody has a change to approve, so its line has to be on screen. */
  readonly onChange: () => void
}

export interface Meet {
  /** Meetings work here: connected, to a server that has them. */
  readonly available: boolean
  /** Someone who can only join has nothing to start. */
  readonly canStart: boolean
  /** How many are in the meeting on this model now (0: none is on). */
  readonly people: number
  readonly joining: boolean
  /** Why this person didn't get in, until they try again. */
  readonly turnedAway: string | null
  /** Set once this person is in. */
  readonly room: MeetRoom | null
  readonly walking: boolean
  readonly following: string | null
  /** Start the meeting, or join the one that is on. */
  readonly join: () => void
  readonly follow: (id: string) => void
  readonly stopFollowing: () => void
  /** Where this person stands and looks, to go with what they ask their assistant, and something they could ask for there. Null when they can't ask here. */
  readonly askFrom: (() => AskFrom) | null
  /** How much of each change people have to approve can be seen in the building. */
  readonly shown: Readonly<Record<string, Shown>>
}

/** This person's slot in the meeting, in the order people joined. */
function placeOf(room: MeetRoom | null): number {
  const state = room?.snapshot()
  return Math.max(0, state?.people.findIndex((p) => p.id === state.you) ?? 0)
}

/**
 * The project's meeting, as the editor sees it. This part loads with the editor, so it only knows how many
 * are in. Voice and chat (`room.ts`, `MeetPanel`) load the first time someone joins.
 */
export function useMeet({ session, asker, branch, online, denied, walking, goWalk, relay, relayInside, joinOnly = false, voiceWorker, joinOnOpen, onJoined, onChange }: MeetInput): Meet {
  const [people, setPeople] = useState(0)
  const [room, setRoom] = useState<MeetRoom | null>(null)
  const [joining, setJoining] = useState(false)
  const [turnedAway, setTurnedAway] = useState<string | null>(null)
  const [following, setFollowing] = useState<string | null>(null)
  const roomRef = useRef<MeetRoom | null>(null)
  const target = useRef<Target | null>(null)
  const stopFollow = useRef<(() => void) | null>(null)
  const sharing = useRef(false)
  /** The join that is loading. A newer one, or leaving the model, replaces it. */
  const loading = useRef<symbol | null>(null)
  const wasIn = useRef(false)
  const latest = useRef({ session, goWalk, relay, relayInside, voiceWorker, walking, people })
  useEffect(() => { latest.current = { session, goWalk, relay, relayInside, voiceWorker, walking, people } })

  const you = useSyncExternalStore(
    useCallback((listen) => room?.subscribe(listen) ?? (() => undefined), [room]),
    () => room?.snapshot()?.you ?? null,
    () => null,
  )

  const stopFollowing = useCallback(() => {
    if (target.current?.kind === 'follow') target.current = null
    stopFollow.current?.()
    stopFollow.current = null
    setFollowing(null)
  }, [])

  // Someone can leave the meeting but keep walking in the same model.
  const lostFollow = useSyncExternalStore(
    useCallback((listen) => following ? room?.subscribe(listen) ?? (() => undefined) : () => undefined, [room, following]),
    () => following !== null && !room?.snapshot()?.people.some(p => p.id === following),
    () => false,
  )
  useEffect(() => { if (lostFollow) stopFollowing() }, [lostFollow, stopFollowing])

  /** Go to someone, or see what they see. Needs both of us walking, and their position, which arrives within a second. */
  const arrive = useCallback(() => {
    const { session: at } = latest.current
    const next = target.current
    const state = roomRef.current?.snapshot()
    if (!next || !at || !state || !sharing.current) return
    target.current = null
    // Walk can finish opening after the person we meant to visit has gone.
    if (!state.people.some(p => p.id === next.id)) return
    if (next.kind === 'come') {
      // Everyone counts the same list, so everyone gets their own spot round this person.
      const place = state.people.filter((p) => p.id !== next.id).findIndex((p) => p.id === state.you) + 1
      return at.comeToWalker(next.id, place)
    }
    stopFollow.current = at.followWalker(next.id, (why) => {
      stopFollow.current = null
      setFollowing(null)
      const name = roomRef.current?.snapshot()?.people.find((p) => p.id === next.id)?.name
      if (why === 'lost' && name) toast(`${name} isn't walking right now.`)
    })
    setFollowing(stopFollow.current ? next.id : null)
  }, [])

  const goTo = useCallback((next: Target) => {
    stopFollowing()
    target.current = next
    if (latest.current.walking) arrive()
    else latest.current.goWalk(placeOf(roomRef.current))
  }, [arrive, stopFollowing])

  const join = useCallback(() => {
    const { session: at } = latest.current
    if (!at || roomRef.current || !at.servesMeetings()) return
    const mine = Symbol('join')
    loading.current = mine
    setJoining(true)
    setTurnedAway(null)
    // Straight into the model. Everything else catches up while they walk.
    if (!latest.current.walking) latest.current.goWalk(latest.current.people)
    const stillWanted = () => loading.current === mine && latest.current.session === at
    import('./room').then(({ MeetRoom: Room }) => {
      if (!stillWanted()) return
      const next = new Room({
        send: (act) => at.meet(act),
        ...(latest.current.relay ? { relay: latest.current.relay } : {}),
        ...(latest.current.relayInside ? { relayInside: true } : {}),
        ...(latest.current.voiceWorker ? { voiceWorker: latest.current.voiceWorker } : {}),
        hear: (id) => at.hearWalker(id),
        gather: (id) => goTo({ kind: 'come', id }),
        over: (message) => {
          if (roomRef.current !== next) return
          if (!wasIn.current) setTurnedAway(message)
          wasIn.current = false
          stopFollowing()
          target.current = null
          roomRef.current = null
          setRoom(null)
          setJoining(false)
          if (message) toast(message)
        },
      })
      roomRef.current = next
      setRoom(next)
      return next.join(true)
    }).catch((err: unknown) => {
      console.error('[meeting] could not load', err)
      if (!stillWanted()) return
      setJoining(false)
      toast.error("The meeting couldn't load. Check your connection, then try again.")
    })
  }, [goTo, stopFollowing])

  // Another model or branch has its own meeting, so changing it leaves this one.
  useEffect(() => {
    if (!session) return
    const stop = session.watchMeeting((message) => {
      if (message.type === 'meeting_status') setPeople(message.people)
      else {
        const { event } = message
        // Leaving the meeting keeps the model connection. Rejoining can reuse the same id.
        if (event.kind === 'gone' && event.id === target.current?.id) target.current = null
        roomRef.current?.receive(event)
      }
    })
    return () => {
      stop()
      loading.current = null
      roomRef.current?.leave()
      setPeople(0)
      setJoining(false)
    }
  }, [session, branch])

  const wasOnline = useRef(online)
  useEffect(() => {
    if (online === wasOnline.current) return
    wasOnline.current = online
    if (!online) roomRef.current?.dropped()
    else if (roomRef.current) void roomRef.current.join(roomRef.current.alone())
  }, [online])

  // The refusal comes when the page tries to reconnect, so the meeting itself never got to say it.
  useEffect(() => {
    if (denied) roomRef.current?.receive({ kind: 'over', reason: 'access' })
  }, [denied])

  useEffect(() => {
    if (!you) return
    wasIn.current = true
    setJoining(false)
    const state = roomRef.current?.snapshot()
    // Start next to whoever is hosting, not alone somewhere else in the building.
    if (state && state.host !== you) target.current = { kind: 'come', id: state.host }
  }, [you])

  useEffect(() => {
    if (!you || !walking || !online || !session) return
    const stop = session.shareWalk(() => undefined)
    sharing.current = stop !== undefined
    arrive()
    return () => {
      sharing.current = false
      stop?.()
    }
  }, [you, walking, online, session, arrive])

  const available = online && (session?.servesMeetings() ?? false)
  const autoJoined = useRef(false)
  useEffect(() => {
    if (!joinOnOpen || !available || autoJoined.current || (joinOnly && people === 0)) return
    autoJoined.current = true
    onJoined()
    join()
  }, [joinOnOpen, joinOnly, people, available, join, onJoined])

  const follow = useCallback((id: string) => goTo({ kind: 'follow', id }), [goTo])
  const inside = you ? room : null
  const mayAsk = available && (asker?.mayAsk() ?? false)
  const askFrom = useMemo(() => (mayAsk && asker ? () => {
    const place = asker.askPlace()
    return { place, example: asker.askExample(place) }
  } : null), [mayAsk, asker])
  const changes = useSyncExternalStore(
    useCallback((listen) => room?.subscribe(listen) ?? (() => undefined), [room]),
    () => room?.snapshot()?.changes ?? NO_CHANGES,
    () => NO_CHANGES,
  )
  const [shown, setShown] = useState<Meet['shown']>({})
  useEffect(() => {
    if (!asker || changes.length === 0) return
    let over = false
    asker.showProposed(changes).then((next) => { if (!over) setShown(next) }, (err: unknown) => console.error('[meeting] a change could not be drawn', err))
    return () => {
      over = true
      void asker.showProposed([])
    }
  }, [asker, changes])
  const ready = changes.map((change) => change.id).join()
  useEffect(() => { if (ready) onChange() }, [ready, onChange])

  return useMemo(() => ({ available, canStart: !joinOnly, people, joining, turnedAway, room: inside, walking, following, join, follow, stopFollowing, askFrom, shown }),
    [available, joinOnly, people, joining, turnedAway, inside, walking, following, join, follow, stopFollowing, askFrom, shown])
}
