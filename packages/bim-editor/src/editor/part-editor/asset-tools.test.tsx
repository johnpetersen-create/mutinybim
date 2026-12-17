import '@testing-library/jest-dom'
import { pickOption } from '../../../__tests__/fixtures/pick-option'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { createSymbolRegistry, importedBody, partSymbolLines, partTypeDefinitionSchema, resolveDim, resolvePartModel, setImportedBodySource,
  withSymbolRegistry, type ImportedBodyRef, type PartModel2, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { AssetTools } from './AssetTools'
import { blankDraft } from './draft'
import { clearVendorMeshes, keepVendorMesh, readVendorFile, readVendorMesh } from './vendor-body'

const model: PartModel2 = { schema: 2, id: 'unit', planDisplay: 'both', referencePlanes: [], types: [], sketches: [], features: [], profiles: [], symbols: [] }
const def = { ...blankDraft().definition, model }
const bytes = new TextEncoder().encode('v 0 0 0\nv 0 2 0\nv 3 0 0\nv 0 0 4\nf 1 2 3\nf 1 4 2\nf 1 3 4\nf 2 4 3')
const file = (name: string, data = bytes) => ({ name, size: data.length, arrayBuffer: async () => data.buffer }) as File
afterEach(() => { setImportedBodySource(null); clearVendorMeshes() })

test('choosing a vendor file creates a hashed mesh reference, verifies replacement and keeps placement edits', async () => {
  const change = jest.fn()
  const ui = render(<AssetTools tool="import" def={def} change={change} />)
  const load = (source: File) => fireEvent.change(screen.getByLabelText('Vendor model file'), { target: { files: [source] } })
  load(file('body.obj'))
  expect(await screen.findByRole('status')).toHaveTextContent('3 × 2 × 4 mm')
  fireEvent.change(screen.getByLabelText('mm per unit'), { target: { value: '25.4' } })
  expect(screen.getByRole('status')).toHaveTextContent('76.2 × 50.8 × 101.6 mm')
  const rotation = screen.getByLabelText('Rotation')
  fireEvent.change(rotation, { target: { value: '90' } })
  fireEvent.blur(rotation)
  fireEvent.click(screen.getByText('Add body'))
  const next = change.mock.calls[0]![0] as typeof def
  expect(next.model.features[0]).toMatchObject({ kind: 'imported', name: 'body', rotationDeg: 90,
    body: { contentHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), format: 'obj', mmPerUnit: 25.4 } })
  const resolved = () => resolvePartModel(next.model, d => resolveDim(next, {}, d))
  expect(resolved().program.steps[0]?.op.kind).toBe('mesh')
  expect(partTypeDefinitionSchema.safeParse(next).success).toBe(true)
  clearVendorMeshes()
  expect(resolved().unloaded).toHaveLength(1)
  ui.rerender(<AssetTools tool="import" def={next} change={change} index={0} />)
  load(file('other.obj', new TextEncoder().encode('v 0 0 0')))
  expect(await screen.findByRole('alert')).toHaveTextContent('does not match')
  expect(screen.getByText('Update body')).toBeDisabled()
  load(file('same.obj'))
  await screen.findByRole('status')
  fireEvent.click(screen.getByText('Update body'))
  expect(resolved().unloaded).toHaveLength(0)
  expect(change.mock.calls[1]![0].model.features).toHaveLength(1)
})

