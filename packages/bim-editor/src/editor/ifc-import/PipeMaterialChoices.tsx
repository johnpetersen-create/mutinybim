'use client'

import { useId } from 'react'
import { Field, FieldLabel } from '../../ui/field'
import { RadioGroup, RadioGroupItem } from '../../ui/radio-group'
import type { ImportReportView } from '../../contracts/building-model/ifc-import/contract'

type Review = NonNullable<ImportReportView['pipeMaterialReview']>
type Group = Review['groups'][number]

const KEEP_LINKED = 'keep-linked'

/** A material word's rows together; the word as a key (null: pipes that name no material). */
function byMaterial(groups: readonly Group[]): readonly { readonly word: string; readonly label: string; readonly ofMaterial: number; readonly groups: readonly Group[] }[] {
  const out = new Map<string, { word: string; label: string; ofMaterial: number; groups: Group[] }>()
  for (const g of groups) {
    const word = g.material ?? ''
    const row = out.get(word) ?? { word, label: g.material === null ? 'Pipes that name no material' : `Pipes the file says are “${g.material}”`, ofMaterial: g.ofMaterial, groups: [] }
    row.groups.push(g)
    out.set(word, row)
  }
  return [...out.values()]
}

/**
 * Pipes whose material the file names by a word this model doesn't know ("Plastic"), or not at all: each product
 * listing a size they are drawn at, and how many of them it fits. Nothing is picked for the person; a word left on
 * "Keep linked" keeps its pipes on the linked model.
 */
export function PipeMaterialChoices({ review, canChoose, chosen, onChoose }: {
  readonly review: Review
  readonly canChoose: boolean
  /** The group chosen for each material word. */
  readonly chosen: Readonly<Record<string, string>>
  readonly onChoose: (word: string, groupId: string | null) => void
}) {
  const id = useId()
  return (
    <section aria-label="Pipe material choices" className="flex flex-col gap-2" data-testid="pipe-material-choices">
      <p className="font-medium">Pipe material choices</p>
      <p className="text-muted-foreground text-xs">
        The file doesn&apos;t say which product these pipes are. Each product listed makes a size they are drawn at.
        Pipes a product doesn&apos;t fit, and every pipe of a material left on Keep linked, stay on the linked model.
      </p>
      <ul className="max-h-64 overflow-y-auto rounded-md border divide-y">
        {byMaterial(review.groups).map((m, index) => {
          const already = m.groups.find(g => g.chosen)
          return (
            <li key={m.word} className="flex flex-col gap-2 p-3 text-xs">
              <p className="font-medium wrap-anywhere">{m.label} · {m.ofMaterial} {m.ofMaterial === 1 ? 'pipe' : 'pipes'}</p>
              {already ? (
                <p>Chosen for this proposal: {already.product}. {already.planned} of {m.ofMaterial} planned.</p>
              ) : canChoose ? (
                <RadioGroup aria-label={m.label} value={chosen[m.word] ?? KEEP_LINKED}
                  onValueChange={v => onChoose(m.word, v === KEEP_LINKED ? null : v)}>
                  <Field orientation="horizontal">
                    <RadioGroupItem id={`${id}-${index}-keep`} value={KEEP_LINKED} />
                    <FieldLabel htmlFor={`${id}-${index}-keep`}>Keep linked</FieldLabel>
                  </Field>
                  {m.groups.map((g, i) => (
                    <Field key={g.id} orientation="horizontal">
                      <RadioGroupItem id={`${id}-${index}-${i}`} value={g.id} />
                      <FieldLabel className="wrap-anywhere" htmlFor={`${id}-${index}-${i}`}>{g.product} · fits {g.count} of {m.ofMaterial}</FieldLabel>
                    </Field>
                  ))}
                </RadioGroup>
              ) : (
                <ul>{m.groups.map(g => <li key={g.id}>{g.product} · fits {g.count} of {m.ofMaterial}</li>)}</ul>
              )}
              {m.groups[0] && m.groups[0].examples.length > 0 && (
                <p className="text-muted-foreground wrap-anywhere">IFC GlobalId examples: {m.groups[0].examples.join(', ')}</p>
              )}
            </li>
          )
        })}
      </ul>
      {review.total > review.groups.length && <p className="text-muted-foreground text-xs">Showing {review.groups.length} of {review.total} products.</p>}
    </section>
  )
}
