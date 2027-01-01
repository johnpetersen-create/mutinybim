'use client'

import { useMemo, useState } from 'react'
import { connectedRunPieces, ownLineCode, RUN_LINE_CODE_KEY, RUN_LINE_CODE_MAX, runLineCode, systemLineCode, type Command, type ModelState, type RunSegment } from '@permitzip/bim-kernel'
import { Button } from '../ui/button'
import { Field, FieldDescription, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { Separator } from '../ui/separator'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'

const NOT_LIVE = "Live editing isn't connected, so changes can't be saved"

/** The code drawings print on this run: its system's, or one of its own on the piece or the run (one undo). The run stays on its system. */
export function RunLineCode({ element: el, model, canEdit, onCommand }: { element: RunSegment; model: ModelState; canEdit: boolean; onCommand: (command: Command) => string | null }) {
  const own = ownLineCode(el)
  const printed = runLineCode(model.elements, el)
  const system = model.elements[el.systemId]
  const name = system?.kind === 'mep_system' ? system.name : 'its system'
  const standard = systemLineCode(model.elements, el.systemId)
  const [code, setCode] = useState(own ?? '')
  const [scope, setScope] = useState<'piece' | 'run'>('run')
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const pieces = useMemo(() => scope === 'piece' ? [el] : connectedRunPieces(model.elements, el), [scope, el, model.elements])
  const send = (value: string | null, done: string) => {
    const err = onCommand({ type: 'set_element_values', elementIds: pieces.map((piece) => piece.id), values: { [RUN_LINE_CODE_KEY]: value } })
    setMessage(err ? { error: true, text: err } : { error: false, text: done })
  }
  return (
    <div className="flex flex-col gap-2" data-testid="run-line-code">
      <Separator />
      <Field>
        <FieldLabel htmlFor="bm-run-line-code">Line code on drawings</FieldLabel>
        <FieldDescription className="text-xs" data-testid="run-line-code-state">
          {own === undefined ? `Prints ${printed ?? 'no code'}, from ${name}.` : `Prints ${printed ?? 'no code'} instead of ${standard ?? 'no code'}. It is still on ${name}; only the label is changed.`}
        </FieldDescription>
        <div className="flex items-center gap-2">
          <Input id="bm-run-line-code" className="w-24" maxLength={RUN_LINE_CODE_MAX} value={code} placeholder={standard ?? ''} disabled={!canEdit} onChange={(e) => setCode(e.target.value)} data-testid="run-line-code-input" />
          <ToggleGroup type="single" variant="outline" size="sm" value={scope} onValueChange={(v) => (v === 'piece' || v === 'run') && setScope(v)} aria-label="Apply to" disabled={!canEdit}>
            <ToggleGroupItem value="piece">Piece</ToggleGroupItem>
            <ToggleGroupItem value="run">Run</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => send(code.trim(), `Prints ${code.trim()}.`)} disabled={!canEdit || code.trim() === ''} title={canEdit ? undefined : NOT_LIVE} data-testid="run-line-code-apply">
            Apply code
          </Button>
          <Button size="sm" variant="outline" onClick={() => send('', `Prints no code. It is still on ${name}.`)} disabled={!canEdit || pieces.every((piece) => ownLineCode(piece) === '')} title={canEdit ? undefined : NOT_LIVE} data-testid="run-line-code-none">
            Print none
          </Button>
          <Button size="sm" variant="outline" onClick={() => send(null, `Prints ${standard ?? 'no code'}, from ${name}.`)} disabled={!canEdit || pieces.every((piece) => ownLineCode(piece) === undefined)} title={canEdit ? undefined : NOT_LIVE} data-testid="run-line-code-reset">
            Use system code
          </Button>
        </div>
        {message && (
          <FieldDescription className={message.error ? 'text-danger-600' : 'text-success-700'} role={message.error ? 'alert' : 'status'}>
            {message.text}
          </FieldDescription>
        )}
      </Field>
    </div>
  )
}
