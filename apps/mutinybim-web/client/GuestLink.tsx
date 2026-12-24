import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Link2, Square } from 'lucide-react'
import { toast } from 'sonner'
import { Button, Dialog, DialogContent, DialogTitle, DialogDescription, Input, Spinner } from '@permitzip/bim-ui'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import { linkStatus } from '../src/walk-contract'

export function GuestLink({ modelId }: { modelId: string }) {
  return <ModelGuestLink key={modelId} modelId={modelId} />
}

function ModelGuestLink({ modelId }: { modelId: string }) {
  const [expires, setExpires] = useState(0)
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState('')
  const [copied, setCopied] = useState(false)
  const sequence = useRef(0)
  const mutating = useRef(false)
  const refreshPending = useRef(false)
  const manage = useCallback(async (action: 'status' | 'copy' | 'end') => {
    const { active } = await readAnswer(fetch(`/api/models/${encodeURIComponent(modelId)}/walk/${action}`, {
      method: 'POST',
    }), linkStatus, 'manage the walkthrough')
    return active
  }, [modelId])

  const refresh = useCallback(() => {
    // Focus may return from the clipboard prompt before the snapshot exists.
    // Coalesce these reads without invalidating the in-flight copy or end.
    if (mutating.current) {
      refreshPending.current = true
      return
    }
    const request = ++sequence.current
    void manage('status').then(active => {
      if (request !== sequence.current) return
      setExpires(active?.expires ?? 0)
      if (!active) {
        setManual('')
        setCopied(false)
      }
    }).catch(() => {
      if (request === sequence.current) toast.error('Couldn’t check the guest link. Reload to try again.')
    })
  }, [manage])

  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      sequence.current += 1
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => setExpires(0), Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 3000)
    return () => clearTimeout(timer)
  }, [copied])

  async function mutate(action: 'copy' | 'end') {
    if (mutating.current) return
    mutating.current = true
    const request = ++sequence.current
    setBusy(true)
    try {
      if (action === 'end') {
        await manage('end')
        if (request !== sequence.current) return
        setExpires(0)
        setCopied(false)
        setManual('')
        toast.success('Walkthrough ended for everyone.')
        return
      }

      const pending = manage('copy').then(active => {
        if (request !== sequence.current || !active?.key) throw new Error('Couldn’t create the link. Try again.')
        setExpires(active.expires)
        return { ...active, url: location.origin + '/walk#' + active.key }
      })
      // Safari needs the clipboard request inside the gesture, even while Main is being saved.
      let written: Promise<boolean> | undefined
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        const content = pending.then(({ url }) => new Blob([url], { type: 'text/plain' }))
        // If ClipboardItem rejects promise inputs synchronously, pending is still handled below.
        void content.catch(() => {})
        try {
          written = navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })]).then(() => true, () => false)
        } catch { /* Older browsers accept only writeText. */ }
      }
      const { url, revision, expires } = await pending
      const success = written ? await written : await navigator.clipboard?.writeText(url).then(() => true, () => false)
      if (request !== sequence.current) return
      if (success) {
        setCopied(true)
        toast.success('Guest link copied', {
          description: `Anyone with the link can walk through all exported Main geometry (revision ${revision}) until ${new Date(expires).toLocaleTimeString()}. End the link to share a newer revision.`,
          action: { label: 'Open', onClick: () => window.open(url, '_blank', 'noopener,noreferrer') },
        })
      } else setManual(url)
    } catch (error) {
      if (request === sequence.current) {
        const fallback = action === 'copy' ? 'Couldn’t copy the link.' : 'Couldn’t end the walkthrough.'
        toast.error(error instanceof Error ? error.message : fallback)
      }
    } finally {
      if (request === sequence.current) {
        mutating.current = false
        setBusy(false)
        if (refreshPending.current) {
          refreshPending.current = false
          refresh()
        }
      }
    }
  }

  return <>
    <Button size="sm" variant="outline" disabled={busy} onClick={() => void mutate('copy')}
      title="Anyone with this link can see all exported geometry on Main, including hidden areas. Lasts two hours or until ended.">
      {busy ? <Spinner /> : copied ? <Check /> : <Link2 />} {copied ? 'Copied' : 'Copy guest link'}
    </Button>
    {expires > 0 && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void mutate('end')}
      title={`End the walkthrough for everyone. Otherwise expires at ${new Date(expires).toLocaleTimeString()}.`}>
      <Square /> End link
    </Button>}
    <Dialog open={!!manual && !!expires} onOpenChange={open => { if (!open) setManual('') }}>
      <DialogContent>
        <DialogTitle>Copy your guest link</DialogTitle>
        <DialogDescription>Automatic copying is unavailable. Copy this address for Zoom. Anyone with it can see all exported Main geometry until {new Date(expires).toLocaleTimeString()}.</DialogDescription>
        <Input readOnly aria-label="Guest link" autoFocus value={manual} onFocus={e => e.currentTarget.select()} />
      </DialogContent>
    </Dialog>
  </>
}
