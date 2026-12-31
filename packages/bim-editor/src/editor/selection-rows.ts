import { areaText, headlineKindValue, lengthText, type BimElement, type UnitSystem } from '@permitzip/bim-kernel'
import { feetText } from './placement'

const MM_PER_INCH = 25.4

/** The kind's headline value with the label and unit its add-on gives it; `prefix` for a root kind's total. */
function headlineRow(el: BimElement, prefix = ''): [string, string] {
  const h = headlineKindValue(el)
  const label = h ? h.spec.label : 'Value'
  return [prefix ? `${prefix}${label.toLowerCase()}` : label, h ? `${Math.round(h.value)} ${h.spec.unit}` : '—']
}

/** A run profile's size: whole inches (`14" × 10"`, `12" round`), or millimetres in a metric model (`356 × 254 mm`, `305 mm round`). */
export function profileSizeText(profile: { readonly shape: string; readonly width?: number; readonly height?: number; readonly diameter?: number }, units: UnitSystem = 'imperial'): string {
  if (units === 'metric') {
    if (profile.shape === 'rect') return `${lengthText(profile.width ?? 0, 'metric').replace(/ mm$/, '')} × ${lengthText(profile.height ?? 0, 'metric')}`
    return `${lengthText(profile.diameter ?? 0, 'metric')} round`
  }
  return profile.shape === 'rect' ? `${Math.round((profile.width ?? 0) / MM_PER_INCH)}" × ${Math.round((profile.height ?? 0) / MM_PER_INCH)}"` : `${Math.round((profile.diameter ?? 0) / MM_PER_INCH)}" round`
}

/** The Selection panel's title and rows for an element with no Inspector of its own, lengths in the model's units. */
export function selectionRows(el: BimElement, units: UnitSystem = 'imperial'): { title: string; rows: [string, string][] } {
  switch (el.kind) {
    case 'duct_segment': {
      const length = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y)
      return { title: 'Supply air run', rows: [['Size', profileSizeText(el.profile, units)], ['Length', feetText(length, units)], headlineRow(el), ['Element', el.id]] }
    }
    case 'tap':
      return { title: 'Branch takeoff', rows: [['Position on trunk', `${feetText(el.s, units)} from start`], ['Element', el.id]] }
    case 'elbow':
      return { title: 'Elbow', rows: [['Element', el.id]] }
    case 'terminal':
      return { title: `Diffuser ${el.mark}`, rows: [['Type', el.typeName], headlineRow(el), ['Element', el.id]] }
    case 'equipment':
      return { title: `${el.mark} — ${el.typeName}`, rows: [headlineRow(el, 'Total '), ['Element', el.id]] }
    case 'room': {
      const title = [el.number, el.name].filter((s) => s.trim() !== '').join(' ') || 'Room'
      return {
        title,
        rows: [
          ...(el.areaSqM > 0 ? [['Area', areaText(el.areaSqM * 1_000_000, units)] as [string, string]] : []),
          ['Element', el.id],
        ],
      }
    }
    default:
      return { title: el.kind, rows: [['Element', el.id]] }
  }
}

