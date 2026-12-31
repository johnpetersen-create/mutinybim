/** @jest-environment jsdom */
import { createHash } from 'node:crypto'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, executeCommand, meshFileBodies, meshFileDigestsOf, withUpgradePolicy, type Command, type Interest, type ModelState } from '@permitzip/bim-kernel'
import { exportTo, type ExportedArtifact } from '@permitzip/bim-kernel/formats'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import {
  IFC_MESH_L_PLATE_ID, IFC_MESH_PART_IDS, IFC_MESH_SHOWCASE_SHEET, showcaseIfcMeshParts, showcaseIfcMeshSheet,
} from '../../bim-first-party/src/seed/showcase-ifc-mesh'
import { initPartGeometry } from '../src/contracts/bim/part-geometry'
import { Export3dDialog } from '../src/editor/export-3d/Export3dDialog'
import { confirmedExportSource } from '../src/editor/export-3d/saved-export-source'
import { DrawingSetRequests } from '../src/editor/views-sheets/DrawingSetRequests'

jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ capabilities: {}, shell: {}, data: {} }) }))

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: jest.fn(async () => undefined) }))
jest.mock('@permitzip/bim-kernel/formats', () => {
  const actual = jest.requireActual<typeof import('@permitzip/bim-kernel/formats')>('@permitzip/bim-kernel/formats')
  return { ...actual, exportTo: jest.fn(actual.exportTo) }
})

const createUrl = jest.fn((_blob: Blob) => 'blob:prepared-mesh')
const revokeUrl = jest.fn()
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl })

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => undefined
  Element.prototype.releasePointerCapture ??= () => undefined
  Element.prototype.scrollIntoView ??= () => undefined
})

beforeEach(() => {
  jest.mocked(exportTo).mockClear()
  jest.mocked(initPartGeometry).mockClear()
  createUrl.mockClear()
})

function fixture(): ModelState {
  let model: ModelState = { modelId: 'mesh-review', revision: asRevision(12), settings: DEFAULT_SETTINGS, elements: {}, connections: [] }
  const add = (command: Command) => {
    const made = withUpgradePolicy(() => true, () => executeCommand(model, command))
    if (!made.ok) throw new Error(made.error.message)
    model = made.model
  }
  add({ type: 'create_level', levelId: 'L1', name: 'Ground', elevationMm: 0 })
  add({ type: 'create_level', levelId: 'L2', name: 'Upstairs', elevationMm: 4000 })
  for (const [levelId, wallId] of [['L1', 'wall-a'], ['L2', 'wall-b']] as const) {
    add({
      type: 'add_architecture', levelId, openings: [], rooms: [], casework: [],
      walls: [{ wallId, start: { x: 1000, y: 2000 }, end: { x: 7000, y: 2000 }, thicknessMm: 200, heightMm: 3500, wallType: 'Exterior Wall' }],
    })
  }
  return model
}

function show(model: ModelState, ids: readonly string[], theme: 'light' | 'dark' = 'light', isCurrentSavedModel = () => true) {
  return <MutinyThemeProvider colorScheme={theme} applyToDocument>
    <Export3dDialog model={model} isCurrentSavedModel={isCurrentSavedModel} projectName="Mesh proof" selectedIds={ids} onClose={() => undefined} />
  </MutinyThemeProvider>
}

async function prepare() {
  fireEvent.click(screen.getByRole('button', { name: 'Prepare export preview' }))
  return within(await screen.findByRole('region', { name: 'Prepared 3D export' }))
}

function artifact(): ExportedArtifact {
  const call = jest.mocked(exportTo).mock.results.at(-1)
  if (call?.type !== 'return') throw new Error('No artifact was prepared')
  return call.value
}

function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = reject
    reader.readAsArrayBuffer(blob)
  })
}

