'use client'

import { ArrowLeft, Trash2 } from 'lucide-react'
import { type PartTypeDefinition } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import type { BodyTool } from '../parts-list/catalog-sketch'
import type { ProgramDefinition } from './program-model'
import { SectionTools } from './SectionTools'
import { RepeatTools } from './RepeatTools'
import { AssetTools } from './AssetTools'

interface Props {
  def: ProgramDefinition
  change: (d:PartTypeDefinition) => void
  tool: BodyTool
  index?: number
  sourceId?: string
  unit: 'in'|'mm'
  close: () => void
}

export function BodyPanel({def,change,tool,index,sourceId,unit,close}: Props) {
  const {model} = def
  const feature = index == null ? undefined : model.features[index]
  const usedBy = feature && (model.features.find(f => 'features' in f && f.features.includes(feature.id)) ??
    (model.schema === 3 ? model.bodies.find(b => b.features.includes(feature.id)) : null))
  return <>
    <Button variant="ghost" size="sm" className="self-start" onClick={close}><ArrowLeft />Size &amp; connections</Button>
    {tool === 'pattern' || tool === 'mirror' ?
      <RepeatTools def={def} change={change} index={index} tool={tool} sourceId={sourceId} unit={unit} /> :
      tool === 'import' ? <AssetTools def={def} change={change} index={index} tool={tool} /> :
      <SectionTools unit={unit} def={def} change={change} index={index} tool={tool} />}
    {feature && <div className="mt-2 space-y-1 border-t pt-3 text-xs text-muted-foreground">
      <Button variant="outline" size="sm" disabled={!!usedBy} onClick={() => {
        change({...def,model:{...model,features:model.features.filter(f => f.id !== feature.id)}})
        close()
      }}><Trash2 />Delete feature</Button>
      {usedBy && <p>Remove this shape from {usedBy.name} first.</p>}
    </div>}
  </>
}
