import { EditorHostProvider } from '../src/host/context'
import { createLocalEditorHost } from '../src/host/local'
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { partDefinition } from '@permitzip/bim-kernel'
import { scriptSourceIssues } from '@permitzip/bim-library'
import { parts } from '@permitzip/bim-script'
import { blankDraft } from '../src/editor/part-editor/draft'
import { partScript, reviewPartScript } from '../src/editor/part-editor/part-script'
import { ScriptTools } from '../src/editor/part-editor/ScriptTools'
import { ScriptInputs } from '../src/editor/part-editor/ScriptInputs'
import { catalogSketchCopy } from '../src/editor/parts-list/catalog-sketch'

const plate = partDefinition('Pump support', {
  typeName: 'Plate', category: 'generic', typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: 'box', size: [104, 100, 200], center: [0, 0, 100], material: 'copper' }],
  symbol: [{ kind: 'circle', center: [0, 0], radius: 10 }],
  tagFields: ['mark'], source: { kind: 'cut_sheet', fileName: 'Plate 5.pdf' },
})
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const area = () => screen.getByLabelText('Part script or JSON') as HTMLTextAreaElement
const type = (value: string) => fireEvent.change(area(), { target: { value } })

test('exports runnable kit source without flattening the definition, preserving JSON and CRLF imports', () => {
  const def = { ...plate, description: 'a "quote"\n and `template`' }
  const source = partScript(def)!
  expect(scriptSourceIssues(source)).toEqual([])
  expect(source).toContain('ctx.parts.define')
  for (const text of [source, source.replaceAll('\n', '\r\n'), JSON.stringify(def)]) {
    expect(reviewPartScript(text, plate).next).toEqual(def)
  }
})

test('imports kit programs into independent drafts, retaining profiles, parameters, materials and ports', () => {
  const b = parts.part('Pump', { type: 'Type A', category: 'generic' })
  const height = b.param('height', { value: 120, label: 'Height' })
  b.extrude(parts.rect(200, 150).hole(parts.circle(15)), { to: height, material: 'Steel' })
  b.connectorAt({ at: [50, 0, height], facing: 'top', id: 'power', label: 'Power', domain: 'electrical', systemKind: 'power', shape: 'none', voltage: 208, poles: 3 })
  const scripted = b.build()
  const blank = blankDraft().definition
  const source = partScript(scripted)!
  const review = reviewPartScript(source, blank)
  expect(review.copy).toBe(true)
  expect(review.next).toEqual({ ...scripted, source: blank.source, model: {
    ...scripted.model, id: blank.model!.id, types: [{ name: 'Type A', values: scripted.typeValues }],
  } })
  expect(() => reviewPartScript(source, scripted)).toThrow(/editable copy/)
  expect(() => reviewPartScript(source, plate)).toThrow(/different source/)
  expect(() => reviewPartScript(partScript(review.next)!, plate)).toThrow(/different source/)
})

test('primitive import requires explicit conversion for a modeled draft, keeps cut sheet and target identity', () => {
  const blank = blankDraft().definition
  const source = partScript(plate)!
  expect(() => reviewPartScript(source, blank)).toThrow(/catalog/)
  const result = reviewPartScript(source, blank, catalogSketchCopy)
  expect(result.converted).toBe(true)
  expect(result.next.model?.id).toBe(blank.model!.id)
  expect(result.next.model?.features[0]).toMatchObject({ material: 'copper' })
  expect(result.next.source).toEqual(plate.source)
})

test('rejects arbitrary code, unrecognized fields, unsafe keys, forged sources and invalid dimensions', () => {
  const source = partScript(plate)!
  for (const text of [
    'console.log(123)' + source, source + 'alert(1)', source.replace('104', 'Math.PI'),
    source.replace('104', '{"param":"missing"}'), source.replace('104', '{"__proto__":true}'),
    source.replace('104', 'false'), source.replace('"copper"', '"copper", "futureShape": true'),
    source.replace('Plate 5.pdf', 'Other.pdf'),
  ]) expect(() => reviewPartScript(text, plate)).toThrow()
})

test('manual review precedes one change and can be reset or rejected if the underlying draft changed', () => {
  const change = jest.fn()
  const { rerender } = render(<ScriptTools def={plate} change={change} />)
  type('alert(0)')
  click('Review changes')
  expect(screen.getByRole('alert')).toHaveTextContent(/runner/)
  click('Reset')
  click('JSON')
  type(area().value.replace('"Plate"', '"Plate 2"'))
  click('Review changes')
  expect(change).not.toHaveBeenCalled()
  click('Apply changes')
  expect(change).toHaveBeenCalledTimes(1)
  expect(change).toHaveBeenCalledWith({ ...plate, typeName: 'Plate 2' })
  type(JSON.stringify(plate))
  click('Review changes')
  rerender(<ScriptTools def={{ ...plate, typeName: 'Moved' }} change={change} />)
  expect(screen.getByRole('alert')).toHaveTextContent(/part changed/)
  expect(screen.queryByText('Apply changes')).toBeNull()
  rerender(<ScriptTools def={plate} />)
  expect(screen.queryByText('Open file')).toBeNull()
  expect(area()).toHaveAttribute('readonly')
})

