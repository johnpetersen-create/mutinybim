import { composePartSchematic, oneLineItemsExtent, paramValue, type OneLineItem, type PartTypeDefinition } from '@permitzip/bim-kernel'

// The kernel composes the enclosure, glyphs, anchors, internal links and
// conditional linework. This inspector shows that layout in the editor theme.
export function AssemblyPreview({ def, selected, choose }: { def: PartTypeDefinition; selected?: string; choose?: (id: string) => void }) {
  if (!def.sections?.length && !def.schematic && !def.connectors.length) return null
  const values = { ...def.typeValues }
  for (const p of [...def.typeParams, ...def.instanceParams]) {
    try {
      const value = paramValue(def, {}, p.name)
      if (value !== undefined) values[p.name] = value
    } catch { /* An unfinished formula may have no value yet. */ }
  }
  const { items, sectionBoxes, bounds } = composePartSchematic(def, {
    center: { x: 0, y: 0 }, title: def.familyName, nodeId: 'preview', values,
  })
  const { min, max } = oneLineItemsExtent(items)
  const left = Math.min(bounds.min.x, min.x) - 2
  const top = Math.max(bounds.max.y, max.y) + 2
  const width = Math.max(bounds.max.x, max.x) - left + 2
  const height = top - Math.min(bounds.min.y, min.y) + 2
  return <figure className="space-y-1">
    <svg role="group" aria-label="Assembly diagram preview" viewBox={[left, -top, width, height].join(' ')}
      className="max-h-48 min-h-24 w-full rounded-lg border bg-background p-2 text-foreground">
      {items.map((item, i) => <Glyph key={i} item={item}/>)}
      {choose && sectionBoxes.map(b => <rect key={b.sectionId}
        x={b.min.x} y={-b.max.y} width={b.max.x-b.min.x} height={b.max.y-b.min.y}
        className="cursor-pointer fill-current hover:fill-opacity-20 focus-visible:fill-opacity-20"
        fillOpacity={selected === b.sectionId ? 0.12 : 0}
        stroke={selected === b.sectionId ? 'currentColor' : 'none'} strokeWidth={0.3}
        role="button" tabIndex={0} aria-label={'Select ' + b.name} aria-pressed={selected === b.sectionId}
        onClick={() => choose(b.sectionId)} onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(b.sectionId) }
        }}><title>{b.name}</title></rect>)}
    </svg>
    {choose && sectionBoxes.length > 0 && <figcaption className="text-muted-foreground">Select a component in the diagram to edit it.</figcaption>}
    {items.some(v => v.shape === 'component') && <p className="text-muted-foreground">Library symbols are shown as labeled frames.</p>}
  </figure>
}

function Glyph({item: p}: {item: OneLineItem}) {
  if (p.shape === 'text') return <text className="fill-current" x={p.at.x} y={-p.at.y} fontSize={2.1}>
    {p.lines.map((l,i) => <tspan key={i} x={p.at.x + (p.align === 'center' ? p.widthMm/2 : 0)}
      textAnchor={p.align === 'center' ? 'middle' : 'start'} dy={2.5} fontWeight={l.bold ? 'bold' : 'normal'}
      {...(l.text.length * 1.2 > p.widthMm ? {textLength:p.widthMm,lengthAdjust:'spacingAndGlyphs' as const} : {})}>{l.text}</tspan>)}
  </text>
  if (p.shape === 'component') return <g>
    <rect x={p.at.x} y={-p.at.y-p.heightMm} width={p.widthMm} height={p.heightMm} fill="none" stroke="currentColor" strokeWidth={0.2}/>
    <text x={p.at.x+p.widthMm/2} y={-p.at.y-p.heightMm/2} textAnchor="middle" fontSize={2}
      textLength={p.widthMm*0.9} lengthAdjust="spacingAndGlyphs" className="fill-current">{p.symbolId}</text>
  </g>
  if (p.shape === 'oval') return <g>
    <ellipse cx={p.center.x} cy={-p.center.y} rx={p.widthMm/2} ry={p.heightMm/2} stroke="currentColor" strokeWidth={0.2} fill="none"/>
    <text x={p.center.x} y={-p.center.y} className="fill-current" fontSize={2} textAnchor="middle">{p.text}</text>
  </g>
  const style = {
    stroke:'currentColor', strokeDasharray:p.dashed ? '1 0.6' : undefined, strokeWidth:p.weight === 'thin' ? 0.18 : 0.32,
    className:'fill' in p && p.fill ? p.fill === 'mask' ? 'fill-background' : 'fill-current' : 'fill-none',
  }
  if (p.shape === 'circle' || (p.shape === 'arc' && Math.abs(p.sweepDeg) === 360)) {
    return <circle {...style} cx={p.center.x} cy={-p.center.y} r={p.radiusMm}/>
  }
  if (p.shape === 'arc') {
    const point = (d: number) => (p.center.x + Math.cos(d*Math.PI/180)*p.radiusMm) + ' ' + (-p.center.y - Math.sin(d*Math.PI/180)*p.radiusMm)
    return <path {...style} d={['M',point(p.startDeg),'A',p.radiusMm,p.radiusMm,0,Math.abs(p.sweepDeg)>180?1:0,p.sweepDeg>0?0:1,point(p.startDeg+p.sweepDeg)].join(' ')}/>
  }
  const points = p.points.map(q => q.x + ',' + -q.y).join(' ')
  return p.shape === 'polyline' && p.closed ? <polygon {...style} points={points}/> : <polyline {...style} points={points}/>
}
