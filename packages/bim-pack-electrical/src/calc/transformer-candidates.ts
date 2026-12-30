// SPDX-License-Identifier: Apache-2.0
import { asElementId, builtinPartType, elementsOfKind, isLiveElement, livePartType, type ModelState, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { supplyStandardRecordId } from "../catalog/supply-standard";
import { hasIncompleteLoad, vaPerAmp, type ElectricalNodeReport } from "../connections/engine";
import { distributionOf, voltageSystemLabel, type DistributionInfo, type VoltageSystem } from "../connections/systems";
import { faultCurrentAt, transformerFaultStep, transformerImpedance } from "./fault-current";

/**
 * Transformer types in the model, each compared with one board's demand and voltage (#229). It compares and shows its
 * working: it never picks one, never adds spare capacity nobody gave, and never sizes the overcurrent protection.
 */

export type CandidateCheck = "matches" | "differs" | "not_known";

export interface TransformerCandidate {
  readonly typeId: string;
  readonly name: string;
  readonly kva: number | null;
  readonly primary: string | null;
  readonly secondary: string | null;
  /** `matches`: everything that could be checked does. `differs`: a check fails. `not_known`: something needed isn't given. */
  readonly result: CandidateCheck;
  readonly checks: { readonly secondary: CandidateCheck; readonly primary: CandidateCheck; readonly load: CandidateCheck };
  /** Why, in words, for every check that doesn't match. */
  readonly reasons: readonly string[];
  /** The board's demand as a percent of the nameplate. */
  readonly loadingPercent: number | null;
  readonly fullLoadA: { readonly primary: number; readonly secondary: number } | null;
  readonly impedancePercent: number | null;
  /** Secondary terminal fault from the source board's known available current and the transformer's %Z. No intervening feeder is counted. */
  readonly secondaryFaultA: number | null;
}

export interface TransformerComparison {
  readonly for: string;
  readonly source: string | null;
  readonly basis: { readonly demandVa: number; readonly continuousVa: number; readonly system: string; readonly notes: readonly string[] };
  /** Smallest rating first, then by name. The order isn't a recommendation. */
  readonly candidates: readonly TransformerCandidate[];
  /** What this comparison doesn't settle. */
  readonly unresolved: readonly string[];
}

export const TRANSFORMER_CANDIDATES_UNRESOLVED: readonly string[] = [
  "Primary and secondary overcurrent protection: not sized or checked here",
  "Inrush and coordination with the devices upstream and downstream",
  "Spare capacity, harmonics (K-factor), temperature rise and altitude",
  "Balance between phases: the demand is compared as one total",
  "Fault current uses the available current at the named source and omits the feeder between it and the transformer.",
];

const systemText = (s: VoltageSystem): string => `${s.lineToNeutral === null ? s.lineToLine : `${s.lineToLine}/${s.lineToNeutral}`} V ${s.phases}-phase ${s.wires}-wire`;
const round1 = (v: number): number => Math.round(v * 10) / 10;

/** The voltage, the phases, and a neutral where one is needed. A 4-wire supply can feed a 3-wire input. */
function systemProblem(needed: VoltageSystem, given: VoltageSystem): string | null {
  if (needed.phases !== given.phases) return `${given.phases}-phase, and ${needed.phases}-phase is needed`;
  if (needed.lineToLine !== given.lineToLine) return `${given.lineToLine} V, and ${needed.lineToLine} V is needed`;
  if (needed.lineToNeutral !== null && given.lineToNeutral === null) return "no neutral, and one is needed";
  return needed.lineToNeutral !== null && needed.lineToNeutral !== given.lineToNeutral ? `${given.lineToNeutral} V to neutral, and ${needed.lineToNeutral} V is needed` : null;
}

export interface TransformerCandidateOptions {
  /** Part types to compare: ids in the model, or library ids such as `builtin:transformer-45kva@1`. Absent: every transformer type in the model. */
  readonly typeIds?: readonly string[];
  /** The board the transformer would be fed from: its voltage is checked, and its available fault current used. */
  readonly sourceId?: string;
}

/** `report` is the board's own demand report under the rules the caller chose, already known to be complete. */
export function transformerCandidates(model: Pick<ModelState, "elements">, boardId: string, report: ElectricalNodeReport, options: TransformerCandidateOptions = {}): TransformerComparison | { readonly refused: string } {
  const { elements } = model;
  const liveDistribution = (id: string) => {
    const part = elements[id];
    return isLiveElement(part) && part.kind === "part" && livePartType(elements, part) ? distributionOf(elements, part) : null;
  };
  const board = elements[boardId], info = liveDistribution(boardId);
  if (board?.kind !== "part" || !info) return { refused: `${boardId} is not a panel, switchboard or transformer.` };
  if (report.nodeId !== board.id || report.kind !== info.kind || report.name !== info.name || report.system !== voltageSystemLabel(info.system)) {
    return { refused: `The demand report does not match ${info.name}. Read its current loads before comparing transformers.` };
  }
  if (report.rules.unavailableReason !== undefined) return { refused: report.rules.unavailableReason };
  if (report.demand.sizingHold) return { refused: report.demand.sizingHold.message };
  if (hasIncompleteLoad(report)) return { refused: `${info.name} has incomplete loads. Check its circuits and downstream feeders before comparing transformers.` };
  const { demandVa, continuousVa, notes } = report.demand;
  if (!Number.isFinite(demandVa)) return { refused: `The demand at ${info.name} must be a finite number of volt-amperes.` };
  if (!(demandVa > 0)) return { refused: `${info.name} has no load to compare (0 VA counted). Circuit its loads first.` };
  // For a transformer already placed, the need is what it supplies; for a board, what it takes in.
  const needed = info.kind === "transformer" ? info.system : info.supply;

  let source: { readonly name: string; readonly system: VoltageSystem; readonly faultA: number | null } | null = null;
  if (options.sourceId !== undefined) {
    const from = liveDistribution(options.sourceId);
    if (!from) return { refused: `${options.sourceId} is not a panel, switchboard or transformer.` };
    if (options.sourceId === boardId) return { refused: `${info.name} can't be both the board fed and the source.` };
    // A transformer's own secondary fault isn't at its bus, so none is claimed for one as the source.
    source = { name: from.name, system: from.system, faultA: from.kind === "transformer" ? null : faultCurrentAt(elements, options.sourceId)?.availableA ?? null };
  }

  // A type is read as a part of it would be, with none of a placed part's own values.
  const asPart = (typeId: string): PartInstance => ({ ...board, typeId: typeId as PartInstance["typeId"], mark: "", values: {} });
  // The model's own type wins over a library one of the same id: the model may hold an edited copy.
  const typesOf = (typeId: string): Readonly<Record<string, PartTypeElement>> => {
    // A tombstone also shadows the library. Only a genuinely absent id can use a library entry.
    if (elements[typeId] !== undefined) {
      const own = livePartType(elements, { typeId: asElementId(typeId) });
      return own ? { [typeId]: own } : {};
    }
    const entry = builtinPartType(typeId);
    return entry ? { [typeId]: { id: asElementId(typeId), kind: "part_type", version: 0, authoredRev: board.authoredRev, definition: entry.definition } } : {};
  };
  // Read a candidate under the same supply standard as the board, including a library type not yet placed.
  const recordId = supplyStandardRecordId();
  const standard = recordId ? elements[recordId] : undefined;
  const read = (types: ReturnType<typeof typesOf>, typeId: string): DistributionInfo | null => {
    const d = distributionOf(standard ? { ...types, [standard.id]: standard } : types, asPart(typeId));
    return d?.kind === "transformer" ? d : null;
  };
  let typeIds: readonly string[];
  if (options.typeIds === undefined) {
    typeIds = elementsOfKind(elements, "part_type").filter((t) => read(typesOf(t.id), t.id) !== null).map((t) => t.id);
    if (typeIds.length === 0) return { refused: "This model has no transformer types to compare. Name the library types you are considering, such as \"builtin:transformer-45kva@1\"." };
  } else {
    typeIds = [...new Set(options.typeIds)];
    const strangers = typeIds.filter((id) => !Object.hasOwn(typesOf(id), id));
    if (strangers.length > 0) return { refused: `${strangers.join(", ")} isn't a part type in this model or the library.` };
    if (typeIds.length === 0) return { refused: "Give at least one transformer type, or leave typeIds out to compare every one in the model." };
  }

  const candidates = typeIds.map((typeId): TransformerCandidate => {
    const types = typesOf(typeId), definition = types[typeId]?.definition, name = definition ? `${definition.familyName}, ${definition.typeName}` : typeId;
    const d = read(types, typeId);
    if (!d) {
      return {
        typeId, name, kva: null, primary: null, secondary: null, result: "not_known", checks: { secondary: "not_known", primary: "not_known", load: "not_known" },
        reasons: ["It doesn't read as a transformer with a primary and a secondary voltage."], loadingPercent: null, fullLoadA: null, impedancePercent: null, secondaryFaultA: null,
      };
    }
    const reasons: string[] = [];
    const secondaryProblem = systemProblem(needed, d.system), primaryProblem = source ? systemProblem(d.supply, source.system) : null;
    if (secondaryProblem) reasons.push(`Its secondary is ${secondaryProblem}.`);
    if (source && primaryProblem) reasons.push(`${source.name} is ${primaryProblem} for its primary.`);
    const kva = d.kva !== null && d.kva > 0 && Number.isFinite(d.kva * 1000) ? d.kva : null;
    const over = kva !== null && demandVa > kva * 1000;
    const loading = kva === null ? null : (demandVa / (kva * 1000)) * 100;
    if (kva === null) reasons.push("Its nameplate must give a positive kVA rating.");
    else if (over) {
      const rounded = round1(demandVa / 1000);
      reasons.push(`${info.name} needs ${rounded > kva ? rounded : demandVa / 1000} kVA, over its ${kva} kVA.`);
    }
    const checks = {
      secondary: secondaryProblem ? "differs" : "matches", primary: source === null ? "not_known" : primaryProblem ? "differs" : "matches", load: kva === null ? "not_known" : over ? "differs" : "matches",
    } as const satisfies TransformerCandidate["checks"];
    const z = transformerImpedance(types, asPart(typeId));
    if (z === null) reasons.push("Its impedance (%Z) isn't given, so no fault current is worked out.");
    else if (!primaryProblem && !source?.faultA) reasons.push("The available fault current at the primary source is unknown, so no secondary fault current is shown.");
    const failed = Object.values(checks).includes("differs");
    return {
      typeId, name, kva, primary: systemText(d.supply), secondary: systemText(d.system), checks, reasons,
      // The primary isn't held against a type when no source was named; the caller sees `not_known` beside it.
      result: failed ? "differs" : checks.load === "not_known" ? "not_known" : "matches",
      loadingPercent: loading === null ? null : over && round1(loading) === 100 ? loading : round1(loading),
      fullLoadA: kva === null ? null : { primary: round1((kva * 1000) / vaPerAmp(d.supply)), secondary: round1((kva * 1000) / vaPerAmp(d.system)) },
      impedancePercent: z?.percent ?? null,
      secondaryFaultA: z && kva !== null && source?.faultA && !primaryProblem
        ? Math.round(transformerFaultStep(source.faultA, { kva, primaryV: d.supply.lineToLine, secondaryV: d.system.lineToLine, impedancePct: z.percent, phases: d.system.phases === 3 ? 3 : 1 }).availableA) : null,
    };
  });
  candidates.sort((a, b) => (a.kva ?? Infinity) - (b.kva ?? Infinity) || a.name.localeCompare(b.name) || a.typeId.localeCompare(b.typeId));
  return { for: info.name, source: source?.name ?? null, basis: { demandVa, continuousVa, system: systemText(needed), notes }, candidates, unresolved: TRANSFORMER_CANDIDATES_UNRESOLVED };
}
