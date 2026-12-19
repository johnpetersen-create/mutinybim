// SPDX-License-Identifier: Apache-2.0

import { convert } from "@permitzip/bim-units";
import type { ElementId } from "@permitzip/bim-kernel";
import { compileModelToEpJson, type EpJsonCompileResult } from "../epjson/compiler";
import { validateEpJsonDocument } from "../epjson/schema-check";
import {
  ZERO_THERMAL_COMPONENTS,
  computeThermalInputFingerprint,
  solveCompileOptions,
  sumThermalSpaceLoads,
  type ThermalAnalysisDiagnostic,
  type ThermalSolveRequest,
  type ThermalSolveResult,
  type ThermalSolver,
  type ThermalSpaceLoadComponents,
  type ThermalSpaceLoadResult,
} from "./types";

/**
 * Environment-agnostic WASM adapter for "EnergyPlus version 26.x" software
 * (permitzip/mutinybim#306).
 *
 * Uses an injectable `WasmEnergyPlusRuntime` or `WasmModuleLoader` callback and
 * zero Node-only or DOM-only APIs, so the same adapter runs identically inside
 * Browser Web Workers (with zero COOP/COEP headers), headless Node, and Colab.
 */

export interface WasmEnergyPlusInput {
  readonly epJson: Record<string, unknown>;
  readonly epJsonText: string;
  readonly epwText?: string;
  readonly signal?: AbortSignal;
}

export interface WasmEnergyPlusOutput {
  readonly exitCode: number;
  /** Parsed JSON output from EnergyPlus (e.g. `eplustbl.json` or structured zone sizing summary). */
  readonly summaryJson?: unknown;
  /** Optional tabular CSV output (`eplustbl.csv`) fallback when JSON summary is absent. */
  readonly tabularCsv?: string;
  readonly stdout?: string;
  readonly stderr?: string;
  /** Optional EnergyPlus `.err` diagnostic text. */
  readonly errText?: string;
}

export interface WasmEnergyPlusRuntime {
  readonly version?: string;
  run(input: WasmEnergyPlusInput): Promise<WasmEnergyPlusOutput>;
}

export type WasmModuleLoader = () => Promise<WasmEnergyPlusRuntime>;

