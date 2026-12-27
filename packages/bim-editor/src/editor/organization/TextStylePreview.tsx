'use client'

import { useMemo } from 'react'
import { drawViewTitle, paperTextWidth, sceneToSvg, usesCourier, viewTitleLookOf, viewportTitleLayout, type Primitive, type TextStyleEntry, type TextStyleRole } from '@permitzip/bim-kernel'

/** What each kind of label says in the preview. View titles draw as a real title instead. */
const SAMPLE: Record<Exclude<TextStyleRole, 'view_title'>, string> = {
  part_mark: 'F2-1',
  link_label: 'LP-1 / 3,5',
  tag: '12x10',
  dimension: `12'-6"`,
  note: 'Verify in field',
  space_label: 'Office 101',
}

const TITLE = { number: 1, name: 'Level 1 Plan', scaleText: `SCALE: 1/4" = 1'-0"` }

/** Paper mm shown at normal size; larger letters show more paper instead of being cut off. */
const PAPER = { x: 112, y: 36 }
const EDGE = 6
const WALL = 1.6
const GAP = 5
/** The plan stays behind the lettering, which is what the preview is for. */
const PLAN_GREY = '#9ca3af'

/** A corner of a sheet with this style's labels on it. View titles go through the drawing code the sheets use. */
export function textStylePreviewSvg(entry: TextStyleEntry): string {
  const look = viewTitleLookOf({
    id: 'preview',
    name: entry.name,
    textSizeMm: entry.textSizeMm,
    bold: entry.bold ?? false,
    italic: entry.italic ?? false,
    uppercase: entry.uppercase ?? false,
    mask: entry.background === 'opaque',
    ...(entry.fontFamily ? { fontFamily: entry.fontFamily } : {}),
    ...(entry.color ? { color: entry.color } : {}),
  })
  const size = entry.textSizeMm
  const cased = (text: string) => (look.uppercase ? text.toUpperCase() : text)
  const widthOf = (text: string) => Math.max(paperTextWidth(text, size, look.bold), usesCourier(look.fontFamily) ? text.length * size * 0.84 : 0)

  const hasTitle = entry.defaultFor.includes('view_title')
  const roles = entry.defaultFor.flatMap((role) => (role === 'view_title' ? [] : [SAMPLE[role]]))
  const labels = (roles.length === 0 && !hasTitle ? ['Sample text'] : roles).map(cased)
  const labelsWidth = labels.reduce((sum, text) => sum + widthOf(text) + GAP, GAP)
  const titleRoom = hasTitle ? viewportTitleLayout({ center: { x: 0, y: 0 }, size: { x: PAPER.x, y: 0 } }, {}, TITLE.name, false, look, TITLE.scaleText).scaleY + 3 : 3
  const titleWidth = hasTitle ? widthOf(cased(`${TITLE.number}  ${TITLE.name}`)) : 0

  const planHeight = Math.max(12, labels.length > 0 ? size * 1.7 + WALL * 2 + 4 : 0)
  const grow = Math.max(1, (planHeight + titleRoom + 3) / PAPER.y, (titleWidth * 1.05 + EDGE * 2) / PAPER.x, (labelsWidth / 0.74 + EDGE * 2) / PAPER.x)
  const paper = { x: PAPER.x * grow, y: PAPER.y * grow }
  // The plan runs off the top of the paper, so only its lower edge shows.
  const plan = { left: EDGE, right: paper.x - EDGE, top: 0, bottom: paper.y - titleRoom }
  const middle = (plan.bottom - WALL) / 2
  const grid = plan.left + (plan.right - plan.left) * 0.24

  const prims: Primitive[] = []
  const line = (x1: number, y1: number, x2: number, y2: number, pen: 'thin' | 'medium', dash?: readonly number[]) =>
    prims.push({ kind: 'line', a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, pen, color: PLAN_GREY, ...(dash ? { dash } : {}) })
  for (const inset of [0, WALL]) {
    line(plan.left + inset, plan.top, plan.left + inset, plan.bottom - inset, 'medium')
    line(plan.left + inset, plan.bottom - inset, plan.right - inset, plan.bottom - inset, 'medium')
    line(plan.right - inset, plan.bottom - inset, plan.right - inset, plan.top, 'medium')
  }
  for (const side of [-WALL / 2, WALL / 2]) line(grid + side, plan.top, grid + side, plan.bottom - WALL, 'medium')
  // Lines run behind the letters, so an opaque background shows what it does.
  line(grid, 0, grid, paper.y, 'thin', [5, 1.2, 1.2, 1.2])
  if (labels.length > 0) line(grid + WALL / 2, middle, plan.right - WALL, middle, 'medium')

  const spare = (plan.right - WALL - grid - labelsWidth) / (labels.length + 1)
  let x = grid + GAP + spare
  for (const text of labels) {
    const width = widthOf(text)
    prims.push({
      kind: 'text',
      at: { x: x + width / 2, y: middle },
      text,
      size,
      anchor: 'middle',
      vAlign: 'middle',
      bold: look.bold,
      italic: look.italic,
      mask: look.mask,
      ...(look.fontFamily ? { fontFamily: look.fontFamily } : {}),
      ...(look.color ? { color: look.color } : {}),
    })
    x += width + GAP + spare
  }
  if (hasTitle) {
    drawViewTitle(prims, {
      ...TITLE,
      frame: { center: { x: (plan.left + plan.right) / 2, y: (plan.top + plan.bottom) / 2 }, size: { x: plan.right - plan.left, y: plan.bottom - plan.top } },
      viewport: {},
      look,
    })
  }
  return sceneToSvg({ paper, revision: 0, primitives: prims, tags: [], dimensions: [], details: [], schedule: [] })
}

export function TextStylePreview({ entry }: { readonly entry: TextStyleEntry }) {
  const svg = useMemo(() => textStylePreviewSvg(entry), [entry])
  return (
    <div
      role="img"
      aria-label={`How ${entry.name} prints`}
      className="aspect-[112/36] w-full overflow-hidden rounded-md border bg-white [&>svg]:block [&>svg]:h-full [&>svg]:w-full [&_text]:whitespace-pre"
      data-testid="text-style-preview"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
