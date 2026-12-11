// SPDX-License-Identifier: Apache-2.0

import { asElementId, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  HttpThermalSolver,
  buildThermalLoadWritebackCommands,
  compileModelToEpJson,
  registerEpJsonExportTarget,
  type EpJsonCompileOptions,
} from "@permitzip/bim-pack-thermal";
import type { ScriptAnalysisRequest } from "@permitzip/bim-script";
import type { ScriptAnalysisResult, ScriptAnalysisRunner } from "../host";

/**
 * Extensible host-side execution layer for `ctx.analyze` / `thermal.runEnergyPlus`
 * requests (permitzip/mutinybim#852).
 *
 * Hosts compose one or more `AnalysisEngineHandler` plugins (starting with the
 * built-in `"energyplus_native"` handler) via `createAnalysisRunner(handlers)`
 * and attach the resulting `ScriptAnalysisRunner` to `ScriptToolHost.runAnalyses`.
 */

registerEpJsonExportTarget();

export const ENERGYPLUS_NATIVE_ENGINE = "energyplus_native";

export interface AnalysisEngineContext {
  readonly extra: unknown;
  readonly projectId: string;
  readonly modelId?: string;
  readonly model: ModelState;
  readonly request: ScriptAnalysisRequest;
  /** True during dry-run / preview mode; handlers never mutate the model during preview. */
  readonly dryRun: boolean;
}

export interface AnalysisEngineHandler {
  /** Engine identifier matched against `ScriptAnalysisRequest.engine` (e.g. `"energyplus_native"`). */
  readonly engine: string;
  /** Execute one analysis request against `ctx.model` and return a structured result. */
  execute(ctx: AnalysisEngineContext): Promise<ScriptAnalysisResult>;
}

export type AnalysisWritebackExecutor = (args: {
  readonly extra: unknown;
  readonly projectId: string;
  readonly modelId?: string;
  readonly model: ModelState;
  readonly request: ScriptAnalysisRequest;
  readonly commands: readonly Command[];
}) => Promise<{ readonly writtenBackCount: number; readonly writtenBackRevision?: number }>;

export interface ResolvedThermalWorkerConfig {
  readonly workerUrl?: string;
  readonly workerApiKey?: string;
}

export interface EnergyPlusAnalysisHandlerConfig {
  /** Base URL of the EnergyPlus 26.1 HTTP thermal worker (`POST /v1/run`). */
  readonly workerUrl?: string;
  /** Optional CNSA 2.0 Bearer API key sent via `Authorization: Bearer <key>`. */
  readonly workerApiKey?: string;
  /** Optional dynamic resolver invoked per run (e.g. reading `process.env` or rotating secrets). */
  readonly resolveWorker?: () => ResolvedThermalWorkerConfig;
  /** Custom Fetch implementation (e.g. TLS 1.3 `createThermalWorkerFetch()` or test mock). */
  readonly fetchImpl?: typeof fetch;
  /** Default worker HTTP timeout in milliseconds (default `120_000`). */
  readonly timeoutMs?: number;
  /**
   * Optional writeback executor invoked only when `!dryRun && request.writeback === true`.
   * When omitted, verified `writebackCommands` are returned on `ScriptAnalysisResult`
   * so the MCP tool layer can gate and commit them via `host.approvals` + `host.edit`.
   */
  readonly writebackExecutor?: AnalysisWritebackExecutor;
}

/**
 * Resolve thermal worker URL and Bearer API key from standard environment variables
 * (`MUTINYBIM_THERMAL_WORKER_URL` / `THERMAL_WORKER_URL`,
 * `MUTINYBIM_THERMAL_WORKER_API_KEY` / `THERMAL_WORKER_API_KEY`).
 */
export function resolveThermalWorkerEnv(
  env: Readonly<Record<string, string | undefined>> = typeof process !== "undefined" ? process.env : {},
): ResolvedThermalWorkerConfig {
  const workerUrl = (env.MUTINYBIM_THERMAL_WORKER_URL ?? env.THERMAL_WORKER_URL ?? "").trim();
  const workerApiKey = (env.MUTINYBIM_THERMAL_WORKER_API_KEY ?? env.THERMAL_WORKER_API_KEY ?? "").trim();
  return {
    ...(workerUrl ? { workerUrl } : {}),
    ...(workerApiKey ? { workerApiKey } : {}),
  };
}