function chooseOption(testId: string, option: RegExp) {
  fireEvent.keyDown(screen.getByTestId(testId), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' })
}

it.each(['light', 'dark'] as const)('downloads the exact reviewed GLB bytes once in %s', async (theme) => {
  const model = fixture()
  const before = JSON.stringify(model)
  const missing = Array.from({ length: 10 }, (_, i) => `missing-${i}`)
  render(show(model, ['wall-a', ...missing], theme))
  const dialog = screen.getByRole('dialog')
  expect(dialog.closest('[data-mutiny-scheme]')).toHaveAttribute('data-mutiny-scheme', theme)
  const review = await prepare()
  const prepared = artifact()
  const expected = new Uint8Array(prepared.bytes)
  expect(review.getByText('Selected elements (11) · saved model revision 12')).toBeInTheDocument()
  expect(review.getByText(/m, Y-up, right handed.*Model coordinates.*\(0, 0, 0\) mm/)).toBeInTheDocument()
  expect(review.getByText('Included 1 object')).toBeInTheDocument()
  expect(review.getByText('wall-a')).toBeInTheDocument()
  expect(review.queryByText('wall-b')).not.toBeInTheDocument()
  expect(review.getByText(/Not found in this model \(10\)/)).toBeInTheDocument()
  expect(review.getByText('Showing 8 of 10 IDs.')).toBeInTheDocument()
  expect(review.getByText(`File digest ${prepared.row.digest}`)).toBeInTheDocument()
  expect(exportTo).toHaveBeenCalledTimes(1)
  expect(createUrl).not.toHaveBeenCalled()
  const download = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('Mesh-proof-11-selected.glb')
    expect(this.href).toBe('blob:prepared-mesh')
  })
  // The download is a snapshot, not another call or a later read of a mutable writer buffer.
  prepared.bytes[0] = 0
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and download GLB' }))
  expect(exportTo).toHaveBeenCalledTimes(1)
  expect(createUrl).toHaveBeenCalledTimes(1)
  expect(download).toHaveBeenCalledTimes(1)
  const blob = createUrl.mock.calls[0]![0]
  expect(blob.type).toBe('model/gltf-binary')
  const bytes = await blobBytes(blob)
  expect(bytes).toEqual(expected)
  expect('sha384:' + createHash('sha384').update(bytes).digest('hex')).toBe(prepared.row.digest)
  const view = new DataView(bytes.buffer)
  const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))))
  expect(gltf.nodes.map((node: { extras: { mutinybimId: string } }) => node.extras.mutinybimId)).toEqual(['wall-a'])
  expect(JSON.stringify(model)).toBe(before)
  expect(screen.queryByRole('button', { name: 'Confirm and download GLB' })).not.toBeInTheDocument()
})

it.each([
  { choice: /Wavefront OBJ/, format: 'OBJ', mediaType: 'model/obj' },
  { choice: /Binary STL/, format: 'STL', mediaType: 'model/stl' },
])('downloads the exact reviewed $format bytes without running the writer again', async ({ choice, format, mediaType }) => {
  render(show(fixture(), ['wall-a']))
  chooseOption('export-3d-format', choice)
  const review = await prepare()
  const prepared = artifact()
  const expected = new Uint8Array(prepared.bytes)
  expect(review.getByText(`File digest ${prepared.row.digest}`)).toBeVisible()
  expect(review.getByText('wall-a')).toBeVisible()
  expect(expected.byteLength).toBeGreaterThan(0)
  expect(createUrl).not.toHaveBeenCalled()

  const download = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe(`wall-a.${format.toLowerCase()}`)
  })
  // Change the returned writer buffer after review. Confirmation must use its copy.
  prepared.bytes[0] = prepared.bytes[0]! ^ 0xff
  fireEvent.click(screen.getByRole('button', { name: `Confirm and download ${format}` }))
  expect(exportTo).toHaveBeenCalledTimes(1)
  expect(download).toHaveBeenCalledTimes(1)
  expect(createUrl).toHaveBeenCalledTimes(1)
  const blob = createUrl.mock.calls[0]![0]
  expect(blob.type).toBe(mediaType)
  const bytes = await blobBytes(blob)
  expect(bytes).toEqual(expected)
  expect('sha384:' + createHash('sha384').update(bytes).digest('hex')).toBe(prepared.row.digest)
  const view = new DataView(bytes.buffer)
  const x = format === 'OBJ' ? new TextDecoder().decode(bytes).split('\n').filter((line) => line.startsWith('v ')).map((line) => Number(line.split(/ +/)[1])) : []
  if (format === 'STL') {
    const triangles = view.getUint32(80, true)
    expect(triangles).toBe(prepared.row.counts.triangles)
    for (let at = 84; at < view.byteLength; at += 50) {
      for (let vertex = 0; vertex < 3; vertex++) x.push(view.getFloat32(at + 12 + vertex * 12, true))
    }
  } else expect(new TextDecoder().decode(bytes)).not.toContain('wall-b')
  expect(Math.max(...x) - Math.min(...x)).toBeCloseTo(6000 / 25.4, 3)
  expect(screen.queryByRole('button', { name: /Confirm and download/ })).not.toBeInTheDocument()
})


