import { canonicalJson } from "../canonical";
import { convert, unitCandidates } from "@permitzip/bim-units";
import { referenceHandoffRow } from "./reference-row";
import {
  detectReferenceMeasurementDuplicates,
  indexReferenceDuplicates,
  referenceMeasurementKey,
  type ReferenceDuplicateOptions,
} from "../spaces/reference-duplicates";
import type { ReferenceMeasurementStatus } from "../spaces/reference-measurement";
import { elementsOfKind } from "../store";
import type { ModelState } from "../types";
import { takeoffWithContributors } from "./takeoff";
import { handoffAreaBases, quantityAllowance, type HandoffAllowanceInput } from "./handoff-allowance";
export { handoffAreaBases, quantityAllowance, type HandoffAllowanceInput, type HandoffAreaBasis } from "./handoff-allowance";

/** Explicit scope only. The model cannot infer what the estimator expected to find. */
export interface HandoffScopeItem {
  readonly label: string;
  readonly modelKey?: string;
  readonly reference?: { readonly underlayId: string; readonly measurementId: string };
  /** Tolerance in the selected model row's unit. Only used when both evidence sources are named. */
  readonly tolerance?: number;
}

type ScopeStatus = "uncovered" | "pending" | "stale" | "unverified" | "covered" | "reconciled" | "different" | "incompatible";

function difference(native: { kind: string; unit: string; value: number }, pdf: { kind: string; unit: "ea" | "m" | "m2"; value: number }): number | undefined {
  if (native.kind !== pdf.kind) return undefined;
  const unit = unitCandidates(native.unit).find((v) => v === native.unit);
  if (!unit) return undefined;
  try {
    const pdfInModelUnit = convert(pdf.value, pdf.unit, unit);
    return pdfInModelUnit - native.value;
  } catch {
    return undefined;
  }
}

