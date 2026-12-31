// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useRef, useState } from 'react'
import type { PrivatePriceBook } from '@permitzip/bim-editor-contracts/bim/cost-source/private-book'
import { Button } from '@permitzip/bim-ui'
import { Input } from '../../ui/input'
import { readLocalPriceBook } from './local-price-book'

export function LocalBookInput({ book, change, secondary }: { secondary: boolean; book: PrivatePriceBook | null; change: (book: PrivatePriceBook | null) => void }) {
  const [pending, setPending] = useState(false)
  const [error, warn] = useState('')
  const reading = useRef<File | null>(null)
  useEffect(() => () => { reading.current = null }, [])
  if (book) return (
    <div className="space-y-1 text-xs">
      <p className="break-words"><strong>{book.name}</strong> · {book.currency} · {book.effectiveDate}</p>
      <p>{book.rates.length} local {book.rates.length === 1 ? 'rate' : 'rates'} · Edits update the total. Reloading clears the book.</p>
      <Button variant="outline" size="sm" onClick={() => change(null)}>Unload local book</Button>
    </div>
  )
  const input = (
    <div className="space-y-1 text-xs">
      <label>
        Load local price book (JSON)
        <Input
          type="file"
          accept=".json,application/json"
          disabled={pending}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (!file) return
            reading.current = file
            setPending(true)
            warn('')
            void readLocalPriceBook(file).then((result) => {
              if (reading.current !== file) return
              reading.current = null
              setPending(false)
              if (typeof result === 'string') warn(result)
              else change(result)
            })
          }}
        />
      </label>
      <p className="text-muted-foreground">Local rates stay in this tab and replace the selected source until unloaded.</p>
      {pending && <p role="status">Reading price book…</p>}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary className="cursor-pointer">Example JSON for Showcase door D104</summary>
        <pre className="whitespace-pre-wrap break-words">{JSON.stringify({
          name: 'Sample door', currency: 'USD', effectiveDate: '2026-01-01',
          rates: [{
            typeId: 'type-door-studio', measure: 'qto.count', per: 'ea',
            unitRate: { minor: 25000, currency: 'USD' },
            provenance: { ownedBy: { party: 'local' }, source: 'Sample', date: '2026-01-01' },
          }],
        }, null, 2)}</pre>
        <p>Use whole cents for USD. Match an exact typeId, groupKey, classId or classification. Add phaseId to the book for one phase.</p>
      </details>
    </div>
  )
  return secondary ? (
    <details className="text-xs">
      <summary className="cursor-pointer">Use a local price book instead</summary>
      {input}
    </details>
  ) : input
}
