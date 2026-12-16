/** @jest-environment node */
import { distributionOf, electricalDiagramGraph, oneLineKindOf, oneLineSpecFromModel } from '@permitzip/bim-pack-electrical'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { activeClassRegistry, buildClassIndex, elementClass, executeCommand, withUpgradePolicy, formatParam, previewPartReloadImpact, resolveField, type PartInstance, type PartTypeElement } from '@permitzip/bim-kernel'
import { displayText, inspectorSections, planParameterEdit } from '../src/editor/inspector/parameter-model'

let model: ReturnType<typeof createShowcaseDemoModel>
beforeAll(() => {
  installFirstPartyAddOns()
  model = createShowcaseDemoModel()
})

test('the live transformer offers grounding controls, keeps kVA precision and saves only edited values', () => {
  const { elements } = model
  const part = elements['t-1'] as PartInstance
  const { definition } = elements[part.typeId] as PartTypeElement
  const fields = inspectorSections(definition, [], { part, elements }).flatMap((s) => s.parameters)
  const rating = fields.find((f) => f.name === 'kva')!
  const rated = { ...(elements[part.typeId] as PartTypeElement), definition: { ...definition, typeValues: { ...definition.typeValues, kva: 112.625 } } }
  expect(resolveField({ ...elements, [part.typeId]: rated }, part.id, 'kva')).toMatchObject({ value: 112.625, text: '112.625' })
  expect(resolveField({ ...elements, [part.typeId]: rated }, part.id, 'param.kva').text).toBe('112.625')
  expect(displayText(rating, 112.5)).toBe('112.5')
  expect(rating.displayUnit).toBe('kVA')
  expect(formatParam(rating.def, 112.5)).toBe('112.5 kVA')
  expect(fields.find((f) => f.name === 'electrical.secondary_bond')?.choices).toEqual(['Automatic', 'At transformer', 'At first disconnect', 'Hide'])
  const edits = { 'electrical.secondary_bond': 'At transformer', 'electrical.grounding_electrode_conductor': '#4 Cu' }
  expect(planParameterEdit(definition, part, fields, edits, 'instance')).toEqual({ packValues: edits, values: {}, declare: [] })
})

test('the model-based one-line does not infer a secondary bond from a primary wye or voltage alone', () => {
  const part = model.elements['t-1'] as PartInstance
  const type = model.elements[part.typeId] as PartTypeElement
  const state = (typeName: string) => ({
    ...model,
    elements: { [part.id]: part, [type.id]: { ...type, definition: { ...type.definition, typeName } } },
  })
  const node = (name: string) => oneLineSpecFromModel(state(name)).spec?.roots.find((r) => r.name === 'T-1')
  expect(node('480D-208Y/120V')?.ground).toBeUndefined()
  expect(node('480D-208Y/120V')?.ratings).toContain('VERIFY BOND LOCATION')
  for (const name of ['480Y/277V-208V', '480V-208V', '208Y/120V primary - 208 delta secondary', '208Y/120V-208Δ', '208Y/120V-208V']) {
    const transformer = node(name)
    expect(transformer).toBeDefined()
    expect(transformer?.ground).toBeUndefined()
    expect(transformer?.ratings?.join(' ')).not.toMatch(/GEC|BOND/)
  }
})

test('explicit secondary system takes priority over the winding name in either notation', () => {
  const part = model.elements['t-1'] as PartInstance
  const type = model.elements[part.typeId] as PartTypeElement
  const node = (secondary: string) => {
    const t = { ...type, definition: { ...type.definition, typeValues: { ...type.definition.typeValues, secondary_system: secondary } } }
    return oneLineSpecFromModel({ ...model, elements: { [part.id]: part, [type.id]: t } }).spec?.roots.find((r) => r.name === 'T-1')
  }
  for (const system of ['120/208Y 3PH 4W', '208Y/120V 3PH 4W', '120/208Y 3 PH 4 W', '208Y/120 V 3 PHASE 4 W']) {
    expect(node(system)?.ground).toBeUndefined()
    expect(node(system)?.ratings).toContain('VERIFY BOND LOCATION')
  }
  for (const system of ['208V 3PH 3W', '208V 3PH 4W', '208Y/120V 3 PH 3 W', '208Y/127V 3 PH 4 W', '208Y/120Y 3PH 4W']) {
    expect(node(system)).toBeDefined()
    expect(node(system)?.ratings?.join(' ')).not.toMatch(/GEC|BOND/)
  }
})

test('reloading the legacy transformer rating as kVA preserves its default', () => {
  const part = model.elements['t-1'] as PartInstance
  const { definition } = model.elements[part.typeId] as PartTypeElement
  const typeParams = definition.typeParams.map(p => p.name === 'kva' ? { ...p, unit: 'kVA' as const } : p)
  const impact = previewPartReloadImpact(model, part.typeId, part.id, { ...definition, typeParams })
  expect(impact).toMatchObject({ status: 'review', defaults: { total: 0 } })
})

