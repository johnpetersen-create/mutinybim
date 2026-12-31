// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  elementsOfKind,
  formScheduleKinds,
  isReadonlyArray,
  LAYOUT_POINT_NAME_KEY,
  layoutCoordinateText,
  layoutPointNameValueRefusal,
  layoutPointProblems,
  PAPER_SIZES,
  sheetDrawingArea,
  viewCropAndWindow,
  type Discipline,
  type FormScheduleDefinition,
  type FormTemplate,
  type LayoutPointDuplicate,
  type LayoutPointsFormOptions,
  type LayoutPointsViewHints,
  type ModelState,
  type TitleBlockType,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { describeLayoutBasis, layoutBasisOf, layoutPointToSite, readLayoutPoints, type LayoutPoint } from "@permitzip/bim-kernel/formats";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { ScriptLayoutPoint } from "./output";
import { onCompleteWorking, onWorking } from "./working";

/**
 * Layout points for field layout crews: named points (grid intersections, wall
 * corners, wall sleeves, floor sleeves, column centres, part insertion points,
 * ceiling anchor drill points) with their site coordinates in the model's saved
 * survey system, ready for `documents.exportModel(ctx, { format: "layout-points-csv" | "layout-points-dxf" | "layout-points-landxml" | "layout-points-geojson" | "layout-points-gsi", points })`
 * or a live field sheet via `documents.layoutPointsSheet`.
 * Any other reader can hand the same `{ name, code, local }` rows to the export.
 */

/**
 * What to take from the level: every grid intersection, both ends of named
 * walls, every wall sleeve (plain wall opening), every floor sleeve or slab
 * opening (`"floor_sleeve"`), column centres at base elevation (`"column_center"`
 * or `{ columns: ids }`), the insertion point of named parts, or the ceiling
 * anchor drill points of run supports (`"anchors"` or `{ anchors: ids }`).
 */
export type LayoutPointInclude =
  | "grid_intersections"
  | "sleeves"
  | "floor_sleeve"
  | "column_center"
  | "anchors"
  | { readonly walls: readonly string[]; readonly at?: "corners" }
  | { readonly columns: readonly string[] }
  | { readonly parts: readonly string[] }
  | { readonly anchors: readonly string[] };

export interface LayoutPointsSpec {
  /** Level id or name. */
  readonly level: string;
  readonly include: readonly LayoutPointInclude[];
  /** Optional plan area filter (model measures); keeps only points inside `[min, max]`. */
  readonly bounds?: {
    readonly min: { readonly x: Measure; readonly y: Measure };
    readonly max: { readonly x: Measure; readonly y: Measure };
  };
}

export interface LayoutPointsSheetSpec {
  /** Level id or name. */
  readonly level: string;
  /** Which points to mark on the plan and list in the coordinate table (default `["grid_intersections", "sleeves"]`). */
  readonly include?: readonly LayoutPointInclude[];
  /** Sheet number (for example `"G-946"` or `"L1-PTS"`). */
  readonly number: string;
  /** Sheet title (defaults to `"LAYOUT POINTS — <LEVEL>"`). */
  readonly name?: string;
  /** Sheet discipline (default `"general"`). */
  readonly discipline?: Discipline;
  /** Sheet browser group (default `"General"`). */
  readonly group?: string;
  /** Paper / title block (default `"arch_d_mutinybim"`). */
  readonly titleBlock?: TitleBlockType;
  /** Explicit plan scale denominator (for example `96` for 1/8" = 1'-0"); omitted auto-fits the plan zone. */
  readonly scale?: number;
  /** Explicit plan crop window in model coordinates; omitted frames the selected layout points with margin. */
  readonly crop?: {
    readonly min: { readonly x: Measure; readonly y: Measure };
    readonly max: { readonly x: Measure; readonly y: Measure };
  };
  /** Optional explicit element ids for deterministic scripts. */
  readonly sheetId?: string;
  readonly planViewId?: string;
  readonly scheduleViewId?: string;
}

