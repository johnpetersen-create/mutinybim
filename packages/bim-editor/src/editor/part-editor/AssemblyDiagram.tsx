import { useState } from 'react'
import {
  PART_SCHEMATIC_MODES, SCHEMATIC_PORT_SIDES, partVisualAssetSchema, type PartSchematic,
  type PartSection, type PartSectionSchematic, type PartTypeDefinition, type PartVisualAsset,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Textarea } from '../../ui/textarea'
import { Entry, PickField, Point } from './AssemblyFields'
import { DiagramShapes } from './DiagramShapes'

export function Diagram({ def, section, setPart, setSection }: {
  def: PartTypeDefinition; section?: PartSection
  setPart: (s?: PartSchematic) => void; setSection: (s?: PartSectionSchematic) => void
}) {
  const diagram = def.schematic ?? { mode: 'auto' }
  const info = section ? section.schematic : def.schematic
  const limit = section ? 500 : 1000
  const [issues, setIssues] = useState('')
  const patch = (fields: Partial<PartSectionSchematic>) => section
    ? setSection({ ...section.schematic, ...fields }) : setPart({ ...diagram, ...fields })
  const labels = section ? section.schematic?.showParams : diagram.labelLines
  const text = labels?.join('\n') ?? ''
  const anchors = diagram.ports ?? []
  return <>
    <p className="text-muted-foreground">Diagram symbols use paper millimeters. Positions are measured from the center, with positive Y pointing up.</p>
    {!section && <PickField label="Layout" options={PART_SCHEMATIC_MODES} value={diagram.mode}
      names={{ auto: 'Arrange components', hybrid: 'Components and custom graphics', custom: 'Custom graphics' }}
      change={mode => setPart({ ...diagram, mode })}/>}
    <div className="grid grid-cols-2 gap-2">
      <Entry label="Width (mm)" value={info?.widthMm} numeric={[0.001,limit]} save={v => patch({widthMm: v ? Number(v) : undefined})}/>
      <Entry label="Height (mm)" value={info?.heightMm} numeric={[0.001,limit]} save={v => patch({heightMm: v ? Number(v) : undefined})}/>
    </div>
    <Entry label="Symbol ID" max={80} value={info?.symbolId} save={v => patch({symbolId: v || undefined})}/>
    {section && <>
      <Entry label="Diagram label" max={40} value={section.schematic?.label} save={v => patch({ label: v || undefined })}/>
      <label className="flex items-center gap-1"><Checkbox checked={!!section.schematic?.at}
        onCheckedChange={v => patch({ at: v === true ? [0,0] : undefined })}/>Set component position</label>
      {section.schematic?.at && <Point label="Position" value={section.schematic.at} change={at => patch({at})}/>}
    </>}
    <label className="block">{section ? 'Properties to show · one per line' : 'Label lines'}
      <Textarea key={text} placeholder={section ? 'capacity' : '{mark}'} defaultValue={text} rows={2} onBlur={e => {
        const next = e.target.value.split('\n').map(v => v.trim()).filter(Boolean)
        if (next.length > (section ? 6 : 8) || next.some(v => v.length > (section ? 64 : 120))) {
          setIssues(section ? 'Use up to 6 names of 64 characters each.' : 'Use up to 8 lines of 120 characters each.')
          return
        }
        setIssues('')
        if (text === next.join('\n')) return
        if (section) patch({showParams: next.length ? next : undefined})
        else setPart({ ...diagram, labelLines: next.length ? next : undefined })
      }}/>
    </label>
    {issues && <p role="alert" className="text-destructive">{issues}</p>}
    {!section && !!def.connectors.length && <details>
      <summary className="cursor-pointer">Connection anchors · {anchors.length}</summary>
      <div className="mt-2 flex flex-col gap-2">
        {def.connectors.map(c => {
          const a = anchors.find(p => p.connectorId === c.id)
          function update(fields: Partial<typeof anchors[number]>) {
            setPart({ ...diagram, ports: anchors.map(p => p === a ? {...p, ...fields} : p) })
          }
          return <div key={c.id} className="flex flex-col gap-2 rounded-md border p-2">
            <label className="flex items-center gap-1"><Checkbox checked={!!a} onCheckedChange={v => setPart({ ...diagram,
              ports: v === true ? [...anchors, { connectorId: c.id, at: [0,0], side: 'left' }] : anchors.filter(p => p !== a),
            })}/>{c.label}</label>
            {a && <>
              <PickField label="Side" options={SCHEMATIC_PORT_SIDES} value={a.side} change={side => update({side})}/>
              <Point label="Anchor" value={a.at} change={at => update({at})}/>
              <Entry label="Label" max={24} value={a.label} save={v => update({label: v || undefined})}/>
            </>}
          </div>
        })}
      </div>
    </details>}
    <DiagramShapes shapes={info?.primitives ?? []} limit={section ? 64 : 128} change={primitives => patch({primitives})}/>
    {!section && diagram.mode === 'custom' && !diagram.symbolId && !diagram.primitives?.length &&
      <p role="alert" className="text-destructive">Add a shape or symbol ID to use a custom layout.</p>}
    {info && <Button type="button" variant="ghost" size="sm" onClick={() => section ? setSection() : setPart()}>Clear diagram settings</Button>}
  </>
}