test('electrical equipment class, editable grounding fields and one-line agree after type changes', () => {
  const part = { ...(model.elements['t-1'] as PartInstance), served: {}, feeds: [] }
  const type = model.elements[part.typeId] as PartTypeElement
  const registry = activeClassRegistry()
  const field = 'electrical.secondary_bond'
  const probe = (familyName: string, typeName: string, rating: Record<string, number | string> = {}) => {
    const definition = { ...type.definition, familyName, typeName, typeValues: { ...rating, width: 600, height: 900, depth: 500, voltage: 208, phases: 3, primary_voltage: 480, secondary_voltage: 208 } }
    const elements = { [part.levelId]: model.elements[part.levelId]!, [part.id]: part, [type.id]: { ...type, definition } }
    const state = { ...model, elements }
    const command = withUpgradePolicy(() => true, () => executeCommand(state, {
      type: 'set_element_values', elementIds: [part.id], values: { [field]: 'At transformer' },
    }))
    if (!command.ok) expect(command.error.message).toContain("isn't a parameter")
    const root = oneLineSpecFromModel(state).spec?.roots[0]
    const diagram = root?.kind
    if (diagram === 'transformer') {
      for (const detail of ['full', 'schematic'] as const) {
        const lines = electricalDiagramGraph(elements, { detail }).roots[0]!.lines.map(line => line.text)
        expect(lines).not.toContain('KVA')
        if (rating.kva_rating) expect(lines).toContain('112.625 KVA')
      }
      if (rating.kva_rating) expect(root?.ratings?.join(' ')).toContain('112.625 kVA')
    }
    expect(oneLineKindOf(elements, part, distributionOf(elements, part))).toBe(diagram)
    return {
      editable: command.ok,
      visible: inspectorSections(definition, [], { part, elements }).some((s) => s.parameters.some(f => f.name === field)),
      indexed: buildClassIndex(registry, state).classesOf(part.id).includes('electrical.transformer'),
      classified: elementClass(elements, part) === 'electrical.transformer',
      diagram,
    }
  }
  const xfmr = { editable: true, visible: true, indexed: true, classified: true, diagram: 'transformer' }
  const other = { editable: false, visible: false, indexed: false, classified: false }
  expect(probe('XFMR', 'Dry type')).toEqual(xfmr)
  expect(probe('Current Transformer Cabinet', 'CT', { kva: 75 })).toEqual({ ...other, diagram: 'ct_cabinet' })
  expect(probe('UPS', 'Standby', { kva: 75 })).toEqual({ ...other, diagram: 'ups' })
  expect(probe('Electrical equipment', 'XY', { kva_rating: '112.625' })).toEqual(xfmr)
  expect(probe('Generator', 'XFMR', { kva: 75 })).toEqual({ ...other, diagram: 'generator' })
  expect(probe('Equipment', 'Transformer')).toEqual(xfmr)
  expect(probe('Panel', 'Distribution')).toEqual({ ...other, diagram: 'panelboard' })
})

test('an invalid rating formula cannot block class indexing or identify a transformer', () => {
  const part = model.elements['t-1'] as PartInstance
  const type = model.elements[part.typeId] as PartTypeElement
  const typeParams = type.definition.typeParams.map(p => p.name === 'kva' ? { ...p, formula: 'missing_rating' } : p)
  const definition = { ...type.definition, familyName: 'Equipment', typeName: 'Unit', typeParams }
  const elements = { [part.id]: part, [type.id]: { ...type, definition } }
  expect(buildClassIndex(activeClassRegistry(), { elements }).classesOf(part.id)).not.toContain('electrical.transformer')
})

test('an incomplete transformer keeps its symbol without inferring a bond or a supply', () => {
  const part = { ...(model.elements['t-1'] as PartInstance), served: {}, feeds: [] }
  const type = model.elements[part.typeId] as PartTypeElement
  const definition = {
    ...type.definition, familyName: 'XFMR', typeName: 'Dry type',
    typeValues: { width: 600, height: 900, depth: 500, kva_rating: '112.625', primary_system: 'Unknown', secondary_voltage: 208 },
  }
  const elements = { [part.levelId]: model.elements[part.levelId]!, [part.id]: part, [type.id]: { ...type, definition } }
  expect(distributionOf(elements, part)).toBeNull()
  expect(buildClassIndex(activeClassRegistry(), { elements }).classesOf(part.id)).toContain('electrical.transformer')
  const named = oneLineSpecFromModel({ ...model, elements }).spec?.roots[0]
  expect(named?.kind).toBe('transformer')
  expect(named?.ratings?.join(' ')).toContain('112.625 kVA')
  const root = electricalDiagramGraph(elements, { detail: 'full' }).roots[0]
  expect(root?.kind).toBe('transformer')
  expect(root?.ground).toBeUndefined()
  expect(root?.lines.map(line => line.text).join(' ')).not.toMatch(/GEC|BOND/)
  expect(root?.lines.map(line => line.text)).toContain('112.625 KVA')
})
