// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { CircleAlert } from 'lucide-react'
import { constructionAllowances, constructionEstimate, designMetrics } from '@permitzip/bim-kernel'
import { convert } from '@permitzip/bim-units'
import { meetingEstimate, type MeetingEstimate } from '@permitzip/bim-sync/meetings'
import { pricePrivateBook, type PrivatePriceBook } from '@permitzip/bim-editor-contracts/bim/cost-source/private-book'
import { Button, NativeSelect } from '@permitzip/bim-ui'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { priceBooksApiFrom } from '../../contracts/bim/cost-source/client'
import { priceWithBook } from '../../contracts/bim/cost-source/cost-source'
import type { PriceBookSummary, ReadablePriceBook } from '../../contracts/bim/cost-source/types'
import { Input } from '../../ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { useModelSelector } from '../use-model-selector'
import { selectModel, type ModelStore } from '../model-store'
import type { MeetRoom } from '../meet/room'
import { PrivateBreakdown } from './PrivateBreakdown'
import { useLinkedEstimate } from './LinkedEstimate'
import { LocalBookInput } from './LocalBookInput'
import { CostCard, formattedTotal } from './CostCard'

const categories = [
  'Mechanical',
  'Electrical',
  'Plumbing',
  'Fire protection',
  'Structure',
  'Architectural',
  'Site work',
  'General conditions',
  'Other work',
]
const parts = ['Labor', 'Materials', 'Other'] as const
const blank = () => ({ Labor: '', Materials: '', Other: '' })
type Rates = Record<string, ReturnType<typeof blank>>
type Basis = 'lump' | 'ft2' | 'm2'
interface Props {
  store: ModelStore
  projectId: string
  room: MeetRoom | null
}
function cents(value: string) {
  if (!value) return 0
  if (!/^\d{1,10}(?:\.\d{0,2})?$/.test(value)) throw new Error('Use nonnegative amounts with at most two decimals.')
  const [whole, decimal = ''] = value.split('.')
  return Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
}

function Send({ room, estimate }: { room: MeetRoom; estimate: MeetingEstimate }) {
  const state = useSyncExternalStore(room.subscribe, room.snapshot, () => null)
  if (!state || state.host !== state.you) return null
  return (
    <div className="space-y-1">
      <p className="text-xs">
        People in this meeting now will see the trade totals and summary. Private cost details, stages and rates stay
        out of Meet. Share again to update the snapshot.
      </p>
      <Button size="sm" disabled={estimate.warnings > 0} onClick={() => room.act({ kind: 'estimate', estimate })}>
        {state.estimate ? 'Update shared estimate' : 'Show in Meet'}
      </Button>
      {state.estimate && (
        <Button variant="outline" size="sm" onClick={() => room.act({ kind: 'estimate', estimate: null })}>
          Stop sharing
        </Button>
      )}
    </div>
  )
}

