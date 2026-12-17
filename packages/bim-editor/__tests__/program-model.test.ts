import { MeshCache } from '@permitzip/bim-geometry'
import { nodeManifoldEngine } from '../../bim-geometry/testing/node-manifold'
import { typeFormula } from '../src/editor/part-editor/TypeFormula'
import { isSolidProgramModel, partConnectorWarnings, setPartMeshProvider, partTypeDefinitionSchema, partTypeIssues, resolveDim, resolvePartModel, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { parts, units } from '@permitzip/bim-script'
import { addCircle, addExtrude, addSketch, blankDraft, draftDefinition, draftFromDefinition, scriptSketchCopy, updateFeature } from '../src/editor/part-editor/draft'
import { starterCylinder } from '../src/editor/part-editor/quick-model'
import { programDefinition } from '../src/editor/part-editor/program-model'
import { partScript, reviewPartScript } from '../src/editor/part-editor/part-script'

function resolved(d:PartTypeDefinition) {
  const result = resolvePartModel(d.model!, dim => resolveDim(d,{},dim))
  expect(result.issues).toEqual([])
  return result.program.steps
}

test('promotion keeps the original part, size table and profile when the first advanced tool opens', () => {
  const def = draftDefinition(starterCylinder(blankDraft()))
  const program = programDefinition(def)
  expect(program.model.id).toBe(def.model!.id)
  expect(program.model.types).toEqual(def.model!.types)
  expect(program.model.profiles).toHaveLength(1)
  expect(resolved(program)).toEqual(resolved(def))
  expect(partTypeIssues(program)).toEqual([])
})

test('a script with repeats survives sketch editing, a new cut and reimport in feature order', () => {
  const mm = units.mm
  const original = parts.part('Repeats',{category:'generic',type:'Rack'})
    .extrude(parts.rect(mm(60),mm(90)),{id:'frame',to:mm(30)})
    .pattern(['frame'],{along:'y',count:3,spacing:mm(150)},{id:'row'})
    .mirror(['row'],{across:'x',at:mm(100)},{id:'other'})
    .sweep(parts.circle(mm(10)),{on:'plan',start:[0,0],heading:'right',segments:[{straight:mm(80)}]},{id:'extrude1'})
    .build()
  const copy = scriptSketchCopy(original)
  const edit = updateFeature(draftFromDefinition(copy),'frame',f => ({...f,material:'Steel'}))
  const s = addSketch(edit,'base','Notch')
  const added = addExtrude(addCircle(s.draft,s.id,{u:0,v:0},5),s.id,'cut',0,45)
  const saved = partTypeDefinitionSchema.parse(draftDefinition(added.draft))
  expect(added.id).not.toEqual('extrude1')
  expect(saved.model!.features.slice(1,4)).toEqual(original.model!.features.slice(1))
  expect(saved.model!.features.map(f => f.id)).toEqual(['frame','row','other','extrude1',added.id])
  expect(saved.model!.features[0]).toMatchObject({material:'Steel'})
  expect(partTypeIssues(saved)).toEqual([])
  const reopened = reviewPartScript(partScript(saved)!,draftDefinition(blankDraft())).next
  expect(isSolidProgramModel(reopened.model!)).toBe(true)
  expect(resolved(reopened)).toEqual(resolved(saved))
  expect(reopened.model!.features).toEqual(saved.model!.features)
})

test('link and unlink a size formula without losing the evaluated length', () => {
  const def = draftDefinition(starterCylinder(blankDraft()))
  const linked = typeFormula(def,'height','width / 2')
  expect(linked.model!.types[0]!.values).not.toHaveProperty('height')
  expect(partTypeIssues(linked)).toEqual([])
  const unlinked = typeFormula(linked,'height','')
  expect(unlinked.model!.types[0]!.values.height).toBeCloseTo(Number(def.typeValues.width)/2)
  expect(resolved(linked)).toEqual(resolved(unlinked))
  expect(() => typeFormula(def,'height','height / 2')).toThrow()
})

test('an outlet on a sloped face passes the same check that catches a buried or inward one', async () => {
  const mm = units.mm
  const def = parts.part('Reducer',{category:'generic',type:'Sloping sides'})
    .transition({length:mm(200),fromWidth:mm(300),toWidth:mm(100),height:mm(100)})
    .connectorAt({ id:'feed',label:'Power',domain:'electrical',systemKind:'power',shape:'none',voltage:208,poles:3,
      at:[mm(0),mm(100),mm(50)],facing:[1,2,0] }).build()
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()))
  try {
    expect(partConnectorWarnings(def)).toEqual([])
    const feed = def.connectors[0]!
    expect(partConnectorWarnings({...def,connectors:[{...feed,direction:[0,-1,0]}]})).toHaveLength(1)
    expect(partConnectorWarnings({...def,connectors:[{...feed,position:[0,70,50]}]})).toHaveLength(1)
  } finally { setPartMeshProvider(null) }
})
