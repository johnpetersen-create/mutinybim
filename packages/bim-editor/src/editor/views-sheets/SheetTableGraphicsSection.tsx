'use client'

import { useId } from 'react'
import {
  cleanSheetTableGraphics,
  KEYNOTE_BADGE_SHAPES,
  SHEET_TABLE_BORDERS,
  SHEET_TABLE_DIVIDERS,
  SHEET_TABLE_HEADER_FILLS,
  SHEET_TABLE_TITLE_ALIGNS,
  type KeynoteBadgeShape,
  type KeynotesTableSpec,
  type SheetTableBorder,
  type SheetTableDivider,
  type SheetTableGraphics,
  type SheetTableHeaderFill,
  type SheetTableTitleAlign,
} from '@permitzip/bim-kernel'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { CLOSES_AT_ONCE } from '../menu-close'

export interface SheetTableKeynoteOptions {
  readonly keyScope?: KeynotesTableSpec['keyScope']
  readonly keyBadge?: KeynoteBadgeShape
  readonly showGroups?: boolean
  readonly showColumnHeaders?: boolean
  readonly onChange: (
    patch: {
      readonly keyScope?: KeynotesTableSpec['keyScope']
      readonly keyBadge?: KeynoteBadgeShape
      readonly showGroups?: boolean
      readonly showColumnHeaders?: boolean
    },
    label: string,
  ) => void
}

export interface SheetTableGraphicsSectionProps {
  readonly graphics: SheetTableGraphics | undefined
  readonly onChange: (next: SheetTableGraphics | undefined, label: string) => void
  readonly canEdit: boolean
  readonly showColumns?: boolean
  readonly defaults?: Partial<SheetTableGraphics>
  readonly keynoteOptions?: SheetTableKeynoteOptions
}

const BORDER_LABELS: Readonly<Record<SheetTableBorder, string>> = {
  box: 'Full box',
  header_only: 'Header only',
  none: 'None',
}

const DIVIDER_LABELS: Readonly<Record<SheetTableDivider, string>> = {
  hairline: 'Hairline',
  solid: 'Solid',
  none: 'None',
}

const HEADER_FILL_LABELS: Readonly<Record<SheetTableHeaderFill, string>> = {
  none: 'None',
  light: 'Light',
  solid: 'Solid',
}

const TITLE_ALIGN_LABELS: Readonly<Record<SheetTableTitleAlign, string>> = {
  left: 'Left',
  center: 'Center',
}

const KEYNOTE_BADGE_LABELS: Readonly<Record<KeynoteBadgeShape, string>> = {
  box: 'Box',
  hex: 'Hexagon',
  circle: 'Circle',
  plain: 'Plain',
}

function parseClampedNumber(raw: string, min: number, max: number): number | undefined | null {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return null
  const clamped = Math.max(min, Math.min(max, n))
  return Math.round(clamped * 100) / 100
}

/**
 * Unified "Graphics" controls for sheet tables: schedules (v1/v2 & forms),
 * keynote lists, live legends, and structured calculation / tabular blocks.
 */
