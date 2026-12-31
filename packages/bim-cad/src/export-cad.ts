import { ACadVersion } from "@node-projects/acad-ts";
import { organizationOf, withDrawingCapitals, buildSheetSceneFor, buildViewScene, paperToModel, projectModelForAudience, sheetExportFileStem, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import {
  ExportTargetError,
  registerBuiltinExportTarget,
  type ExportApproximation,
  type ExportDetail,
  type ExportScope,
  type ExportSkippedKind,
  type ExportTargetDef,
  type ExportTargetInput,
  type ExportTargetOutput,
  type ExportTargetReportOutput,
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

function unembeddedImageSkipped(images: number): readonly ExportSkippedKind[] {
  return images === 0
    ? []
    : [{
        kind: "drawing_underlay",
        label: "Image or linked PDF",
        count: images,
        reason: "Pictures and linked PDFs are not embedded inside standalone DWG/DXF files; attach them in your CAD program or export a CAD ZIP.",
      }];
}

interface PreparedCadExport {
  readonly drawing: CadDrawing;
  readonly fileName: string;
  readonly cadVersion: CadDwgVersion;
  readonly unit: ExportUnit;
  readonly layerNames: readonly string[];
  readonly report: ExportTargetReportOutput;
}

function prepareCadTarget(format: "dwg" | "dxf", input: ExportTargetInput, files?: CadReference[], reportOnly = false): PreparedCadExport {
  return withDrawingCapitals(organizationOf(input.model).printCapitals, () => prepareCadInScope(format, input, files, reportOnly));
}

function writeCadTarget(format: "dwg" | "dxf", input: ExportTargetInput, files?: CadReference[]): CadTargetOutput {
  const prepared = prepareCadTarget(format, input, files, false);
  const bytes = format === "dwg" ? writeDwgBytes(prepared.drawing.doc) : writeDxfBytes(prepared.drawing.doc);
  return {
    bytes,
    fileName: prepared.fileName,
    ...prepared.report,
    cadVersion: prepared.cadVersion,
    unit: prepared.unit,
    layerNames: prepared.layerNames,
  };
}

function prepareCadInScope(format: "dwg" | "dxf", input: ExportTargetInput, files?: CadReference[], reportOnly = false): PreparedCadExport {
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
  let skipped: readonly ExportSkippedKind[] = [];
  let approximated: readonly ExportApproximation[] = [];
  let notes: readonly string[] = [];

  if (input.scope.kind === "view") {
    const viewEl = input.model.elements[input.scope.viewId];
    if (!viewEl || viewEl.kind !== "view" || viewEl.deleted) {
      throw new ExportTargetError(`View "${input.scope.viewId}" was not found in the model. Nothing was written.`);
    }
    const view = writeView(input.model, input.scope.viewId, opts.unit, drawing, references);
    counts = { ...view.counts };
    warnings = references?.warnings ?? imageWarnings(view.images);
    skipped = references ? [] : unembeddedImageSkipped(view.images);
    notes = [`2D projected view linework in ${opts.unit} at full model scale; parametric BIM records and 3D solids are not included.`];
    summary = `${label} view export (${opts.unit}): ${drawnSummary(view.counts)}`;
  } else if (input.scope.kind === "sheet") {
    const sheet = input.model.elements[input.scope.sheetId];
    if (sheet?.kind !== "sheet" || sheet.deleted) {
      throw new ExportTargetError(`Sheet "${input.scope.sheetId}" was not found in the model. Nothing was written.`);
    }
    const scene = buildSheetSceneFor(input.model, input.scope.sheetId, { projectName: input.project.name, traceSources: true });
    // An AC1015 DWG keeps its viewports in a table acad-ts doesn't write, so they open switched off and blank.
    const viewportsEnabled = format !== "dwg" || opts.version !== "AC1015";
    const written = writeSheet(input.model, sheet, scene, opts.unit, drawing, { viewports: viewportsEnabled, references });
    counts = { ...written.counts };
    warnings = [...written.warnings, ...(references?.warnings ?? imageWarnings(scene.images?.length ?? 0))];
    skipped = references ? [] : unembeddedImageSkipped(scene.images?.length ?? 0);
    if (!viewportsEnabled) {
      approximated = [{
        elementId: sheet.id,
        entity: "LAYOUT",
        kind: "flattened_viewports",
        why: `${sheet.id}: AC1015 DWG cannot save sheet viewports, so its views are drawn in paper space at printed size instead of model space.`,
      }];
    }
    notes = [`CAD sheet layout in ${opts.unit} with paper-space title block and model-space viewports; parametric BIM records and 3D solids are not included.`];
    summary = `${label} sheet export (${opts.unit}): ${drawnSummary(written.counts)}${written.counts.viewports === 0 ? "" : ` in ${plural(written.counts.viewports, "viewport")}`}`;
  } else {
    const stats = writeModel(input.model, input.scope, opts, drawing, reportOnly);
    warnings = stats.warnings;
    counts = { entities: stats.faces + stats.edges, objects: stats.objects, faces: stats.faces, edges: stats.edges };
    skipped = stats.skipped;
    approximated = stats.approximated;
    notes = opts.mode === "2d"
      ? [`2D plan projection in ${opts.unit}: 3D geometry is flattened to XY edges at Z = 0; materials, fills, and non-geometric records are not included.`]
      : [`3D CAD mesh faces and edges in ${opts.unit} on per-kind layers; materials, textures, views, sheets, and non-geometric records are not included.`];
    summary = `${label} ${opts.mode.toUpperCase()} export (${opts.unit}): ${plural(stats.objects, "object")}, ${(stats.faces + stats.edges).toLocaleString("en-US")} entities`;
  }

  if (files && references) {
    if (references.files.some(file => "data" in file)) doc.updateImageReactors();
    files.push(...references.files);
  }
  const { layerNames } = drawing;

  return {
    drawing,
    fileName: references ? references.stem + ext : fileName,
    cadVersion: opts.version,
    unit: opts.unit,
    layerNames,
    report: {
      summary,
      warnings,
      counts: { ...counts, layers: layerNames.length },
      skipped,
      schema: `${format.toUpperCase()} ${opts.version}`,
      notes,
      approximated,
    },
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
  report: (input) => prepareCadTarget("dwg", input, undefined, true).report,
};

export const DXF_EXPORT_TARGET: ExportTargetDef<CadTargetOutput> = {
  id: "dxf",
  label: "DXF",
  extension: ".dxf",
  mediaType: "image/vnd.dxf",
  scopes: ["model", "level", "elements", "view", "sheet"],
  write: (input) => writeCadTarget("dxf", input),
  report: (input) => prepareCadTarget("dxf", input, undefined, true).report,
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
