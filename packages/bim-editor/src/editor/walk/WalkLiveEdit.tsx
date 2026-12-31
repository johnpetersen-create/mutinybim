'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Check from 'lucide-react/icons/check'
import Lock from 'lucide-react/icons/lock'
import Pencil from 'lucide-react/icons/pencil'
import Play from 'lucide-react/icons/play'
import RotateCcw from 'lucide-react/icons/rotate-ccw'
import RotateCw from 'lucide-react/icons/rotate-cw'
import Undo2 from 'lucide-react/icons/undo-2'
import X from 'lucide-react/icons/x'
import type { UnitSystem } from '@permitzip/bim-kernel'
import { Badge, Button, cn } from '@permitzip/bim-ui'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { typingInField } from '../input/typing-in-field'
import type { WalkEdit } from './use-wall-pull'
import {
  beginApplyWalkLiveEdit,
  buildWalkElementTypeEdit,
  buildWalkLayerSetEdit,
  buildWalkMaterialEdit,
  buildWalkPartTypeEdit,
  buildWalkTransformEdit,
  createWalkLiveEditState,
  discardWalkLiveEdit,
  finishApplyWalkLiveEdit,
  inspectWalkEditableElement,
  recordWalkLiveEditUndo,
  selectWalkLiveEditElement,
  setWalkLiveEditActive,
  stageWalkLiveEdit,
  type StagedWalkEdit,
  type WalkLiveEditState,
  type WalkMaterialTarget,
} from './walk-live-edit'

const DEFAULT_VALUE = '__default__'

export interface WalkLiveEditProps {
  readonly viewer: ModelViewer3D
  /** Set only when this user has write permission in Walk. Null/undefined for read-only viewers and guests. */
  readonly edit: WalkEdit | null
  readonly units: UnitSystem
  readonly active: boolean
  readonly onActiveChange: (active: boolean) => void
}

/**
 * Optional, opt-in Live Edit mode inside first-person Walk (#4512).
 *
 * - Default OFF: ordinary Walk navigation and #3230 safety remain completely unchanged.
 * - Read-only viewers (`edit === null`) never see or gain Live Edit controls.
 * - Enabling pauses Walk navigation & releases pointer lock while preserving camera pose.
 * - All edits preview without mutating the saved model, and Apply commits through
 *   the editor's existing model transaction, validation, authorization, and undo stack.
 */
