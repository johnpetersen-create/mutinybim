import {
  PART_EDITOR_COPY_VERSION, isSolidProgramModel, type PartModel, type PartModel2, type PartModel3, type PartFeature,
  type PartTypeDefinition as Definition, type Sketch,
} from '@permitzip/bim-kernel'

export type Program = PartModel2 | PartModel3
export type ProgramDefinition = Definition & { model: Program }
const projections = new WeakMap<Program,PartModel>()

/** The legacy sketch controls work with sketch ids. Keep the complete solid
 * program as the source of truth, including features those controls don't own. */
export function sketchControls(program: Program): PartModel {
  const cached = projections.get(program)
  if (cached) return cached
  const profiles = new Map(program.profiles.map(p => [p.id,p.sketch]))
  const features: PartFeature[] = []
  for (const f of program.features) {
    if (f.kind !== 'extrude' && f.kind !== 'revolve') continue
    const {profile,...body} = f
    const sketch = profiles.get(profile)
    if (sketch) features.push({...body,sketch})
  }
  const symbols = new Set(program.symbols.map(s => s.sketch))
  const used = new Set(profiles.values())
  for (const f of program.features) if (f.kind === 'sweep') used.add(f.path.sketch)
  const sketches = program.sketches.filter(s => used.has(s.id) || !symbols.has(s.id))
  const {id,referencePlanes,planDisplay,types} = program
  const controls = {id,referencePlanes,planDisplay,types,sketches,features}
  projections.set(program,controls)
  return controls
}

// Separate closed primitives and chains of individual edges. An axis is
// construction geometry and must never be counted as a closed profile.
function loopsOf(sketch: Sketch) {
  const loops: {edges:string[]}[] = []
  const chains: {ends:Set<string>;edges:string[]}[] = []
  for (const e of sketch.entities) {
    if (e.kind === 'line' && e.construction) continue
    if (e.kind !== 'line' && e.kind !== 'arc') { loops.push({edges:[e.id]}); continue }
    const a = e.kind === 'line' ? e.a : e.start
    const b = e.kind === 'line' ? e.b : e.end
    const chain = {ends:new Set([a,b]),edges:[e.id]}
    for (let i=chains.length-1; i>=0; i--) {
      const c = chains[i]
      if (!c || !c.ends.has(a) && !c.ends.has(b)) continue
      chains.splice(i,1)
      c.ends.forEach(v => chain.ends.add(v))
      chain.edges.unshift(...c.edges)
    }
    chains.push(chain)
  }
  return [...loops,...chains.map(({edges}) => ({edges}))]
}

export function writeSketchControls(program: Program, next: PartModel): Program {
  const previous = sketchControls(program)
  const sketchById = new Map(next.sketches.map(s => [s.id,s]))
  const editable = new Set(previous.sketches.map(s => s.id))
  const sketches = program.sketches.flatMap(s => {
    const replacement = sketchById.get(s.id)
    if (!replacement) return editable.has(s.id) ? [] : [s]
    sketchById.delete(s.id)
    return [replacement]
  })
  sketches.push(...sketchById.values())
  const visible = new Set(sketches.map(s => s.id))
  const profiles = program.profiles.filter(p => visible.has(p.sketch))
  const oldSketches = new Map(program.sketches.map(s => [s.id,s]))
  // Preserve each explicit subset of a shared sketch, even if several
  // profiles reference the same drawing. Only a newly drawn loop can be added.
  for (const s of next.sketches) {
    const before = oldSketches.get(s.id)
    if (!before || before.entities === s.entities) continue
    const own = profiles.filter(p => p.sketch === s.id)
    const [p] = own
    if (!p || own.length !== 1) continue
    const existing = new Set(before.entities.map(e => e.id))
    const added = loopsOf(s).filter(l => l.edges.every(id => !existing.has(id)))
    if (added.length) profiles[profiles.indexOf(p)] = {...p,holes:[...(p.holes ?? []),...added]}
  }
  let seq = 1
  const ids = new Set(profiles.map(p => p.id))
  function convert(f:PartFeature, prior?:string): Program['features'][number] {
    const {sketch,...body} = f
    const match = profiles.find(p => p.id === prior && p.sketch === sketch) ?? profiles.find(p => p.sketch === sketch)
    if (match) return {...body,profile:match.id}
    const drawing = sketches.find(s => s.id === sketch)
    if (!drawing) throw new Error(`${f.name} needs a sketch that is no longer in this part.`)
    const [outer,...holes] = loopsOf(drawing)
    while (ids.has('profile'+seq)) seq++
    const id = 'profile'+seq++
    ids.add(id)
    profiles.push({id,name:drawing.name,sketch,outer:outer ?? {edges:[]},...(holes.length ? {holes} : {})})
    return {...body,profile:id}
  }
  const pending = new Map(next.features.map(f => [f.id,f]))
  const features: Program['features'] = []
  for (const f of program.features) {
    if (f.kind !== 'extrude' && f.kind !== 'revolve') { features.push(f); continue }
    const changed = pending.get(f.id)
    if (changed) features.push(convert(changed,f.profile))
    pending.delete(f.id)
  }
  for (const f of pending.values()) features.push(convert(f))
  return {...program,...next,sketches,profiles,features}
}

/** Promote on first use of a feature requiring explicit profiles. Never
 * renumber the definition, its size table, sketches or existing features. */
export function programDefinition(def:Definition): ProgramDefinition {
  const m = def.model
  if (!m) throw new Error('Open this part in the sketch editor first.')
  if (isSolidProgramModel(m)) return {...def,model:m}
  const empty:PartModel2 = {...m,schema:2,profiles:[],features:[],sketches:[],symbols:[]}
  return {...def, source:{kind:'builtin',libraryVersion:PART_EDITOR_COPY_VERSION}, model:writeSketchControls(empty,m)}
}
