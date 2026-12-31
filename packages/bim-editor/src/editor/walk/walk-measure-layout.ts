import { clipSegment, type Vec2 } from '@permitzip/bim-kernel'

/** Both the live canvas and the PNG are drawn in CSS pixels. */
function frame(ctx: CanvasRenderingContext2D) {
  const transform = ctx.getTransform()
  return { x: ctx.canvas.width / transform.a, y: ctx.canvas.height / transform.d }
}

/** Centre the full reading on the visible part of the dimension. */
export function walkMeasureLabel(ctx: CanvasRenderingContext2D, start: Vec2, end: Vec2, label: string) {
  const size = frame(ctx)
  const visible = clipSegment(start, end, { x: 0, y: 0 }, size)
  if (!visible) return
  const [a, b] = visible
  const half = ctx.measureText(label).width / 2 + 9
  if (size.x < 2 * half || size.y < 28) return
  const x = Math.max(half, Math.min(size.x - half, (a.x + b.x) / 2))
  const y = (a.y + b.y) / 2
  const top = Math.max(0, Math.min(size.y - 28, y < 42 ? y + 12 : y - 40))
  return { x, top, half, a, b }
}

/** Prefer the usual lower left, then a corner clear of the label and the measured line. */
export function walkPhotoSummary(ctx: CanvasRenderingContext2D, width: number, label: ReturnType<typeof walkMeasureLabel>) {
  const size = frame(ctx)
  const height = 80
  const left = Math.max(0, Math.min(16, (size.x - width) / 2))
  const top = Math.max(0, Math.min(16, (size.y - height) / 2))
  const right = Math.max(left, size.x - width - left)
  const bottom = Math.max(top, size.y - height - top)
  const home = { x: left, y: bottom }
  if (!label) return home
  const corners = [home, { x: right, y: bottom }, { x: left, y: top }, { x: right, y: top }]
  const clear = corners.filter(({ x, y }) =>
    x >= label.x + label.half || x + width <= label.x - label.half || y >= label.top + 28 || y + height <= label.top)
  // Include the radius of the endpoint dots and their outline.
  return clear.find(({ x, y }) => !clipSegment(label.a, label.b, { x: x - 6, y: y - 6 }, { x: x + width + 6, y: y + height + 6 }))
    ?? clear[0] ?? home
}
