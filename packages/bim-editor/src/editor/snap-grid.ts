import { useEffect, useSyncExternalStore } from 'react'

/**
 * Configurable plan / drag / route snap grid increment, persisted per user in
 * `localStorage` and shared across the 3D canvas, drawings, routing panel,
 * ribbon, and bottom status bar.
 *
 * `0` means Off / Free (rounds to 1 mm without jumping in coarse increments).
 */

const MM_PER_IN = 25.4

export interface SnapGridOption {
  readonly mm: number
  readonly label: string
  readonly shortLabel: string
}

export const SNAP_GRID_OPTIONS: readonly [SnapGridOption, ...SnapGridOption[]] = [
  { mm: 0, label: 'Off (1 mm free)', shortLabel: 'Off' },
  { mm: 0.5 * MM_PER_IN, label: '1/2" (12.7 mm)', shortLabel: '1/2"' },
  { mm: 1 * MM_PER_IN, label: '1" (25.4 mm · default)', shortLabel: '1"' },
  { mm: 2 * MM_PER_IN, label: '2" (50.8 mm)', shortLabel: '2"' },
  { mm: 3 * MM_PER_IN, label: '3" (76.2 mm)', shortLabel: '3"' },
  { mm: 6 * MM_PER_IN, label: '6" (152.4 mm)', shortLabel: '6"' },
  { mm: 12 * MM_PER_IN, label: '12" (304.8 mm)', shortLabel: '12"' },
] as const

/** Default snap increment (1" = 25.4 mm) for fine MEP positioning without coarse jumps. */
export const DEFAULT_SNAP_GRID_MM = 1 * MM_PER_IN

const STORAGE_PREFIX = 'mutinybim:snap-grid-mm:v1:'

function storageKey(userId?: string): string {
  return `${STORAGE_PREFIX}${userId?.trim() || 'default'}`
}

function isValidSnapMm(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10000
}

/** Human-readable short label for any snap step in mm (`0` -> `Off`, `25.4` -> `1"`). */
export function snapGridLabel(stepMm: number): string {
  if (!Number.isFinite(stepMm) || stepMm <= 0) return 'Off'
  const match = SNAP_GRID_OPTIONS.find((opt) => opt.mm > 0 && Math.abs(opt.mm - stepMm) < 0.05)
  if (match) return match.shortLabel
  const inches = stepMm / MM_PER_IN
  if (Math.abs(inches - Math.round(inches)) < 0.01) return `${Math.round(inches)}"`
  return `${Math.round(stepMm)} mm`
}

/** Concise status-line suffix surfacing the active snap increment and Alt free-move override during drags. */
export function snapDragHint(stepMm: number, altFree = false): string {
  if (altFree) return 'Free move (Alt held)'
  if (!Number.isFinite(stepMm) || stepMm <= 0) return 'Snap: Off (1 mm)'
  return `Snap: ${snapGridLabel(stepMm)} — hold Alt for free move`
}

/**
 * Snap a scalar length/coordinate (mm) to `stepMm`.
 * When `stepMm <= 0` (Free), rounds cleanly to the nearest 1 mm without
 * jumping in 6" or 12" increments.
 */
export function snapToIncrement(value: number, stepMm: number): number {
  if (!Number.isFinite(value)) return 0
  if (!Number.isFinite(stepMm) || stepMm <= 0) return Math.round(value) || 0
  return (Math.round(Math.round(value / stepMm) * stepMm * 1000) / 1000) || 0
}

/** Read a user's persisted snap increment from `localStorage`, defaulting to 1" (25.4 mm). */
export function readSnapGridMm(userId?: string): number {
  try {
    const raw = localStorage.getItem(storageKey(userId))
    if (raw === null) return DEFAULT_SNAP_GRID_MM
    const parsed = Number(raw)
    return isValidSnapMm(parsed) ? parsed : DEFAULT_SNAP_GRID_MM
  } catch {
    return DEFAULT_SNAP_GRID_MM
  }
}

/** Persist a user's snap increment to `localStorage`. */
export function writeSnapGridMm(mm: number, userId?: string): void {
  if (!isValidSnapMm(mm)) return
  try {
    localStorage.setItem(storageKey(userId), String(mm))
  } catch {
    // Private browsing or unavailable storage: keep in-memory state only.
  }
}

