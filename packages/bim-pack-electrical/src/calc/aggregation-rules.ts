import type { ConductorSet } from "@permitzip/bim-kernel";
import { INVENTORY_LARGEST_COUNT } from "../connections/inventory";
import { type AmpacityAnswer, type DemandInput, type DemandAreaBasis, type DemandLine, type DemandResult, type ElectricalRules, type MinimumConductors, NODE_DEMAND_FACTS_KEY, parseNodeDemandFacts } from "../connections/rules";
import { NEC_EDITIONS, NEC_LIGHTING_OCCUPANCIES, DemandProfileError, ampsFromVa, assertDemandProfile, createDemandProfileRegistry, demandFormulaNeedsIndividualLoads, demandUnitOf, necDemandProfile, necDemandProfileId, continuousClassRule, evaluateDemandProfile, demandProfileUnreadFields, isDerivedDemandProfile, necDwellingOptionalProfile, necDwellingStandardProfile, necEdition, q, type DemandProfile, type DemandProfileRegistry, type DemandRule, type StoredDemandProfile, type NecEdition, type NecEditionYear, CONDUCTOR_SIZES, parseConductorSize, sizeLabel, type LightingOccupancy } from "@permitzip/bim-calc";
import { demandLoad, type DemandInput as CalcDemandInput } from "./demand";
import { motorFullLoad } from "./motor";
import { conductorAmpacity, defaultTerminalTemp, egcFromTable, nextStandardRating, protection } from "./nec";

let necRuleSetRows: readonly ElectricalRules[] | null = null;

/**
 * The NEC editions as demand rule sets by id ("nec-2023"): rows of the
 * kernel's `DEMAND_RULE_SET_POINT` that the Electrical pack contributes, so a
 * schedule placed on a sheet names its rules and every process that prints
 * it (browser, PDF printer, agent) computes the same demand for the same
 * model. The same objects on every call.
 *
 * Each edition comes first under its plain id, then once per lighting
 * occupancy ("nec-2023-dwelling"), then the optional dwelling method
 * ("nec-2023-dwelling-optional", unverified against the code book, #1098).
 */
export function necRuleSets(): readonly ElectricalRules[] {
  necRuleSetRows ??= [
    ...NEC_EDITIONS.map((year) => necElectricalRules(year)),
    ...NEC_EDITIONS.flatMap((year) => NEC_LIGHTING_OCCUPANCIES.filter((o) => o !== "other").map((occupancy) => necElectricalRules(year, { occupancy }))),
    ...NEC_EDITIONS.map((year) => profileElectricalRules(year, necDwellingOptionalProfile(necEdition(year)))),
    ...NEC_EDITIONS.map((year) => profileElectricalRules(year, necDwellingStandardProfile(necEdition(year)))),
  ];
  return necRuleSetRows;
}

const builtinProfiles = new Map<string, readonly DemandProfile[]>();

/** The edition's own profiles, the same objects on every call (a profile is checked once per object). */
function necBuiltinProfiles(nec: NecEdition): readonly DemandProfile[] {
  let list = builtinProfiles.get(nec.edition);
  if (!list) {
    list = [...NEC_LIGHTING_OCCUPANCIES.map((occupancy) => necDemandProfile(nec, occupancy)), necDwellingOptionalProfile(nec), necDwellingStandardProfile(nec)];
    builtinProfiles.set(nec.edition, list);
  }
  return list;
}

/** Profiles a firm library or a project adds over the edition's own. */
export interface ElectricalProfileSources {
  readonly firm?: readonly StoredDemandProfile[];
  readonly project?: readonly StoredDemandProfile[];
}

/**
 * The demand profiles an electrical node can be calculated under: the
 * edition's own (the standard method per lighting occupancy, the optional
 * dwelling method), then the firm's, then the project's. A firm or project
 * profile either stands alone or derives from one below it with a reason on
 * each line it changes.
 */
export function electricalDemandProfiles(edition: NecEdition | NecEditionYear, sources: ElectricalProfileSources = {}): DemandProfileRegistry {
  const nec = typeof edition === "string" ? necEdition(edition) : edition;
  const registry = createDemandProfileRegistry();
  for (const profile of necBuiltinProfiles(nec)) registry.add("builtin", "mutinybim.electrical", profile);
  for (const stored of sources.firm ?? []) registry.add("firm", "firm", stored);
  for (const stored of sources.project ?? []) registry.add("project", "project", stored);
  return registry;
}

