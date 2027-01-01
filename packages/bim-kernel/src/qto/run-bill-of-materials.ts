// SPDX-License-Identifier: Apache-2.0
import { sha256HexOf } from "@permitzip/bim-authorship";
import { readValueBasis } from "../basis/read";
import { newWorkReader } from "../cost/phase-work";
import { sizeLabel } from "../routing/rules";
import type { MepSystem, RunSegment } from "../routing/types";
import { elementsOfKind, isFrozenElements, isLiveElement } from "../store";
import type { SubmittalElement } from "../submittals/types";
import type { BimElement, ParamValue } from "../types";
import { measureElement } from "./measure";
import { basisRung, LEAD_TIME_BASIS_PARAM, LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM, leadTimeInputProblem, PRODUCT_SELECTION_STATE_PARAM, productSelectionProblem, productValues, type BillBasis, type BillLeadTime, type LeadTimeInput, type ProductSelectionState } from "./product-values";

/**
 * Runs in the bill of materials (#2285, third step): systems bought by length
 * are measured from their run segments, independent of placed part types. A
 * run's product is stored on its system (`mep_system` values: the
 * manufacturer, model, cut sheet, selection state and lead time a person
 * entered). When one system carries different products per nominal size
 * (`size` on `RunProductInput`), each size gets its own row keyed by
 * `(system, size)` so distinct products never collapse into one line.
 * Nothing is guessed: a system or size with no manufacturer reads
 * "Generic, not selected" (or "Allowance, not selected" when explicitly
 * marked as an allowance), and only a lead time stored with its source can
 * flag it.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Stored value prefix on `mep_system.values` for per-size product overrides. */
export const RUN_SIZE_PRODUCT_PREFIX = "size_product.";

const SIZE_PRODUCT_FIELDS = [
  "manufacturer",
  "model_number",
  "cut_sheet",
  LEAD_TIME_WEEKS_PARAM,
  LEAD_TIME_SOURCE_PARAM,
  LEAD_TIME_BASIS_PARAM,
  PRODUCT_SELECTION_STATE_PARAM,
] as const;