export function SheetTableGraphicsSection({
  graphics,
  onChange,
  canEdit,
  showColumns = false,
  defaults,
  keynoteOptions,
}: SheetTableGraphicsSectionProps) {
  const uid = useId()

  const border: SheetTableBorder = graphics?.border ?? defaults?.border ?? 'box'
  const rowDivider: SheetTableDivider = graphics?.rowDivider ?? defaults?.rowDivider ?? 'hairline'
  const columnDivider: SheetTableDivider = graphics?.columnDivider ?? defaults?.columnDivider ?? 'hairline'
  const headerFill: SheetTableHeaderFill = graphics?.headerFill ?? defaults?.headerFill ?? 'none'
  const titleAlign: SheetTableTitleAlign = graphics?.titleAlign ?? defaults?.titleAlign ?? 'left'
  const zebraStripe = graphics?.zebraStripe ?? defaults?.zebraStripe ?? false
  const columns: 1 | 2 = graphics?.columns ?? defaults?.columns ?? 1

  const update = (patch: Partial<SheetTableGraphics>, label: string) => {
    const merged: SheetTableGraphics = { ...(graphics ?? {}), ...patch }
    onChange(cleanSheetTableGraphics(merged), label)
  }

  const commitNumber = (
    field: 'textSizeMm' | 'maxWidthMm' | 'cellPaddingMm',
    raw: string,
    min: number,
    max: number,
    label: string,
  ) => {
    const parsed = parseClampedNumber(raw, min, max)
    if (parsed === null) return
    if (parsed === graphics?.[field]) return
    update({ [field]: parsed }, label)
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border p-2.5 text-xs" data-testid="sheet-table-graphics-section">
      <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Graphics</span>

      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${uid}-border`} className="text-xs font-normal text-muted-foreground">
          Border
        </Label>
        <Select
          disabled={!canEdit}
          value={border}
          onValueChange={(v) => update({ border: v as SheetTableBorder }, 'set table border')}
        >
          <SelectTrigger id={`${uid}-border`} data-testid="table-graphics-border" size="sm" className="h-7 w-32 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={CLOSES_AT_ONCE}>
            <SelectGroup>
              {SHEET_TABLE_BORDERS.map((b) => (
                <SelectItem key={b} value={b}>
                  {BORDER_LABELS[b]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${uid}-row-divider`} className="text-xs font-normal text-muted-foreground">
          Row dividers
        </Label>
        <Select
          disabled={!canEdit}
          value={rowDivider}
          onValueChange={(v) => update({ rowDivider: v as SheetTableDivider }, 'set table row dividers')}
        >
          <SelectTrigger
            id={`${uid}-row-divider`}
            data-testid="table-graphics-row-divider"
            size="sm"
            className="h-7 w-32 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={CLOSES_AT_ONCE}>
            <SelectGroup>
              {SHEET_TABLE_DIVIDERS.map((d) => (
                <SelectItem key={d} value={d}>
                  {DIVIDER_LABELS[d]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${uid}-col-divider`} className="text-xs font-normal text-muted-foreground">
          Column dividers
        </Label>
        <Select
          disabled={!canEdit}
          value={columnDivider}
          onValueChange={(v) => update({ columnDivider: v as SheetTableDivider }, 'set table column dividers')}
        >
          <SelectTrigger
            id={`${uid}-col-divider`}
            data-testid="table-graphics-col-divider"
            size="sm"
            className="h-7 w-32 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={CLOSES_AT_ONCE}>
            <SelectGroup>
              {SHEET_TABLE_DIVIDERS.map((d) => (
                <SelectItem key={d} value={d}>
                  {DIVIDER_LABELS[d]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${uid}-header-fill`} className="text-xs font-normal text-muted-foreground">
          Header fill
        </Label>
        <Select
          disabled={!canEdit}
          value={headerFill}
          onValueChange={(v) => update({ headerFill: v as SheetTableHeaderFill }, 'set table header fill')}
        >
          <SelectTrigger
            id={`${uid}-header-fill`}
            data-testid="table-graphics-header-fill"
            size="sm"
            className="h-7 w-32 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={CLOSES_AT_ONCE}>
            <SelectGroup>
              {SHEET_TABLE_HEADER_FILLS.map((f) => (
                <SelectItem key={f} value={f}>
                  {HEADER_FILL_LABELS[f]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${uid}-title-align`} className="text-xs font-normal text-muted-foreground">
          Title align
        </Label>
        <Select
          disabled={!canEdit}
          value={titleAlign}
          onValueChange={(v) => update({ titleAlign: v as SheetTableTitleAlign }, 'set table title alignment')}
        >
          <SelectTrigger
            id={`${uid}-title-align`}
            data-testid="table-graphics-title-align"
            size="sm"
            className="h-7 w-32 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={CLOSES_AT_ONCE}>
            <SelectGroup>
              {SHEET_TABLE_TITLE_ALIGNS.map((a) => (
                <SelectItem key={a} value={a}>
                  {TITLE_ALIGN_LABELS[a]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      {showColumns && (
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${uid}-columns`} className="text-xs font-normal text-muted-foreground">
            Columns
          </Label>
          <Select
            disabled={!canEdit}
            value={String(columns)}
            onValueChange={(v) => update({ columns: v === '2' ? 2 : 1 }, 'set table columns')}
          >
            <SelectTrigger id={`${uid}-columns`} data-testid="table-graphics-columns" size="sm" className="h-7 w-32 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={CLOSES_AT_ONCE}>
              <SelectGroup>
                <SelectItem value="1">1 column</SelectItem>
                <SelectItem value="2">2 columns</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Checkbox
          id={`${uid}-zebra`}
          data-testid="table-graphics-zebra"
          aria-label="Zebra stripe"
          disabled={!canEdit}
          checked={zebraStripe}
          onCheckedChange={(checked) => update({ zebraStripe: checked === true }, 'toggle table zebra striping')}
        />
        <Label htmlFor={`${uid}-zebra`} className="cursor-pointer text-xs font-normal">
          Zebra stripe
        </Label>
      </div>

      <div className="grid grid-cols-3 gap-1.5 pt-0.5">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${uid}-text-size`} className="text-[11px] font-normal text-muted-foreground">
            Text (mm)
          </Label>
          <Input
            key={`ts-${graphics?.textSizeMm ?? ''}`}
            id={`${uid}-text-size`}
            data-testid="table-graphics-text-size"
            type="number"
            min={1.2}
            max={6}
            step={0.1}
            disabled={!canEdit}
            placeholder={defaults?.textSizeMm !== undefined ? String(defaults.textSizeMm) : 'Auto'}
            defaultValue={graphics?.textSizeMm !== undefined ? String(graphics.textSizeMm) : ''}
            onBlur={(e) => commitNumber('textSizeMm', e.target.value, 1.2, 6, 'set table text size')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            className="h-7 px-2 text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${uid}-max-width`} className="text-[11px] font-normal text-muted-foreground">
            Max W (mm)
          </Label>
          <Input
            key={`mw-${graphics?.maxWidthMm ?? ''}`}
            id={`${uid}-max-width`}
            data-testid="table-graphics-max-width"
            type="number"
            min={40}
            max={900}
            step={5}
            disabled={!canEdit}
            placeholder={defaults?.maxWidthMm !== undefined ? String(defaults.maxWidthMm) : 'Auto'}
            defaultValue={graphics?.maxWidthMm !== undefined ? String(graphics.maxWidthMm) : ''}
            onBlur={(e) => commitNumber('maxWidthMm', e.target.value, 40, 900, 'set table max width')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            className="h-7 px-2 text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${uid}-cell-padding`} className="text-[11px] font-normal text-muted-foreground">
            Pad (mm)
          </Label>
          <Input
            key={`cp-${graphics?.cellPaddingMm ?? ''}`}
            id={`${uid}-cell-padding`}
            data-testid="table-graphics-cell-padding"
            type="number"
            min={0.4}
            max={6}
            step={0.2}
            disabled={!canEdit}
            placeholder={defaults?.cellPaddingMm !== undefined ? String(defaults.cellPaddingMm) : 'Auto'}
            defaultValue={graphics?.cellPaddingMm !== undefined ? String(graphics.cellPaddingMm) : ''}
            onBlur={(e) => commitNumber('cellPaddingMm', e.target.value, 0.4, 6, 'set table cell padding')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            className="h-7 px-2 text-xs"
          />
        </div>
      </div>

      {keynoteOptions && (
        <div className="flex flex-col gap-2 border-t pt-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${uid}-key-badge`} className="text-xs font-normal text-muted-foreground">
              Key badge
            </Label>
            <Select
              disabled={!canEdit}
              value={keynoteOptions.keyBadge ?? 'box'}
              onValueChange={(v) => keynoteOptions.onChange({ keyBadge: v as KeynoteBadgeShape }, 'set keynote badge shape')}
            >
              <SelectTrigger
                id={`${uid}-key-badge`}
                data-testid="table-graphics-key-badge"
                size="sm"
                className="h-7 w-32 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={CLOSES_AT_ONCE}>
                <SelectGroup>
                  {KEYNOTE_BADGE_SHAPES.map((shape) => (
                    <SelectItem key={shape} value={shape}>
                      {KEYNOTE_BADGE_LABELS[shape]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${uid}-key-scope`} className="text-xs font-normal text-muted-foreground">
              Keys to list
            </Label>
            <Select
              disabled={!canEdit}
              value={keynoteOptions.keyScope ?? 'visible'}
              onValueChange={(value) => {
                if (value === 'visible' || value === 'visible_defined' || value === 'all_defined') {
                  keynoteOptions.onChange({ keyScope: value }, 'set keynote list scope')
                }
              }}
            >
              <SelectTrigger id={`${uid}-key-scope`} data-testid="table-graphics-key-scope" size="sm" className="h-7 w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={CLOSES_AT_ONCE}>
                <SelectGroup>
                  <SelectItem value="visible">All visible keys</SelectItem>
                  <SelectItem value="visible_defined">Visible keys in this list</SelectItem>
                  <SelectItem value="all_defined">All keys in this list</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${uid}-show-column-headers`}
              data-testid="table-graphics-show-column-headers"
              aria-label="Show column headers"
              disabled={!canEdit}
              checked={keynoteOptions.showColumnHeaders !== false}
              onCheckedChange={(checked) =>
                keynoteOptions.onChange({ showColumnHeaders: checked === true }, 'toggle keynote column headers')
              }
            />
            <Label htmlFor={`${uid}-show-column-headers`} className="cursor-pointer text-xs font-normal">
              Show column headers
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${uid}-show-groups`}
              data-testid="table-graphics-show-groups"
              aria-label="Show group headers"
              disabled={!canEdit}
              checked={keynoteOptions.showGroups !== false}
              onCheckedChange={(checked) =>
                keynoteOptions.onChange({ showGroups: checked === true }, 'toggle keynote group headers')
              }
            />
            <Label htmlFor={`${uid}-show-groups`} className="cursor-pointer text-xs font-normal">
              Show group headers
            </Label>
          </div>
        </div>
      )}
    </div>
  )
}