/**
 * The rules for a profile written or derived for this project: checked,
 * resolved against the edition's profiles (so `base: "nec-2023"` works), and
 * refused in words when its loads are not volt-amperes.
 */
export function electricalRulesForProfile(edition: NecEdition | NecEditionYear, stored: StoredDemandProfile, options: ProfileRulesOptions & ElectricalProfileSources = {}): ElectricalRules {
  const nec = typeof edition === "string" ? necEdition(edition) : edition;
  const registry = electricalDemandProfiles(nec, { ...(options.firm ? { firm: options.firm } : {}), project: [...(options.project ?? []), stored] });
  const rules = profileElectricalRules(nec, registry.resolve(stored.id), options);
  // Saved profiles still open with a field nothing reads. Every answer worked under one names it, a base's fields included.
  const unread: string[] = [];
  for (let at: StoredDemandProfile | undefined = stored; at; at = isDerivedDemandProfile(at) ? registry.entry(at.base)?.stored : undefined) {
    const fields = demandProfileUnreadFields(at);
    if (fields.length > 0) unread.push(unreadFieldsText(at.id, fields));
  }
  return unread.length > 0 ? { ...rules, unread: unread.join(" ") } : rules;
}

const UNREAD_NAMED = 8;

/** The fields of a profile that no calculation reads, in one sentence. */
export function unreadFieldsText(id: string, fields: readonly string[]): string {
  const more = fields.length - UNREAD_NAMED;
  return `The demand profile ${id} has ${fields.length === 1 ? "a field" : "fields"} the calculation doesn't read: ${fields.slice(0, UNREAD_NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}. Check the spelling, or take ${fields.length === 1 ? "it" : "them"} out.`;
}

/** The demand methods a caller can ask for by name, beside the standard one. */
export const NEC_DEMAND_METHODS = ["standard", "dwelling_standard", "dwelling_optional"] as const;
export type NecDemandMethod = (typeof NEC_DEMAND_METHODS)[number];

interface DemandChoice {
  readonly occupancy?: LightingOccupancy;
  readonly method?: NecDemandMethod;
}

/** The same refusal applies to direct callers and script reads, even before resolving the edition. */
export function demandChoiceProblem(choice: DemandChoice): string | null {
  if (choice.method !== undefined && !NEC_DEMAND_METHODS.includes(choice.method)) return "Choose standard, dwelling_standard or dwelling_optional as the demand method.";
  if (choice.occupancy !== undefined && !NEC_LIGHTING_OCCUPANCIES.includes(choice.occupancy)) return "Choose a registered lighting occupancy.";
  if (choice.method === "dwelling_optional" && choice.occupancy && choice.occupancy !== "dwelling") {
    return `The optional dwelling method applies to a dwelling unit, not to ${choice.occupancy} occupancy. Leave occupancy out, or use method "standard".`;
  }
  if (choice.method === "dwelling_standard" && choice.occupancy && choice.occupancy !== "dwelling") {
    return `The dwelling standard method applies to a dwelling unit, not to ${choice.occupancy} occupancy. Leave occupancy out, or use method "standard".`;
  }
  return null;
}

/** The registered rule set for an edition, a lighting occupancy and a method. */
export function necRulesFor(edition: NecEdition | NecEditionYear, choice: DemandChoice = {}): ElectricalRules {
  const problem = demandChoiceProblem(choice);
  if (problem) throw new DemandProfileError(problem);
  const nec = typeof edition === "string" ? necEdition(edition) : edition;
  const id =
    choice.method === "dwelling_optional"
      ? necDwellingOptionalProfile(nec).id
      : choice.method === "dwelling_standard"
        ? necDwellingStandardProfile(nec).id
        : necDemandProfileId(nec, choice.occupancy);
  const rules = necRuleSets().find((r) => r.id === id);
  if (!rules) throw new DemandProfileError(`No registered demand rules for ${id}.`);
  return rules;
}

/**
 * The NEC pack as the kernel aggregation engine's rules
 * (`ElectricalLoadEngine`): Article 220 demand at each node from the raw
 * inventory below it (`demandLoad`, the same calc `nec.demand_load` runs), and
 * Table 310.16 ampacity for the capacity chain. Every line keeps its
 * citations.
 */

