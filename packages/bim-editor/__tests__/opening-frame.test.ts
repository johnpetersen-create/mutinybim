import * as kernel from '@permitzip/bim-kernel'
import { createLocalShellHost } from '../src/host/local-shell'
import { ModelSession } from '../src/editor/model-session'

function opening(linked = false) {
  const viewer = {
    frame: jest.fn(),
    sceneBox: jest.fn().mockResolvedValue('whole scene'),
    workBox: jest.fn().mockResolvedValue('work and surroundings'),
    setAuthored: jest.fn(),
    setDisplayContext: jest.fn(),
    setCategoryView: jest.fn(),
  }
  const display = { phaseFilterId: 'pf-complete' }
  const session: ModelSession = Object.assign(Object.create(ModelSession.prototype), {
    viewer,
    referenceInfo: new Map(linked ? [['ref', {}]] : []),
    displayContext: display,
    categoryView: null,
    accepted: {},
    view: {},
  })
  return { session, viewer, display }
}

it('keeps the host decoder paths when retrying the 3D viewer', () => {
  const paths = { dracoDecoderPath: '/draco/', ktx2TranscoderPath: '/basis/' }
  const shell = createLocalShellHost({ visualAssetDecoderConfig: paths })
  const container = document.createElement('div')
  const session = new ModelSession(
    container, { id: 'eng', name: 'Engineer', kind: 'human' },
    {} as ConstructorParameters<typeof ModelSession>[2], async () => null,
    undefined, undefined, shell.visualAssetDecoderConfig,
  )
  const { viewer } = opening()
  const ModelViewer3D = jest.fn(() => viewer)
  Object.assign(session, { viewerModule: { ModelViewer3D }, redraw: jest.fn(), frameWork: jest.fn() })
  expect(session.retry3d()).toBe(viewer)
  expect(ModelViewer3D).toHaveBeenCalledWith(container, expect.objectContaining({ visualAssetDecoderConfig: paths }))
})

it('opens standalone work at Fit without scanning for linked surroundings or animating over a restored camera', async () => {
  const { session, viewer } = opening()
  expect(await session.frameWork()).toBe(true)
  expect(viewer.workBox).not.toHaveBeenCalled()
  expect(viewer.frame).toHaveBeenCalledWith('whole scene', false)
})

it('keeps the work and its surroundings in frame on a linked site', async () => {
  const { session, viewer } = opening(true)
  expect(await session.frameWork()).toBe(true)
  expect(viewer.sceneBox).not.toHaveBeenCalled()
  expect(viewer.frame).toHaveBeenCalledWith('work and surroundings', false)
})

it.each([false, true])('does not fit a plan opened while 3D bounds were pending (linked: %s)', async (linked) => {
  const { session, viewer } = opening(linked)
  let in3d = true
  const pending = session.frameWork(() => in3d)
  expect(linked ? viewer.workBox : viewer.sceneBox).toHaveBeenCalledTimes(1)
  in3d = false
  expect(await pending).toBe(false)
  expect(viewer.frame).not.toHaveBeenCalled()
})

it.each(['disposed', 'replaced'])('drops a pending fit when its viewer is %s', async (reason) => {
  const { session, viewer } = opening()
  const replacement = opening().viewer
  const pending = session.frameWork()
  Object.assign(session, reason === 'disposed' ? { disposed: true } : { viewer: replacement })
  expect(await pending).toBe(false)
  expect(viewer.frame).not.toHaveBeenCalled()
  expect(replacement.frame).not.toHaveBeenCalled()
})

it('reuses the initial display but redraws for a changed phase, category view, or return to the free model', () => {
  const { session, viewer, display } = opening()
  session.setDisplayContext(display)
  session.setCategoryView(null)
  expect(viewer.setAuthored).not.toHaveBeenCalled()
  session.setDisplayContext({ phaseFilterId: 'another' })
  session.setCategoryView({ props: { hiddenElementIds: ['wall'] } })
  session.setCategoryView(null)
  expect(viewer.setAuthored).toHaveBeenCalledTimes(3)
})

