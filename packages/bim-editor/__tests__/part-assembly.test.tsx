import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  DEFAULT_SETTINGS, evaluatePerformanceCurve1D, partSectionBomLines, partTypeIssues, sectionFlowConnectedConnectors,
  type ModelState, type PartTypeDefinition, type Revision,
} from '@permitzip/bim-kernel'
import { parts, runScript, sliceModel } from '@permitzip/bim-script'
import { SERVER_FEATURES } from '@permitzip/bim-sync'
import example from '../../bim-script/examples/equipment-assembly'
import { blankDraft, draftFromDefinition, draftDefinition } from '../src/editor/part-editor/draft'
import { partScript, reviewPartScript } from '../src/editor/part-editor/part-script'
import { AssemblyTools } from '../src/editor/part-editor/AssemblyTools'
import { TypeSettings } from '../src/editor/part-editor/InstanceTools'

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const pick = (label: string | RegExp, option: string | RegExp) => {
  fireEvent.keyDown(screen.getByLabelText(label), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' })
}
const enter = (label: string | RegExp, value: string) => {
  const field = screen.getByLabelText(label)
  if (field.getAttribute('role') === 'combobox') {
    fireEvent.keyDown(field, { key: 'Enter' })
    const opts = screen.getAllByRole('option')
    const hit = opts.find(o => o.textContent === value) ?? opts[Number(value)]
    if (!hit) throw new Error(`Option "${value}" not found for ${String(label)}: ${opts.map(o => o.textContent).join(', ')}`)
    fireEvent.keyDown(hit, { key: 'Enter' })
    return
  }
  fireEvent.change(field, { target: {value} })
  fireEvent.blur(field)
}
function open(initial = blankDraft().definition) {
  let current = initial
  const update = (next: PartTypeDefinition) => {
    current = next
    view.rerender(<AssemblyTools canEdit def={current} change={update}/>)
  }
  const view = render(<AssemblyTools canEdit def={current} change={update}/>)
  return () => current
}

test('the published script builds a connected two-size part with measured fan pressures', async () => {
  const empty: ModelState = {modelId:'assembly',revision:0 as Revision,elements:{},connections:[],settings:DEFAULT_SETTINGS}
  const result = await runScript(example, { slice:sliceModel(empty,example.manifest.reads,[],SERVER_FEATURES), values:{},scriptHash:'sha256:assembly' })
  expect(result.kind).toBe('part_types')
  if (result.kind !== 'part_types') return
  const original = result.types[0]!.definition
  const dest = blankDraft().definition
  const copy = reviewPartScript(JSON.stringify(result), dest).next
  expect(copy.model?.types.map(v => v.name)).toEqual(['600','900'])
  expect(copy.model?.id).toEqual(dest.model?.id)
  expect(copy.sections).toEqual(original.sections)
  expect(partSectionBomLines(copy.sections)[0]).toMatchObject({quantity:2})
  expect(sectionFlowConnectedConnectors(copy.sectionLinks,'inlet')).toContain('supply')
  const pressure = copy.sections?.[1]?.curves?.pressure
  expect(pressure && typeof pressure !== 'string' && evaluatePerformanceCurve1D(pressure,250)).toBe(250)
})

test('complex modeled features and assembly annotations survive a native edit and literal exchange', () => {
  const b = parts.part('Duct', {type:'400', category:'generic', sizes:[{name:'400', values:{width:400}}],
    assembly:{ scheduleKey:'day', sections:[{id:'fan',name:'Fan',role:'fan', params:{variable:true}}], curves:{head:'fan.head'}, schematic:{mode:'hybrid'} }})
  const width = b.param('width',{label:'Width',value:400})
  b.extrude(parts.rect(width, 200).hole(parts.circle(20)), {id:'plate', to:40, material:'Steel'})
  b.cut(parts.circle(24), {id:'slot', to:50})
  b.revolve(parts.rect(8,10), {id:'collar', axis:[[30,0],[30,20]]})
  b.sweep(parts.circle(4), {on:'plan', start:[0,0],heading:'up',segments:[{straight:100},{bend:{radius:20,angle:90,turn:'left'}},{straight:10}]})
  b.loft([{profile:parts.rect(70,70),at:0},{profile:parts.rect(90,90),at:200}])
  b.pattern(['plate'], {along:'z',count:2,spacing:200})
  b.mirror(['collar'], {across:'y',at:60})
  const original = b.build()
  const dest = blankDraft().definition
  const copy = reviewPartScript(partScript(original)!,dest).next
  const read = open(copy)
  enter('Quantity','3')
  const final = draftDefinition(draftFromDefinition(read()))
  expect(final.sections?.[0]).toMatchObject({quantity:3,params:{variable:true}})
  expect(final.model).toEqual({...original.model,id:dest.model!.id})
  expect(reviewPartScript(partScript(final)!,final).next).toEqual(final)
  expect(partTypeIssues(final)).toEqual([])
})

test('reorder components, link ports and block removal until disconnected', () => {
  const read = open()
  for (const name of ['Filter','Fan']) { enter('New component name',name); click('Add component') }
  click('Add internal port')
  enter('Port label','Discharge')
  click('Move Fan up')
  expect(read().sections?.map(s => s.name)).toEqual(['Fan','Filter'])
  enter('Assembly','Internal links')
  click('Add link')
  enter('To','2')
  enter('From','1')
  click('Save link')
  expect(read().sectionLinks?.[0]?.from).toMatchObject({sectionId:'fan',portId:'port'})
  enter('Assembly','Components')
  expect(screen.queryByText('Remove component')).toBeNull()
  expect(screen.queryByText('Remove port')).toBeNull()
  enter('Assembly','Internal links')
  click('Remove link link')
  enter('Assembly','Components')
  click('Remove component')
  expect(read().sections?.map(s => s.name)).toEqual(['Filter'])
})

test('reject duplicate readings, paste valid measurements and edit schematic glyphs', () => {
  const read = open()
  enter('Assembly','Performance')
  click('Add curve')
  enter('Curve name','head')
  enter('Input X','flow')
  enter('Output','pressure')
  enter(/Data points/,'0 1\n0 3')
  click('Save curve')
  expect(screen.getByRole('alert')).toHaveTextContent(/Duplicate/)
  expect(read().curves).toBeUndefined()
  enter(/Data points/,'0\t1\n2\t3')
  click('Save curve')
  expect(read().curves?.head).toMatchObject({points:[{x:0,y:1},{x:2,y:3}]})
  enter('Assembly','Diagram')
  pick('Layout', 'Custom graphics')
  pick('Diagram shape', /circle/i)
  click('Add shape')
  enter('Radius','7.5')
  expect(read().schematic?.primitives).toEqual([{kind:'circle',radius:7.5,center:[0,0]}])
})

test('a visual asset requires an explicit valid address and edit permission', () => {
  const read = open()
  enter('Assembly','3D asset')
  enter('Model URL','//example.com/asset.glb')
  click('Attach model')
  expect(read().visualAsset).toBeUndefined()
  enter('Model URL','/assets/pump.glb')
  click('Attach model')
  expect(read().visualAsset).toMatchObject({format:'glb',uri:'/assets/pump.glb'})
  expect(() => reviewPartScript(partScript(read())!, blankDraft().definition)).toThrow(/asset/)
  // A digest names the file at that address. Another address is another file.
  const digest = `sha384:${'a'.repeat(96)}`
  enter('Content digest (optional)', digest)
  click('Update model')
  expect(read().visualAsset).toMatchObject({uri:'/assets/pump.glb',digest})
  const saved = read(), other = { ...saved, visualAsset: { ...saved.visualAsset!, digest: `sha384:${'b'.repeat(96)}` } }
  expect(() => reviewPartScript(partScript(other)!, saved)).toThrow(/asset/)
  enter('Model URL','/assets/fan.glb')
  click('Update model')
  expect(read().visualAsset?.uri).toBe('/assets/fan.glb')
  expect(read().visualAsset?.digest).toBeUndefined()
})

test('a read-only draft cannot add components', () => {
  render(<AssemblyTools def={blankDraft().definition} change={jest.fn()} canEdit={false}/>)
  expect(screen.getByLabelText('New component name')).toBeDisabled()
})

test('the builder rejects unknown assembly attributes and missing section references', () => {
  const assembly = {scheduleKey:'day',unknown:true}
  expect(() => parts.part('Bad',{type:'A',category:'generic',assembly})).toThrow(/Unknown/)
  const bad = parts.part('Bad',{type:'A',category:'generic',assembly:{sectionLinks:[
    {id:'x', from:{kind:'section',sectionId:'missing'},to:{kind:'section',sectionId:'other'}},
  ]}})
  bad.box({length:100,width:100,height:100})
  expect(() => bad.build()).toThrow(/unknown section/)
})

test('changing limits rejects incompatible rows, while added choices populate every size', () => {
  let current = blankDraft().definition
  const change = (next: PartTypeDefinition) => {
    current = next
    view.rerender(<TypeSettings definition={current} change={change}/>)
  }
  const view = render(<TypeSettings definition={current} change={change}/>)
  fireEvent.click(screen.getByText('Labels, limits and choices'))
  pick('Type property', /^Width$/i)
  enter('Maximum (mm)','100')
  click('Save field')
  expect(screen.getByRole('alert')).toHaveTextContent('Standard')
  expect(current.typeParams.find(p => p.name === 'width')?.max).toBeUndefined()
  enter('Maximum (mm)','1000')
  click('Save field')
  expect(current.typeParams.find(p => p.name === 'width')?.max).toBe(1000)
  pick('Type property', /Add a property/i)
  enter('Field label','Fan speed')
  pick('Field type', /Choice/i)
  enter('Choices, one per line','Fast\nSlow')
  pick('Value for every size', 'Fast')
  click('Add field')
  expect(current.typeValues.fan_speed).toBe('Fast')
  expect(current.model?.types[0]?.values.fan_speed).toBe('Fast')
})

test('curve forms retain coefficients, units and each lookup axis through edit', () => {
  const curves: PartTypeDefinition['curves'] = {
    capacity: {kind:'table_lookup_nd', dependentVar:'capacity',axes:[
      {variable:'flow',unit:'L/s',values:[0,10],interpolation:'linear'},
      {variable:'rpm',values:[0,100], extrapolation:'clamp'},
    ],values:[0,1,2,3],minY:0,maxY:5},
    efficiency:{kind:'biquadratic',independentVars:['a','b'],independentUnits:['C','L/s'],dependentVar:'efficiency',
      minX:0,maxX:1,minY:2,maxY:5,minOut:1,maxOut:5,coefficients:[1,2,3,4,5,6]},
    flow:{kind:'quadratic', independentVar:'rpm', dependentVar:'flow', coefficients:[0,1,2]},
    watts:{kind:'cubic', independentVar:'rpm', dependentVar:'watts', coefficients:[1,2,3,4]},
    noise:'sound.power',
  }
  const read = open({...blankDraft().definition,curves})
  enter('Assembly','Performance')
  for (const name of Object.keys(curves)) {
    fireEvent.click(screen.getByRole('button',{name:new RegExp('^' + name)}))
    click('Save curve')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(read().curves?.[name]).toEqual(curves[name])
  }
})

test.each(['dark', 'light'])('%s diagram uses the current theme and lets a click target the right component', theme => {
  const def = {...blankDraft().definition,sections:[
    {id:'first',role:'unit',name:'Cooling'},
    {id:'second',role:'unit',name:'Heating'},
  ]}
  render(<div className={theme}><AssemblyTools def={def} canEdit change={jest.fn()}/></div>)
  const preview = screen.getByRole('group',{name:'Assembly diagram preview'})
  expect(preview).toHaveClass('bg-background','text-foreground')
  expect(preview.querySelector('[stroke="currentColor"]')).toBeTruthy()
  click('Select Heating')
  expect(screen.getByLabelText('Component name')).toHaveValue('Heating')
})

test('size rows cannot resolve to the same library id', () => {
  const b = parts.part('Ambiguous',{type:'A',category:'generic',sizes:[{name:'A',values:{}},{name:'a',values:{}}]})
  b.box({length:10,width:20,height:10})
  expect(() => b.build()).toThrow(/same id/)
})

test('a user choice named __none__ is distinct from clearing a property default', () => {
  const change = jest.fn()
  render(<TypeSettings definition={blankDraft().definition} change={change} />)
  fireEvent.click(screen.getByText('Labels, limits and choices'))
  pick('Type property', /Add a property/i)
  enter('Field label', 'Finish')
  pick('Field type', /Choice/i)
  enter('Choices, one per line', 'Standard\n__none__')
  pick('Value for every size', '__none__')
  click('Add field')
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ typeValues: expect.objectContaining({ finish: '__none__' }) }))
})
