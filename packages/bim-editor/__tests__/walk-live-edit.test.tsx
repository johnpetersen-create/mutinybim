import { act, fireEvent, render, screen } from '@testing-library/react'
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  MATERIAL_ID_KEY,
  resolveElementMaterial,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { TooltipProvider } from '../src/ui/tooltip'
import { nudgeKeyAction, walkKeyAction } from '../src/editor/walk-keys'
import { useWalk } from '../src/editor/walk/use-walk'
import type { WalkEdit } from '../src/editor/walk/use-wall-pull'
import {
  beginApplyWalkLiveEdit,
  buildWalkAssistantContext,
  buildWalkChangeSuggestion,
  buildWalkMaterialEdit,
  buildWalkPartTypeEdit,
  buildWalkTransformEdit,
  createWalkLiveEditState,
  discardWalkLiveEdit,
  finishApplyWalkLiveEdit,
  formatWalkChangeSuggestionText,
  inspectWalkEditableElement,
  READ_ONLY_LIVE_EDIT_REFUSAL,
  selectWalkLiveEditElement,
  setWalkLiveEditActive,
  stageWalkLiveEdit,
  toggleWalkLiveEdit,
  WALK_SUGGESTION_MAX_CHARS,
  type WalkAssistantContext,
  type WalkChangeSuggestion,
  type WalkPartCatalogEntry,
} from '../src/editor/walk/walk-live-edit'
import { WalkShell } from '../src/editor/walk/WalkShell'

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const ARMCHAIR_DEF: PartTypeDefinition = {
  familyName: 'Lounge Seating',
  typeName: 'Armchair',
  category: 'generic',
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: 'box', center: [0, 0, 425], size: [800, 800, 850] }],
  symbol: [{ kind: 'line', from: [-400, -400], to: [400, -400], pen: 'thin' }],
  tagFields: [],
  source: { kind: 'builtin', libraryVersion: '1.0' },
}

const SOFA_DEF: PartTypeDefinition = {
  familyName: 'Lounge Seating',
  typeName: '3-Seat Sofa',
  category: 'generic',
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: 'box', center: [0, 0, 425], size: [2100, 900, 850] }],
  symbol: [{ kind: 'line', from: [-400, -400], to: [400, -400], pen: 'thin' }],
  tagFields: [],
  source: { kind: 'builtin', libraryVersion: '1.0' },
}

const ARMCHAIR_TYPE_ID = asElementId('pt-armchair')
const SOFA_TYPE_ID = asElementId('pt-sofa')
const CHAIR_ID = asElementId('chair-1')
const WALL_ID = asElementId('wall-1')

const exec = (model: ModelState, command: Command) => withUpgradePolicy(() => true, () => executeCommand(model, command))

function buildFurnishedRoomModel(): ModelState {
  let model: ModelState = {
    modelId: 'walk-live-edit-test',
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
  const setup: Command[] = [
    { type: 'create_level', levelId: asElementId('L1'), name: 'Level 1', elevationMm: 0 },
    {
      type: 'save_part_types',
      label: 'Seed lounge furniture',
      types: [
        { typeId: ARMCHAIR_TYPE_ID, definition: ARMCHAIR_DEF },
        { typeId: SOFA_TYPE_ID, definition: SOFA_DEF },
      ],
    },
    {
      type: 'create_element',
      elementId: WALL_ID,
      kind: 'wall',
      levelId: asElementId('L1'),
      placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } },
      size: { thicknessMm: 150, heightMm: 3000 },
    },
    {
      type: 'place_part',
      partId: CHAIR_ID,
      typeId: ARMCHAIR_TYPE_ID,
      levelId: asElementId('L1'),
      position: { x: 2000, y: 1500 },
      rotationDeg: 0,
      mark: 'CH-1',
    },
  ]
  for (const cmd of setup) {
    const res = exec(model, cmd)
    if (!res.ok) throw new Error(`Setup command failed: ${res.error.message}`)
    model = res.model
  }
  return model
}

const CATALOG: readonly WalkPartCatalogEntry[] = [
  { typeId: ARMCHAIR_TYPE_ID, definition: ARMCHAIR_DEF, inModel: true, categoryLabel: 'Furniture' },
  { typeId: SOFA_TYPE_ID, definition: SOFA_DEF, inModel: true, categoryLabel: 'Furniture' },
]

