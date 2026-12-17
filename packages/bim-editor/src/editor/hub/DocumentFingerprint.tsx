'use client'

import { useRef, useState, type ReactNode } from 'react'
import { Input } from '../../ui/input'

export interface Fingerprint { name: string; digest: string }

/** Only record a digest of actual file bytes. The file stays on this device. */
export function DocumentFingerprint({ algorithm, label, children }: {
  algorithm: 'SHA-256' | 'SHA-384'
  label: string
  children: (fingerprint: Fingerprint | null) => ReactNode
}) {
  const sequence = useRef(0)
  const [file, setFile] = useState<Fingerprint | null>(null)
  const [status, setStatus] = useState('')
  async function read(input?: File) {
    const id = ++sequence.current
    setFile(null)
    setStatus('')
    if (!input) return
    if (!input.size) {
      setStatus('Choose a nonempty file.')
      return
    }
    setStatus('Calculating ' + algorithm + '…')
    try {
      const bytes = await crypto.subtle.digest(algorithm, await input.arrayBuffer())
      if (sequence.current !== id) return
      const hex = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
      const digest = algorithm.toLowerCase().replace('-', '') + ':' + hex
      setFile({ name: input.name, digest })
      setStatus(digest)
    } catch {
      if (sequence.current === id) setStatus('Unable to calculate the digest. Use a secure browser connection and a readable file.')
    }
  }
  return <>
    <div className="min-w-0 space-y-1 text-xs md:col-span-2">
      <label>{label}
        <Input type="file" aria-label={label} onChange={e => void read(e.target.files?.[0])} className="mt-1 h-9 text-xs" />
      </label>
      <div role="status" className="max-w-md break-all text-[11px] text-muted-foreground">{status || 'The file stays on this device.'}</div>
    </div>
    {children(file)}
  </>
}
