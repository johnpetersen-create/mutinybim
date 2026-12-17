import { DemandProfileError, NEC_EDITIONS, isDerivedDemandProfile, type DemandProfileOverride, type DerivedDemandProfile, type NecEditionYear } from '@permitzip/bim-calc'
import { demandProfileEntries, demandProfileEntryLabel, demandProfileEntryOf, electricalDemandProfiles, electricalRulesForProfile, hasRegisteredElectricalRules, necRuleSets, type DemandProfileEntry } from '@permitzip/bim-pack-electrical'
import type { ModelState } from '@permitzip/bim-kernel'

/**
 * The project demand profile form, as plain functions: what a profile can
 * start from, the lines it can change, and the record saving it would write.
 * The form writes derived profiles only (a base, and a reason on every line
 * changed). A whole profile is written by a script and shown here read-only.
 */

type Model = Pick<ModelState, 'elements'>

/** What the form does to one line of the base profile. */
export type LineChange = 'keep' | 'full' | 'percent' | 'custom'

export interface LineDraft {
  readonly key: string
  readonly label: string
  /** A class line takes a rule; a largest-unit adder takes a factor; a noncoincident line can't be changed. */
  readonly kind: 'class' | 'adder' | 'fixed'
  readonly change: LineChange
  /** Percent as typed, for `percent` (and the adder's factor). */
  readonly percent: string
  readonly reason: string
  /** An override the form can't show as a percent (written by a script): kept as it is. */
  readonly custom?: DemandProfileOverride
}

export interface ProfileDraft {
  readonly inventoryOnly?: boolean
  readonly id: string
  readonly label: string
  readonly version: string
  readonly description: string
  readonly edition: NecEditionYear
  readonly base: string
  /** Who decided, printed with each changed line. */
  readonly by: string
  readonly lines: readonly LineDraft[]
  /** Keep the original decisions separate from their rounded display values. */
  readonly saved?: {
    readonly entry: DemandProfileEntry
    readonly overrides: readonly DemandProfileOverride[]
    readonly by: string
    readonly lines: ReadonlyMap<string, LineDraft>
  }
}

export const projectProfiles = (model: Model, except?: string) =>
  demandProfileEntries(model)
    .map((r) => r.entry)
    .filter((e) => e.name !== except && !hasRegisteredElectricalRules(e.name))

/** The profiles a new one can start from: the edition's own, then the others saved in this model for that edition. */
export function baseChoices(model: Model, edition: NecEditionYear, except?: string): Array<{ value: string; label: string }> {
  const builtin = necRuleSets()
    .filter((r) => r.id.startsWith(`nec-${edition}`))
    .map((r) => ({ value: r.id, label: r.label }))
  const saved = projectProfiles(model, except)
    .filter((e) => e.edition === edition)
    .map((e) => ({ value: e.name, label: demandProfileEntryLabel(e) }))
  return [...builtin, ...saved]
}

/** The lines of a base profile, or the reason it can't be read. */
export function baseLines(model: Model, edition: NecEditionYear, base: string, except?: string): Array<Pick<LineDraft, 'key' | 'label' | 'kind'>> | string {
  try {
    const profile = electricalDemandProfiles(edition, { project: projectProfiles(model, except).map((e) => e.profile) }).resolve(base)
    return profile.lines.map((line) =>
      line.kind === 'noncoincident' ? { key: line.key, label: line.sets.map((s) => s.label).join(' or '), kind: 'fixed' as const } : { key: line.key, label: line.label, kind: line.kind === 'largest_adder' ? ('adder' as const) : ('class' as const) },
    )
  } catch (error) {
    if (error instanceof DemandProfileError) return error.message
    throw error
  }
}

const percentText = (factor: number) => String(Math.round(factor * 100000) / 1000)

function lineDrafts(model: Model, edition: NecEditionYear, base: string, overrides: readonly DemandProfileOverride[], except?: string): LineDraft[] {
  const lines = baseLines(model, edition, base, except)
  if (typeof lines === 'string') return []
  return lines.map((line) => {
    const o = overrides.find((x) => x.line === line.key)
    if (!o) return { ...line, change: 'keep', percent: '', reason: '' }
    if (line.kind === 'adder' && typeof o.factor === 'number') return { ...line, change: 'percent', percent: percentText(o.factor), reason: o.reason }
    if (o.rule?.kind === 'full') return { ...line, change: 'full', percent: '', reason: o.reason }
    if (o.rule?.kind === 'factor' && o.rule.minUnits === undefined) return { ...line, change: 'percent', percent: percentText(o.rule.factor), reason: o.reason }
    return { ...line, change: 'custom', percent: '', reason: o.reason, custom: o }
  })
}

/** A blank form for the edition, starting from its standard method. */
export function newDraft(model: Model, edition: NecEditionYear): ProfileDraft {
  const base = `nec-${edition}`
  return { id: '', label: '', version: '1', description: '', edition, base, by: '', lines: lineDrafts(model, edition, base, []) }
}

/** The same form on another base or edition: changes are kept on the lines the new base also has. */
export function rebase(model: Model, draft: ProfileDraft, patch: { edition?: NecEditionYear; base?: string }, except?: string): ProfileDraft {
  const edition = patch.edition ?? draft.edition
  const choices = baseChoices(model, edition, except)
  const wanted = patch.base ?? draft.base
  const base = choices.some((c) => c.value === wanted) ? wanted : `nec-${edition}`
  const fresh = lineDrafts(model, edition, base, [], except)
  const current = new Map(draft.lines.map((line) => [line.key, line]))
  return {
    ...draft, edition, base,
    lines: fresh.map((line) => {
      const prior = current.get(line.key) ?? draft.saved?.lines.get(line.key)
      return prior?.kind === line.kind ? { ...prior, label: line.label } : line
    }),
  }
}

