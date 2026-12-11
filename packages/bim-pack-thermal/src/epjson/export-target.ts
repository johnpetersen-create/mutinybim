// SPDX-License-Identifier: Apache-2.0

import { asElementId, utf8Bytes } from "@permitzip/bim-kernel";
import {
  registerBuiltinExportTarget,
  type ExportTargetDef,
  type ExportTargetInput,
  type ExportTargetOutput,
} from "@permitzip/bim-kernel/formats";
import { compileModelToEpJson, type BuildingTerrain, type EpJsonCompileOptions } from "./compiler";

/**
 * Built-in `"epjson"` export target registered on `EXPORT_TARGET_POINT`
 * (permitzip/mutinybim#852).
 *
 * Complements `THERMAL_EPJSON_EXPORT_TARGET` (`"thermal.epjson"`, contributed
 * by `THERMAL_PACK`) so scripts (`thermal.exportEpJson` / `documents.exportModel`
 * with `format: "epjson"`) and host exporters can emit deterministic EnergyPlus
 * 26.1 epJSON files on any model whenever `@permitzip/bim-pack-thermal` loads.
 */

const VALID_TERRAINS: ReadonlySet<string> = new Set(["Country", "Suburbs", "City", "Ocean", "Urban"]);

function sanitizeFileStem(raw: string): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return cleaned || "model";
}

function resolveEpJsonCompileOptions(input: ExportTargetInput): EpJsonCompileOptions {
  const opts = input.options ?? {};
  const terrainRaw = typeof opts.terrain === "string" ? opts.terrain : undefined;
  const terrain = terrainRaw && VALID_TERRAINS.has(terrainRaw) ? (terrainRaw as BuildingTerrain) : undefined;
  const version = typeof opts.version === "string" && opts.version.trim().length > 0 ? opts.version.trim() : undefined;
  const timestepsPerHour =
    typeof opts.timestepsPerHour === "number" && Number.isFinite(opts.timestepsPerHour) && opts.timestepsPerHour > 0
      ? Math.round(opts.timestepsPerHour)
      : undefined;
  const runWeatherFilePeriod = typeof opts.runWeatherFilePeriod === "boolean" ? opts.runWeatherFilePeriod : undefined;
  const coolingSetpointC =
    typeof opts.coolingSetpointC === "number" && Number.isFinite(opts.coolingSetpointC) ? opts.coolingSetpointC : undefined;
  const heatingSetpointC =
    typeof opts.heatingSetpointC === "number" && Number.isFinite(opts.heatingSetpointC) ? opts.heatingSetpointC : undefined;
  const levelId =
    input.scope.kind === "level"
      ? input.scope.levelId
      : typeof opts.levelId === "string" && opts.levelId.trim().length > 0
        ? asElementId(opts.levelId.trim())
        : undefined;

  return {
    ...(version !== undefined ? { version } : {}),
    ...(terrain !== undefined ? { terrain } : {}),
    ...(timestepsPerHour !== undefined ? { timestepsPerHour } : {}),
    ...(runWeatherFilePeriod !== undefined ? { runWeatherFilePeriod } : {}),
    ...(levelId !== undefined ? { levelId } : {}),
    ...(coolingSetpointC !== undefined ? { coolingSetpointC } : {}),
    ...(heatingSetpointC !== undefined ? { heatingSetpointC } : {}),
  };
}

export const EPJSON_EXPORT_TARGET: ExportTargetDef = {
  id: "epjson",
  label: 'epJSON 26.1 ("EnergyPlus version 26.x" software)',
  extension: ".epjson",
  mediaType: "application/json",
  scopes: ["model", "level"],
  write(input: ExportTargetInput): ExportTargetOutput {
    const compiled = compileModelToEpJson(input.model, resolveEpJsonCompileOptions(input));
    const fallbackStem = sanitizeFileStem(input.project.name || input.model.modelId || "model");
    const rawName = input.fileName?.trim() || `${fallbackStem}.epjson`;
    const fileName = rawName.toLowerCase().endsWith(".epjson") ? rawName : `${rawName}.epjson`;
    const bytes = utf8Bytes(compiled.jsonText);
    const { zones, surfaces, fenestrations, designDays } = compiled.counts;
    return {
      bytes,
      fileName,
      summary: `${zones} zone(s), ${surfaces} surface(s), ${fenestrations} fenestration(s), ${designDays} design day(s)`,
      warnings: compiled.warnings,
      counts: {
        zones: compiled.counts.zones,
        surfaces: compiled.counts.surfaces,
        fenestrations: compiled.counts.fenestrations,
        shadings: compiled.counts.shadings,
        designDays: compiled.counts.designDays,
        constructions: compiled.counts.constructions,
      },
    };
  },
};

/** Idempotently register the built-in `"epjson"` writer on `EXPORT_TARGET_POINT`. */
export function registerEpJsonExportTarget(): void {
  registerBuiltinExportTarget(EPJSON_EXPORT_TARGET);
}

registerEpJsonExportTarget();
