'use client'

import { useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { Trash2 } from 'lucide-react'
import { renderFieldBlock, type DrawingItem, type FieldBlockSpec, type ModelState, type SheetTableGraphics } from '@permitzip/bim-kernel'
import { calcSheetTemplate } from '@permitzip/bim-kernel/calc-sheets'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../ui/alert-dialog'
import { Button } from '../../ui/button'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { SheetTableGraphicsSection } from '../views-sheets/SheetTableGraphicsSection'
import { CalcSheetTable } from './CalcSheetTable'

const WATER_CURVE_CHOICES = [
  { id: 'model', label: 'Model default (IPC E103.3 / Hunter)' },
  { id: 'ipc_e_valve', label: 'IPC Table E103.3 (Flushometer valve)' },
  { id: 'ipc_e_tank', label: 'IPC Table E103.3 (Flush tank)' },
  { id: 'ashrae_a', label: 'ASHRAE Curve A (Restaurants)' },
  { id: 'ashrae_b', label: 'ASHRAE Curve B (Hospitals / Hotels)' },
  { id: 'ashrae_c', label: 'ASHRAE Curve C (Apartments)' },
  { id: 'ashrae_d', label: 'ASHRAE Curve D (Offices / Schools)' },
] as const

/**
 * An optional positive number, saved when the box is left. It shows the saved value except while someone types, so it
 * follows Undo and other people's changes. Blank clears it; text that is no positive number, or ends as the number it started from, saves nothing.
 */
function OptionalNumberInput({ saved, onSave, ...props }: Omit<ComponentProps<typeof Input>, 'type' | 'value' | 'defaultValue' | 'onInput' | 'onChange' | 'onBlur'> & { readonly saved: unknown; readonly onSave: (next: number | undefined) => void }) {
  const value = typeof saved === 'number' ? String(saved) : ''
  const [draft, setDraft] = useState<{ readonly text: string; readonly from: string } | null>(null)
  const numberOf = (text: string) => (text === '' ? undefined : Number(text))
  return (
    <Input
      {...props}
      type="number"
      value={draft?.text ?? value}
      // Not onChange, which misses text the browser can't read yet, such as the "." of ".5".
      onInput={(e) => setDraft({ text: e.currentTarget.value, from: draft?.from ?? value })}
      onBlur={(e) => {
        // The browser gives text it can't read, such as "-", as blank and leaves it in the box.
        const unreadable = e.target.validity.badInput
        if (unreadable) e.target.value = value
        const next = numberOf(draft?.text ?? value)
        if (draft && !unreadable && next !== numberOf(draft.from) && next !== numberOf(value) && (next === undefined || next > 0)) onSave(next)
        setDraft(null)
      }}
    />
  )
}

/**
 * Properties of a calculation on a sheet: which calculation it is, its
 * freshness (Live / Matches SD issue / Changed since SD issue), configurable
 * calculation inputs when supported, and the sheet as it prints now with the
 * governing cell marked. Removing it confirms first; undo brings it back.
 */
export function CalcBlockProperties({
  item,
  block,
  model,
  canEdit,
  blockedReason,
  freshness,
  onEditOptions,
  onEditGraphics,
  onDelete,
}: {
  readonly item: DrawingItem
  readonly block: FieldBlockSpec
  readonly model: ModelState
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly freshness: ReactNode
  readonly onEditOptions?: (nextOptions: Readonly<Record<string, string | number | boolean>>, label: string) => void
  readonly onEditGraphics?: (next: SheetTableGraphics | undefined, label: string) => void
  readonly onDelete: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const rendered = useMemo(() => renderFieldBlock(model, block), [model, block])
  const template = block.calc ? calcSheetTemplate(block.calc.template) : null
  const name = block.title ?? template?.label ?? 'Calculation'
  const opts = (block.calc?.options ?? {}) as Readonly<Record<string, string | number | boolean>>
  const isWaterPressureLoss = block.calc?.template === 'water_pressure_loss'
  const updateOpt = (key: string, value: string | number | boolean | undefined, label: string) => {
    if (!onEditOptions) return
    const next: Record<string, string | number | boolean> = { ...opts }
    if (value === undefined || value === '' || value === 'model') delete next[key]
    else next[key] = value
    onEditOptions(next, label)
  }
  const remove = (
    <Button variant="outline" size="sm" disabled={!canEdit} onClick={() => setConfirm(true)} data-testid="calc-block-delete">
      <Trash2 data-icon="inline-start" />
      Remove
    </Button>
  )
  return (
    <div className="flex flex-col gap-3" data-testid="calc-block-properties" data-item-id={item.id}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="font-medium">{name}</span>
          <span className="text-xs text-muted-foreground">{template ? `Calculation: ${template.label}` : `This model has no add-on with the ${block.calc?.template ?? ''} calculation; it shows what it last could.`}</span>
        </div>
        {freshness}
      </div>
      {isWaterPressureLoss && onEditOptions && (
        <div className="flex flex-col gap-2 rounded-md border p-2.5" data-testid="water-calc-inputs">
          <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Calculation Inputs</span>
          <Field>
            <FieldLabel htmlFor="calc-hunter-curve">Demand Curve</FieldLabel>
            <Select
              value={typeof opts.hunterCurve === 'string' && opts.hunterCurve ? opts.hunterCurve : 'model'}
              onValueChange={(v) => updateOpt('hunterCurve', v, `set Hunter demand curve on ${name}`)}
              disabled={!canEdit}
            >
              <SelectTrigger id="calc-hunter-curve" size="sm" data-testid="calc-hunter-curve">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {WATER_CURVE_CHOICES.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <div className="grid grid-cols-3 gap-1.5">
            <Field>
              <FieldLabel htmlFor="calc-supply-psi">Static (psi)</FieldLabel>
              <OptionalNumberInput
                id="calc-supply-psi"
                step="1"
                placeholder="Model"
                disabled={!canEdit}
                saved={opts.supplyPsi}
                onSave={(n) => updateOpt('supplyPsi', n, `set street static pressure on ${name}`)}
                className="h-7 text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="calc-max-vel">Vel. limit (fps)</FieldLabel>
              <OptionalNumberInput
                id="calc-max-vel"
                step="0.5"
                placeholder="8"
                disabled={!canEdit}
                saved={opts.maxVelocityFps}
                onSave={(n) => updateOpt('maxVelocityFps', n, `set velocity limit on ${name}`)}
                className="h-7 text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="calc-max-fric">Loss limit (psi)</FieldLabel>
              <OptionalNumberInput
                id="calc-max-fric"
                step="1"
                placeholder="15"
                disabled={!canEdit}
                saved={opts.maxFrictionPsi}
                onSave={(n) => updateOpt('maxFrictionPsi', n, `set friction loss limit on ${name}`)}
                className="h-7 text-xs"
              />
            </Field>
          </div>
        </div>
      )}
      {onEditGraphics && (
        <SheetTableGraphicsSection
          graphics={block.graphics}
          canEdit={canEdit}
          defaults={{
            border: 'box',
            rowDivider: 'hairline',
            columnDivider: 'hairline',
            headerFill: 'light',
            zebraStripe: true,
            titleAlign: 'left',
            textSizeMm: 1.9,
            cellPaddingMm: 1.6,
          }}
          onChange={onEditGraphics}
        />
      )}
      <CalcSheetTable text={rendered.text} caption={`${name}: inputs, table lookups and steps`} />
      <div className="flex justify-end">
        {canEdit ? (
          remove
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span>{remove}</span>
            </TooltipTrigger>
            <TooltipContent>{blockedReason}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {name} from this sheet?</AlertDialogTitle>
            <AlertDialogDescription>Copies already issued keep what they said. Undo puts it back.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirm(false)
                onDelete()
              }}
              data-testid="calc-block-delete-confirm"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
