// SPDX-License-Identifier: Apache-2.0
import { convert, unitCandidates, type UnitCode } from "@permitzip/bim-units";
import { classificationRateMatches, selectorRateMatches, specificity, type RateSelector, type RateTarget } from "../cost/price";
import { isReadonlyArray } from "../is-readonly-array";
import type { QuantityDelta } from "../graph/types";
import type { QuantityDeltaEvidence, QuantityDeltaPart } from "./delta";
import type { ClassificationAssignment } from "./types";

/**
 * Embodied carbon A1-A3 deltas over quantity delta lines (#2274, #2147).
 *
 * Mirrors `priceQuantityDeltas`: no emission factors are bundled in the kernel
 * and none are written to the shared model. The caller supplies an attributed
 * `DeltaCarbonFactorSourceDef` in memory, and each quantity delta line is matched
 * with the same selector and specificity rules used for pricing.
 *
 * Honesty invariants:
 * - Unfactored lines and unit mismatches are explicitly named in `unfactored`,
 *   never silently counted as zero.
 * - `totalKgCO2e` is `null` whenever no lines were factored (`lines.length === 0`),
 *   so callers never mistake an unfactored set for zero emissions.
 * - Scope is strictly EN 15978 cradle-to-gate A1-A3; Module D and biogenic
 *   carbon are never netted into A1-A3 totals.
 */

export type DeltaCarbonModule = "A1-A3";

export interface DeltaCarbonFactor extends RateSelector {
  /** Factor identifier within the source (e.g. an EPD or database row id). */
  readonly id: string;
  /** "demolition": optional factor for demolition rows. Absent: new work. */
  readonly work?: "demolition";
  readonly classification?: ClassificationAssignment;
  /** Declared unit (bim-units code, such as "m", "ft", "m2", "m3", "kg", "ea"). */
  readonly per: string;
  /** Embodied carbon intensity in kgCO2e per declared unit (finite, >= 0). */
  readonly kgCO2ePerUnit: number;
  /** Lifecycle scope. Defaults to "A1-A3". */
  readonly module?: DeltaCarbonModule;
  readonly description?: string;
}

export interface DeltaCarbonFactorSourceDef {
  readonly id: string;
  /** Human-readable dataset or publisher attribution (e.g. "ICE v3.0" or "Illustrative factors (made up)"). */
  readonly source: string;
  /** Version or publication date of the factor set. */
  readonly version: string;
  readonly effectiveDate?: string;
  factors(): readonly DeltaCarbonFactor[];
}

export type CarbonCoverageStatus = "complete" | "partial" | "unfactored";

export interface CarbonCoverage {
  readonly status: CarbonCoverageStatus;
  readonly factoredCount: number;
  readonly unfactoredCount: number;
}

export interface CarbonDeltaLine {
  readonly work?: "demolition";
  readonly group: string;
  readonly measure: string;
  readonly label: string;
  readonly factorId: string;
  readonly module: DeltaCarbonModule;
  /** The quantity change converted into the factor's declared unit (negative = reduction). */
  readonly quantity: number;
  readonly per: string;
  readonly kgCO2ePerUnit: number;
  /** Embodied carbon delta in kgCO2e (`quantity * kgCO2ePerUnit`, negative = reduction). */
  readonly kgCO2e: number;
  readonly description?: string;
}

export interface UnfactoredCarbonLine {
  readonly work?: "demolition";
  readonly group: string;
  readonly measure: string;
  readonly label: string;
  readonly reason: string;
}

export interface CarbonDelta {
  readonly source: {
    readonly id: string;
    readonly source: string;
    readonly version: string;
    readonly effectiveDate?: string;
  };
  readonly module: DeltaCarbonModule;
  readonly lines: readonly CarbonDeltaLine[];
  /** Lines with no matching factor or an incompatible unit, named with the reason (never zero). */
  readonly unfactored: readonly UnfactoredCarbonLine[];
  /** Lines factored only by another measure that did not change (`alsoMeasured`). */
  readonly unchanged: readonly {
    readonly work?: "demolition";
    readonly group: string;
    readonly label: string;
    readonly factoredBy: readonly string[];
  }[];
  /** Existing-work rows: left out of factoring and coverage. Present only when non-empty. */
  readonly existing?: readonly { readonly group: string; readonly label: string }[];
  /** Net A1-A3 kgCO2e across factored lines, or `null` when no lines were factored (never silently 0). */
  readonly totalKgCO2e: number | null;
  readonly coverage: CarbonCoverage;
}

