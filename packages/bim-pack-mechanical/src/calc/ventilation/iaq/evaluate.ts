// SPDX-License-Identifier: Apache-2.0
import type { VentilationCite } from "../kernel-seam";
import { VENTILATION_STANDARDS, ventilationCite } from "../standards";
import { contaminantRow, IAQP_LIMIT_SETS, type ContaminantRole, type IaqpEdition } from "./contaminants";
import type { IaqDesign } from "./design";
import { outdoorAirFor, solveBalance, totalExhaust, totalSupply, type BalanceInput, type BalanceResult } from "./solve";
import { areaEmission, cfmToM3h, CONCENTRATION_LABEL, emissionFactor, m3hToCfm, type ConcentrationUnit, type EmissionUnit } from "./units";

/**
 * Two separate tests over one mass balance.
 *
 * Equivalence (IMC 403.2, exception): each contaminant's highest zone
 * concentration at the proposed outdoor air, with the tested cleaning, against
 * the same sources at the 403.3 outdoor air and no cleaning.
 *
 * IAQ procedure (ASHRAE 62.1): the same proposed concentrations against the
 * design limits and mixtures of the edition asked for.
 *
 * One never stands in for the other, and a missing input is never a pass.
 */

type Design = Omit<IaqDesign, "unitId" | "zones">;

export interface IaqSystem {
  readonly label: string;
  readonly zones: readonly { readonly id: string; readonly name: string; readonly people: number; readonly areaFt2: number; readonly supplyCfm: number; readonly exhaustCfm: number; readonly ez: number }[];
  readonly outdoorAirCfm: number | null;
  readonly codeOutdoorAirCfm: number | null;
  /** What couldn't be read from the model. Nothing is worked out while there is any. */
  readonly missing?: readonly string[];
}

export type IaqOutcome = "passes" | "fails" | "cannot_show";

export interface IaqStream {
  /** Highest zone concentration and the zone it is in. */
  readonly peak: number;
  readonly peakZone: string;
  readonly supply: number;
  readonly return: number;
  readonly zones: readonly { readonly zoneId: string; readonly name: string; readonly value: number }[];
}

export interface IaqContaminantResult {
  readonly id: string;
  readonly name: string;
  readonly unit: ConcentrationUnit;
  readonly role: ContaminantRole;
  readonly outdoor: number | null;
  readonly outdoorSource: string | null;
  /** What each zone's people, area and other sources give off, in the contaminant's unit times m³/h. */
  readonly emission: readonly { readonly zoneId: string; readonly value: number }[] | null;
  readonly emissionText: string;
  readonly emissionSource: string | null;
  /** Fraction taken out of each airstream by tested cleaners, and clean air delivered in rooms. */
  readonly credit: { readonly outdoorAir: number; readonly return: number; readonly supply: number; readonly roomCfm: number };
  readonly missing: readonly string[];
  /** At the 403.3 outdoor air, with no cleaning. */
  readonly atCodeRate: IaqStream | null;
  readonly atProposed: IaqStream | null;
  readonly equivalence: IaqOutcome | null;
  /** Zones above their own concentration at the 403.3 rate. The test compares the highest zone, so this can be filled in when it passes. */
  readonly zonesAbove: readonly string[];
  readonly lowestOutdoorAirCfm: number | null;
  readonly highestOutdoorAirCfm: number | null;
  readonly limit: { readonly value: number; readonly authority: string; readonly outcome: IaqOutcome; readonly missing: readonly string[] } | null;
}

export interface IaqMixtureResult {
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
  /** Highest sum of concentration over limit in any zone; the limit is under 1. */
  readonly sum: number | null;
  readonly zone: string | null;
  readonly outcome: IaqOutcome;
  readonly missing: readonly string[];
}

export interface IaqCleanerLine {
  readonly cleaner: string;
  readonly position: string;
  readonly contaminantId: string | null;
  readonly contaminant: string;
  readonly claimed: string;
  readonly credited: string;
  readonly test: string;
  readonly source: string;
}

export interface IaqIssue {
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly cite: readonly VentilationCite[];
}