/** The calc's limit on identical units per input row; larger groups are split. */
const MAX_QUANTITY = 10_000;

export interface NecRulesOptions {
  /** For the general lighting demand table (220.42 / 220.45). Default: all other occupancies (100%). */
  readonly occupancy?: LightingOccupancy;
  /** Conductor insulation for ampacity. Default 90°C (THHN / THWN-2), limited by the terminations. */
  readonly insulationTempC?: 75 | 90;
  readonly ambientC?: number;
}

export function necElectricalRules(edition: NecEdition | NecEditionYear, options: NecRulesOptions = {}): ElectricalRules {
  const nec = typeof edition === "string" ? necEdition(edition) : edition;
  const occupancy = options.occupancy ?? "other";
  return {
    id: `nec-${nec.edition}${occupancy === "other" ? "" : `-${occupancy}`}`,
    label: `NEC ${nec.edition} Article 220${occupancy === "other" ? "" : ` (${occupancy} lighting)`}`,
    necEdition: nec.edition,
    placeholder: false,
    demand: (input) => necDemand(nec, occupancy, input),
    conductorAmpacity: (c, deviceA) => necAmpacity(nec, c, deviceA, options),
    motorLoad: (hp, volts, poles) => {
      const phases = poles >= 3 ? 3 : 1;
      const flc = motorFullLoad(nec, hp, volts, phases);
      if (!flc) return null;
      const va = flc.amps * volts * (phases === 3 ? Math.sqrt(3) : 1);
      return { va, text: `${flc.hp} hp at ${flc.columnV} V: ${flc.amps} A full-load current x ${volts} V${phases === 3 ? " x √3" : ""}`, cite: flc.cite.map((c) => c.text) };
    },
    conductorsFor: (deviceA, material) => necMinimumConductors(nec, deviceA, material, options),
    continuousByDefault: (loadClass) => continuousClassRule(nec, loadClass) !== null,
  };
}

/** Why a rule can't be worked from a panel's compact inventory, or null when it can. */
function inventoryLimit(profile: DemandProfile, rule: DemandRule): string | null {
  switch (rule.kind) {
    case "by_count":
      return (rule.floorLargest ?? 0) > INVENTORY_LARGEST_COUNT ? `needs the largest ${rule.floorLargest} loads.` : null;
    case "ranked": {
      const ranked = rule.ranks.reduce((a, r) => a + (r.units ?? 0), 0);
      return ranked > INVENTORY_LARGEST_COUNT ? `ranks the largest ${ranked} loads one by one.` : null;
    }
    case "formula":
      return demandFormulaNeedsIndividualLoads(profile, rule.expression) ? "has a formula that reads the loads one by one." : null;
    case "larger_of":
    case "smaller_of":
      return rule.rules.map((r) => inventoryLimit(profile, r)).find((p) => p !== null) ?? null;
    default:
      return null;
  }
}

export interface ProfileRulesOptions extends NecRulesOptions {
  /** Facts about the project the profile reads (`floor_area` in m2, `small_appliance_circuits`); absent: the profile's own fallbacks. One the profile doesn't declare is refused. */
  readonly facts?: Readonly<Record<string, number>>;
  /** Facts saved with the profile's record. The node's own facts (`electrical.demand_facts`) win over these; `facts` wins over both. One the profile doesn't declare is noted. */
  readonly savedFacts?: Readonly<Record<string, number>>;
}

function unreadFacts(profile: DemandProfile, facts: Readonly<Record<string, number>> | undefined): string[] {
  const declared = new Set((profile.facts ?? []).map((f) => f.name));
  return Object.keys(facts ?? {}).filter((name) => !declared.has(name));
}

/**
 * A demand profile as the aggregation engine's rules: the profile decides the
 * calculated load at each node from the raw inventory below it; conductors,
 * ampacity and motor loads stay the edition's. A profile that is not yet
 * checked against its source says so in its label, which every schedule
 * prints, and in the notes of every result.
 */
