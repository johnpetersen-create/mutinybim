'use client'

import { useRef, useState, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import type { Command } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import type { SubmitCommand } from '../views-sheets/types'

/** The writer owns the underlying value. A formatted string alone never makes a cell editable. */
export interface FormCellWriter {
  readonly source: string
  readonly rawValue: string
  readonly impact?: string
  readonly typeId?: string
  readonly hint?: string
  readonly command: (draft: string) => Command | string
}

export interface ActiveFormCell extends Pick<FormCellWriter, 'impact' | 'typeId' | 'hint'> {
  readonly key: string
  readonly source: string
  readonly original: string
  readonly initial?: string
}

interface Props {
  readonly cellKey: string
  readonly label: string
  readonly shown: string
  readonly writer: FormCellWriter
  readonly active: ActiveFormCell | null
  readonly activate: (cell: ActiveFormCell | null) => void
  readonly submit: SubmitCommand
  readonly viewName: string
  readonly statusId: string
}

function activateCell(key: string, writer: FormCellWriter, initial?: string): ActiveFormCell {
  return { key, source: writer.source, original: writer.rawValue, initial, impact: writer.impact, typeId: writer.typeId, hint: writer.hint }
}

/** Navigate the rendered order, skipping filtered, computed and locked cells. */
function neighbor(target: HTMLElement, key: string, reverse: boolean) {
  const table = target.closest('table, [data-testid="form-schedule-header"]')
  if (!table) return
  const coordinate = target.dataset.scheduleCell
  if (coordinate === undefined) return
  const column = coordinate.split('-')[1]
  const vertical = key === 'Enter' || key === 'ArrowDown' || key === 'ArrowUp'
  const candidates = Array.from(table.querySelectorAll<HTMLElement>('[data-schedule-cell]'))
    .filter((el) => !vertical || el.dataset.scheduleCell?.split('-')[1] === column)
  const at = candidates.indexOf(target)
  return candidates[at + (reverse ? -1 : 1)]
}

export function FormGridCell(props: Props) {
  const { active, writer, label, shown, cellKey, activate } = props
  if (active?.key === cellKey && active.source === writer.source) {
    return <CellInput {...props} active={active} />
  }
  return (
    <Button
      type="button"
      variant="ghost"
      className="block h-auto min-h-6 w-full min-w-10 truncate rounded-sm px-1.5 py-0 font-normal text-inherit hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      style={{ textAlign: 'inherit' }}
      title={['Click to edit ' + label, writer.impact, writer.hint].filter(Boolean).join(' · ')}
      data-schedule-cell={cellKey}
      data-testid={cellKey.startsWith('h-') ? `form-header-edit-${cellKey.slice(2)}` : `form-cell-edit-${cellKey}`}
      onClick={() => activate(activateCell(cellKey, writer))}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return
        if (e.key.startsWith('Arrow')) {
          e.preventDefault()
          neighbor(e.currentTarget, e.key, e.key === 'ArrowUp' || e.key === 'ArrowLeft')?.focus()
        } else if (e.key === 'F2' || (e.key.length === 1 && e.key !== ' ')) {
          e.preventDefault()
          activate(activateCell(cellKey, writer, e.key === 'F2' ? undefined : e.key))
        }
      }}
    >
      {shown || '—'}
    </Button>
  )
}

// Draft state stays in one cell so typing never re-evaluates a large schedule.
function CellInput({ active, cellKey, writer, label, activate, submit, viewName, statusId }: Props & { active: ActiveFormCell }) {
  const [draft, setDraft] = useState(active.initial ?? active.original)
  const [error, setError] = useState('')
  const finished = useRef(false)
  const save = () => {
    if (draft.trim() === active.original.trim()) return null
    if (writer.rawValue !== active.original) return 'This value changed while you were editing. Press Escape and reopen the cell.'
    const command = writer.command(draft)
    return typeof command === 'string' ? command : submit(command, `edit ${label} in ${viewName}`)
  }
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || !['Tab', 'Enter', 'Escape'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key !== 'Escape') {
      const reason = save()
      if (reason) {
        setError(reason)
        return
      }
    }
    finished.current = true
    const next = e.key !== 'Escape' && neighbor(e.currentTarget, e.key, e.shiftKey)
    const parent = e.currentTarget.parentElement
    if (next) {
      // Resolve the next writer after React commits the edit. The next cell may
      // read the same type parameter or a value derived from this one.
      activate(null)
      requestAnimationFrame(() => {
        if (next.isConnected && document.activeElement === document.body) next.click()
      })
    } else {
      activate(null)
      requestAnimationFrame(() => parent?.querySelector('button')?.focus())
    }
  }
  return (
    <div>
      <Input
        autoFocus
        aria-label={label}
        aria-describedby={statusId}
        aria-invalid={Boolean(error)}
        data-schedule-cell={cellKey}
        data-testid={cellKey.startsWith('h-') ? `form-header-input-${cellKey.slice(2)}` : `form-cell-input-${cellKey}`}
        className="h-6 min-w-20 bg-background px-1.5 text-xs"
        value={draft}
        onFocus={(e) => { if (active.initial === undefined) e.currentTarget.select() }}
        onChange={(e) => { setDraft(e.target.value); setError('') }}
        onKeyDown={keyDown}
        onBlur={() => {
          if (finished.current) return
          const reason = save()
          if (reason) toast.error(reason)
          activate(null)
        }}
      />
      {error && <div role="alert" className="max-w-56 py-1 text-xs whitespace-normal text-destructive">{error}</div>}
    </div>
  )
}