/** Normalize a nominal size label for per-size lookup (case-insensitive, collapsed whitespace). */
export function normalizeRunSizeKey(size: string): string {
  return size.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Deterministic registry-id-safe token for a nominal size label (`s_<16 hex>`). */
export function runSizeProductToken(size: string): string {
  return `s_${sha256HexOf(normalizeRunSizeKey(size)).slice(0, 16)}`;
}

function sizeKey(token: string, field: string): string {
  return `${RUN_SIZE_PRODUCT_PREFIX}${token}.${field}`;
}

/** What to store on a run's system (whole system, or one nominal `size`). A field left out keeps what is stored; null clears it. */
export interface RunProductInput {
  /** Nominal size label (for example `8"x5"`): store a product for only this size within the system. Absent: the system-wide product. */
  readonly size?: string;
  readonly manufacturer?: string | null;
  readonly model?: string | null;
  /** The literature reference: a URL or a document reference (`cut-sheet:…`). */
  readonly cutSheet?: string | null;
  /** Weeks with its source (required) and an optional basis rung. Null clears it. */
  readonly leadTime?: LeadTimeInput | null;
  /** Explicit selection state: `"allowance"` marks an allowance with no chosen manufacturer; `"generic"` or `null` clears it. Refused alongside a manufacturer or model. */
  readonly selectionState?: "allowance" | "generic" | null;
}

const TEXT_MAX = 200;
const SIZE_MAX = 80;

function textValue(name: string, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error(`${name} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > TEXT_MAX) throw new Error(`${name} must be at most ${TEXT_MAX} characters`);
  return trimmed.length > 0 ? trimmed : null;
}

function checkedSize(value: unknown): string {
  if (typeof value !== "string") throw new Error("size must be a nominal size label, for example 8\"x5\"");
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new Error("size must not be blank");
  if (trimmed.length > SIZE_MAX) throw new Error(`size must be at most ${SIZE_MAX} characters`);
  return trimmed;
}

/** True when a system stores at least one per-size product override. */
export function systemHasSizeProducts(values: Readonly<Record<string, ParamValue>> | undefined): boolean {
  if (!values) return false;
  for (const key of Object.keys(values)) {
    if (!key.startsWith(RUN_SIZE_PRODUCT_PREFIX)) continue;
    const dot = key.indexOf(".", RUN_SIZE_PRODUCT_PREFIX.length);
    if (dot < 0) continue;
    const field = key.slice(dot + 1);
    if ((SIZE_PRODUCT_FIELDS as readonly string[]).includes(field)) return true;
  }
  return false;
}

function sizeOverrideValues(values: Readonly<Record<string, ParamValue>> | undefined, token: string): Record<string, ParamValue> | null {
  if (!values) return null;
  const prefix = `${RUN_SIZE_PRODUCT_PREFIX}${token}.`;
  let found = false;
  const out: Record<string, ParamValue> = {};
  for (const field of SIZE_PRODUCT_FIELDS) {
    const k = `${prefix}${field}`;
    if (Object.hasOwn(values, k)) {
      const v = values[k];
      if (v !== undefined) {
        out[field] = v;
        found = true;
      }
    }
  }
  return found ? out : null;
}

/**
 * The effective product values for a run of `size` on a system: the per-size
 * override when one is stored for `size` (self-contained: never mixes another
 * size's manufacturer or lead-time quote), else the system-wide values.
 */
export function systemProductValuesForSize(
  values: Readonly<Record<string, ParamValue>> | undefined,
  size: string | null,
): Readonly<Record<string, ParamValue>> {
  if (size !== null) {
    const override = sizeOverrideValues(values, runSizeProductToken(size));
    if (override !== null) return override;
  }
  return values ?? {};
}

/**
 * The values `set_element_values` stores on a system for its product (whole
 * system, or one nominal `size`). Keys left out of the input are left out
 * here (kept as stored); null removes the value. Throws with the reason when
 * a value is refused (a lead time with no source, a basis that isn't a rung,
 * or `"allowance"` alongside a manufacturer or model).
 */
export function runProductValues(input: RunProductInput, existing?: Readonly<Record<string, ParamValue>>): Record<string, ParamValue | null> {
  const size = input.size !== undefined ? checkedSize(input.size) : null;
  const token = size !== null ? runSizeProductToken(size) : null;
  const key = (field: string) => (token !== null ? sizeKey(token, field) : field);
  const prior = token !== null ? (sizeOverrideValues(existing, token) ?? {}) : (existing ?? {});

  const out: Record<string, ParamValue | null> = {};
  let nextManufacturer: string | null | undefined;
  let nextModel: string | null | undefined;

  if (input.manufacturer !== undefined) {
    nextManufacturer = textValue("manufacturer", input.manufacturer);
    out[key("manufacturer")] = nextManufacturer;
  }
  if (input.model !== undefined) {
    nextModel = textValue("model", input.model);
    out[key("model_number")] = nextModel;
  }
  if (input.cutSheet !== undefined) out[key("cut_sheet")] = textValue("cutSheet", input.cutSheet);
  if (input.leadTime === null) {
    out[key(LEAD_TIME_WEEKS_PARAM)] = null;
    out[key(LEAD_TIME_SOURCE_PARAM)] = null;
    out[key(LEAD_TIME_BASIS_PARAM)] = null;
  } else if (input.leadTime !== undefined) {
    const problem = leadTimeInputProblem(input.leadTime);
    if (problem) throw new Error(problem);
    out[key(LEAD_TIME_WEEKS_PARAM)] = input.leadTime.weeks;
    out[key(LEAD_TIME_SOURCE_PARAM)] = input.leadTime.source.trim();
    out[key(LEAD_TIME_BASIS_PARAM)] = input.leadTime.basis ?? null;
  }

  if (input.selectionState !== undefined) {
    if (input.selectionState === null || input.selectionState === "generic") {
      out[key(PRODUCT_SELECTION_STATE_PARAM)] = null;
    } else {
      const stateProblem = productSelectionProblem(input.selectionState);
      if (stateProblem) throw new Error(stateProblem);
      // An allowance never keeps or names a manufacturer or model.
      const effectiveManufacturer = nextManufacturer !== undefined ? nextManufacturer : text(prior.manufacturer);
      const effectiveModel = nextModel !== undefined ? nextModel : (text(prior.model_number) ?? text(prior.model));
      if (effectiveManufacturer !== null || effectiveModel !== null) {
        throw new Error("an allowance has no selected manufacturer or model; clear manufacturer and model (pass null) first");
      }
      out[key(PRODUCT_SELECTION_STATE_PARAM)] = "allowance";
    }
  } else if (nextManufacturer !== undefined && nextManufacturer !== null && prior[PRODUCT_SELECTION_STATE_PARAM] !== undefined) {
    // Naming a manufacturer promotes a prior allowance cleanly to selected.
    out[key(PRODUCT_SELECTION_STATE_PARAM)] = null;
  }

  if (Object.keys(out).length === 0) throw new Error("give at least one of manufacturer, model, cutSheet, leadTime or selectionState");

  if (token !== null && size !== null) {
    // Keep the readable size label while any product field for this size remains stored; remove it once all are cleared.
    const merged: Record<string, ParamValue> = { ...prior };
    for (const field of SIZE_PRODUCT_FIELDS) {
      const k = sizeKey(token, field);
      if (!Object.hasOwn(out, k)) continue;
      const v = out[k];
      if (v === null || v === undefined) delete merged[field];
      else merged[field] = v;
    }
    const hasAny = SIZE_PRODUCT_FIELDS.some((f) => merged[f] !== undefined);
    out[sizeKey(token, "size")] = hasAny ? size : null;
  }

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

/** One run product in the bill: a system's runs (or one `(system, size)` when the system carries per-size products), bought by length. */
export interface BillOfMaterialsRunRow {
  readonly systemId: string;
  readonly systemName: string;
  readonly systemKind: string;
  readonly domain: string;
  /** Nominal size label when this row is scoped to one size (per-size products on the system); null when one product covers the whole system. */
  readonly size: string | null;
  /** The system's name (or `systemName (size)` when split by size), as people read it. */
  readonly label: string;
  /** The run measure rule's main quantity summed over the row's segments: centreline length in metres, slope included. */
  readonly quantity: number;
  readonly measure: { readonly key: string; readonly unit: string; readonly label: string };
  /** The length by size, largest first. */
  readonly sizes: readonly BillRunSize[];
  readonly segmentIds: readonly string[];
  /** True when the row names a manufacturer. */
  readonly selected: boolean;
  /** Explicit selection state: `"selected"`, `"allowance"`, or `"generic"`. */
  readonly selectionState: ProductSelectionState;
  readonly manufacturer: string | null;
  readonly model: string | null;
  /** `manufacturer model`, "Allowance, not selected", or "Generic, not selected". Never blank. */
  readonly product: string;
  readonly cutSheet: string | null;
  /** The basis of the system's manufacturer value. Null: not recorded. */
  readonly basis: BillBasis | null;
  readonly leadTime: BillLeadTime | null;
  /** True only when a lead time a person stored, with its source, is over the threshold given. */
  readonly longLead: boolean;
  readonly submittals: readonly BillRunSubmittal[];
}

export interface RunBillOptions {
  readonly longLeadOverWeeks?: number;
  /** Only systems of these kinds, case-insensitive. Absent: every system with runs. */
  readonly systemKinds?: readonly string[];
  /** Measure what was there before the job as well. */
  readonly includeExisting?: boolean;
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

/** A system's runs measured: total length (metres), sizes (largest first) and segment ids. `newOnly`: only what the job builds. For the live fields. */
export function systemRunLength(elements: Elements, systemId: string, options: { readonly newOnly?: boolean } = {}): { readonly quantity: number; readonly sizes: readonly BillRunSize[]; readonly segmentIds: readonly string[] } | null {
  const runs: SystemRuns = { quantity: 0, measure: null, segmentIds: [], sizes: new Map() };
  const isNew = options.newOnly ? newWorkReader(elements) : null;
  for (const seg of segmentsOfSystems(elements).get(systemId) ?? []) if (isNew?.(seg) ?? true) addSegment(elements, runs, seg);
  if (runs.segmentIds.length === 0) return null;
  return { quantity: round(runs.quantity), sizes: sizesOf(runs), segmentIds: runs.segmentIds.sort() };
}

/** Effective product facts for one run segment, tracking reads on its system for live schedules. */
export function runSegmentProduct(elements: Elements, seg: RunSegment, trackRead?: (id: string) => void) {
  trackRead?.(seg.systemId);
  const system = elements[seg.systemId];
  if (!isLiveElement(system) || system.kind !== "mep_system") return null;
  const size = sizeLabel(seg.size);
  const hasSizeOverrides = systemHasSizeProducts(system.values);
  const effective = systemProductValuesForSize(system.values, size);
  const parsed = productValues(effective);
  return {
    system,
    size,
    hasSizeOverrides,
    ...parsed,
    cutSheet: text(effective.cut_sheet),
  };
}

function buildRunRow(
  system: MepSystem,
  submittals: readonly SubmittalElement[],
  over: number | undefined,
  problems: { typeId: string; message: string }[],
  scope: {
    readonly size: string | null;
    readonly label: string;
    readonly quantity: number;
    readonly measure: BillOfMaterialsRunRow["measure"];
    readonly sizes: readonly BillRunSize[];
    readonly segmentIds: readonly string[];
  },
): BillOfMaterialsRunRow {
  const systemId = String(system.id);
  const values = systemProductValuesForSize(system.values, scope.size);
  const { manufacturer, model, selectionState, product, weeks, source, problem, stateProblem } = productValues(values);
  if (problem) problems.push({ typeId: systemId, message: `${scope.label}: ${problem}` });
  if (stateProblem) problems.push({ typeId: systemId, message: `${scope.label}: ${stateProblem}` });
  const reading = readValueBasis(system, "manufacturer");
  const basis = reading.known ? (basisRung(reading.basis.maturity) ?? { maturity: reading.basis.maturity, label: reading.basis.maturity }) : null;
  const leadTime = weeks !== null && source !== null ? { weeks, source, basis: basisRung(text(values[LEAD_TIME_BASIS_PARAM])) } : null;
  const ids = new Set(scope.segmentIds);
  return {
    systemId,
    systemName: system.name,
    systemKind: String(system.systemKind),
    domain: system.domain,
    size: scope.size,
    label: scope.label,
    quantity: scope.quantity,
    measure: scope.measure,
    sizes: scope.sizes,
    segmentIds: scope.segmentIds,
    selected: selectionState === "selected",
    selectionState,
    manufacturer,
    model,
    product,
    cutSheet: text(values.cut_sheet),
    basis,
    leadTime,
    longLead: over !== undefined && leadTime !== null && leadTime.weeks > over,
    submittals: submittals
      .filter((s) => covers(s, systemId, ids))
      .map((s) => ({ id: String(s.id), title: s.submittal.title, revision: s.submittal.revision, state: s.submittal.review.state }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** One row per system with runs (or one row per `(system, size)` when the system carries per-size products), sorted by system name then size. */
export function runBillRows(
  elements: Elements,
  submittals: readonly SubmittalElement[],
  options: RunBillOptions = {},
): { readonly rows: readonly BillOfMaterialsRunRow[]; readonly problems: readonly { readonly typeId: string; readonly message: string }[]; readonly existing: readonly string[] } {
  const over = options.longLeadOverWeeks;
  const kinds = options.systemKinds ? new Set(options.systemKinds.map((k) => k.trim().toLowerCase()).filter(Boolean)) : null;
  const isNew = options.includeExisting ? () => true : newWorkReader(elements);
  const existing: string[] = [];
  const bySystem: { system: MepSystem; runs: SystemRuns }[] = [];
  for (const [id, segments] of segmentsOfSystems(elements)) {
    const system = elements[id];
    if (!isLiveElement(system) || system.kind !== "mep_system") continue;
    if (kinds && !kinds.has(String(system.systemKind).toLowerCase())) continue;
    const runs: SystemRuns = { quantity: 0, measure: null, segmentIds: [], sizes: new Map() };
    for (const seg of segments) {
      if (isNew(seg)) addSegment(elements, runs, seg);
      else existing.push(String(seg.id));
    }
    if (runs.segmentIds.length > 0) bySystem.push({ system, runs });
  }
  const problems: { typeId: string; message: string }[] = [];
  const rows: BillOfMaterialsRunRow[] = [];
  for (const { system, runs } of bySystem) {
    const measure = runs.measure ?? LENGTH_MEASURE;
    const allSizes = sizesOf(runs);
    if (systemHasSizeProducts(system.values)) {
      for (const s of allSizes) {
        rows.push(
          buildRunRow(system, submittals, over, problems, {
            size: s.size,
            label: `${system.name} (${s.size})`,
            quantity: s.quantity,
            measure,
            sizes: [s],
            segmentIds: s.segmentIds,
          }),
        );
      }
    } else {
      rows.push(
        buildRunRow(system, submittals, over, problems, {
          size: null,
          label: system.name,
          quantity: round(runs.quantity),
          measure,
          sizes: allSizes,
          segmentIds: runs.segmentIds.sort(),
        }),
      );
    }
  }
  rows.sort((a, b) => a.systemName.localeCompare(b.systemName) || a.systemId.localeCompare(b.systemId) || (a.size ?? "").localeCompare(b.size ?? ""));
  return { rows, problems, existing: existing.sort() };
}
