'use client'

import { useEffect, useMemo } from 'react'
import { INSTALL_STATUS_HATCHES, installStatusFilter, isPlannedDate, type InstallFilterClass, type ModelState, type ViewInstallStatusFilter } from '@permitzip/bim-kernel'
import type { ElementTint } from '@permitzip/bim-viewer-3d'
import { Alert, AlertDescription, Button, Card, Field, Input, Label, useMutinyTheme, type MutinyViewerColors } from '@permitzip/bim-ui'

/** The theme slot each class is coloured with: the 3D tint and the legend swatch read the same slot. */
export const INSTALL_FILTER_SLOTS: Readonly<Record<InstallFilterClass, keyof MutinyViewerColors>> = {
  inspected: 'statusInspected',
  installed: 'statusInstalled',
  late: 'statusLate',
  not_started: 'statusNotStarted',
  unreadable: 'statusUnreadable',
}

/** The legend swatch's CSS variable for a class (`--mutiny-viewer-status-…`). */
export function installFilterSwatch(cls: InstallFilterClass): string {
  return `var(--mutiny-viewer-${INSTALL_FILTER_SLOTS[cls].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)})`
}

/** The colours to lay over the live model for a filter read: one per non-empty class, from the theme. */
export function installFilterTints(groups: ReturnType<typeof installStatusFilter>['groups'], viewer: MutinyViewerColors): ElementTint[] {
  return groups.filter((g) => g.elementIds.length > 0).map((g) => ({ color: viewer[INSTALL_FILTER_SLOTS[g.status]], ids: g.elementIds }))
}

export interface InstallStatusFilterBarProps {
  readonly model: ModelState
  /** The day to colour by (YYYY-MM-DD), or what the person is typing. */
  readonly on: string
  readonly onDate: (on: string) => void
  /** Width the Properties rail covers on the right of the 3D view, px (0 when closed). */
  readonly rightInset: number
  /** Lay these colours over the live model; null clears them. */
  readonly onTints: (tints: readonly ElementTint[] | null) => void
  readonly onClose: () => void
  /** Optional open saved view that can store this filter via `set_view_properties`. */
  readonly savedView?: { readonly id: string; readonly name: string; readonly filter: ViewInstallStatusFilter | null } | null
  readonly canSaveToView?: boolean
  readonly onSaveToView?: (filter: ViewInstallStatusFilter | null) => void
}

/**
 * Colour by installed status (#2291): the live model takes the theme's
 * status colours on a day, from what site recorded (`set_install_status`)
 * against the 4D plan. The same read as `schedule.installStatusFilter`.
 * Only elements in a construction stage or with a record are coloured; the
 * rest keep their own look. When viewing a saved view, the filter can also be
 * saved to the view so drawings print monochrome hatches by status.
 */
export function InstallStatusFilterBar({ model, on, onDate, rightInset, onTints, onClose, savedView, canSaveToView, onSaveToView }: InstallStatusFilterBarProps) {
  const theme = useMutinyTheme()
  const valid = isPlannedDate(on)
  const filter = useMemo(() => (valid ? installStatusFilter(model.elements, on) : null), [model.elements, on, valid])
  const tints = useMemo(() => (filter ? installFilterTints(filter.groups, theme.viewer) : null), [filter, theme.viewer])

  // The latest callback without re-laying the colours on every render.
  useEffect(() => { onTints(tints) }, [tints, onTints])
  useEffect(() => () => onTints(null), [onTints])

  return (
    // Along the top of the part of the 3D view the Properties rail leaves open, clear of the 4D playback bar at the bottom.
    <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex justify-center" style={{ right: rightInset + 12 }}>
      <Card className="pointer-events-auto w-full max-w-[44rem] gap-2 p-3 shadow-sm" data-testid="install-status-filter" role="region" aria-label="Colour by installed status">
        <div className="flex flex-wrap items-end gap-2">
          <Field className="gap-1">
            <Label htmlFor="install-status-filter-date">Installed as of</Label>
            <Input id="install-status-filter-date" type="date" className="h-8 w-40" value={on} aria-invalid={!valid} onChange={(event) => onDate(event.target.value)} />
          </Field>
          {savedView && canSaveToView && onSaveToView && valid && (
            <Button
              size="sm"
              variant="outline"
              data-testid="install-status-filter-save-view"
              onClick={() => onSaveToView({ ...(savedView.filter ?? {}), on, hatch: savedView.filter?.hatch !== false })}
            >
              {savedView.filter ? 'Update saved view' : 'Save to view'}
            </Button>
          )}
          {savedView?.filter && canSaveToView && onSaveToView && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="install-status-filter-clear-view"
              onClick={() => onSaveToView(null)}
            >
              Clear from view
            </Button>
          )}
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose} data-testid="install-status-filter-close">
            Close
          </Button>
        </div>
        {!valid ? (
          <p className="text-xs text-(--mutiny-danger)" role="alert">Pick a date to colour the model by what was recorded by then.</p>
        ) : filter && filter.classed === 0 ? (
          <Alert>
            <AlertDescription>No element is in a construction stage or has an installed record yet. Assign elements to stages in Manage, then 4D Schedule &amp; Stages, and record installs with schedule.setInstallStatus.</AlertDescription>
          </Alert>
        ) : filter && (
          <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" aria-live="polite" data-testid="install-status-filter-legend">
            {filter.groups.filter((g) => g.elementIds.length > 0 || g.status !== 'unreadable').map((g) => (
              <li
                key={g.status}
                className="flex items-center gap-1.5"
                data-testid={`install-status-filter-${g.status}`}
                title={`Print hatch: ${INSTALL_STATUS_HATCHES[g.status].label}`}
              >
                <span aria-hidden className="inline-block size-3 rounded-sm border border-(--mutiny-control-border)" style={{ background: installFilterSwatch(g.status) }} />
                <span>{g.label}</span>
                <span className="tabular-nums text-(--mutiny-muted)">{g.elementIds.length}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-(--mutiny-muted)">
          Recorded status on the day, against the 4D plan. Late means its stage was due done with no install. Other elements keep their own look. {savedView ? 'Save to view to keep this filter and print monochrome hatches on drawings.' : 'On screen only; save an installed-status filter on a view to print monochrome hatches on drawings.'}
        </p>
      </Card>
    </div>
  )
}
