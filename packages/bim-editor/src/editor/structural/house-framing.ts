import { commandSchema, lengthText, unitSystemOf, type Command, type ModelState } from '@permitzip/bim-kernel'
import { houseFramingCommands, proposeHouseFraming, sawnStock, type HouseFramingItem, type HouseFramingSpec } from '@permitzip/bim-pack-structural'
import { parseLengthMm } from '../parse-feet'
import { newElementId } from '../placement'

export type Part = 'floors' | 'roofs' | 'walls'
type Kind = 'size' | 'length' | 'spacing' | 'count' | 'choice'
export interface HouseField {
  readonly key: string
  readonly label: string
  readonly kind: Kind
  readonly hint: string
  readonly required?: boolean
  readonly choices?: readonly { readonly value: string; readonly label: string }[]
}

/** What the engineer states for each part. Nothing is filled in for them. */
export const HOUSE_FIELDS: Readonly<Record<Part, readonly HouseField[]>> = {
  floors: [
    { key: 'joistSize', label: 'Joists', kind: 'size', hint: '2x10', required: true },
    { key: 'spacingMm', label: 'Joist spacing', kind: 'spacing', hint: '16"', required: true },
    { key: 'maxSpanMm', label: 'Longest joist span to accept', kind: 'length', hint: "13'", required: true },
    { key: 'headerPlies', label: 'Header plies at openings', kind: 'count', hint: '2' },
    { key: 'trimmerPlies', label: 'Trimmer plies at openings', kind: 'count', hint: '2' },
    { key: 'girderSize', label: 'Girders, where walls are too far apart', kind: 'size', hint: '3-2x10' },
    { key: 'girderPost', label: 'Girder posts', kind: 'size', hint: '4x4' },
    { key: 'girderPostSpacing', label: 'Longest girder span between posts', kind: 'length', hint: "8'" },
    { key: 'girderPostBase', label: "Post feet below the joists' top", kind: 'length', hint: "9'-11 1/4\"" },
  ],
  roofs: [
    { key: 'rafterSize', label: 'Rafters', kind: 'size', hint: '2x8', required: true },
    { key: 'spacingMm', label: 'Rafter spacing', kind: 'spacing', hint: '16"', required: true },
    { key: 'ridge', label: 'Ridge', kind: 'choice', hint: '', required: true, choices: [{ value: 'beam', label: 'Beam on posts' }, { value: 'board', label: 'Board, with ties' }] },
    { key: 'ridgeSize', label: 'Ridge size', kind: 'size', hint: '3-2x12', required: true },
    { key: 'ridgePost', label: 'Ridge posts', kind: 'size', hint: '6x6' },
    { key: 'ridgePostSpacing', label: 'Longest ridge beam span between posts', kind: 'length', hint: "16'" },
    { key: 'hipSize', label: 'Hip rafters', kind: 'size', hint: '2x10' },
    { key: 'valleySize', label: 'Valley rafters', kind: 'size', hint: '2-2x10' },
    { key: 'valleyPlateSize', label: 'Plate under a built-over valley', kind: 'size', hint: '2x8' },
    { key: 'headerPlies', label: 'Header plies at openings', kind: 'count', hint: '2' },
    { key: 'trimmerPlies', label: 'Trimmer plies at openings', kind: 'count', hint: '2' },
    { key: 'tieSize', label: 'Rafter ties, with a ridge board', kind: 'size', hint: '2x6' },
    { key: 'tieAbove', label: 'Ties above the wall plate', kind: 'length', hint: '0"' },
  ],
  walls: [
    { key: 'studSize', label: 'Studs', kind: 'size', hint: '2x6', required: true },
    { key: 'spacingMm', label: 'Stud spacing', kind: 'spacing', hint: '16"', required: true },
    { key: 'topPlates', label: 'Top plates', kind: 'count', hint: '2' },
    { key: 'headerSize', label: 'Headers', kind: 'size', hint: '2-2x10' },
    { key: 'jacksPerSide', label: 'Jack studs each side', kind: 'count', hint: '1' },
    { key: 'kingsPerSide', label: 'King studs each side', kind: 'count', hint: '1' },
    { key: 'others', label: 'Walls nothing is found to stand on', kind: 'choice', hint: 'Ask me', choices: [{ value: 'non_bearing', label: 'Non-bearing' }, { value: 'bearing', label: 'Bearing' }] },
  ],
}
export const PARTS: readonly { readonly part: Part; readonly label: string }[] = [{ part: 'floors', label: 'Floors' }, { part: 'roofs', label: 'Roofs' }, { part: 'walls', label: 'Walls' }]

