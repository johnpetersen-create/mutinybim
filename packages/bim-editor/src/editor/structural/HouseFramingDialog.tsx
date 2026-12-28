'use client'

import { useState } from 'react'
import type { ModelState } from '@permitzip/bim-kernel'
import { NativeSelect } from '@permitzip/bim-ui'
import type { HouseFramingItem } from '@permitzip/bim-pack-structural'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import type { SubmitCommand } from '../views-sheets/types'
import { EMPTY_HOUSE, HOUSE_FIELDS, PARTS, houseCommand, houseSpecOf, proposeHouse, type HouseDraft, type Part } from './house-framing'

export interface HouseFramingDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly model: ModelState
  readonly editBlocked: string | null
  readonly submit: SubmitCommand
  /** Explicitly remembered settings for this model and editor session. */
  readonly savedDraft?: HouseDraft
  readonly onRemember?: (draft: HouseDraft | null) => void
}

const WORDS: Readonly<Record<HouseFramingItem['action'], { readonly label: string; readonly variant: 'default' | 'secondary' | 'destructive' | 'outline' }>> = {
  frame: { label: 'Ready to frame', variant: 'default' },
  keep: { label: 'Framed already', variant: 'outline' },
  manual: { label: 'Needs you', variant: 'destructive' },
  leave: { label: 'Left alone', variant: 'secondary' },
}
const nameOf = (model: ModelState, id: string): string => (model.elements[id] as { readonly name?: string } | undefined)?.name || id

/**
 * Set up house framing: the engineer states the stock, sees what every floor,
 * roof and wall would be framed with and why, unticks what they don't want,
 * and stores the rest as one undoable edit. Nothing is written before that.
 */
