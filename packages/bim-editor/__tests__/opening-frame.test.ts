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
