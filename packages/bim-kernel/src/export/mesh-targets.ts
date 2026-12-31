import { firstCoarseFloat32Coordinate, GLB_COORDINATES, OBJ_COORDINATES, scaledMetresPerMm, STL_COORDINATES } from "./mesh-coordinates";
import type { MeshArtifactManifest } from "./mesh-manifest";
import { extractExportScene, type CollectedExportMeshScene, type ExportDetail, type ExportMeshOptions, type ExportMeshScene, type ExportUnit } from "./mesh-scene";
import { writeGlb, writeObj, writeStl } from "./mesh-writers";
import { USDZ_COORDINATES, USDZ_TRIAL_BYTES, usdzScale, writeUsdz, type UsdzScaleDenominator } from "./mesh-usdz";
import { isLiveElement } from "../store";
import { ExportTargetError, registerBuiltinExportTarget, type ExportApproximation, type ExportScope, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput, type ExportTargetReportOutput } from "./target-point";
import type { ModelState } from "../types";

/**
 * Built-in 3D mesh export targets registered on `EXPORT_TARGET_POINT`:
 * - `glb` (`.glb`, `model/gltf-binary`) — glTF 2.0 binary with PBR materials and vertex normals
 * - `obj` (`.obj`, `model/obj`) — Wavefront OBJ with named object groups and vertex normals
 * - `stl` (`.stl`, `model/stl`) — Binary STL with outward facet normals
 * - `usdz` (`.usdz`, `model/vnd.usdz+zip`) — static centered, grounded PBR mesh
 *
 * Every writer supports `"model"`, `"level"`, and `"elements"` scopes (including
 * direct `part_type` ids) and produces deterministic bytes for identical inputs.
 */

export interface MeshTargetOutput extends ExportTargetOutput {
  readonly scene: ExportMeshScene;
  readonly meshManifest: MeshArtifactManifest;
}

function manifestFor(scene: CollectedExportMeshScene, coordinates: Pick<MeshArtifactManifest, "unit" | "upAxis">): MeshArtifactManifest {
  return { version: 1, ...coordinates, handedness: "right", ...scene.facts };
}

const VALID_DETAILS = new Set<ExportDetail>(["fine", "medium", "coarse"]);
const VALID_UNITS = new Set<ExportUnit>(["m", "mm", "in", "ft"]);

