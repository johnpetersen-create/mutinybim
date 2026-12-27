'use client'

import { useCallback, useEffect, useState } from 'react'
import type { EditorPageBuildPort } from '@permitzip/bim-editor-host'
import { pageBuildSchema } from '../../contracts/page-build'
import { readAnswer } from '../../contracts/read-answer'

/** A deploy normally drops the model connection, which checks at once. This catches one that didn't. */
export const PAGE_BUILD_CHECK_MS = 10 * 60_000
/** Switching back to the tab checks too, but not on every flick between tabs. */
export const PAGE_BUILD_RECHECK_MS = 60_000

const NONE_DISMISSED: ReadonlySet<string> = new Set()

/** The build the host serves now, or null when it doesn't say (an older server) or can't be reached. */
async function servedBuild(port: EditorPageBuildPort, signal: AbortSignal): Promise<string | null> {
  try {
    const answer = await port.read({ signal })
    if (answer.status === 404) return null
    return (await readAnswer(answer, pageBuildSchema, 'check for a new version')).build
  } catch (err) {
    // Nothing for the person to do: the next check asks again.
    if (!signal.aborted) console.warn('[page-build] checking for a new version failed', err)
    return null
  }
}

/**
 * Whether the host now serves a different build of the page than this tab
 * runs. It asks each time the model connection comes up (a deploy restarts the
 * server, so every open tab reconnects), when the person comes back to the tab,
 * and every ten minutes while the tab is in view.
 */
export function useNewPageBuild(port: EditorPageBuildPort | undefined, connected: boolean): { readonly newBuild: string | null; readonly dismiss: () => void } {
  const [served, setServed] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(NONE_DISMISSED)

  useEffect(() => {
    if (!port || port.running() === null || !connected) return undefined
    let asking: AbortController | null = null
    let askedAt = 0
    const check = () => {
      askedAt = Date.now()
      asking?.abort()
      const request = new AbortController()
      asking = request
      void servedBuild(port, request.signal).then((build) => {
        // No answer says nothing about the build, so a notice already up stays.
        if (build !== null && !request.signal.aborted) setServed(build)
      })
    }
    const inView = () => document.visibilityState === 'visible'
    const onVisible = () => {
      if (inView() && Date.now() - askedAt >= PAGE_BUILD_RECHECK_MS) check()
    }
    check()
    const timer = setInterval(() => {
      if (inView()) check()
    }, PAGE_BUILD_CHECK_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      asking?.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [port, connected])

  const newBuild = port && served !== null && served !== port.running() && !dismissed.has(served) ? served : null
  const dismiss = useCallback(() => {
    if (served !== null) setDismissed((before) => new Set(before).add(served))
  }, [served])
  return { newBuild, dismiss }
}
