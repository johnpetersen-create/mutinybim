'use client'

import { useEffect, useState } from 'react'
import { Check, CircleAlert, Plus, Stamp, Trash2 } from 'lucide-react'
import type { SurfaceDecal, SurfaceDecalKind } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../ui/dialog'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { ScrollArea } from '../../ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/select'
import { Separator } from '../../ui/separator'

export interface DecalPlacementDialogProps {
  /** Controlled open state (optional; defaults to uncontrolled internal state). */
  readonly open?: boolean
  /** Callback when the dialog open state changes. */
  readonly onOpenChange?: (open: boolean) => void
  /** Hide the inline status-bar trigger button when opened from an external menu/popover. */
  readonly hideTrigger?: boolean
  readonly decals: readonly SurfaceDecal[]
  readonly disabled?: boolean
  readonly className?: string
  readonly onSaveDecals: (decals: readonly SurfaceDecal[]) => void
}

type DecalOrientationPreset =
  | 'wall_south'
  | 'wall_north'
  | 'wall_east'
  | 'wall_west'
  | 'floor_up'

interface OrientationPresetSpec {
  readonly label: string
  readonly normal: { readonly x: number; readonly y: number; readonly z: number }
}

const DECAL_KINDS: readonly SurfaceDecalKind[] = [
  'signage',
  'artwork',
  'marking',
  'pavement',
  'custom',
]

const DECAL_KIND_LABELS: Readonly<Record<SurfaceDecalKind, string>> = {
  signage: 'Signage',
  artwork: 'Artwork',
  marking: 'Marking',
  pavement: 'Pavement',
  custom: 'Custom',
}

const ORIENTATION_PRESET_KEYS: readonly DecalOrientationPreset[] = [
  'wall_south',
  'wall_north',
  'wall_east',
  'wall_west',
  'floor_up',
]

const ORIENTATION_PRESETS: Readonly<Record<DecalOrientationPreset, OrientationPresetSpec>> = {
  wall_south: { label: 'South Wall (0, -1, 0)', normal: { x: 0, y: -1, z: 0 } },
  wall_north: { label: 'North Wall (0, 1, 0)', normal: { x: 0, y: 1, z: 0 } },
  wall_east: { label: 'East Wall (1, 0, 0)', normal: { x: 1, y: 0, z: 0 } },
  wall_west: { label: 'West Wall (-1, 0, 0)', normal: { x: -1, y: 0, z: 0 } },
  floor_up: { label: 'Floor Up (0, 0, 1)', normal: { x: 0, y: 0, z: 1 } },
}

const SAFE_DECAL_URI_RE =
  /^(?:preset:[a-z0-9][a-z0-9._-]{0,63}|https:\/\/[^\s]+|\/[^\s]+|data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+)$/

const DEFAULT_URI = 'preset:signage'
const DEFAULT_POS_X = '0'
const DEFAULT_POS_Y = '0'
const DEFAULT_POS_Z = '1.5'
const DEFAULT_WIDTH_M = '1.2'
const DEFAULT_HEIGHT_M = '0.6'

function isSurfaceDecalKind(value: string): value is SurfaceDecalKind {
  return (DECAL_KINDS as readonly string[]).includes(value)
}

function isDecalOrientationPreset(value: string): value is DecalOrientationPreset {
  return (ORIENTATION_PRESET_KEYS as readonly string[]).includes(value)
}

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function metresToMm(metres: number): number {
  const mm = Math.round(metres * 1_000_000) / 1000
  return mm === 0 ? 0 : mm
}

function formatMetresFromMm(mm: number): string {
  const metres = mm / 1000
  if (!Number.isFinite(metres)) return '0'
  return Number(metres.toFixed(2)).toString()
}

function makeUniqueDecalId(label: string, existing: readonly SurfaceDecal[]): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const base = slug.length > 0 ? `decal-${slug}` : 'decal'
  const used = new Set(existing.map((item) => item.id))
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1
  }
  return `${base}-${suffix}`
}

/**
 * Compact Decals trigger + modal dialog for inspecting, adding, and removing
 * projected 3D surface decals (signage, artwork, markings, pavement graphics).
 */
