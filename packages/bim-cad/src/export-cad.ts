import { ACadVersion } from "@node-projects/acad-ts";
import { organizationOf, withDrawingCapitals, buildSheetSceneFor, buildViewScene, paperToModel, projectModelForAudience, sheetExportFileStem, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import {
  registerBuiltinExportTarget,
  type ExportDetail,
  type ExportScope,
  type ExportTargetDef,
  type ExportTargetInput,
  type ExportTargetOutput,
  type ExportUnit,
} from "@permitzip/bim-kernel/formats";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { CadReferences, type CadReference } from "./cad-references";
import { CadDrawing, UNIT_SCALE_FROM_MM } from "./cad-drawing";
import { writeModel } from "./cad-model";
import { noCounts, SceneWriter, type CadCounts } from "./cad-scene";
import { writeSheet } from "./cad-sheet";
import { writeDwgBytes, writeDxfBytes } from "./dxf-file";

export type CadDwgVersion = "AC1015" | "AC1018" | "AC1024" | "AC1032";

export interface ExportCadOptions {
  /** Linear drawing unit (`"in"` | `"ft"` | `"mm"` | `"m"`). Default: `"in"` (imperial CAD standard). */
  readonly unit?: ExportUnit;
  /** File version for DWG/DXF output (default `"AC1018"` R2004). */
  readonly version?: CadDwgVersion;
  /** Geometry detail for 3D model/level/elements exports (default `"medium"`). */
  readonly detail?: ExportDetail;
  /** Center horizontal bounds at `(0, 0)` with base at `z = 0` for 3D exports. */
  readonly centerAtOrigin?: boolean;
  /** Export mode for model/level/elements scopes: `"3d"` (3D faces + edges, default) or `"2d"` (flat XY projection). */
  readonly mode?: "3d" | "2d";
}

export interface CadTargetOutput extends ExportTargetOutput {
  readonly cadVersion: CadDwgVersion;
  readonly unit: ExportUnit;
  readonly layerNames: readonly string[];
}

const VERSION_MAP: Readonly<Record<CadDwgVersion, ACadVersion>> = {
  AC1015: ACadVersion.AC1015,
  AC1018: ACadVersion.AC1018,
  AC1024: ACadVersion.AC1024,
  AC1032: ACadVersion.AC1032,
};

const VALID_UNITS = new Set<ExportUnit>(["mm", "m", "in", "ft"]);
const VALID_VERSIONS = new Set<CadDwgVersion>(["AC1015", "AC1018", "AC1024", "AC1032"]);
const VALID_DETAILS = new Set<ExportDetail>(["fine", "medium", "coarse"]);

function parseCadOptions(raw: Readonly<Record<string, unknown>> | undefined): Required<Pick<ExportCadOptions, "unit" | "version" | "detail" | "mode">> & { readonly centerAtOrigin?: boolean } {
  const unit: ExportUnit = typeof raw?.unit === "string" && VALID_UNITS.has(raw.unit as ExportUnit) ? (raw.unit as ExportUnit) : "in";
  const version: CadDwgVersion = typeof raw?.version === "string" && VALID_VERSIONS.has(raw.version as CadDwgVersion) ? (raw.version as CadDwgVersion) : "AC1018";
  const detail: ExportDetail = typeof raw?.detail === "string" && VALID_DETAILS.has(raw.detail as ExportDetail) ? (raw.detail as ExportDetail) : "medium";
  const mode: "3d" | "2d" = raw?.mode === "2d" ? "2d" : "3d";
  const centerAtOrigin = typeof raw?.centerAtOrigin === "boolean" ? raw.centerAtOrigin : undefined;
  return { unit, version, detail, mode, ...(centerAtOrigin !== undefined ? { centerAtOrigin } : {}) };
}

/** A view on its own as model space at full size, with text, dashes and dimensions sized to print at the view's scale. */
function writeView(model: ModelState, viewId: string, unit: ExportUnit, drawing: CadDrawing, references?: CadReferences): { readonly counts: CadCounts; readonly images: number } {
  const { scene, frame } = buildViewScene(model, viewId, [], { traceSources: true });
  const unitsPerMm = UNIT_SCALE_FROM_MM[unit];
  const mapPt = (p: Vec2): Vec2 => {
    const q = paperToModel(frame, p);
    return { x: q.x * unitsPerMm, y: q.y * unitsPerMm };
  };
  const counts = noCounts();
  references?.place(scene.images ?? [], { space: drawing.doc.modelSpace, mapPt });
  new SceneWriter(model, drawing, scene.clipRegions ?? {}, counts, scene.fonts).write(scene.primitives, scene.textBlocks ?? [], {
    space: drawing.doc.modelSpace,
    mapPt,
    unitsPerMm,
    paperUnitsPerMm: unitsPerMm,
    dashUnitsPerMm: unitsPerMm,
    scale: frame.scale,
    unclaimed: "view",
  });
  if (drawing.doc.header) drawing.doc.header.lineTypeScale = frame.scale;
  const { x, y } = frame.modelCenter;
  // paperToModel undoes the plan's turn. Frame the drawing in those same axes.
  const size = frame.windowSize ?? frame.size;
  const reach = { x: (size.x / 2) * frame.scale, y: (size.y / 2) * frame.scale };
  drawing.frameModel({ min: { x: (x - reach.x) * unitsPerMm, y: (y - reach.y) * unitsPerMm }, max: { x: (x + reach.x) * unitsPerMm, y: (y + reach.y) * unitsPerMm } });
  return { counts, images: scene.images?.length ?? 0 };
}

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

function drawnSummary({ entities, lines, fills, masks, texts, notes, dimensions }: CadCounts): string {
  return `${plural(entities, "object")} (${plural(lines, "line")}, ${plural(fills + masks, "fill")}, ${plural(texts + notes, "text")}, ${plural(dimensions, "dimension")})`;
}

/** Pictures aren't in the file: a CAD drawing only links to them. */
function imageWarnings(images: number): string[] {
  return images === 0 ? [] : [`${images === 1 ? "1 picture or linked PDF is" : `${images} pictures and linked PDFs are`} not in the file. Attach ${images === 1 ? "it" : "them"} in your CAD program.`];
}

function defaultCadFileName(input: ExportTargetInput, ext: ".dwg" | ".dxf"): string {
  if (input.fileName?.trim()) {
    const trimmed = input.fileName.trim();
    return trimmed.toLowerCase().endsWith(ext) ? trimmed : `${trimmed}${ext}`;
  }
  const clean = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "export";
  const base = clean(input.project.number ?? input.project.name);
  if (input.scope.kind === "level") {
    const lv = input.model.elements[input.scope.levelId];
    return `${base}-${clean(lv?.kind === "level" ? lv.name : input.scope.levelId)}${ext}`;
  }
  if (input.scope.kind === "view") {
    const v = input.model.elements[input.scope.viewId];
    return `${base}-${clean(v?.kind === "view" ? v.name : input.scope.viewId)}${ext}`;
  }
  if (input.scope.kind === "sheet") {
    const s = input.model.elements[input.scope.sheetId];
    return `${base}-${s?.kind === "sheet" ? sheetExportFileStem(s, input.model, clean) : clean(input.scope.sheetId)}${ext}`;
  }
  if (input.scope.kind === "elements") {
    return `${base}-${input.scope.ids.length}-elements${ext}`;
  }
  return `${base}${ext}`;
}

function writeCadTarget(format: "dwg" | "dxf", input: ExportTargetInput, files?: CadReference[]): CadTargetOutput {
  return withDrawingCapitals(organizationOf(input.model).printCapitals, () => writeCadInScope(format, input, files));
}

function writeCadInScope(format: "dwg" | "dxf", input: ExportTargetInput, files?: CadReference[]): CadTargetOutput {
  const opts = parseCadOptions(input.options);
  const ext = format === "dwg" ? ".dwg" : ".dxf";
  const label = format === "dwg" ? `DWG (${opts.version})` : `DXF (${opts.version})`;
  const seed = `${input.model.modelId}:${input.model.revision}:${format}:${JSON.stringify(input.scope)}:${input.timeStamp}`;
  const drawing = new CadDrawing({ format, version: VERSION_MAP[opts.version], unit: opts.unit, timeStamp: input.timeStamp, seed, trueColor: opts.version !== "AC1015" });
  const { doc } = drawing;
  const fileName = defaultCadFileName(input, ext);
  const references = files ? new CadReferences(drawing, opts.version === "AC1024" || opts.version === "AC1032", fileName) : undefined;

  let summary = "";
  let warnings: readonly string[] = [];
  let counts: Readonly<Record<string, number>> = {};

  if (input.scope.kind === "view") {
    const view = writeView(input.model, input.scope.viewId, opts.unit, drawing, references);
    counts = { ...view.counts };
    warnings = references?.warnings ?? imageWarnings(view.images);
    summary = `${label} view export (${opts.unit}): ${drawnSummary(view.counts)}`;
  } else if (input.scope.kind === "sheet") {
    const scene = buildSheetSceneFor(input.model, input.scope.sheetId, { projectName: input.project.name, traceSources: true });
    const sheet = input.model.elements[input.scope.sheetId];
    if (sheet?.kind !== "sheet") throw new Error(`Sheet ${input.scope.sheetId} does not exist`);
    // An AC1015 DWG keeps its viewports in a table acad-ts doesn't write, so they open switched off and blank.
    const written = writeSheet(input.model, sheet, scene, opts.unit, drawing, { viewports: format !== "dwg" || opts.version !== "AC1015", references });
    counts = { ...written.counts };
    warnings = [...written.warnings, ...(references?.warnings ?? imageWarnings(scene.images?.length ?? 0))];
    summary = `${label} sheet export (${opts.unit}): ${drawnSummary(written.counts)}${written.counts.viewports === 0 ? "" : ` in ${plural(written.counts.viewports, "viewport")}`}`;
  } else {
    const stats = writeModel(input.model, input.scope, opts, drawing);
    warnings = stats.warnings;
    counts = { entities: stats.faces + stats.edges, objects: stats.objects, faces: stats.faces, edges: stats.edges };
    summary = `${label} ${opts.mode.toUpperCase()} export (${opts.unit}): ${plural(stats.objects, "object")}, ${(stats.faces + stats.edges).toLocaleString("en-US")} entities`;
  }

  if (files && references) {
    if (references.files.some(file => "data" in file)) doc.updateImageReactors();
    files.push(...references.files);
  }
  const bytes = format === "dwg" ? writeDwgBytes(doc) : writeDxfBytes(doc);
  const { layerNames } = drawing;

  return {
    bytes,
    fileName: references ? references.stem + ext : fileName,
    summary,
    warnings,
    counts: { ...counts, layers: layerNames.length },
    cadVersion: opts.version,
    unit: opts.unit,
    layerNames,
  };
}

/** Write one projected drawing and the companions a host must store beside it. */
export function exportCadWithReferences(
  format: "dwg" | "dxf",
  input: ExportTargetInput & { readonly scope: Extract<ExportScope, { kind: "sheet" | "view" }> },
): CadTargetOutput & { readonly references: readonly CadReference[] } {
  const references: CadReference[] = [];
  const options = { ...input.options, version: input.options?.version ?? "AC1032" };
  const model = projectModelForAudience(input.model);
  return withModelStatePacks(model, () => ({ ...writeCadTarget(format, { ...input, model, options }, references), references }));
}

export const DWG_EXPORT_TARGET: ExportTargetDef<CadTargetOutput> = {
  id: "dwg",
  label: "DWG",
  extension: ".dwg",
  mediaType: "image/vnd.dwg",
  scopes: ["model", "level", "elements", "view", "sheet"],
  write: (input) => writeCadTarget("dwg", input),
};

export const DXF_EXPORT_TARGET: ExportTargetDef<CadTargetOutput> = {
  id: "dxf",
  label: "DXF",
  extension: ".dxf",
  mediaType: "image/vnd.dxf",
  scopes: ["model", "level", "elements", "view", "sheet"],
  write: (input) => writeCadTarget("dxf", input),
};

/** Direct helper: export any scope (model, level, elements, view, or sheet) as a binary `.dwg` buffer. */
export function exportDwg(model: ModelState, scope: ExportScope = { kind: "model" }, options: ExportCadOptions = {}, timeStamp = "2026-01-01T00:00:00.000Z"): CadTargetOutput {
  return writeCadTarget("dwg", {
    model,
    project: { id: model.modelId || "model", name: model.modelId || "Building Model" },
    timeStamp,
    scope,
    options: options as Readonly<Record<string, unknown>>,
  });
}

/** Direct helper: export any scope (model, level, elements, view, or sheet) as an ASCII `.dxf` buffer. */
export function exportDxf(model: ModelState, scope: ExportScope = { kind: "model" }, options: ExportCadOptions = {}, timeStamp = "2026-01-01T00:00:00.000Z"): CadTargetOutput {
  return writeCadTarget("dxf", {
    model,
    project: { id: model.modelId || "model", name: model.modelId || "Building Model" },
    timeStamp,
    scope,
    options: options as Readonly<Record<string, unknown>>,
  });
}

registerBuiltinExportTarget(DWG_EXPORT_TARGET);
registerBuiltinExportTarget(DXF_EXPORT_TARGET);
