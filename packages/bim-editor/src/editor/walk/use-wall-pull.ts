import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { canonicalJson, fineLengthText, type Command, type ModelState } from '@permitzip/bim-kernel'
import type { HollowMetalWallChange } from '@permitzip/bim-pack-architecture'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { WALL_COPY_CHANGED } from '../wall-change-revision'
import type { SubmitCommand } from '../views-sheets/types'
import type { WalkPartCatalogEntry } from './walk-live-edit'

/** Optional live-edit capabilities inside Walk, backed by the editor's existing session and transaction pipeline. */
export interface WalkLiveEditHost {
  /** Current live model snapshot for reading element identity and editable properties. */
  model(): ModelState | null
  /** Available part types from the editor's existing catalog. */
  partCatalog(): readonly WalkPartCatalogEntry[]
  /** Render a non-mutating preview of a kernel command without changing the saved model. */
  preview(command: Command): { readonly ok: true; readonly summary?: readonly string[] } | { readonly ok: false; readonly message: string }
  /** Clear any active live preview and restore the saved model view. */
  clearPreview(): void
  /** Commit a confirmed Live Edit command through the editor's existing transaction, validation, authorization, and undo pipeline. */
  submit(command: Parameters<SubmitCommand>[0], label: string, settled: (refused: string | null) => void): string | null
  /** Undo via the editor's existing undo stack. Returns refusal text or null on success. */
  undo(): string | null
  /** Whether an undo entry is currently available. */
  canUndo(): boolean
}

/** How a walk edits the model. Only an editor's page has one, and only for someone who may edit. */
export interface WalkEdit {
  /** One edit that makes a wall this thick, with what follows it, worked out from the model as this page has it now. Or why not. */
  wall(wallId: string, thicknessMm: number): HollowMetalWallChange
  /** How thick a wall is in the model as this page has it now. Null when it is gone. */
  thickness(wallId: string): number | null
  /** Hear each time that model changes. Returns an unsubscribe. */
  onChange(listener: () => void): () => void
  /** Reserve undo until submission takes over, or the pending edit is cancelled. */
  reserve(): { active(): boolean; release(): void } | null
  /** The editor's own way to send an edit. Returns why it wasn't sent. `settled` hears null once the server has it, or why it doesn't. */
  submit(command: Parameters<SubmitCommand>[0], label: string, settled: (refused: string | null) => void): string | null
  /** Opt-in Live Edit mode hooks (preview, discard, catalog, undo). Absent in legacy callers/read-only views. */
  readonly live?: WalkLiveEditHost | null
}

const READY = 'Hold and pull toward you, or press + and −, to change this wall'
const PULLING = 'Pull or push. Let go to save it, Esc to leave it as it was.'
const WAIT = 'Still saving the last change. Try again in a moment.'
const CHANGED = 'Not saved. This wall changed just before. Try again.'
const SAVED_MS = 6000
const REFUSED_MS = 9000
const DROPPED_MS = 3000
/** A wall that can go neither this much up nor down isn't offered (mm). */
const TRY_MM = 10
/** The model keeps a wall's thickness to a tenth of a millimeter. */
const same = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) < 0.06
/** Runs once the page has drawn what it was just told to show. */
const afterPaint = (run: () => void) => requestAnimationFrame(() => { setTimeout(run) })