export interface LayoutPointsSheetResult {
  readonly sheetId: string;
  readonly planViewId: string;
  readonly scheduleViewId: string;
  readonly pointCount: number;
  readonly basis: string;
  readonly unit: "m" | "ft" | "ftUS";
  readonly revision: number;
  readonly skipped: readonly string[];
}

const LAYOUT_POINTS_OPTIONS = knownOptionKeys<LayoutPointsSpec>({ level: true, include: true, bounds: true });
const WALL_OPTIONS = knownOptionKeys<Extract<LayoutPointInclude, { readonly walls: readonly string[] }>>({ walls: true, at: true });
const LAYOUT_SHEET_OPTIONS = knownOptionKeys<LayoutPointsSheetSpec>({
  level: true,
  include: true,
  number: true,
  name: true,
  discipline: true,
  group: true,
  titleBlock: true,
  scale: true,
  crop: true,
  sheetId: true,
  planViewId: true,
  scheduleViewId: true,
});

/** One point: `local` in model millimetres, `site` in the saved CRS unit (null when the model has no survey basis). */
export interface LayoutPointRow {
  readonly name: string;
  readonly code: string;
  readonly local: { readonly x: number; readonly y: number; readonly z: number };
  readonly site: { readonly northing: number; readonly easting: number; readonly elevation: number } | null;
  /** Optional anchor type recorded on a support (`code: "anchor"`), omitted when unstated. */
  readonly anchorType?: string;
  /** Optional stated embedment depth recorded on a support (`code: "anchor"`), mm, omitted when unstated. */
  readonly embedmentMm?: number;
  /** Optional stated embedment depth as a length Measure, omitted when unstated. */
  readonly embedment?: Measure;
}

export interface LayoutPointSet {
  readonly points: readonly LayoutPointRow[];
  /** The saved survey basis in words, or null when there is none (`basisProblem` says what to set). */
  readonly basis: string | null;
  readonly unit: "m" | "ft" | "ftUS" | null;
  readonly basisProblem?: string;
  /** What was asked for and could not be taken. */
  readonly skipped: readonly string[];
  /** Present only when two or more points share the same name (for example duplicate stored `layout.point_name` values). */
  readonly duplicates?: readonly LayoutPointDuplicate[];
}

const r4 = (v: number) => Number(layoutCoordinateText(v));

interface ParsedInclude {
  readonly gridIntersections: boolean;
  readonly sleeves: boolean;
  readonly floorSleeves: boolean;
  readonly columnCenters: true | readonly string[] | undefined;
  readonly wallCorners: readonly string[];
  readonly parts: readonly string[];
  readonly anchors: true | readonly string[] | undefined;
}

function parseInclude(include: readonly LayoutPointInclude[], caller: string): ParsedInclude {
  if (!isReadonlyArray(include) || include.length === 0) {
    throw new ScriptRunError(
      `${caller} needs include: ["grid_intersections", "sleeves", "floor_sleeve", "column_center", "anchors", { walls: [ids] }, { columns: [ids] }, { parts: [ids] }, { anchors: [support ids] }].`,
    );
  }
  let gridIntersections = false;
  let sleeves = false;
  let floorSleeves = false;
  let allColumns = false;
  let allAnchors = false;
  const wallCorners: string[] = [];
  const columnIds: string[] = [];
  const parts: string[] = [];
  const anchorSupports: string[] = [];
  const ids = (v: unknown): v is readonly string[] => isReadonlyArray(v) && v.length > 0 && v.every(id => typeof id === "string" && id.trim().length > 0);
  for (const item of include) {
    if (item === "grid_intersections") gridIntersections = true;
    else if (item === "sleeves") sleeves = true;
    else if (item === "floor_sleeve") floorSleeves = true;
    else if (item === "column_center") allColumns = true;
    else if (item === "anchors") allAnchors = true;
    else if (item && typeof item === "object" && "walls" in item) {
      assertKnownOptions(item, WALL_OPTIONS, `${caller} wall selector`);
      if (!ids(item.walls) || (item.at !== undefined && item.at !== "corners")) {
        throw new ScriptRunError(`${caller} needs wall ids in { walls: [ids], at: "corners" }. Put columns, parts and anchors in separate include items.`);
      }
      wallCorners.push(...item.walls);
    } else if (item && typeof item === "object" && "columns" in item && ids(item.columns) && Object.keys(item).length === 1) columnIds.push(...item.columns);
    else if (item && typeof item === "object" && "parts" in item && ids(item.parts) && Object.keys(item).length === 1) parts.push(...item.parts);
    else if (item && typeof item === "object" && "anchors" in item && ids(item.anchors) && Object.keys(item).length === 1) anchorSupports.push(...item.anchors);
    else {
      throw new ScriptRunError(
        `${caller} can't include ${JSON.stringify(item)}: use "grid_intersections", "sleeves", "floor_sleeve", "column_center", "anchors", { walls: [ids], at: "corners" }, { columns: [ids] }, { parts: [ids] } or { anchors: [support ids] }.`,
      );
    }
  }
  const columnCenters = allColumns ? (true as const) : columnIds.length ? columnIds : undefined;
  const anchors = allAnchors ? (true as const) : anchorSupports.length ? anchorSupports : undefined;
  return { gridIntersections, sleeves, floorSleeves, columnCenters, wallCorners, parts, anchors };
}