function parseMeshOptions(raw: Readonly<Record<string, unknown>> | undefined): ExportMeshOptions & { unit?: ExportUnit; upAxis?: "y" | "z" } {
  if (!raw) return {};
  const detail = typeof raw.detail === "string" && VALID_DETAILS.has(raw.detail as ExportDetail) ? (raw.detail as ExportDetail) : undefined;
  const centerAtOrigin = typeof raw.centerAtOrigin === "boolean" ? raw.centerAtOrigin : undefined;
  const creaseAngleDeg = typeof raw.creaseAngleDeg === "number" && Number.isFinite(raw.creaseAngleDeg) ? raw.creaseAngleDeg : undefined;
  const shift = raw.originShiftMm;
  const originShiftMm = Array.isArray(shift) && shift.length === 3 && shift.every(Number.isFinite)
    ? [shift[0], shift[1], shift[2]] as const : undefined;
  const threshold = raw.autoRebaseThresholdMm;
  const unit = typeof raw.unit === "string" && VALID_UNITS.has(raw.unit as ExportUnit) ? (raw.unit as ExportUnit) : undefined;
  const upAxis = raw.upAxis === "y" || raw.upAxis === "z" ? raw.upAxis : undefined;
  return {
    ...(detail !== undefined ? { detail } : {}),
    ...(originShiftMm ? { originShiftMm } : {}),
    ...(typeof threshold === "number" && Number.isFinite(threshold) && threshold > 0 ? { autoRebaseThresholdMm: threshold } : {}),
    ...(centerAtOrigin !== undefined ? { centerAtOrigin } : {}),
    ...(creaseAngleDeg !== undefined ? { creaseAngleDeg } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(upAxis !== undefined ? { upAxis } : {}),
  };
}

function defaultFileName(input: ExportTargetInput, extension: string, scene: ExportMeshScene): string {
  if (input.fileName?.trim()) {
    const trimmed = input.fileName.trim();
    return trimmed.toLowerCase().endsWith(extension) ? trimmed : `${trimmed}${extension}`;
  }
  const sanitize = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "export";
  if (input.scope.kind === "elements" && scene.nodes.length === 1 && scene.nodes[0]) {
    return `${sanitize(scene.nodes[0].name)}${extension}`;
  }
  if (input.scope.kind === "level") {
    const level = input.model.elements[input.scope.levelId];
    const levelName = level?.kind === "level" ? level.name : input.scope.levelId;
    return `${sanitize(input.project.number ?? input.project.name)}-${sanitize(levelName)}${extension}`;
  }
  return `${sanitize(input.project.number ?? input.project.name)}${extension}`;
}

function summaryFor(formatLabel: string, scene: ExportMeshScene): string {
  const objects = `${scene.nodes.length} object${scene.nodes.length === 1 ? "" : "s"}`;
  const tris = `${scene.triangleCount.toLocaleString("en-US")} triangle${scene.triangleCount === 1 ? "" : "s"}`;
  const mats = scene.materials.length > 0 ? `, ${scene.materials.length} material${scene.materials.length === 1 ? "" : "s"}` : "";
  const centered = scene.centered ? ", centered at origin" : "";
  const skippedParts: string[] = [];
  if (scene.skipped.planned > 0) skippedParts.push(`${scene.skipped.planned} planned`);
  if (scene.skipped.noGeometry > 0) skippedParts.push(`${scene.skipped.noGeometry} no geometry`);
  if (scene.skipped.noProvider > 0) skippedParts.push(`${scene.skipped.noProvider} no provider`);
  const skippedNote = skippedParts.length > 0 ? `; skipped ${skippedParts.join(", ")}` : "";
  const warnNote = scene.warnings.length > 0 ? `; ${scene.warnings.length} note${scene.warnings.length === 1 ? "" : "s"}` : "";
  return `${formatLabel}: ${objects}, ${tris}${mats}${centered}${skippedNote}${warnNote}`;
}

function countsFor(scene: ExportMeshScene): Readonly<Record<string, number>> {
  return {
    objects: scene.nodes.length,
    triangles: scene.triangleCount,
    vertices: scene.vertexCount,
    materials: scene.materials.length,
    ...(scene.skipped.planned > 0 ? { skipped_planned: scene.skipped.planned } : {}),
    ...(scene.skipped.noGeometry > 0 ? { skipped_no_geometry: scene.skipped.noGeometry } : {}),
    ...(scene.skipped.noProvider > 0 ? { skipped_no_provider: scene.skipped.noProvider } : {}),
  };
}

function approximationsFor(scene: CollectedExportMeshScene, entity: string): readonly ExportApproximation[] {
  return scene.approximated.map((a) => ({ elementId: a.elementId, entity, kind: a.kind, why: a.why }));
}

/** Check against the full proposed revision, never a script's limited slice.
 * Keep partial selections: the manifest names exclusions alongside the geometry. */
function checkMeshSelection({ model, scope }: Pick<ExportTargetInput, "model" | "scope">): void {
  if (scope.kind === "elements" && !scope.ids.some((id) => isLiveElement(model.elements[id]))) {
    throw new ExportTargetError("None of the selected elements were found. Check the element IDs, part marks or type names. Nothing was written.");
  }
}

function prepareGlb(input: ExportTargetInput): {
  readonly scene: CollectedExportMeshScene;
  readonly meshManifest: MeshArtifactManifest;
  readonly report: ExportTargetReportOutput;
} {
  const opts = parseMeshOptions(input.options);
  const scene = extractExportScene(input.model, input.scope, { ...opts, separatePartMaterials: true, float32Unit: GLB_COORDINATES.unit });
  return {
    scene,
    meshManifest: manifestFor(scene, GLB_COORDINATES),
    report: {
      summary: summaryFor("glTF Binary (GLB)", scene),
      warnings: scene.warnings,
      counts: countsFor(scene),
      skipped: scene.skippedKinds,
      schema: "glTF 2.0",
      notes: [
        "Mesh geometry and material appearance only; non-geometric records, property sets, views, and sheets are not included.",
        "Coordinates are written in metres, Y-up, right-handed.",
      ],
      approximated: approximationsFor(scene, "MeshNode"),
    },
  };
}

export const GLB_EXPORT_TARGET: ExportTargetDef<MeshTargetOutput> = {
  id: "glb",
  label: "glTF Binary (GLB)",
  extension: ".glb",
  mediaType: "model/gltf-binary",
  scopes: ["model", "level", "elements"],
  checkSelection: checkMeshSelection,
  write: (input) => {
    const { scene, meshManifest, report } = prepareGlb(input);
    const bytes = writeGlb(scene);
    return {
      bytes,
      fileName: defaultFileName(input, ".glb", scene),
      ...report,
      meshManifest,
      scene,
    };
  },
  report: (input) => prepareGlb(input).report,
};

function prepareObj(input: ExportTargetInput): {
  readonly scene: CollectedExportMeshScene;
  readonly coordinates: Pick<MeshArtifactManifest, "unit" | "upAxis">;
  readonly meshManifest: MeshArtifactManifest;
  readonly report: ExportTargetReportOutput;
} {
  const opts = parseMeshOptions(input.options);
  const scene = extractExportScene(input.model, input.scope, { ...opts, doublePrecision: true });
  const coordinates = { unit: opts.unit ?? OBJ_COORDINATES.unit, upAxis: opts.upAxis ?? OBJ_COORDINATES.upAxis };
  return {
    scene,
    coordinates,
    meshManifest: manifestFor(scene, coordinates),
    report: {
      summary: summaryFor("Wavefront OBJ", scene),
      warnings: scene.warnings,
      counts: countsFor(scene),
      skipped: scene.skippedKinds,
      schema: "Wavefront OBJ",
      notes: [
        "Mesh geometry and object groups only; material files, property sets, views, and sheets are not included.",
        `Coordinates are written in ${coordinates.unit}, ${coordinates.upAxis.toUpperCase()}-up, right-handed.`,
      ],
      approximated: approximationsFor(scene, "Object"),
    },
  };
}

export const OBJ_EXPORT_TARGET: ExportTargetDef<MeshTargetOutput> = {
  id: "obj",
  label: "Wavefront OBJ",
  extension: ".obj",
  mediaType: "model/obj",
  scopes: ["model", "level", "elements"],
  checkSelection: checkMeshSelection,
  write: (input) => {
    const { scene, coordinates, meshManifest, report } = prepareObj(input);
    const bytes = writeObj(scene, coordinates);
    return {
      bytes,
      fileName: defaultFileName(input, ".obj", scene),
      ...report,
      meshManifest,
      scene,
    };
  },
  report: (input) => prepareObj(input).report,
};

function prepareStl(input: ExportTargetInput): {
  readonly scene: CollectedExportMeshScene;
  readonly coordinates: Pick<MeshArtifactManifest, "unit" | "upAxis">;
  readonly meshManifest: MeshArtifactManifest;
  readonly report: ExportTargetReportOutput;
} {
  const opts = parseMeshOptions(input.options);
  const scene = extractExportScene(input.model, input.scope, { ...opts, float32Unit: opts.unit ?? STL_COORDINATES.unit });
  const coordinates = { ...STL_COORDINATES, unit: opts.unit ?? STL_COORDINATES.unit };
  return {
    scene,
    coordinates,
    meshManifest: manifestFor(scene, coordinates),
    report: {
      summary: summaryFor("Binary STL", scene),
      warnings: scene.warnings,
      counts: countsFor(scene),
      skipped: scene.skippedKinds,
      schema: "Binary STL",
      notes: [
        "Single triangle mesh only; materials, colors, per-object names, and non-geometric records are not included.",
        `Coordinates are written in ${coordinates.unit}, Z-up, right-handed.`,
      ],
      approximated: approximationsFor(scene, "Solid"),
    },
  };
}

export const STL_EXPORT_TARGET: ExportTargetDef<MeshTargetOutput> = {
  id: "stl",
  label: "Binary STL",
  extension: ".stl",
  mediaType: "model/stl",
  scopes: ["model", "level", "elements"],
  checkSelection: checkMeshSelection,
  write: (input) => {
    const { scene, coordinates, meshManifest, report } = prepareStl(input);
    const bytes = writeStl(scene, { unit: coordinates.unit });
    return {
      bytes,
      fileName: defaultFileName(input, ".stl", scene),
      ...report,
      meshManifest,
      scene,
    };
  },
  report: (input) => prepareStl(input).report,
};

/** USDZ is always grounded in metres, at full size unless an explicit table
 * scale is requested. Rebase in float64 before the writer's float32 points. */
function usdzScene(model: ModelState, scope: ExportScope, detail?: ExportDetail, creaseAngleDeg?: number): CollectedExportMeshScene {
  return extractExportScene(model, scope, { centerAtOrigin: true, doublePrecision: true, separatePartMaterials: true,
    ...(detail !== undefined ? { detail } : {}), ...(creaseAngleDeg !== undefined ? { creaseAngleDeg } : {}) });
}

function prepareUsdz(input: ExportTargetInput): {
  readonly bytes: Uint8Array;
  readonly scene: CollectedExportMeshScene;
  readonly meshManifest: MeshArtifactManifest;
  readonly report: ExportTargetReportOutput;
} {
  const raw = input.options;
  if (raw?.centerAtOrigin === false || raw?.originShiftMm !== undefined ||
      (raw?.unit !== undefined && raw.unit !== "m") || (raw?.upAxis !== undefined && raw.upAxis !== "y")) {
    throw new ExportTargetError("USDZ always uses metres, Y-up, centered and grounded. Nothing was written.");
  }
  const opts = parseMeshOptions(raw);
  let scale: UsdzScaleDenominator;
  try {
    scale = usdzScale(raw?.scaleDenominator);
  } catch (err) {
    throw new ExportTargetError(err instanceof Error ? err.message : String(err));
  }
  const scene = usdzScene(input.model, input.scope, opts.detail, opts.creaseAngleDeg);
  let bytes: Uint8Array;
  try {
    bytes = writeUsdz(scene, scale);
  } catch (err) {
    throw new ExportTargetError(err instanceof Error ? err.message : String(err));
  }
  // The writer casts *scaled metres*, not source millimetres, to float32.
  // A ULP greater than one source mm can collapse a real one-mm edge.
  const metresPerSourceMm = scaledMetresPerMm(scale);
  const firstCoarseMetres = firstCoarseFloat32Coordinate(metresPerSourceMm);
  const coarsePoints = scene.boundsMm && [...scene.boundsMm.min, ...scene.boundsMm.max]
    .some(n => Math.abs(Math.fround(n * metresPerSourceMm)) >= firstCoarseMetres);
  const warnings = [
    ...scene.warnings,
    "Static geometry and material appearance only; animations, external display assets, textures and full BIM model records are not included. Object and material display labels may include marks, type, system or material names, and element IDs. The file name can include project or object names. Not for measuring or setting out: phone tracking drifts. A shared file cannot be recalled.",
    ...(coarsePoints ? ["Scaled USD float32 points may lose source millimetre precision; thin edges can collapse. Use a smaller extent or a different scale and check the result."] : []),
    ...(scene.materials.some(m => m.alphaMode === "BLEND") ? ["Translucency is represented by material opacity, not physical glass refraction."] : []),
    ...(bytes.byteLength > USDZ_TRIAL_BYTES ? ["This file exceeds the size of the initial approximately 2.7 MB phone trial. Device capacity is not established; use a smaller selection if it cannot open. No geometry was silently thinned."] : []),
  ];
  return {
    bytes,
    scene,
    meshManifest: { ...manifestFor(scene, USDZ_COORDINATES), scaleDenominator: scale },
    report: {
      summary: `${summaryFor("USDZ (static AR model)", scene)}, ${scale === 1 ? "full size" : `1:${scale} scale`}, ${bytes.byteLength.toLocaleString("en-US")} bytes`,
      warnings,
      counts: countsFor(scene),
      skipped: scene.skippedKinds,
      schema: "USDZ",
      notes: [
        "Static centered, grounded mesh geometry and material appearance in metres (Y-up); animations, external display assets, textures, and non-geometric records are not included.",
      ],
      approximated: approximationsFor(scene, "UsdGeomMesh"),
    },
  };
}

export const USDZ_EXPORT_TARGET: ExportTargetDef<MeshTargetOutput> = {
  id: "usdz",
  label: "USDZ (static AR model)",
  extension: ".usdz",
  mediaType: "model/vnd.usdz+zip",
  scopes: ["model", "level", "elements"],
  checkSelection: checkMeshSelection,
  write: (input) => {
    const { bytes, scene, meshManifest, report } = prepareUsdz(input);
    return {
      bytes,
      fileName: defaultFileName(input, ".usdz", scene),
      ...report,
      meshManifest,
      scene,
    };
  },
  report: (input) => prepareUsdz(input).report,
};

/** Direct native USDZ helper; no browser or external exporter dependency. */
export function exportUsdz(
  model: ModelState,
  scope: ExportScope = { kind: "model" },
  options: { readonly detail?: ExportDetail; readonly creaseAngleDeg?: number; readonly scaleDenominator?: UsdzScaleDenominator } = {},
): { readonly bytes: Uint8Array; readonly scene: ExportMeshScene } {
  const scene = usdzScene(model, scope, options.detail, options.creaseAngleDeg);
  return { bytes: writeUsdz(scene, usdzScale(options.scaleDenominator)), scene };
}

/** Direct helper: export `scope` from `model` as a glTF 2.0 Binary (`.glb`) buffer. */
export function exportGlb(model: ModelState, scope: ExportScope = { kind: "model" }, options: ExportMeshOptions = {}): { readonly bytes: Uint8Array; readonly scene: ExportMeshScene } {
  const scene = extractExportScene(model, scope, { ...options, separatePartMaterials: true, float32Unit: GLB_COORDINATES.unit });
  return { bytes: writeGlb(scene), scene };
}

/** Direct helper: export `scope` from `model` as Wavefront OBJ (`.obj`) bytes. */
export function exportObj(
  model: ModelState,
  scope: ExportScope = { kind: "model" },
  options: ExportMeshOptions & { readonly unit?: ExportUnit; readonly upAxis?: "y" | "z" } = {},
): { readonly bytes: Uint8Array; readonly scene: ExportMeshScene } {
  const scene = extractExportScene(model, scope, { ...options, doublePrecision: true });
  return {
    bytes: writeObj(scene, {
      ...(options.unit !== undefined ? { unit: options.unit } : {}),
      ...(options.upAxis !== undefined ? { upAxis: options.upAxis } : {}),
    }),
    scene,
  };
}

/** Direct helper: export `scope` from `model` as Binary STL (`.stl`) bytes. */
export function exportStl(
  model: ModelState,
  scope: ExportScope = { kind: "model" },
  options: ExportMeshOptions & { readonly unit?: ExportUnit } = {},
): { readonly bytes: Uint8Array; readonly scene: ExportMeshScene } {
  const scene = extractExportScene(model, scope, { ...options, float32Unit: options.unit ?? STL_COORDINATES.unit });
  return {
    bytes: writeStl(scene, {
      ...(options.unit !== undefined ? { unit: options.unit } : {}),
    }),
    scene,
  };
}

registerBuiltinExportTarget(GLB_EXPORT_TARGET);
registerBuiltinExportTarget(OBJ_EXPORT_TARGET);
registerBuiltinExportTarget(STL_EXPORT_TARGET);
registerBuiltinExportTarget(USDZ_EXPORT_TARGET);
