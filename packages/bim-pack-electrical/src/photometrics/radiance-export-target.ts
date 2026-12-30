// SPDX-License-Identifier: Apache-2.0

import { utf8Bytes } from "@permitzip/bim-kernel";
import {
  ExportTargetError,
  registerBuiltinExportTarget,
  type ExportTargetDef,
  type ExportTargetInput,
  type ExportTargetOutput,
} from "@permitzip/bim-kernel/formats";
import { storedZip, type ZipEntry } from "@permitzip/bim-kernel/stored-zip";
import type { DaylightSkyModel } from "./daylight";
import { exportRadianceScene, type RadianceExportOptions } from "./radiance-export";

/**
 * LBNL Radiance scene ZIP export targets registered on `EXPORT_TARGET_POINT`
 * (permitzip/mutinybim#2523).
 *
 * Packages `sky.rad`, `materials.rad`, `geometry.rad`, `luminaires.rad`,
 * `sensors.pts`, `commands.txt`, and `ies/<profile>.ies` into a single
 * deterministic ZIP archive (using `@permitzip/bim-kernel/stored-zip`, safe in
 * both Node and browser) whose paths match the `oconv`, `rtrace`, and
 * `ies2rad` commands verbatim.
 */

const SKY_MODELS = new Set<DaylightSkyModel>(["cie_overcast", "cie_clear", "cie_intermediate"]);

function sanitizeFileStem(raw: string): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return cleaned || "model";
}

function ensureZipFileName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "model-radiance.zip";
  return trimmed.toLowerCase().endsWith(".zip") ? trimmed : `${trimmed}.zip`;
}

export function resolveRadianceExportOptions(input: ExportTargetInput): RadianceExportOptions {
  const opts = input.options ?? {};

  let skyModel: DaylightSkyModel | undefined;
  if (opts.skyModel !== undefined) {
    if (typeof opts.skyModel !== "string" || !SKY_MODELS.has(opts.skyModel as DaylightSkyModel)) {
      throw new ExportTargetError(
        `Radiance skyModel must be "cie_overcast", "cie_clear", or "cie_intermediate", not ${JSON.stringify(opts.skyModel)}.`,
      );
    }
    skyModel = opts.skyModel as DaylightSkyModel;
  }

  let sunAzimuthDeg: number | undefined;
  if (opts.sunAzimuthDeg !== undefined) {
    if (typeof opts.sunAzimuthDeg !== "number" || !Number.isFinite(opts.sunAzimuthDeg)) {
      throw new ExportTargetError("Radiance sunAzimuthDeg must be a finite number of degrees.");
    }
    sunAzimuthDeg = opts.sunAzimuthDeg;
  }

  let sunElevationDeg: number | undefined;
  if (opts.sunElevationDeg !== undefined) {
    if (typeof opts.sunElevationDeg !== "number" || !Number.isFinite(opts.sunElevationDeg)) {
      throw new ExportTargetError("Radiance sunElevationDeg must be a finite number of degrees.");
    }
    sunElevationDeg = opts.sunElevationDeg;
  }

  let includeLuminaires: boolean | undefined;
  if (opts.includeLuminaires !== undefined) {
    if (typeof opts.includeLuminaires !== "boolean") {
      throw new ExportTargetError("Radiance includeLuminaires must be true or false.");
    }
    includeLuminaires = opts.includeLuminaires;
  }

  let gridSpacingFt: number | undefined;
  if (opts.gridSpacingFt !== undefined) {
    if (typeof opts.gridSpacingFt !== "number" || !Number.isFinite(opts.gridSpacingFt) || opts.gridSpacingFt <= 0) {
      throw new ExportTargetError("Radiance gridSpacingFt must be a positive finite number of feet.");
    }
    gridSpacingFt = opts.gridSpacingFt;
  }

  let workplaneHeightIn: number | undefined;
  if (opts.workplaneHeightIn !== undefined) {
    if (typeof opts.workplaneHeightIn !== "number" || !Number.isFinite(opts.workplaneHeightIn) || opts.workplaneHeightIn < 0) {
      throw new ExportTargetError("Radiance workplaneHeightIn must be a non-negative finite number of inches.");
    }
    workplaneHeightIn = opts.workplaneHeightIn;
  }

  return {
    ...(skyModel !== undefined ? { skyModel } : {}),
    ...(sunAzimuthDeg !== undefined ? { sunAzimuthDeg } : {}),
    ...(sunElevationDeg !== undefined ? { sunElevationDeg } : {}),
    ...(includeLuminaires !== undefined ? { includeLuminaires } : {}),
    ...(gridSpacingFt !== undefined ? { gridSpacingFt } : {}),
    ...(workplaneHeightIn !== undefined ? { workplaneHeightIn } : {}),
  };
}