/** The form for a saved record, or null for whole profiles and invalid imported changes. */
export function draftOf(model: Model, entry: DemandProfileEntry, onInvalid?: (message: string) => void): ProfileDraft | null {
  if (!isDerivedDemandProfile(entry.profile)) return null
  const p = entry.profile
  // Imported catalogue records can contain unresolved or malformed overrides.
  // Ask the same resolver used for calculation before reading any author or line.
  try {
    electricalRulesForProfile(entry.edition, p, { project: projectProfiles(model, entry.name).map((e) => e.profile) })
  } catch (error) {
    if (!(error instanceof DemandProfileError)) throw error
    onInvalid?.(error.message)
    return null
  }
  const first = p.overrides[0]?.by ?? ''
  const by = p.overrides.every((o) => (o.by ?? '') === first) ? first : ''
  const lines = lineDrafts(model, entry.edition, p.base, p.overrides, entry.name)
  return { ...(p.inventoryOnly ? { inventoryOnly: true } : {}), id: p.id, label: p.label, version: p.version, description: entry.description, edition: entry.edition, base: p.base, by, lines, saved: { entry, overrides: p.overrides, by, lines: new Map(lines.map((line) => [line.key, line])) } }
}

function overrideOf(line: LineDraft, by: string): DemandProfileOverride | string | null {
  if (line.change === 'keep' || line.kind === 'fixed') return null
  const who = by.trim() ? { by: by.trim() } : {}
  const reason = line.reason.trim()
  if (!reason) return `${line.label}: give the reason for the change. The calculation cites it.`
  if (line.change === 'custom') return line.custom ? { ...line.custom, reason, ...who } : null
  if (line.change === 'full') return line.kind === 'adder' ? { line: line.key, factor: 1, reason, ...who } : { line: line.key, rule: { kind: 'full' }, reason, ...who }
  const percent = line.percent.trim() === '' ? Number.NaN : Number(line.percent)
  if (!Number.isFinite(percent) || percent < 0 || percent > 1000) return `${line.label}: give a percent from 0 to 1000.`
  const factor = percent / 100
  return line.kind === 'adder' ? { line: line.key, factor, reason, ...who } : { line: line.key, rule: { kind: 'factor', factor }, reason, ...who }
}

/**
 * The catalog record the form would save, or what is wrong with it in words.
 * The profile is resolved against the model's other profiles first, so what
 * saves is something a schedule can use.
 */
export function entryOfDraft(model: Model, draft: ProfileDraft, replaces: string | null): DemandProfileEntry | string {
  const id = draft.id.trim()
  if (!id) return 'Give the profile a name. Schedules and panels use it to pick the profile.'
  if (hasRegisteredElectricalRules(id)) return `${id} is the name of a code method. Pick another name.`
  const existing = demandProfileEntryOf(model.elements, id)
  if (existing && existing.name !== replaces) return `${id} is already in this project. Edit that profile or pick another name.`
  if (!draft.label.trim()) return 'Give the profile a label. It prints under every schedule that uses it.'
  if (!NEC_EDITIONS.includes(draft.edition)) return 'Pick the code edition.'
  const saved = draft.saved
  const source = saved?.entry
  if (source?.facts && isDerivedDemandProfile(source.profile) && (draft.base !== source.profile.base || draft.edition !== source.edition)) {
    return 'This profile has saved facts. Change its base and facts together with a script.'
  }
  // Retain the original order, authors and unrounded factors. A new base may
  // have different lines, so refuse a change that would silently lose one.
  const lines = new Map(draft.lines.map((line) => [line.key, line]))
  const overrides: DemandProfileOverride[] = []
  for (const original of saved?.overrides ?? []) {
    const line = lines.get(original.line)
    const prior = saved?.lines.get(original.line)
    if (!line || !prior || line.kind !== prior.kind || line.kind === 'fixed') return `The new base cannot keep the override of ${original.line}. Change it with a script.`
    lines.delete(original.line)
    const by = draft.by === saved?.by ? original.by ?? '' : draft.by
    if (line.change === prior.change && line.percent === prior.percent) {
      if (!line.reason.trim()) return `${line.label}: give the reason for the change.`
      if (line.reason === prior.reason && draft.by === saved?.by) overrides.push(original)
      else overrides.push({ ...original, reason: line.reason.trim(), by: by.trim() || undefined })
      continue
    }
    const updated = overrideOf(line, by)
    if (typeof updated === 'string') return updated
    if (updated) overrides.push(updated)
  }
  for (const line of lines.values()) {
    const o = overrideOf(line, draft.by)
    if (typeof o === 'string') return o
    if (o) overrides.push(o)
  }
  const profile: DerivedDemandProfile = { ...(draft.inventoryOnly ? { inventoryOnly: true } : {}), id, label: draft.label.trim(), version: draft.version.trim() || '1', base: draft.base, overrides }
  const except = replaces ?? id
  try {
    electricalRulesForProfile(draft.edition, profile, { project: projectProfiles(model, except).filter((e) => e.name.toUpperCase() !== id.toUpperCase()).map((e) => e.profile) })
  } catch (error) {
    if (error instanceof DemandProfileError) return error.message
    throw error
  }
  return { ...source, type: 'demand_profile', name: id, description: draft.description.trim(), edition: draft.edition, profile }
}
