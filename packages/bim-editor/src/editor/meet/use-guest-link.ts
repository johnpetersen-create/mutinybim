import type { EditorGuestLink, EditorGuestLinkPort } from '@permitzip/bim-editor-host'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { clockTime, useEndsSoon } from '../walk/link-end'

/** The owner's link that lets people without an account into this walk and its meeting. */
export interface GuestInvite {
  readonly bookingUrl?: string | undefined
  /** Null: none is on. */
  readonly link: EditorGuestLink | null
  readonly busy: boolean
  readonly copied: boolean
  /** The address, when the browser wouldn't copy it. */
  readonly byHand: string | null
  readonly copy: () => void
  /** It is about to end, and everyone on it with it. */
  readonly endsSoon: boolean
  readonly keep: () => void
  readonly end: () => void
  readonly refresh: () => void
}

/** Null where this person can't invite anyone: a host without guests, or a model that isn't theirs. */
export function useGuestLink(port: EditorGuestLinkPort | undefined, branch: string | null, startViewId: string | null): GuestInvite | null {
  const [link, setLink] = useState<EditorGuestLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [byHand, setByHand] = useState<string | null>(null)
  /** Counts up with every question, so an answer to an older one is dropped. */
  const asked = useRef(0)
  const working = useRef(false)
  const again = useRef(false)
  const start = useRef(startViewId)
  useEffect(() => { start.current = startViewId })

  const show = useCallback((next: EditorGuestLink | null) => {
    setLink(next)
    if (next) return
    setCopied(false)
    setByHand(null)
  }, [])

  const refresh = useCallback(() => {
    if (!port) return
    // The clipboard prompt takes the focus and gives it back while the link is still being made.
    if (working.current) {
      again.current = true
      return
    }
    const mine = ++asked.current
    port.status(branch).then((next) => { if (mine === asked.current) show(next) }, (err: unknown) => {
      console.warn('[guests] could not check the guest link', err instanceof Error ? err.message : err)
    })
  }, [port, branch, show])

  useEffect(() => {
    working.current = false
    again.current = false
    setBusy(false)
    show(null)
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      asked.current += 1
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, show])

  useEffect(() => {
    if (!link) return
    const timer = setTimeout(() => show(null), Math.max(0, link.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [link, show])
  const endsSoon = useEndsSoon(link?.expires ?? null)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 3000)
    return () => clearTimeout(timer)
  }, [copied])

  const work = useCallback((job: (still: () => boolean) => Promise<void>) => {
    if (working.current) return
    working.current = true
    setBusy(true)
    const mine = ++asked.current
    const still = () => mine === asked.current
    job(still).catch((err: unknown) => {
      if (still()) toast.error(err instanceof Error ? err.message : "That didn't work. Try again.")
    }).finally(() => {
      if (!still()) return
      working.current = false
      setBusy(false)
      if (!again.current) return
      again.current = false
      refresh()
    })
  }, [refresh])

  const copy = useCallback(() => {
    if (!port) return
    work(async (still) => {
      const made = port.copy(branch, start.current).then((next) => {
        if (!still()) throw new Error("The link wasn't copied, because you opened something else.")
        show(next)
        return next.url
      })
      const written = await toClipboard(made)
      const url = await made
      if (!still()) return
      if (written) setCopied(true)
      else setByHand(url)
    })
  }, [port, branch, show, work])

  const keep = useCallback(() => {
    if (!port) return
    work(async (still) => {
      const next = await port.keep(branch)
      if (still()) show(next)
    })
  }, [port, branch, show, work])

  // The meeting panel may be closed, and guests can only ask.
  const expires = link?.expires
  useEffect(() => {
    if (!endsSoon || expires === undefined) return
    const id = toast(`Your guest link ends at ${clockTime(expires)}, and every guest leaves.`, { duration: Infinity, action: { label: 'Keep open', onClick: keep } })
    return () => { toast.dismiss(id) }
  }, [endsSoon, expires, keep])

  const end = useCallback(() => {
    if (!port) return
    work(async (still) => {
      await port.end(branch)
      if (!still()) return
      show(null)
      toast('The link is closed, and every guest is out.')
    })
  }, [port, branch, show, work])

  return useMemo(() => (port ? { bookingUrl: port.bookingUrl?.(branch), link, busy, copied, byHand, copy, endsSoon, keep, end, refresh } : null), [branch, port, link, busy, copied, byHand, copy, endsSoon, keep, end, refresh])
}

/** Safari only lets a page write to the clipboard inside the click, before the address is known. */
async function toClipboard(made: Promise<string>): Promise<boolean> {
  const { clipboard } = navigator
  if (typeof clipboard?.write === 'function' && typeof ClipboardItem !== 'undefined') {
    const text = made.then((url) => new Blob([url], { type: 'text/plain' }))
    text.catch(() => undefined)
    try {
      return await clipboard.write([new ClipboardItem({ 'text/plain': text })]).then(() => true, () => false)
    } catch {
      // Older browsers take no promises here.
    }
  }
  const url = await made
  return typeof clipboard?.writeText === 'function' && clipboard.writeText(url).then(() => true, () => false)
}
