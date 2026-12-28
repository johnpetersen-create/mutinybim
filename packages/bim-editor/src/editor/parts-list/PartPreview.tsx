'use client'

import { memo, useEffect, useRef, useState } from 'react'
import { solidGeometry } from './catalog-view'
import { partMaterial, partMesh, resolveGeometry, resolveConnectors, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { initPartGeometry } from '../../contracts/bim/part-geometry'
import { drawTriangles } from './catalog-raster'
import { cn } from '../../ui/cn'

type DrawTriangle = (a: number, b: number, c: number) => void

/** Read the same size-specific solids as the editor. Simple catalog types
 * use primitive geometry and do not require a solid engine. */
function triangles(def: PartTypeDefinition, emit: (xyz: ArrayLike<number>, visit: (draw: DrawTriangle) => void, material?: string) => void) {
  if (def.model) {
    const mesh = partMesh(def)
    emit(mesh.positions, draw => {
      for (let i = 0; i < mesh.indices.length; i += 3) {
        const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2]
        if (a !== undefined && b !== undefined && c !== undefined) draw(a, b, c)
      }
    })
    return
  }
  for (const p of resolveGeometry(def)) {
    const g = solidGeometry(p)
    const pos = g.getAttribute('position')
    const idx = g.index
    emit(pos.array, draw => {
      for (let i = 0; i < (idx?.count ?? pos.count); i += 3) {
        if (idx) draw(idx.getX(i), idx.getX(i + 1), idx.getX(i + 2))
        else draw(i, i + 1, i + 2)
      }
    }, p.material)
    g.dispose()
  }
}

// Orthographic thumbnails use a small depth buffer so overlapping solids
// occlude correctly without allocating a WebGL context per result.
type Preview = { url: string; pins: { id: string; x: number; y: number }[] }
const CACHE = new WeakMap<PartTypeDefinition, Map<number, Preview>>()

function renderPartPreview(def: PartTypeDefinition, angle: number, large: boolean, selected?: number): Preview {
  const W = large ? 1080 : 432, H = W * 2 / 3
  const key = angle + (large ? 8 : 0)
  const cached = selected != null ? undefined : CACHE.get(def)
  const hit = cached?.get(key)
  if (hit) return hit
  const yaw = Math.PI * (angle % 4) / 2 + (def.hosting === 'wall_face' ? Math.PI : 0) + 0.56
  const side = (def.hosting === 'ceiling' ? -1 : 1) * (angle >= 4 ? -1 : 1)
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const screenX = (x: number, y: number) => cos * x + sin * y
  const screenY = (x: number, y: number, z: number) => 0.5 * (sin * x - cos * y) - side * 0.866 * z
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const vertices: number[] = [], faces: number[] = []
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  let solid = 0
  triangles(def, (xyz, visit, material) => {
    const index = solid++
    const swatch = partMaterial(def, material ?? String(def.typeValues.material_id ?? ''))
    const rgb = index === selected ? 0x509bff : swatch ? parseInt(swatch.color.slice(1), 16) : 0xa1b6bd
    const start = vertices.length / 3
    for (let i = 0; i < xyz.length; i += 3) {
      const x = xyz[i], y = xyz[i + 1], z = xyz[i + 2]
      if (x === undefined || y === undefined || z === undefined) throw new Error('No solid geometry')
      const u = screenX(x,y)
      const v = screenY(x,y,z)
      vertices.push(u, v, 0.866 * (sin * x - cos * y) + side * 0.5 * z)
      left = Math.min(left, u)
      right = Math.max(right, u)
      top = Math.min(top, v)
      bottom = Math.max(bottom, v)
    }
    visit((a, b, c) => faces.push(3 * (start + a), 3 * (start + b), 3 * (start + c), rgb))
  })
  const scale = Math.min((W - 24) / (right - left), (H - 24) / (bottom - top))
  if (!faces.length || !Number.isFinite(scale)) throw new Error('No solid geometry')
  for (let i = 0; i < vertices.length; i += 3) {
    const u = vertices[i], v = vertices[i + 1], depth = vertices[i + 2]
    if (u === undefined || v === undefined || depth === undefined) break
    vertices[i] = W / 2 + (u - (left + right) / 2) * scale
    vertices[i + 1] = H / 2 + (v - (top + bottom) / 2) * scale
    vertices[i + 2] = depth * scale
  }
  drawTriangles(ctx,vertices,faces)
  const pins = def.typeValues.reference_type || large ? resolveConnectors(def).map(({ id, position: [x,y,z] }) => ({
    id,
    x: 50 + 100 * (screenX(x,y) - (left + right)/2) * scale / W,
    y: 50 + 100 * (screenY(x,y,z) - (top + bottom)/2) * scale / H,
  })) : []
  const result = { url: canvas.toDataURL(), pins }
  if (selected != null) return result
  const map = cached ?? new Map<number, Preview>()
  map.set(key, result)
  CACHE.set(def, map)
  return result
}

interface Props {
  definition: PartTypeDefinition
  className?: string
  large?: boolean
  angle?: number
  port?: string
  selectedSolid?: number
}

export const PartPreview = memo(function PartPreview({ definition, className, angle = 0, port, large = false, selectedSolid }: Props) {
  const host = useRef<HTMLSpanElement>(null)
  const [result, setResult] = useState<{ def: PartTypeDefinition; angle: number; view: Preview }>()
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return
    let active = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      observer.disconnect()
      void (async () => {
        try {
          if (definition.model) await initPartGeometry()
          if (active) setResult({ def: definition, angle, view: renderPartPreview(definition, angle, large, selectedSolid) })
        } catch {
          if (active) setResult({ def: definition, angle, view: { url: '', pins: [] } })
        }
      })()
    }, { rootMargin: '120px' })
    observer.observe(host.current)
    return () => { active = false; observer.disconnect() }
  }, [definition, angle, large, selectedSolid])
  const view = result?.def === definition && result.angle === angle ? result.view : undefined
  const src = view?.url
  const pin = port ? view?.pins.find(p => p.id === port) : undefined
  return (
    <span ref={host} className={cn('relative flex items-center justify-center rounded-md bg-(--mutiny-panel)', className)} data-testid="part-preview">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- locally rasterized geometry
        <img src={src} alt="" draggable={false} className="size-full object-contain drop-shadow-sm" />
      ) : src === '' ? <span className="text-center text-[10px] text-muted-foreground">No preview</span> : null}
      {pin && <span aria-hidden="true" data-testid="product-port-pin" className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-info-600 ring-4 ring-info-500/35" style={{ left: pin.x+'%', top: pin.y+'%' }} />}
    </span>
  )
})