export interface IaqResult {
  readonly system: IaqSystem;
  readonly supplyCfm: number;
  readonly exhaustCfm: number;
  readonly contaminants: readonly IaqContaminantResult[];
  readonly cleaners: readonly IaqCleanerLine[];
  readonly equivalence: {
    readonly outcome: IaqOutcome;
    readonly text: string;
    readonly missing: readonly string[];
    readonly codeOutdoorAirCfm: number | null;
    readonly proposedOutdoorAirCfm: number | null;
    /** Least outdoor air at which every contaminant passes; null when none does or it can't be worked out. 0 with no `setBy`: the cleaning carries the whole list, so the test sets none. */
    readonly lowestOutdoorAirCfm: number | null;
    readonly setBy: string | null;
    /** The same in words, or why it can't be worked out. */
    readonly leastText: string;
    readonly contaminant: string | null;
    readonly zone: string | null;
    readonly cite: VentilationCite;
  };
  readonly iaqProcedure: {
    readonly edition: IaqpEdition;
    readonly label: string;
    readonly outcome: IaqOutcome;
    readonly text: string;
    readonly missing: readonly string[];
    readonly mixtures: readonly IaqMixtureResult[];
    readonly limitsSource: string;
    readonly cites: readonly VentilationCite[];
  } | null;
  readonly issues: readonly IaqIssue[];
  /** What every reader must see beside either result. */
  readonly notes: readonly string[];
}

export const EQUIVALENCE_CITE = ventilationCite("IMC", VENTILATION_STANDARDS.imc.edition, "403.2, exception");
const RATE_CITE = ventilationCite("IMC", VENTILATION_STANDARDS.imc.edition, "403.3");

export const OUTCOME_TEXT: Readonly<Record<IaqOutcome, string>> = {
  passes: "Passes the test with these inputs",
  fails: "Does not pass",
  cannot_show: "Can't be shown",
};
export const CODE_OFFICIAL_NOTE = "The code official has to accept an engineered ventilation design before the outdoor air is reduced on it. This is a calculation for that review, not an approval.";
export const BIOEFFLUENT_NOTE = "Only outdoor air, or a CO2 removal device with test data, lowers CO2. Filters, ionizers and other air cleaners do not. Body odors and anything else people give off that is not on this list rise as outdoor air falls, and no test here covers them.";
export const LISTED_ONLY_NOTE = "Only the listed contaminants were tested. Steady state, every zone at its full people count, supply airflows as stated, no infiltration or air passing between zones.";

/** Zero is what the arithmetic gives when cleaning carries the whole list. It is never an outdoor airflow to design to. */
const NO_LEAST_NOTE = "The cleaning alone holds every listed contaminant, so this test sets no least outdoor air. That is not a reason to supply none: what people give off is mostly not on this list.";

const NUM = [0, 1, 2, 3].map((d) => new Intl.NumberFormat("en-US", { maximumFractionDigits: d }));
const TWO_FIGURES = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2 });
/** Three figures or whole numbers: enough to compare, no more than the inputs hold. Never 0 for something that is there. */
export const iaqFigure = (v: number): string => {
  const a = Math.abs(v);
  return (a > 0 && a < 0.01 ? TWO_FIGURES : (NUM[a >= 100 || a === 0 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3] as Intl.NumberFormat)).format(v);
};
/** "from a to b", with more figures when three would print them alike. */
const rises = (from: number, to: number): string => {
  const more = (v: number): string => v.toLocaleString("en-US", { maximumSignificantDigits: 6 });
  return iaqFigure(from) === iaqFigure(to) ? `from ${more(from)} to ${more(to)}` : `from ${iaqFigure(from)} to ${iaqFigure(to)}`;
};
const cfm = (v: number): string => `${(NUM[0] as Intl.NumberFormat).format(v)} cfm`;
const pct = (v: number): string => `${(NUM[1] as Intl.NumberFormat).format(v * 100)}%`;
const list = (items: readonly string[]): string => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const cannot = (missing: readonly string[]): string => `${OUTCOME_TEXT.cannot_show}: missing ${missing.join("; ")}`;
const POSITION_TEXT = { outdoor_air: "Outdoor air", return: "Return air", supply: "Supply air", room: "In the room" } as const;
/** Arithmetic noise, far under any figure printed. */
const EPS = 1e-9;
const under = (value: number, limit: number): boolean => value <= limit + EPS * Math.max(1, Math.abs(limit));

