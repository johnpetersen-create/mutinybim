'use client'

import { useEffect, useId, useMemo, useRef } from 'react'
import { X } from 'lucide-react'
import { formRoute, traceFormCell, type FormCellPick, type FormCellSource, type FormScheduleDefinition, type ModelState } from '@permitzip/bim-kernel'
import { UNITS, type UnitCode } from '@permitzip/bim-units'
import { Button } from '../../ui/button'
import { pinnedStanding, type PinnedRoute } from './pinned-routes'

interface Props {
  readonly id: string
  readonly model: ModelState
  readonly form: FormScheduleDefinition
  readonly pick: FormCellPick
  /** A result the person kept: the same cell on its snapshot is shown beside the live one. */
  readonly pinned?: PinnedRoute | null
  readonly onShowInModel: (elementIds: readonly string[]) => void
  readonly onClose: () => void
}

/** The value itself, never rounded, with its unit. */
export function exactText(value: number | string, unit: UnitCode | null): string {
  const symbol = unit === null || unit === '1' ? '' : UNITS[unit].symbol
  return symbol ? `${value} ${symbol}` : String(value)
}

/** The unrounded value in the unit its cell prints. */
const unrounded = ({ shown, value, unit }: FormCellSource) => (shown ? exactText(shown.value, shown.unit) : exactText(value, unit))

/**
 * Where one value of a form schedule comes from, read again at every model
 * change. Shows why when it can't be shown. It opens below the table, so a new
 * pick moves focus to its heading, which reads out the value and how it is found.
 */
export function FormCellSourcePanel({ id, model, form, pick, pinned = null, onShowInModel, onClose }: Props) {
  const trace = useMemo(() => traceFormCell(model, form, pick), [model, form, pick])
  const kept = useMemo(() => (pinned ? traceFormCell(pinned.model, form, pick) : null), [pinned, form, pick])
  // Judged by the whole live result, so a row or value that has gone can't hide that the pin is old.
  const standing = useMemo(() => {
    if (!pinned) return null
    const live = formRoute(model, form)
    return pinnedStanding(pinned, 'route' in live ? live.route : null)
  }, [pinned, model, form])
  const heading = useRef<HTMLHeadingElement>(null)
  const saysId = useId()
  // On a new pick only: a model change reads the source again and leaves focus alone.
  useEffect(() => heading.current?.focus(), [pick])
  const show = (id: string) => (
    <Button variant="link" size="xs" className="h-auto px-0 font-mono" aria-label={`Show ${id} in the model`} title="Show in 3D model" onClick={() => onShowInModel([id])}>
      {id}
    </Button>
  )
  const list = (records: readonly { readonly id: string; readonly role: string }[]) => (
    <ul className="flex flex-col gap-0.5">
      {records.map(({ id, role }) => (
        <li key={id}>
          {show(id)} <span className="text-muted-foreground">{role}</span>
          <details>
            <summary className="cursor-pointer text-muted-foreground">Stored record</summary>
            <pre className="max-h-56 overflow-auto rounded bg-muted p-2 break-words whitespace-pre-wrap">{JSON.stringify(model.elements[id], null, 2)}</pre>
          </details>
        </li>
      ))}
    </ul>
  )
  return (
    <section
      id={id}
      aria-label="Where this value comes from"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onClose()
      }}
      className="rounded-md border p-3 text-xs"
      data-testid="form-cell-source"
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <h3 ref={heading} tabIndex={-1} aria-describedby={saysId} className="text-sm font-semibold">{'refused' in trace ? pick.ids[0] : `${trace.heading} · ${pick.ids[0] ?? ''}`}</h3>
        <Button size="icon-xs" variant="ghost" aria-label="Close the value's source" onClick={onClose}>
          <X />
        </Button>
      </div>
      {pinned && kept && (
        <div className="mb-2 flex flex-col gap-1 rounded border border-dashed p-2" data-testid="form-cell-pinned">
          <p className="font-medium">{standing}</p>
          <p>
            Pinned at revision {pinned.model.revision} · snapshot <span className="font-mono" title={pinned.route.snapshot}>{pinned.route.snapshot.slice(0, 23)}</span>
          </p>
          {'refused' in kept ? <p>{kept.refused}</p> : (
            <p>
              <span className="font-mono font-semibold">{kept.source.printed || 'Blank'}</span>, before rounding <span className="font-mono break-all">{unrounded(kept.source)}</span>
            </p>
          )}
        </div>
      )}
      {'refused' in trace ? (
        <p id={saysId} role="status">{trace.refused}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <div id={saysId} className="flex flex-col gap-1.5">
              <p className="font-mono text-lg font-semibold">{trace.source.printed || 'Blank'} </p>
              <p>{trace.source.basis}</p>
            </div>
            <p>
              <span className="text-muted-foreground">Before rounding: </span>
              <span className="font-mono break-all">{unrounded(trace.source)}</span>
            </p>
            {trace.source.shown && (
              <p>
                <span className="text-muted-foreground">Before conversion: </span>
                <span className="font-mono break-all">{exactText(trace.source.value, trace.source.unit)}</span>
              </p>
            )}
            {trace.source.cite && (
              <p>
                <span className="text-muted-foreground">Cited to: </span>
                {trace.source.cite}
              </p>
            )}
            <p className="text-muted-foreground">
              Revision {model.revision} · snapshot <span className="font-mono" title={trace.source.snapshot}>{trace.source.snapshot.slice(0, 23)}</span>
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            {trace.source.paths.length === 0 && <p className="text-muted-foreground">No single path sets this value.</p>}
            {trace.source.paths.map((path) => (
              <div key={path.to}>
                <h4 className="mb-1 font-medium">Path from the entry to {path.to}</h4>
                <ol className="flex list-decimal flex-col gap-0.5 pl-4">
                  {path.steps.map((step, i) => (
                    <li key={i}>
                      {show(step.id)} <span className="text-muted-foreground">{step.label}</span>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
          <div className="min-w-0">
            <h4 className="mb-1 font-medium">Source records</h4>
            {list(trace.source.records)}
            {trace.source.solvedWith && (
              <details className="mt-2" data-testid="form-cell-solved-with">
                <summary className="cursor-pointer">Solved together with {trace.source.solvedWith.length} more: a change to one may move this value</summary>
                {list(trace.source.solvedWith)}
              </details>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
