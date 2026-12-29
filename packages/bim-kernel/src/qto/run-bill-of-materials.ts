// SPDX-License-Identifier: Apache-2.0
import { readValueBasis } from "../basis/read";
import { sizeLabel } from "../routing/rules";
import type { MepSystem, RunSegment } from "../routing/types";
import { elementsOfKind, isFrozenElements, isLiveElement } from "../store";
import type { SubmittalElement } from "../submittals/types";
import type { BimElement, ParamValue } from "../types";
import { measureElement } from "./measure";
import { basisRung, GENERIC_NOT_SELECTED, LEAD_TIME_BASIS_PARAM, LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM, leadTimeInputProblem, productValues, type BillBasis, type BillLeadTime, type LeadTimeInput } from "./product-values";

/**
 * Runs in the bill of materials (#2285, third step): systems bought by length
 * are measured from their run segments, independent of placed part
 * types. A run's product is stored on its system (`mep_system` values: the
 * manufacturer, model, cut sheet and lead time a person entered), so one
 * system names one product line. The bill gives one row per system, with
 * the centreline length of its segments by the run measure rule, and the
 * length of each size.
 * Nothing is guessed: a system with no manufacturer reads "Generic, not
 * selected", and only a lead time stored with its source can flag it.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** What to store on a run's system. A field left out keeps what is stored; null clears it. */
export interface RunProductInput {
  readonly manufacturer?: string | null;
  readonly model?: string | null;
  /** The literature reference: a URL or a document reference (`cut-sheet:…`). */
  readonly cutSheet?: string | null;
  /** Weeks with its source (required) and an optional basis rung. Null clears it. */
  readonly leadTime?: LeadTimeInput | null;
}

const TEXT_MAX = 200;