export function HouseFramingDialog({ open, onOpenChange, model, editBlocked, submit, savedDraft, onRemember }: HouseFramingDialogProps) {
  const [draft, setDraft] = useState<HouseDraft>(savedDraft ?? EMPTY_HOUSE)
  const [remember, setRemember] = useState(savedDraft !== undefined)
  // A proposal belongs to one draft on one revision of one model: any change asks for it again.
  const [result, setResult] = useState<{ readonly items: readonly HouseFramingItem[]; readonly draft: HouseDraft; readonly model: ModelState } | null>(() => {
    if (!savedDraft) return null
    const spec = houseSpecOf(model, savedDraft)
    return 'refused' in spec ? null : { items: proposeHouse(model, spec), draft: savedDraft, model }
  })
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(result?.items.filter((i) => i.action === 'frame').map((i) => i.key) ?? []))
  const [refusal, setRefusal] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const items = result && result.draft === draft && result.model === model ? result.items : null
  const outdated = result !== null && items === null

  const set = (part: Part, key: string, value: string) => {
    setDraft((d) => ({ ...d, [part]: { ...d[part], [key]: value } }))
    setNotice(null)
  }
  const propose = () => {
    setNotice(null)
    const spec = houseSpecOf(model, draft)
    if ('refused' in spec) {
      setRefusal(spec.refused)
      setResult(null)
      return
    }
    setRefusal(null)
    const next = proposeHouse(model, spec)
    if (remember) onRemember?.(draft)
    setResult({ items: next, draft, model })
    setChosen(new Set(next.filter((i) => i.action === 'frame').map((i) => i.key)))
  }
  const apply = () => {
    if (!items) return
    const command = houseCommand(model, items, chosen)
    const why = 'refused' in command ? command.refused : submit(command, 'Set up house framing')
    if (why) {
      setRefusal(why)
      return
    }
    setRefusal(null)
    setResult(null)
    setNotice('Framing submitted. After it saves, open the framing sheets to check it. Propose again after a change to keep existing framing.')
  }
  const toggle = (key: string, on: boolean) => setChosen((c) => { const next = new Set(c); if (on) next.add(key); else next.delete(key); return next })
  const applyBlocked = editBlocked ?? (!items ? 'Propose the framing first.' : chosen.size === 0 ? 'Nothing is ticked.' : null)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl" data-testid="house-framing-dialog">
        <DialogHeader>
          <DialogTitle>Set up house framing</DialogTitle>
          <DialogDescription>State the lumber you want. Mutiny finds what the floors, roofs and walls can bear on and proposes the framing with its reasons. It sizes and checks nothing for strength.</DialogDescription>
        </DialogHeader>
        {onRemember && <div className="flex items-start gap-3">
          <Checkbox id="house-framing-remember" checked={remember} onCheckedChange={(checked) => {
            setRemember(checked === true)
            if (checked !== true) onRemember(null)
          }} />
          <label htmlFor="house-framing-remember" className="text-sm">
            Remember these settings for this model during this editor session. Propose framing to enable Apply saved house framing.
          </label>
        </div>}
        {savedDraft && items && <p className="text-sm text-muted-foreground" data-testid="house-framing-saved-preview">
          Previewed using your remembered settings. Check the proposed framing before applying it.
        </p>}
        {PARTS.map(({ part, label }) => (
          <section key={part} className="space-y-3 rounded-md border p-4" aria-label={label}>
            <h3 className="font-medium">{label}</h3>
            <FieldGroup className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {HOUSE_FIELDS[part].map((f) => {
                const id = `house-${part}-${f.key}`
                return (
                  <Field key={f.key}>
                    <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
                    {f.choices ? (
                      <NativeSelect id={id} data-testid={id} value={draft[part][f.key] ?? ''} onChange={(e) => set(part, f.key, e.target.value)}>
                        <option value="">{f.hint || 'Choose'}</option>
                        {f.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                      </NativeSelect>
                    ) : (
                      <Input id={id} data-testid={id} value={draft[part][f.key] ?? ''} placeholder={f.hint} onChange={(e) => set(part, f.key, e.target.value)} />
                    )}
                  </Field>
                )
              })}
            </FieldGroup>
          </section>
        ))}
        {refusal && <Alert variant="destructive" data-testid="house-framing-refusal"><AlertTitle>Not done</AlertTitle><AlertDescription>{refusal}</AlertDescription></Alert>}
        {notice && <Alert data-testid="house-framing-notice"><AlertDescription>{notice}</AlertDescription></Alert>}
        {outdated && <Alert><AlertDescription>The model or the lumber has changed since this was proposed. Propose it again.</AlertDescription></Alert>}
        {items && (
          <ul className="space-y-2" data-testid="house-framing-items">
            {items.length === 0 && <li className="text-sm text-muted-foreground">There is nothing here to frame.</li>}
            {items.map((i) => (
              <li key={i.key} className="rounded-md border p-3" data-testid={`house-item-${i.key}`} data-action={i.action}>
                <div className="flex items-center gap-3">
                  <Checkbox aria-label={`Frame ${i.elementIds.map((id) => nameOf(model, id)).join(' and ')}`} checked={chosen.has(i.key)} disabled={!i.values || editBlocked !== null} onCheckedChange={(on) => toggle(i.key, on === true)} />
                  <span className="font-medium">{i.kind === 'floor' ? 'Floor' : i.kind === 'roof' ? 'Roof' : 'Wall'} {i.elementIds.map((id) => nameOf(model, id)).join(' + ')}</span>
                  <Badge variant={WORDS[i.action].variant}>{WORDS[i.action].label}</Badge>
                  {i.members > 0 && <span className="text-sm text-muted-foreground">{i.members} pieces</span>}
                </div>
                <ul className="mt-2 list-disc space-y-1 pl-9 text-sm text-muted-foreground">
                  {i.because.map((b) => <li key={b}>{b}</li>)}
                  {i.findings.filter((f) => f.severity !== 'info').slice(0, 4).map((f, n) => <li key={`${f.code}-${n}`} className="text-foreground">{f.message}</li>)}
                </ul>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={propose} data-testid="house-framing-propose">Propose framing</Button>
          <Button type="button" onClick={apply} disabled={applyBlocked !== null} title={applyBlocked ?? undefined} data-testid="house-framing-apply">Frame what is ticked</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
