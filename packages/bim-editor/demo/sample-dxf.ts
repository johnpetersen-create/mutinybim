/**
 * A small architectural floor plan as an R12 DXF, in inches: a 40 ft x 30 ft
 * house with walls (LINE), a door swing (ARC) and room labels (TEXT). The
 * showcase demo serves it so a reviewer can download it and link it with
 * Spaces > Add drawing; the editor-bundle test reads the same file.
 */

export const SAMPLE_DXF_NAME = 'sample-floor-plan.dxf'

const WALL = 6

/** One wall run as two faces with end caps, broken at each opening (start, end along the run). */
function wall(out: string[], x1: number, y1: number, x2: number, y2: number, openings: ReadonlyArray<readonly [number, number]> = []): void {
  const horizontal = y1 === y2
  const stops = [horizontal ? x1 : y1]
  for (const [s, e] of [...openings].sort((a, b) => a[0] - b[0])) stops.push(s, e)
  stops.push(horizontal ? x2 : y2)
  for (let i = 0; i < stops.length; i += 2) {
    const s = stops[i]!
    const e = stops[i + 1]!
    if (horizontal) {
      line(out, s, y1 - WALL / 2, e, y1 - WALL / 2)
      line(out, s, y1 + WALL / 2, e, y1 + WALL / 2)
      for (const p of [s, e]) line(out, p, y1 - WALL / 2, p, y1 + WALL / 2)
    } else {
      line(out, x1 - WALL / 2, s, x1 - WALL / 2, e)
      line(out, x1 + WALL / 2, s, x1 + WALL / 2, e)
      for (const p of [s, e]) line(out, x1 - WALL / 2, p, x1 + WALL / 2, p)
    }
  }
}

function line(out: string[], x1: number, y1: number, x2: number, y2: number, layer = 'A-WALL'): void {
  out.push('0', 'LINE', '8', layer, '10', `${x1}`, '20', `${y1}`, '30', '0', '11', `${x2}`, '21', `${y2}`, '31', '0')
}

function text(out: string[], x: number, y: number, height: number, value: string): void {
  out.push('0', 'TEXT', '8', 'A-ANNO-TEXT', '10', `${x}`, '20', `${y}`, '30', '0', '40', `${height}`, '1', value)
}

/** The sample plan's DXF text. */
export function sampleFloorPlanDxf(): string {
  const out: string[] = []
  wall(out, 0, 0, 480, 0, [[60, 96], [200, 236], [330, 366]])
  wall(out, 0, 360, 480, 360, [[60, 108], [300, 348]])
  wall(out, 0, 0, 0, 360, [[140, 176]])
  wall(out, 480, 0, 480, 360, [[220, 256]])
  wall(out, 240, 0, 240, 360, [[60, 96], [260, 296]])
  wall(out, 240, 180, 480, 180, [[270, 306]])
  wall(out, 0, 220, 240, 220, [[150, 186]])
  out.push('0', 'ARC', '8', 'A-DOOR', '10', '200', '20', '0', '30', '0', '40', '36', '50', '0', '51', '90')
  line(out, 200, 0, 200, 36, 'A-DOOR')
  text(out, 70, 100, 12, 'LIVING')
  text(out, 70, 280, 12, 'KITCHEN')
  text(out, 300, 80, 12, 'BEDROOM 1')
  text(out, 300, 260, 12, 'BEDROOM 2')
  text(out, 0, -48, 14, 'SAMPLE FLOOR PLAN (INCHES)')
  const layers = [['0', 7], ['A-WALL', 7], ['A-DOOR', 3], ['A-ANNO-TEXT', 2]] as const
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '9', '$INSUNITS', '70', '1', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', `${layers.length}`,
    ...layers.flatMap(([name, color]) => ['0', 'LAYER', '2', name, '70', '0', '62', `${color}`, '6', 'CONTINUOUS']),
    '0', 'ENDTAB', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES', ...out, '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n')
}