function selectionHintsOf(p: ParsedInclude): LayoutPointsViewHints {
  return {
    ...(p.gridIntersections ? { gridIntersections: true } : {}),
    ...(p.sleeves ? { sleeves: true } : {}),
    ...(p.floorSleeves ? { floorSleeves: true } : {}),
    ...(p.columnCenters ? { columnCenters: p.columnCenters } : {}),
    ...(p.wallCorners.length ? { wallCorners: p.wallCorners } : {}),
    ...(p.parts.length ? { parts: p.parts } : {}),
    ...(p.anchors ? { anchors: p.anchors } : {}),
  };
}

export function layoutPoints(ctx: ScriptContext, spec: LayoutPointsSpec): LayoutPointSet {
  if (spec) assertKnownOptions(spec, LAYOUT_POINTS_OPTIONS, "documents.layoutPoints");
  if (!spec || typeof spec.level !== "string" || !spec.level.trim()) throw new ScriptRunError('documents.layoutPoints needs a level: { level: "Level 1", include: ["grid_intersections"] }.');
  const resolved = levelOf(ctx, spec.level.trim(), "documents.layoutPoints: the level");
  const parsed = parseInclude(spec.include, "documents.layoutPoints");
  const bounds = spec.bounds
    ? {
        min: { x: measureIn(spec.bounds.min.x, "mm"), y: measureIn(spec.bounds.min.y, "mm") },
        max: { x: measureIn(spec.bounds.max.x, "mm"), y: measureIn(spec.bounds.max.y, "mm") },
      }
    : undefined;
  if (bounds && (bounds.max.x <= bounds.min.x || bounds.max.y <= bounds.min.y)) {
    throw new ScriptRunError("documents.layoutPoints bounds max must be greater than min on both x and y.");
  }
  const read = (model: ModelState): LayoutPointSet => {
    const wanted = resolved;
    const direct = model.elements[wanted];
    const level = direct?.kind === "level" ? direct : elementsOfKind(model.elements, "level").find((el) => el.name.toLowerCase() === wanted.toLowerCase());
    if (!level || level.kind !== "level") throw new ScriptRunError(`Level "${spec.level}" isn't in what this script reads. Add levels: true to reads.`);
    const res = readLayoutPoints(model, { levelId: level.id, ...selectionHintsOf(parsed), ...(bounds ? { bounds } : {}) });
    const found = layoutBasisOf(model);
    const basis = "basis" in found ? found.basis : null;
    return {
      points: res.points.map((p) => {
        const site = basis ? layoutPointToSite(basis, p) : null;
        return {
          name: p.name,
          code: p.code,
          local: { x: p.x, y: p.y, z: p.z },
          site: site ? { northing: r4(site.northing), easting: r4(site.easting), elevation: r4(site.elevation) } : null,
          ...(p.anchorType !== undefined ? { anchorType: p.anchorType } : {}),
          ...(p.embedmentMm !== undefined ? { embedmentMm: p.embedmentMm, embedment: measure("length", p.embedmentMm, "mm") } : {}),
        };
      }),
      basis: basis ? describeLayoutBasis(basis) : null,
      unit: basis?.linearUnit ?? null,
      ...("problem" in found ? { basisProblem: found.problem } : {}),
      skipped: res.skipped,
      ...(res.duplicates?.length ? { duplicates: res.duplicates } : {}),
    };
  };
  // An anchor with no slab in what the script reads would look unhosted: the anchor read needs the whole model, as routes.anchorPoints does.
  return parsed.anchors
    ? onCompleteWorking(ctx, "documents.layoutPoints", read, 'documents.layoutPoints with anchors needs the whole model, so a slab the script did not read can\'t leave a hole out. Set reads: { all: true } and run the script again.')
    : onWorking(ctx, "documents.layoutPoints", read);
}