describe('Walk Live Edit pure state machine & kernel commands (#4512)', () => {
  it('starts OFF by default and preserves #3230 navigation key safety', () => {
    const initial = createWalkLiveEditState()
    expect(initial.active).toBe(false)
    expect(initial.selectedId).toBeNull()
    expect(initial.staged).toBeNull()

    // #3230: during Walk, arrow keys look (never nudge), and WASD moves camera (never edits)
    expect(nudgeKeyAction({ code: 'ArrowLeft', repeat: false }, { walking: true, selected: true, nudging: false })).toBe('look')
    expect(walkKeyAction({ code: 'KeyW', key: 'w', metaKey: false, ctrlKey: false, altKey: false }, true)).toBe('move')
  })

  it('refuses enabling or applying Live Edit for read-only viewers', () => {
    const initial = createWalkLiveEditState()
    const denied = setWalkLiveEditActive(initial, true, false)
    expect(denied.active).toBe(false)
    expect(denied.error).toBe(READ_ONLY_LIVE_EDIT_REFUSAL)

    const allowed = setWalkLiveEditActive(initial, true, true)
    const toggleDeniedFromOff = toggleWalkLiveEdit(initial, false)
    expect(toggleDeniedFromOff.active).toBe(false)
    expect(toggleDeniedFromOff.error).toBe(READ_ONLY_LIVE_EDIT_REFUSAL)
    const toggleDeniedFromOn = toggleWalkLiveEdit(allowed, false)
    expect(toggleDeniedFromOn.active).toBe(false)
    expect(toggleDeniedFromOn.error).toBe(READ_ONLY_LIVE_EDIT_REFUSAL)

    const selected = selectWalkLiveEditElement(allowed, CHAIR_ID)
    const model = buildFurnishedRoomModel()
    const info = inspectWalkEditableElement(model, CHAIR_ID, CATALOG, 'imperial')!
    const staged = stageWalkLiveEdit(selected, buildWalkPartTypeEdit(info, info.partType!.choices[0]!))
    const applyDenied = beginApplyWalkLiveEdit(staged, false)
    expect(applyDenied.active).toBe(false)
    expect(applyDenied.applying).toBe(false)
    expect(applyDenied.error).toBe(READ_ONLY_LIVE_EDIT_REFUSAL)
  })

  it('inspects chair & wall, previews replacement/finish/move without mutating saved model, discards cleanly, and commits via kernel executeCommand', () => {
    const saved = buildFurnishedRoomModel()
    const chairInfo = inspectWalkEditableElement(saved, CHAIR_ID, CATALOG, 'imperial')!
    expect(chairInfo.kind).toBe('part')
    expect(chairInfo.displayName).toBe('CH-1')
    expect(chairInfo.partType?.currentTypeId).toBe(ARMCHAIR_TYPE_ID)
    expect(chairInfo.partType?.choices.map((c) => c.typeId)).toEqual([SOFA_TYPE_ID, ARMCHAIR_TYPE_ID])
    expect(chairInfo.transform?.canMove).toBe(true)
    expect(chairInfo.transform?.canRotate).toBe(true)

    const sofaChoice = chairInfo.partType!.choices.find((c) => c.typeId === SOFA_TYPE_ID)!
    const replaceEdit = buildWalkPartTypeEdit(chairInfo, sofaChoice)
    const previewRes = exec(saved, replaceEdit.command)
    expect(previewRes.ok).toBe(true)
    if (!previewRes.ok) return
    // Preview produces updated model while saved model stays 100% untouched
    expect((previewRes.model.elements[CHAIR_ID] as { typeId: string }).typeId).toBe(SOFA_TYPE_ID)
    expect((saved.elements[CHAIR_ID] as { typeId: string }).typeId).toBe(ARMCHAIR_TYPE_ID)

    // Discard transitions cleanly back to unstaged
    let st = setWalkLiveEditActive(createWalkLiveEditState(), true, true)
    st = selectWalkLiveEditElement(st, CHAIR_ID)
    st = stageWalkLiveEdit(st, replaceEdit)
    expect(st.staged?.partTypeId).toBe(SOFA_TYPE_ID)
    st = discardWalkLiveEdit(st)
    expect(st.staged).toBeNull()
    expect(st.statusMessage).toContain('Saved model unchanged')

    // Wall finish change command executes cleanly against real kernel
    const wallInfo = inspectWalkEditableElement(saved, WALL_ID, CATALOG, 'metric')!
    expect(wallInfo.material?.supportsFaces).toBe(true)
    const chosenMat = wallInfo.material!.choices[0]!
    const matEdit = buildWalkMaterialEdit(wallInfo, 'overall', chosenMat)
    const wallPreview = exec(saved, matEdit.command)
    expect(wallPreview.ok).toBe(true)
    if (!wallPreview.ok) return
    expect(resolveElementMaterial(wallPreview.model, wallPreview.model.elements[WALL_ID]!)?.id).toBe(chosenMat.id)
    expect((saved.elements[WALL_ID] as { values?: Record<string, unknown> }).values?.[MATERIAL_ID_KEY]).toBeUndefined()

    // Furniture move + rotate command executes cleanly against real kernel
    const moveRotate = buildWalkTransformEdit(chairInfo, { dxMm: 300, dyMm: -150, angleDeg: 45 }, 'metric')!
    const movedRes = exec(saved, moveRotate.command)
    expect(movedRes.ok).toBe(true)
    if (!movedRes.ok) return
    const movedChair = movedRes.model.elements[CHAIR_ID] as { position: { x: number; y: number }; rotationDeg: number }
    expect(movedChair.position).toEqual({ x: 2300, y: 1350 })
    expect(movedChair.rotationDeg).toBe(45)

    // Apply lifecycle records confirmation
    st = stageWalkLiveEdit(st, replaceEdit)
    st = beginApplyWalkLiveEdit(st, true)
    expect(st.applying).toBe(true)
    st = finishApplyWalkLiveEdit(st, null)
    expect(st.applying).toBe(false)
    expect(st.staged).toBeNull()
    expect(st.lastApplied?.elementId).toBe(CHAIR_ID)

    // Locked element is flagged as locked so UI prevents accidental edits
    const lockRes = exec(saved, { type: 'lock_elements', elementIds: [WALL_ID], state: 'existing', reason: 'Existing structural wall' })
    expect(lockRes.ok).toBe(true)
    if (lockRes.ok) {
      const lockedInfo = inspectWalkEditableElement(lockRes.model, WALL_ID, CATALOG, 'imperial')!
      expect(lockedInfo.locked).toBe(true)
    }
  })

  it('buildWalkAssistantContext returns exact elementId, savedRevision, label, camera, and refuses missing/deleted/non-physical elements', () => {
    const model = buildFurnishedRoomModel()
    const rev = Number(model.revision)
    const flatPose = { x: 2.25, y: 1.65, z: -1.4, yaw: 0.5, pitch: -0.12, eyeHeight: 1.65 }

    const okRes = buildWalkAssistantContext({
      model,
      elementId: CHAIR_ID,
      camera: flatPose,
      roomLabel: 'Lounge 101',
      request: 'Swap this armchair for a 3-seat sofa',
    })
    expect(okRes.ok).toBe(true)
    if (!okRes.ok) return
    expect(okRes.context.elementId).toBe(CHAIR_ID)
    expect(okRes.context.elementKind).toBe('part')
    expect(okRes.context.elementLabel).toBe('Armchair CH-1')
    expect(okRes.context.savedRevision).toBe(rev)
    expect(okRes.context.roomLabel).toBe('Lounge 101')
    expect(okRes.context.camera).toEqual({
      position: { x: 2.25, y: 1.65, z: -1.4 },
      yaw: 0.5,
      pitch: -0.12,
      eyeHeight: 1.65,
    })
    expect(okRes.context.summary).toBe(`Selected in Walk (rev ${rev}): Armchair CH-1 (part) in Lounge 101`)
    expect(okRes.context.prompt).toContain(`rev ${rev}`)
    expect(okRes.context.prompt).toContain(CHAIR_ID)
    expect(okRes.context.prompt).toContain('Swap this armchair for a 3-seat sofa')
    expect(okRes.context.prompt).toContain('First-person Walk viewpoint')

    // Nested camera pose input is preserved identically
    const nestedRes = buildWalkAssistantContext({
      model,
      elementId: WALL_ID,
      camera: { position: { x: 1, y: 2, z: 3 }, yaw: 1.2, pitch: 0.05 },
    })
    expect(nestedRes.ok).toBe(true)
    if (nestedRes.ok) {
      expect(nestedRes.context.camera).toEqual({ position: { x: 1, y: 2, z: 3 }, yaw: 1.2, pitch: 0.05 })
    }

    // Missing element refused
    expect(buildWalkAssistantContext({ model, elementId: 'does-not-exist' })).toMatchObject({ ok: false })
    // Non-physical element (level) refused
    expect(buildWalkAssistantContext({ model, elementId: 'L1' })).toMatchObject({ ok: false })
    // Deleted element refused
    const withDeleted: ModelState = {
      ...model,
      elements: {
        ...model.elements,
        [CHAIR_ID]: { ...model.elements[CHAIR_ID]!, deleted: true } as ModelState['elements'][string],
      },
    }
    expect(buildWalkAssistantContext({ model: withDeleted, elementId: CHAIR_ID })).toMatchObject({ ok: false })
  })

  it('buildWalkChangeSuggestion validates note length, revision, and element state deterministically', () => {
    const model = buildFurnishedRoomModel()
    const rev = Number(model.revision)
    const camera = { x: 1.5, y: 1.65, z: -2.0, yaw: -0.3, pitch: 0.02, eyeHeight: 1.65 }

    // Empty / whitespace note refused
    expect(buildWalkChangeSuggestion({ model, elementId: CHAIR_ID, note: '   ' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('Enter a change note'),
    })
    // Overlong note (> 500 chars) refused
    expect(buildWalkChangeSuggestion({ model, elementId: CHAIR_ID, note: 'a'.repeat(WALK_SUGGESTION_MAX_CHARS + 1) })).toMatchObject({
      ok: false,
      error: expect.stringContaining('500'),
    })
    // Missing or deleted element refused
    expect(buildWalkChangeSuggestion({ model, elementId: 'missing-el', note: 'Replace chair' })).toMatchObject({ ok: false })
    const deletedModel: ModelState = {
      ...model,
      elements: {
        ...model.elements,
        [CHAIR_ID]: { ...model.elements[CHAIR_ID]!, deleted: true } as ModelState['elements'][string],
      },
    }
    expect(buildWalkChangeSuggestion({ model: deletedModel, elementId: CHAIR_ID, note: 'Replace chair' })).toMatchObject({ ok: false })

    // Exact 500-char boundary accepted and trimmed
    const maxNote = `  ${'x'.repeat(WALK_SUGGESTION_MAX_CHARS)}  `
    const boundary = buildWalkChangeSuggestion({ model, elementId: CHAIR_ID, note: maxNote })
    expect(boundary.ok).toBe(true)
    if (boundary.ok) expect(boundary.suggestion.note.length).toBe(WALK_SUGGESTION_MAX_CHARS)

    // Standard valid suggestion pinned to savedRevision + camera
    const okRes = buildWalkChangeSuggestion({
      model,
      elementId: CHAIR_ID,
      note: '  Please swap to walnut finish and rotate 90 deg  ',
      camera,
      authorLabel: 'Client Reviewer',
      createdAt: '2026-12-31T05:00:00.000Z',
    })
    expect(okRes.ok).toBe(true)
    if (!okRes.ok) return
    expect(okRes.suggestion).toEqual({
      elementId: CHAIR_ID,
      elementKind: 'part',
      elementLabel: 'Armchair CH-1',
      savedRevision: rev,
      note: 'Please swap to walnut finish and rotate 90 deg',
      authorLabel: 'Client Reviewer',
      camera: {
        position: { x: 1.5, y: 1.65, z: -2.0 },
        yaw: -0.3,
        pitch: 0.02,
        eyeHeight: 1.65,
      },
      createdAt: '2026-12-31T05:00:00.000Z',
    })
    const formatted = formatWalkChangeSuggestionText(okRes.suggestion)
    expect(formatted).toContain(`rev ${rev}`)
    expect(formatted).toContain(CHAIR_ID)
    expect(formatted).toContain('Client Reviewer')
    expect(formatted).toContain('Please swap to walnut finish and rotate 90 deg')
  })
})

describe('WalkShell + WalkLiveEdit end-to-end component behavior (#4512)', () => {
  function setupWalkHarness(opts: {
    readOnly?: boolean
    onAskAssistant?: jest.Mock
    onSubmitSuggestion?: jest.Mock
    withReadOnlyModel?: boolean
    colorScheme?: 'light' | 'dark'
  } = {}) {
    let saved = buildFurnishedRoomModel()
    let previewModel: ModelState | null = null
    const history: ModelState[] = []
    const changeListeners = new Set<() => void>()
    const notifyModelChange = () => { for (const fn of changeListeners) fn() }

    let navPaused = false
    let selectedHighlight: string | null = null
    const cameraPose = { x: 2.0, y: 1.65, z: -1.5, yaw: 0.4, pitch: -0.1, eyeHeight: 1.65 }
    let nextPickId: string | null = CHAIR_ID
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)

    const viewer = {
      gameWalking: () => true,
      onGameWalkChange: () => () => undefined,
      onGameFlightChange: () => () => undefined,
      walking: () => false,
      setWalk: jest.fn(),
      setGameWalk: jest.fn(),
      setGameWalkProfile: jest.fn(),
      startWalkUse: jest.fn(() => () => undefined),
      startWalkCourse: jest.fn(() => () => undefined),
      pointInWalk: jest.fn(() => true),
      walkSpeed: () => 1,
      setWalkSpeed: jest.fn(),
      onWalkSpeedChange: () => () => undefined,
      avatarChoices: () => [],
      wearAvatar: jest.fn(),
      setWalkNavigationPaused: jest.fn((p: boolean) => { navPaused = p }),
      walkNavigationPaused: () => navPaused,
      onWalkNavigationPausedChange: () => () => undefined,
      pickNativeInWalk: jest.fn(() => nextPickId),
      walkCanvasElement: () => canvas,
      setWalkSelectedElement: jest.fn((id: string | null) => { selectedHighlight = id }),
      walkCameraPose: () => ({ ...cameraPose }),
    }

    const submitMock = jest.fn((command: Command, _label: string, settled: (refused: string | null) => void): string | null => {
      const res = exec(saved, command)
      if (!res.ok) {
        settled(res.error.message)
        return null
      }
      history.push(saved)
      saved = res.model
      notifyModelChange()
      settled(null)
      return null
    })

    const previewMock = jest.fn((command: Command) => {
      const res = exec(saved, command)
      if (!res.ok) return { ok: false as const, message: res.error.message }
      previewModel = res.model
      return { ok: true as const }
    })

    const clearPreviewMock = jest.fn(() => { previewModel = null })

    const undoMock = jest.fn((): string | null => {
      const prev = history.pop()
      if (!prev) return 'Nothing to undo.'
      saved = prev
      notifyModelChange()
      return null
    })

    const edit: WalkEdit | null = opts.readOnly ? null : {
      wall: () => ({ ok: false as const, problems: ['unused'] }),
      thickness: () => null,
      onChange: (fn) => { changeListeners.add(fn); return () => { changeListeners.delete(fn) } },
      reserve: () => ({ active: () => true, release: () => undefined }),
      submit: submitMock,
      live: {
        model: () => saved,
        partCatalog: () => CATALOG,
        preview: previewMock,
        clearPreview: clearPreviewMock,
        submit: submitMock,
        undo: undoMock,
        canUndo: () => history.length > 0,
      },
    }

    const view = { id: 'v-studio', viewType: 'three_d', props: {} } as unknown as ViewElement
    const scheme = opts.colorScheme ?? 'light'
    function Page({ activeEdit }: { activeEdit: WalkEdit | null }) {
      const walk = useWalk({
        viewer: viewer as unknown as ModelViewer3D,
        me: { id: 'u1', name: opts.readOnly ? 'Viewer' : 'Architect' },
        view,
        ready: true,
        showModel: () => undefined,
        session: null,
        branch: null,
        online: true,
        denied: false,
        joinOnOpen: false,
        onJoined: () => undefined,
      })
      return (
        <MutinyThemeProvider initialColorScheme={scheme} initialSystemScheme={scheme}>
          <TooltipProvider>
            <WalkShell
              walk={walk}
              shown
              units="imperial"
              edit={activeEdit}
              readOnlyModel={opts.withReadOnlyModel ? () => saved : undefined}
              onAskAssistant={opts.onAskAssistant}
              onSubmitSuggestion={opts.onSubmitSuggestion}
            />
          </TooltipProvider>
        </MutinyThemeProvider>
      )
    }

    return {
      Page,
      edit,
      viewer,
      canvas,
      submitMock,
      previewMock,
      clearPreviewMock,
      undoMock,
      getSaved: () => saved,
      getPreview: () => previewModel,
      isNavPaused: () => navPaused,
      getHighlight: () => selectedHighlight,
      setNextPick: (id: string | null) => { nextPickId = id },
      poseBefore: { ...cameraPose },
      cleanup: () => { canvas.remove() },
    }
  }

  it('hides Live Edit completely for read-only viewers and guests', () => {
    const h = setupWalkHarness({ readOnly: true })
    render(<h.Page activeEdit={null} />)
    expect(screen.queryByTestId('walk-live-edit-toggle')).toBeNull()
    expect(screen.queryByTestId('walk-live-edit-panel')).toBeNull()
    expect(h.isNavPaused()).toBe(false)
    h.cleanup()
  })

  it('supports full opt-in Live Edit lifecycle: default OFF → pause nav → pick chair → preview move → discard (unchanged) → preview → apply → undo → resume Walk with preserved camera pose', () => {
    const h = setupWalkHarness()
    render(<h.Page activeEdit={h.edit} />)

    // 1. Default OFF in Walk
    const toggle = screen.getByTestId('walk-live-edit-toggle')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByTestId('walk-live-edit-panel')).toBeNull()
    expect(h.isNavPaused()).toBe(false)
    expect(screen.getByTestId('walk-aim')).toBeInTheDocument()

    // 2. Opt-in: toggle Live Edit ON → pauses navigation, hides center crosshair, preserves camera pose
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(h.isNavPaused()).toBe(true)
    expect(screen.queryByTestId('walk-aim')).toBeNull()
    expect(h.viewer.walkCameraPose()).toEqual(h.poseBefore)

    // 3. Intentionally click visible chair in 3D room
    act(() => { h.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, clientX: 400, clientY: 300 })) })
    expect(h.getHighlight()).toBe(CHAIR_ID)
    expect(screen.getByTestId('walk-live-edit-identity')).toHaveTextContent('CH-1')
    expect(screen.getByTestId('walk-live-edit-identity')).toHaveTextContent(CHAIR_ID)

    // 4. Stage preview move (+X) → preview updates WITHOUT mutating saved model
    const origPos = (h.getSaved().elements[CHAIR_ID] as { position: { x: number; y: number } }).position
    fireEvent.click(screen.getByTestId('walk-live-edit-move-xp'))
    expect(h.previewMock).toHaveBeenCalledTimes(1)
    expect(h.getPreview()).not.toBeNull()
    expect((h.getSaved().elements[CHAIR_ID] as { position: { x: number; y: number } }).position).toEqual(origPos)
    expect(screen.getByTestId('walk-live-edit-preview-box')).toBeInTheDocument()

    // 5. Explicit Discard → clears preview, saved model remains 100% unchanged
    fireEvent.click(screen.getByTestId('walk-live-edit-discard'))
    expect(h.clearPreviewMock).toHaveBeenCalled()
    expect(h.getPreview()).toBeNull()
    expect((h.getSaved().elements[CHAIR_ID] as { position: { x: number; y: number } }).position).toEqual(origPos)
    expect(h.submitMock).not.toHaveBeenCalled()

    // 6. Stage preview again & click Apply → commits via existing submit transaction
    fireEvent.click(screen.getByTestId('walk-live-edit-move-xp'))
    fireEvent.click(screen.getByTestId('walk-live-edit-apply'))
    expect(h.submitMock).toHaveBeenCalledTimes(1)
    const movedPos = (h.getSaved().elements[CHAIR_ID] as { position: { x: number; y: number } }).position
    expect(movedPos.x).toBeGreaterThan(origPos.x)
    expect(h.viewer.walkCameraPose()).toEqual(h.poseBefore)

    // 7. Undo reverts cleanly via existing undo stack while camera stays in room
    fireEvent.click(screen.getByTestId('walk-live-edit-undo'))
    expect(h.undoMock).toHaveBeenCalledTimes(1)
    expect((h.getSaved().elements[CHAIR_ID] as { position: { x: number; y: number } }).position).toEqual(origPos)
    expect(screen.queryByTestId('walk-live-edit-error')).toBeNull()
    expect(screen.getByTestId('walk-live-edit-message')).toHaveTextContent('Undid last change.')
    expect(h.viewer.walkCameraPose()).toEqual(h.poseBefore)

    // 8. Escape exits Live Edit back into Walk (does NOT exit Walk!), then second Escape exits Walk
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(h.isNavPaused()).toBe(false)
    expect(h.viewer.setGameWalk).not.toHaveBeenCalledWith(false)
    expect(h.viewer.walkCameraPose()).toEqual(h.poseBefore)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(h.viewer.setGameWalk).toHaveBeenLastCalledWith(false)
    h.cleanup()
  })

  it.each(['light', 'dark'] as const)(
    'attaches selection + saved revision + viewpoint to assistant in %s theme without direct writes or leaving Walk',
    async (colorScheme) => {
      const onAskAssistant = jest.fn((ctx: WalkAssistantContext) => ({
        ok: true,
        message: `Attached ${ctx.elementLabel} (rev ${ctx.savedRevision}) to assistant.`,
      }))
      const h = setupWalkHarness({ onAskAssistant, colorScheme })
      render(<h.Page activeEdit={h.edit} />)

      const savedBefore = h.getSaved()
      fireEvent.click(screen.getByTestId('walk-live-edit-toggle'))
      act(() => {
        h.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, clientX: 400, clientY: 300 }))
      })

      expect(screen.getByTestId('walk-live-edit-revision')).toHaveTextContent(`Rev ${savedBefore.revision}`)
      expect(screen.getByTestId('walk-live-edit-assistant-section')).toBeInTheDocument()

      fireEvent.change(screen.getByTestId('walk-live-edit-assistant-input'), {
        target: { value: 'Change chair fabric to oak and rotate 30 degrees' },
      })
      fireEvent.click(screen.getByTestId('walk-live-edit-ask-assistant'))

      const statusEl = await screen.findByTestId('walk-live-edit-assistant-status')
      expect(onAskAssistant).toHaveBeenCalledTimes(1)
      const sent = onAskAssistant.mock.calls[0]![0] as WalkAssistantContext
      expect(sent.elementId).toBe(CHAIR_ID)
      expect(sent.elementKind).toBe('part')
      expect(sent.savedRevision).toBe(Number(savedBefore.revision))
      expect(sent.camera).toEqual({
        position: { x: h.poseBefore.x, y: h.poseBefore.y, z: h.poseBefore.z },
        yaw: h.poseBefore.yaw,
        pitch: h.poseBefore.pitch,
        eyeHeight: h.poseBefore.eyeHeight,
      })
      expect(sent.prompt).toContain('Change chair fabric to oak and rotate 30 degrees')
      expect(statusEl).toHaveTextContent(`rev ${savedBefore.revision}`)

      // Zero direct model writes, zero preview mutations, camera pose preserved, Walk not exited
      expect(h.submitMock).not.toHaveBeenCalled()
      expect(h.previewMock).not.toHaveBeenCalled()
      expect(h.getSaved()).toBe(savedBefore)
      expect(h.viewer.walkCameraPose()).toEqual(h.poseBefore)
      expect(h.viewer.setGameWalk).not.toHaveBeenCalledWith(false)
      h.cleanup()
    },
  )

  it.each(['light', 'dark'] as const)(
    'lets read-only viewers submit a revision-linked change suggestion in %s theme without Live Edit or write controls',
    async (colorScheme) => {
      const onSubmitSuggestion = jest.fn((suggestion: WalkChangeSuggestion) => ({
        ok: true,
        message: `Queued suggestion for editor review (rev ${suggestion.savedRevision}).`,
      }))
      const h = setupWalkHarness({
        readOnly: true,
        withReadOnlyModel: true,
        onSubmitSuggestion,
        colorScheme,
      })
      render(<h.Page activeEdit={null} />)

      const savedBefore = h.getSaved()

      // Strictly NO Live Edit controls for read-only viewers
      expect(screen.queryByTestId('walk-live-edit-toggle')).toBeNull()
      expect(screen.queryByTestId('walk-live-edit-panel')).toBeNull()
      expect(screen.queryByTestId('walk-live-edit-apply')).toBeNull()
      expect(screen.queryByTestId('walk-live-edit-material')).toBeNull()
      expect(screen.queryByTestId('walk-live-edit-move-xp')).toBeNull()

      // Default OFF: navigation stays active and #3230 safety holds
      const suggestToggle = screen.getByTestId('walk-suggest-toggle')
      expect(suggestToggle).toHaveAttribute('aria-pressed', 'false')
      expect(h.isNavPaused()).toBe(false)

      // Open read-only Suggest change overlay
      fireEvent.click(suggestToggle)
      expect(suggestToggle).toHaveAttribute('aria-pressed', 'true')
      expect(h.isNavPaused()).toBe(true)
      expect(screen.getByTestId('walk-suggest-readonly-badge')).toHaveTextContent(
        `Read-only · Suggest for editor review (rev ${savedBefore.revision})`,
      )

      // Pick visible chair on canvas
      act(() => {
        h.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, clientX: 400, clientY: 300 }))
      })
      expect(screen.getByTestId('walk-suggest-identity')).toHaveTextContent('CH-1')
      // Still zero Live Edit write controls
      expect(screen.queryByTestId('walk-live-edit-apply')).toBeNull()
      expect(screen.queryByTestId('walk-live-edit-part-type')).toBeNull()
      expect(screen.queryByTestId('walk-live-edit-material')).toBeNull()
      expect(screen.queryByTestId('walk-live-edit-move-xp')).toBeNull()

      // Empty note is refused
      fireEvent.click(screen.getByTestId('walk-suggest-submit'))
      expect(screen.getByTestId('walk-suggest-error')).toHaveTextContent('Enter a change note')
      expect(onSubmitSuggestion).not.toHaveBeenCalled()

      // Overlong note (> 500 chars) is refused
      fireEvent.change(screen.getByTestId('walk-suggest-note'), {
        target: { value: 'z'.repeat(WALK_SUGGESTION_MAX_CHARS + 1) },
      })
      fireEvent.click(screen.getByTestId('walk-suggest-submit'))
      expect(screen.getByTestId('walk-suggest-error')).toHaveTextContent('500')
      expect(onSubmitSuggestion).not.toHaveBeenCalled()

      // Valid revision-linked suggestion submits cleanly with zero model writes
      fireEvent.change(screen.getByTestId('walk-suggest-note'), {
        target: { value: 'Consider moving chair 12 inches closer to window' },
      })
      fireEvent.click(screen.getByTestId('walk-suggest-submit'))

      const suggestStatus = await screen.findByTestId('walk-suggest-status')
      expect(onSubmitSuggestion).toHaveBeenCalledTimes(1)
      const suggestion = onSubmitSuggestion.mock.calls[0]![0] as WalkChangeSuggestion
      expect(suggestion.elementId).toBe(CHAIR_ID)
      expect(suggestion.elementKind).toBe('part')
      expect(suggestion.elementLabel).toBe('Armchair CH-1')
      expect(suggestion.savedRevision).toBe(Number(savedBefore.revision))
      expect(suggestion.note).toBe('Consider moving chair 12 inches closer to window')
      expect(suggestion.authorLabel).toBe('Viewer')
      expect(suggestion.camera).toEqual({
        position: { x: h.poseBefore.x, y: h.poseBefore.y, z: h.poseBefore.z },
        yaw: h.poseBefore.yaw,
        pitch: h.poseBefore.pitch,
        eyeHeight: h.poseBefore.eyeHeight,
      })
      expect(suggestStatus).toHaveTextContent(`rev ${savedBefore.revision}`)
      expect(h.submitMock).not.toHaveBeenCalled()
      expect(h.previewMock).not.toHaveBeenCalled()
      expect(h.getSaved()).toBe(savedBefore)
      expect(h.viewer.walkCameraPose()).toEqual(h.poseBefore)

      // Escape closes read-only suggestion overlay back to Walk (never exits Walk!)
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(h.isNavPaused()).toBe(false)
      expect(h.viewer.setGameWalk).not.toHaveBeenCalledWith(false)
      expect(h.viewer.walkCameraPose()).toEqual(h.poseBefore)
      h.cleanup()
    },
  )
})