export function DecalPlacementDialog({
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
  decals,
  disabled = false,
  className,
  onSaveDecals,
}: DecalPlacementDialogProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isOpen = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen
  const [draftDecals, setDraftDecals] = useState<readonly SurfaceDecal[]>(() => [...decals])

  // New decal form state
  const [labelInput, setLabelInput] = useState('')
  const [kind, setKind] = useState<SurfaceDecalKind>('signage')
  const [orientation, setOrientation] = useState<DecalOrientationPreset>('wall_south')
  const [uriInput, setUriInput] = useState(DEFAULT_URI)
  const [posXInput, setPosXInput] = useState(DEFAULT_POS_X)
  const [posYInput, setPosYInput] = useState(DEFAULT_POS_Y)
  const [posZInput, setPosZInput] = useState(DEFAULT_POS_Z)
  const [widthInput, setWidthInput] = useState(DEFAULT_WIDTH_M)
  const [heightInput, setHeightInput] = useState(DEFAULT_HEIGHT_M)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) {
      setDraftDecals([...decals])
      setFormError(null)
    }
  }, [isOpen, decals])

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setDraftDecals([...decals])
      setFormError(null)
    }
    if (controlledOpen === undefined) {
      setUncontrolledOpen(next)
    }
    onOpenChange?.(next)
  }

  const handleAddDecal = () => {
    const trimmedLabel = labelInput.trim()
    if (trimmedLabel.length === 0) {
      setFormError('Enter a label for the surface decal.')
      return
    }

    const trimmedUri = uriInput.trim()
    if (!SAFE_DECAL_URI_RE.test(trimmedUri)) {
      setFormError(
        'Image URI must be preset:<slug>, https://, /-relative, or a base64 image data URI.',
      )
      return
    }

    const posX = parseFiniteNumber(posXInput)
    const posY = parseFiniteNumber(posYInput)
    const posZ = parseFiniteNumber(posZInput)
    if (posX === null || posY === null || posZ === null) {
      setFormError('Enter finite X, Y, and Z positions in metres.')
      return
    }

    const widthM = parseFiniteNumber(widthInput)
    const heightM = parseFiniteNumber(heightInput)
    if (widthM === null || widthM <= 0 || heightM === null || heightM <= 0) {
      setFormError('Width and height must be positive numbers in metres.')
      return
    }

    const preset = ORIENTATION_PRESETS[orientation]
    const nextDecal: SurfaceDecal = {
      id: makeUniqueDecalId(trimmedLabel, draftDecals),
      label: trimmedLabel,
      kind,
      imageUri: trimmedUri,
      positionMm: {
        x: metresToMm(posX),
        y: metresToMm(posY),
        z: metresToMm(posZ),
      },
      normal: { ...preset.normal },
      widthMm: metresToMm(widthM),
      heightMm: metresToMm(heightM),
    }

    setDraftDecals((prev) => [...prev, nextDecal])
    setLabelInput('')
    setFormError(null)
  }

  const handleRemoveDecal = (decalId: string) => {
    setDraftDecals((prev) => prev.filter((item) => item.id !== decalId))
  }

  const handleSave = () => {
    onSaveDecals(draftDecals)
    handleOpenChange(false)
  }

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      {!hideTrigger && (
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            className={cn('h-7 gap-1.5 px-2.5 text-xs', className)}
            data-testid="decal-placement-trigger"
            title="Place and manage projected 3D surface decals"
          >
            <Stamp data-icon="inline-start" />
            Decals
          </Button>
        </DialogTrigger>
      )}

      <DialogContent
        className="border-border bg-popover text-foreground sm:max-w-xl"
        data-testid="decal-placement-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Stamp className="size-4 text-muted-foreground" />
            Surface Decals
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Manage projected signage, artwork, and markings placed on building and site surfaces.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {/* Placed decals list */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">Placed Decals</span>
              <Badge variant="outline" className="tabular-nums">
                {draftDecals.length}
              </Badge>
            </div>

            {draftDecals.length === 0 ? (
              <div className="rounded-md border border-border bg-muted px-3 py-4 text-center text-xs text-muted-foreground">
                No surface decals placed yet.
              </div>
            ) : (
              <ScrollArea className="max-h-44 rounded-md border border-border bg-muted">
                <div className="flex flex-col gap-1.5 p-2">
                  {draftDecals.map((decal) => {
                    const displayLabel = decal.label?.trim() || decal.id
                    const decalKind = decal.kind ?? 'custom'
                    return (
                      <div
                        key={decal.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2"
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {displayLabel}
                            </span>
                            <Badge variant="secondary" className="capitalize">
                              {decalKind}
                            </Badge>
                          </div>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {formatMetresFromMm(decal.widthMm)} ×{' '}
                            {formatMetresFromMm(decal.heightMm)} m
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove decal ${displayLabel}`}
                          onClick={() => handleRemoveDecal(decal.id)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    )
                  })}
                </div>
              </ScrollArea>
            )}
          </div>

          <Separator />

          {/* Add Surface Decal form */}
          <div className="flex flex-col gap-3">
            <span className="text-xs font-semibold text-foreground">Add Surface Decal</span>

            <div className="grid grid-cols-2 gap-3">
              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-label-input"
                  className="text-xs font-medium text-foreground"
                >
                  Label
                </FieldLabel>
                <Input
                  id="decal-label-input"
                  type="text"
                  placeholder="Main Entrance Sign"
                  value={labelInput}
                  onChange={(e) => setLabelInput(e.target.value)}
                  data-testid="decal-label-input"
                />
              </Field>

              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-kind-select"
                  className="text-xs font-medium text-foreground"
                >
                  Kind
                </FieldLabel>
                <Select
                  value={kind}
                  onValueChange={(next) => {
                    if (isSurfaceDecalKind(next)) setKind(next)
                  }}
                >
                  <SelectTrigger
                    id="decal-kind-select"
                    size="sm"
                    aria-label="Decal kind"
                    data-testid="decal-kind-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {DECAL_KINDS.map((k) => (
                        <SelectItem key={k} value={k} className="text-xs">
                          {DECAL_KIND_LABELS[k]}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-orientation-select"
                  className="text-xs font-medium text-foreground"
                >
                  Surface Orientation
                </FieldLabel>
                <Select
                  value={orientation}
                  onValueChange={(next) => {
                    if (isDecalOrientationPreset(next)) setOrientation(next)
                  }}
                >
                  <SelectTrigger
                    id="decal-orientation-select"
                    size="sm"
                    aria-label="Surface orientation"
                    data-testid="decal-orientation-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {ORIENTATION_PRESET_KEYS.map((presetKey) => (
                        <SelectItem key={presetKey} value={presetKey} className="text-xs">
                          {ORIENTATION_PRESETS[presetKey].label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-uri-input"
                  className="text-xs font-medium text-foreground"
                >
                  Image URI / Preset
                </FieldLabel>
                <Input
                  id="decal-uri-input"
                  type="text"
                  placeholder="preset:signage"
                  value={uriInput}
                  onChange={(e) => setUriInput(e.target.value)}
                  data-testid="decal-uri-input"
                />
              </Field>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-pos-x"
                  className="text-xs font-medium text-foreground"
                >
                  Position X (m)
                </FieldLabel>
                <Input
                  id="decal-pos-x"
                  type="number"
                  step="any"
                  value={posXInput}
                  onChange={(e) => setPosXInput(e.target.value)}
                  data-testid="decal-pos-x"
                />
              </Field>

              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-pos-y"
                  className="text-xs font-medium text-foreground"
                >
                  Position Y (m)
                </FieldLabel>
                <Input
                  id="decal-pos-y"
                  type="number"
                  step="any"
                  value={posYInput}
                  onChange={(e) => setPosYInput(e.target.value)}
                  data-testid="decal-pos-y"
                />
              </Field>

              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-pos-z"
                  className="text-xs font-medium text-foreground"
                >
                  Position Z (m)
                </FieldLabel>
                <Input
                  id="decal-pos-z"
                  type="number"
                  step="any"
                  value={posZInput}
                  onChange={(e) => setPosZInput(e.target.value)}
                  data-testid="decal-pos-z"
                />
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-width"
                  className="text-xs font-medium text-foreground"
                >
                  Width (m)
                </FieldLabel>
                <Input
                  id="decal-width"
                  type="number"
                  step="any"
                  min={0.01}
                  value={widthInput}
                  onChange={(e) => setWidthInput(e.target.value)}
                  data-testid="decal-width"
                />
              </Field>

              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="decal-height"
                  className="text-xs font-medium text-foreground"
                >
                  Height (m)
                </FieldLabel>
                <Input
                  id="decal-height"
                  type="number"
                  step="any"
                  min={0.01}
                  value={heightInput}
                  onChange={(e) => setHeightInput(e.target.value)}
                  data-testid="decal-height"
                />
              </Field>
            </div>

            {formError ? (
              <Alert variant="destructive" data-testid="decal-form-error">
                <CircleAlert />
                <AlertTitle>Invalid surface decal</AlertTitle>
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="flex items-center justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleAddDecal}
                data-testid="decal-add-btn"
              >
                <Plus data-icon="inline-start" />
                Add Decal
              </Button>
            </div>
          </div>
        </div>

        <Separator />

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleOpenChange(false)}
            data-testid="decal-cancel-btn"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={handleSave}
            data-testid="decal-save-btn"
          >
            <Check data-icon="inline-start" />
            Save Decals
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