/**
 * Store or clear an explicit stable total-station point name (`layout.point_name`)
 * on an element (column, wall, opening, slab, part, etc.) so it keeps the exact
 * same point ID across re-exports even when other elements are added or removed.
 */
export function setLayoutPointName(ctx: ScriptContext, element: string | { readonly id: string }, name: string | null): void {
  const id = typeof element === "string" ? element.trim() : element?.id?.trim();
  if (!id) throw new ScriptRunError("documents.setLayoutPointName needs an element id or handle.");
  const problem = layoutPointNameValueRefusal(name);
  if (problem) throw new ScriptRunError(`documents.setLayoutPointName: ${problem}`);
  ctx.edit({
    type: "set_element_values",
    elementIds: [asElementId(id)],
    values: { [LAYOUT_POINT_NAME_KEY]: name === null ? null : name.trim() },
  });
}

const STANDARD_SCALES = [24, 32, 48, 50, 60, 64, 72, 80, 96, 100, 120, 150, 192, 200, 240, 250, 300, 400, 500, 600, 800, 1000, 1200, 1500, 2000] as const;

function buildCoordinateTableTemplate(maxNameLen: number, maxCodeLen: number, textSizeMm: number): FormTemplate {
  const pointW = Math.min(58, Math.max(24, Math.ceil(maxNameLen * textSizeMm * 0.78 + 6)));
  const codeW = Math.min(28, Math.max(16, Math.ceil(maxCodeLen * textSizeMm * 0.78 + 5)));
  return {
    name: "Layout points",
    title: "Layout points",
    header: { columns: 1, fields: [] },
    notes: [],
    body: {
      layout: "rows",
      columns: [
        { heading: "POINT", value: "{name}", widthMm: pointW },
        { heading: "CODE", value: "{code}", widthMm: codeW },
        { heading: "NORTHING", value: "{northing}", widthMm: 30 },
        { heading: "EASTING", value: "{easting}", widthMm: 30 },
        { heading: "ELEV.", value: "{elevation}", widthMm: 26 },
      ],
    },
  };
}

function measureScheduleSize(model: ModelState, formSchedule: FormScheduleDefinition): { readonly width: number; readonly height: number } {
  const synthetic: ViewElement = {
    id: asElementId("__layout_points_measure__"),
    version: 1,
    authoredRev: {},
    kind: "view",
    name: "Layout points",
    viewType: "schedule",
    cropMin: { x: 0, y: 0 },
    cropMax: { x: 1, y: 1 },
    props: { discipline: "architecture", formSchedule },
  };
  const { window } = viewCropAndWindow(model, synthetic);
  return { width: window.max.x - window.min.x, height: window.max.y - window.min.y };
}

/**
 * Create a live field layout sheet pairing a floor plan with crosshair layout
 * point markers and names alongside a live coordinate table (`northing`,
 * `easting`, `elevation`, `code`, `name`, plus survey basis and model revision
 * footer). Refuses a model with no saved survey basis or duplicate point names.
 */