export function ConstructionCost({ store, projectId, room }: Props) {
  const [open, show] = useState(false)
  const port = useEditorHost().data.costSource
  const linked = useLinkedEstimate()
  const [automatic, follow] = useState(true)
  const api = useMemo(() => priceBooksApiFrom(port), [port])
  const [books, list] = useState<readonly PriceBookSummary[]>([])
  const [picked, pick] = useState('')
  const [book, read] = useState<ReadablePriceBook | null>(null)
  const [local, setLocal] = useState<PrivatePriceBook | null>(null)
  const [error, warn] = useState('')
  const [basis, choose] = useState<Basis>('lump')
  const [area, enterArea] = useState('')
  const [manual, set] = useState<Record<Basis, Rates>>({ lump: {}, ft2: {}, m2: {} })
  const rates = manual[basis]
  const following = automatic && !picked && !local
  const waiting = following && !!linked?.waiting
  const linkedBook = following ? linked?.book : null
  const privateBook = local ?? linkedBook
  const selected = privateBook ?? book
  // Selecting a linked book suspends allowances. Do not silently quote or
  // share an earlier manual amount if the link is later lost or cleared.
  const needsSource = automatic && !selected && !picked && Object.keys(rates).length > 0
  // Keep a live amount after closing. An empty or lump-sum estimate needs no model reads.
  const model = useModelSelector(selected || basis !== 'lump' ? store : null, selectModel)
  const gross = useMemo(
    () => (basis === 'lump' || selected || picked || !model ? null : designMetrics(model)),
    [model, basis, picked, selected],
  )
  const measured = gross && basis !== 'lump' ? convert(gross.grossArea.total.value, 'm2', basis) : 0
  const amount = area || (measured > 0 ? String(Number(measured.toFixed(2))) : '')
  const takeoff = useMemo(() => {
    if (!selected) return null
    if (linkedBook) {
      const result = linked?.result
      if (!result || linked?.model !== model) return 'Waiting for the model…'
      return typeof result === 'string' ? result : result.estimate
    }
    if (!model) return 'Waiting for the model…'
    try {
      const priced = 'book' in selected ? priceWithBook(model, selected) : pricePrivateBook(model, selected)
      return typeof priced === 'string' ? priced : constructionEstimate(model, priced)
    } catch {
      return 'Could not price this book. Check the phase, amounts and units.'
    }
  }, [model, selected, linked, linkedBook])
  const result = useMemo<MeetingEstimate | string>(() => {
    try {
      if (waiting) return 'Loading estimate…'
      if (needsSource) return 'Choose Trade allowances to use your earlier entries.'
      if (picked && !book) return error || 'Loading price book…'
      if (typeof takeoff === 'string') return takeoff
      if (takeoff) {
        if (!takeoff.summary.rows.length) return 'No work matched this price book. Check the scope or use allowances.'
        return meetingEstimate.parse({ ...takeoff.summary, basis: 'takeoff' })
      }
      const rows = categories.flatMap((name) => {
        const r = rates[name]
        if (!r || !parts.some((key) => r[key] !== '')) return []
        return [{ name, labor: cents(r.Labor), material: cents(r.Materials), other: cents(r.Other), unsplit: 0 }]
      })
      if (!rows.length) return 'Enter allowances to calculate a preliminary amount. Blank trades are excluded.'
      const quantity = basis === 'lump' ? 1 : Number(amount)
      if (!(quantity > 0) || !Number.isFinite(quantity)) return 'Enter the area in scope.'
      return meetingEstimate.parse({
        ...constructionAllowances('USD', quantity, rows),
        basis: 'allowances',
        missing: categories.length - rows.length,
      })
    } catch (error) {
      return error instanceof Error && error.name !== 'ZodError'
        ? error.message
        : 'Check the amounts and grouping. The discussion view supports up to 40 groups.'
    }
  }, [takeoff, book, picked, error, rates, basis, amount, needsSource, waiting])

  const current = typeof result === 'string' ? null : result
  const total = current && formattedTotal(current)
  const partial = current && (current.missing > 0 || current.warnings > 0)
  const loading = waiting || (!!selected && !model) || (!!picked && !book && !error)
  const check = (following && linked?.unavailable) || linkedBook || needsSource
  const label = total ?? (loading ? 'Loading estimate…' : check ? 'Check estimate' : 'Add estimate')
  const title = 'Construction cost · ' + label + (partial ? ' · Check scope and pricing' : '')
  useEffect(() => {
    if (!open || !port || local) return
    let gone = false
    warn('')
    void api
      .list(projectId)
      .then(async (result) => {
        if (gone) return
        list(result.books)
        if (picked) {
          const next = await api.read(picked, projectId)
          if (!gone) read(next)
        }
      })
      .catch(() => {
        if (!gone) {
          read(null)
          warn('Price book unavailable. Check access or choose allowances.')
        }
      })
    return () => {
      gone = true
    }
  }, [api, port, projectId, open, picked, local])
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        if (value && document.pointerLockElement) document.exitPointerLock()
        show(value)
      }}
    >
      <PopoverTrigger asChild>
        <Button size="sm" className="px-2.5 text-sm font-semibold tabular-nums" aria-label={title} title={title} aria-busy={loading}>
          {partial && <CircleAlert aria-hidden />}
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Construction cost"
        className="max-h-[80dvh] w-[min(26rem,94vw)] overflow-y-auto p-4"
      >
        <h2 className="font-semibold">Construction cost</h2>
        <p className="text-xs text-muted-foreground">
          {waiting ? 'Checking for a linked estimate' : linkedBook ? 'Private linked estimate · Updates automatically' : 'Private working estimate · Current session only'}
        </p>
        {linked?.unavailable && !local && (
          <p role="alert" className="text-xs">Linked estimate unavailable. Check your access or use allowances.</p>
        )}
        {!local && (books.length > 0 || linked?.book || needsSource) && (
          <NativeSelect
            aria-label="Pricing source"
            value={linkedBook || needsSource ? 'linked' : picked ? 'host:' + picked : ''}
            onChange={(e) => {
              const value = e.target.value
              read(null)
              follow(value === 'linked')
              pick(value.startsWith('host:') ? value.slice(5) : '')
            }}
          >
            {needsSource && <option value="linked" disabled>Linked estimate unavailable</option>}
            {linked?.book && (
              <option value="linked">Linked · {linked.book.name} · {linked.book.currency} · {linked.book.effectiveDate}</option>
            )}
            <option value="">Trade allowances</option>
            {books.map((b) => (
              <option key={b.id} value={'host:' + b.id}>
                {b.name} · {b.currency} · {b.effectiveDate}
              </option>
            ))}
          </NativeSelect>
        )}
        <LocalBookInput
          book={local}
          secondary={!!linkedBook}
          change={(next) => {
            read(null)
            pick('')
            warn('')
            setLocal(next)
          }}
        />
        {error && !picked && (
          <p role="alert" className="text-xs">
            {error}
          </p>
        )}
        {waiting || privateBook || picked || needsSource ? (
          selected && model && (
            <p className="break-words text-xs">
              Model revision {model.revision} · {privateBook?.phaseId ? 'Phase ' + privateBook.phaseId : 'All work after Existing'}
            </p>
          )
        ) : (
          <Scope
            incomplete={!!gross?.notMeasured.count}
            amount={amount}
            basis={basis}
            area={area}
            rates={rates}
            choose={(v) => {
              follow(false)
              choose(v)
              enterArea('')
            }}
            enterArea={(text) => {
              follow(false)
              enterArea(text)
            }}
            change={(name, part, value) => {
              follow(false)
              set((old) => ({
                ...old,
                [basis]: { ...old[basis], [name]: { ...(old[basis][name] ?? blank()), [part]: value } },
              }))
            }}
          />
        )}
        {typeof result === 'string' ? (
          <p role="status" className="text-xs">
            {result}
          </p>
        ) : (
          <>
            <CostCard estimate={result} />
            {takeoff && typeof takeoff !== 'string' && <PrivateBreakdown estimate={takeoff} />}
            {room && <Send room={room} estimate={result} />}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

function Scope({
  incomplete,
  amount,
  basis,
  area,
  rates,
  choose,
  enterArea,
  change,
}: {
  incomplete: boolean
  amount: string
  basis: Basis
  area: string
  rates: Rates
  choose: (v: Basis) => void
  enterArea: (s: string) => void
  change: (name: string, part: (typeof parts)[number], value: string) => void
}) {
  const [editing, edit] = useState(() => !Object.keys(rates).length)
  const unit = basis === 'ft2' ? 'ft²' : 'm²'
  return (
    <>
      <NativeSelect
        aria-label="Allowance basis"
        value={basis}
        onChange={(e) => choose(e.target.value === 'm2' ? 'm2' : e.target.value === 'ft2' ? 'ft2' : 'lump')}
      >
        <option value="lump">USD · Lump sums</option>
        <option value="ft2">USD per ft²</option>
        <option value="m2">USD per m²</option>
      </NativeSelect>
      {basis !== 'lump' && (
        <label className="space-y-1 text-xs">
          Scope area ({unit}) · {area ? 'Manual override' : 'Model gross floor area'}
          <Input
            inputMode="decimal"
            value={area}
            placeholder={amount || 'Enter area'}
            onChange={(e) => enterArea(e.target.value)}
          />
          <span>
            {incomplete ? 'Some floors have no measured area. ' : ''}For renovations, enter just the area in scope.
          </span>
        </label>
      )}
      <details open={editing} onToggle={(e) => edit(e.currentTarget.open)}>
        <summary className="cursor-pointer text-xs font-medium">Edit trade allowances</summary>
        <div className="mt-2 grid grid-cols-[1.25fr_repeat(3,minmax(0,1fr))] items-center gap-1 text-xs">
          <strong>Trade</strong>
          {parts.map((part) => (
            <strong key={part}>{part}</strong>
          ))}
          {categories.map((name) => (
            <div key={name} className="contents">
              <span>{name}</span>
              {parts.map((part) => (
                <Input
                  key={part}
                  aria-label={name + ' ' + part}
                  inputMode="decimal"
                  className="h-8 min-w-0 px-1 text-xs"
                  value={rates[name]?.[part] ?? ''}
                  onChange={(e) => change(name, part, e.target.value)}
                />
              ))}
            </div>
          ))}
        </div>
        <p className="mt-1 text-xs">
          Other includes equipment, subcontractors and indirect costs. Blank cells add nothing.
        </p>
      </details>
    </>
  )
}