let currentSnapGridMm: number = DEFAULT_SNAP_GRID_MM
let activeUserId: string | undefined
const listeners = new Set<() => void>()

function emit(): void {
  for (const fn of listeners) fn()
}

export function getSnapGridMm(): number {
  return currentSnapGridMm
}

export function subscribeSnapGridMm(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function initSnapGridForUser(userId?: string): number {
  activeUserId = userId
  const next = readSnapGridMm(userId)
  if (next !== currentSnapGridMm) {
    currentSnapGridMm = next
    emit()
  }
  return currentSnapGridMm
}

export function setSnapGridMm(mm: number, userId?: string): void {
  if (!isValidSnapMm(mm)) return
  const targetUser = userId ?? activeUserId
  writeSnapGridMm(mm, targetUser)
  if (mm === currentSnapGridMm) return
  currentSnapGridMm = mm
  emit()
}

/** Cycle through the preset increments (`Off` -> `1/2"` -> `1"` -> `2"` -> `3"` -> `6"` -> `12"` -> `Off`). */
export function cycleSnapGridMm(userId?: string): number {
  const idx = SNAP_GRID_OPTIONS.findIndex((o) => Math.abs(o.mm - currentSnapGridMm) < 0.05)
  const next = SNAP_GRID_OPTIONS[(idx + 1) % SNAP_GRID_OPTIONS.length] ?? SNAP_GRID_OPTIONS[0]
  setSnapGridMm(next.mm, userId)
  return next.mm
}

export function useSnapGridMm(userId?: string): number {
  useEffect(() => {
    if (userId !== undefined) initSnapGridForUser(userId)
  }, [userId])
  return useSyncExternalStore(subscribeSnapGridMm, getSnapGridMm, () => DEFAULT_SNAP_GRID_MM)
}

// ------------------------------------------------------------------ angle snap

/**
 * Configurable routing / drafting angle snap mode, persisted per user in
 * `localStorage` and shared across the 3D canvas, Route panel, Route/Views/Modify
 * ribbon, and bottom status bar beside the linear snap increment.
 */
export type AngleSnapMode = '90' | '45' | 'free'

export interface AngleSnapOption {
  readonly mode: AngleSnapMode
  readonly label: string
  readonly shortLabel: string
  /** Snap step in degrees (`null` = free / any angle). */
  readonly stepDeg: number | null
}

export const ANGLE_SNAP_OPTIONS: readonly [AngleSnapOption, ...AngleSnapOption[]] = [
  { mode: '90', label: '90° (orthogonal)', shortLabel: '90°', stepDeg: 90 },
  { mode: '45', label: '45° (default)', shortLabel: '45°', stepDeg: 45 },
  { mode: 'free', label: 'Free (any angle)', shortLabel: 'Free', stepDeg: null },
] as const

export const DEFAULT_ANGLE_SNAP: AngleSnapMode = '45'

const ANGLE_STORAGE_PREFIX = 'mutinybim:angle-snap:v1:'

function angleStorageKey(userId?: string): string {
  return `${ANGLE_STORAGE_PREFIX}${userId?.trim() || 'default'}`
}

export function isAngleSnapMode(value: unknown): value is AngleSnapMode {
  return value === '90' || value === '45' || value === 'free'
}

/** Human-readable short label for an angle snap mode (`90°`, `45°`, `Free`). */
export function angleSnapLabel(mode: AngleSnapMode): string {
  const match = ANGLE_SNAP_OPTIONS.find((opt) => opt.mode === mode)
  return match ? match.shortLabel : '45°'
}

/**
 * Snap a 2D target point `raw` relative to `from` according to `mode` (`90°`, `45°`, or `Free`)
 * and linear snap increment `gridMm` (`0` = 1 mm free), respecting an optional working angle (`workAngleDeg`).
 */
export function snapAngleHeading(
  from: { readonly x: number; readonly y: number },
  raw: { readonly x: number; readonly y: number },
  mode: AngleSnapMode,
  gridMm: number = DEFAULT_SNAP_GRID_MM,
  workAngleDeg = 0,
): { readonly x: number; readonly y: number } {
  const rad = (workAngleDeg * Math.PI) / 180
  const cosW = Math.cos(rad)
  const sinW = Math.sin(rad)
  const vx = raw.x - from.x
  const vy = raw.y - from.y
  // Transform delta into the working frame
  const lx = vx * cosW + vy * sinW
  const ly = -vx * sinW + vy * cosW
  const len = Math.hypot(lx, ly)
  if (len < 1e-6) return { x: from.x, y: from.y }
  const rawAngle = Math.atan2(ly, lx)
  let snappedAngle = rawAngle
  if (mode === '90') {
    const step = Math.PI / 2
    snappedAngle = Math.round(rawAngle / step) * step
  } else if (mode === '45') {
    const step = Math.PI / 4
    snappedAngle = Math.round(rawAngle / step) * step
  }
  const ux = Math.round(Math.cos(snappedAngle) * 1e9) / 1e9
  const uy = Math.round(Math.sin(snappedAngle) * 1e9) / 1e9
  const rawAlong = lx * ux + ly * uy
  const along = gridMm <= 0 ? Math.max(1, Math.round(rawAlong)) : Math.max(gridMm, Math.round(rawAlong / gridMm) * gridMm)
  // Transform unit vector back into model coordinates
  const wx = ux * cosW - uy * sinW
  const wy = ux * sinW + uy * cosW
  return {
    x: Math.round((from.x + wx * along) * 1000) / 1000 || 0,
    y: Math.round((from.y + wy * along) * 1000) / 1000 || 0,
  }
}

export function readAngleSnap(userId?: string): AngleSnapMode {
  try {
    const raw = localStorage.getItem(angleStorageKey(userId))
    return isAngleSnapMode(raw) ? raw : DEFAULT_ANGLE_SNAP
  } catch {
    return DEFAULT_ANGLE_SNAP
  }
}

export function writeAngleSnap(mode: AngleSnapMode, userId?: string): void {
  if (!isAngleSnapMode(mode)) return
  try {
    localStorage.setItem(angleStorageKey(userId), mode)
  } catch {
    // Private browsing or unavailable storage: keep in-memory state only.
  }
}

let currentAngleSnap: AngleSnapMode = DEFAULT_ANGLE_SNAP
let activeAngleUserId: string | undefined
const angleListeners = new Set<() => void>()

function emitAngle(): void {
  for (const fn of angleListeners) fn()
}

export function getAngleSnap(): AngleSnapMode {
  return currentAngleSnap
}

export function subscribeAngleSnap(listener: () => void): () => void {
  angleListeners.add(listener)
  return () => angleListeners.delete(listener)
}

export function initAngleSnapForUser(userId?: string): AngleSnapMode {
  activeAngleUserId = userId
  const next = readAngleSnap(userId)
  if (next !== currentAngleSnap) {
    currentAngleSnap = next
    emitAngle()
  }
  return currentAngleSnap
}

export function setAngleSnap(mode: AngleSnapMode, userId?: string): void {
  if (!isAngleSnapMode(mode)) return
  const targetUser = userId ?? activeAngleUserId
  writeAngleSnap(mode, targetUser)
  if (mode === currentAngleSnap) return
  currentAngleSnap = mode
  emitAngle()
}

/** Cycle through the angle snap modes (`90°` -> `45°` -> `Free` -> `90°`). */
export function cycleAngleSnap(userId?: string): AngleSnapMode {
  const idx = ANGLE_SNAP_OPTIONS.findIndex((o) => o.mode === currentAngleSnap)
  const next = ANGLE_SNAP_OPTIONS[(idx + 1) % ANGLE_SNAP_OPTIONS.length] ?? ANGLE_SNAP_OPTIONS[0]
  setAngleSnap(next.mode, userId)
  return next.mode
}

export function useAngleSnap(userId?: string): AngleSnapMode {
  useEffect(() => {
    if (userId !== undefined) initAngleSnapForUser(userId)
  }, [userId])
  return useSyncExternalStore(subscribeAngleSnap, getAngleSnap, () => DEFAULT_ANGLE_SNAP)
}
