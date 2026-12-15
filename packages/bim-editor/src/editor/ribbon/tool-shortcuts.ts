export type BuildingModelTool =
  | 'select'
  | 'place'
  | 'route'
  | 'move'
  | 'measure'
  | 'box'
  | 'split'
  | 'trim_extend_corner'
  | 'trim_extend_single'
  | 'align'

/** Single-key and two-key chord shortcuts for the model tools (shown in tooltips; the surface handles the keys). */
export const TOOL_SHORTCUTS: Readonly<Record<BuildingModelTool, string>> = {
  select: 'Esc',
  place: 'P',
  route: 'D',
  move: 'M',
  measure: 'T',
  box: 'B',
  split: 'S',
  trim_extend_corner: 'TR',
  trim_extend_single: '',
  align: 'AL',
}

/** Keyboard shortcuts reference entry for model tools and two-key chords. */
export interface ToolShortcutEntry {
  readonly id: string
  readonly label: string
  readonly shortcut: string
  readonly description: string
}

/** Keyboard shortcuts reference for the Building Model editor. */
export const KEYBOARD_SHORTCUT_REFERENCE: readonly ToolShortcutEntry[] = [
  { id: 'select', label: 'Select', shortcut: TOOL_SHORTCUTS.select, description: 'Cancel active tool or clear selection' },
  { id: 'place', label: 'Place part', shortcut: TOOL_SHORTCUTS.place, description: 'Place equipment, fixtures, or devices' },
  { id: 'route', label: 'Route', shortcut: TOOL_SHORTCUTS.route, description: 'Route duct or pipe runs' },
  { id: 'move', label: 'Move', shortcut: TOOL_SHORTCUTS.move, description: 'Move selected elements' },
  { id: 'measure', label: 'Measure', shortcut: TOOL_SHORTCUTS.measure, description: 'Measure distance between two points' },
  { id: 'box', label: 'Box select', shortcut: TOOL_SHORTCUTS.box, description: 'Drag window or crossing selection box' },
  { id: 'split', label: 'Split', shortcut: TOOL_SHORTCUTS.split, description: 'Split a straight duct or pipe run' },
  { id: 'trim_extend_corner', label: 'Trim/Extend to Corner', shortcut: TOOL_SHORTCUTS.trim_extend_corner, description: 'Click two pipe or duct runs to trim or extend them to a corner' },
  { id: 'align', label: 'Align', shortcut: TOOL_SHORTCUTS.align, description: 'Click a reference run, wall, grid, or part, then an element to align to it' },
  { id: 'create_similar', label: 'Create similar', shortcut: 'CS', description: 'Start routing or placing another like the selected element' },
  { id: 'copy', label: 'Copy', shortcut: 'CC', description: 'Copy selected elements' },
]