export function WalkLiveEdit({ viewer, edit, units, active, onActiveChange }: WalkLiveEditProps) {
  const canLiveEdit = Boolean(edit?.live)
  const [state, setState] = useState<WalkLiveEditState>(() => createWalkLiveEditState())
  const [modelTick, setModelTick] = useState(0)
  const [materialFace, setMaterialFace] = useState<WalkMaterialTarget>('overall')

  // Subscribe to saved model updates so inspector reflects applied edits and undo immediately.
  useEffect(() => {
    if (!edit) return
    return edit.onChange(() => setModelTick((n) => n + 1))
  }, [edit])

  // If write permission is revoked while active, immediately discard preview and exit Live Edit.
  useEffect(() => {
    if (canLiveEdit) return
    edit?.live?.clearPreview()
    viewer.setWalkSelectedElement?.(null)
    viewer.setWalkNavigationPaused?.(false)
    setState(createWalkLiveEditState())
    if (active) onActiveChange(false)
  }, [canLiveEdit, edit, viewer, active, onActiveChange])

  // Keep viewer navigation pause & highlight synced with Live Edit active state.
  useEffect(() => {
    viewer.setWalkNavigationPaused?.(state.active)
    if (!state.active) {
      viewer.setWalkSelectedElement?.(null)
    }
    return () => {
      viewer.setWalkSelectedElement?.(null)
      viewer.setWalkNavigationPaused?.(false)
    }
  }, [viewer, state.active])

  // Always clear any preview when unmounting (e.g. exiting Walk).
  useEffect(() => {
    return () => {
      edit?.live?.clearPreview()
    }
  }, [edit])

  useEffect(() => {
    if (state.active !== active) onActiveChange(state.active)
  }, [state.active, active, onActiveChange])

  const handleToggle = useCallback((next: boolean) => {
    if (!next) {
      edit?.live?.clearPreview()
      viewer.setWalkSelectedElement?.(null)
    }
    setMaterialFace('overall')
    setState((prev) => setWalkLiveEditActive(prev, next, canLiveEdit))
  }, [canLiveEdit, edit, viewer])

  const handleSelectElement = useCallback((elementId: string | null) => {
    edit?.live?.clearPreview()
    viewer.setWalkSelectedElement?.(elementId)
    setMaterialFace('overall')
    setState((prev) => selectWalkLiveEditElement(prev, elementId))
  }, [edit, viewer])

  // Intentional element picking by clicking the 3D canvas while navigation is paused.
  useEffect(() => {
    if (!state.active || !canLiveEdit) return
    const canvas = viewer.walkCanvasElement?.()
    if (!canvas) return
    const onCanvasClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.defaultPrevented) return
      const picked = viewer.pickNativeInWalk?.(event.clientX, event.clientY) ?? null
      handleSelectElement(picked)
    }
    canvas.addEventListener('click', onCanvasClick)
    return () => canvas.removeEventListener('click', onCanvasClick)
  }, [state.active, canLiveEdit, viewer, handleSelectElement])

  const handleDiscard = useCallback(() => {
    edit?.live?.clearPreview()
    setState((prev) => discardWalkLiveEdit(prev))
  }, [edit])

  // Escape inside Live Edit: first discards a staged preview, next resumes Walk without exiting Walk!
  useEffect(() => {
    if (!state.active) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || typingInField(e.target)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (state.staged) {
        handleDiscard()
      } else {
        handleToggle(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [state.active, state.staged, handleDiscard, handleToggle])

  const liveModel = useMemo(() => {
    void modelTick
    return edit?.live?.model() ?? null
  }, [edit, modelTick])

  const catalog = useMemo(() => {
    void modelTick
    return edit?.live?.partCatalog() ?? []
  }, [edit, modelTick])

  const editable = useMemo(() => {
    if (!state.active || !state.selectedId || !liveModel) return null
    return inspectWalkEditableElement(liveModel, state.selectedId, catalog, units)
  }, [state.active, state.selectedId, liveModel, catalog, units])

  // Keep highlight in sync if selected element disappears from the model.
  useEffect(() => {
    if (state.active && state.selectedId && liveModel && !editable) {
      viewer.setWalkSelectedElement?.(null)
    }
  }, [state.active, state.selectedId, liveModel, editable, viewer])

  const previewEdit = useCallback((nextStaged: StagedWalkEdit | null) => {
    const live = edit?.live
    if (!live) return
    if (!nextStaged) {
      live.clearPreview()
      setState((prev) => discardWalkLiveEdit(prev))
      return
    }
    const result = live.preview(nextStaged.command)
    if (!result.ok) {
      setState((prev) => ({ ...prev, error: result.message }))
      return
    }
    setState((prev) => stageWalkLiveEdit(prev, nextStaged))
  }, [edit])

  const handleApply = useCallback(() => {
    if (!edit?.live || !state.staged || state.applying) return
    const staged = state.staged
    setState((prev) => beginApplyWalkLiveEdit(prev, canLiveEdit))
    // Clear the local preview first so the real authoritative command renders cleanly.
    edit.live.clearPreview()
    const unsent = edit.live.submit(staged.command, staged.label, (refused) => {
      setState((prev) => finishApplyWalkLiveEdit(prev, refused))
    })
    if (unsent !== null) {
      setState((prev) => finishApplyWalkLiveEdit(prev, unsent))
    }
  }, [edit, state.staged, state.applying, canLiveEdit])

  const handleUndo = useCallback(() => {
    if (!edit?.live) return
    edit.live.clearPreview()
    const refused = edit.live.undo()
    setState((prev) => recordWalkLiveEditUndo(prev, refused))
  }, [edit])

  const handleTransformStep = useCallback((dxDelta: number, dyDelta: number, angleDelta: number) => {
    if (!editable) return
    const prev = state.staged?.kind === 'transform' && state.staged.elementId === editable.id && state.staged.transform
      ? state.staged.transform
      : { dxMm: 0, dyMm: 0, angleDeg: 0 }
    const next = buildWalkTransformEdit(editable, {
      dxMm: prev.dxMm + dxDelta,
      dyMm: prev.dyMm + dyDelta,
      angleDeg: prev.angleDeg + angleDelta,
    }, units)
    previewEdit(next)
  }, [editable, state.staged, units, previewEdit])

  // Read-only viewers and guests never see Live Edit controls.
  if (!canLiveEdit) return null

  const canUndo = edit?.live?.canUndo() ?? false
  const currentPartTypeId = state.staged?.kind === 'part_type' && state.staged.partTypeId
    ? state.staged.partTypeId
    : editable?.partType?.currentTypeId ?? ''
  const currentElementTypeId = state.staged?.kind === 'element_type'
    ? (state.staged.elementTypeId ?? DEFAULT_VALUE)
    : (editable?.elementType?.currentTypeId ?? DEFAULT_VALUE)

  const currentMaterialForFace = (() => {
    if (!editable?.material) return DEFAULT_VALUE
    const faceKey = materialFace === 'interior'
      ? 'material.interior_id'
      : materialFace === 'exterior'
        ? 'material.exterior_id'
        : 'material.id'
    if (state.staged?.kind === 'material' && state.staged.materialKey === faceKey) {
      return state.staged.materialId ?? DEFAULT_VALUE
    }
    if (materialFace === 'interior') return editable.material.interiorId ?? DEFAULT_VALUE
    if (materialFace === 'exterior') return editable.material.exteriorId ?? DEFAULT_VALUE
    return editable.material.currentId ?? DEFAULT_VALUE
  })()

  const currentLayerSetId = state.staged?.kind === 'layer_set'
    ? (state.staged.layerSetId ?? DEFAULT_VALUE)
    : (editable?.layerSet?.currentId ?? DEFAULT_VALUE)

  return (
    <>
      {/* Live Edit opt-in toggle bar (always OFF by default; lives above Walk controls). */}
      <div
        role="group"
        aria-label="Walk Live Edit"
        className="pointer-events-auto mb-1 flex max-w-full shrink-0 flex-wrap items-center justify-center gap-1.5 self-center rounded-lg border bg-background/95 px-2 py-1 text-xs text-foreground shadow-md"
        data-testid="walk-live-edit-bar"
      >
        <Button
          type="button"
          size="sm"
          variant={state.active ? 'default' : 'ghost'}
          aria-pressed={state.active}
          data-testid="walk-live-edit-toggle"
          onClick={(e) => {
            e.currentTarget.blur()
            handleToggle(!state.active)
          }}
        >
          {state.active ? <Play className="size-3.5" /> : <Pencil className="size-3.5" />}
          {state.active ? 'Resume Walk' : 'Live Edit'}
        </Button>
        {state.active && (
          <Badge variant="secondary" data-testid="walk-live-edit-status">
            {state.staged ? 'Previewing (unsaved)' : 'Navigation paused · Click element'}
          </Badge>
        )}
        {state.active && (canUndo || state.lastApplied) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={state.applying}
            data-testid="walk-live-edit-undo"
            onClick={(e) => {
              e.currentTarget.blur()
              handleUndo()
            }}
          >
            <Undo2 className="size-3.5" />
            Undo
          </Button>
        )}
      </div>

      {/* Compact inspector card positioned clear of OrientationControls/WalkTools/WalkMap and left panels. */}
      {state.active && (editable || state.statusMessage || state.error) && (
        <aside
          aria-label="Walk Live Edit inspector"
          data-testid="walk-live-edit-panel"
          className="pointer-events-auto absolute right-56 top-3 z-40 flex max-h-[calc(100%-10rem)] w-72 max-w-[calc(100%-1.5rem)] flex-col gap-2.5 overflow-y-auto rounded-lg border bg-background p-3 text-xs text-foreground shadow-lg max-[56rem]:right-3 max-[56rem]:top-14"
        >
          {editable ? (
            <>
              <div className="flex items-start justify-between gap-2 border-b pb-2">
                <div className="min-w-0" data-testid="walk-live-edit-identity">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary">{editable.kindLabel}</Badge>
                    {editable.locked && (
                      <Badge variant="outline" className="gap-1 text-destructive">
                        <Lock className="size-3" />
                        Locked
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 truncate text-sm font-semibold text-foreground">{editable.displayName}</p>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">
                    {editable.id}{editable.levelName ? ` · ${editable.levelName}` : ''}
                  </p>
                </div>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Deselect element"
                  onClick={() => handleSelectElement(null)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>

              {editable.locked && (
                <p role="alert" className="rounded-md border bg-muted px-2.5 py-2 text-xs text-muted-foreground">
                  This element is locked and cannot be modified here.
                </p>
              )}

              {/* Part type replacement (e.g., swap chair / sofa / furniture part type) */}
              {!editable.locked && editable.partType && (
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Part type</label>
                  <Select
                    value={currentPartTypeId}
                    onValueChange={(nextTypeId) => {
                      if (nextTypeId === editable.partType?.currentTypeId) {
                        previewEdit(null)
                        return
                      }
                      const choice = editable.partType?.choices.find((c) => c.typeId === nextTypeId)
                      if (choice) previewEdit(buildWalkPartTypeEdit(editable, choice))
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs" data-testid="walk-live-edit-part-type">
                      <SelectValue placeholder="Choose part type" />
                    </SelectTrigger>
                    <SelectContent className="z-50 max-h-60">
                      {editable.partType.choices.map((choice) => (
                        <SelectItem key={choice.typeId} value={choice.typeId} className="text-xs">
                          {choice.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Element type selector (e.g., door / opening / wall type) */}
              {!editable.locked && editable.elementType && (
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Type</label>
                  <Select
                    value={currentElementTypeId}
                    onValueChange={(nextTypeId) => {
                      if (nextTypeId === DEFAULT_VALUE || nextTypeId === editable.elementType?.currentTypeId) {
                        previewEdit(null)
                        return
                      }
                      const choice = editable.elementType?.choices.find((c) => c.typeId === nextTypeId)
                      if (choice) previewEdit(buildWalkElementTypeEdit(editable, choice))
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs" data-testid="walk-live-edit-element-type">
                      <SelectValue placeholder="Choose type" />
                    </SelectTrigger>
                    <SelectContent className="z-50 max-h-60">
                      {editable.elementType.choices.map((choice) => (
                        <SelectItem key={choice.typeId} value={choice.typeId} className="text-xs">
                          {choice.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Material / finish selector (walls, parts, furniture, doors, slabs, ceilings) */}
              {!editable.locked && editable.material && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-medium text-muted-foreground">Material / Finish</label>
                    {editable.material.supportsFaces && (
                      <div className="flex items-center gap-0.5 rounded-md border p-0.5">
                        {(['overall', 'interior', 'exterior'] as const).map((face) => (
                          <button
                            key={face}
                            type="button"
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10px] capitalize transition-colors',
                              materialFace === face ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                            )}
                            onClick={() => setMaterialFace(face)}
                          >
                            {face}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <Select
                    value={currentMaterialForFace}
                    onValueChange={(nextMatId) => {
                      const mat = nextMatId === DEFAULT_VALUE
                        ? null
                        : editable.material?.choices.find((m) => m.id === nextMatId) ?? null
                      previewEdit(buildWalkMaterialEdit(editable, materialFace, mat))
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs" data-testid="walk-live-edit-material">
                      <SelectValue placeholder="Choose material" />
                    </SelectTrigger>
                    <SelectContent className="z-50 max-h-60">
                      <SelectItem value={DEFAULT_VALUE} className="text-xs">Default finish</SelectItem>
                      {editable.material.choices.map((mat) => (
                        <SelectItem key={mat.id} value={mat.id} className="text-xs">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="inline-block size-2.5 shrink-0 rounded-full border"
                              style={{ backgroundColor: mat.color }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{mat.name}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Wall / slab assembly (layer set) selector */}
              {!editable.locked && editable.layerSet && (
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Assembly</label>
                  <Select
                    value={currentLayerSetId}
                    onValueChange={(nextSetId) => {
                      const found = nextSetId === DEFAULT_VALUE
                        ? null
                        : editable.layerSet?.choices.find((s) => s.id === nextSetId) ?? null
                      previewEdit(buildWalkLayerSetEdit(editable, found))
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs" data-testid="walk-live-edit-layer-set">
                      <SelectValue placeholder="Choose assembly" />
                    </SelectTrigger>
                    <SelectContent className="z-50 max-h-60">
                      <SelectItem value={DEFAULT_VALUE} className="text-xs">None</SelectItem>
                      {editable.layerSet.choices.map((set) => (
                        <SelectItem key={set.id} value={set.id} className="text-xs">
                          {set.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Furniture / placed part move & rotate controls */}
              {!editable.locked && editable.transform && (() => {
                const { moveStepMm, moveStepLabel, canRotate } = editable.transform
                return (
                <div className="flex flex-col gap-1.5 border-t pt-2">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Position ({moveStepLabel} steps)
                  </span>
                  <div className="grid grid-cols-4 gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="walk-live-edit-move-xm"
                      onClick={() => handleTransformStep(-moveStepMm, 0, 0)}
                    >
                      −X
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="walk-live-edit-move-xp"
                      onClick={() => handleTransformStep(moveStepMm, 0, 0)}
                    >
                      +X
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="walk-live-edit-move-ym"
                      onClick={() => handleTransformStep(0, -moveStepMm, 0)}
                    >
                      −Y
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="walk-live-edit-move-yp"
                      onClick={() => handleTransformStep(0, moveStepMm, 0)}
                    >
                      +Y
                    </Button>
                  </div>
                  {canRotate && (
                    <div className="grid grid-cols-2 gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="walk-live-edit-rotate-ccw"
                        onClick={() => handleTransformStep(0, 0, -15)}
                      >
                        <RotateCcw className="size-3.5" />
                        −15°
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="walk-live-edit-rotate-cw"
                        onClick={() => handleTransformStep(0, 0, 15)}
                      >
                        <RotateCw className="size-3.5" />
                        +15°
                      </Button>
                    </div>
                  )}
                </div>
                )
              })()}

              {/* Staged preview summary + explicit Discard / Apply confirmation buttons */}
              {state.staged && (
                <div className="flex flex-col gap-2 rounded-md border bg-muted/60 p-2" data-testid="walk-live-edit-preview-box">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">Unsaved preview</span>
                    <Badge variant="outline">Not saved yet</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground">{state.staged.description}</p>
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={state.applying}
                      data-testid="walk-live-edit-discard"
                      onClick={handleDiscard}
                    >
                      Discard
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      disabled={state.applying}
                      data-testid="walk-live-edit-apply"
                      onClick={handleApply}
                    >
                      <Check className="size-3.5" />
                      {state.applying ? 'Applying…' : 'Apply'}
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="text-muted-foreground">
              Click any visible element (chair, furniture, wall, or door) in the room to inspect and preview edits.
            </p>
          )}

          {state.error && (
            <p role="alert" data-testid="walk-live-edit-error" className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
              {state.error}
            </p>
          )}
          {state.statusMessage && !state.error && !state.staged && (
            <p role="status" data-testid="walk-live-edit-message" className="text-[11px] text-muted-foreground">
              {state.statusMessage}
            </p>
          )}
        </aside>
      )}
    </>
  )
}
