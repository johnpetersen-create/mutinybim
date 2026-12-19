// SPDX-License-Identifier: Apache-2.0

import { canonicalBytes, payloadDigest, siteOf, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { EpJsonCompileOptions } from "../epjson/compiler";
import type { NativeDesignDayReceipt } from "./native-design-day";

/**
 * Shared solver interfaces for `@permitzip/bim-pack-thermal`.
 *
 * Structurally compatible with `@permitzip/bim-kernel`'s `AnalysisRunSpec`,
 * `AnalysisRunRecord`, and `AnalysisDiagnostic` contract so hosts and runners
 * can bind any `ThermalSolver` directly into async analysis-run tracking.
 */

export type ThermalAnalysisRunStatus = "idle" | "queued" | "running" | "succeeded" | "failed" | "stale";

export type ThermalAnalysisDiagnosticSeverity = "info" | "warning" | "error";

export interface ThermalAnalysisDiagnostic {
  readonly code: string;
  readonly severity: ThermalAnalysisDiagnosticSeverity;
  readonly message: string;
  readonly elementIds?: readonly ElementId[];
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface ThermalAnalysisRunSpec {
  readonly id: string;
  readonly engine: string;
  readonly engineVersion: string;
  readonly inputFingerprint: string;
  readonly watchedElementIds: readonly ElementId[];
  readonly watchedKinds?: readonly string[];
  readonly modelRevision: number;
  readonly createdAt: string;
}

export interface ThermalAnalysisRunRecord<TMetrics = Readonly<Record<string, unknown>>> extends ThermalAnalysisRunSpec {
  readonly status: ThermalAnalysisRunStatus;
  readonly completedAt?: string;
  readonly durationMs?: number;
  readonly metrics?: TMetrics;
  readonly warnings: readonly string[];
  readonly diagnostics: readonly ThermalAnalysisDiagnostic[];
  readonly error?: string;
}

export interface ThermalSpaceLoadComponents {
  readonly envelopeW: number;
  readonly glazingSolarW: number;
  readonly glazingConductionW: number;
  readonly peopleSensibleW: number;
  readonly peopleLatentW: number;
  readonly lightingW: number;
  readonly equipmentW: number;
  readonly ventilationSensibleW: number;
  readonly ventilationLatentW: number;
  readonly infiltrationW: number;
}

export interface ThermalSpaceLoadResult {
  readonly spaceId: ElementId;
  readonly zoneName: string;
  readonly coolingSensibleW: number;
  readonly coolingLatentW: number;
  readonly coolingTotalW: number;
  readonly heatingTotalW: number;
  readonly supplyAirflowM3PerS: number;
  readonly outdoorAirM3PerS: number;
  readonly peakCoolingConditionId: string;
  readonly peakHeatingConditionId: string;
  readonly components: ThermalSpaceLoadComponents;
}

export interface ThermalSolveTotals {
  readonly coolingSensibleW: number;
  readonly coolingLatentW: number;
  readonly coolingTotalW: number;
  readonly heatingTotalW: number;
  readonly supplyAirflowM3PerS: number;
  readonly outdoorAirM3PerS: number;
  readonly floorAreaM2: number;
  readonly spaceCount: number;
}

export interface ThermalSolveRequest {
  readonly model: ModelState;
  readonly compileOptions?: EpJsonCompileOptions;
  /** Optional raw EPW weather-file content for annual/weather-driven runs. */
  readonly epwText?: string;
  readonly signal?: AbortSignal;
  /** Cooling indoor setpoint dry-bulb temperature, °C (default 23.9 °C / 75 °F). */
  readonly indoorCoolingTempC?: number;
  /** Heating indoor setpoint dry-bulb temperature, °C (default 21.1 °C / 70 °F). */
  readonly indoorHeatingTempC?: number;
  /** Indoor design relative humidity fraction in (0, 1) (default 0.50). */
  readonly indoorRelativeHumidity?: number;
  /** Supply-air cooling ΔT across zone, K (default 11.1 K / 20 °F). */
  readonly supplyAirDeltaTC?: number;
  /** Envelope infiltration rate in ACH. Omit to preserve individual space rates. */
  readonly infiltrationAch?: number;
}

/** Keep the worker input, digest and receipt on the same per-run rate. */
export function solveCompileOptions(request: ThermalSolveRequest): EpJsonCompileOptions {
  return request.infiltrationAch === undefined
    ? request.compileOptions ?? {}
    : { ...request.compileOptions, infiltrationAch: request.infiltrationAch };
}

export interface ThermalSolveResult {
  readonly engine: string;
  readonly engineVersion: string;
  readonly status: "succeeded" | "failed";
  readonly inputFingerprint: string;
  readonly watchedElementIds: readonly ElementId[];
  readonly spaces: readonly ThermalSpaceLoadResult[];
  readonly totals: ThermalSolveTotals;
  /** Strict native zone sensible evidence, separate from legacy loads/writeback values. */
  readonly nativeDesignDayReceipt?: NativeDesignDayReceipt;
  readonly warnings: readonly string[];
  readonly diagnostics: readonly ThermalAnalysisDiagnostic[];
  readonly durationMs: number;
  readonly error?: string;
}

export interface ThermalSolver {
  readonly id: string;
  readonly engine: string;
  readonly engineVersion: string;
  solve(request: ThermalSolveRequest): Promise<ThermalSolveResult>;
}

/** Zeroed load components helper for solvers that report aggregate zone loads without component breakdown. */
export const ZERO_THERMAL_COMPONENTS: ThermalSpaceLoadComponents = Object.freeze({
  envelopeW: 0,
  glazingSolarW: 0,
  glazingConductionW: 0,
  peopleSensibleW: 0,
  peopleLatentW: 0,
  lightingW: 0,
  equipmentW: 0,
  ventilationSensibleW: 0,
  ventilationLatentW: 0,
  infiltrationW: 0,
});

function byLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic SHA-256 fingerprint matching `@permitzip/bim-kernel`'s `computeAnalysisInputFingerprint`. */
export function computeThermalInputFingerprint(
  model: Pick<ModelState, "elements">,
  elementIds: readonly ElementId[],
  extra?: Readonly<Record<string, unknown>>,
): string {
  const uniqueIds = [...new Set<string>(elementIds)].sort(byLex);
  const elements = uniqueIds.map((id) => {
    const el = model.elements[id];
    if (!el) return { id, present: false };
    return {
      id,
      present: true,
      kind: el.kind,
      version: el.version,
      element: el,
    };
  });
  const payload: Record<string, unknown> = {
    elements,
    site: siteOf(model),
  };
  if (extra !== undefined) payload.extra = extra;
  return payloadDigest(canonicalBytes(payload));
}

/** Aggregate per-space thermal load results into building-wide totals. */
export function sumThermalSpaceLoads(
  spaces: readonly ThermalSpaceLoadResult[],
  floorAreaM2BySpaceId?: ReadonlyMap<ElementId, number>,
): ThermalSolveTotals {
  let coolingSensibleW = 0;
  let coolingLatentW = 0;
  let coolingTotalW = 0;
  let heatingTotalW = 0;
  let supplyAirflowM3PerS = 0;
  let outdoorAirM3PerS = 0;
  let floorAreaM2 = 0;
  for (const s of spaces) {
    coolingSensibleW += s.coolingSensibleW;
    coolingLatentW += s.coolingLatentW;
    coolingTotalW += s.coolingTotalW;
    heatingTotalW += s.heatingTotalW;
    supplyAirflowM3PerS += s.supplyAirflowM3PerS;
    outdoorAirM3PerS += s.outdoorAirM3PerS;
    floorAreaM2 += floorAreaM2BySpaceId?.get(s.spaceId) ?? 0;
  }
  return {
    coolingSensibleW: Math.round(coolingSensibleW * 100) / 100,
    coolingLatentW: Math.round(coolingLatentW * 100) / 100,
    coolingTotalW: Math.round(coolingTotalW * 100) / 100,
    heatingTotalW: Math.round(heatingTotalW * 100) / 100,
    supplyAirflowM3PerS: Math.round(supplyAirflowM3PerS * 1e6) / 1e6,
    outdoorAirM3PerS: Math.round(outdoorAirM3PerS * 1e6) / 1e6,
    floorAreaM2: Math.round(floorAreaM2 * 1000) / 1000,
    spaceCount: spaces.length,
  };
}
