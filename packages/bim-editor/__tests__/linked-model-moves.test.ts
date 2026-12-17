/**
 * @jest-environment jsdom
 *
 * A linked model that is moved (Adjust position) or gets a new version while
 * the 3D view is open: the view follows without a page reload. A move alone
 * changes the loaded model's placement; a new version loads the new file.
 */
import type { EditorReferencesPort } from '@permitzip/bim-editor-host'
import { ModelSession, type ReferenceInfo, type SessionEvents } from '../src/editor/model-session'

type Placement = number[][]

/** East `e`, north `n` metres: a link placement as Adjust position saves it. */
const at = (e: number, n: number): Placement => [
  [1, 0, 0, e],
  [0, 1, 0, n],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
]

function ref(placement: Placement | null, version = 'v1'): ReferenceInfo {
  return {
    id: 'duplex',
    label: 'Duplex',
    discipline: 'architecture',
    bytes: 1024,
    url: `/api/local/linked-models/duplex/${version}.frag`,
    ifcPlacement: placement,
    parametersSource: 'duplex-source',
  }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function harness(options: { readonly holdFirstDownload?: boolean } = {}) {
  const downloads: string[] = []
  const held = deferred<void>()
  const port: EditorReferencesPort = {
    bytes: jest.fn(async ({ url }: { url: string }) => {
      downloads.push(url)
      if (options.holdFirstDownload && downloads.length === 1) await held.promise
      return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(16) }
    }) as EditorReferencesPort['bytes'],
    read: jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ available: true, model: 'duplex', elements: [{ elementId: 7, location: [1, 2, 0], level: 'Level 1', category: 'Lighting', family: 'Downlight', type: 'A' }] }),
      text: async () => '',
    })) as EditorReferencesPort['read'],
  }
  /** Where the viewer has the model: its placement, per id. */
  const placed = new Map<string, Placement | undefined>()
  const viewer = {
    hasReference: jest.fn((id: string) => placed.has(id)),
    addReference: jest.fn(async (spec: { id: string; label: string; discipline: 'architecture' | 'mep'; ifcPlacement?: Placement }) => {
      placed.set(spec.id, spec.ifcPlacement)
      return { id: spec.id, label: spec.label, discipline: spec.discipline, loadMs: 1, levels: [] }
    }),
    removeReference: jest.fn(async (id: string) => {
      placed.delete(id)
    }),
    setReferencePlacement: jest.fn(async (id: string, placement: Placement | undefined) => {
      if (!placed.has(id)) return false
      placed.set(id, placement)
      return true
    }),
    selectedReferenceId: null as string | null,
    setGroupSelection: jest.fn(),
    select: jest.fn(),
    setMarkers: jest.fn(),
  }
  const events = {
    onPhase: jest.fn(),
    onReferenceLoaded: jest.fn(),
    onReferenceRemoved: jest.fn(),
    onReferenceLoading: jest.fn(),
    onUnplaced: jest.fn(),
    onModel: jest.fn(),
    onStatus: jest.fn(),
    onSaveState: jest.fn(),
    onPresence: jest.fn(),
    onActivity: jest.fn(),
    onProblem: jest.fn(),
    onSelection: jest.fn(),
    onStats: jest.fn(),
  } satisfies SessionEvents
  const session = new ModelSession(document.createElement('div'), { id: 'p', name: 'Priya', kind: 'human' }, events, async () => null, port)
  const internal = session as unknown as {
    viewer: typeof viewer
    viewerModule: { isMat4Rows: (v: unknown) => boolean; ifcFilePointToScene: (p: Placement | null, l: readonly number[]) => [number, number, number] }
    referencesReady: boolean
    revitParametersUrl: string | null
  }
  internal.viewer = viewer
  internal.viewerModule = {
    isMat4Rows: (v) => Array.isArray(v) && v.length === 4,
    // Enough for these tests: east/north offsets, IFC → scene axes.
    ifcFilePointToScene: (p, [x = 0, y = 0, z = 0]) => [x + (p?.[0]?.[3] ?? 0), z, -(y + (p?.[1]?.[3] ?? 0))],
  }
  internal.referencesReady = true
  internal.revitParametersUrl = '/api/revit-parameters'
  return { session, viewer, events, downloads, placed, held, port }
}