test('local body fallbacks respect scale, format, host precedence, capacity and cleanup', async () => {
  const local = await readVendorFile(file('unit.obj'))
  const mesh = readVendorMesh(local, 1, 'z')
  const ref: ImportedBodyRef = { fileId: 'body', contentHash: local.digest, format: 'obj', mmPerUnit: 1 }
  keepVendorMesh(ref, mesh)
  expect(importedBody(ref, 'fine')).toBe(mesh)
  for (const patch of [{ mmPerUnit: 10 }, { upAxis: 'y' as const }, { fileId: 'different' }, { format: 'glb' }]) {
    expect(importedBody({ ...ref, ...patch }, 'fine')).toBeNull()
  }
  const host = readVendorMesh(local, 50, 'z')
  setImportedBodySource({ body: () => host })
  expect(importedBody(ref, 'fine')).toBe(host)
  setImportedBodySource(null)
  for (let i = 0; i < 31; i++) keepVendorMesh({ ...ref, fileId: 'item' + i }, mesh)
  expect(() => keepVendorMesh({ ...ref, fileId: 'over' }, mesh)).toThrow(/32 vendor/)
  clearVendorMeshes()
  expect(importedBody(ref, 'fine')).toBeNull()
})

test('reject unsupported or external assets without fetching', async () => {
  await expect(readVendorFile(file('unit.step'))).rejects.toThrow(/OBJ/)
  const gltf = await readVendorFile(file('unit.gltf', new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' }, buffers: [{ uri: 'https://example.invalid/missing.bin', byteLength: 1 }],
  }))))
  expect(() => readVendorMesh(gltf, 1000, 'y')).toThrow()
})

test('plan drawing persists its strokes and detail choices in a schema 3 model without creating body geometry', () => {
  const change = jest.fn()
  const part: PartTypeDefinition = { ...def, model: { ...model, schema: 3, bodies: [], joints: [], closures: [] } }
  const ui = render(<AssetTools tool="symbol" def={part} change={change} />)
  fireEvent.click(screen.getByText('Box with X'))
  fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'AHU' } })
  fireEvent.click(screen.getByText('fine'))
  fireEvent.click(screen.getByText('Add symbol'))
  const next = change.mock.calls[0]![0] as PartTypeDefinition
  expect(partTypeDefinitionSchema.safeParse(next).success).toBe(true)
  expect(next.model).toMatchObject({ schema: 3, features: [], closures: [], joints: [] })
  expect(partSymbolLines(next, {}, 'plan', 'fine')?.map(p => p.kind)).toEqual(['polyline', 'line', 'line', 'text'])
  expect(partSymbolLines(next, {}, 'plan', 'medium')).toBeNull()
  ui.rerender(<AssetTools tool="symbol" def={next} change={change} />)
  fireEvent.click(screen.getByText('Undo line'))
  fireEvent.click(screen.getByText('Update symbol'))
  const edited = change.mock.calls[1]![0] as PartTypeDefinition
  expect(edited.model?.sketches).toHaveLength(1)
  expect(partSymbolLines(edited, {}, 'plan', 'fine')?.map(p => p.kind)).toEqual(['polyline', 'line', 'text'])
  ui.rerender(<AssetTools tool="symbol" def={edited} change={change} />)
  fireEvent.click(screen.getByText('Remove symbol'))
  expect(change.mock.calls[2]![0].model.symbols).toHaveLength(0)
  expect(change.mock.calls[2]![0].model.sketches).toHaveLength(0)
})

test('registered symbol selection writes a live reference scoped to its pack registry', () => {
  const registry = createSymbolRegistry([{ id: 'test.outlet', label: 'Outlet', connectionPoint: [0,0], primitives: [{ kind: 'circle', center: [0,0], radius: 8 }] }])
  const change = jest.fn()
  withSymbolRegistry(registry, () => {
    render(<AssetTools tool="symbol" def={def} change={change} />)
    fireEvent.click(screen.getByText('Library'))
    expect(within(screen.getByLabelText('Library symbol')).getByText('Outlet')).toBeInTheDocument()
    pickOption('View', 'Ceiling')
    fireEvent.click(screen.getByText('Add symbol'))
    const next = change.mock.calls[0]![0] as typeof def
    expect(next.model.symbols[0]).toMatchObject({ symbolId: 'test.outlet', view: 'below' })
    expect(partSymbolLines(next, {}, 'below', 'coarse')).toHaveLength(1)
  })
})
