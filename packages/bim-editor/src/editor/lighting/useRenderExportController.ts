'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { triggerBlobDownload } from '../download'
import { toast } from 'sonner'
import {
  buildPresentationTemplateStoryboard,
  cameraPathDurationSec,
  cameraPathFromViews,
  cameraPoseHeightMm,
  createFlythroughSampler,
  elementsOfKind,
  flythroughCameraPath,
  flythroughDurationSec,
  sampleCameraPath,
  viewCamera3d,
  type CameraPath,
  type Command,
  type CropBox3d,
  type Flythrough,
  type FlythroughPresentationTheme,
  type ModelState,
  type View3dCamera,
  type ViewElement,
  type VisualStyle,
} from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import {
  FLYTHROUGH_ASPECT_DIMENSIONS,
  type FlythroughAspectPreset,
  type LiveFlythroughOverlayState,
} from './FlythroughPreviewOverlay'
import type {
  ApplyPresentationTemplateRequest,
  RenderExportAvailableRoom,
  RenderExportDialogProps,
  RenderExportSavedViewItem,
  RenderExportStoryboardInfo,
  RenderFlythroughPreviewFrame,
  RenderFlythroughProgressInfo,
  RenderFlythroughRequest,
  RenderStillProgressInfo,
  RenderStillRequest,
} from './RenderExportDialog'