/** Let the unplaced-devices read (not awaited by the sync) finish. */
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('a linked model that moves or changes version while the 3D view is open', () => {
  it('moves the loaded model in place: no new download, no unlink, markers follow', async () => {
    const h = harness()
    await h.session.syncReferences([ref(null)])
    await settle()
    expect(h.downloads).toHaveLength(1)
    expect(h.viewer.setMarkers).toHaveBeenLastCalledWith('duplex', [{ id: '7', position: [1, 0, -2], level: 'Level 1' }])

    await h.session.syncReferences([ref(at(20, -30))])
    expect(h.placed.get('duplex')).toEqual(at(20, -30))
    expect(h.downloads).toHaveLength(1)
    expect(h.viewer.removeReference).not.toHaveBeenCalled()
    expect(h.events.onReferenceRemoved).not.toHaveBeenCalled()
    expect(h.viewer.setMarkers).toHaveBeenLastCalledWith('duplex', [{ id: '7', position: [21, 0, 28], level: 'Level 1' }])

    // Unchanged placement: nothing to do.
    h.viewer.setReferencePlacement.mockClear()
    await h.session.syncReferences([ref(at(20, -30))])
    expect(h.viewer.setReferencePlacement).not.toHaveBeenCalled()
  })

  it('loads the new file of a new version, at its placement, without telling the page it was unlinked', async () => {
    const h = harness()
    await h.session.syncReferences([ref(null)])
    await h.session.syncReferences([ref(at(5, 5), 'v2')])
    expect(h.downloads).toEqual(['/api/local/linked-models/duplex/v1.frag', '/api/local/linked-models/duplex/v2.frag'])
    expect(h.viewer.removeReference).toHaveBeenCalledWith('duplex')
    expect(h.placed.get('duplex')).toEqual(at(5, 5))
    expect(h.events.onReferenceRemoved).not.toHaveBeenCalled()
    expect(h.events.onReferenceLoaded).toHaveBeenCalledTimes(2)
  })

  it('keeps selection on a move but clears the replaced file’s local ids and properties', async () => {
    const h = harness()
    await h.session.syncReferences([ref(null)])
    h.viewer.selectedReferenceId = 'duplex'
    await h.session.syncReferences([ref(at(2, 4))])
    expect(h.viewer.select).not.toHaveBeenCalled()
    await h.session.syncReferences([ref(null, 'v2')])
    expect(h.viewer.select).toHaveBeenCalledWith(null)
    expect(h.events.onSelection).toHaveBeenCalledWith(null)
    h.viewer.selectedReferenceId = 'other'
    await h.session.syncReferences([ref(null, 'v3')])
    expect(h.viewer.select).toHaveBeenCalledTimes(1)
  })

  it('ends at the last saved position when moved twice while its file is still loading', async () => {
    const h = harness({ holdFirstDownload: true })
    const first = h.session.syncReferences([ref(null)])
    await settle()
    void h.session.syncReferences([ref(at(1, 1))])
    void h.session.syncReferences([ref(at(20, -30))])
    h.held.resolve()
    await first
    expect(h.placed.get('duplex')).toEqual(at(20, -30))
    expect(h.downloads).toHaveLength(1)
  })

  it('ends at the last saved position after two quick moves', async () => {
    const h = harness()
    await h.session.syncReferences([ref(null)])
    const one = h.session.syncReferences([ref(at(1, 1))])
    const two = h.session.syncReferences([ref(at(20, -30))])
    await Promise.all([one, two])
    expect(h.placed.get('duplex')).toEqual(at(20, -30))
    expect(h.downloads).toHaveLength(1)
  })

  it('moves a model hidden in this view, and one moved while a 2D drawing covers the 3D view', async () => {
    const h = harness()
    await h.session.syncReferences([ref(null)])
    h.session.setVisibleReferences(new Set())
    await h.session.syncReferences([ref(at(3, 4))])
    expect(h.placed.get('duplex')).toEqual(at(3, 4))
    h.session.setVisibleReferences(null)
    h.session.set2dDrawingActive(true)
    await h.session.syncReferences([ref(at(6, 8))])
    expect(h.placed.get('duplex')).toEqual(at(6, 8))
    expect(h.downloads).toHaveLength(1)
  })

  it('finishes both queued moves of a loaded reference under a 2D drawing before resuming 3D', async () => {
    const h = harness()
    await h.session.syncReferences([ref(null)])
    h.session.set2dDrawingActive(true)
    const moving = h.session.syncReferences([ref(at(1, 1))])
    await h.session.syncReferences([ref(at(20, -30))])
    await moving
    h.session.set2dDrawingActive(false)
    await h.session.resume3dReferences()
    expect(h.placed.get('duplex')).toEqual(at(20, -30))
    expect(h.viewer.setMarkers).toHaveBeenLastCalledWith('duplex', [{ id: '7', position: [21, 0, 28], level: 'Level 1' }])
    expect(h.downloads).toHaveLength(1)
  })

  it('loads the latest version when the superseded download fails', async () => {
    const h = harness()
    jest.mocked(h.port.bytes).mockImplementationOnce(async () => {
      await h.held.promise
      throw new Error('obsolete file')
    })
    const first = h.session.syncReferences([ref(null)])
    await h.session.syncReferences([ref(at(4, 6), 'v2')])
    h.held.resolve()
    await first
    expect(h.placed.get('duplex')).toEqual(at(4, 6))
    expect(h.downloads).toEqual([ref(null, 'v2').url])
  })

  it('draws a pending marker response at the latest position of the same file', async () => {
    const h = harness()
    const read = jest.mocked(h.port.read).getMockImplementation()!
    jest.mocked(h.port.read).mockImplementationOnce(async (...args) => {
      await h.held.promise
      return read(...args)
    })
    await h.session.syncReferences([ref(null)])
    await h.session.syncReferences([ref(at(20, -30))])
    h.held.resolve()
    await settle()
    expect(h.viewer.setMarkers).toHaveBeenCalledTimes(1)
    expect(h.viewer.setMarkers).toHaveBeenCalledWith('duplex', [{ id: '7', position: [21, 0, 28], level: 'Level 1' }])
  })

  it('clears the previous marker status even when a parked reference loses its parameter source', async () => {
    const h = harness()
    await h.session.syncReferences([ref(null)])
    await settle()
    await h.session.suspend3dReferences()
    const { parametersSource: _source, ...replacement } = ref(null, 'v2')
    await h.session.syncReferences([replacement])
    expect(h.events.onUnplaced).toHaveBeenLastCalledWith('duplex', { status: 'unavailable' })
    expect(h.downloads).toHaveLength(1)
  })

  it.each(['unavailable', 'error'])('ignores a late %s marker response from a replaced version', async (status) => {
    const h = harness()
    jest.mocked(h.port.read).mockImplementationOnce(async () => {
      await h.held.promise
      if (status === 'error') throw new Error('obsolete parameters')
      return { ok: true, status: 200, json: async () => ({ available: false }), text: async () => '' }
    })
    await h.session.syncReferences([ref(null)])
    await h.session.syncReferences([ref(at(4, 6), 'v2')])
    await settle()
    h.held.resolve()
    await settle()
    expect(h.events.onUnplaced).toHaveBeenLastCalledWith('duplex', { status: 'ready', count: 1 })
  })
})
