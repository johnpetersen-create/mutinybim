import { parseLengthText, type UnitSystem } from '@permitzip/bim-kernel'

const MM_PER_FT = 304.8
const METRIC_WRITTEN = /\d\s*(?:mm|cm|m)\s*$/i

/**
 * Feet as typed: `2`, `-1.5`, `2'6"`, `2 ft 6 in`, `30"`. A length written in
 * millimetres, centimetres or metres (`600 mm`, `2.4 m`) reads too. Null when
 * it doesn't read as a length.
 */
export function parseFeet(text: string): number | null {
  const num = String.raw`(\d+(?:\.\d+)?)`
  const sign = String.raw`^\s*([+-])?\s*`
  const feetInches = new RegExp(`${sign}${num}\\s*(?:'|ft)\\s*(?:${num}\\s*(?:"|in))?\\s*$`, 'i').exec(text)
  const inches = new RegExp(`${sign}${num}\\s*(?:"|in)\\s*$`, 'i').exec(text)
  const bare = new RegExp(`${sign}${num}\\s*$`).exec(text)
  const ft = feetInches ? Number(feetInches[2]) + Number(feetInches[3] ?? 0) / 12 : inches ? Number(inches[2]) / 12 : bare ? Number(bare[2]) : null
  if (ft === null) {
    const mm = METRIC_WRITTEN.test(text) ? parseLengthText(text.trim().toLowerCase(), 'metric') : null
    return mm === null ? null : mm / MM_PER_FT
  }
  return (feetInches ?? inches ?? bare)?.[1] === '-' ? -ft : ft
}

/**
 * A typed length in mm, in the model's units: a bare number is feet in an
 * imperial model (as `parseFeet` reads it) and millimetres in a metric one;
 * a written unit always wins. Null when it doesn't read as a length.
 */
export function parseLengthMm(text: string, units: UnitSystem = 'imperial'): number | null {
  if (units === 'metric') return parseLengthText(text, 'metric')
  const ft = parseFeet(text)
  return ft === null ? null : ft * MM_PER_FT
}