it('drops a prepared file when selection, model revision, working snapshot, or centering changes', async () => {
  const model = fixture()
  const { rerender } = render(show(model, ['wall-a']))
  let review = await prepare()
  expect(review.getByText(/Recentered.*\(4000, 2000, 0\) mm/)).toBeInTheDocument()
  function noDownload() {
    expect(screen.queryByRole('button', { name: /Confirm and download/ })).not.toBeInTheDocument()
    expect(createUrl).not.toHaveBeenCalled()
  }
  rerender(show(model, ['wall-b']))
  noDownload()
  expect(screen.getByText('The model or selection changed. Prepare another export preview.')).toBeInTheDocument()
  review = await prepare()
  expect(review.getByText('wall-b')).toBeInTheDocument()
  const next = { ...model, revision: asRevision(13) }
  rerender(show(next, ['wall-b']))
  noDownload()
  await prepare()
  const edited = { ...next, elements: { ...next.elements } }
  rerender(show(edited, ['wall-b']))
  noDownload()
  await prepare()
  fireEvent.click(screen.getByRole('checkbox', { name: /Center at origin/ }))
  noDownload()
  rerender(show(edited, []))
  expect(screen.getByText(/selection is now empty/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Prepare export preview' })).toBeDisabled()
  expect(exportTo).toHaveBeenCalledTimes(4)
})

it('expires settings and uses the exact level scope and effective OBJ coordinates after preparing again', async () => {
  render(show(fixture(), ['wall-a']))
  await prepare()
  chooseOption('export-3d-format', /Wavefront OBJ/)
  expect(screen.queryByRole('region', { name: 'Prepared 3D export' })).not.toBeInTheDocument()
  await prepare()
  chooseOption('export-3d-unit', /Feet/)
  expect(screen.queryByRole('button', { name: /Confirm and download/ })).not.toBeInTheDocument()
  await prepare()
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Up axis' }), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: /Z-up/ }), { key: 'Enter' })
  expect(screen.queryByRole('button', { name: /Confirm and download/ })).not.toBeInTheDocument()
  chooseOption('export-3d-scope', /Level: Upstairs/)
  const review = await prepare()
  expect(review.getByText('Level: Upstairs (L2) · saved model revision 12')).toBeInTheDocument()
  expect(review.getByText(/ft, Z-up, right handed.*Preserved/)).toBeInTheDocument()
  expect(review.getByText('wall-b')).toBeInTheDocument()
  expect(artifact().row.scope).toEqual({ kind: 'level', levelId: 'L2' })
  expect(createUrl).not.toHaveBeenCalled()
})

it('keeps the actual empty-scope exclusions visible without offering a download', async () => {
  render(show(fixture(), ['not-present']))
  const review = await prepare()
  expect(screen.getByText(/No 3D geometry matched/)).toBeInTheDocument()
  expect(review.getByText('Included 0 objects')).toBeInTheDocument()
  expect(review.getByText('not-present')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Confirm and download/ })).not.toBeInTheDocument()
  expect(createUrl).not.toHaveBeenCalled()
})

it('discards an in-flight preparation before it can call the writer if the inputs change', async () => {
  let finish!: () => void
  jest.mocked(initPartGeometry).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  const model = fixture()
  const { rerender } = render(show(model, ['wall-a']))
  fireEvent.click(screen.getByRole('button', { name: 'Prepare export preview' }))
  expect(screen.getByRole('button', { name: 'Preparing file…' })).toBeDisabled()
  rerender(show(model, ['wall-b']))
  await act(async () => { finish() })
  expect(exportTo).not.toHaveBeenCalled()
  expect(createUrl).not.toHaveBeenCalled()
  expect((await prepare()).getByText('wall-b')).toBeInTheDocument()
  expect(exportTo).toHaveBeenCalledTimes(1)
})