interface Prepared {
  readonly id: string;
  readonly name: string;
  readonly unit: ConcentrationUnit;
  readonly molarMass: number | null;
  readonly role: ContaminantRole;
  readonly stated: Design["contaminants"][number];
}

/** Every cleaner's line for every contaminant, and why a claim gets no credit. */
function cleanerLines(design: Design, prepared: readonly Prepared[], zoneName: (id: string) => string): IaqCleanerLine[] {
  return design.cleaners.flatMap((c): IaqCleanerLine[] => {
    const where = c.zone === undefined ? `${POSITION_TEXT[c.position]}${c.share < 1 ? `, ${pct(c.share)} of it` : ""}` : `In ${zoneName(c.zone)}`;
    const base = { cleaner: c.name, position: where };
    const known = new Set(prepared.map((p) => p.id));
    return [
      ...prepared.map((p): IaqCleanerLine => {
        const r = c.removal.find((x) => x.contaminant === p.id);
        if (!r) return { ...base, contaminantId: p.id, contaminant: p.name, claimed: "None", credited: "No credit: no test data", test: "—", source: "—" };
        const claimed = r.cleanAirCfm !== undefined ? `${cfm(r.cleanAirCfm)} clean air${r.endOfLifeCleanAirCfm === undefined ? "" : `, ${cfm(r.endOfLifeCleanAirCfm)} at end of life`}` : `${pct(r.fraction ?? 0)}${r.endOfLife === undefined ? "" : `, ${pct(r.endOfLife)} at end of life`}`;
        if (!r.test) return { ...base, contaminantId: p.id, contaminant: p.name, claimed, credited: "No credit: a claim with no test", test: "—", source: "—" };
        return { ...base, contaminantId: p.id, contaminant: p.name, claimed, credited: r.cleanAirCfm !== undefined ? cfm(creditedCfm(r)) : pct(credited(r) * c.share), test: `${r.test.method}. ${r.test.conditions}`, source: r.test.source };
      }),
      ...c.removal.filter((r) => !known.has(r.contaminant)).map((r): IaqCleanerLine => ({ ...base, contaminantId: null, contaminant: contaminantRow(r.contaminant)?.name ?? r.contaminant, claimed: "—", credited: "Not used: this contaminant isn't in the calculation", test: "—", source: "—" })),
      { ...base, contaminantId: null, contaminant: "Ozone given off", claimed: c.ozone ? `${iaqFigure(c.ozone.mgPerHour)} mg/h` : "NOT STATED", credited: c.ozone ? (c.ozone.mgPerHour > 0 ? "Added as a source" : "None") : "—", test: "—", source: c.ozone?.source ?? "—" },
    ];
  });
}

type Removal = Design["cleaners"][number]["removal"][number];
/** Media wears out: the lower of the new and the end-of-life fraction is what is there for the whole life. */
const credited = (r: Removal): number => Math.min(r.fraction ?? 0, r.endOfLife ?? 1);
const creditedCfm = (r: Removal): number => Math.min(r.cleanAirCfm ?? 0, r.endOfLifeCleanAirCfm ?? Infinity);
const tested = (c: Design["cleaners"][number], id: string): Removal | undefined => c.removal.find((r) => r.contaminant === id && r.test !== undefined);