function textValue(name: string, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error(`${name} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > TEXT_MAX) throw new Error(`${name} must be at most ${TEXT_MAX} characters`);
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * The values `set_element_values` stores on a system for its product. Keys
 * left out of the input are left out here (kept as stored); null removes the
 * value. Throws with the reason when a value is refused (a lead time with no
 * source, a basis that isn't a rung).
 */
export function runProductValues(input: RunProductInput): Record<string, ParamValue | null> {
  const out: Record<string, ParamValue | null> = {};
  if (input.manufacturer !== undefined) out.manufacturer = textValue("manufacturer", input.manufacturer);
  if (input.model !== undefined) out.model_number = textValue("model", input.model);
  if (input.cutSheet !== undefined) out.cut_sheet = textValue("cutSheet", input.cutSheet);
  if (input.leadTime === null) {
    out[LEAD_TIME_WEEKS_PARAM] = null;
    out[LEAD_TIME_SOURCE_PARAM] = null;
    out[LEAD_TIME_BASIS_PARAM] = null;
  } else if (input.leadTime !== undefined) {
    const problem = leadTimeInputProblem(input.leadTime);
    if (problem) throw new Error(problem);
    out[LEAD_TIME_WEEKS_PARAM] = input.leadTime.weeks;
    out[LEAD_TIME_SOURCE_PARAM] = input.leadTime.source.trim();
    out[LEAD_TIME_BASIS_PARAM] = input.leadTime.basis ?? null;
  }
  if (Object.keys(out).length === 0) throw new Error("give at least one of manufacturer, model, cutSheet or leadTime");
  return out;
}

/** A submittal offered for one of the run's segments, or for its system. */
export interface BillRunSubmittal {
  readonly id: string;
  readonly title: string;
  readonly revision: string;
  readonly state: string;
}

/** One size of a system's runs. */
export interface BillRunSize {
  /** The size as people say it (`8"x5"`). */
  readonly size: string;
  /** Centreline length of the segments of this size, metres. */
  readonly quantity: number;
  readonly segmentIds: readonly string[];
}

/** One run product in the bill: a system's runs, bought by length. */
export interface BillOfMaterialsRunRow {
  readonly systemId: string;
  readonly systemName: string;
  readonly systemKind: string;
  readonly domain: string;
  /** The system's name, as people read it. */
  readonly label: string;
  /** The run measure rule's main quantity summed over the system's segments: centreline length in metres, slope included. */
  readonly quantity: number;
  readonly measure: { readonly key: string; readonly unit: string; readonly label: string };
  /** The length by size, largest first. */
  readonly sizes: readonly BillRunSize[];
  readonly segmentIds: readonly string[];
  /** True when the system names a manufacturer. */
  readonly selected: boolean;
  readonly manufacturer: string | null;
  readonly model: string | null;
  /** `manufacturer model`, or "Generic, not selected". Never blank. */
  readonly product: string;
  readonly cutSheet: string | null;
  /** The basis of the system's manufacturer value. Null: not recorded. */
  readonly basis: BillBasis | null;
  readonly leadTime: BillLeadTime | null;
  /** True only when a lead time a person stored on the system, with its source, is over the threshold given. */
  readonly longLead: boolean;
  readonly submittals: readonly BillRunSubmittal[];
}

export interface RunBillOptions {
  readonly longLeadOverWeeks?: number;
  /** Only systems of these kinds, case-insensitive. Absent: every system with runs. */
  readonly systemKinds?: readonly string[];
}

const text = (v: ParamValue | undefined): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);
const round = (n: number) => Math.round(n * 1000) / 1000;
const LENGTH_MEASURE = { key: "qto.length", unit: "m", label: "Length" } as const;

function covers(s: SubmittalElement, systemId: string, segmentIds: ReadonlySet<string>): boolean {
  const refs = [s.submittal.offeredFor, ...s.submittal.items.map((i) => i.offeredFor)];
  return refs.some((r) => (r?.typeIds ?? []).some((id) => String(id) === systemId) || (r?.elementIds ?? []).some((id) => String(id) === systemId || segmentIds.has(String(id))));
}

interface SystemRuns {
  quantity: number;
  measure: BillOfMaterialsRunRow["measure"] | null;
  segmentIds: string[];
  sizes: Map<string, { quantity: number; segmentIds: string[] }>;
}

function addSegment(elements: Elements, runs: SystemRuns, seg: RunSegment): void {
  const size = sizeLabel(seg.size);
  let bySize = runs.sizes.get(size);
  if (!bySize) {
    bySize = { quantity: 0, segmentIds: [] };
    runs.sizes.set(size, bySize);
  }
  runs.segmentIds.push(String(seg.id));
  bySize.segmentIds.push(String(seg.id));
  const m = measureElement(elements, seg);
  const primary = m?.rule.measures.find((d) => d.primary) ?? m?.rule.measures[0];
  if (!primary) return;
  runs.measure ??= { key: primary.key, unit: primary.unit ?? "", label: primary.label ?? primary.key };
  const v = m?.values[primary.key];
  const q = typeof v === "number" ? v : 0;
  runs.quantity += q;
  bySize.quantity += q;
}

function sizesOf(runs: SystemRuns): readonly BillRunSize[] {
  return [...runs.sizes.entries()]
    .map(([size, v]) => ({ size, quantity: round(v.quantity), segmentIds: v.segmentIds.sort() }))
    .sort((a, b) => b.quantity - a.quantity || a.size.localeCompare(b.size));
}

// A schedule reads a length and a list of sizes for every system. Partition
// segments once per immutable snapshot. Measures still use the active rule set.
const segmentIndex = new WeakMap<Elements, ReadonlyMap<string, RunSegment[]>>();
function segmentsOfSystems(elements: Elements): ReadonlyMap<string, RunSegment[]> {
  const cached = segmentIndex.get(elements);
  if (cached) return cached;
  const grouped = new Map<string, RunSegment[]>();
  for (const seg of elementsOfKind(elements, "run_segment")) {
    const row = grouped.get(seg.systemId);
    if (row) row.push(seg);
    else grouped.set(seg.systemId, [seg]);
  }
  if (isFrozenElements(elements)) segmentIndex.set(elements, grouped);
  return grouped;
}

/** A system's runs measured: total length (metres), sizes (largest first) and segment ids. For the live fields. */
export function systemRunLength(elements: Elements, systemId: string): { readonly quantity: number; readonly sizes: readonly BillRunSize[]; readonly segmentIds: readonly string[] } | null {
  const runs: SystemRuns = { quantity: 0, measure: null, segmentIds: [], sizes: new Map() };
  for (const seg of segmentsOfSystems(elements).get(systemId) ?? []) addSegment(elements, runs, seg);
  if (runs.segmentIds.length === 0) return null;
  return { quantity: round(runs.quantity), sizes: sizesOf(runs), segmentIds: runs.segmentIds.sort() };
}

/** One row per system with runs, sorted by system name. Problems: stored values not used. */
export function runBillRows(
  elements: Elements,
  submittals: readonly SubmittalElement[],
  options: RunBillOptions = {},
): { readonly rows: readonly BillOfMaterialsRunRow[]; readonly problems: readonly { readonly typeId: string; readonly message: string }[] } {
  const over = options.longLeadOverWeeks;
  const kinds = options.systemKinds ? new Set(options.systemKinds.map((k) => k.trim().toLowerCase()).filter(Boolean)) : null;
  const bySystem: { system: MepSystem; runs: SystemRuns }[] = [];
  for (const [id, segments] of segmentsOfSystems(elements)) {
    const system = elements[id];
    if (!isLiveElement(system) || system.kind !== "mep_system") continue;
    if (kinds && !kinds.has(String(system.systemKind).toLowerCase())) continue;
    const runs: SystemRuns = { quantity: 0, measure: null, segmentIds: [], sizes: new Map() };
    for (const seg of segments) addSegment(elements, runs, seg);
    bySystem.push({ system, runs });
  }
  const problems: { typeId: string; message: string }[] = [];
  const rows = bySystem.map(({ system, runs }): BillOfMaterialsRunRow => {
    const values = system.values ?? {};
    const systemId = String(system.id);
    const { manufacturer, model, weeks, source, problem } = productValues(values);
    if (problem) problems.push({ typeId: systemId, message: `${system.name}: ${problem}` });
    const reading = readValueBasis(system, "manufacturer");
    const basis = reading.known ? (basisRung(reading.basis.maturity) ?? { maturity: reading.basis.maturity, label: reading.basis.maturity }) : null;
    const leadTime = weeks !== null && source !== null ? { weeks, source, basis: basisRung(text(values[LEAD_TIME_BASIS_PARAM])) } : null;
    const ids = new Set(runs.segmentIds);
    return {
      systemId,
      systemName: system.name,
      systemKind: String(system.systemKind),
      domain: system.domain,
      label: system.name,
      quantity: round(runs.quantity),
      measure: runs.measure ?? LENGTH_MEASURE,
      sizes: sizesOf(runs),
      segmentIds: runs.segmentIds.sort(),
      selected: manufacturer !== null,
      manufacturer,
      model,
      product: manufacturer === null ? GENERIC_NOT_SELECTED : [manufacturer, model].filter(Boolean).join(" "),
      cutSheet: text(values.cut_sheet),
      basis,
      leadTime,
      longLead: over !== undefined && leadTime !== null && leadTime.weeks > over,
      submittals: submittals
        .filter((s) => covers(s, systemId, ids))
        .map((s) => ({ id: String(s.id), title: s.submittal.title, revision: s.submittal.revision, state: s.submittal.review.state }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    };
  });
  rows.sort((a, b) => a.systemName.localeCompare(b.systemName) || a.systemId.localeCompare(b.systemId));
  return { rows, problems };
}