it('selects only the live exact model binding and refuses partial or unavailable saved snapshots', () => {
  const saved = fixture()
  let contact = true
  let interest: Interest | undefined
  let confirmed = saved
  const channel = { scheduleReady: () => contact, currentInterest: () => interest, confirmedModel: () => confirmed }
  expect(confirmedExportSource(channel, saved.modelId, saved.modelId)).toBe(saved)
  expect(confirmedExportSource(channel, saved.modelId, 'other-view')).toBeNull()
  expect(confirmedExportSource(channel, null, saved.modelId)).toBeNull()
  interest = { areas: [{ level: 'Ground' }] }
  expect(confirmedExportSource(channel, saved.modelId, saved.modelId)).toBeNull()
  interest = undefined
  confirmed = { ...saved, modelId: 'old-branch' }
  expect(confirmedExportSource(channel, saved.modelId, saved.modelId)).toBeNull()
  confirmed = saved
  contact = false
  expect(confirmedExportSource(channel, saved.modelId, saved.modelId)).toBeNull()
})

function nativeRequest(working: ModelState, readSaved: (id: string | null) => ModelState | null, referenceIds: readonly string[]) {
  return <MutinyThemeProvider colorScheme="dark"><DrawingSetRequests
    request={{ kind: 'export_3d' }} onDone={() => undefined} onRequest={() => undefined}
    projectId="sample" projectName="Saved example" modelId={working.modelId} model={working} sheets={[]}
    selectedIds={['wall-a', 'working-wall', 'cad-linked']}
    readSavedExportModel={readSaved} meshReferenceIds={referenceIds}
    save={{ pending: 1, waitForSaved: async () => false }} canEdit blockedReason="" submit={() => null}
  /></MutinyThemeProvider>
}

it('opens export from the real drawing request against saved geometry, disclosing linked refs and excluding predicted objects', async () => {
  const initial = fixture()
  const underlay = executeCommand(initial, { type: 'place_underlay', underlayId: 'cad-linked', levelId: 'L1',
    source: { format: 'dxf', provider: 'local', ref: 'synthetic-drawing', name: 'Synthetic overlay' } })
  if (!underlay.ok) throw new Error(underlay.error.message)
  const saved = underlay.model
  const addition = withUpgradePolicy(() => true, () => executeCommand(saved, { type: 'create_element', elementId: 'working-wall', levelId: 'L1', kind: 'wall',
    placement: { kind: 'line', start: { x: 10000, y: 2000 }, end: { x: 15000, y: 2000 } }, size: { thicknessMm: 200, heightMm: 3000 } }))
  if (!addition.ok) throw new Error(addition.error.message)
  const shift = executeCommand(addition.model, { type: 'move_elements', ids: ['wall-a'], delta: { x: 2000, y: 0 } })
  if (!shift.ok) throw new Error(shift.error.message)
  let current = saved
  const readSaved = (id: string | null) => id === current.modelId ? current : null
  const { rerender } = render(nativeRequest(shift.model, readSaved, ['ifc-link', 'ifc-link']))
  await screen.findByText(/Working edits and previews are not included/)
  let review = await prepare()
  const prepared = artifact()
  expect(jest.mocked(exportTo).mock.calls[0]?.[1].model).toBe(saved)
  expect(review.getByText('Selected elements (3) · saved model revision 12')).toBeVisible()
  expect(review.getByText(saved.modelId)).toBeVisible()
  expect(review.getByText('Linked IFC references not written: 1')).toBeVisible()
  expect(review.getByText('Drawing underlays not written: 1')).toBeVisible()
  expect(review.getByText('working-wall')).toBeVisible()
  expect(review.getByText('cad-linked')).toBeVisible()
  expect(prepared.row.meshManifest?.included.ids).toEqual(['wall-a'])
  const bytes = prepared.bytes
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))))
  expect(json.nodes.map((node: { extras: { mutinybimId: string } }) => node.extras.mutinybimId)).toEqual(['wall-a'])
  const pos = json.accessors[json.meshes[0].primitives[0].attributes.POSITION]
  expect(pos.min[0]).toBeCloseTo(1, 6)
  expect(pos.max[0]).toBeCloseTo(7, 6)
  rerender(nativeRequest(shift.model, readSaved, ['other-ifc-link']))
  expect(screen.queryByRole('button', { name: /Confirm and download/ })).not.toBeInTheDocument()
  review = await prepare()
  expect(review.getByText('Linked IFC references not written: 1')).toBeVisible()

  // The confirmed source has switched without giving React a chance to rerender.
  current = { ...saved, revision: asRevision(saved.revision + 1) }
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and download GLB' }))
  expect(createUrl).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: /Confirm and download/ })).not.toBeInTheDocument()
})