function readFiniteNumber(obj: Readonly<Record<string, unknown>> | undefined, key: string): number | undefined {
  if (!obj) return undefined;
  const v = obj[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function readNonEmptyString(obj: Readonly<Record<string, unknown>> | undefined, key: string): string | undefined {
  if (!obj) return undefined;
  const v = obj[key];
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readRunPeriod(
  obj: Readonly<Record<string, unknown>> | undefined,
): { readonly beginMonth: number; readonly beginDay: number; readonly endMonth: number; readonly endDay: number } | undefined {
  if (!obj) return undefined;
  const raw = obj.runPeriod;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.beginMonth === "number" &&
    typeof rec.beginDay === "number" &&
    typeof rec.endMonth === "number" &&
    typeof rec.endDay === "number" &&
    Number.isInteger(rec.beginMonth) &&
    Number.isInteger(rec.beginDay) &&
    Number.isInteger(rec.endMonth) &&
    Number.isInteger(rec.endDay)
  ) {
    return {
      beginMonth: rec.beginMonth,
      beginDay: rec.beginDay,
      endMonth: rec.endMonth,
      endDay: rec.endDay,
    };
  }
  return undefined;
}

/**
 * Built-in `"energyplus_native"` analysis handler:
 * compiles the model via `compileModelToEpJson`, dispatches to the configured
 * EnergyPlus 26.1 thermal worker (`POST /v1/run` with Bearer auth when set),
 * builds deterministic per-space load writeback commands tagged with
 * `energyplus_native`, and fails closed when no worker is configured.
 */
export function createEnergyPlusAnalysisHandler(config: EnergyPlusAnalysisHandlerConfig = {}): AnalysisEngineHandler {
  return {
    engine: ENERGYPLUS_NATIVE_ENGINE,
    async execute(ctx: AnalysisEngineContext): Promise<ScriptAnalysisResult> {
      const { request, model, dryRun } = ctx;
      const dynamic = config.resolveWorker?.();
      const workerUrl = (dynamic?.workerUrl ?? config.workerUrl ?? "").trim();
      const workerApiKey = (dynamic?.workerApiKey ?? config.workerApiKey ?? "").trim();

      if (!workerUrl) {
        return {
          engine: ENERGYPLUS_NATIVE_ENGINE,
          ...(request.label ? { label: request.label } : {}),
          status: "failed",
          error:
            "No EnergyPlus thermal worker is configured (set MUTINYBIM_THERMAL_WORKER_URL and optional MUTINYBIM_THERMAL_WORKER_API_KEY). Refusing to fabricate simulation results.",
        };
      }

      const opts = request.options;
      const weatherId = readNonEmptyString(opts, "weatherId");
      const epwText = typeof opts?.epwText === "string" ? opts.epwText : undefined;
      const runPeriod = readRunPeriod(opts);
      const designDayOnly = typeof opts?.designDayOnly === "boolean" ? opts.designDayOnly : runPeriod === undefined && !weatherId && epwText === undefined;
      const levelIdRaw = readNonEmptyString(opts, "levelId");
      const indoorCoolingTempC = readFiniteNumber(opts, "indoorCoolingTempC");
      const indoorHeatingTempC = readFiniteNumber(opts, "indoorHeatingTempC");
      const indoorRelativeHumidity = readFiniteNumber(opts, "indoorRelativeHumidity");
      const supplyAirDeltaTC = readFiniteNumber(opts, "supplyAirDeltaTC");
      const infiltrationAch = readFiniteNumber(opts, "infiltrationAch");
      const timeoutMs = readFiniteNumber(opts, "timeoutMs") ?? config.timeoutMs;

      const compileOptions: EpJsonCompileOptions = {
        ...(levelIdRaw ? { levelId: asElementId(levelIdRaw) } : {}),
        ...(designDayOnly === false ? { runWeatherFilePeriod: true } : {}),
        ...(indoorCoolingTempC !== undefined ? { coolingSetpointC: indoorCoolingTempC } : {}),
        ...(indoorHeatingTempC !== undefined ? { heatingSetpointC: indoorHeatingTempC } : {}),
      };

      const compiled = compileModelToEpJson(model, compileOptions);

      const solver = new HttpThermalSolver({
        endpoint: workerUrl,
        id: "thermal.energyplus_native",
        engine: ENERGYPLUS_NATIVE_ENGINE,
        ...(workerApiKey ? { apiKey: workerApiKey } : {}),
        ...(weatherId ? { headers: { "x-weather-id": weatherId } } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(config.fetchImpl ? { fetchFn: config.fetchImpl } : {}),
      });

      const solved = await solver.solve({
        model,
        compileOptions,
        ...(epwText !== undefined ? { epwText } : {}),
        ...(indoorCoolingTempC !== undefined ? { indoorCoolingTempC } : {}),
        ...(indoorHeatingTempC !== undefined ? { indoorHeatingTempC } : {}),
        ...(indoorRelativeHumidity !== undefined ? { indoorRelativeHumidity } : {}),
        ...(supplyAirDeltaTC !== undefined ? { supplyAirDeltaTC } : {}),
        ...(infiltrationAch !== undefined ? { infiltrationAch } : {}),
      });

      if (solved.status !== "succeeded") {
        return {
          engine: ENERGYPLUS_NATIVE_ENGINE,
          ...(request.label ? { label: request.label } : {}),
          status: "failed",
          summary: {
            calculationMethod: ENERGYPLUS_NATIVE_ENGINE,
            engine: solved.engine,
            engineVersion: solved.engineVersion,
            inputFingerprint: solved.inputFingerprint,
            epJsonDigest: compiled.digest,
            buildingNorthAxisDeg: compiled.buildingNorthAxisDeg,
            counts: compiled.counts,
            durationMs: solved.durationMs,
            diagnostics: solved.diagnostics,
          },
          ...(solved.warnings.length > 0 ? { warnings: solved.warnings } : {}),
          error: solved.error ?? "EnergyPlus thermal worker run failed.",
        };
      }

      const writebackCommands = buildThermalLoadWritebackCommands(model, solved);
      const wantsWriteback = request.writeback === true;

      const summary: Record<string, unknown> = {
        calculationMethod: ENERGYPLUS_NATIVE_ENGINE,
        engine: solved.engine,
        engineVersion: solved.engineVersion,
        inputFingerprint: solved.inputFingerprint,
        epJsonDigest: compiled.digest,
        buildingNorthAxisDeg: compiled.buildingNorthAxisDeg,
        solarDistribution: compiled.solarDistribution,
        counts: compiled.counts,
        durationMs: solved.durationMs,
        designDayOnly,
        ...(weatherId ? { weatherId } : {}),
        ...(runPeriod ? { runPeriod } : {}),
        totals: solved.totals,
        spaces: solved.spaces.map((s) => ({
          spaceId: s.spaceId,
          zoneName: s.zoneName,
          calculationMethod: ENERGYPLUS_NATIVE_ENGINE,
          coolingSensibleW: s.coolingSensibleW,
          coolingLatentW: s.coolingLatentW,
          coolingTotalW: s.coolingTotalW,
          heatingTotalW: s.heatingTotalW,
          supplyAirflowM3PerS: s.supplyAirflowM3PerS,
          outdoorAirM3PerS: s.outdoorAirM3PerS,
          peakCoolingConditionId: s.peakCoolingConditionId,
          peakHeatingConditionId: s.peakHeatingConditionId,
        })),
        writebackRequested: wantsWriteback,
        proposedWritebackCommandCount: writebackCommands.length,
      };

      if (!dryRun && wantsWriteback) {
        if (config.writebackExecutor && writebackCommands.length > 0) {
          const applied = await config.writebackExecutor({
            extra: ctx.extra,
            projectId: ctx.projectId,
            ...(ctx.modelId !== undefined ? { modelId: ctx.modelId } : {}),
            model,
            request,
            commands: writebackCommands,
          });
          return {
            engine: ENERGYPLUS_NATIVE_ENGINE,
            ...(request.label ? { label: request.label } : {}),
            status: "completed",
            summary,
            writebackCommands,
            writtenBackCount: applied.writtenBackCount,
            ...(applied.writtenBackRevision !== undefined ? { writtenBackRevision: applied.writtenBackRevision } : {}),
            ...(solved.warnings.length > 0 ? { warnings: solved.warnings } : {}),
          };
        }
        return {
          engine: ENERGYPLUS_NATIVE_ENGINE,
          ...(request.label ? { label: request.label } : {}),
          status: "completed",
          summary,
          writebackCommands,
          ...(solved.warnings.length > 0 ? { warnings: solved.warnings } : {}),
        };
      }

      return {
        engine: ENERGYPLUS_NATIVE_ENGINE,
        ...(request.label ? { label: request.label } : {}),
        status: "completed",
        summary,
        ...(solved.warnings.length > 0 ? { warnings: solved.warnings } : {}),
      };
    },
  };
}

/** Register the built-in `"energyplus_native"` thermal handler into a mutable engine handler registry. */
export function registerDefaultThermalAnalysisHandler(
  registry: Map<string, AnalysisEngineHandler>,
  config: EnergyPlusAnalysisHandlerConfig = {},
): Map<string, AnalysisEngineHandler> {
  const handler = createEnergyPlusAnalysisHandler(config);
  registry.set(handler.engine.toLowerCase(), handler);
  return registry;
}

/**
 * Create an engine-agnostic `ScriptAnalysisRunner` backed by a registry of
 * `AnalysisEngineHandler` implementations. Unregistered engines and handler
 * exceptions fail cleanly per-request without fabricating results.
 */
export function createAnalysisRunner(
  handlers: readonly AnalysisEngineHandler[] | ReadonlyMap<string, AnalysisEngineHandler>,
): ScriptAnalysisRunner {
  const byEngine = new Map<string, AnalysisEngineHandler>();
  if (handlers instanceof Map) {
    for (const [key, handler] of handlers.entries()) {
      const normalized = String(key).trim().toLowerCase();
      if (normalized) byEngine.set(normalized, handler);
    }
  } else {
    for (const handler of handlers as readonly AnalysisEngineHandler[]) {
      const normalized = handler.engine.trim().toLowerCase();
      if (normalized) byEngine.set(normalized, handler);
    }
  }
  const registeredEngines = [...byEngine.values()].map((h) => h.engine);

  return async ({ extra, projectId, modelId, model, requests, dryRun }): Promise<readonly ScriptAnalysisResult[]> => {
    const results: ScriptAnalysisResult[] = [];
    for (const request of requests) {
      const key = request.engine.trim().toLowerCase();
      const handler = byEngine.get(key);
      if (!handler) {
        results.push({
          engine: request.engine,
          ...(request.label ? { label: request.label } : {}),
          status: "failed",
          error: `No analysis engine handler registered for "${request.engine}". Registered engines: ${registeredEngines.join(", ") || "none"}.`,
        });
        continue;
      }
      try {
        const res = await handler.execute({
          extra,
          projectId,
          ...(modelId !== undefined ? { modelId } : {}),
          model,
          request,
          dryRun,
        });
        results.push(res);
      } catch (err) {
        results.push({
          engine: request.engine,
          ...(request.label ? { label: request.label } : {}),
          status: "failed",
          error: `Analysis engine "${request.engine}" threw an error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    return results;
  };
}

/** Convenience factory creating a `ScriptAnalysisRunner` with the default `"energyplus_native"` handler registered. */
export function createDefaultThermalAnalysisRunner(config: EnergyPlusAnalysisHandlerConfig = {}): ScriptAnalysisRunner {
  const registry = new Map<string, AnalysisEngineHandler>();
  registerDefaultThermalAnalysisHandler(registry, config);
  return createAnalysisRunner(registry);
}
