'use client'

import { STANDARD_SCALES, scaleLabel, type UnitSystem } from '@permitzip/bim-kernel'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

interface Props {
  readonly id: string
  readonly units: UnitSystem
  /** A template with no saved scale keeps the view default. */
  readonly value: number | undefined
  readonly onChange: (scale: number) => void
  readonly disabled?: boolean
  readonly size?: 'sm' | 'default'
  readonly contentClassName?: string
}

/** Views, viewports, templates and callouts store the same denominator and print the same label. */
export function DrawingScaleSelect({ id, units, value, onChange, disabled, size = 'sm', contentClassName }: Props) {
  return (
    <Select
      value={value === undefined ? '__default__' : String(value)}
      disabled={disabled}
      onValueChange={(v) => {
        const scale = Number(v)
        if (Number.isFinite(scale) && scale > 0) onChange(scale)
      }}
    >
      <SelectTrigger id={id} size={size} data-testid={id}>
        <SelectValue>{value === undefined ? 'Keep view default' : scaleLabel(value, units)}</SelectValue>
      </SelectTrigger>
      <SelectContent className={contentClassName}>
        <SelectGroup>
          {value === undefined && <SelectItem value="__default__">Keep view default</SelectItem>}
          {STANDARD_SCALES.map(({ scale }) => (
            <SelectItem key={scale} value={String(scale)}>
              {scaleLabel(scale, units)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