export function profileElectricalRules(edition: NecEdition | NecEditionYear, profile: DemandProfile, options: ProfileRulesOptions = {}): ElectricalRules {
  const nec = typeof edition === "string" ? necEdition(edition) : edition;
  assertDemandProfile(profile);
  const out = demandUnitOf(profile);
  if (profile.loadUnit.unit !== "VA" || out.unit !== "VA") {
    throw new DemandProfileError(`${profile.label} works in ${profile.loadUnit.unit}${out.unit === profile.loadUnit.unit ? "" : ` and gives ${out.unit}`}. An electrical panel's loads and its calculated load are in VA: choose a profile whose load unit is VA.`);
  }
  // Left out in silence, a misspelled fact would leave a default or a saved value in its place.
  const unread = unreadFacts(profile, options.facts);
  if (unread.length > 0) throw new DemandProfileError(`${profile.label} doesn't read ${unread.join(", ")}. It reads ${(profile.facts ?? []).map((f) => f.name).join(", ") || "no facts"}.`);
  // This limit belongs to the compact panel inventory, which keeps the
  // largest loads of each class and the rest as their average. The evaluator
  // itself applies these rules exactly to individual loads.
  for (const line of profile.lines) {
    // Every rule line: load classes are open, so any line's classes can come up from a panel's inventory.
    if (!("rule" in line)) continue;
    if (line.minUnitValue !== undefined) {
      throw new DemandProfileError(`${line.key} has a per-unit minimum. Panel inventories average smaller loads. Use evaluateDemandProfile with individual loads.`);
    }
    const problem = inventoryLimit(profile, line.rule);
    if (problem) throw new DemandProfileError(`${line.key} ${problem} Panel inventories keep only the largest ${INVENTORY_LARGEST_COUNT} per class and continuity. Use evaluateDemandProfile with individual loads.`);
  }
  const base = necElectricalRules(nec, options);
  const continuous = new Set(profile.continuous.classes);
  const usesArea = profile.facts?.some((f) => f.name === "floor_area" && f.kind === "area" && f.unit === "m2");
  return {
    ...base,
    ...(usesArea ? { areaUpstreamRulesId: base.id } : {}),
    id: profile.id,
    label: `${profile.label}${profile.verification.status === "unverified" ? " (UNVERIFIED)" : ""}`,
    placeholder: false,
    demand: (input) => profileDemand(nec, profile, input, options, !!usesArea),
    continuousByDefault: (loadClass) => continuous.has(loadClass),
  };
}

/** A selected zone is authoritative over stored numbers. Broken links must
 * remain visible even when an old manual area is still on the equipment. */
function areaFor(input: DemandInput, read: number | undefined, panel: number | undefined, saved: number | undefined): DemandAreaBasis | undefined {
  const link = input.linkedArea;
  const source = read !== undefined ? "read" : link ? "zone" : input.manualAreaM2 !== undefined ? "manual" : panel !== undefined ? "panel" : "profile";
  if (source === "zone" && (link?.reason || link?.areaM2 === undefined)) {
    throw new DemandProfileError(`${input.node} needs a valid floor_area from selected spaces. ${link?.reason ?? "Check the linked zone."}`);
  }
  const areaM2 = read ?? link?.areaM2 ?? input.manualAreaM2 ?? panel ?? saved;
  if (areaM2 === undefined) return undefined;
  if (!Number.isFinite(areaM2) || areaM2 <= 0) throw new DemandProfileError(`${input.node} needs a positive floor_area in m².`);
  const zone = source === "zone" ? link : undefined;
  const uncategorized = zone?.spaces.filter((s) => !s.category).length;
  const origin = zone ? `selected spaces in ${zone.zoneId}` : { read: "this read (what-if only)", manual: "manual entry", panel: "panel facts", profile: "saved profile (default only, verify on this panel)", zone: "zone" }[source];
  const review = `${areaM2} m² from ${origin}. ${uncategorized ? `${uncategorized} ${uncategorized === 1 ? "space lacks" : "spaces lack"} a use category. ` : ""}Verify gross vs net area and exclusions before issue.`;
  return { areaM2, source, review, ...(zone ? { zoneId: zone.zoneId, spaces: zone.spaces } : {}) };
}

