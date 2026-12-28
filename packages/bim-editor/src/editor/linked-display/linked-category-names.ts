import { linkedCategoryOf } from '@permitzip/bim-kernel'

/** Common categories of an architect's model a person turns down or off: each always has a row. */
export const LINKED_CATEGORY_CHOICES: readonly { readonly category: string; readonly label: string }[] = [
  { category: 'IFCWALL', label: 'Walls' },
  { category: 'IFCDOOR', label: 'Doors' },
  { category: 'IFCWINDOW', label: 'Windows' },
  { category: 'IFCSLAB', label: 'Floors' },
  { category: 'IFCROOF', label: 'Roofs' },
  { category: 'IFCPLATE', label: 'Plates' },
  { category: 'IFCCOVERING', label: 'Ceilings and finishes' },
  { category: 'IFCCOLUMN', label: 'Columns' },
  { category: 'IFCFURNISHINGELEMENT', label: 'Furniture' },
]

/** Plain names for other classes a view may change (right-click › Hide category, or a script). Any other shows its IFC class. */
const NAMES: ReadonlyMap<string, string> = new Map<string, string>([
  ...LINKED_CATEGORY_CHOICES.map((c) => [c.category, c.label] as const),
  ['IFCBEAM', 'Beams'],
  ['IFCMEMBER', 'Framing members'],
  ['IFCFOOTING', 'Footings'],
  ['IFCPILE', 'Piles'],
  ['IFCCURTAINWALL', 'Curtain walls'],
  ['IFCRAILING', 'Railings'],
  ['IFCSTAIR', 'Stairs'],
  ['IFCSTAIRFLIGHT', 'Stair flights'],
  ['IFCRAMP', 'Ramps'],
  ['IFCRAMPFLIGHT', 'Ramp flights'],
  ['IFCELEMENTASSEMBLY', 'Assemblies'],
  ['IFCBUILDINGELEMENTPROXY', 'Generic objects'],
  ['IFCOPENINGELEMENT', 'Openings'],
  ['IFCSITE', 'Site'],
  ['IFCPIPESEGMENT', 'Pipes'],
  ['IFCPIPEFITTING', 'Pipe fittings'],
  ['IFCDUCTSEGMENT', 'Ducts'],
  ['IFCDUCTFITTING', 'Duct fittings'],
  ['IFCCABLECARRIERSEGMENT', 'Cable trays and conduits'],
  ['IFCCABLECARRIERFITTING', 'Cable tray and conduit fittings'],
  ['IFCCABLESEGMENT', 'Cables'],
  ['IFCAIRTERMINAL', 'Air terminals'],
  ['IFCSANITARYTERMINAL', 'Plumbing fixtures'],
  ['IFCLIGHTFIXTURE', 'Light fixtures'],
  ['IFCOUTLET', 'Outlets'],
  ['IFCVALVE', 'Valves'],
  ['IFCDAMPER', 'Dampers'],
  ['IFCPUMP', 'Pumps'],
  ['IFCFAN', 'Fans'],
  ['IFCSOLARDEVICE', 'Solar panels'],
])

/**
 * A linked category in words: "Walls", or its IFC class when it has no plain
 * name. A class its category covers says it is only that one: "Walls
 * (IFCWALLSTANDARDCASE only)".
 */
export function linkedCategoryLabel(category: string): string {
  const covering = linkedCategoryOf(category)
  if (covering !== category) return `${linkedCategoryLabel(covering)} (${category} only)`
  return NAMES.get(category) ?? category
}

/** The same mid-sentence, for undo labels and menus: "walls". An IFC class keeps its capitals. */
export function linkedCategoryNoun(category: string): string {
  const covering = linkedCategoryOf(category)
  if (covering !== category) return `${linkedCategoryNoun(covering)} (${category} only)`
  return NAMES.get(category)?.toLowerCase() ?? category
}

/** The rows a view's panel shows for a linked model: the common categories, then any other the view changed, so each can be put back. */
export function linkedCategoryRows(changed: readonly string[]): readonly { readonly category: string; readonly label: string }[] {
  const common = new Set(LINKED_CATEGORY_CHOICES.map((c) => c.category))
  const others = changed.filter((c) => !common.has(c)).map((category) => ({ category, label: linkedCategoryLabel(category) }))
  return [...LINKED_CATEGORY_CHOICES, ...others.sort((a, b) => a.label.localeCompare(b.label))]
}