export interface WasmThermalSolverOptions {
  readonly id?: string;
  readonly engine?: string;
  readonly engineVersion?: string;
  readonly runtime: WasmEnergyPlusRuntime | WasmModuleLoader;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const parsed = Number(v.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function normalizeZoneKey(name: string): string {
  return name.trim().toUpperCase();
}

function parseComponents(raw: unknown): ThermalSpaceLoadComponents {
  if (!isPlainRecord(raw)) return ZERO_THERMAL_COMPONENTS;
  return {
    envelopeW: round2(num(raw.envelopeW)),
    glazingSolarW: round2(num(raw.glazingSolarW)),
    glazingConductionW: round2(num(raw.glazingConductionW)),
    peopleSensibleW: round2(num(raw.peopleSensibleW)),
    peopleLatentW: round2(num(raw.peopleLatentW)),
    lightingW: round2(num(raw.lightingW)),
    equipmentW: round2(num(raw.equipmentW)),
    ventilationSensibleW: round2(num(raw.ventilationSensibleW)),
    ventilationLatentW: round2(num(raw.ventilationLatentW)),
    infiltrationW: round2(num(raw.infiltrationW)),
  };
}

function parseCsvRows(csv: string): ReadonlyMap<string, Record<string, number>> {
  const byZone = new Map<string, Record<string, number>>();
  let section: "cooling" | "heating" | null = null;
  let headers: string[] = [];

  for (const rawLine of csv.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = line.toUpperCase();
    if (upper.includes("ZONE SENSIBLE COOLING")) {
      section = "cooling";
      headers = [];
      continue;
    }
    if (upper.includes("ZONE SENSIBLE HEATING")) {
      section = "heating";
      headers = [];
      continue;
    }
    if (!section) continue;
    const cols = line.split(",").map((c) => c.trim());
    if (headers.length === 0) {
      if (cols.some((c) => c.toUpperCase().includes("DESIGN LOAD"))) {
        headers = cols.map((c) => c.toUpperCase());
      }
      continue;
    }
    const zoneRaw = cols[1] || cols[0] || "";
    if (!zoneRaw || zoneRaw.toUpperCase() === "TOTAL") {
      section = null;
      continue;
    }
    const key = normalizeZoneKey(zoneRaw);
    const entry = byZone.get(key) ?? {};
    const loadIdx = headers.findIndex((h) => h.includes("USER DESIGN LOAD") || h.includes("CALCULATED DESIGN LOAD"));
    const flowIdx = headers.findIndex((h) => h.includes("USER DESIGN AIR FLOW") || h.includes("CALCULATED DESIGN AIR FLOW"));
    const loadVal = loadIdx >= 0 ? num(cols[loadIdx]) : 0;
    const flowVal = flowIdx >= 0 ? num(cols[flowIdx]) : 0;
    if (section === "cooling") {
      entry.coolingSensibleW = loadVal;
      if (flowVal > 0) entry.supplyAirflowM3PerS = Math.max(entry.supplyAirflowM3PerS ?? 0, flowVal);
    } else {
      entry.heatingTotalW = loadVal;
      if (flowVal > 0) entry.supplyAirflowM3PerS = Math.max(entry.supplyAirflowM3PerS ?? 0, flowVal);
    }
    byZone.set(key, entry);
  }
  return byZone;
}

/**
 * Parse EnergyPlus JSON summary output (or tabular CSV fallback) into
 * MutinyBIM `ThermalSpaceLoadResult[]`, matching zone names back to `spaceId`s.
 */
export function parseEnergyPlusSummaryOutput(
  compiled: EpJsonCompileResult,
  summaryJson: unknown,
  tabularCsv?: string,
): { readonly spaces: readonly ThermalSpaceLoadResult[]; readonly warnings: readonly string[] } {
  const warnings: string[] = [];
  const zoneByUpper = new Map<string, { readonly spaceId: ElementId; readonly zoneName: string }>();
  for (const [zoneName, spaceId] of compiled.zoneNameToSpaceId.entries()) {
    zoneByUpper.set(normalizeZoneKey(zoneName), { spaceId, zoneName });
  }

  const defaultCoolingCond = compiled.designConditions.find((c) => c.season.toLowerCase() !== "winter")?.id ?? "summer-design";
  const defaultHeatingCond = compiled.designConditions.find((c) => c.season.toLowerCase() === "winter")?.id ?? "winter-design";

  const resultsBySpace = new Map<ElementId, ThermalSpaceLoadResult>();

  // Shape A: Structured JSON `{ zones: [...] }` or `{ spaces: [...] }` (worker / EnergyPlus adapter normalized format)
  if (isPlainRecord(summaryJson)) {
    const rawList = Array.isArray(summaryJson.spaces)
      ? summaryJson.spaces
      : Array.isArray(summaryJson.zones)
        ? summaryJson.zones
        : null;

    if (rawList) {
      for (const item of rawList) {
        if (!isPlainRecord(item)) continue;
        const zNameRaw = typeof item.zoneName === "string" ? item.zoneName : typeof item.zone === "string" ? item.zone : "";
        const directSpaceId = typeof item.spaceId === "string" ? item.spaceId : undefined;
        const match =
          (zNameRaw ? zoneByUpper.get(normalizeZoneKey(zNameRaw)) : undefined) ??
          (directSpaceId && compiled.spaceToZoneName.has(directSpaceId as ElementId)
            ? { spaceId: directSpaceId as ElementId, zoneName: compiled.spaceToZoneName.get(directSpaceId as ElementId)! }
            : undefined);
        if (!match) {
          if (zNameRaw) warnings.push(`Solver returned unknown zone "${zNameRaw}" not present in compiled model.`);
          continue;
        }
        const coolingSensibleW = round2(Math.max(0, num(item.coolingSensibleW ?? item.coolingSensibleLoadW)));
        const coolingLatentW = round2(Math.max(0, num(item.coolingLatentW ?? item.coolingLatentLoadW)));
        const coolingTotalW = round2(
          Math.max(coolingSensibleW + coolingLatentW, num(item.coolingTotalW ?? item.coolingTotalLoadW, coolingSensibleW + coolingLatentW)),
        );
        const heatingTotalW = round2(Math.max(0, num(item.heatingTotalW ?? item.heatingLoadW)));
        const supplyAirflowM3PerS = round6(
          Math.max(
            0,
            item.supplyAirflowM3PerS !== undefined
              ? num(item.supplyAirflowM3PerS)
              : item.supplyAirflowCfm !== undefined
                ? convert(num(item.supplyAirflowCfm), "cfm", "m3/s")
                : 0,
          ),
        );
        const outdoorAirM3PerS = round6(
          Math.max(
            0,
            item.outdoorAirM3PerS !== undefined
              ? num(item.outdoorAirM3PerS)
              : item.outdoorAirCfm !== undefined
                ? convert(num(item.outdoorAirCfm), "cfm", "m3/s")
                : 0,
          ),
        );
        resultsBySpace.set(match.spaceId, {
          spaceId: match.spaceId,
          zoneName: match.zoneName,
          coolingSensibleW,
          coolingLatentW,
          coolingTotalW,
          heatingTotalW,
          supplyAirflowM3PerS,
          outdoorAirM3PerS,
          peakCoolingConditionId: typeof item.peakCoolingConditionId === "string" ? item.peakCoolingConditionId : defaultCoolingCond,
          peakHeatingConditionId: typeof item.peakHeatingConditionId === "string" ? item.peakHeatingConditionId : defaultHeatingCond,
          components: parseComponents(item.components),
        });
      }
    }

    // Shape B: Native EnergyPlus `eplustbl.json` (`HVACSizingSummary.ZoneSensibleCooling` / `ZoneSensibleHeating`)
    const hvacSizing = isPlainRecord(summaryJson.HVACSizingSummary) ? summaryJson.HVACSizingSummary : null;
    if (hvacSizing && resultsBySpace.size === 0) {
      const coolingRows = isPlainRecord(hvacSizing.ZoneSensibleCooling) ? hvacSizing.ZoneSensibleCooling : {};
      const heatingRows = isPlainRecord(hvacSizing.ZoneSensibleHeating) ? hvacSizing.ZoneSensibleHeating : {};
      for (const [zoneName, spaceId] of compiled.zoneNameToSpaceId.entries()) {
        const keyU = normalizeZoneKey(zoneName);
        const cool = (coolingRows[zoneName] ?? coolingRows[keyU]) as Record<string, unknown> | undefined;
        const heat = (heatingRows[zoneName] ?? heatingRows[keyU]) as Record<string, unknown> | undefined;
        if (!isPlainRecord(cool) && !isPlainRecord(heat)) continue;
        const coolingSensibleW = round2(Math.max(0, num(cool?.user_design_load_w ?? cool?.calculated_design_load_w)));
        const coolingLatentW = round2(Math.max(0, num(cool?.latent_load_w, coolingSensibleW * 0.2)));
        const coolingTotalW = round2(coolingSensibleW + coolingLatentW);
        const heatingTotalW = round2(Math.max(0, num(heat?.user_design_load_w ?? heat?.calculated_design_load_w)));
        const supplyAirflowM3PerS = round6(
          Math.max(
            0,
            num(cool?.user_design_air_flow_m3s ?? cool?.calculated_design_air_flow_m3s),
            num(heat?.user_design_air_flow_m3s ?? heat?.calculated_design_air_flow_m3s),
          ),
        );
        resultsBySpace.set(spaceId, {
          spaceId,
          zoneName,
          coolingSensibleW,
          coolingLatentW,
          coolingTotalW,
          heatingTotalW,
          supplyAirflowM3PerS,
          outdoorAirM3PerS: 0,
          peakCoolingConditionId: typeof cool?.design_day_name === "string" ? cool.design_day_name : defaultCoolingCond,
          peakHeatingConditionId: typeof heat?.design_day_name === "string" ? heat.design_day_name : defaultHeatingCond,
          components: ZERO_THERMAL_COMPONENTS,
        });
      }
    }
  }

  // Shape C: Tabular CSV fallback
  if (resultsBySpace.size === 0 && typeof tabularCsv === "string" && tabularCsv.trim().length > 0) {
    const csvMap = parseCsvRows(tabularCsv);
    for (const [zoneName, spaceId] of compiled.zoneNameToSpaceId.entries()) {
      const row = csvMap.get(normalizeZoneKey(zoneName));
      if (!row) continue;
      const coolingSensibleW = round2(Math.max(0, row.coolingSensibleW ?? 0));
      const coolingLatentW = round2(coolingSensibleW * 0.2);
      const heatingTotalW = round2(Math.max(0, row.heatingTotalW ?? 0));
      resultsBySpace.set(spaceId, {
        spaceId,
        zoneName,
        coolingSensibleW,
        coolingLatentW,
        coolingTotalW: round2(coolingSensibleW + coolingLatentW),
        heatingTotalW,
        supplyAirflowM3PerS: round6(Math.max(0, row.supplyAirflowM3PerS ?? 0)),
        outdoorAirM3PerS: 0,
        peakCoolingConditionId: defaultCoolingCond,
        peakHeatingConditionId: defaultHeatingCond,
        components: ZERO_THERMAL_COMPONENTS,
      });
    }
  }

  const spaces = [...resultsBySpace.values()].sort((a, b) => (a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0));
  return { spaces, warnings };
}

/**
 * Pluggable WASM thermal solver for "EnergyPlus version 26.x" software.
 */
export class WasmThermalSolver implements ThermalSolver {
  readonly id: string;
  readonly engine: string;
  readonly engineVersion: string;
  private readonly runtimeOrLoader: WasmEnergyPlusRuntime | WasmModuleLoader;
  private loadedRuntime: WasmEnergyPlusRuntime | null = null;

  constructor(options: WasmThermalSolverOptions) {
    this.id = options.id ?? "thermal.wasm";
    this.engine = options.engine ?? "energyplus_wasm";
    this.engineVersion = options.engineVersion ?? (typeof options.runtime === "function" ? "26.1" : (options.runtime.version ?? "26.1"));
    this.runtimeOrLoader = options.runtime;
  }

  private async resolveRuntime(): Promise<WasmEnergyPlusRuntime> {
    if (this.loadedRuntime) return this.loadedRuntime;
    const rt = typeof this.runtimeOrLoader === "function" ? await this.runtimeOrLoader() : this.runtimeOrLoader;
    this.loadedRuntime = rt;
    return rt;
  }

  async solve(request: ThermalSolveRequest): Promise<ThermalSolveResult> {
    const startMs = Date.now();
    const compiled = compileModelToEpJson(request.model, solveCompileOptions(request));
    const inputFingerprint = computeThermalInputFingerprint(request.model, compiled.watchedElementIds, {
      engine: this.engine,
      epJsonDigest: compiled.digest,
    });
    const floorAreaBySpace = new Map<ElementId, number>(compiled.boundaries.spaces.map((s) => [s.spaceId, s.floorAreaM2]));

    const validation = validateEpJsonDocument(compiled.epJson);
    if (!validation.ok) {
      const diagnostics: ThermalAnalysisDiagnostic[] = validation.errors.map((e) => ({
        code: e.code,
        severity: "error",
        message: `${e.path}: ${e.message}`,
      }));
      return {
        engine: this.engine,
        engineVersion: this.engineVersion,
        status: "failed",
        inputFingerprint,
        watchedElementIds: compiled.watchedElementIds,
        spaces: [],
        totals: sumThermalSpaceLoads([], floorAreaBySpace),
        warnings: compiled.warnings,
        diagnostics,
        durationMs: Math.max(0, Date.now() - startMs),
        error: `epJSON schema validation failed with ${validation.errors.length} error(s): ${validation.errors[0]?.message ?? "invalid document"}`,
      };
    }

    if (request.signal?.aborted) {
      return {
        engine: this.engine,
        engineVersion: this.engineVersion,
        status: "failed",
        inputFingerprint,
        watchedElementIds: compiled.watchedElementIds,
        spaces: [],
        totals: sumThermalSpaceLoads([], floorAreaBySpace),
        warnings: compiled.warnings,
        diagnostics: [{ code: "aborted", severity: "error", message: "Thermal WASM run was aborted before execution." }],
        durationMs: Math.max(0, Date.now() - startMs),
        error: "Aborted",
      };
    }

    try {
      const runtime = await this.resolveRuntime();
      const rawOutput = await runtime.run({
        epJson: compiled.epJson,
        epJsonText: compiled.jsonText,
        ...(request.epwText !== undefined ? { epwText: request.epwText } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
      });

      const diagnostics: ThermalAnalysisDiagnostic[] = [];
      if (rawOutput.errText && rawOutput.errText.trim().length > 0) {
        diagnostics.push({
          code: "energyplus_err_log",
          severity: rawOutput.exitCode === 0 ? "info" : "error",
          message: rawOutput.errText.trim().slice(0, 2000),
        });
      }

      if (rawOutput.exitCode !== 0) {
        return {
          engine: this.engine,
          engineVersion: runtime.version ?? this.engineVersion,
          status: "failed",
          inputFingerprint,
          watchedElementIds: compiled.watchedElementIds,
          spaces: [],
          totals: sumThermalSpaceLoads([], floorAreaBySpace),
          warnings: compiled.warnings,
          diagnostics,
          durationMs: Math.max(0, Date.now() - startMs),
          error: rawOutput.stderr?.trim() || `EnergyPlus WASM runtime exited with code ${rawOutput.exitCode}.`,
        };
      }

      const parsed = parseEnergyPlusSummaryOutput(compiled, rawOutput.summaryJson, rawOutput.tabularCsv);
      return {
        engine: this.engine,
        engineVersion: runtime.version ?? this.engineVersion,
        status: "succeeded",
        inputFingerprint,
        watchedElementIds: compiled.watchedElementIds,
        spaces: parsed.spaces,
        totals: sumThermalSpaceLoads(parsed.spaces, floorAreaBySpace),
        warnings: [...compiled.warnings, ...parsed.warnings],
        diagnostics,
        durationMs: Math.max(0, Date.now() - startMs),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        engine: this.engine,
        engineVersion: this.engineVersion,
        status: "failed",
        inputFingerprint,
        watchedElementIds: compiled.watchedElementIds,
        spaces: [],
        totals: sumThermalSpaceLoads([], floorAreaBySpace),
        warnings: compiled.warnings,
        diagnostics: [{ code: "wasm_runtime_error", severity: "error", message }],
        durationMs: Math.max(0, Date.now() - startMs),
        error: message,
      };
    }
  }
}
