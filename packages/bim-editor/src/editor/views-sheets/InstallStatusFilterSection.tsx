'use client'

import {
  INSTALL_FILTER_CLASSES,
  INSTALL_FILTER_LABELS,
  INSTALL_STATUS_HATCHES,
  INSTALL_STATUS_VIEW_MODES,
  isPlannedDate,
  type InstallFilterClass,
  type InstallStatusViewMode,
  type ViewInstallStatusFilter,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { installFilterSwatch } from '../construction/InstallStatusFilterBar'

const MODE_LABELS: Readonly<Record<InstallStatusViewMode, string>> = {
  show: 'Show',
  halftone: 'Halftone',
  hide: 'Hide',
}

export interface InstallStatusFilterSectionProps {
  readonly value: ViewInstallStatusFilter | undefined
  readonly defaultDate: string
  readonly canEdit: boolean
  readonly disabledHint?: string
  readonly onChange: (next: ViewInstallStatusFilter | null, label: string) => void
}

/**
 * View Properties section for `ViewProps.installStatusFilter` (#2291):
 * saves an installed-status filter (date, per-status Show/Halftone/Hide,
 * unclassed element mode, and monochrome drawing hatches) on the view.
 */
export function InstallStatusFilterSection({
  value,
  defaultDate,
  canEdit,
  disabledHint,
  onChange,
}: InstallStatusFilterSectionProps) {
  const active = value !== undefined
  const date = value?.on ?? defaultDate
  const hatch = value?.hatch !== false
  const other: InstallStatusViewMode = value?.other ?? 'show'

  const update = (patch: Partial<ViewInstallStatusFilter>, label: string) => {
    const next: ViewInstallStatusFilter = {
      on: patch.on ?? date,
      ...(patch.display !== undefined ? { display: patch.display } : value?.display ? { display: value.display } : {}),
      ...(patch.other !== undefined ? { other: patch.other } : value?.other ? { other: value.other } : {}),
      hatch: patch.hatch !== undefined ? patch.hatch : hatch,
    }
    onChange(next, label)
  }

  const setClassMode = (cls: InstallFilterClass, mode: InstallStatusViewMode) => {
    const nextDisplay: Partial<Record<InstallFilterClass, InstallStatusViewMode>> = { ...(value?.display ?? {}) }
    if (mode === 'show') delete nextDisplay[cls]
    else nextDisplay[cls] = mode
    update({ display: nextDisplay }, `set ${INSTALL_FILTER_LABELS[cls].toLowerCase()} to ${mode}`)
  }

  return (
    <div className="flex flex-col gap-2" data-testid="vp-install-status-section">
      <Field orientation="horizontal">
        <Checkbox
          id="vp-install-status-enabled"
          data-testid="vp-install-status-enabled"
          checked={active}
          disabled={!canEdit}
          onCheckedChange={(checked) => {
            if (checked === true) {
              const initialDate = isPlannedDate(defaultDate) ? defaultDate : '2026-12-20'
              onChange({ on: initialDate, hatch: true }, 'enable installed-status filter')
            } else {
              onChange(null, 'clear installed-status filter')
            }
          }}
        />
        <FieldContent>
          <FieldLabel htmlFor="vp-install-status-enabled" className="font-normal">
            Filter by installed status
          </FieldLabel>
          <FieldDescription className="text-xs">
            {disabledHint ?? 'Colours the live model from the theme and hatches printed drawings in black and white by recorded install status.'}
          </FieldDescription>
        </FieldContent>
      </Field>

      {active && (
        <>
          <Field className="gap-1">
            <FieldLabel className="text-xs" htmlFor="vp-install-status-date">
              Installed as of
            </FieldLabel>
            <Input
              id="vp-install-status-date"
              data-testid="vp-install-status-date"
              type="date"
              className="h-8"
              value={date}
              disabled={!canEdit}
              onChange={(event) => {
                const nextDate = event.target.value
                if (isPlannedDate(nextDate)) update({ on: nextDate }, `set installed-status date to ${nextDate}`)
              }}
            />
          </Field>

          <Field orientation="horizontal">
            <Checkbox
              id="vp-install-status-hatch"
              data-testid="vp-install-status-hatch"
              checked={hatch}
              disabled={!canEdit}
              onCheckedChange={(checked) => update({ hatch: checked === true }, checked === true ? 'enable status print hatches' : 'disable status print hatches')}
            />
            <FieldContent>
              <FieldLabel htmlFor="vp-install-status-hatch" className="font-normal">
                Print monochrome status hatches
              </FieldLabel>
              <FieldDescription className="text-xs">
                Distinguishes progress on black-and-white drawings and PDFs without colour.
              </FieldDescription>
            </FieldContent>
          </Field>

          <div className="flex flex-col gap-1.5 pt-0.5" data-testid="vp-install-status-classes">
            {INSTALL_FILTER_CLASSES.map((cls) => {
              const mode: InstallStatusViewMode = value?.display?.[cls] ?? 'show'
              const hatchLabel = INSTALL_STATUS_HATCHES[cls].label
              return (
                <div key={cls} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden
                      className="inline-block size-3 shrink-0 rounded-sm border border-(--mutiny-control-border)"
                      style={{ background: installFilterSwatch(cls) }}
                    />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{INSTALL_FILTER_LABELS[cls]}</div>
                      {hatch && <div className="truncate text-[11px] text-muted-foreground">{hatchLabel}</div>}
                    </div>
                  </div>
                  <Select
                    value={mode}
                    disabled={!canEdit}
                    onValueChange={(v) => {
                      if (INSTALL_STATUS_VIEW_MODES.includes(v as InstallStatusViewMode)) {
                        setClassMode(cls, v as InstallStatusViewMode)
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-24" data-testid={`vp-install-status-mode-${cls}`} aria-label={`${INSTALL_FILTER_LABELS[cls]} display`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {INSTALL_STATUS_VIEW_MODES.map((m) => (
                          <SelectItem key={m} value={m}>
                            {MODE_LABELS[m]}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              )
            })}

            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-t pt-1.5 text-xs">
              <div className="min-w-0">
                <div className="truncate font-medium">Unstaged elements</div>
                <div className="truncate text-[11px] text-muted-foreground">Not in a stage and no record</div>
              </div>
              <Select
                value={other}
                disabled={!canEdit}
                onValueChange={(v) => {
                  if (INSTALL_STATUS_VIEW_MODES.includes(v as InstallStatusViewMode)) {
                    update({ other: v as InstallStatusViewMode }, `set unstaged elements to ${v}`)
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-24" data-testid="vp-install-status-mode-other" aria-label="Unstaged elements display">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {INSTALL_STATUS_VIEW_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {MODE_LABELS[m]}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </div>

          <Button
            size="sm"
            variant="ghost"
            className="w-full"
            disabled={!canEdit}
            data-testid="vp-install-status-clear"
            onClick={() => onChange(null, 'clear installed-status filter')}
          >
            Clear installed-status filter
          </Button>
        </>
      )}
    </div>
  )
}