export type HouseDraft = Readonly<Record<Part, Readonly<Record<string, string>>>>
export const EMPTY_HOUSE: HouseDraft = { floors: {}, roofs: {}, walls: {} }

/** Spacings wider than this are a slip of the keyboard: 16 typed for 16 inches reads as 16 feet. */
const MAX_SPACING_MM = 48 * 25.4

/** The spec the draft states, or what is missing or can't be read, in words. A part with nothing typed is left out. */
export function houseSpecOf(model: ModelState, draft: HouseDraft): HouseFramingSpec | { readonly refused: string } {
  const units = unitSystemOf(model)
  const read: Partial<Record<Part, Record<string, string | number>>> = {}
  for (const { part, label } of PARTS) {
    const values = draft[part]
    if (!Object.values(values).some((v) => v.trim())) continue
    const out: Record<string, string | number> = {}
    for (const f of HOUSE_FIELDS[part]) {
      const text = values[f.key]?.trim() ?? ''
      if (!text) {
        if (f.required) return { refused: `${label}: state ${f.label.toLowerCase()}. Nothing is assumed.` }
        continue
      }
      if (f.kind === 'size') {
        const size = text.replace(/\s/g, '').toLowerCase()
        if (!sawnStock(size)) return { refused: `${label}: ${f.label.toLowerCase()} "${text}" is not a sawn or built-up size (2x10, 3-2x12).` }
        out[f.key] = size
      } else if (f.kind === 'count') {
        const n = Number(text)
        if (!Number.isInteger(n) || n < 1 || n > 4) return { refused: `${label}: ${f.label.toLowerCase()} is a whole number from 1 to 4.` }
        out[f.key] = n
      } else if (f.kind === 'choice') out[f.key] = text
      else {
        const mm = parseLengthMm(text, units)
        if (mm === null || mm < 0 || (mm === 0 && f.key !== 'tieAbove')) return { refused: `${label}: ${f.label.toLowerCase()} "${text}" can't be read as a length.` }
        if (f.kind === 'spacing' && mm > MAX_SPACING_MM) return { refused: `${label}: ${f.label.toLowerCase()} "${text}" reads as ${lengthText(mm, units)}. Write inches as 16".` }
        out[f.key] = mm
      }
    }
    read[part] = out
  }
  if (!read.floors && !read.roofs && !read.walls) return { refused: 'State the stock for floors, roofs or walls.' }
  const text = (part: Part, key: string) => (typeof read[part]?.[key] === 'string' ? (read[part]?.[key] as string) : undefined)
  const num = (part: Part, key: string) => (typeof read[part]?.[key] === 'number' ? (read[part]?.[key] as number) : undefined)
  const some = <const T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
  const spec: { floors?: HouseFramingSpec['floors']; roofs?: HouseFramingSpec['roofs']; walls?: HouseFramingSpec['walls'] } = {}
  if (read.floors) {
    const girder = [text('floors', 'girderSize'), text('floors', 'girderPost'), num('floors', 'girderPostSpacing'), num('floors', 'girderPostBase')] as const
    if (girder.some((g) => g !== undefined) && girder.some((g) => g === undefined)) return { refused: 'Floors: a girder needs its size, its posts, the longest span between them and where their feet are.' }
    const [size, postSize, maxPostSpacingMm, postBaseMm] = girder
    spec.floors = some({
      joistSize: text('floors', 'joistSize') ?? '', spacingMm: num('floors', 'spacingMm') ?? 0, maxSpanMm: num('floors', 'maxSpanMm') ?? 0, headerPlies: num('floors', 'headerPlies'), trimmerPlies: num('floors', 'trimmerPlies'),
      girder: size && postSize && maxPostSpacingMm && postBaseMm ? { size, postSize, maxPostSpacingMm, postBaseMm } : undefined,
    })
  }
  if (read.roofs) {
    const ridge = text('roofs', 'ridge') === 'board' ? 'board' : 'beam'
    const [post, postSpacing] = [text('roofs', 'ridgePost'), num('roofs', 'ridgePostSpacing')]
    if (ridge === 'beam' && (!post || !postSpacing)) return { refused: 'Roofs: a ridge beam stands on posts. State their size and the longest span between them.' }
    const [tie, above] = [text('roofs', 'tieSize'), num('roofs', 'tieAbove')]
    if (ridge === 'board' && (tie === undefined) !== (above === undefined)) return { refused: 'Roofs: rafter ties need their size and how far above the wall plate they are.' }
    spec.roofs = some({
      rafterSize: text('roofs', 'rafterSize') ?? '', spacingMm: num('roofs', 'spacingMm') ?? 0, ridge, ridgeSize: text('roofs', 'ridgeSize') ?? '',
      ridgePosts: ridge === 'beam' && post && postSpacing ? { size: post, maxSpacingMm: postSpacing } : undefined,
      hipSize: text('roofs', 'hipSize'), valleySize: text('roofs', 'valleySize'), valleyPlateSize: text('roofs', 'valleyPlateSize'), headerPlies: num('roofs', 'headerPlies'), trimmerPlies: num('roofs', 'trimmerPlies'),
      rafterTies: ridge === 'board' && tie && above !== undefined ? { size: tie, abovePlateMm: above, every: 1 } : undefined,
    })
  }
  if (read.walls) {
    const plates = num('walls', 'topPlates')
    if (plates !== undefined && plates > 2) return { refused: 'Walls: top plates are 1 or 2.' }
    const others = text('walls', 'others')
    spec.walls = some({
      studSize: text('walls', 'studSize') ?? '', spacingMm: num('walls', 'spacingMm') ?? 0, topPlates: plates === 1 ? 1 : plates === 2 ? 2 : undefined, headerSize: text('walls', 'headerSize'),
      jacksPerSide: num('walls', 'jacksPerSide'), kingsPerSide: num('walls', 'kingsPerSide'), others: others === 'bearing' ? 'bearing' : others === 'non_bearing' ? 'non_bearing' : undefined,
    })
  }
  return spec
}