const mockViewer = jest.fn()
jest.mock('@permitzip/bim-viewer-3d', () => ({ ModelViewer3D: function (...given: unknown[]) { return mockViewer(...given) } }))

async function openCanvas(live = true, linked = false) {
  const viewer = { ...opening().viewer, setPaused: jest.fn(), dispose: jest.fn() }
  mockViewer.mockReturnValue(viewer)
  const session = new ModelSession(
    document.createElement('div'), { id: 'eng', name: 'Engineer', kind: 'human' },
    { onPhase: jest.fn(), onModel: jest.fn(), onPresence: jest.fn(), onStatus: jest.fn(), onProblem: jest.fn() } as unknown as ConstructorParameters<typeof ModelSession>[2],
    async () => null,
  )
  // Control the arrival of the first snapshot without opening a real socket.
  const connect = jest.fn()
  Object.assign(session, { connect, loadPartGeometry: jest.fn() })
  const authority = live ? { modelId: 'sample', url: 'ws://localhost' } : null
  const ref = { id: 'ref', label: 'Existing', discipline: 'architecture' as const, bytes: 12, url: '/existing', ifcPlacement: null }
  await session.open({ authority, references: linked ? [ref] : [], deferReferences: linked })
  expect(session.viewer).toBe(viewer)
  expect(connect).toHaveBeenCalledTimes(live ? 1 : 0)
  const receive = (model: { modelId?: string; elements: kernel.ModelState['elements'] } = { elements: {} }) => {
    Object.assign(session, { accepted: model, view: model })
    Reflect.get(session, 'redraw').call(session)
  }
  return { session, viewer, receive }
}

it('holds the empty live canvas until the first plan or 3D model has been drawn', async () => {
  const { viewer, receive } = await openCanvas()
  expect(viewer.setPaused).toHaveBeenCalledWith(true)
  receive()
  expect(viewer.setAuthored.mock.invocationCallOrder[0]).toBeLessThan(viewer.setPaused.mock.invocationCallOrder[1] ?? 0)
  expect(viewer.setPaused.mock.calls).toEqual([[true], [false]])
  receive()
  expect(viewer.setPaused).toHaveBeenCalledTimes(2)
})

it.each([[false, false], [false, true], [true, true]])('does not hold a reference or standalone canvas (live %s, linked %s)', async (live, linked) => {
  const { viewer } = await openCanvas(live, linked)
  expect(viewer.setPaused).not.toHaveBeenCalled()
})

it('keeps a retry paused under a sheet and draws when the person returns to the model', async () => {
  const { session, receive } = await openCanvas()
  const retry = { ...opening().viewer, setPaused: jest.fn() }
  session.viewer = null
  mockViewer.mockReturnValue(retry)
  expect(session.retry3d()).toBe(retry)
  expect(retry.setPaused).toHaveBeenCalledWith(true)
  session.setCanvasCovered(true)
  session.set2dDrawingActive(true)
  receive()
  expect(retry.setPaused).not.toHaveBeenCalledWith(false)
  expect(retry.setAuthored).not.toHaveBeenCalled()
  session.setCanvasCovered(false)
  session.set2dDrawingActive(false)
  expect(retry.setPaused).toHaveBeenLastCalledWith(false)
  expect(retry.setAuthored).toHaveBeenCalledTimes(1)
})

it('keeps the starting pause through a branch switch only until the first snapshot', async () => {
  const { session, viewer, receive } = await openCanvas()
  expect(session.reconnect({ modelId: 'branch', url: 'ws://localhost' })).toBeNull()
  expect(viewer.setPaused).not.toHaveBeenCalledWith(false)
  receive()
  expect(session.reconnect({ modelId: 'main', url: 'ws://localhost' })).toBeNull()
  expect(viewer.setPaused.mock.calls).toEqual([[true], [false]])
})

