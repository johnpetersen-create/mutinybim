'use client'

import { useState } from 'react'
import { paramValue, partTypeIssues, type ParamValue, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'
import { Input } from '../../ui/input'
import { Button } from '../../ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

/** A computed value replaces every size override. Unlinking first takes a
 * snapshot of each row so the displayed geometry stays the same. */
export function typeFormula(def: Definition, key: string, expression: string): Definition {
  const formula = expression.trim() || undefined
  const values = (row: Record<string,ParamValue>) => {
    const updated = {...row}
    if (formula) delete updated[key]
    else {
      const value = paramValue({...def,typeValues:{...def.typeValues,...row}}, {}, key)
      if (value === undefined) throw new Error('The current value could not be calculated.')
      updated[key] = value
    }
    return updated
  }
  const next = {...def,
    typeParams:def.typeParams.map(p => p.name === key ? {...p,formula} : p),
    typeValues:values(def.typeValues),
    model:def.model && {...def.model, types:def.model.types.map(row => ({...row,values:values(row.values)}))},
  }
  const issue = partTypeIssues(next).find(i => i.field === key)
  if (issue) throw new Error(issue.message)
  return next
}

export function TypeFormula({def,change}:{def:Definition; change:(next:Definition)=>void}) {
  const params = def.typeParams.filter(p => ['length','number','angle'].includes(p.kind))
  const [key,setKey] = useState('')
  const target = params.find(p => p.name === key) ?? params[0]
  const [text,setText] = useState<string>()
  const [error,warn] = useState('')
  if (!target) return null
  const formula = text ?? target.formula ?? ''
  const apply = (expression:string) => {
    try {
      change(typeFormula(def,target.name,expression))
      setText(undefined)
      warn('')
    } catch (e) { warn(e instanceof Error ? e.message : 'Check your formula.') }
  }
  return <details className="rounded-md border p-2 text-xs">
    <summary className="cursor-pointer font-medium">Calculate a value for every size</summary>
    <div className="mt-2 flex flex-col gap-2">
      <Select value={target.name} onValueChange={v => { setKey(v); setText(undefined); warn('') }}>
        <SelectTrigger size="sm" aria-label="Calculate field" className="h-8 w-full bg-background">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {params.map(p => <SelectItem key={p.name} value={p.name}>{p.label}{p.formula ? ' (calculated)' : ''}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
      <Input aria-label="Size formula" value={formula} maxLength={400} placeholder="e.g. width / 2"
        onChange={e => {setText(e.target.value); warn('')}} />
      <div className="flex flex-wrap gap-1">
        {params.filter(p => p !== target).map(p =>
          <Button key={p.name} type="button" size="xs" variant="outline" title={p.name} onClick={() => setText(formula+p.name)}>{p.label}</Button>)}
      </div>
      <p className="text-muted-foreground">Replaces {target.label} in every size. Use millimetres for lengths and degrees for angles.</p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="sm" disabled={!formula.trim() || formula === target.formula} onClick={() => apply(formula)}>Apply formula</Button>
        {target.formula && <Button type="button" variant="outline" size="sm" onClick={() => apply('')}>Keep values only</Button>}
      </div>
    </div>
  </details>
}
