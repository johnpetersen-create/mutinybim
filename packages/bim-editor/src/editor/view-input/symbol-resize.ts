import type { Command, SymbolSizeAxis, Vec2 } from '@permitzip/bim-kernel'

export interface SymbolAxes {
  readonly width: SymbolSizeAxis
  readonly depth: SymbolSizeAxis
  readonly minSpan: number
}

export interface SymbolFrame {
  readonly center: Vec2
  /** Paper vectors for one model mm along each local axis. */
  readonly u: Vec2
  readonly v: Vec2
}

export const corners = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }]

export function sizeOf(axes: SymbolAxes): Vec2 {
  return { x: axes.width.mm, y: axes.depth.mm }
}

export function symbolCorners({ center, u, v }: SymbolFrame, size: Vec2, minSpan: number): Vec2[] {
  // Match the plan renderer's minimum plotted span, even below paper size.
  const half = Math.max(1, minSpan / Math.max(size.x, size.y)) / 2
  return corners.map(({ x, y }) => ({
    x: center.x + (u.x * size.x * x + v.x * size.y * y) * half,
    y: center.y + (u.y * size.x * x + v.y * size.y * y) * half,
  }))
}

function project(delta: Vec2, axis: Vec2) {
  return (delta.x * axis.x + delta.y * axis.y) / (axis.x * axis.x + axis.y * axis.y)
}

export function insideSymbol(frame: SymbolFrame, size: Vec2, minSpan: number, point: Vec2) {
  const d = { x: point.x - frame.center.x, y: point.y - frame.center.y }
  const half = Math.max(1, minSpan / Math.max(size.x, size.y)) / 2
  return Math.abs(project(d, frame.u)) <= size.x * half && Math.abs(project(d, frame.v)) <= size.y * half
}

function limit(axis: SymbolSizeAxis, mm: number) {
  return Math.min(axis.max, Math.max(axis.min, mm))
}

/** Start with the existing size and project pointer travel. A press near
 * the edge of a grip must not jump the symbol or move the insertion point. */
export function dragSize(axes: SymbolAxes, frame: SymbolFrame, corner: Vec2, delta: Vec2): Vec2 {
  const resize = (a: SymbolSizeAxis, travel: number) =>
    limit(a, a.mm + Math.round(2 * travel * 100) / 100)
  return { x: resize(axes.width, corner.x * project(delta, frame.u)), y: resize(axes.depth, corner.y * project(delta, frame.v)) }
}

export function wheelSize(axes: SymbolAxes, size: Vec2, deltaY: number): Vec2 {
  const min = Math.max(axes.width.min / size.x, axes.depth.min / size.y)
  const max = Math.min(axes.width.max / size.x, axes.depth.max / size.y)
  const factor = Math.max(min, Math.min(max, 1.1 ** -Math.sign(deltaY)))
  return { x: limit(axes.width, size.x * factor), y: limit(axes.depth, size.y * factor) }
}

export function resizeCommand(id: string, axes: SymbolAxes, size: Vec2): Command | null {
  if (![size.x, size.y].every(Number.isFinite)) return null
  const values: Record<string, number> = {}
  if (Math.abs(size.x - axes.width.mm) > 1e-6) values[axes.width.name] = size.x
  if (Math.abs(size.y - axes.depth.mm) > 1e-6) values[axes.depth.name] = size.y
  return Object.keys(values).length ? { type: 'set_parameters', scope: 'instance', id, values } : null
}
