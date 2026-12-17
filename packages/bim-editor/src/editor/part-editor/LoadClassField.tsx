'use client'

import { loadClassContinuousByDefault, loadClasses, parseLoadClass } from '@permitzip/bim-pack-electrical'
import { Field, FieldLabel } from '../../ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

export function continuousDefault(value?: string) {
  const id = value && parseLoadClass(value)
  return id === 'lighting' || (!!id && loadClassContinuousByDefault(id))
}

/** Both editors read the installed electrical pack. Keep a missing class visible until explicitly replaced. */
export function LoadClassField({ id, value, disabled, change }: {
  id: string
  value?: string
  disabled?: boolean
  change: (value: string | undefined) => void
}) {
  const registered = value && parseLoadClass(value)
  return (
    <Field>
      <FieldLabel htmlFor={id}>Load class</FieldLabel>
      <Select value={registered ? `class:${registered}` : value ? 'unavailable' : 'category'}
        onValueChange={v => change(v.startsWith('class:') ? v.slice(6) : undefined)} disabled={disabled}>
        <SelectTrigger id={id} size="sm" data-testid={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="category">From the part&apos;s category</SelectItem>
            {value && !registered && <SelectItem disabled value="unavailable">{value} (unavailable)</SelectItem>}
            {loadClasses().map(row => <SelectItem key={row.id} value={`class:${row.id}`}>{row.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}