export function VisualAsset({ asset, save }: { asset?: PartVisualAsset; save: (value?: PartVisualAsset) => void }) {
  const [error, setError] = useState('')
  const [format, setFormat] = useState<PartVisualAsset['format']>(asset?.format ?? 'glb')
  const vector = (label: string, key: 'offsetMm' | 'rotationDeg') => <div>
    <p>{label}</p>
    <div className="grid grid-cols-3 gap-1">
      {['X','Y','Z'].map((v, i) => <label key={v}>{v}<Input aria-label={label + ' ' + v} name={key + i} type="number" step="any" defaultValue={asset?.[key]?.[i]} placeholder="0"/></label>)}
    </div>
  </div>
  return <form className="flex flex-col gap-3" onSubmit={e => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const get = (k: string) => String(form.get(k) ?? '').trim()
    function values(key: string) {
      const rows = [0,1,2].map(n => get(key + n))
      return rows.some(Boolean) ? rows.map(Number) : undefined
    }
    const uri = get('uri')
    // The digest names the file that was there. Another address is another file, until somebody says which.
    const digest = uri !== asset?.uri && get('digest') === asset?.digest ? undefined : get('digest') || undefined
    const parsed = partVisualAssetSchema.safeParse({
      uri, format, digest, scale: get('scale') ? Number(get('scale')) : undefined,
      offsetMm: values('offsetMm'), rotationDeg: values('rotationDeg'),
    })
    if (/^\/[\\/]/.test(uri)) return setError('Use a single leading slash for local paths.')
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check these values.')
    setError('')
    save(parsed.data)
  }}>
    <p className="text-muted-foreground">Attach a detailed 3D model for rendering. Drawings and clash checks still use the measured solids. Use a trusted source. Viewers may download this file.</p>
    <label className="block">Model URL
      <Input name="uri" required placeholder="/assets/cabinet.glb" defaultValue={asset?.uri}/>
    </label>
    <div className="grid grid-cols-2 gap-2">
      <label className="flex flex-col gap-1">Format
        <Select name="format" value={format} onValueChange={v => setFormat(v as PartVisualAsset['format'])}>
          <SelectTrigger size="sm" aria-label="Format" className="h-8 w-full bg-background">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="glb">GLB</SelectItem>
            <SelectItem value="gltf">glTF</SelectItem>
          </SelectContent>
        </Select>
      </label>
      <label>Scale<Input name="scale" type="number" step="any" defaultValue={asset?.scale} placeholder="1"/></label>
    </div>
    {vector('Offset (mm)','offsetMm')}
    {vector('Rotation (°)','rotationDeg')}
    <label className="block">Content digest (optional)<Input name="digest" defaultValue={asset?.digest} placeholder="sha384:…"/></label>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex gap-1"><Button type="submit" size="sm">{asset ? 'Update model' : 'Attach model'}</Button>
      {asset && <Button type="button" variant="ghost" size="sm" onClick={() => save()}>Detach</Button>}
    </div>
  </form>
}