test('select one part from multiple runner outputs without executing code or applying its siblings', () => {
  const change = jest.fn()
  const output = { kind: 'part_types', types: [
    { typeId: 'plate-1', definition: plate },
    { typeId: 'plate-2', definition: { ...plate, typeName: 'Wide plate' } },
  ] }
  expect(reviewPartScript(JSON.stringify(output), plate).next).toEqual(plate)
  render(<ScriptTools def={plate} change={change} />)
  type(JSON.stringify({ ok: true, output }))
  click('Review changes')
  expect(screen.queryByText('Apply changes')).toBeNull()
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Choose a part to import' }), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: /Wide plate/ }), { key: 'Enter' })
  click('Apply changes')
  expect(change).toHaveBeenCalledTimes(1)
  expect(change).toHaveBeenCalledWith({ ...plate, typeName: 'Wide plate' })
})

test('preview needs an explicit click, shows required inputs, then imports one reviewed result', async () => {
  const change = jest.fn()
  const preview = jest.fn()
  const inputs = { parameters: { span: { type: 'quantity', label: 'Width', kind: 'length', unit: 'mm' } },
    presets: [{ id: 'wide', title: 'Wide', values: { span: 1.2 } }] }
  preview.mockResolvedValueOnce({ ...inputs, error: 'Width is required' })
    .mockResolvedValueOnce({ ...inputs, output: { kind: 'part_types', types: [{ typeId: 'plate', definition: plate }] } })
  const host = { ...createLocalEditorHost({ authorityUrl: 'ws://localhost/sync' }), previewPartScript: preview }
  render(<EditorHostProvider host={host}><ScriptTools def={plate} change={change} /></EditorHostProvider>)
  const program = 'export default defineScript({kind: "part", run() {}})'
  type(program)
  expect(preview).not.toHaveBeenCalled()
  click('Run & review')
  expect(await screen.findByRole('alert')).toHaveTextContent('Width is required')
  fireEvent.keyDown(screen.getByLabelText('Load preset'), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: 'Wide' }), { key: 'Enter' })
  const width = screen.getByRole('spinbutton', { name: /Width/ })
  expect(width).toHaveValue(1200)
  fireEvent.change(width, { target: { value: '700' } })
  click('Run & review')
  await screen.findByText('Apply changes')
  expect(preview).toHaveBeenLastCalledWith(program, { span: expect.closeTo(0.7) }, expect.any(AbortSignal))
  expect(change).not.toHaveBeenCalled()
  click('Apply changes')
  expect(change).toHaveBeenCalledWith(plate)
  click('Reopen original script')
  expect(area().value).toBe(program)
})

test('changing the source cancels an outstanding preview and discards the response', async () => {
  const preview = jest.fn().mockReturnValue(new Promise(() => {}))
  const host = { ...createLocalEditorHost({ authorityUrl: 'ws://localhost/sync' }), previewPartScript: preview }
  render(<EditorHostProvider host={host}><ScriptTools def={plate} change={jest.fn()} /></EditorHostProvider>)
  type('export default defineScript({})')
  click('Run & review')
  type(JSON.stringify(plate))
  expect(preview.mock.calls[0][2].aborted).toBe(true)
  expect(screen.queryByText('Apply changes')).toBeNull()
  click('Review changes')
  expect(preview).toHaveBeenCalledTimes(1)
})

test('script choice values are never treated as placeholder commands', () => {
  const setValues = jest.fn()
  const choices = [{ value: '__choose__', label: 'First' }, { value: '__empty__', label: 'Second' }]
  const inputs = { parameters: { stock: { type: 'choice' as const, label: 'Stock', choices } }, presets: [] }
  render(<ScriptInputs inputs={inputs} values={{}} setValues={setValues} />)
  const trigger = screen.getByRole('combobox', { name: 'Stock' })
  expect(trigger).toHaveTextContent('Choose')
  for (const choice of choices) {
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.keyDown(screen.getByRole('option', { name: choice.label }), { key: 'Enter' })
    expect(setValues).toHaveBeenLastCalledWith({ stock: choice.value })
  }
})
