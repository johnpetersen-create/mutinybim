'use client'

import { useEffect, useRef, useState } from 'react'
import type { EditorPageBuildPort } from '@permitzip/bim-editor-host'
import type { ConnectionStatus, SaveState } from '@permitzip/bim-sync'
import { Alert, AlertDescription, AlertTitle, Button } from '@permitzip/bim-ui'
import { reloadPage } from '../contributions/chunk-error'
import { useNewPageBuild } from './useNewPageBuild'

/** Once a reason to wait is showing, look again this often so it goes away by itself. */
const WAIT_CHECK_MS = 1000

/** Why reloading now would lose work, in words, or null when nothing would be lost. */
export function reloadWaitReason({ status, save, midTool }: {
  readonly status: ConnectionStatus | 'read_only'
  readonly save: Pick<SaveState, 'pending'>
  /** A tool is on, so there may be a route, wall or note half drawn. */
  readonly midTool: boolean
}): string | null {
  const down = status === 'offline' || status === 'connecting' || status === 'catching_up'
  // Edits not saved yet live only in this tab: a reload would drop them.
  if (save.pending > 0) return down ? "Your latest edits aren't saved yet. Keep this tab open until the connection is back, then reload." : 'Your latest edits are still saving. Reload once they finish.'
  if (midTool) return "You're in the middle of something. Finish it, or press Esc to stop, then reload."
  if (down) return "The connection is down. Reload once it's back."
  return null
}

/**
 * Tells an open tab that the app was updated since it loaded. It never reloads
 * by itself: the person presses Reload, and while that would lose work it says
 * what to wait for instead.
 */
export function NewVersionNotice({ port, connected, sendPaused, waitReason }: {
  readonly port: EditorPageBuildPort | undefined
  readonly connected: boolean
  /** Reload was pressed: send any edit still held back (an arrow-key nudge waiting for the keys to pause). */
  readonly sendPaused: () => void
  /** Read when Reload is pressed, so it sees an edit made a moment before. */
  readonly waitReason: () => string | null
}) {
  const { newBuild, dismiss } = useNewPageBuild(port, connected)
  const [waiting, setWaiting] = useState<string | null>(null)

  const latestReason = useRef(waitReason)
  useEffect(() => {
    latestReason.current = waitReason
  }, [waitReason])
  const isWaiting = waiting !== null
  useEffect(() => {
    if (!isWaiting) return undefined
    const timer = setInterval(() => setWaiting(latestReason.current()), WAIT_CHECK_MS)
    return () => clearInterval(timer)
  }, [isWaiting])

  if (newBuild === null) return null
  const reload = () => {
    sendPaused()
    const reason = waitReason()
    setWaiting(reason)
    if (reason === null) reloadPage()
  }
  return (
    <div className="absolute top-3 left-1/2 z-40 w-max max-w-[min(26rem,calc(100%-1.5rem))] -translate-x-1/2" data-testid="new-version-notice">
      <Alert role="status" className="shadow-md">
        <AlertTitle>A new version of MutinyBIM is ready</AlertTitle>
        <AlertDescription data-testid="new-version-detail">
          {waiting ?? "Reload to use it. Finish anything you're typing first; your saved work stays as it is."}
        </AlertDescription>
        <div className="mt-2 flex gap-2">
          <Button type="button" size="sm" onClick={reload}>Reload</Button>
          <Button type="button" size="sm" variant="ghost" onClick={dismiss}>Not now</Button>
        </div>
      </Alert>
    </div>
  )
}
