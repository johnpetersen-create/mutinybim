'use client'

import { useEffect, useRef, useState } from 'react'
import { walkStart, type ModelState, type Point3 } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { Button } from '@permitzip/bim-ui'
import { Pause, Play, Footprints, ArrowUpRight } from 'lucide-react'

/** Kernel millimetres, the same entry point Walk chooses. Skip the interior if
 * the projection has no floor. Never generate a second scene or render video. */
export function tourShots(model: ModelState, eye: Point3, target: Point3) {
  const start = walkStart(model.elements)
  function orbit(angle: number) {
    const x = eye.x - target.x,
      y = eye.y - target.y
    return {
      target,
      eye: {
        x: target.x + x * Math.cos(angle) - y * Math.sin(angle),
        y: target.y + y * Math.cos(angle) + x * Math.sin(angle),
        z: eye.z,
      },
    }
  }
  const outside = { name: 'Exterior', ms: 3200, at: (t: number) => orbit(0.34 * t) }
  if (!start) return [outside]
  const z = start.floorMm + 1600
  const dx = start.toward.x - start.at.x,
    dy = start.toward.y - start.at.y
  const distance = Math.hypot(dx, dy)
  if (distance < 100) return [outside]
  const travel = Math.min(0.35, 1200 / distance)
  return [
    outside,
    {
      name: 'Inside',
      ms: 5600,
      at: (t: number) => ({
        eye: { x: start.at.x + dx * travel * t, y: start.at.y + dy * travel * t, z },
        target: { ...start.toward, z },
      }),
    },
    { name: 'Overview', ms: 4700, at: (t: number) => orbit(-0.44 + 0.44 * t) },
  ]
}

export function GuestTour({
  viewer,
  model,
  onWalk,
  wireframe,
}: {
  wireframe?: boolean | undefined
  viewer: ModelViewer3D
  model: ModelState
  onWalk: () => void
}) {
  const [playing, play] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [index, setIndex] = useState(0)
  const [names, setNames] = useState<string[]>([])
  const [fade, setFade] = useState(false)
  const paused = useRef(!playing)
  const choose = useRef<((n: number) => void) | null>(null)
  useEffect(() => {
    paused.current = !playing
  }, [playing])
  useEffect(() => {
    if (wireframe) {
      viewer.setVisualStyle('wireframe')
      return
    }
    const camera = viewer.camera3dState()
    if (!camera) return
    const shots = tourShots(model, camera.eye, camera.target)
    const motion = viewer.beginCameraMotion()
    if (!motion) return
    let active = 0,
      elapsed = 0,
      last = performance.now(),
      frame = 0,
      dimming = false
    setNames(shots.map((s) => s.name))
    function show(i: number) {
      const shot = shots[i]
      if (!shot) return
      active = i
      elapsed = 0
      setIndex(i)
      motion?.look(shot.at(0))
    }
    choose.current = show
    function tick(now: number) {
      if (!paused.current && !document.hidden) {
        elapsed += Math.min(now - last, 150)
        const shot = shots[active]
        if (!shot) return
        if (elapsed >= shot.ms) show((active + 1) % shots.length)
        else motion?.look(shot.at(elapsed / shot.ms))
      }
      const shade = !paused.current && shots.length > 1 && elapsed > (shots[active]?.ms ?? Infinity) - 310
      if (shade !== dimming) {
        dimming = shade
        setFade(shade)
      }
      last = now
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      motion.release()
      choose.current = null
    }
  }, [viewer, model, wireframe])
  // No camera motion owns the pointer here. Use the viewer's normal orbit and zoom.
  if (wireframe)
    return (
      <div className="pointer-events-none absolute bottom-5 left-5 rounded-full bg-(--mutiny-panel)/90 px-4 py-2 text-sm">
        Wireframe · Drag to orbit · Scroll or pinch to zoom
      </div>
    )
  return (
    <div className="absolute inset-0 flex flex-col justify-between p-4 sm:p-7">
      <div
        className={
          'pointer-events-none absolute inset-0 bg-(--mutiny-panel) transition-opacity duration-300 ' +
          (fade ? 'opacity-100' : 'opacity-0')
        }
      />
      <div className="relative flex items-center justify-between">
        <span className="rounded-full bg-(--mutiny-panel)/90 px-3 py-2 text-xs font-semibold tracking-widest uppercase">
          3D preview
        </span>
        <Button
          variant="outline"
          className="size-10 rounded-full"
          aria-label={playing ? 'Pause tour' : 'Play tour'}
          onClick={() => play(!playing)}
        >
          {playing ? <Pause /> : <Play />}
        </Button>
      </div>
      <div className="relative flex flex-wrap items-end justify-between gap-2">
        <div className="rounded-(--mutiny-radius) bg-(--mutiny-panel)/90 px-3 pt-2 text-sm">
          {names[index]}
          <div className="flex gap-1">
            {names.map((n, i) => (
              <Button
                key={n}
                variant="ghost"
                className="h-7 w-8 p-0"
                aria-label={n}
                aria-pressed={i === index}
                onClick={() => choose.current?.(i)}
              >
                <span
                  className={
                    'h-1 w-full rounded-full ' + (i === index ? 'bg-(--mutiny-text)' : 'bg-(--mutiny-muted)/45')
                  }
                />
              </Button>
            ))}
          </div>
        </div>
        <Button variant="outline" className="h-11 rounded-full px-4" onClick={onWalk}>
          <Footprints />
          Walk through
          <ArrowUpRight />
        </Button>
      </div>
    </div>
  )
}