export const proposeHouse = (model: ModelState, spec: HouseFramingSpec): readonly HouseFramingItem[] => proposeHouseFraming(model.elements, spec, unitSystemOf(model))

/** The chosen items as one undoable edit, or why it can't be made. */
export function houseCommand(model: ModelState, items: readonly HouseFramingItem[], chosen: ReadonlySet<string>): Command | { readonly refused: string } {
  const take = items.filter((i) => chosen.has(i.key))
  const commands = houseFramingCommands(model.elements, take, () => newElementId('framing'), [...chosen])
  if (!commands.length) return { refused: 'Nothing is chosen that can be framed.' }
  const parsed = commandSchema.safeParse({ type: 'batch_edits', label: 'Set up house framing', expectedHeadRevision: model.revision, commands })
  return parsed.success ? parsed.data : { refused: `The edit could not be built: ${parsed.error.issues.slice(0, 2).map((i) => i.message).join('; ')}` }
}

/** Build a fresh, single edit from a previously stated setup. Items needing
 * manual decisions or carrying warnings are left for the proposal dialog. */
export function quickHouseCommand(model: ModelState, draft: HouseDraft): { readonly command: Command; readonly count: number; readonly skipped: number } | { readonly refused: string } {
  const spec = houseSpecOf(model, draft)
  if ('refused' in spec) return spec
  const items = proposeHouse(model, spec)
  const ready = items.filter((i) => i.action === 'frame' && !i.findings.some((f) => f.severity !== 'info'))
  if (!ready.length) return { refused: 'No unframed items are ready without warnings. Open house framing to review the proposal.' }
  const command = houseCommand(model, ready, new Set(ready.map((i) => i.key)))
  return 'refused' in command ? command : { command, count: ready.length, skipped: items.filter((i) => i.action !== 'keep' && i.action !== 'leave').length - ready.length }
}
