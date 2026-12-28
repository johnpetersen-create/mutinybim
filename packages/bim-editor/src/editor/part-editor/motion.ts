import {
  formulaNames, parseFormula, GROUND_BODY, isPartModel3, isSolidProgramModel, modelShapeParams, partTypeDefinitionSchema, partTypeIssues,
  resolveDim, resolvePartModel, type Dim, type JointKind, type PartJoint, type PartModel3, type PartPosition,
  type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'

/** Promotion is committed together with the first moving group, so opening
 * the panel or cancelling a selection never changes the stored program. */
export function mechanism(def: Definition): PartModel3 | null {
  if (!def.model || !isSolidProgramModel(def.model)) return null
  return isPartModel3(def.model) ? def.model : { ...def.model, schema: 3, bodies: [], joints: [], closures: [] }
}

const missingGroup = 'This moving group is no longer in the part.'

function solidMechanism(def: Definition): PartModel3 {
  const model = mechanism(def)
  if (!model) throw new Error('Choose a solid program to add motion.')
  return model
}

export function motionIssue(def: Definition) {
  const result = partTypeDefinitionSchema.safeParse(def)
  if (!result.success) return result.error.issues[0]?.message ?? 'Check the group settings.'
  return partTypeIssues(def)[0]?.message
}

export function unique(prefix: string, ids: readonly string[]) {
  let n = 1
  while (ids.includes(prefix + n)) n++
  return prefix + n
}

export function addGroup(def: Definition, name: string, features: string[], kind: JointKind) {
  const model = solidMechanism(def)
  const id = unique('body', model.bodies.map(b => b.id))
  const body = { id, name: name.trim(), features }
  const grouped = { ...def, model: { ...model, bodies: [...model.bodies, body] } }
  return { id, next: setJointKind(grouped, id, kind) }
}

/** A parent can never be the body itself or one of its descendants. */
export function parentChoices(model: PartModel3, id: string) {
  const downstream = new Set([id])
  for (let pass = 0; pass < model.joints.length; pass++) {
    const count = downstream.size
    for (const j of model.joints) if (downstream.has(j.parent)) downstream.add(j.child)
    if (count === downstream.size) break
  }
  return model.bodies.filter(b => !downstream.has(b.id))
}

export function drawnBounds(def: Definition, id: string) {
  const model = solidMechanism(def)
  const body = resolvePartModel(model, d => resolveDim(def, {}, d)).bodies?.find(b => b.id === id)
  const boxes = body?.drawnBounds
  if (!boxes?.length) return null
  return ([0, 1, 2] as const).map(i => {
    const min = Math.min(...boxes.map(b => b.min[i])), max = Math.max(...boxes.map(b => b.max[i]))
    return [min, (min + max) / 2, max] as const
  })
}

export function replaceJoint(def: Definition, next: PartJoint): Definition {
  const model = solidMechanism(def)
  const joints = [...model.joints.filter(j => j.child !== next.child), next]
  return { ...def, model: { ...model, joints } }
}

/** A new movement has a distinct instance control. Never reinterpret a
 * shared length parameter as an angle when switching the kind. */
export function setJointKind(def: Definition, id: string, kind: JointKind): Definition {
  const model = solidMechanism(def)
  const group = model.bodies.find(b => b.id === id)
  const current = model.joints.find(j => j.child === id)
  if (current && model.closures.some(c => c.solve?.joints.includes(current.id))) return def
  const name = current?.name ?? group?.name
  if (name === undefined) throw new Error(missingGroup)
  const joint = {
    id: current?.id ?? unique('joint', model.joints.map(j => j.id)),
    name, parent: current?.parent ?? GROUND_BODY, child: id,
  }
  if (kind === 'fixed') return replaceJoint(def, { ...joint, kind })
  if (!group) throw new Error(missingGroup)
  const hinge = kind === 'revolute'
  const param = unique(hinge ? 'angle_' : 'slide_', [...def.typeParams, ...def.instanceParams].map(p => p.name))
  const bounds = drawnBounds(def, id)
  const next = replaceJoint(def, {
    ...joint, kind, axis: {
      along: hinge ? 'z' : 'x',
      at: { x: bounds?.[0]?.[0] ?? 0, y: bounds?.[1]?.[1] ?? 0, z: bounds?.[2]?.[0] ?? 0 },
    }, value: { param }, limits: { min: 0, max: hinge ? 90 : 300 },
  })
  return {
    ...next, instanceParams: [...def.instanceParams, {
      name: param, label: group.name.slice(0, 66) + (hinge ? ' angle' : ' extension'),
      kind: hinge ? 'angle' : 'length', unit: hinge ? undefined : 'mm', default: 0,
    }],
  }
}

export function valueOf(def: Definition, d: Dim | undefined, fallback = 0) {
  if (d === undefined) return fallback
  try { return resolveDim(def, {}, d) } catch { return fallback }
}

export function motionInputs(def: Definition) {
  const shapes = modelShapeParams(def)
  return def.instanceParams.filter(p => !p.formula && !shapes.has(p.name) &&
    (p.kind === 'number' || p.kind === 'angle' || p.kind === 'length'))
}

/** Only free parameters that actually drive joints belong on the preview slider. */
export function motionDrivers(def: Definition) {
  const used = new Set<string>()
  function read(d?: Dim) {
    if (d === undefined || typeof d === 'number') return
    if ('param' in d) used.add(d.param)
    else {
      try { formulaNames(parseFormula(d.formula), used) }
      catch { /* The kernel reports invalid formulas when the part is validated. */ }
    }
  }
  for (const joint of mechanism(def)?.joints ?? []) if (joint.kind !== 'fixed') read(joint.value)
  const params = [...def.typeParams, ...def.instanceParams]
  for (const name of used) {
    const formula = params.find(p => p.name === name)?.formula
    if (formula) read({ formula })
  }
  return motionInputs(def).filter(p => used.has(p.name))
}

export function replacePosition(def: Definition, p: PartPosition) {
  const rows = def.positions ?? []
  return { ...def, positions: rows.some(row => row.id === p.id) ? rows.map(row => row.id === p.id ? p : row) : [...rows, p] }
}

export function endpoints(def: Definition, param: string, from: number, to: number): Definition {
  const positions = def.positions ?? []
  const fresh = (key: string) => unique(key, positions.map(p => p.id))
  return { ...def, positions: [...positions,
    { id: fresh('closed'), name: 'Closed', role: 'closed', envelopes: [], values: { [param]: from } },
    { id: fresh('open'), name: 'Open', role: 'open', envelopes: [], values: { [param]: to } },
    { id: fresh('travel'), name: 'Travel', role: 'travel', envelopes: [], sweep: { param, from, to } },
  ] }
}