function profileDemand(nec: NecEdition, profile: DemandProfile, input: DemandInput, options: Pick<ProfileRulesOptions, "facts" | "savedFacts">, usesArea: boolean): DemandResult {
  // Nearest wins: what the caller gave, then what the node says about itself, then what was saved with the profile.
  const declared = new Set((profile.facts ?? []).map((f) => f.name));
  const own = input.nodeFacts ? parseNodeDemandFacts(input.nodeFacts) : null;
  // A note, not a refusal: a model that already holds one keeps its schedules.
  const ownNotes = unreadFacts(profile, options.savedFacts).map((name) => `${name} is saved with ${profile.label}, which doesn't read it.`);
  const ownFacts: Record<string, number> = {};
  if (own) {
    // A fact the profile reads that can't be read would change the printed
    // demand silently (its default, or nothing, in its place), so the method
    // is refused in words. With no name to go by, a profile that reads facts
    // can't tell it isn't one of them. Anything else stays a note.
    const refused = own.problems.filter((_, i) => {
      const name = own.unread[i];
      return name === "" ? declared.size > 0 : name !== undefined && declared.has(name);
    });
    if (refused.length > 0) throw new DemandProfileError(`${input.node}'s demand facts can't be read: ${refused.join("; ")}. Fix ${NODE_DEMAND_FACTS_KEY} on ${input.node}.`);
    for (const problem of own.problems) ownNotes.push(`${input.node}'s demand facts: ${problem}, so it is not used.`);
    for (const [name, value] of Object.entries(own.facts)) {
      if (declared.has(name)) ownFacts[name] = value;
      else ownNotes.push(`${input.node} gives ${name}, which ${profile.label} doesn't read.`);
    }
  }
  const areaBasis = usesArea ? areaFor(input, options.facts?.floor_area, ownFacts.floor_area, options.savedFacts?.floor_area) : undefined;
  if (areaBasis?.source === "profile" && profile.factLoads?.some((load) => load.fact === "floor_area" && load.requiredPositive)) {
    throw new DemandProfileError(`${input.node} needs a positive floor_area for the space served. Set a panel area or link selected spaces. A saved profile default cannot establish that area.`);
  }
  const merged = { ...options.savedFacts, ...ownFacts, ...options.facts, ...(areaBasis ? { floor_area: areaBasis.areaM2 } : {}) };
  const facts = Object.keys(merged).length > 0 ? merged : undefined;
  const fromNode = new Set(Object.keys(ownFacts).filter((name) => !(options.facts && name in options.facts)));
  if (areaBasis) {
    if (areaBasis.source !== "panel") fromNode.delete("floor_area");
    ownNotes.push(areaBasis.review);
  }
  const loads = input.loads.map((l) => ({ class: l.loadClass, value: l.va, quantity: l.quantity, continuous: l.continuous, label: l.label.slice(0, 120) }));
  // A profile can supply fixed or fact-derived loads without any modelled devices.
  const out = evaluateDemandProfile(profile, { loads, ...(facts ? { facts } : {}) });
  const lines: DemandLine[] = out.rows.map((r) => ({ key: r.key, label: r.label, units: r.units, connectedVa: r.connected, demandVa: r.demand, factor: r.factor, basis: r.basis, cite: r.cite.map((c) => c.text) }));
  const adder = profile.lines.find((l) => l.kind === "largest_adder");
  const motor = adder ? out.rows.find((r) => r.key === adder.key) : undefined;
  const sizingA = out.sizing === null ? null : ampsFromVa(q(out.sizing, "VA"), q(input.system.lineToLine, "V"), input.system.phases);
  return {
    lines,
    ...(areaBasis ? { areaBasis } : {}),
    connectedVa: out.connected,
    demandVa: out.demand,
    continuousVa: out.continuous,
    sizingVa: out.sizing,
    ...(out.sizingHold ? { sizingHold: out.sizingHold } : {}),
    largestMotor: motor && adder && adder.kind === "largest_adder" && adder.factor > 0 ? { label: motor.basis, va: motor.demand / adder.factor, adderVa: motor.demand } : null,
    minimumDeviceA: sizingA !== null && sizingA > 0 ? nextStandardRating(nec, sizingA) : null,
    notes: [...out.facts.map((f) => `${f.label}: ${f.value} ${f.unit}${f.given ? (fromNode.has(f.name) ? ` (set on ${input.node})` : "") : " (the profile's default)"}.`), ...ownNotes, ...out.notes],
  };
}