it('offers no prepare action when the complete saved source is unavailable', async () => {
  render(nativeRequest(fixture(), () => null, []))
  expect(screen.getByText(/A complete saved model is not available/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Prepare export preview' })).not.toBeInTheDocument()
  expect(exportTo).not.toHaveBeenCalled()
})

it('refuses to write once the confirmed source disappears during asynchronous setup', async () => {
  let live = true
  let finish!: () => void
  jest.mocked(initPartGeometry).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  render(show(fixture(), ['wall-a'], 'light', () => live))
  fireEvent.click(screen.getByRole('button', { name: 'Prepare export preview' }))
  live = false
  await act(async () => { finish() })
  expect(exportTo).not.toHaveBeenCalled()
  expect(createUrl).not.toHaveBeenCalled()
  expect(screen.getByText(/Prepare another export preview/)).toBeVisible()
})

it('prepares native USDZ at the selected table scale, and downloads the reviewed bytes', async () => {
  render(show(fixture(), ['wall-a']))
  chooseOption('export-3d-format', /USDZ/)
  chooseOption('export-3d-usdz-scale', /1:20/)
  const review = await prepare()
  const prepared = artifact()
  expect(prepared.row.meshManifest).toMatchObject({ centered: true, unit: 'm', upAxis: 'y', scaleDenominator: 20 })
  expect(review.getByText('1:20')).toBeVisible()
  expect(review.getByText('wall-a')).toBeVisible()
  expect(prepared.row.mediaType).toBe('model/vnd.usdz+zip')
  const expected = new Uint8Array(prepared.bytes)
  const download = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and download USDZ' }))
    expect(exportTo).toHaveBeenCalledTimes(1)
    expect(download).toHaveBeenCalledTimes(1)
    const blob = createUrl.mock.calls[0]![0]
    expect(blob.type).toBe('model/vnd.usdz+zip')
    expect(await blobBytes(blob)).toEqual(expected)
  } finally {
    download.mockRestore()
  }
})

it('shows every USDZ writer note before the existing confirm/download action', async () => {
  // Real native artifact and omission/labels notes. Inject the exact two existing
  // writer note strings at the presentation boundary, not fake phone measurements.
  const native = jest.requireActual<typeof import('@permitzip/bim-kernel/formats')>('@permitzip/bim-kernel/formats')
  const translucent = 'Translucency is represented by material opacity, not physical glass refraction.'
  const size = 'This file exceeds the size of the initial approximately 2.7 MB phone trial. Device capacity is not established; use a smaller selection if it cannot open. No geometry was silently thinned.'
  jest.mocked(exportTo).mockImplementationOnce((target, input) => {
    const written = native.exportTo(target, input)
    expect(written.row.warnings.join(' ')).toMatch(/Element "missing-wall" was not found/)
    expect(written.row.warnings.join(' ')).toMatch(/display labels may include marks/)
    return { ...written, row: { ...written.row, warnings: [...written.row.warnings, translucent, size] } }
  })
  render(show(fixture(), ['wall-a', 'missing-wall']))
  chooseOption('export-3d-format', /USDZ/)
  const review = await prepare()
  expect(review.getByText(/Element "missing-wall" was not found/)).toBeVisible()
  expect(review.getByText(/display labels may include marks/)).toBeVisible()
  expect(review.getByText(translucent)).toBeVisible()
  const finalNote = review.getByText(size)
  expect(finalNote).toBeVisible()
  const download = screen.getByRole('button', { name: 'Confirm and download USDZ' })
  expect(finalNote.compareDocumentPosition(download) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(createUrl).not.toHaveBeenCalled()
})

describe('writer notes', () => {
  // The saved wall, and ids that are gone from the model. The writer gives one real note for each.
  const gone = (count: number) => Array.from({ length: count }, (_, i) => `gone-${i + 1}`)
  const said = (count: number) => gone(count).map((id) => `Element "${id}" was not found in the model.`)

  it.each([
    { choice: /glTF 2.0/, format: 'GLB', region: 'Prepared 3D export' },
    { choice: /Wavefront OBJ/, format: 'OBJ', region: 'Prepared 3D export' },
    { choice: /Binary STL/, format: 'STL', region: 'Prepared 3D export' },
    { choice: /USDZ/, format: 'USDZ', region: 'Prepared 3D export' },
    { choice: /AutoCAD Binary Drawing/, format: 'DWG', region: 'Prepared CAD export' },
    { choice: /AutoCAD Drawing Exchange/, format: 'DXF', region: 'Prepared CAD export' },
  ])('lists every $format note, so the last one can say what was left out', async ({ choice, format, region }) => {
    render(show(fixture(), ['wall-a', ...gone(6)]))
    chooseOption('export-3d-format', choice)
    fireEvent.click(screen.getByRole('button', { name: 'Prepare export preview' }))
    const review = within(await screen.findByRole('region', { name: region }))
    const { warnings } = artifact().row
    expect(warnings).toEqual(expect.arrayContaining(said(6)))
    expect(warnings.filter((note) => review.queryByText(note) === null)).toEqual([])
    // The whole list, in the writer's order, in a box a keyboard can reach to scroll.
    const list = review.getByRole('list', { name: 'Writer notes' })
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(warnings)
    expect(list).toHaveAttribute('tabindex', '0')
    expect(review.getByText(`Writer notes (${warnings.length})`)).toBeVisible()
    expect(review.queryByText(/Showing the first/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: `Confirm and download ${format}` })).toBeEnabled()
  })

  it.each([3, 0])('stays as it was with %i notes', async (count) => {
    render(show(fixture(), ['wall-a', ...gone(count)]))
    const review = await prepare()
    expect(artifact().row.warnings).toEqual(said(count))
    for (const note of said(count)) expect(review.getByText(note)).toBeVisible()
    expect(review.queryAllByText(/^Writer notes/).map((el) => el.textContent)).toEqual(count ? [`Writer notes (${count})`] : [])
    expect(review.queryByText(/Showing the first/)).not.toBeInTheDocument()
  })
})

it('shows all four G-921 file omissions including the roof plate, then exports all five parts once loaded', async () => {
  const imported = withUpgradePolicy(() => true, () => showcaseIfcMeshParts(fixture()))
  const commands = showcaseIfcMeshSheet(imported)
  const native = commands.find((c) => c.type === 'place_part' && c.partId === IFC_MESH_L_PLATE_ID)
  if (!native) throw new Error('Missing G-921 sloped plate')
  const placed = withUpgradePolicy(() => true, () => executeCommand(imported, native))
  if (!placed.ok) throw new Error(placed.error.message)
  const ids = [IFC_MESH_L_PLATE_ID, ...IFC_MESH_PART_IDS]
  const model = placed.model
  expect(ids.map((id) => {
    const part = model.elements[id]
    return part?.kind === 'part' ? part.mark : undefined
  })).toEqual(['SP-1', 'PL-1', 'PL-2', 'BL-1', 'RP-1'])
  const files = meshFileDigestsOf(model.elements).map((digest) => {
    const bytes = meshFileBodies.file(null, digest)
    if (!bytes) throw new Error('Missing G-921 mesh')
    return { digest, bytes }
  })
  expect(files).toHaveLength(3) // The two planters share one file.
  meshFileBodies.clear()
  try {
    const preview = render(show(model, ids))
    const review = await prepare()
    expect(review.getByText('Included 1 object')).toBeVisible()
    expect(review.getByText(IFC_MESH_L_PLATE_ID)).toBeVisible()
    const expected = [...IFC_MESH_PART_IDS].sort().map((id) => `${id}: the file of its shape isn't loaded here, so it is left out`)
    expect(artifact().row.warnings).toEqual(expected)
    const list = review.getByRole('list', { name: 'Writer notes' })
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(expected)
    list.focus()
    expect(list).toHaveFocus()
    expect(createUrl).not.toHaveBeenCalled()
    preview.unmount()
  } finally {
    for (const { digest, bytes } of files) expect(meshFileBodies.share(digest, bytes)).toBeNull()
  }

  render(show(model, ids))
  const restored = await prepare()
  expect(restored.getByText('Included 5 objects')).toBeVisible()
  expect(artifact().row.warnings).toEqual([])
  expect(restored.queryByRole('list', { name: 'Writer notes' })).toBeNull()
  expect(createUrl).not.toHaveBeenCalled()
  const note = commands.find((c) => c.type === 'create_text_note' && c.ownerId === IFC_MESH_SHOWCASE_SHEET)
  expect(JSON.stringify(note)).toContain('four writer notes')
})
