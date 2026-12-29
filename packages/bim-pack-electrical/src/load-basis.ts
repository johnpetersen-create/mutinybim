// SPDX-License-Identifier: Apache-2.0
import {
  builtinPartType, FormulaError, handoffSourceReceipt, handoffValue, isLiveElement, paramUnitBinding, paramValue, resolveConnectors,
  type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue, type ModelState, type PartInstance, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { recordedConnectorVa } from "./connections/panel";
import { measure, type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";

/**
 * A read-only electrical load basis for a handoff (#2348). One row per listed
 * consumer: what its part and connector say in the model, what a pinned source
 * declares, and what nobody has supplied yet. Real power (W), apparent power
 * (VA), frequency (Hz), coincidence (a ratio) and inrush (A) stay separate typed
 * values; none is derived from another. The two connected subtotals say how many
 * rows fed them. It is not a demand, a service size or a utility answer.
 */

export type LoadBasisPhase = "single_phase" | "three_phase" | "dc";

/** Facts a source can declare for a consumer, each as a typed measure. */
export interface LoadBasisFacts {
  readonly connectedW?: Measure;
  readonly connectedVa?: Measure;
  readonly frequency?: Measure;
  readonly coincidence?: Measure;
  readonly inrush?: Measure;
  readonly phase?: LoadBasisPhase;
}

export interface LoadBasisConsumerInput {
  readonly id: string;
  readonly label: string;
  /** The part and its electrical connector in the model. */
  readonly native?: { readonly partId: string; readonly connectorId: string };
  /** What a saved source says about it. Counted only while its pin matches the saved page. */
  readonly declared?: { readonly source: HandoffSourcePin; readonly facts: LoadBasisFacts };
  /** Why it is listed but left out of the subtotals. */
  readonly exclusion?: string;
}

/** The same facts as read, in their reporting units. */
export interface LoadBasisValues {
  readonly connectedW?: HandoffValue<"power_real">;
  readonly connectedVa?: HandoffValue<"power_apparent">;
  readonly frequency?: HandoffValue<"frequency">;
  readonly coincidence?: HandoffValue<"ratio">;
  readonly inrush?: HandoffValue<"current">;
  readonly phase?: LoadBasisPhase;
}

export interface LoadBasisNative {
  readonly partId: string;
  readonly connectorId: string;
  /** `read`, or why not: the part (or its type) isn't in the model, the connector is absent, or a formula cannot be evaluated. */
  readonly state: "read" | "not_in_model" | "not_electrical" | "formula_error";
  readonly voltage?: HandoffValue<"voltage">;
  readonly poles?: number;
}

export interface LoadBasisRow {
  readonly id: string;
  readonly label: string;
  /** `excluded`: listed, left out of the subtotals. `unverified`: something is missing or disagrees. `ready_for_review`: every fact is there; still not a demand or a verdict. */
  readonly state: "excluded" | "unverified" | "ready_for_review";
  readonly excluded: string | null;
  readonly native: LoadBasisNative | null;
  readonly source: HandoffSourceReceipt | null;
  /** What the part and connector say. */
  readonly modeled: LoadBasisValues;
  /** What the source says, as given (counted only when pinned). */
  readonly declared: LoadBasisValues;
  /** What went into the subtotals from this row. */
  readonly counted: { readonly connectedW?: HandoffValue<"power_real">; readonly connectedVa?: HandoffValue<"power_apparent"> };
  /** What is missing or disagrees, in words. */
  readonly missing: readonly string[];
}

export interface LoadBasisReport {
  readonly schema: "electrical-load-basis/1";
  readonly snapshot: { readonly modelId: string; readonly revision: number };
  readonly rows: readonly LoadBasisRow[];
  /** Sums of what the rows counted, each with how many rows fed it. Null when no row did. */
  readonly connectedSubtotals: {
    readonly real: HandoffValue<"power_real"> | null;
    readonly realRows: number;
    readonly apparent: HandoffValue<"power_apparent"> | null;
    readonly apparentRows: number;
    /** Rows not excluded. */
    readonly includedRows: number;
  };
  readonly purpose: "basis_only";
}

export const LOAD_BASIS_MAX_ROWS = 50;
const PHASES: ReadonlySet<string> = new Set<LoadBasisPhase>(["single_phase", "three_phase", "dc"]);
const FIELD = {
  connectedW: ["power_real", "W"],
  connectedVa: ["power_apparent", "VA"],
  frequency: ["frequency", "Hz"],
  coincidence: ["ratio", "1"],
  inrush: ["current", "A"],
} as const satisfies Record<string, readonly [Kind, UnitCode]>;
type NumericField = keyof typeof FIELD;
const FIELDS = Object.keys(FIELD) as NumericField[];
const WORDS: Record<NumericField | "phase", string> = {
  connectedW: "real power (W)",
  connectedVa: "apparent power (VA)",
  frequency: "frequency (Hz)",
  coincidence: "coincidence",
  inrush: "inrush (A)",
  phase: "phase",
};

function typed<K extends Kind>(value: Measure | undefined, kind: K, unit: UnitCode): HandoffValue<K> | undefined {
  // A Measure has already been converted to SI. Do not discard a second unit.
  if (value && typeof value === "object" && ("unit" in value || "units" in value)) return undefined;
  const found = handoffValue(value, kind, unit);
  return found && found.value >= 0 ? found : undefined;
}

function valuesOf(input: LoadBasisFacts): LoadBasisValues {
  const coincidence = typed(input.coincidence, "ratio", "1");
  const out = {
    connectedW: typed(input.connectedW, "power_real", "W"),
    connectedVa: typed(input.connectedVa, "power_apparent", "VA"),
    frequency: typed(input.frequency, "frequency", "Hz"),
    coincidence: coincidence && coincidence.value <= 1 ? coincidence : undefined,
    inrush: typed(input.inrush, "current", "A"),
    phase: input.phase && PHASES.has(input.phase) ? input.phase : undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as LoadBasisValues;
}

/** A nameplate value on the part or its type, when its parameter is declared in that field's kind. */
function partReading(part: PartInstance, def: PartTypeDefinition, names: readonly string[], field: NumericField): Measure | undefined {
  const [kind] = FIELD[field];
  for (const name of names) {
    const stored = def.instanceParams.find((p) => p.name === name) ?? def.typeParams.find((p) => p.name === name);
    const units = paramUnitBinding(stored?.unit);
    if (units?.kind !== kind) continue;
    const raw = paramValue(def, part.values, name);
    if (typeof raw === "number" && Number.isFinite(raw)) return measure(kind, raw, units.unit);
  }
  return undefined;
}

function nativeOf(model: ModelState, target: NonNullable<LoadBasisConsumerInput["native"]>): { readonly native: LoadBasisNative; readonly modeled: LoadBasisValues } {
  const ids = { partId: target.partId, connectorId: target.connectorId };
  const part = Object.hasOwn(model.elements, target.partId) ? model.elements[target.partId] : undefined;
  if (!isLiveElement(part) || part.kind !== "part") return { native: { ...ids, state: "not_in_model" }, modeled: {} };
  const type = Object.hasOwn(model.elements, part.typeId) ? model.elements[part.typeId] : undefined;
  const def = isLiveElement(type) && type.kind === "part_type" ? type.definition : builtinPartType(part.typeId)?.definition;
  if (!def) return { native: { ...ids, state: "not_in_model" }, modeled: {} };
  const ports = def.connectors.filter((p) => p.domain === "electrical");
  const port = ports.some(p => p.id === target.connectorId) ? resolveConnectors(def, part.values, target.connectorId)[0] : undefined;
  if (!port) return { native: { ...ids, state: "not_electrical" }, modeled: {} };
  // A nameplate value for the whole part can't be counted against one of several electrical connectors.
  const one = ports.length === 1;
  const va = recordedConnectorVa(def, part, port);
  const connectedVa = va !== null ? measure("power_apparent", va, "VA")
    : one && port.flow === undefined ? partReading(part, def, ["load_va", "va"], "connectedVa") : undefined;
  const modeled = valuesOf({
    connectedVa,
    ...(one ? {
      connectedW: partReading(part, def, ["load_w", "watts", "input_w"], "connectedW"),
      frequency: partReading(part, def, ["frequency", "frequency_hz"], "frequency"),
      inrush: partReading(part, def, ["inrush", "inrush_a"], "inrush"),
    } : {}),
  });
  const voltage = port.voltage !== undefined && Number.isFinite(port.voltage) && port.voltage > 0 ? { kind: "voltage" as const, value: port.voltage, unit: "V" as const } : undefined;
  return { native: { ...ids, state: "read", ...(voltage ? { voltage } : {}), ...(port.poles === undefined ? {} : { poles: port.poles }) }, modeled };
}

/** A formula can depend on an optional value that has not been filled in. Keep the other rows readable. */
function readNative(model: ModelState, target: NonNullable<LoadBasisConsumerInput["native"]>): ReturnType<typeof nativeOf> {
  try {
    return nativeOf(model, target);
  } catch (error) {
    if (!(error instanceof FormulaError)) throw error;
    return { native: { partId: target.partId, connectorId: target.connectorId, state: "formula_error" }, modeled: {} };
  }
}

/** A problem with the rows themselves, in words; null when they can be read. */
export function loadBasisInputProblem(rows: readonly LoadBasisConsumerInput[]): string | null {
  if (rows.length === 0 || rows.length > LOAD_BASIS_MAX_ROWS) return `Give one to ${LOAD_BASIS_MAX_ROWS} consumers for a load basis.`;
  const ids = new Set<string>();
  const connectors = new Set<string>();
  for (const row of rows) {
    if (typeof row.id !== "string" || !row.id.trim() || typeof row.label !== "string" || !row.label.trim()) return "Give each consumer an ID and a label.";
    if (ids.has(row.id)) return `Consumer "${row.id}" is listed twice.`;
    ids.add(row.id);
    if (row.exclusion !== undefined && (typeof row.exclusion !== "string" || !row.exclusion.trim())) return `Give a reason for leaving out "${row.id}".`;
    if (row.native) {
      if (!row.native.partId?.trim() || !row.native.connectorId?.trim()) return `Name the part and its connector for "${row.id}".`;
      const key = `${row.native.partId}\u0000${row.native.connectorId}`;
      if (connectors.has(key)) return `${row.native.partId}'s connector ${row.native.connectorId} is named by two consumers, including "${row.id}". Give each connector one row.`;
      connectors.add(key);
    }
    if (row.declared?.facts.phase !== undefined && !PHASES.has(row.declared.facts.phase)) return `"${row.id}" declares phase "${row.declared.facts.phase}"; use single_phase, three_phase or dc.`;
  }
  return null;
}

/** The load basis for these consumers on a saved model. Call `loadBasisInputProblem` first. */
export function loadBasisReport(model: ModelState, rows: readonly LoadBasisConsumerInput[]): LoadBasisReport {
  let watts = 0, va = 0, realRows = 0, apparentRows = 0, includedRows = 0;
  const out = rows.map((row): LoadBasisRow => {
    const { native, modeled }: { native: LoadBasisNative | null; modeled: LoadBasisValues } = row.native ? readNative(model, row.native) : { native: null, modeled: {} };
    const source = row.declared ? handoffSourceReceipt(model, row.declared.source) : null;
    const declared = row.declared ? valuesOf(row.declared.facts) : {};
    const pinned = source?.status === "pinned";
    const missing: string[] = [];
    const part = native?.state === "read" ? model.elements[native.partId] : undefined;
    if (part?.kind === "part" && part.planned !== undefined) missing.push(`${part.id} is planned but not yet placed.`);
    if (native && native.state === "not_in_model") missing.push(`${native.partId} isn't in the model.`);
    if (native?.state === "formula_error") missing.push(`${native.partId} has a formula that could not be evaluated for connector ${native.connectorId}.`);
    if (native && native.state === "not_electrical") missing.push(`${native.partId} has no electrical connector ${native.connectorId}.`);
    if (source && !pinned) missing.push(`The declared source is ${source.status}, so its values aren't counted.`);
    if (!row.native && !row.declared && row.exclusion === undefined) missing.push("No part or declared source was given.");
    const read = <F extends NumericField>(field: F): LoadBasisValues[F] => {
      if (row.declared?.facts[field] !== undefined && declared[field] === undefined) {
        missing.push(`The declared ${WORDS[field]} isn't a usable ${FIELD[field][0].replace("_", " ")} value.`);
        if (pinned) return undefined;
      }
      const fromSource = pinned ? declared[field] : undefined;
      const fromModel = modeled[field];
      if (fromSource && fromModel && Math.abs(fromSource.value - fromModel.value) > 1e-7) {
        missing.push(`The declared and modeled ${WORDS[field]} disagree (${fromSource.value} and ${fromModel.value}).`);
        return undefined;
      }
      return fromSource ?? fromModel;
    };
    // A connector's pole count doesn't say which supply phase it is on.
    const phase = pinned ? declared.phase : undefined;
    const counted: { connectedW?: HandoffValue<"power_real">; connectedVa?: HandoffValue<"power_apparent"> } = {};
    if (row.exclusion === undefined) {
      includedRows += 1;
      const gaps: string[] = [];
      for (const field of FIELDS) {
        const value = read(field);
        if (field === "connectedW" && value) counted.connectedW = value as HandoffValue<"power_real">;
        if (field === "connectedVa" && value) counted.connectedVa = value as HandoffValue<"power_apparent">;
        if (field === "frequency" && value && phase && (phase === "dc" ? value.value !== 0 : value.value <= 0)) {
          missing.push(phase === "dc" ? "A DC supply cannot have a positive line frequency." : "An AC supply needs a positive frequency.");
        }
        if (!value && !(field === "frequency" && phase === "dc")) gaps.push(WORDS[field]);
      }
      if (!phase) gaps.push(WORDS.phase);
      if (counted.connectedW && counted.connectedVa && counted.connectedW.value - counted.connectedVa.value > 1e-7) {
        missing.push("Real power (W) exceeds apparent power (VA). Check both ratings.");
        delete counted.connectedW;
        delete counted.connectedVa;
      }
      if (counted.connectedW) { watts += counted.connectedW.value; realRows += 1; }
      if (counted.connectedVa) { va += counted.connectedVa.value; apparentRows += 1; }
      if (!Number.isFinite(watts) || !Number.isFinite(va)) throw new Error("The connected load subtotal is too large. Check the values and units.");
      if (gaps.length) missing.push(`Not supplied: ${gaps.join(", ")}.`);
    }
    const state = row.exclusion !== undefined ? "excluded" : missing.length ? "unverified" : "ready_for_review";
    return { id: row.id, label: row.label, state, excluded: row.exclusion ?? null, native, source, modeled, declared, counted, missing };
  });
  return {
    schema: "electrical-load-basis/1",
    snapshot: { modelId: model.modelId, revision: model.revision },
    rows: out,
    connectedSubtotals: {
      real: realRows ? { kind: "power_real", unit: "W", value: watts } : null,
      realRows,
      apparent: apparentRows ? { kind: "power_apparent", unit: "VA", value: va } : null,
      apparentRows,
      includedRows,
    },
    purpose: "basis_only",
  };
}
