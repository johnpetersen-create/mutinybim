'use client'

import { useId } from 'react'
import { Field, FieldLabel } from '../../ui/field'
import { RadioGroup, RadioGroupItem } from '../../ui/radio-group'
import type { ImportReportView } from '../../contracts/building-model/ifc-import/contract'

type Review = NonNullable<ImportReportView['pipeMaterialReview']>
type Material = Review['materials'][number]

const KEEP_LINKED = 'keep-linked'
/** Up to this many materials start open; past it each is a closed row, so all of them can be found at a glance. */
const OPEN_MATERIALS = 2

const pipes = (n: number) => `${n} ${n === 1 ? 'pipe' : 'pipes'}`

/** The material as the file writes it, every way it does. */
function materialLabel(m: Material): string {
  if (m.wordings.length === 0) return 'Pipes that name no material'
  const names = m.wordings.map(w => `“${w}”`)
  if (m.moreWordings > 0) names.push(`${m.moreWordings} more ${m.moreWordings === 1 ? 'spelling' : 'spellings'}`)
  return `Pipes the file says are ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`}`
}

/**
 * Pipes whose material the file names by a word this model doesn't know ("Plastic"), or not at all: each product
 * listing a size they are drawn at, and how many of them it fits. Nothing is picked for the person; a material left
 * on "Keep linked" keeps its pipes on the linked model.
 */
export function PipeMaterialChoices({ review, canChoose, chosen, onChoose }: {
  readonly review: Review
  readonly canChoose: boolean
  /** The product group chosen for each material, by the report's key for it. A Map: a file can name a material "constructor". */
  readonly chosen: ReadonlyMap<string, string>
  readonly onChoose: (materialKey: string, groupId: string | null) => void
}) {
  const id = useId()
  const { materials, leftOut } = review
  return (
    <section aria-label="Pipe material choices" className="flex min-w-0 flex-col gap-2" data-testid="pipe-material-choices">
      <p className="font-medium">Pipe material choices</p>
      <p className="text-muted-foreground text-xs">
        The file doesn&apos;t say which product these pipes are. Matches are based on diameter only. Verify the product is suitable for the intended service before choosing it.
        Pipes a product doesn&apos;t fit, and every pipe of a material left on Keep linked, stay on the linked model.
      </p>
      {materials.length > 0 && (
        <ul className="max-h-80 overflow-y-auto rounded-md border divide-y">
          {materials.map((m, index) => {
            const label = materialLabel(m)
            const already = m.products.find(p => p.chosen)
            const picked = m.products.find(p => p.id === chosen.get(m.key))
            const state = already ? `Chosen for this proposal: ${already.product}. ${already.planned} of ${m.count} planned.`
              : canChoose ? picked?.product ?? 'Keep linked'
                : `${m.products.length} ${m.products.length === 1 ? 'product fits' : 'products fit'}`
            return (
              <li key={m.key} className="p-3 text-xs">
                <details open={materials.length <= OPEN_MATERIALS}>
                  <summary className="cursor-pointer wrap-anywhere">
                    <span className="font-medium">{label} · {pipes(m.count)}</span>
                    <span className="text-muted-foreground block">{state}</span>
                  </summary>
                  <div className="flex flex-col gap-2 pt-2">
                    {!already && canChoose && (
                      <RadioGroup aria-label={label} value={picked?.id ?? KEEP_LINKED}
                        onValueChange={v => onChoose(m.key, v === KEEP_LINKED ? null : v)}>
                        <Field orientation="horizontal">
                          <RadioGroupItem id={`${id}-${index}-keep`} value={KEEP_LINKED} />
                          <FieldLabel htmlFor={`${id}-${index}-keep`}>Keep linked</FieldLabel>
                        </Field>
                        {m.products.map((p, i) => (
                          <Field key={p.id} orientation="horizontal">
                            <RadioGroupItem id={`${id}-${index}-${i}`} value={p.id} />
                            <FieldLabel className="wrap-anywhere" htmlFor={`${id}-${index}-${i}`}>{p.product} · fits {p.count} of {m.count}</FieldLabel>
                          </Field>
                        ))}
                      </RadioGroup>
                    )}
                    {!already && !canChoose && <ul>{m.products.map(p => <li key={p.id}>{p.product} · fits {p.count} of {m.count}</li>)}</ul>}
                    {m.examples.length > 0 && <p className="text-muted-foreground wrap-anywhere">IFC GlobalId examples: {m.examples.join(', ')}</p>}
                  </div>
                </details>
              </li>
            )
          })}
        </ul>
      )}
      {leftOut && (
        <p className="text-muted-foreground text-xs wrap-anywhere">
          {leftOut.total} more {leftOut.total === 1 ? 'material' : 'materials'} can&apos;t be chosen here, so {leftOut.total === 1 ? 'its' : 'their'} pipes stay linked: {leftOut.names.map(n => `“${n}”`).join(', ')}
          {leftOut.total > leftOut.names.length ? ` and ${leftOut.total - leftOut.names.length} more` : ''}.
        </p>
      )}
    </section>
  )
}