export function layoutPointsSheet(ctx: ScriptContext, spec: LayoutPointsSheetSpec): LayoutPointsSheetResult {
  if (spec) assertKnownOptions(spec, LAYOUT_SHEET_OPTIONS, "documents.layoutPointsSheet");
  if (!spec || typeof spec.level !== "string" || !spec.level.trim()) {
    throw new ScriptRunError('documents.layoutPointsSheet needs a level: { level: "Level 1", number: "G-946", include: ["grid_intersections", "column_center"] }.');
  }
  if (typeof spec.number !== "string" || !spec.number.trim()) {
    throw new ScriptRunError('documents.layoutPointsSheet needs a sheet number such as "G-946".');
  }
  if (spec.scale !== undefined && (!Number.isFinite(spec.scale) || spec.scale <= 0)) {
    throw new ScriptRunError("documents.layoutPointsSheet scale must be a positive number (for example 96 or 100).");
  }
  const titleBlock: TitleBlockType = spec.titleBlock ?? "arch_d_mutinybim";
  if (!Object.hasOwn(PAPER_SIZES, titleBlock)) {
    throw new ScriptRunError(`documents.layoutPointsSheet: unknown titleBlock ${JSON.stringify(titleBlock)}.`);
  }
  const resolved = levelOf(ctx, spec.level.trim(), "documents.layoutPointsSheet: the level");
  const parsed = parseInclude(spec.include ?? ["grid_intersections", "sleeves"], "documents.layoutPointsSheet");
  const hints = selectionHintsOf(parsed);

  const explicitCrop = spec.crop
    ? {
        min: { x: measureIn(spec.crop.min.x, "mm"), y: measureIn(spec.crop.min.y, "mm") },
        max: { x: measureIn(spec.crop.max.x, "mm"), y: measureIn(spec.crop.max.y, "mm") },
      }
    : null;
  if (explicitCrop && (explicitCrop.max.x <= explicitCrop.min.x || explicitCrop.max.y <= explicitCrop.min.y)) {
    throw new ScriptRunError("documents.layoutPointsSheet crop max must be greater than min on both x and y.");
  }
  const activeHints: LayoutPointsViewHints = explicitCrop ? { ...hints, bounds: explicitCrop } : hints;

  const plan = (model: ModelState) => {
    const direct = model.elements[resolved];
    const level = direct?.kind === "level" ? direct : elementsOfKind(model.elements, "level").find((el) => el.name.toLowerCase() === resolved.toLowerCase());
    if (!level || level.kind !== "level") throw new ScriptRunError(`Level "${spec.level}" isn't in what this script reads. Add levels: true to reads.`);
    const found = layoutBasisOf(model);
    if ("problem" in found) throw new ScriptRunError(found.problem);
    if (!formScheduleKinds().includes("architecture.layout_points")) {
      throw new ScriptRunError('documents.layoutPointsSheet requires the Architecture pack ("architecture.layout_points" form schedule).');
    }
    const read = readLayoutPoints(model, { levelId: level.id, ...activeHints });
    if (read.duplicates?.length) {
      throw new ScriptRunError(read.duplicates.map((d) => d.message).join(" "));
    }
    const problems = layoutPointProblems(read.points);
    if (problems.length > 0) throw new ScriptRunError(problems.join(" "));

    const area = sheetDrawingArea({ props: { titleBlock } });
    const availW = area.max.x - area.min.x;
    const availH = area.max.y - area.min.y;
    const maxNameLen = Math.max(5, ...read.points.map((p) => p.name.trim().length));
    const maxCodeLen = Math.max(4, ...read.points.map((p) => p.code.length));

    const candidates: readonly { readonly columns: 1 | 2; readonly textSizeMm: number }[] = [
      { columns: 1, textSizeMm: 2.0 },
      { columns: 1, textSizeMm: 1.75 },
      { columns: 2, textSizeMm: 2.0 },
      { columns: 2, textSizeMm: 1.75 },
      { columns: 2, textSizeMm: 1.55 },
    ];
    let chosen: {
      readonly formSchedule: FormScheduleDefinition;
      readonly size: { readonly width: number; readonly height: number };
      readonly sideBySide: boolean;
    } | null = null;
    for (const c of candidates) {
      const template = buildCoordinateTableTemplate(maxNameLen, maxCodeLen, c.textSizeMm);
      const layoutOpts: LayoutPointsFormOptions = { ...activeHints, columns: c.columns, includeRevision: true };
      const formSchedule: FormScheduleDefinition = {
        kind: "architecture.layout_points",
        elementId: level.id,
        template,
        textSizeMm: c.textSizeMm,
        layoutPoints: layoutOpts,
      };
      const size = measureScheduleSize(model, formSchedule);
      const fitsSideBySide = size.height <= availH - 6 && availW - size.width - 14 >= 180;
      const fitsStacked = size.width <= availW - 4 && availH - size.height - 26 >= 130;
      if (fitsSideBySide) {
        chosen = { formSchedule, size, sideBySide: true };
        break;
      }
      if (!chosen && fitsStacked) {
        chosen = { formSchedule, size, sideBySide: false };
      }
    }
    if (!chosen) {
      const fallbackTemplate = buildCoordinateTableTemplate(maxNameLen, maxCodeLen, 1.55);
      const formSchedule: FormScheduleDefinition = {
        kind: "architecture.layout_points",
        elementId: level.id,
        template: fallbackTemplate,
        textSizeMm: 1.55,
        layoutPoints: { ...activeHints, columns: 2, includeRevision: true },
      };
      const size = measureScheduleSize(model, formSchedule);
      chosen = { formSchedule, size, sideBySide: availW - size.width - 14 >= 140 };
    }

    const xs = read.points.map((p) => p.x);
    const ys = read.points.map((p) => p.y);
    const ptMinX = Math.min(...xs);
    const ptMaxX = Math.max(...xs);
    const ptMinY = Math.min(...ys);
    const ptMaxY = Math.max(...ys);
    const spanX = Math.max(ptMaxX - ptMinX, 4000);
    const spanY = Math.max(ptMaxY - ptMinY, 4000);
    const padX = Math.max(2500, spanX * 0.16);
    const padY = Math.max(2500, spanY * 0.16);
    const crop = explicitCrop ?? {
      min: { x: Math.round(ptMinX - padX), y: Math.round(ptMinY - padY) },
      max: { x: Math.round(ptMaxX + padX), y: Math.round(ptMaxY + padY) },
    };

    const schedW = chosen.size.width;
    const schedH = chosen.size.height;
    let planZone: { minX: number; minY: number; maxX: number; maxY: number };
    let schedCenter: { x: number; y: number };
    if (chosen.sideBySide) {
      schedCenter = {
        x: Math.round((area.max.x - schedW / 2 - 2) * 10) / 10,
        y: Math.round((area.min.y + schedH / 2 + 2) * 10) / 10,
      };
      planZone = {
        minX: area.min.x + 2,
        minY: area.min.y + 4,
        maxX: area.max.x - schedW - 14,
        maxY: area.max.y - 16,
      };
    } else {
      schedCenter = {
        x: Math.round(((area.min.x + area.max.x) / 2) * 10) / 10,
        y: Math.round((area.max.y - schedH / 2 - 2) * 10) / 10,
      };
      planZone = {
        minX: area.min.x + 2,
        minY: area.min.y + 4,
        maxX: area.max.x - 2,
        maxY: area.max.y - schedH - 22,
      };
    }

    const planZoneW = Math.max(80, planZone.maxX - planZone.minX);
    const planZoneH = Math.max(80, planZone.maxY - planZone.minY);
    const innerW = Math.max(60, planZoneW - 36);
    const innerH = Math.max(60, planZoneH - 36);
    const cropW = crop.max.x - crop.min.x;
    const cropH = crop.max.y - crop.min.y;
    const neededScale = Math.max(cropW / innerW, cropH / innerH);
    const scale =
      spec.scale ??
      (STANDARD_SCALES.find((s) => s >= neededScale) ?? Math.ceil(neededScale / 10) * 10);

    const planCenter = {
      x: Math.round(((planZone.minX + planZone.maxX) / 2) * 10) / 10,
      y: Math.round(((planZone.minY + planZone.maxY) / 2) * 10) / 10,
    };

    return {
      level,
      basis: describeLayoutBasis(found.basis),
      unit: found.basis.linearUnit,
      revision: model.revision,
      pointCount: read.points.length,
      skipped: read.skipped,
      crop,
      scale,
      planCenter,
      schedCenter,
      formSchedule: chosen.formSchedule,
    };
  };

  const planned = parsed.anchors
    ? onCompleteWorking(ctx, "documents.layoutPointsSheet", plan, 'documents.layoutPointsSheet with anchors needs the whole model, so a slab the script did not read can\'t leave a hole out. Set reads: { all: true } and run the script again.')
    : onWorking(ctx, "documents.layoutPointsSheet", plan);

  const sheetId = spec.sheetId ?? ctx.id("sheet");
  const planViewId = spec.planViewId ?? ctx.id("view");
  const scheduleViewId = spec.scheduleViewId ?? ctx.id("schedule");
  const sheetTitle = spec.name?.trim() || `LAYOUT POINTS — ${planned.level.name.toUpperCase()}`;

  ctx.edit({
    type: "create_view",
    viewId: planViewId,
    name: `${planned.level.name} Layout Plan`,
    viewType: "floor_plan",
    crop: planned.crop,
    props: {
      level: planned.level.name,
      levelElevationMm: planned.level.elevationMm,
      scale: planned.scale,
      discipline: spec.discipline ?? "general",
      hiddenCategories: ["rooms", "part_marks", "space_labels", "opening_tags", "run_labels", "tags", "dimensions"],
      showReferenceDisciplines: [],
      showClearanceOutlines: false,
      showClearanceLabels: false,
      hideDeviceMarks: true,
      layoutPoints: { ...activeHints, labelSizeMm: 1.8 },
    },
  });

  ctx.edit({
    type: "create_view",
    viewId: scheduleViewId,
    name: `${planned.level.name} Layout Coordinates`,
    viewType: "schedule",
    props: {
      discipline: "architecture",
      formSchedule: planned.formSchedule,
    },
  });

  ctx.edit({
    type: "create_sheet",
    sheetId,
    number: spec.number.trim(),
    name: sheetTitle,
    discipline: spec.discipline ?? "general",
    group: spec.group ?? "General",
    titleBlock,
  });

  ctx.edit({
    type: "place_viewport",
    viewportId: ctx.id("vp"),
    sheetId,
    viewId: planViewId,
    center: planned.planCenter,
    scale: planned.scale,
    title: "with_line",
  });

  ctx.edit({
    type: "place_viewport",
    viewportId: ctx.id("vp"),
    sheetId,
    viewId: scheduleViewId,
    center: planned.schedCenter,
    title: "none",
  });

  return {
    sheetId,
    planViewId,
    scheduleViewId,
    pointCount: planned.pointCount,
    basis: planned.basis,
    unit: planned.unit,
    revision: planned.revision,
    skipped: planned.skipped,
  };
}