function writeRadiance(input: ExportTargetInput): ExportTargetOutput {
  const exported = exportRadianceScene(input.model, resolveRadianceExportOptions(input));
  const fallbackStem = sanitizeFileStem(input.project.name || input.model.modelId || "model");
  const fileName = ensureZipFileName(input.fileName?.trim() || `${fallbackStem}-radiance.zip`);

  const entries: ZipEntry[] = [
    { name: "sky.rad", data: utf8Bytes(exported.skyRad) },
    { name: "materials.rad", data: utf8Bytes(exported.materialsRad) },
    { name: "geometry.rad", data: utf8Bytes(exported.geometryRad) },
    { name: "luminaires.rad", data: utf8Bytes(exported.luminairesRad) },
    { name: "sensors.pts", data: utf8Bytes(exported.sensorGridPts) },
    { name: "commands.txt", data: utf8Bytes(exported.commands.join("\n") + "\n") },
  ];
  const sortedIesNames = Object.keys(exported.iesFiles).sort((a, b) => a.localeCompare(b));
  for (const name of sortedIesNames) {
    const content = exported.iesFiles[name];
    if (content !== undefined) {
      entries.push({ name: `ies/${name}`, data: utf8Bytes(content) });
    }
  }

  const bytes = storedZip(entries);
  const s = exported.summary;
  return {
    bytes,
    fileName,
    summary: `${s.wallCount} wall(s), ${s.openingCount} opening(s), ${s.luminaireCount} luminaire(s), ${s.sensorCount} sensor(s), ${s.iesFileCount} IES file(s)`,
    warnings: [],
    notes: exported.commands,
    counts: {
      materials: s.materialCount,
      walls: s.wallCount,
      openings: s.openingCount,
      slabs: s.slabCount,
      luminaires: s.luminaireCount,
      iesFiles: s.iesFileCount,
      sensors: s.sensorCount,
    },
  };
}

/** Add-on export target contributed to `EXPORT_TARGET_POINT` by `ELECTRICAL_PACK`. */
export const ELECTRICAL_RADIANCE_EXPORT_TARGET: ExportTargetDef = {
  id: "electrical.radiance",
  label: "LBNL Radiance scene archive (ZIP)",
  extension: ".zip",
  mediaType: "application/zip",
  scopes: ["model"],
  write: writeRadiance,
};

/** Built-in `"radiance"` export target registered on `EXPORT_TARGET_POINT`. */
export const RADIANCE_EXPORT_TARGET: ExportTargetDef = {
  id: "radiance",
  label: "LBNL Radiance scene archive (ZIP)",
  extension: ".zip",
  mediaType: "application/zip",
  scopes: ["model"],
  write: writeRadiance,
};

/** Idempotently register the built-in `"radiance"` writer on `EXPORT_TARGET_POINT`. */
export function registerRadianceExportTarget(): void {
  registerBuiltinExportTarget(RADIANCE_EXPORT_TARGET);
}

registerRadianceExportTarget();
