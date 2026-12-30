import {
  DETAIL_COMPONENTS,
  type DimensionKind,
  type HatchPattern,
  type LinePattern,
  type LineWeight2D,
  type RegionTone,
  type SnapKind,
} from '@permitzip/bim-kernel'

/**
 * Pure defaults and types for the drafting controller (`useDraftController`),
 * kept separate from the full `draft-input.ts` state machine so initial surface
 * renders don't pull drafting geometry and annotation tools into the first chunk.
 */

export interface DraftSettings {
  readonly weight: LineWeight2D
  readonly pattern: LinePattern
  readonly hatch: HatchPattern
  /** Filled region ink density: black ink, 50% halftone, or 32% screened. */
  readonly regionTone: RegionTone
  /** The Region tool draws a masking region (white, no outline) instead of a hatch. */
  readonly masking: boolean
  readonly symbolId: string
  /** Typed values: batt thickness, component size, repeat spacing; inches, or feet-inches like 2'-6". */
  readonly battThickness: string
  readonly snaps: readonly SnapKind[]
  /** Square to the paper (F8). */
  readonly ortho: boolean
  /** Polar tracking increment in degrees, or off. */
  readonly polarDeg: number | null
  readonly dimKind: DimensionKind
  readonly dimChain: 'single' | 'continuous' | 'baseline'
  /** Polygon: how many sides (3 to 64), and whether the clicked point is a corner (inscribed) or the middle of a side (circumscribed). */
  readonly polygonSides: string
  readonly polygonInscribed: boolean
}

export const DEFAULT_DRAFT_SETTINGS: DraftSettings = {
  weight: 'medium',
  pattern: 'solid',
  hatch: 'diagonal',
  regionTone: 'ink',
  masking: false,
  symbolId: DETAIL_COMPONENTS[0]?.id ?? 'gate_valve',
  battThickness: '2"',
  snaps: ['endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'perpendicular'],
  ortho: false,
  polarDeg: 90,
  dimKind: 'linear',
  dimChain: 'single',
  polygonSides: '6',
  polygonInscribed: true,
}

/** Typed values for the modify operation in hand. */
export interface ModifyParams {
  readonly angle: string
  readonly factor: string
  readonly count: string
  readonly distance: string
  readonly copy: boolean
  /** Offset: a typed distance, or two clicks that show it (graphical). */
  readonly offsetMode: 'numerical' | 'graphical'
  /** Offset leaves the original and adds the parallel copy (unchecked: the original moves). */
  readonly offsetCopy: boolean
  /** Split Element: a second click on the same line, and the piece between the two is deleted. */
  readonly deleteInner: boolean
  /** Split with Gap: the gap's length. */
  readonly gap: string
  /** Fillet Arc: the arc's radius. */
  readonly arcRadius: string
  /** Chamfer: distance back along the first and second lines. */
  readonly chamferD1: string
  readonly chamferD2: string
}

export const DEFAULT_MODIFY_PARAMS: ModifyParams = {
  angle: '90',
  factor: '2',
  count: '3',
  distance: '6"',
  copy: false,
  offsetMode: 'numerical',
  offsetCopy: true,
  deleteInner: false,
  gap: '1"',
  arcRadius: '6"',
  chamferD1: '4"',
  chamferD2: '4"',
}

export const MODIFY_OPS = [
  'move',
  'copy',
  'rotate',
  'mirror',
  'mirror_pick',
  'scale',
  'array',
  'polar_array',
  'align',
  'offset',
  'trim_extend_corner',
  'trim_extend_single',
  'trim_extend_multiple',
  'split',
  'split_gap',
  'fillet_arc',
  'chamfer',
  'match_type',
  'pin',
  'unpin',
] as const
export type ModifyOpName = (typeof MODIFY_OPS)[number]

/** Something waiting for clicks besides a drawing tool: a modify operation, a leader for a note, or elements a note is about. */
export type DraftPending =
  | { readonly kind: 'modify'; readonly op: ModifyOpName }
  | { readonly kind: 'leader'; readonly noteId: string; readonly elbow: boolean }
  | { readonly kind: 'note_about'; readonly noteId: string }
  | null

/**
 * Operations you start with nothing selected and then click the elements
 * (BIM drafting-view conventions): the clicks name the lines, and the tool
 * stays in hand for the next ones until Esc.
 */
export const PICK_ELEMENT_OPS: ReadonlySet<ModifyOpName> = new Set<ModifyOpName>([
  'trim_extend_corner',
  'trim_extend_single',
  'trim_extend_multiple',
  'split',
  'split_gap',
  'fillet_arc',
  'chamfer',
  'match_type',
])

export const MODIFY_LABEL: Record<ModifyOpName, string> = {
  move: 'Move',
  copy: 'Copy',
  rotate: 'Rotate',
  mirror: 'Mirror (draw axis)',
  mirror_pick: 'Mirror (pick axis)',
  scale: 'Scale',
  array: 'Array',
  polar_array: 'Radial array',
  align: 'Align',
  offset: 'Offset',
  trim_extend_corner: 'Trim/Extend to Corner',
  trim_extend_single: 'Trim/Extend Single',
  trim_extend_multiple: 'Trim/Extend Multiple',
  split: 'Split Element',
  split_gap: 'Split with Gap',
  fillet_arc: 'Fillet Arc',
  chamfer: 'Chamfer',
  match_type: 'Match Type',
  pin: 'Pin',
  unpin: 'Unpin',
}