/** The rows of a point set as an export request carries them. */
export function layoutPointsForExport(points: LayoutPointSet | readonly LayoutPointRow[]): ScriptLayoutPoint[] {
  const rows = isReadonlyArray(points) ? points : points?.points;
  if (!isReadonlyArray(rows) || rows.length === 0) throw new ScriptRunError("documents.exportModel points: give the result of documents.layoutPoints, or a non-empty list of { name, code, local: { x, y, z } }.");
  return rows.map((r, i): LayoutPoint => {
    const local = r?.local;
    if (!r || typeof r.name !== "string" || typeof r.code !== "string" || !local || ![local.x, local.y, local.z].every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw new ScriptRunError(`documents.exportModel points: point ${i + 1} needs a name, a code and local { x, y, z } in model millimetres.`);
    }
    const embedmentMm = r.embedmentMm ?? (r.embedment !== undefined && r.embedment.kind === "length" ? Math.round(measureIn(r.embedment, "mm") * 1000) / 1000 : undefined);
    return {
      name: r.name,
      code: r.code,
      x: local.x,
      y: local.y,
      z: local.z,
      ...(r.anchorType !== undefined ? { anchorType: r.anchorType } : {}),
      ...(embedmentMm !== undefined ? { embedmentMm } : {}),
    };
  });
}
