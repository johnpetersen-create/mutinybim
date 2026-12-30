import { formScheduleKindLabel, formScheduleKinds, generatedBoundScheduleName, isBoundFormKind, documentIndex, type FormScheduleDefinition, type FormScheduleKind, type ModelState, type ScheduleDefinition } from '@permitzip/bim-kernel'
import { modelElectricalCodeContext, registeredElectricalRules, type DistributionSummary } from '@permitzip/bim-pack-electrical'

/** What the schedule menus offer: the form kinds, plus the mechanical equipment list with its live electrical columns. */
export type ScheduleChoice = FormScheduleKind | 'mechanical_equipment'

/** The schedule menus' choices: the form kinds the add-ons in force make, then the mechanical equipment list. */
export function scheduleChoices(): readonly ScheduleChoice[] {
  return [...formScheduleKinds(), 'mechanical_equipment']
}

const CHOICE_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  connection_types: 'Connection type schedule',
  mechanical_equipment: 'Mechanical equipment (with electrical)',
}

/** What the menus call a choice: the add-on's label for a form kind. */
export function scheduleChoiceLabel(choice: ScheduleChoice): string {
  return CHOICE_LABEL_OVERRIDES[choice] ?? formScheduleKindLabel(choice)
}

export const MECHANICAL_EQUIPMENT_SCHEDULE: ScheduleDefinition = {
  category: 'mechanical_equipment',
  // MCA and MOCP as the sheet prints them: the parameters' own labels spell them out in full.
  columns: [{ field: 'mark' }, { field: 'voltage_phase' }, { field: 'mca', heading: 'MCA' }, { field: 'mocp', heading: 'MOCP' }, { field: 'circuit' }],
}

export function isBoundKind(kind: ScheduleChoice): boolean {
  return isBoundFormKind(kind)
}

/** A panelboard's schedule is a panel schedule; a switchboard's or transformer's is a switchboard schedule. */
export function boundKindFor(equipment: Pick<DistributionSummary, 'kind'>): 'panel' | 'switchboard' {
  return equipment.kind === 'panelboard' ? 'panel' : 'switchboard'
}

/** Code rules ids a schedule can compute demand under; absent = connected loads only. */
export type RuleChoice = string

export interface RuleChoiceRow {
  readonly value: RuleChoice
  readonly label: string
}

const NO_RULES_VALUE = 'none'

function followProjectChoice(model?: Pick<ModelState, 'elements'>): RuleChoiceRow {
  if (!model) return { value: NO_RULES_VALUE, label: 'Follow project code (connected loads only)' }
  const ctx = modelElectricalCodeContext(model)
  if (ctx.necEdition) return { value: NO_RULES_VALUE, label: `Follow project code (NEC ${ctx.necEdition})` }
  const other = ctx.outsideNec ?? ctx.unsupportedNec
  if (other) return { value: NO_RULES_VALUE, label: `Follow project code (${other} — connected loads only)` }
  return { value: NO_RULES_VALUE, label: 'Follow project code (connected loads only)' }
}

// A saved profile can be named 'none'. Escape the picker sentinel and the
// escape prefix itself so each ID round-trips without changing stored rules.
const RULE_PREFIX = 'rule:'
function ruleValue(id: string): RuleChoice {
  return id === NO_RULES_VALUE || id.startsWith(RULE_PREFIX) ? RULE_PREFIX + id : id
}

/**
 * What a schedule can compute demand under: following the model's recorded
 * electrical code (omitting `rules`), then every demand rule set the add-ons
 * in force register (each NEC edition, its lighting occupancies, and any
 * profile a pack contributes), then the demand profiles saved in the model.
 * Read from the registry and the model, so the menu never lags what a
 * schedule can store.
 */
export function ruleChoices(model?: Pick<ModelState, 'elements'>): readonly RuleChoiceRow[] {
  return [followProjectChoice(model), ...registeredElectricalRules(model).map((r) => ({ value: ruleValue(r.id), label: r.label }))]
}

export function ruleChoiceOf(rules: string | undefined, model?: Pick<ModelState, 'elements'>): RuleChoice {
  const value = rules ? ruleValue(rules) : NO_RULES_VALUE
  return ruleChoices(model).some((r) => r.value === value) ? value : NO_RULES_VALUE
}

/** The definition with `rules` set, or dropped to follow the model's recorded code. */
export function withRules(def: FormScheduleDefinition, rule: RuleChoice): FormScheduleDefinition {
  const rest: FormScheduleDefinition = {
    kind: def.kind,
    template: def.template,
    ...(def.elementId ? { elementId: def.elementId } : {}),
    ...(def.textSizeMm !== undefined ? { textSizeMm: def.textSizeMm } : {}),
    ...(def.emptyText !== undefined ? { emptyText: def.emptyText } : {}),
    ...(def.templateSource ? { templateSource: def.templateSource } : {}),
    ...(def.graphics ? { graphics: def.graphics } : {}),
  }
  if (rule === NO_RULES_VALUE) return rest
  return { ...rest, rules: rule.startsWith(RULE_PREFIX) ? rule.slice(RULE_PREFIX.length) : rule }
}

/** "Panel L1 schedule", "Feeder schedule", made unique against the model's views ("… 2"). Panel and switchboard names come from the same generator that keeps an existing view in step with its equipment. */
export function uniqueScheduleName(model: Pick<ModelState, 'elements' | 'connections'>, kind: ScheduleChoice, equipmentName: string | null): string {
  const base = (equipmentName && generatedBoundScheduleName(kind, equipmentName)) || scheduleChoiceLabel(kind)
  const taken = new Set(documentIndex(model).views.map((v) => v.name.toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 2; n < 100; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`
  return `${base} ${Date.now()}`
}

/** Electrical sheet numbers: E-601 (schedules) upward, the first one not taken. */
export function nextScheduleSheetNumber(model: Pick<ModelState, 'elements' | 'connections'>): string {
  const taken = new Set(documentIndex(model).sheets.map((s) => s.number.toUpperCase()))
  for (let n = 601; n < 1000; n++) if (!taken.has(`E-${n}`)) return `E-${n}`
  return 'E-1000'
}

export { freeSpotOnSheet, sheetSpotOf, type SheetSpot } from '../../schedules/new-schedule-plan'

/** The equipment list with live circuit columns, as the one New schedule window offers it (under this add-on). */
export const EQUIPMENT_LIST_CHOICE = { definition: MECHANICAL_EQUIPMENT_SCHEDULE, label: CHOICE_LABEL_OVERRIDES.mechanical_equipment ?? 'Equipment (with electrical)' } as const