/**
 * The smallest phase conductor a `deviceA` breaker protects (Table 310.16 at
 * the 110.14(C) termination column, 240.4(B)/(D)) and its Table 250.122 EGC.
 * Schedules print it where the engineer chose no conductors; an engineer's
 * set (voltage-drop upsizing, parallel sets) always prints instead.
 */
function necMinimumConductors(nec: NecEdition, deviceA: number, material: ConductorSet["material"], options: NecRulesOptions): MinimumConductors | null {
  if (!(deviceA > 0)) return null;
  const m = material === "cu" ? "copper" : "aluminum";
  const terminal = defaultTerminalTemp(nec, deviceA);
  for (const size of CONDUCTOR_SIZES) {
    const r = conductorAmpacity(nec, { size, material: m, insulationTempC: options.insulationTempC ?? 90, terminalTempC: terminal.tempC, ambientC: options.ambientC ?? 30, currentCarrying: 3 });
    if (r.allowable === null) continue;
    const p = protection(nec, size, m, r.allowable, deviceA, true);
    if (!p.ok) continue;
    const egc = egcFromTable(nec, deviceA, m);
    return { phaseSize: size, ...(egc ? { groundSize: egc.size } : {}), cite: [...r.cite, terminal.cite, ...p.cite, ...(egc ? [egc.cite] : [])].map((c) => c.text) };
  }
  return null;
}

function necDemand(nec: NecEdition, occupancy: LightingOccupancy, input: DemandInput): DemandResult {
  const loads: CalcDemandInput["loads"] = [];
  for (const l of input.loads) {
    if (!(l.va > 0) || l.quantity < 1) continue;
    for (let left = l.quantity; left > 0; left -= MAX_QUANTITY) loads.push({ label: l.label.slice(0, 120), class: l.loadClass, va: l.va, quantity: Math.min(left, MAX_QUANTITY), continuous: l.continuous });
  }
  if (loads.length === 0) return { lines: [], connectedVa: 0, demandVa: 0, continuousVa: 0, sizingVa: 0, largestMotor: null, minimumDeviceA: null, notes: [] };
  const out = demandLoad(nec, { node: input.node.slice(0, 80), occupancy, voltage_v: input.system.lineToLine, phases: input.system.phases, loads });
  const d = out.detail;
  const lines: DemandLine[] = d.rows.map((r) => ({ key: r.key, label: r.label, units: r.units, connectedVa: r.connectedVa, demandVa: r.demandVa, factor: r.factor, basis: r.basis, cite: r.cite.map((c) => c.text) }));
  const motor = d.rows.find((r) => r.key === "largest_motor");
  const continuousVa = d.rows.reduce((a, r) => a + r.continuousVa, 0);
  return {
    lines,
    connectedVa: d.connectedVa,
    demandVa: d.demandVa,
    continuousVa,
    sizingVa: d.sizingVa,
    largestMotor: motor ? { label: motor.basis, va: motor.demandVa / nec.tables.LARGEST_MOTOR_EXTRA, adderVa: motor.demandVa } : null,
    minimumDeviceA: d.minimumOcpdA,
    notes: out.issues.map((i) => i.message),
  };
}

function necAmpacity(nec: NecEdition, c: ConductorSet, deviceA: number | null, options: NecRulesOptions): AmpacityAnswer | null {
  const size = parseConductorSize(c.phaseSize);
  if (!size) return null;
  const terminal = defaultTerminalTemp(nec, deviceA ?? Number.POSITIVE_INFINITY);
  const r = conductorAmpacity(nec, { size, material: c.material === "cu" ? "copper" : "aluminum", insulationTempC: options.insulationTempC ?? 90, terminalTempC: terminal.tempC, ambientC: options.ambientC ?? 30, currentCarrying: 3 });
  if (r.allowable === null) return null;
  const sets = Math.max(1, c.sets);
  return {
    amps: r.allowable * sets,
    basis: `${sets > 1 ? `${sets} x ` : ""}${Math.round(r.allowable)} A for ${sizeLabel(size)} ${c.material === "cu" ? "Cu" : "Al"} at ${r.terminalColumnTempC}°C terminations`,
    cite: [...r.cite, terminal.cite].map((x) => x.text),
  };
}