function triggerDataUrlDownload(dataUrl: string, filename: string): void {
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export interface RenderExportControllerOptions {
  readonly canEdit?: boolean
  readonly submitWithUndo?: (command: Command, label?: string) => string | null | undefined
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function uniqueViewName(model: ModelState, baseName: string): string {
  const taken = new Set(
    elementsOfKind(model.elements, 'view')
      .filter((v) => !v.deleted)
      .map((v) => v.name.trim().toLowerCase()),
  )
  if (!taken.has(baseName.trim().toLowerCase())) return baseName
  for (let i = 2; i < 200; i += 1) {
    const candidate = `${baseName} (${i})`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return `${baseName} (${Date.now()})`
}

/**
 * Self-contained controller wiring `RenderExportDialog` to a live `ModelViewer3D`
 * for high-resolution still rendering (PNG/JPEG/WebP/EXR) and multi-keyframe
 * Catmull-Rom camera flythrough preview & recording.
 */
export function useRenderExportController(
  viewer: ModelViewer3D | null,
  model: ModelState | null,
  openViewName: string | undefined,
  saveRender?: (file: File, signal: AbortSignal) => Promise<void>,
  options?: RenderExportControllerOptions,
): Pick<
  RenderExportDialogProps,
  | 'canSaveRender'
  | 'canEditStoryboards'
  | 'currentRevision'
  | 'availableRooms'
  | 'savedViews'
  | 'cameraPaths'
  | 'defaultFilename'
  | 'onRenderStill'
  | 'onCancelStill'
  | 'renderingStill'
  | 'stillProgress'
  | 'stillStatus'
  | 'stillError'
  | 'onBuildPathFromViews'
  | 'onApplyPresentationTemplate'
  | 'onUpdateStoryboardTheme'
  | 'aspectPreset'
  | 'onAspectPresetChange'
  | 'onPreviewFlythrough'
  | 'onStopPreviewFlythrough'
  | 'previewingFlythrough'
  | 'onExportFlythrough'
  | 'onCancelFlythrough'
  | 'exportingFlythrough'
  | 'flythroughProgress'
  | 'flythroughStatus'
  | 'flythroughError'
  | 'storyboards'
  | 'previewFrame'
> & {
  readonly livePreviewOverlay: LiveFlythroughOverlayState | null
} {
  const [renderingStill, setRenderingStill] = useState(false)
  const [stillProgress, setStillProgress] = useState<RenderStillProgressInfo | null>(null)
  const [stillStatus, setStillStatus] = useState<string | null>(null)
  const [stillError, setStillError] = useState<string | null>(null)
  const stillAbortRef = useRef<AbortController | null>(null)

  const [customPaths, setCustomPaths] = useState<readonly CameraPath[]>([])
  const [previewingFlythrough, setPreviewingFlythrough] = useState(false)
  const previewRafRef = useRef<number | null>(null)
  const previewRestoreRef = useRef<{
    readonly visualStyle?: VisualStyle
    readonly cropBox?: { readonly box: CropBox3d | null; readonly crop: boolean; readonly show: boolean }
  } | null>(null)
  const [exportingFlythrough, setExportingFlythrough] = useState(false)
  const [flythroughProgress, setFlythroughProgress] = useState<RenderFlythroughProgressInfo | null>(null)
  const [flythroughStatus, setFlythroughStatus] = useState<string | null>(null)
  const [flythroughError, setFlythroughError] = useState<string | null>(null)
  const flythroughAbortRef = useRef<AbortController | null>(null)
  const [previewFrame, setPreviewFrame] = useState<RenderFlythroughPreviewFrame | null>(null)
  const [livePreviewOverlay, setLivePreviewOverlay] = useState<LiveFlythroughOverlayState | null>(null)
  const [aspectPreset, setAspectPreset] = useState<FlythroughAspectPreset>('viewport')

  const canEditStoryboards = Boolean(options?.canEdit && options?.submitWithUndo && model)

  const availableRooms = useMemo<readonly RenderExportAvailableRoom[]>(() => {
    if (!model) return []
    const levelNames = new Map<string, string>()
    for (const lvl of elementsOfKind(model.elements, 'level')) {
      levelNames.set(lvl.id, lvl.name)
      levelNames.set(lvl.name, lvl.name)
    }
    const items: RenderExportAvailableRoom[] = []
    for (const space of elementsOfKind(model.elements, 'space')) {
      if ('deleted' in space && space.deleted) continue
      const label = space.name?.trim() || space.number?.trim() || space.id
      const levelName = levelNames.get(space.levelId ?? space.partition?.level ?? '')
      items.push({ id: space.id, name: label, ...(levelName ? { levelName } : {}) })
    }
    for (const room of elementsOfKind(model.elements, 'room')) {
      if ('deleted' in room && room.deleted) continue
      const label = room.name?.trim() || room.number?.trim() || room.id
      const levelName = levelNames.get(room.partition?.level ?? '')
      items.push({ id: room.id, name: label, ...(levelName ? { levelName } : {}) })
    }
    return items.sort((a, b) => a.name.localeCompare(b.name))
  }, [model])

  const threeDViews = useMemo<readonly ViewElement[]>(() => {
    if (!model) return []
    return elementsOfKind(model.elements, 'view')
      .filter((v) => !v.deleted && v.viewType === 'three_d')
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [model])

  const savedViews = useMemo<readonly RenderExportSavedViewItem[]>(
    () =>
      threeDViews.map((v) => ({
        id: v.id,
        name: v.name,
        hasCamera: Boolean(model && viewCamera3d(model, v)),
      })),
    [model, threeDViews],
  )

  // Saved flythroughs (a 3D view's storyboard), listed first: one click to preview or export.
  const savedFlythroughs = useMemo(() => {
    const out: { readonly path: CameraPath; readonly flythrough: Flythrough; readonly info: RenderExportStoryboardInfo }[] = []
    for (const v of threeDViews) {
      const f = v.props?.flythrough
      if (!f) continue
      const path = flythroughCameraPath(f, { id: `flythrough:${v.id}`, name: v.name })
      out.push({
        path,
        flythrough: f,
        info: {
          viewId: v.id,
          durationSec: flythroughDurationSec(f),
          shots: f.shots.map((s) => ({
            ...(s.label !== undefined ? { label: s.label } : {}),
            ...(s.caption !== undefined ? { caption: s.caption } : {}),
            ...(s.holdSec !== undefined ? { holdSec: s.holdSec } : {}),
            ...(s.visualStyle !== undefined ? { visualStyle: s.visualStyle } : {}),
            ...(s.finishReveal !== undefined ? { finishReveal: s.finishReveal } : {}),
            ...(s.cropBox3d !== undefined ? { hasCropBox: true } : {}),
            ...(s.stateBadge !== undefined ? { stateBadge: s.stateBadge } : {}),
          })),
          titleCards: f.titleCards ?? [],
          ...(f.soundtrack ? { soundtrack: f.soundtrack } : {}),
          ...(f.presentationTheme ? { presentationTheme: f.presentationTheme } : {}),
        },
      })
    }
    return out
  }, [threeDViews])

  const storyboards = useMemo<Readonly<Record<string, RenderExportStoryboardInfo>>>(
    () => Object.fromEntries(savedFlythroughs.map((s) => [s.path.id, s.info])),
    [savedFlythroughs],
  )

  const defaultCameraPaths = useMemo<readonly CameraPath[]>(() => {
    if (!model) return []
    const withCamera = threeDViews
      // A saved flythrough's view opens on its first shot; the tours leave it out so that shot isn't visited twice.
      .filter((v) => !v.props?.flythrough)
      .map((v) => {
        const cam = viewCamera3d(model, v)
        return cam
          ? {
              id: v.id,
              name: v.name,
              camera: { eye: cam.eye, target: cam.target, fovDeg: cam.fovDeg },
              atmosphere: v.props?.atmosphere,
            }
          : null
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    const paths: CameraPath[] = []
    const realisticViews = withCamera.filter((v) =>
      threeDViews.some((el) => el.id === v.id && el.props?.visualStyle === 'realistic'),
    )
    if (realisticViews.length >= 2) {
      const heroPath = cameraPathFromViews(realisticViews, {
        id: 'path-realistic-tour',
        name: 'Realistic 3D Views Tour',
        secondsPerSegment: 4,
        fps: 30,
        loop: false,
      })
      if (heroPath) paths.push(heroPath)
    }
    if (withCamera.length >= 2) {
      const allPath = cameraPathFromViews(withCamera, {
        id: 'path-all-3d-views',
        name: 'All Saved 3D Views Flythrough',
        secondsPerSegment: 3.5,
        fps: 30,
        loop: false,
      })
      if (allPath && !paths.some((p) => p.keyframes.length === allPath.keyframes.length)) {
        paths.push(allPath)
      }
    }
    return paths
  }, [model, threeDViews])

  const cameraPaths = useMemo<readonly CameraPath[]>(
    () => [...savedFlythroughs.map((s) => s.path), ...customPaths, ...defaultCameraPaths],
    [savedFlythroughs, customPaths, defaultCameraPaths],
  )

  const flythroughFor = useCallback(
    (path: CameraPath): Flythrough | undefined => savedFlythroughs.find((s) => s.path.id === path.id)?.flythrough,
    [savedFlythroughs],
  )

  const restorePreviewViewerState = useCallback(() => {
    const saved = previewRestoreRef.current
    previewRestoreRef.current = null
    if (!saved || !viewer) return
    if (saved.visualStyle !== undefined) {
      viewer.setVisualStyle(saved.visualStyle)
    }
    if (saved.cropBox !== undefined) {
      viewer.setCropBox(saved.cropBox.box, { crop: saved.cropBox.crop, show: saved.cropBox.show })
    }
  }, [viewer])

  const onStopPreviewFlythrough = useCallback(() => {
    if (previewRafRef.current !== null) {
      cancelAnimationFrame(previewRafRef.current)
      previewRafRef.current = null
    }
    restorePreviewViewerState()
    setPreviewingFlythrough(false)
    setPreviewFrame(null)
    setLivePreviewOverlay(null)
  }, [restorePreviewViewerState])

  useEffect(() => {
    return () => {
      stillAbortRef.current?.abort()
      flythroughAbortRef.current?.abort()
      if (previewRafRef.current !== null) cancelAnimationFrame(previewRafRef.current)
      restorePreviewViewerState()
    }
  }, [restorePreviewViewerState])

  const onCancelStill = useCallback(() => {
    stillAbortRef.current?.abort()
  }, [])

  const onRenderStill = useCallback(
    async (request: RenderStillRequest) => {
      if (!viewer) {
        setStillError('3D viewer is not ready yet.')
        return
      }
      stillAbortRef.current?.abort()
      const ctrl = new AbortController()
      stillAbortRef.current = ctrl
      setRenderingStill(true)
      setStillError(null)
      setStillStatus(null)
      setStillProgress({ sample: 0, totalSamples: request.samples, phase: 'preparing' })
      try {
        const result = await viewer.captureStill(request, {
          signal: ctrl.signal,
          onProgress: (p) => {
            setStillProgress({ sample: p.sample, totalSamples: p.totalSamples, phase: p.phase })
          },
        })
        if (request.saveToModel && saveRender) await saveRender(new File([result.blob], result.filename, { type: result.blob.type }), ctrl.signal)
        else triggerBlobDownload(result.blob, result.filename)
        const sec = (result.durationMs / 1000).toFixed(1)
        setStillStatus(`Saved ${result.filename} (${result.width}×${result.height}, ${result.samples} spp in ${sec}s).`)
        toast.success(`Rendered still: ${result.filename}`)
      } catch (err) {
        if (ctrl.signal.aborted) {
          setStillStatus('Still render cancelled.')
        } else {
          const msg = err instanceof Error ? err.message : 'Still render failed.'
          setStillError(msg)
          toast.error(msg)
        }
      } finally {
        setRenderingStill(false)
        setStillProgress(null)
      }
    },
    [viewer, saveRender],
  )

  const onBuildPathFromViews = useCallback((): CameraPath | undefined => {
    if (!model) return undefined
    const withCamera = threeDViews
      .map((v) => {
        const cam = viewCamera3d(model, v)
        return cam
          ? {
              id: v.id,
              name: v.name,
              camera: { eye: cam.eye, target: cam.target, fovDeg: cam.fovDeg },
              atmosphere: v.props?.atmosphere,
            }
          : null
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
    const built = cameraPathFromViews(withCamera, {
      id: `path-custom-${Date.now()}`,
      name: `Custom 3D Tour (${withCamera.length} views)`,
      secondsPerSegment: 4,
      fps: 30,
      loop: false,
    })
    if (!built) return undefined
    setCustomPaths((prev) => [built, ...prev])
    toast.success(`Created flythrough path with ${built.keyframes.length} keyframes.`)
    return built
  }, [model, threeDViews])

  const onApplyPresentationTemplate = useCallback(
    (request: ApplyPresentationTemplateRequest): CameraPath | undefined => {
      if (!model || !options?.canEdit || !options?.submitWithUndo) {
        throw new Error('Edit access is required to apply a presentation template.')
      }
      const generated = buildPresentationTemplateStoryboard(model, {
        template: request.template,
        ...(request.roomId ? { roomId: request.roomId } : {}),
        ...(request.cutMode ? { cutMode: request.cutMode } : {}),
        ...(request.comparison ? { comparison: request.comparison } : {}),
        presentationTheme:
          request.themePreset === 'classic' ? null : { preset: request.themePreset },
      })
      const viewName = uniqueViewName(model, generated.name)
      const viewId = `view-3d-template-${request.template}-${Date.now().toString(36)}`
      const [first] = generated.flythrough.shots
      if (!first) throw new Error('Generated presentation template has no shots.')
      const dist = Math.hypot(
        first.targetMm.x - first.eyeMm.x,
        first.targetMm.y - first.eyeMm.y,
        first.targetMm.z - first.eyeMm.z,
      )
      const camera: View3dCamera = {
        eye: first.eyeMm,
        target: first.targetMm,
        up:
          dist > 1e-6 && Math.abs((first.targetMm.z - first.eyeMm.z) / dist) > 0.999
            ? { x: 0, y: 1, z: 0 }
            : { x: 0, y: 0, z: 1 },
        fovDeg: first.fovDeg,
        orthoHeightMm: Math.min(2_000_000, Math.max(1000, Math.round(cameraPoseHeightMm(first)))),
      }
      const templateLabel =
        request.template === 'arrival'
          ? 'Arrival'
          : request.template === 'plan_to_room'
            ? 'Plan to Room'
            : request.template === 'drawing_to_building'
              ? 'Drawing to Building'
              : 'Design Alternatives'
      const actionLabel = `Apply ${templateLabel} presentation template`
      const err = options.submitWithUndo(
        {
          type: 'batch_edits',
          label: actionLabel,
          commands: [
            {
              type: 'create_view',
              viewId,
              name: viewName,
              viewType: 'three_d',
              props: {
                visualStyle: 'realistic',
                projection: 'perspective',
                detailLevel: 'fine',
                cropView: false,
                showCropBox: false,
                flythrough: generated.flythrough,
              },
            },
            {
              type: 'set_3d_view_camera',
              viewId,
              camera,
              projection: 'perspective',
            },
          ],
        },
        actionLabel,
      )
      if (err) throw new Error(err)
      setFlythroughError(null)
      setFlythroughStatus(`Saved "${viewName}" without changing any building elements.`)
      return flythroughCameraPath(generated.flythrough, { id: `flythrough:${viewId}`, name: viewName })
    },
    [model, options],
  )

  const onUpdateStoryboardTheme = useCallback(
    (viewId: string, theme: FlythroughPresentationTheme | null) => {
      if (!model || !options?.canEdit || !options?.submitWithUndo) {
        throw new Error('Edit access is required to change a storyboard theme.')
      }
      const view = model.elements[viewId]
      if (!view || view.kind !== 'view' || view.deleted || !view.props?.flythrough) {
        throw new Error('Saved storyboard view not found.')
      }
      const { presentationTheme: _prev, ...rest } = view.props.flythrough
      const nextFlythrough: Flythrough = theme ? { ...rest, presentationTheme: theme } : rest
      const err = options.submitWithUndo(
        {
          type: 'set_view_properties',
          viewId: view.id,
          props: { flythrough: nextFlythrough },
        },
        theme ? `set presentation theme (${theme.preset ?? 'custom'})` : 'reset storyboard to classic styling',
      )
      if (err) throw new Error(err)
      setFlythroughError(null)
      setFlythroughStatus(
        theme
          ? `Updated presentation theme to ${theme.preset ?? 'custom'}.`
          : 'Restored classic paper-and-ink flythrough styling.',
      )
    },
    [model, options],
  )

  const onPreviewFlythrough = useCallback(
    (path: CameraPath) => {
      if (!viewer) return
      onStopPreviewFlythrough()
      const storyboard = flythroughFor(path)
      if (storyboard) {
        const reducedMotion = prefersReducedMotion()
        const sampler = createFlythroughSampler(storyboard, { reducedMotion })
        if (sampler.durationSec <= 0) return
        const usesVisualStyle = storyboard.shots.some((s) => s.visualStyle !== undefined || s.finishReveal !== undefined)
        const usesCropBox = storyboard.shots.some((s) => s.cropBox3d !== undefined)
        if (usesVisualStyle || usesCropBox) {
          previewRestoreRef.current = {
            ...(usesVisualStyle ? { visualStyle: viewer.getVisualStyle() } : {}),
            ...(usesCropBox ? { cropBox: viewer.getCropBoxState() } : {}),
          }
        }
        setPreviewingFlythrough(true)
        const startMs = performance.now()
        let shownKey = ''
        let lastStyle: VisualStyle | undefined
        let lastCropSignature = ''
        const step = () => {
          const elapsedSec = Math.min(sampler.durationSec, (performance.now() - startMs) / 1000)
          const frame = sampler.sample(elapsedSec)
          void viewer.previewCameraPose(frame.pose)
          if (usesVisualStyle && frame.visualStyle && frame.visualStyle !== lastStyle) {
            lastStyle = frame.visualStyle
            viewer.setVisualStyle(frame.visualStyle)
          }
          if (usesCropBox) {
            const cropSignature = frame.cropBox3d ? JSON.stringify(frame.cropBox3d) : 'none'
            if (cropSignature !== lastCropSignature) {
              lastCropSignature = cropSignature
              viewer.setCropBox(frame.cropBox3d ?? null, { crop: Boolean(frame.cropBox3d), show: false })
            }
          }
          setLivePreviewOverlay({
            frame,
            ...(storyboard.presentationTheme ? { theme: storyboard.presentationTheme } : {}),
          })
          const shotLabel = storyboard.shots[frame.shotIndex]?.label
          const next: RenderFlythroughPreviewFrame = frame.titleCard
            ? { title: frame.titleCard.title, ...(frame.titleCard.subtitle ? { subtitle: frame.titleCard.subtitle } : {}) }
            : {
                ...(shotLabel ? { shotLabel } : {}),
                ...(frame.caption ? { caption: frame.caption.text } : {}),
                ...(frame.finishReveal !== undefined ? { finishReveal: frame.finishReveal } : {}),
                ...(frame.stateBadge ? { stateBadge: frame.stateBadge } : {}),
              }
          const key = JSON.stringify(next)
          if (key !== shownKey) {
            shownKey = key
            setPreviewFrame(next)
          }
          if (elapsedSec >= sampler.durationSec) {
            onStopPreviewFlythrough()
            return
          }
          previewRafRef.current = requestAnimationFrame(step)
        }
        previewRafRef.current = requestAnimationFrame(step)
        return
      }
      const durationSec = cameraPathDurationSec(path)
      if (durationSec <= 0) return
      setPreviewingFlythrough(true)
      const startMs = performance.now()
      const step = () => {
        const elapsedSec = (performance.now() - startMs) / 1000
        if (elapsedSec >= durationSec && !path.loop) {
          void viewer.previewCameraPose(sampleCameraPath(path, durationSec))
          onStopPreviewFlythrough()
          return
        }
        const t = path.loop ? elapsedSec % durationSec : elapsedSec
        void viewer.previewCameraPose(sampleCameraPath(path, t))
        previewRafRef.current = requestAnimationFrame(step)
      }
      previewRafRef.current = requestAnimationFrame(step)
    },
    [flythroughFor, onStopPreviewFlythrough, viewer],
  )

  const onCancelFlythrough = useCallback(() => {
    flythroughAbortRef.current?.abort()
  }, [])

  const onExportFlythrough = useCallback(
    async (request: RenderFlythroughRequest) => {
      if (!viewer) {
        setFlythroughError('3D viewer is not ready yet.')
        return
      }
      onStopPreviewFlythrough()
      flythroughAbortRef.current?.abort()
      const ctrl = new AbortController()
      flythroughAbortRef.current = ctrl
      setExportingFlythrough(true)
      setFlythroughError(null)
      setFlythroughStatus(null)
      try {
        const onProgress = (p: { frameIndex: number; frameCount: number; timeSec: number }) => {
          setFlythroughProgress({
            frame: p.frameIndex + 1,
            totalFrames: p.frameCount,
            timeSec: p.timeSec,
          })
        }
        // PNG frames: keep the first frame to download and count the rest as they render.
        // Holding every frame of a long flythrough runs the tab out of memory.
        const pngFrames: { first: string | null; count: number } = { first: null, count: 0 }
        const onFrame = (frame: { readonly dataUrl: string }) => {
          pngFrames.count += 1
          pngFrames.first ??= frame.dataUrl
        }
        const storyboard = flythroughFor(request.path)
        const dims = FLYTHROUGH_ASPECT_DIMENSIONS[request.aspect ?? aspectPreset]
        const reducedMotion = prefersReducedMotion()
        const storyboardResult = storyboard
          ? await viewer.recordFlythroughStoryboard(storyboard, {
              mode: request.mode,
              ...(dims ? { width: dims.width, height: dims.height } : {}),
              reducedMotion,
              signal: ctrl.signal,
              onProgress,
              onFrame,
              ...(typeof window !== 'undefined' ? { soundtrackBaseUrl: window.location.origin } : {}),
            })
          : null
        const result =
          storyboardResult ??
          (await viewer.recordFlythrough(request.path, {
            mode: request.mode,
            ...(dims ? { width: dims.width, height: dims.height } : {}),
            signal: ctrl.signal,
            onProgress,
            onFrame,
          }))
        const soundtrackProblem: string | undefined = storyboardResult?.soundtrackProblem
        if (soundtrackProblem) toast.warning(soundtrackProblem)
        const slug = request.path.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'flythrough'
        if (result.mode === 'video' && result.blob) {
          const filename = `${slug}.webm`
          if (request.saveToModel && saveRender) await saveRender(new File([result.blob], filename, { type: result.blob.type }), ctrl.signal)
          else triggerBlobDownload(result.blob, filename)
          const extras = [
            result.overlayBurnedIn ? 'captions burned in' : null,
            (result.audioTrackCount ?? 0) > 0 ? 'with soundtrack' : null,
          ].filter(Boolean)
          setFlythroughStatus(
            `Exported ${filename} (${result.frameCount} frames rendered, target ${result.fps} fps${extras.length ? `, ${extras.join(', ')}` : ''}).${soundtrackProblem ? ` ${soundtrackProblem}` : ''}`,
          )
          toast.success(`Exported flythrough: ${filename}`)
        } else if (pngFrames.first) {
          triggerDataUrlDownload(pngFrames.first, `${slug}-frame-0001.png`)
          setFlythroughStatus(`Rendered ${pngFrames.count} PNG frames (downloaded keyframe 0001).`)
          toast.success(`Rendered ${pngFrames.count} flythrough frames`)
        }
      } catch (err) {
        if (ctrl.signal.aborted) {
          setFlythroughStatus('Flythrough export cancelled.')
        } else {
          const msg = err instanceof Error ? err.message : 'Flythrough export failed.'
          setFlythroughError(msg)
          toast.error(msg)
        }
      } finally {
        setExportingFlythrough(false)
        setFlythroughProgress(null)
      }
    },
    [aspectPreset, flythroughFor, onStopPreviewFlythrough, viewer, saveRender],
  )

  return {
    canSaveRender: !!saveRender,
    canEditStoryboards,
    currentRevision: model?.revision,
    availableRooms,
    savedViews,
    cameraPaths,
    defaultFilename: openViewName || 'mutinybim-render',
    onRenderStill,
    onCancelStill,
    renderingStill,
    stillProgress,
    stillStatus,
    stillError,
    onBuildPathFromViews,
    onApplyPresentationTemplate: options?.submitWithUndo ? onApplyPresentationTemplate : undefined,
    onUpdateStoryboardTheme: options?.submitWithUndo ? onUpdateStoryboardTheme : undefined,
    aspectPreset,
    onAspectPresetChange: setAspectPreset,
    onPreviewFlythrough,
    onStopPreviewFlythrough,
    previewingFlythrough,
    onExportFlythrough,
    onCancelFlythrough,
    exportingFlythrough,
    flythroughProgress,
    flythroughStatus,
    flythroughError,
    storyboards,
    previewFrame,
    livePreviewOverlay,
  }
}