it('a detailed look is kept with the model from the moment its record is there, and until it is gone', async () => {
  const { session, receive } = await openCanvas()
  const [, { visualFiles: looks }] = mockViewer.mock.lastCall as unknown as [unknown, { visualFiles: { has(digest: string): boolean; read(digest: string): Promise<Uint8Array | null> } }]
  const meshFile = jest.fn(async () => ({ ok: true, arrayBuffer: async () => Uint8Array.of(7).buffer }))
  Object.assign(session, { references: { meshFile } })
  const digest = `sha384:${'a'.repeat(96)}`, record = kernel.meshFileRecord({ digest, format: 'glb', bytes: 9, triangles: 1 })
  for (const [elements, has] of [[{}, false], [{ [record.id]: record }, true], [{}, false]] as const) {
    receive({ modelId: 'main', elements })
    expect([looks.has(digest), await looks.read(digest)]).toEqual([has, has ? Uint8Array.of(7) : null])
  }
  expect(meshFile.mock.calls).toEqual([[{ digest }]])
  session.dispose()
})

describe('imported shapes across a branch switch', () => {
  const main = 'mesh-owner'
  const branch = main + '~b1'
  const { bytes, info } = kernel.meshFileOf({
    positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]),
    indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
  })
  const record = kernel.meshFileRecord(info)
  const answer = { ok: true, arrayBuffer: async () => bytes.slice().buffer }

  async function openMesh(meshFile: () => Promise<typeof answer>) {
    const { session, receive } = await openCanvas()
    const load = jest.fn(kernel.loadMeshFiles)
    Object.assign(session, { kernel: { ...kernel, loadMeshFiles: load }, references: { meshFile } })
    const show = (modelId: string) => {
      expect(session.reconnect({ modelId, url: 'ws://localhost' })).toBeNull()
      receive({ modelId, elements: { [record.id]: record } })
    }
    show(main)
    return { session, show, load }
  }

  it('keeps the loaded mesh until the sole session closes, including a round trip to a branch', async () => {
    const fetchMesh = jest.fn(async () => answer)
    const { session, show, load } = await openMesh(fetchMesh)
    try {
      await load.mock.results[0]?.value
      const mesh = kernel.meshFileBodies.exactMesh(main, info.digest)
      expect(mesh).not.toBeNull()
      for (const id of [branch, main]) {
        show(id)
        expect(kernel.meshFileBodies.exactMesh(id, info.digest)).toBe(mesh)
      }
      expect(fetchMesh).toHaveBeenCalledTimes(1)
    } finally {
      session.dispose()
    }
    expect(kernel.meshFileBodies.has(main, info.digest)).toBe(false)
  })

  it('retries an outstanding request on the new branch and ignores the previous answer', async () => {
    let finish!: (result: typeof answer) => void
    const pending = new Promise<typeof answer>((resolve) => { finish = resolve })
    const fetchMesh = jest.fn(async () => answer).mockReturnValueOnce(pending)
    const { session, show, load } = await openMesh(fetchMesh)
    try {
      show(branch)
      expect(fetchMesh).toHaveBeenCalledTimes(2)
      await load.mock.results[1]?.value
      const live = kernel.meshFileBodies.exactMesh(branch, info.digest)
      expect(live).not.toBeNull()
      const readLateBody = jest.fn(answer.arrayBuffer)
      finish({ ...answer, arrayBuffer: readLateBody })
      expect(await load.mock.results[0]?.value).toMatchObject({ loaded: 0, missing: [] })
      expect(readLateBody).not.toHaveBeenCalled()
      expect(kernel.meshFileBodies.exactMesh(branch, info.digest)).toBe(live)
    } finally {
      session.dispose()
    }
    expect(kernel.meshFileBodies.has(main, info.digest)).toBe(false)
  })

  it('does not read or retain an outstanding mesh after the last session closes', async () => {
    let finish!: (result: typeof answer) => void
    const pending = new Promise<typeof answer>((resolve) => { finish = resolve })
    const { session, load } = await openMesh(() => pending)
    session.dispose()
    const readLateBody = jest.fn(answer.arrayBuffer)
    finish({ ...answer, arrayBuffer: readLateBody })
    expect(await load.mock.results[0]?.value).toMatchObject({ loaded: 0, missing: [] })
    expect(readLateBody).not.toHaveBeenCalled()
    expect(kernel.meshFileBodies.has(main, info.digest)).toBe(false)
  })
})