export function evaluateIaq(design: Design, system: IaqSystem): IaqResult {
  const issues: IaqIssue[] = [];
  const say = (severity: IaqIssue["severity"], message: string, cite: readonly VentilationCite[] = []): void => void issues.push({ severity, message, cite });
  const zoneIds = new Set(system.zones.map((z) => z.id));
  const zoneName = (id: string): string => system.zones.find((z) => z.id === id)?.name ?? id;

  const prepared: Prepared[] = design.contaminants.map((c) => {
    const known = contaminantRow(c.id);
    return { id: c.id, name: known?.name ?? c.name ?? c.id, unit: known?.unit ?? c.unit ?? "ug/m3", molarMass: known ? known.molarMass : (c.molarMass ?? null), role: c.role ?? known?.role ?? "test", stated: c };
  });

  // ── What stops the whole calculation ──
  const blocked: string[] = [...(system.missing ?? [])];
  for (const c of design.cleaners) if (c.zone !== undefined && !zoneIds.has(c.zone)) blocked.push(`a zone "${c.zone}" for ${c.name}: ${system.label} has no such zone`);
  for (const p of prepared) for (const s of p.stated.sources ?? []) if (!zoneIds.has(s.zone)) blocked.push(`a zone "${s.zone}" for a source of ${p.name}: ${system.label} has no such zone`);
  const supplyCfm = totalSupply(system.zones.map((z) => ({ supply: z.supplyCfm })));
  const exhaustCfm = totalExhaust(system.zones.map((z) => ({ exhaust: z.exhaustCfm })));
  if (system.zones.length === 0 && blocked.length === 0) blocked.push("the zones and their airflows");
  for (const z of system.zones) if (z.exhaustCfm > z.supplyCfm + EPS) blocked.push(`the source of the air exhausted from ${z.name}: ${cfm(z.exhaustCfm)} leaves and ${cfm(z.supplyCfm)} is supplied, and air passing between zones isn't covered here`);
  const flowProblem = (vo: number | null, what: string, absent: string): string | null =>
    blocked.length > 0 ? null
    : vo === null ? absent
    : vo > supplyCfm + EPS * supplyCfm ? `an airflow that can be supplied: ${what} is ${cfm(vo)} and the supply air is ${cfm(supplyCfm)}`
    : vo + EPS * supplyCfm < exhaustCfm ? `makeup for the exhaust: ${what} is ${cfm(vo)} and ${cfm(exhaustCfm)} is exhausted from the zones`
    : null;
  const codeProblem = flowProblem(system.codeOutdoorAirCfm, "the 403.3 outdoor air", "the outdoor air required by 403.3");
  const proposedProblem = flowProblem(system.outdoorAirCfm, "the proposed outdoor air", "the proposed outdoor air");
  const vCode = blocked.length === 0 && codeProblem === null ? cfmToM3h(system.codeOutdoorAirCfm as number) : null;
  const vProposed = blocked.length === 0 && proposedProblem === null ? cfmToM3h(system.outdoorAirCfm as number) : null;

  // ── Ozone the cleaners make ──
  const ozoneUnknown = design.cleaners.filter((c) => c.ozone === undefined).map((c) => c.name);
  const ozoneMade = design.cleaners.filter((c) => (c.ozone?.mgPerHour ?? 0) > 0).map((c) => c.name);
  const ozoneListed = prepared.some((p) => p.id === "ozone");
  const ozoneMissing: string[] = [];
  if (!ozoneListed && ozoneMade.length > 0) ozoneMissing.push(`ozone in the contaminant list: ${list(ozoneMade)} ${ozoneMade.length === 1 ? "gives" : "give"} it off`);
  if (!ozoneListed && ozoneUnknown.length > 0) ozoneMissing.push(`the ozone given off by ${list(ozoneUnknown)}`);

  const lowerCfm = exhaustCfm;
  const contaminants = prepared.map((p): IaqContaminantResult & { readonly range: { readonly min: number | null; readonly max: number | null; readonly zone: string } | null } => {
    const { stated } = p;
    const missing: string[] = [];
    if (!stated.outdoor) missing.push(`the outdoor level of ${p.name}`);
    const parts: string[] = [];
    const emissionSources: string[] = [];
    const factor = (unit: EmissionUnit): number => {
      const f = emissionFactor(unit, p.unit, p.molarMass);
      if (f !== null) return f;
      missing.push(`the molar mass of ${p.name}, to read ${unit} in ${CONCENTRATION_LABEL[p.unit]}`);
      return 0;
    };
    const perPerson = stated.perPerson ? stated.perPerson.value * factor(stated.perPerson.unit) : 0;
    let perFt2 = 0;
    if (stated.perPerson) {
      parts.push(`${iaqFigure(stated.perPerson.value)} ${emissionText(stated.perPerson.unit)} per person`);
      emissionSources.push(stated.perPerson.source);
    }
    if (stated.perArea) {
      const a = areaEmission(stated.perArea.unit);
      perFt2 = stated.perArea.value * a.perFt2 * factor(a.unit);
      parts.push(`${iaqFigure(stated.perArea.value)} ${emissionText(stated.perArea.unit)}`);
      emissionSources.push(stated.perArea.source);
    }
    for (const s of stated.sources ?? []) {
      parts.push(`${iaqFigure(s.value)} ${emissionText(s.unit)} in ${zoneName(s.zone)}`);
      emissionSources.push(s.source);
    }
    if (parts.length === 0) missing.push(`how much ${p.name} the people and rooms give off (0 needs a source too)`);
    const emission = system.zones.map((z) => perPerson * z.people + perFt2 * z.areaFt2 + (stated.sources ?? []).filter((s) => s.zone === z.id).reduce((t, s) => t + s.value * factor(s.unit), 0));

    const pass = { outdoor_air: 1, return: 1, supply: 1 };
    const room = system.zones.map(() => 0);
    const made = system.zones.map(() => 0);
    let supplyEmission = 0;
    for (const c of design.cleaners) {
      const r = tested(c, p.id);
      if (c.position === "room") {
        const i = system.zones.findIndex((z) => z.id === c.zone);
        if (i >= 0 && r) room[i] = (room[i] as number) + creditedCfm(r);
        if (i >= 0 && p.id === "ozone") made[i] = (made[i] as number) + (c.ozone?.mgPerHour ?? 0) * factor("mg/h");
        continue;
      }
      if (r) pass[c.position] *= 1 - credited(r) * c.share;
      if (p.id === "ozone") supplyEmission += (c.ozone?.mgPerHour ?? 0) * factor("mg/h");
    }
    const credit = { outdoorAir: 1 - pass.outdoor_air, return: 1 - pass.return, supply: 1 - pass.supply, roomCfm: room.reduce((t, v) => t + v, 0) };

    const ozoneOpen = p.id === "ozone" && ozoneUnknown.length > 0;
    const uniqueMissing = [...new Set(missing)];
    const proposedMissing = [...uniqueMissing, ...(ozoneOpen ? [`the ozone given off by ${list(ozoneUnknown)}`] : [])];
    const known = uniqueMissing.length === 0 && blocked.length === 0 && stated.outdoor !== undefined;
    const outdoor = stated.outdoor?.value ?? null;
    const zones = system.zones.map((z, i) => ({ supply: cfmToM3h(z.supplyCfm), exhaust: cfmToM3h(z.exhaustCfm), ez: z.ez, emission: emission[i] as number, cleanAir: 0 }));
    const base: BalanceInput = { zones, outdoorConcentration: outdoor ?? 0, removal: { outdoorAir: 0, return: 0, supply: 0 }, supplyEmission: 0 };
    const cleaned: BalanceInput = {
      zones: zones.map((z, i) => ({ ...z, emission: z.emission + (made[i] as number), cleanAir: cfmToM3h(room[i] as number) })),
      outdoorConcentration: outdoor ?? 0,
      removal: { outdoorAir: credit.outdoorAir, return: credit.return, supply: credit.supply },
      supplyEmission,
    };
    const stream = (b: BalanceResult | null): IaqStream | null => {
      if (!b) return null;
      const values = b.zones.map((value, i) => ({ zoneId: system.zones[i]?.id ?? "", name: system.zones[i]?.name ?? "", value }));
      const top = values.reduce((a, z) => (z.value > a.value ? z : a));
      return { peak: top.value, peakZone: top.name, supply: b.supply, return: b.return, zones: values };
    };
    const atCodeRate = known && vCode !== null ? stream(solveBalance(base, vCode)) : null;
    const atProposed = known && vProposed !== null ? stream(solveBalance(cleaned, vProposed)) : null;
    if (known && vProposed !== null && !atProposed) proposedMissing.push(`anything that takes ${p.name} away: with no outdoor air, exhaust or tested cleaning it never settles`);

    const passes = atCodeRate && atProposed ? under(atProposed.peak, atCodeRate.peak) : null;
    const equivalence: IaqOutcome = passes === null ? "cannot_show" : !passes ? "fails" : proposedMissing.length > 0 ? "cannot_show" : "passes";
    const found = atCodeRate && !ozoneOpen ? outdoorAirFor(cleaned, atCodeRate.peak, cfmToM3h(lowerCfm), cfmToM3h(supplyCfm)) : null;
    const range = found ? { min: found.min === null ? null : m3hToCfm(found.min), max: found.max === null ? null : m3hToCfm(found.max), zone: system.zones[found.zone]?.name ?? "" } : null;

    const set = design.iaqProcedure ? IAQP_LIMIT_SETS[design.iaqProcedure.edition] : null;
    const listed = set?.limits.find((l) => l.contaminant === p.id && (design.iaqProcedure?.animals || !set.animalsOnly.includes(p.id)));
    const own = stated.limit ? { limit: stated.limit.value, authority: stated.limit.source } : null;
    const governing = set ? (listed && own ? (own.limit < listed.limit ? own : listed) : (listed ?? own)) : null;
    const limitMissing = [...proposedMissing];
    if (set?.endOfLife.includes(p.id)) {
      const worn = design.cleaners.filter((c) => { const r = tested(c, p.id); return r !== undefined && r.endOfLife === undefined && r.endOfLifeCleanAirCfm === undefined; }).map((c) => c.name);
      if (worn.length > 0) limitMissing.push(`the end-of-life removal of ${p.name} by ${list(worn)}, which ${set.label} asks for`);
    }
    if (governing && proposedProblem) limitMissing.push(proposedProblem);
    const limit = governing
      ? { value: governing.limit, authority: governing.authority, missing: limitMissing, outcome: ((): IaqOutcome => (atProposed && !under(atProposed.peak, governing.limit) ? "fails" : !atProposed || limitMissing.length > 0 ? "cannot_show" : "passes"))() }
      : null;

    return {
      id: p.id, name: p.name, unit: p.unit, role: p.role,
      outdoor, outdoorSource: stated.outdoor?.source ?? null,
      emission: uniqueMissing.length > 0 ? null : emission.map((value, i) => ({ zoneId: system.zones[i]?.id ?? "", value })),
      emissionText: parts.join(" + ") || "NOT STATED",
      emissionSource: emissionSources.length > 0 ? [...new Set(emissionSources)].join("; ") : null,
      credit, missing: proposedMissing, atCodeRate, atProposed,
      equivalence: p.role === "test" ? equivalence : null,
      zonesAbove: atCodeRate && atProposed ? atProposed.zones.filter((z, i) => !under(z.value, atCodeRate.zones[i]?.value ?? 0)).map((z) => z.name) : [],
      lowestOutdoorAirCfm: range?.min ?? null, highestOutdoorAirCfm: range?.max ?? null,
      limit, range,
    };
  });

  // ── Test 1: IMC 403.2 equivalence ──
  const counted = contaminants.filter((c) => c.role === "test");
  const eqMissing = [...new Set([
    ...blocked,
    ...(codeProblem ? [codeProblem] : []),
    ...(proposedProblem ? [proposedProblem] : []),
    ...(counted.length === 0 ? ["a contaminant to test (an indicator doesn't count)"] : []),
    ...counted.flatMap((c) => c.missing),
    ...ozoneMissing,
  ])];
  const failing = counted.filter((c) => c.equivalence === "fails");
  const eqOutcome: IaqOutcome = failing.length > 0 ? "fails" : eqMissing.length > 0 ? "cannot_show" : "passes";
  let lowest: number | null = null;
  let setBy: string | null = null;
  let leastText = "The least outdoor air can't be worked out until the missing inputs are given.";
  let governing: (typeof counted)[number] | null = null;
  // The least outdoor air doesn't need a proposal to be worked out.
  if (counted.length > 0 && eqMissing.every((m) => m === proposedProblem)) {
    const least = Math.max(lowerCfm, ...counted.map((c) => c.range?.min ?? Infinity));
    const most = Math.min(...counted.map((c) => c.range?.max ?? -Infinity));
    const tight = counted.reduce((a, c) => ((c.range?.min ?? Infinity) > (a.range?.min ?? Infinity) + 1e-6 ? c : a));
    if (Number.isFinite(least) && least <= most + 1e-6) {
      lowest = least;
      governing = (tight.range?.min ?? 0) > lowerCfm + 1e-6 ? tight : null;
      setBy = governing ? `${governing.name} in ${governing.range?.zone}` : lowerCfm > 0 ? "makeup for the zone exhaust" : null;
      if (setBy === null) say("warning", NO_LEAST_NOTE);
      leastText = setBy === null ? NO_LEAST_NOTE : `Least outdoor air that passes: ${cfm(Math.ceil(least - 1e-6))}, set by ${setBy}.`;
    } else {
      governing = counted.find((c) => c.range?.min == null) ?? tight;
      setBy = `${governing.name} in ${governing.range?.zone}`;
      leastText = `No outdoor airflow passes every contaminant. ${setBy} stops it.`;
    }
  } else if (failing[0]) {
    // The one that rises the most.
    const rise = (c: (typeof counted)[number]): number => (c.atProposed && c.atCodeRate && c.atCodeRate.peak > 0 ? c.atProposed.peak / c.atCodeRate.peak : Infinity);
    governing = failing.reduce((a, c) => (rise(c) > rise(a) ? c : a), failing[0]);
  }
  const missingText = eqMissing.length > 0 ? ` Also missing ${eqMissing.join("; ")}.` : "";
  const eqText =
    eqOutcome === "cannot_show" ? cannot(eqMissing)
    : eqOutcome === "fails" ? `${OUTCOME_TEXT.fails}: ${list(failing.map((c) => `${c.name} rises ${rises(c.atCodeRate?.peak ?? 0, c.atProposed?.peak ?? 0)} ${CONCENTRATION_LABEL[c.unit]}`))}.${missingText}`
    : OUTCOME_TEXT.passes;

  // ── Test 2: ASHRAE 62.1 IAQ procedure ──
  const set = design.iaqProcedure ? IAQP_LIMIT_SETS[design.iaqProcedure.edition] : null;
  const iaqProcedure = !set ? null : ((): IaqResult["iaqProcedure"] => {
    const needed = set.limits.filter((l) => design.iaqProcedure?.animals || !set.animalsOnly.includes(l.contaminant));
    const find = (id: string) => contaminants.find((c) => c.id === id);
    const absent = needed.filter((l) => !find(l.contaminant)).map((l) => contaminantRow(l.contaminant)?.name ?? l.contaminant);
    const mixtureResults = set.mixtures.map((m): IaqMixtureResult => {
      const members = m.members.map((id) => ({ name: contaminantRow(id)?.name ?? id, result: find(id) }));
      const gaps = members.flatMap((x) => (x.result?.atProposed && x.result.limit && x.result.limit.missing.length === 0 ? [] : [x.name]));
      const sums = system.zones.map((z, i) => ({ zone: z.name, sum: members.reduce((t, x) => t + (x.result?.atProposed && x.result.limit ? (x.result.atProposed.zones[i]?.value ?? 0) / x.result.limit.value : 0), 0) }));
      const top = sums.reduce<{ zone: string; sum: number } | null>((a, s) => (a === null || s.sum > a.sum ? s : a), null);
      const over = top !== null && top.sum >= 1;
      return { id: m.id, name: m.name, members: members.map((x) => x.name), sum: gaps.length > 0 && !over ? null : (top?.sum ?? null), zone: gaps.length > 0 && !over ? null : (top?.zone ?? null), outcome: over ? "fails" : gaps.length > 0 ? "cannot_show" : "passes", missing: gaps };
    });
    const limited = contaminants.filter((c) => c.limit !== null);
    const missing = [...new Set([
      ...blocked,
      ...(proposedProblem ? [proposedProblem] : []),
      ...(absent.length > 0 ? [`${list(absent)}, which ${set.label} lists`] : []),
      ...limited.flatMap((c) => c.limit?.missing ?? []),
      ...ozoneMissing.filter((m) => !m.startsWith("ozone in the contaminant list") || !absent.includes("Ozone")),
    ])];
    const over = [
      ...limited.filter((c) => c.limit?.outcome === "fails").map((c) => `${c.name} is ${iaqFigure(c.atProposed?.peak ?? 0)} ${CONCENTRATION_LABEL[c.unit]} and its limit is ${iaqFigure(c.limit?.value ?? 0)}`),
      ...mixtureResults.filter((m) => m.outcome === "fails").map((m) => `the ${m.name.toLowerCase()} mixture adds up to ${iaqFigure(m.sum ?? 0)} and has to be under 1`),
    ];
    const outcome: IaqOutcome = over.length > 0 ? "fails" : missing.length > 0 ? "cannot_show" : "passes";
    return {
      edition: set.id, label: set.label, outcome,
      text: outcome === "fails" ? `${OUTCOME_TEXT.fails}: ${list(over)}.${missing.length > 0 ? ` Also missing ${missing.join("; ")}.` : ""}` : outcome === "cannot_show" ? cannot(missing) : OUTCOME_TEXT.passes,
      missing, mixtures: mixtureResults, limitsSource: set.source, cites: [set.limitsCite, set.mixturesCite],
    };
  })();

  // ── What a reviewer should see ──
  for (const b of blocked) say("error", `Missing ${b}.`);
  for (const [i, c] of contaminants.entries()) {
    if (c.role === "test" && c.zonesAbove.length > 0 && c.equivalence === "passes") say("warning", `${c.name}: the highest zone is no higher than at the 403.3 rate, but ${list(c.zonesAbove)} ${c.zonesAbove.length === 1 ? "is" : "are"} higher than ${c.zonesAbove.length === 1 ? "it" : "they"} would be. The test compares the highest zone. Ask whether the code official compares each one.`, [EQUIVALENCE_CITE]);
    if (c.role === "indicator" && c.atCodeRate && c.atProposed && !under(c.atProposed.peak, c.atCodeRate.peak)) say("warning", `${c.name} rises ${rises(c.atCodeRate.peak, c.atProposed.peak)} ${CONCENTRATION_LABEL[c.unit]} at the proposed outdoor air. It is reported as an indicator and not counted in the test. If the code official counts it as a contaminant, the test does not pass.`, [EQUIVALENCE_CITE]);
    const outdoorLimit = c.limit && c.outdoor !== null && c.outdoor > c.limit.value ? c.limit.value : null;
    if (outdoorLimit !== null) say("warning", `The outdoor level of ${c.name}, ${iaqFigure(c.outdoor ?? 0)} ${CONCENTRATION_LABEL[c.unit]}, is already over its limit of ${iaqFigure(outdoorLimit)}. More outdoor air can't bring it under. Only cleaning can.`);
    const stated = prepared[i]?.stated;
    if (stated?.limit && !design.iaqProcedure) say("info", `${c.name} has a limit but no edition of ASHRAE 62.1 was asked for, so nothing was compared with it. Set iaqProcedure.`);
  }
  for (const c of design.cleaners) {
    const claims = c.removal.filter((r) => !r.test && prepared.some((p) => p.id === r.contaminant)).map((r) => contaminantRow(r.contaminant)?.name ?? prepared.find((p) => p.id === r.contaminant)?.name ?? r.contaminant);
    if (claims.length > 0) say("warning", `${c.name} claims to remove ${list(claims)} but gives no test, so it gets no credit for ${claims.length === 1 ? "it" : "them"}.`);
    else if (c.removal.length === 0) say("warning", `${c.name} has no test data for any contaminant, so it gets no credit.`);
  }
  if (!prepared.some((p) => p.id === "co2")) say("warning", "CO2 isn't listed. Add it to see how far the air people breathe out builds up at the proposed outdoor air.");
  if (system.outdoorAirCfm !== null && system.codeOutdoorAirCfm !== null && system.outdoorAirCfm + EPS * supplyCfm >= system.codeOutdoorAirCfm) say("info", `The proposed outdoor air is at least the ${cfm(system.codeOutdoorAirCfm)} that 403.3 asks for, so the exception isn't needed.`, [RATE_CITE]);

  return {
    system, supplyCfm, exhaustCfm,
    contaminants: contaminants.map(({ range: _range, ...c }) => c),
    cleaners: cleanerLines(design, prepared, zoneName),
    equivalence: {
      outcome: eqOutcome, text: eqText, missing: eqMissing,
      codeOutdoorAirCfm: system.codeOutdoorAirCfm, proposedOutdoorAirCfm: system.outdoorAirCfm,
      lowestOutdoorAirCfm: lowest, setBy, leastText, contaminant: governing?.name ?? null, zone: governing?.range?.zone ?? governing?.atProposed?.peakZone ?? null,
      cite: EQUIVALENCE_CITE,
    },
    iaqProcedure, issues,
    notes: [CODE_OFFICIAL_NOTE, BIOEFFLUENT_NOTE, LISTED_ONLY_NOTE],
  };
}

const emissionText = (unit: string): string => unit.replace("ug", "µg").replace(/\/(m|ft)2$/, "·$1²");