/** Lets a walker change the wall under their finger. Returns what to tell them about it, "" for nothing. */
export function useWallPull(viewer: ModelViewer3D, edit: WalkEdit | null): string {
  const [said, setSaid] = useState('')
  useEffect(() => {
    if (!edit || !viewer.startWallPull) return
    let saving = false
    let holding = false
    let heldCopy: string | undefined
    let over = false
    let cancelQueued: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    /** The size the words up now say a wall has. */
    let stated: { readonly wallId: string; readonly mm: number } | null = null
    let tried: { readonly wallId: string; readonly mm: number; readonly can: boolean } | null = null
    /** Whether the wall under the finger can change at all. Worked out once for each wall and size. */
    const offered = () => {
      const wallId = viewer.touchedWall()?.wallId
      const mm = wallId === undefined ? null : edit.thickness(wallId)
      if (wallId === undefined || mm === null) return false
      if (tried?.wallId !== wallId || tried.mm !== mm) tried = { wallId, mm, can: edit.wall(wallId, mm + TRY_MM).ok || edit.wall(wallId, mm - TRY_MM).ok }
      return tried.can
    }
    const rest = () => {
      clearTimeout(timer)
      timer = undefined
      stated = null
      setSaid(holding ? PULLING : offered() ? READY : '')
    }
    const say = (text: string, ms?: number) => {
      clearTimeout(timer)
      stated = null
      timer = ms === undefined ? undefined : setTimeout(rest, ms)
      setSaid(text)
    }
    /** How an edit ended, and the size it says the wall has now. Someone who has left the walk hears it from the page. */
    const ended = (text: string, ms: number, size: typeof stated = null) => {
      saving = false
      if (over) return void toast(text)
      say(text, ms)
      stated = size
    }
    const stop = viewer.startWallPull({
      // The next change is worked out from this one, so it waits to hear that this one held.
      refuses(wallId, thicknessMm) {
        if (saving) return WAIT
        const change = edit.wall(wallId, thicknessMm)
        if (!change.ok) return change.problems.join(' ')
        const generation = change.command.exactCopy?.generation
        heldCopy ??= generation
        return heldCopy === generation ? null : WALL_COPY_CHANGED
      },
      pulling(problem) {
        holding = true
        say(problem ?? PULLING)
      },
      dropped(why) {
        heldCopy = undefined
        holding = false
        if (saving) say(WAIT)
        else if (why === null) rest()
        else say(why, DROPPED_MS)
      },
      edit(wallId, thicknessMm, done, fromMm) {
        const previewedCopy = heldCopy
        heldCopy = undefined
        holding = false
        if (saving) {
          done()
          return say(WAIT)
        }
        // The model can change after the last wrist frame but before release or a key press.
        const was = edit.thickness(wallId)
        if (!same(was, fromMm)) {
          done()
          return say(CHANGED, REFUSED_MS)
        }
        const change = edit.wall(wallId, thicknessMm)
        if (!change.ok) {
          done()
          return say(change.problems.join(' '), REFUSED_MS)
        }
        if (previewedCopy && previewedCopy !== change.command.exactCopy?.generation) {
          done()
          return say(WALL_COPY_CHANGED, REFUSED_MS)
        }
        const label = change.command.label ?? 'Wall thickness'
        const queued = edit.reserve()
        if (!queued) {
          done()
          return say(CHANGED, REFUSED_MS)
        }
        saving = true
        say(`Saving. ${label}.`)
        // Working an edit into the picture of a big model holds the page, so they read that first.
        // A queued change belongs to this editing session, even if Edit comes back before paint.
        cancelQueued = () => {
          queued.release()
          done()
          ended('Not saved. Editing ended before the change was sent.', REFUSED_MS)
        }
        afterPaint(() => {
          if (over) return
          cancelQueued = undefined
          try {
            if (!queued.active()) return ended(CHANGED, REFUSED_MS)
            // Someone may have set a frame in this wall since. This edit would change the wall and leave their frame as it was.
            const still = edit.wall(wallId, thicknessMm)
            if (still.ok && still.command.exactCopy?.generation !== change.command.exactCopy?.generation) return ended(WALL_COPY_CHANGED, REFUSED_MS)
            // A bare wall command holds only the destination. Check its starting size as well.
            if (!same(edit.thickness(wallId), was) || !still.ok || canonicalJson(still.command) !== canonicalJson(change.command)) {
              return ended(CHANGED, REFUSED_MS)
            }
            const unsent = edit.submit(change.command, label, (refused) => {
              const now = edit.thickness(wallId)
              if (refused === null) ended(`Saved. ${label}. Ctrl+Z puts it back.`, SAVED_MS, { wallId, mm: thicknessMm })
              else if (now === null || same(now, was)) ended(`Not saved. ${refused}`, REFUSED_MS)
              else if (same(now, thicknessMm)) ended(`Someone else just made this wall ${fineLengthText(now, 'metric')}.`, REFUSED_MS, { wallId, mm: now })
              else ended(`Someone else changed this wall first. It is ${fineLengthText(now, 'metric')} now. Try again.`, REFUSED_MS, { wallId, mm: now })
            })
            if (unsent !== null) ended(`Not saved. ${unsent}`, REFUSED_MS)
          } finally {
            // A sent command is now protected by its acknowledgement listener.
            queued.release()
            done()
          }
        })
      },
    })
    const unhear = viewer.onWallTouch(() => { if (!saving && !holding && timer === undefined) rest() })
    // Once the wall is undone or changed again, those words are about an edit that is past.
    const unwatch = edit.onChange(() => { if (stated && !same(edit.thickness(stated.wallId), stated.mm)) rest() })
    rest()
    return () => {
      over = true
      cancelQueued?.()
      clearTimeout(timer)
      unhear()
      unwatch()
      stop()
      setSaid('')
    }
  }, [viewer, edit])
  return said
}
