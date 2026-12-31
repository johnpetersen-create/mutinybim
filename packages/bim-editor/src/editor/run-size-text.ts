import { inchesOfDn, nominalDn, type RunSize, type UnitSystem } from '@permitzip/bim-kernel'
import { parseLengthMm } from './parse-feet'
import { MM_PER_IN } from './placement'

/** Stored sizes keep microns, so an inch size typed as 14 stays exactly 355.6 mm. */
const stored = (mm: number) => Math.round(mm * 1000) / 1000

/** The unit a duct size field is typed in. */
export function sizeUnit(units: UnitSystem): 'mm' | 'in' {
  return units === 'metric' ? 'mm' : 'in'
}

/** The unit a run's size field is typed in: a metric pipe goes by its DN. Conduit is named by its inch trade size in both, as `sizeLabel` prints it. */
export function runSizeUnit(shape: RunSize['shape'], units: UnitSystem): 'mm' | 'in' | 'DN' {
  if (shape === 'conduit') return 'in'
  return shape === 'pipe' && units === 'metric' ? 'DN' : sizeUnit(units)
}

/** A duct width, height or diameter as its field shows it: a bare number of millimetres or inches. */
export function sizeFieldText(mm: number, units: UnitSystem): string {
  return units === 'metric' ? String(Math.round(mm * 10) / 10) : String(Math.round((mm / MM_PER_IN) * 100) / 100)
}

/** A typed duct size in mm, or null. A bare number is in the model's units; a metric field takes a written unit too (`0.4 m`, `16"`). */
export function readSizeMm(text: string, units: UnitSystem): number | null {
  const mm = units === 'metric' ? parseLengthMm(text, 'metric') : Number(text) * MM_PER_IN
  return mm !== null && mm > 0 && Number.isFinite(mm) ? stored(mm) : null
}

/** A pipe's nominal size as its field shows it: `3` in inches, `80` (its DN) in a metric model. */
export function pipeFieldText(nominalMm: number, units: UnitSystem): string {
  return units === 'metric' ? String(nominalDn(nominalMm)) : sizeFieldText(nominalMm, units)
}

/**
 * A typed nominal pipe size in mm, or null. In a metric model a bare number is
 * a DN, so `80` is the 3" pipe (stored as 76.2), not an 80 mm one; a number no
 * inch size goes by (`110`) is its own millimetres, and a written unit wins.
 */
export function readPipeMm(text: string, units: UnitSystem): number | null {
  if (units !== 'metric') return readSizeMm(text, units)
  const dn = /^\s*(?:DN\s*)?(\d+(?:\.\d+)?)\s*$/i.exec(text)
  if (!dn) return readSizeMm(text, units)
  const inches = inchesOfDn(Number(dn[1]))
  return readSizeMm(inches === null ? String(dn[1]) : `${inches * MM_PER_IN} mm`, units)
}
