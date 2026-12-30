// SPDX-License-Identifier: Apache-2.0

import { utf8Bytes } from "@permitzip/bim-kernel";
import {
  ExportTargetError,
  registerBuiltinExportTarget,
  type ExportTargetDef,
  type ExportTargetInput,
  type ExportTargetOutput,
} from "@permitzip/bim-kernel/formats";
import { exportLandXmlPipeNetworks, type LandXmlExportOptions } from "./landxml-networks";

/**
 * LandXML 1.2 export targets registered on `EXPORT_TARGET_POINT`
 * (permitzip/mutinybim#2523).
 *
 * Writes the saved model's grading TIN surfaces, alignments, and civil pipe
 * networks directly on the host so large exports leave as downloadable `.xml`
 * files rather than overflowing `ctx.report`, and never depend on a script's
 * partial `reads` slice.
 */

function sanitizeFileStem(raw: string): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return cleaned || "model";
}

function ensureXmlFileName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "model.xml";
  return trimmed.toLowerCase().endsWith(".xml") ? trimmed : `${trimmed}.xml`;
}

const DIAMETER_UNITS = new Set(["inch", "millimeter", "foot", "meter"]);

export function resolveLandXmlExportOptions(input: ExportTargetInput): LandXmlExportOptions {
  const opts = input.options ?? {};
  let linearUnit: "foot" | "meter" | undefined;
  if (opts.linearUnit !== undefined) {
    if (opts.linearUnit !== "foot" && opts.linearUnit !== "meter") {
      throw new ExportTargetError(`LandXML linearUnit must be "foot" or "meter", not ${JSON.stringify(opts.linearUnit)}.`);
    }
    linearUnit = opts.linearUnit;
  } else if (opts.unit !== undefined) {
    if (opts.unit === "ft") linearUnit = "foot";
    else if (opts.unit === "m") linearUnit = "meter";
    else throw new ExportTargetError(`LandXML unit must be "ft" or "m" (or set linearUnit to "foot" or "meter"), not ${JSON.stringify(opts.unit)}.`);
  }

  let diameterUnit: LandXmlExportOptions["diameterUnit"];
  if (opts.diameterUnit !== undefined) {
    if (typeof opts.diameterUnit !== "string" || !DIAMETER_UNITS.has(opts.diameterUnit)) {
      throw new ExportTargetError(`LandXML diameterUnit must be "inch", "millimeter", "foot", or "meter", not ${JSON.stringify(opts.diameterUnit)}.`);
    }
    diameterUnit = opts.diameterUnit as LandXmlExportOptions["diameterUnit"];
  }

  let includeSurfaces: boolean | undefined;
  if (opts.includeSurfaces !== undefined) {
    if (typeof opts.includeSurfaces !== "boolean") {
      throw new ExportTargetError("LandXML includeSurfaces must be true or false.");
    }
    includeSurfaces = opts.includeSurfaces;
  }

  let includeAlignments: boolean | undefined;
  if (opts.includeAlignments !== undefined) {
    if (typeof opts.includeAlignments !== "boolean") {
      throw new ExportTargetError("LandXML includeAlignments must be true or false.");
    }
    includeAlignments = opts.includeAlignments;
  }

  let networkIds: readonly string[] | undefined;
  if (opts.networkIds !== undefined) {
    if (!Array.isArray(opts.networkIds)) {
      throw new ExportTargetError("LandXML networkIds must be a list of non-empty system IDs.");
    }
    const items: readonly unknown[] = opts.networkIds;
    const cleaned: string[] = [];
    for (const item of items) {
      if (typeof item !== "string" || item.trim().length === 0) {
        throw new ExportTargetError("LandXML networkIds must be a list of non-empty system IDs.");
      }
      cleaned.push(item.trim());
    }
    networkIds = cleaned;
  }

  let projectName: string | undefined;
  if (opts.projectName !== undefined) {
    if (typeof opts.projectName !== "string") {
      throw new ExportTargetError("LandXML projectName must be a string.");
    }
    const trimmed = opts.projectName.trim();
    if (trimmed) projectName = trimmed;
  } else {
    const fallback = input.project.name.trim() || input.model.modelId.trim();
    if (fallback) projectName = fallback;
  }

  return {
    ...(linearUnit !== undefined ? { linearUnit } : {}),
    ...(diameterUnit !== undefined ? { diameterUnit } : {}),
    ...(includeSurfaces !== undefined ? { includeSurfaces } : {}),
    ...(includeAlignments !== undefined ? { includeAlignments } : {}),
    ...(networkIds !== undefined ? { networkIds } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
  };
}

function writeLandXml(input: ExportTargetInput): ExportTargetOutput {
  const exported = exportLandXmlPipeNetworks(input.model.elements, resolveLandXmlExportOptions(input));
  const fallbackStem = sanitizeFileStem(input.project.name || input.model.modelId || "model");
  const fileName = ensureXmlFileName(input.fileName?.trim() || `${fallbackStem}-landxml.xml`);
  const bytes = utf8Bytes(exported.xml);
  return {
    bytes,
    fileName,
    schema: "LandXML-1.2",
    summary: `${exported.surfaceCount} surface(s), ${exported.pipeCount} pipe(s), ${exported.structureCount} structure(s), ${exported.alignmentCount} alignment(s)`,
    warnings: exported.notes,
    counts: {
      surfaces: exported.surfaceCount,
      pipes: exported.pipeCount,
      structures: exported.structureCount,
      alignments: exported.alignmentCount,
      networks: exported.networkCount,
    },
  };
}

/** Add-on export target contributed to `EXPORT_TARGET_POINT` by `CIVIL_PACK`. */
export const CIVIL_LANDXML_EXPORT_TARGET: ExportTargetDef = {
  id: "civil.landxml",
  label: "LandXML 1.2 (surfaces, alignments, and pipe networks)",
  extension: ".xml",
  mediaType: "application/xml",
  scopes: ["model"],
  write: writeLandXml,
};

/** Built-in `"landxml"` export target registered on `EXPORT_TARGET_POINT`. */
export const LANDXML_EXPORT_TARGET: ExportTargetDef = {
  id: "landxml",
  label: "LandXML 1.2 (surfaces, alignments, and pipe networks)",
  extension: ".xml",
  mediaType: "application/xml",
  scopes: ["model"],
  write: writeLandXml,
};

/** Idempotently register the built-in `"landxml"` writer on `EXPORT_TARGET_POINT`. */
export function registerLandXmlExportTarget(): void {
  registerBuiltinExportTarget(LANDXML_EXPORT_TARGET);
}

registerLandXmlExportTarget();