export function carbonCoverage(factoredCount: number, unfactoredCount: number): CarbonCoverage {
  const status: CarbonCoverageStatus =
    unfactoredCount === 0 && factoredCount > 0
      ? "complete"
      : factoredCount === 0
        ? "unfactored"
        : "partial";
  return { status, factoredCount, unfactoredCount };
}

function asUnit(code: string): UnitCode | null {
  return unitCandidates(code).find((c) => c === code) ?? null;
}

function roundCarbon(value: number): number {
  const r = Math.round(value * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function nonEmptyText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Carbon factor source: ${field} must be non-empty text.`);
  }
  return value.trim();
}

function validateSource(source: DeltaCarbonFactorSourceDef): {
  readonly id: string;
  readonly source: string;
  readonly version: string;
  readonly effectiveDate?: string;
  readonly factors: readonly DeltaCarbonFactor[];
} {
  if (!source || typeof source !== "object") {
    throw new Error("Carbon factor source must be an object with id, source, version, and factors().");
  }
  const id = nonEmptyText(source.id, "id");
  const sourceName = nonEmptyText(source.source, "source");
  const version = nonEmptyText(source.version, "version");
  const effectiveDate =
    source.effectiveDate === undefined ? undefined : nonEmptyText(source.effectiveDate, "effectiveDate");
  if (typeof source.factors !== "function") {
    throw new Error(`Carbon factor source "${id}": factors must be a function returning a list of CarbonFactor entries.`);
  }
  const rawFactors = source.factors();
  if (!isReadonlyArray(rawFactors)) {
    throw new Error(`Carbon factor source "${id}": factors() must return a list of CarbonFactor entries.`);
  }
  for (let i = 0; i < rawFactors.length; i++) {
    const f = rawFactors[i];
    if (!f || typeof f !== "object") {
      throw new Error(`Carbon factor source "${id}": factors()[${i}] must be a CarbonFactor object.`);
    }
    const factorId = nonEmptyText(f.id, `factors()[${i}].id`);
    nonEmptyText(f.measure, `factor "${factorId}".measure`);
    nonEmptyText(f.per, `factor "${factorId}".per`);
    if (typeof f.kgCO2ePerUnit !== "number" || !Number.isFinite(f.kgCO2ePerUnit) || f.kgCO2ePerUnit < 0) {
      throw new Error(`Carbon factor "${factorId}": kgCO2ePerUnit must be a finite number >= 0.`);
    }
    if (f.module !== undefined && f.module !== "A1-A3") {
      throw new Error(
        `Carbon factor "${factorId}": module "${String(f.module)}" is not supported here. Only cradle-to-gate "A1-A3" factors may be summed; Module D and biogenic carbon are never netted into A1-A3.`,
      );
    }
  }
  return {
    id,
    source: sourceName,
    version,
    ...(effectiveDate !== undefined ? { effectiveDate } : {}),
    factors: rawFactors,
  };
}

interface FactorsFor {
  readonly general: Map<string, DeltaCarbonFactor[]>;
  readonly limited: DeltaCarbonFactor[];
}

const newFactors = (): FactorsFor => ({ general: new Map(), limited: [] });

type Row = QuantityDelta | QuantityDeltaEvidence;

function targetOf(d: Row, part: QuantityDeltaPart, measure: string): RateTarget {
  const suffix = part.sizeGroup === null ? "" : `|${part.sizeGroup}`;
  const key = suffix !== "" && d.group.endsWith(suffix) ? d.group.slice(0, -suffix.length) : d.group;
  return {
    ...part,
    group: { key, ...(d.classification ? { classification: d.classification } : {}) },
    measure: { key: measure },
  };
}

/**
 * Compute embodied carbon A1-A3 deltas for `deltas` using an attributed `DeltaCarbonFactorSourceDef`.
 * Pure: reads no model state and writes nothing. Unfactored lines are explicitly listed and
 * `totalKgCO2e` is `null` when no lines are factored.
 */
export function carbonQuantityDeltas(deltas: readonly Row[], sourceDef: DeltaCarbonFactorSourceDef): CarbonDelta {
  if (!isReadonlyArray(deltas)) {
    throw new Error("carbonQuantityDeltas expects deltas as a list of quantity delta lines.");
  }
  const validated = validateSource(sourceDef);
  const factorsByWork = { new: newFactors(), demolition: newFactors() };
  const factoredSystems = new Set<string>();

  for (const f of validated.factors) {
    if (f.classification) factoredSystems.add(f.classification.system);
    const { general, limited } = factorsByWork[f.work ?? "new"];
    if (
      f.stageId !== undefined ||
      f.typeId !== undefined ||
      f.sizeGroup !== undefined ||
      f.systemId !== undefined ||
      f.systemKind !== undefined
    ) {
      limited.push(f);
      continue;
    }
    const target = f.classification
      ? `code:${f.classification.system}:${f.classification.code}`
      : (f.groupKey ?? (f.classId ? `class:${f.classId}` : undefined));
    if (target === undefined) continue;
    const key = `${target}\u0000${f.measure}`;
    const bucket = general.get(key);
    if (bucket) bucket.push(f);
    else general.set(key, [f]);
  }

  const lines: CarbonDeltaLine[] = [];
  const unfactored: UnfactoredCarbonLine[] = [];
  const unchanged: { work?: "demolition"; group: string; label: string; factoredBy: string[] }[] = [];
  const existing: { group: string; label: string }[] = [];

  const partKey = (p: QuantityDeltaPart | undefined) =>
    p ? [p.typeId, p.stageId, p.systemId, p.systemKind, p.classId, p.sizeGroup].map((v) => v ?? "").join("\u0000") : "";
  const rowKey = (d: QuantityDeltaEvidence, measure: string, part?: QuantityDeltaPart) =>
    `${d.group}\u0000${d.classId ?? ""}\u0000${d.work ?? ""}\u0000${measure}\u0000${partKey(part)}`;
  const partsOf = (d: QuantityDeltaEvidence): readonly QuantityDeltaPart[] => d.parts ?? [];
  const changed = new Set(deltas.flatMap((d) => [rowKey(d, d.measure), ...partsOf(d).map((p) => rowKey(d, d.measure, p))]));

  let runningTotal = 0;

  const limitedFactorFor = (d: Row, part: QuantityDeltaPart, measure: string): DeltaCarbonFactor | undefined => {
    const target = targetOf(d, part, measure);
    const matches = d.classification && factoredSystems.has(d.classification.system) ? classificationRateMatches : selectorRateMatches;
    const [first, ...rest] = factorsByWork[d.work === "demolition" ? "demolition" : "new"].limited.filter((f) =>
      matches(f, target),
    );
    return first && rest.reduce((best, f) => (specificity(f) > specificity(best) ? f : best), first);
  };

  const evaluateRow = (d: Row, part?: QuantityDeltaPart): void => {
    const work = d.work === "demolition" ? { work: d.work } : {};
    const { general } = factorsByWork[d.work === "demolition" ? "demolition" : "new"];
    const label = part?.label ?? d.label;
    const scope = part ?? partsOf(d)[0];
    const group = d.classification
      ? `code:${d.classification.system}:${d.classification.code}`
      : scope
        ? targetOf(d, scope, d.measure).group.key
        : d.group;

    const generalFactorFor = (measure: string): DeltaCarbonFactor | undefined => {
      const classId = scope?.classId ?? ("classId" in d ? d.classId : undefined);
      const byGroup = general.get(`${group}\u0000${measure}`) ?? [];
      const classified = d.classification && factoredSystems.has(d.classification.system);
      const candidates =
        !classified && classId && group !== `class:${classId}`
          ? [...byGroup, ...(general.get(`class:${classId}\u0000${measure}`) ?? [])]
          : byGroup;
      let best: DeltaCarbonFactor | undefined;
      for (const f of candidates) {
        if (classified && !f.classification) continue;
        if (f.groupKey !== undefined && f.groupKey !== group) continue;
        if (f.classId !== undefined && classId !== undefined && f.classId !== classId && group !== `class:${f.classId}`) {
          continue;
        }
        if (!best || specificity(f) > specificity(best)) best = f;
      }
      return best;
    };

    const factorFor = (measure: string): DeltaCarbonFactor | undefined => {
      const whole = generalFactorFor(measure);
      const limited = part && limitedFactorFor(d, part, measure);
      return limited && (!whole || specificity(limited) > specificity(whole)) ? limited : whole;
    };

    const factor = factorFor(d.measure);
    if (!factor && "alsoMeasured" in d) {
      const factoredBy = (d.alsoMeasured ?? []).filter((m) => factorFor(m) !== undefined);
      if (factoredBy.length > 0) {
        if (!factoredBy.some((m) => changed.has(rowKey(d, m, part)))) {
          unchanged.push({ ...work, group: d.group, label, factoredBy });
        }
        return;
      }
    }
    if (!factor) {
      unfactored.push({
        ...work,
        group: d.group,
        measure: d.measure,
        label,
        reason: `No A1-A3 carbon factor in "${validated.id}" for ${d.group} (${d.measure}).`,
      });
      return;
    }
    const from = asUnit(d.unit);
    const per = asUnit(factor.per);
    if (!from || !per) {
      unfactored.push({
        ...work,
        group: d.group,
        measure: d.measure,
        label,
        reason: `Factor "${factor.id}" declares unit "${factor.per}" and delta uses "${d.unit}"; one is not a recognized unit.`,
      });
      return;
    }
    let quantity: number;
    try {
      quantity = convert(part?.delta ?? d.delta, from, per);
    } catch {
      unfactored.push({
        ...work,
        group: d.group,
        measure: d.measure,
        label,
        reason: `Unit mismatch: delta is in "${d.unit}" and factor "${factor.id}" is per "${factor.per}".`,
      });
      return;
    }
    const kgCO2e = roundCarbon(quantity * factor.kgCO2ePerUnit);
    runningTotal = roundCarbon(runningTotal + kgCO2e);
    lines.push({
      ...work,
      group: d.group,
      measure: d.measure,
      label,
      factorId: factor.id,
      module: "A1-A3",
      quantity,
      per: factor.per,
      kgCO2ePerUnit: factor.kgCO2ePerUnit,
      kgCO2e,
      ...(factor.description !== undefined ? { description: factor.description } : {}),
    });
  };

  for (const d of deltas) {
    if (d.work === "existing") {
      existing.push({ group: d.group, label: d.label });
      continue;
    }
    const parts = partsOf(d);
    const measures = [d.measure, ...("alsoMeasured" in d ? (d.alsoMeasured ?? []) : [])];
    if (d.delta === 0 && parts.length > 0) {
      if (parts.some((p) => limitedFactorFor(d, p, d.measure))) for (const p of parts) evaluateRow(d, p);
    } else if (parts.some((p) => measures.some((m) => limitedFactorFor(d, p, m) !== undefined))) {
      for (const p of parts) evaluateRow(d, p);
    } else {
      evaluateRow(d);
    }
  }

  return {
    source: {
      id: validated.id,
      source: validated.source,
      version: validated.version,
      ...(validated.effectiveDate !== undefined ? { effectiveDate: validated.effectiveDate } : {}),
    },
    module: "A1-A3",
    lines,
    unfactored,
    unchanged,
    ...(existing.length > 0 ? { existing } : {}),
    totalKgCO2e: lines.length > 0 ? runningTotal : null,
    coverage: carbonCoverage(lines.length, unfactored.length),
  };
}