/** Frozen quantity evidence for this exact input snapshot. It carries no rates, prices or whole model records. */
export function quantityHandoff(model: ModelState, options: {
  readonly observedDigests?: ReadonlyMap<string, string>;
  readonly scope?: readonly HandoffScopeItem[];
  readonly allowance?: HandoffAllowanceInput;
  readonly duplicateOptions?: Omit<ReferenceDuplicateOptions, "observedDigests">;
} = {}) {
  const modelQuantities = takeoffWithContributors(model.elements)
    .map((row) => ({
      key: row.key,
      group: row.group.key,
      label: row.group.label,
      size: row.sizeGroup,
      stageId: row.stageId,
      typeId: row.typeId,
      ...(row.systemId ? { systemId: row.systemId } : {}),
      ...(row.systemKind ? { systemKind: row.systemKind } : {}),
      measure: row.measure.key,
      kind: row.measure.kind,
      unit: row.measure.unit,
      value: row.value,
      contributors: row.contributors,
    }));
  const duplicateReport = detectReferenceMeasurementDuplicates(model.elements, {
    ...options.duplicateOptions,
    observedDigests: options.observedDigests,
  });
  const duplicateIndex = indexReferenceDuplicates(duplicateReport);
  const pdfMeasurements = elementsOfKind(model.elements, "drawing_underlay")
    .flatMap((u) =>
      (u.referenceMeasurements ?? []).map((r) => {
        const key = referenceMeasurementKey(u.id, r.id);
        return referenceHandoffRow(u, r, options.observedDigests?.get(u.id), {
          exclusion: duplicateIndex.exclusions.get(key),
          warnings: duplicateIndex.warnings.get(key),
        });
      }),
    )
    .sort((a, b) => a.underlayId.localeCompare(b.underlayId) || a.id.localeCompare(b.id));
  const nativeByKey = new Map(modelQuantities.map((row) => [row.key, row]));
  const referenceByUnderlay = new Map<string, Map<string, typeof pdfMeasurements[number]>>();
  for (const row of pdfMeasurements) {
    const entries = referenceByUnderlay.get(row.underlayId) ?? new Map<string, typeof pdfMeasurements[number]>();
    entries.set(row.id, row);
    referenceByUnderlay.set(row.underlayId, entries);
  }
  const scope = (options.scope ?? []).map((item) => {
    const native = item.modelKey === undefined ? undefined : nativeByKey.get(item.modelKey);
    const pdf = item.reference && referenceByUnderlay.get(item.reference.underlayId)?.get(item.reference.measurementId);
    let status: ScopeStatus;
    let variance: number | undefined;
    if ((!item.modelKey && !item.reference) || (item.modelKey && (!native || native.value <= 0)) ||
        (item.reference && (!pdf || pdf.status === "omitted" || pdf.duplicateExcluded))) status = "uncovered";
    else if (pdf && pdf.status !== "accepted" && pdf.status !== "omitted") status = pdf.status;
    else if (native && pdf) {
      variance = difference(native, pdf);
      const tolerance = item.tolerance !== undefined && Number.isFinite(item.tolerance) && item.tolerance >= 0 ? item.tolerance : 0;
      status = variance === undefined ? "incompatible" : Math.abs(variance) <= Math.max(tolerance, Math.abs(native.value) * 1e-12) ? "reconciled" : "different";
    } else status = "covered";
    return {
      label: item.label,
      ...(item.modelKey ? { modelKey: item.modelKey } : {}),
      ...(item.reference ? { reference: { underlayId: item.reference.underlayId, measurementId: item.reference.measurementId } } : {}),
      ...(variance === undefined ? {} : { variance, unit: native?.unit, tolerance: item.tolerance !== undefined && Number.isFinite(item.tolerance) && item.tolerance >= 0 ? item.tolerance : 0 }),
      status,
    };
  });
  const referenceCounts: Record<ReferenceMeasurementStatus, number> = { pending: 0, accepted: 0, omitted: 0, stale: 0, unverified: 0 };
  const activeTotals = { countEa: 0, lengthM: 0, areaM2: 0 };
  const acceptedTotals = { countEa: 0, lengthM: 0, areaM2: 0 };
  const excludedTotals = { count: 0, lengthM: 0, areaM2: 0 };
  for (const row of pdfMeasurements) {
    referenceCounts[row.status]++;
    if (row.status === "omitted" || row.status === "stale") continue;
    if (row.duplicateExcluded) {
      excludedTotals.count++;
      if (row.kind === "length") excludedTotals.lengthM += row.value;
      else if (row.kind === "area") excludedTotals.areaM2 += row.value;
      continue;
    }
    if (row.kind === "count") activeTotals.countEa += row.value;
    else if (row.kind === "length") activeTotals.lengthM += row.value;
    else activeTotals.areaM2 += row.value;
    if (row.status === "accepted") {
      if (row.kind === "count") acceptedTotals.countEa += row.value;
      else if (row.kind === "length") acceptedTotals.lengthM += row.value;
      else acceptedTotals.areaM2 += row.value;
    }
  }
  const referenceDuplicates = {
    pairs: duplicateReport.pairs.map((p) => ({
      pairId: p.pairId,
      kind: p.kind,
      first: {
        underlayId: p.first.underlayId as string,
        underlayName: p.first.underlayName,
        page: p.first.page,
        measurementId: p.first.measurementId,
        label: p.first.label,
        value: p.first.quantity.value,
        unit: p.kind === "length" ? "m" as const : "m2" as const,
        status: p.first.status,
        excluded: p.first.excluded,
      },
      second: {
        underlayId: p.second.underlayId as string,
        underlayName: p.second.underlayName,
        page: p.second.page,
        measurementId: p.second.measurementId,
        label: p.second.label,
        value: p.second.quantity.value,
        unit: p.kind === "length" ? "m" as const : "m2" as const,
        status: p.second.status,
        excluded: p.second.excluded,
      },
      overlapValue: p.overlap.value,
      overlapUnit: p.kind === "length" ? "m" as const : "m2" as const,
      overlapRatioFirst: p.overlapRatioFirst,
      overlapRatioSecond: p.overlapRatioSecond,
      overlapRatio: p.overlapRatio,
      status: p.status,
      basisDigest: p.basisDigest,
      ...(p.decision ? { decision: p.decision } : {}),
    })),
    unresolvedCount: duplicateReport.unresolvedCount,
    resolvedCount: duplicateReport.resolvedCount,
    staleDecisionCount: duplicateReport.staleDecisionCount,
    comparedUnderlayIds: duplicateReport.comparedUnderlayIds as readonly string[],
    unregisteredUnderlays: duplicateReport.unregisteredUnderlays.map((u) => ({
      underlayId: u.underlayId as string,
      name: u.name,
      ...(u.page !== undefined ? { page: u.page } : {}),
      reason: u.reason,
      measurementCount: u.measurementCount,
    })),
    notComparedMeasurements: duplicateReport.notComparedMeasurements.map((m) => ({
      underlayId: m.underlayId as string,
      underlayName: m.underlayName,
      measurementId: m.measurementId,
      label: m.label,
      kind: m.kind,
      reason: m.reason,
    })),
    complete: duplicateReport.complete,
  };
  const referenceSummary = {
    active: activeTotals,
    accepted: acceptedTotals,
    excludedByDuplicateDecision: excludedTotals,
    hasUnresolvedDuplicates: duplicateReport.unresolvedCount > 0,
    hasStaleDuplicateDecisions: duplicateReport.staleDecisionCount > 0,
    hasUnregisteredUnderlays: duplicateReport.unregisteredUnderlays.length > 0,
  };
  const allowance = options.allowance;
  const planning = allowance && quantityAllowance(handoffAreaBases(modelQuantities).find((b) => b.modelKey === allowance.modelKey), allowance);
  return {
    schema: "mutiny.quantity-handoff/1" as const,
    capture: { modelId: model.modelId, revision: model.revision, kind: "working-snapshot" as const },
    scopeDeclared: scope.length > 0,
    scope,
    referenceCounts,
    referenceSummary,
    referenceDuplicates,
    modelQuantities,
    pdfMeasurements,
    ...(planning ? { planning } : {}),
  };
}

/** Serialize now. Later model edits never change these bytes. */
export function freezeQuantityHandoff(handoff: ReturnType<typeof quantityHandoff>): string {
  return canonicalJson(handoff) + "\n";
}
