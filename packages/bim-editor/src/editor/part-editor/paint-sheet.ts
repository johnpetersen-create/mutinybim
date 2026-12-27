import { PAINT_LIMITS, partMaterialMeshes, partGeometryReady, resolveGeometry, type ClearanceFace, type ParamValue, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { paintSide, type PaintSide, type PaintSurface } from '@permitzip/bim-viewer-3d/paint'

/** Sides as a person names them, in the order the picker shows them. */
export const PAINT_SIDES: ReadonlyArray<{ readonly side: ClearanceFace; readonly label: string }> = [
  { side: 'front', label: 'Front' },
  { side: 'back', label: 'Back' },
  { side: 'left', label: 'Left' },
  { side: 'right', label: 'Right' },
  { side: 'top', label: 'Top' },
  { side: 'bottom', label: 'Bottom' },
]

/** The longest side of a new sheet, in its own pixels. */
const SHEET_PX = 1024
/** The shortest: a long thin side still has something to draw on. */
const SHEET_MIN_PX = 64

/** A box about a plain solid: a solid painted once is fitted to its own sides. */
function boxSurface([cx, cy, cz]: readonly [number, number, number], [w, d, h]: readonly [number, number, number]): PaintSurface {
  const positions = new Float32Array(24)
  for (let i = 0; i < 8; i++) positions.set([cx + (i & 1 ? w : -w) / 2, cy + (i & 2 ? d : -d) / 2, cz + (i & 4 ? h : -h) / 2], i * 3)
  return { positions, indices: Uint32Array.of(0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5) }
}

/** The pieces of a part that wear a finish, as each was drawn: what its painting is fitted to. None while the solid engine loads. */
export function finishPieces(definition: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, finish: string | null): PaintSurface[] {
  const wears = (material: string | undefined) => (material?.trim() || null) === finish
  if (definition.model) return partGeometryReady() ? partMaterialMeshes(definition, values).filter((m) => wears(m.material)).flatMap((m) => m.drawn) : []
  return resolveGeometry(definition, values).flatMap((solid) => {
    if (!wears(solid.material)) return []
    if (solid.kind === 'box') return [boxSurface(solid.center, solid.size)]
    if (solid.kind !== 'cylinder') return []
    const across = solid.radius * 2
    const size = [solid.axis === 'x' ? solid.height : across, solid.axis === 'y' ? solid.height : across, solid.axis === 'z' ? solid.height : across] as const
    return [boxSurface(solid.center, size)]
  })
}

/** Every side a finish can be seen from, the largest first. */
export function finishSides(pieces: readonly PaintSurface[]): ReadonlyArray<{ readonly side: ClearanceFace; readonly shape: PaintSide }> {
  return PAINT_SIDES.flatMap(({ side }) => {
    const shape = paintSide(pieces, side)
    return shape ? [{ side, shape }] : []
  }).sort((a, b) => b.shape.widthMm * b.shape.heightMm - a.shape.widthMm * a.shape.heightMm)
}

/** A sheet with a side's proportions, so nothing drawn on it is stretched there. */
export function sheetFor(shape: PaintSide | undefined): { readonly width: number; readonly height: number } {
  if (!shape) return { width: SHEET_PX, height: SHEET_PX }
  const longest = Math.max(shape.widthMm, shape.heightMm)
  const px = (mm: number) => Math.min(PAINT_LIMITS.maxSide, Math.max(SHEET_MIN_PX, Math.round((mm / longest) * SHEET_PX)))
  return { width: px(shape.widthMm), height: px(shape.heightMm) }
}

/** What a person calls a finish: its name, or the word it goes by. */
export function finishLabel(finish: string | null, name: string | undefined): string {
  return name ?? (finish === null ? 'Plain (no finish yet)' : finish.replace(/^.*\./, '').replaceAll('_', ' '))
}
