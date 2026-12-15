import { PAPER_SIZES, type Sheet, type TitleBlockType } from '@permitzip/bim-kernel'

export const PAPER_NAMES: Readonly<Record<TitleBlockType, string>> = {
  arch_d_mutinybim: 'ARCH D',
  ansi_b_mutinybim: 'ANSI B',
  iso_a0_mutinybim: 'ISO A0',
  iso_a1_mutinybim: 'ISO A1',
  iso_a2_mutinybim: 'ISO A2',
  iso_a3_mutinybim: 'ISO A3',
  iso_a4_mutinybim: 'ISO A4',
}

/** Preserve the customary dimensions for legacy paper and show the exact ISO dimensions in millimetres. */
export function builtInTitleBlockLabel(format: TitleBlockType): string {
  const { x, y } = PAPER_SIZES[format]
  const dimensions = format.startsWith('iso_') ? `${x} × ${y} mm` : `${Math.round(x / 25.4)}" x ${Math.round(y / 25.4)}"`
  return `${PAPER_NAMES[format]}, ${dimensions}`
}

/** A copied firm title block owns the actual paper, even if a different built-in id is stored as fallback. */
export function isoSheetPaperLabel(sheet: Pick<Sheet, 'props'>): string | null {
  const format = sheet.props?.titleBlock
  if (!format?.startsWith('iso_') || sheet.props?.titleBlockRow) return null
  return builtInTitleBlockLabel(format)
}
