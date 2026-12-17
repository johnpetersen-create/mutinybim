'use client'

import { useMemo, useState } from 'react'
import { Crosshair } from 'lucide-react'
import { parseLengthText, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { connectorFace } from './catalog-surface'

interface Props {
  def: Definition
  index: number
  update: (patch: Partial<Definition>) => void
}

const fmt = (n: number) => +n.toFixed(3)

/** Edit distances on one surface. Typing updates the draft only on commit,
 * and a rejected offset leaves the previous placement intact. */
export function FaceOffsets({ def, index, update }: Props) {
  const face = useMemo(() => connectorFace(def, index), [def, index])
  const [warning, setWarning] = useState('')
  if (!face) return null
  const move = (at: [number, number]) => {
    const next = face.move(at)
    if (!next) {
      setWarning('That point is outside this face. Choose a point on the solid.')
      return
    }
    setWarning('')
    const connectors = def.connectors.slice()
    connectors[index] = next
    update({ connectors })
  }
  return <section className="flex flex-col gap-2 rounded-lg border p-3" aria-label="Position on face">
    <div className="flex items-center justify-between gap-1">
      <h3 className="font-medium">{face.name} · Shape {face.index + 1}</h3>
      <span className="text-muted-foreground">{fmt(face.size[0])} × {fmt(face.size[1])} mm</span>
    </div>
    <div className="grid grid-cols-2 gap-2">
      {([0, 1] as const).map(i => <label key={i} className="flex min-w-0 flex-col gap-1">
        <span className="block text-muted-foreground">{face.labels[i]} (mm)</span>
        <Input key={index + ':' + face.index + ':' + face.at[i]} type="text" inputMode="decimal"
          className="h-8 w-full rounded-md px-2 text-xs md:text-xs tabular-nums"
          defaultValue={fmt(face.at[i])} onKeyDown={e => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              e.currentTarget.value = String(fmt(face.at[i]))
              setWarning('')
              e.currentTarget.blur()
            }
            if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
          }}
          onBlur={e => {
            const input = e.currentTarget, shown = String(fmt(face.at[i]))
            if (input.value.trim() === shown) return
            const value = parseLengthText(input.value, 'metric')
            input.value = shown
            if (value === null || !Number.isFinite(value) || value < 0 || value > face.size[i] + 1e-6) {
              setWarning('Enter a distance between 0 and ' + fmt(face.size[i]) + ' mm.')
              return
            }
            const at: [number, number] = [...face.at]
            at[i] = value
            move(at)
          }} />
      </label>)}
    </div>
    {face.locate(...face.center) && <Button size="sm" type="button" variant="outline" className="w-full" onClick={() => move(face.center)}>
      <Crosshair />{face.wrap ? 'Center along cylinder' : 'Center on this face'}
    </Button>}
    {warning && <p role="alert" className="text-destructive">{warning}</p>}
  </section>
}
