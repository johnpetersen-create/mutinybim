// SPDX-License-Identifier: Apache-2.0
import {
  DETAIL_SOURCE_FEATURE,
  detailAssemblyCommands,
  detailDrawingDigest,
  unitSystemOf,
  zoneBoundsOf,
  type ModelState,
  type Sheet,
  type SheetTableGraphics,
  type Vec2,
} from "@permitzip/bim-kernel";
import {
  buildCivilStandardDetail,
  contentHashOf,
  getCivilStandardDetail,
  listCivilNarrativeTemplates,
  listCivilStandardDetails,
  makeItem,
  renderCivilNarrativeBlock,
  validateCivilNarrativeQuantities,
  type CivilBoundQuantityRow,
  type CivilDetailCategory,
  type CivilNarrativeCategory,
  type CivilNarrativeDescriptor,
  type CivilNarrativeId,
  type CivilNarrativeKind,
  type CivilNarrativeQuantities,
  type CivilStandardDetailDescriptor,
  type CivilStandardDetailId,
} from "@permitzip/bim-library";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { lengthOptionIn } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking, sliceOf } from "./working";

/**
 * Script-kit helpers for the reusable parametric Civil Standard Detail &
 * Narrative Library (Issue #319 Scope Item 2):
 * - `civil.standardDetails(spec?)`
 * - `civil.placeStandardDetail(ctx, sheet, at, detailId, options?)`
 * - `civil.standardNarratives(spec?)`
 * - `civil.placeNarrativeBlock(ctx, sheet, at, narrativeId, options?)`
 */

export type {
  CivilBoundQuantityRow,
  CivilDetailCategory,
  CivilDetailParamUnit,
  CivilDetailParameterSpec,
  CivilNarrativeCategory,
  CivilNarrativeId,
  CivilNarrativeKind,
  CivilNarrativeQuantities,
  CivilQuantityKey,
  CivilStandardDetailId,
} from "@permitzip/bim-library";

export type CivilStandardDetailSummary = CivilStandardDetailDescriptor;
export type CivilStandardNarrativeSummary = CivilNarrativeDescriptor;

export interface CivilStandardDetailsFilter {
  readonly category?: CivilDetailCategory;
  readonly search?: string;
}

export interface CivilStandardNarrativesFilter {
  readonly category?: CivilNarrativeCategory;
  readonly kind?: CivilNarrativeKind;
  readonly search?: string;
}

export interface CivilSheetPoint {
  readonly x: Measure;
  readonly y: Measure;
}

export interface CivilPlaceStandardDetailOptions {
  /** Override any parametric dimension/percentage/count for this detail. Length parameters accept `Measure` or millimetres. */
  readonly parameters?: Readonly<Record<string, Measure | number>>;
  /** Detail viewport scale denominator (default: the template's `defaultScale`, e.g. `10`, `16`, `20`, `24`, `48`). */
  readonly scale?: number;
  /** Viewport title display style on the sheet (`"show"` default, `"when_many"`, or `"none"`). */
  readonly title?: "show" | "when_many" | "none";
  /** Custom name for the created detail view (defaults to the template name). */
  readonly viewName?: string;
  /** Explicit view id for the created detail view. */
  readonly viewId?: string;
  /** Deterministic item id prefix inside the detail view. */
  readonly idPrefix?: string;
  /** Optional counter-clockwise rotation in degrees about the detail's local origin. */
  readonly rotationDeg?: number;
}

export interface CivilPlacedStandardDetail {
  readonly detailId: CivilStandardDetailId;
  readonly revision: number;
  readonly name: string;
  readonly viewId: string;
  readonly viewportId: string;
  readonly sheetId: string;
  readonly scale: number;
  readonly itemIds: readonly string[];
  readonly itemCount: number;
  readonly parameters: Readonly<Record<string, number>>;
  /** Top-left corner on the sheet, paper mm. */
  readonly atMm: { readonly x: number; readonly y: number };
  /** Printed detail frame size on the sheet, paper mm. */
  readonly paperWidthMm: number;
  readonly paperHeightMm: number;
}

export interface CivilPlaceNarrativeBlockOptions {
  /** Explicit drawing item id (for spec-sheet blocks) or table view id (for table blocks). */
  readonly id?: string;
  /** Custom uppercase heading shown above the block. */
  readonly title?: string;
  /** Number of columns for multi-column narrative (`spec_sheet`) blocks (`2 | 3 | 4`, default `3`). */
  readonly columns?: 2 | 3 | 4;
  /** Outer width of a `spec_sheet` block on paper (default `360 mm`). */
  readonly width?: Measure;
  /** Maximum height of a `spec_sheet` block before overflow. */
  readonly maxHeight?: Measure;
  /** Gap between columns in a `spec_sheet` block (default `6 mm`). */
  readonly columnGap?: Measure;
  /** Body text height on paper for `spec_sheet` blocks (default `2.0 mm`). */
  readonly textSize?: Measure;
  /** Bind live civil model quantities (disturbed area, pipe lengths, silt fence, etc.). Default `true`. */
  readonly bindQuantities?: boolean;
  /** Optional explicit SI quantity overrides merged over live model quantities. */
  readonly quantities?: CivilNarrativeQuantities;
  /** Project name interpolated into general notes / certification blocks. */
  readonly projectName?: string;
  /** Preparer / firm label interpolated into certification blocks. */
  readonly preparedBy?: string;
  /** Optional local standard / submittal basis note. */
  readonly jurisdictionNote?: string;
  /** Extra project-specific note lines appended to the narrative or table footer. */
  readonly extraNotes?: readonly string[];
  /** Custom static schedule view name when placing a `table` narrative block. */
  readonly tableName?: string;
  /** Shared sheet table graphics overrides. */
  readonly graphics?: SheetTableGraphics;
}

export type CivilPlacedNarrativeBlock =
  | {
      readonly kind: "spec_sheet";
      readonly narrativeId: CivilNarrativeId;
      readonly revision: number;
      readonly title: string;
      readonly sheetId: string;
      readonly itemId: string;
      readonly atMm: { readonly x: number; readonly y: number };
      readonly boundQuantities: readonly CivilBoundQuantityRow[];
    }
  | {
      readonly kind: "table";
      readonly narrativeId: CivilNarrativeId;
      readonly revision: number;
      readonly title: string;
      readonly sheetId: string;
      readonly viewId: string;
      readonly viewportId: string;
      readonly atMm: { readonly x: number; readonly y: number };
      readonly paperWidthMm: number;
      readonly paperHeightMm: number;
      readonly boundQuantities: readonly CivilBoundQuantityRow[];
    };

const VALID_DETAIL_CATEGORIES: readonly CivilDetailCategory[] = [
  "pavement",
  "site_work",
  "accessibility",
  "utilities",
  "esc",
];
const VALID_NARRATIVE_CATEGORIES: readonly CivilNarrativeCategory[] = [
  "general_notes",
  "utilities",
  "esc",
  "certification",
];
const VALID_NARRATIVE_KINDS: readonly CivilNarrativeKind[] = ["spec_sheet", "table"];

const STANDARD_DETAILS_OPTIONS = knownOptionKeys<CivilStandardDetailsFilter>({ category: true, search: true });
const STANDARD_NARRATIVES_OPTIONS = knownOptionKeys<CivilStandardNarrativesFilter>({ category: true, kind: true, search: true });
const SHEET_POINT_OPTIONS = knownOptionKeys<CivilSheetPoint>({ x: true, y: true });
const PLACE_STANDARD_DETAIL_OPTIONS = knownOptionKeys<CivilPlaceStandardDetailOptions>({
  parameters: true,
  scale: true,
  title: true,
  viewName: true,
  viewId: true,
  idPrefix: true,
  rotationDeg: true,
});
const PLACE_NARRATIVE_BLOCK_OPTIONS = knownOptionKeys<CivilPlaceNarrativeBlockOptions>({
  id: true,
  title: true,
  columns: true,
  width: true,
  maxHeight: true,
  columnGap: true,
  textSize: true,
  bindQuantities: true,
  quantities: true,
  projectName: true,
  preparedBy: true,
  jurisdictionNote: true,
  extraNotes: true,
  tableName: true,
  graphics: true,
});
const NARRATIVE_QUANTITIES_OPTIONS = knownOptionKeys<CivilNarrativeQuantities>({
  disturbedAreaM2: true,
  imperviousAreaM2: true,
  parcelAreaM2: true,
  seedingAreaM2: true,
  stormPipeLengthM: true,
  sanitaryPipeLengthM: true,
  waterPipeLengthM: true,
  firePipeLengthM: true,
  siltFenceLengthM: true,
  curbLengthM: true,
  constructionEntranceCount: true,
  inletProtectionCount: true,
});

function resolveSheetId(model: ModelState, sheetRef: string, helper: string): string {
  const direct = model.elements[sheetRef];
  if (direct?.kind === "sheet" && !direct.deleted) return direct.id;
  const key = sheetRef.trim().toLowerCase();
  const matches = Object.values(model.elements).filter(
    (e): e is Sheet =>
      e.kind === "sheet" &&
      !e.deleted &&
      (e.number.trim().toLowerCase() === key || e.title.trim().toLowerCase() === key),
  );
  if (matches.length > 1) {
    throw new ScriptRunError(`${helper}: more than one sheet matches "${sheetRef}". Pass the sheet id.`);
  }
  const found = matches[0];
  if (!found) {
    throw new ScriptRunError(`${helper}: no sheet "${sheetRef}" found in the model (pass a sheet id or number, or create one with documents.sheet).`);
  }
  return found.id;
}

function polygonAreaMm2(points: readonly Vec2[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (!a || !b) continue;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function polylineLengthMm(points: readonly { readonly x: number; readonly y: number }[], closed: boolean): number {
  if (points.length < 2) return 0;
  let total = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (!a || !b) continue;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extracts live civil site quantities (disturbed area, impervious area, parcel
 * area, seeding area, storm/sanitary/water/fire pipe lengths, silt fence & curb
 * lengths, construction entrances, inlet protections) directly from a working
 * `ModelState`. Absent quantities remain `undefined` (never fabricated).
 */
export function extractCivilNarrativeQuantities(model: ModelState): CivilNarrativeQuantities {
  let disturbedAreaMm2 = 0;
  let imperviousAreaMm2 = 0;
  let parcelAreaMm2 = 0;
  let seedingAreaMm2 = 0;
  let stormPipeLengthMm = 0;
  let sanitaryPipeLengthMm = 0;
  let waterPipeLengthMm = 0;
  let firePipeLengthMm = 0;
  let siltFenceLengthMm = 0;
  let curbLengthMm = 0;
  let constructionEntranceCount = 0;
  let inletProtectionCount = 0;

  for (const el of Object.values(model.elements)) {
    if ("deleted" in el && el.deleted) continue;

    if (el.kind === "zone") {
      const bounds = zoneBoundsOf(el);
      if (bounds.kind !== "outline" || bounds.outline.length < 3) continue;
      const area = polygonAreaMm2(bounds.outline);
      if (area <= 0) continue;
      const purpose = String(el.purpose ?? "");
      const classId = String(el.classId ?? "");
      if (purpose === "civil.esc_lod" || classId === "civil.esc_lod") {
        disturbedAreaMm2 += area;
      } else if (purpose === "civil.esc_seeding_zone" || classId === "civil.esc_seeding_zone") {
        seedingAreaMm2 += area;
      } else if (
        purpose === "civil.pavement_area" ||
        purpose === "civil.parking_bay" ||
        purpose === "civil.sidewalk" ||
        classId === "civil.pavement_area" ||
        classId === "civil.parking_bay" ||
        classId === "civil.sidewalk"
      ) {
        imperviousAreaMm2 += area;
      } else if (purpose === "civil.parcel" || classId === "civil.parcel") {
        parcelAreaMm2 += area;
      }
      continue;
    }

    if (el.kind === "run_segment" && el.domain === "pipe") {
      const dx = el.end.x - el.start.x;
      const dy = el.end.y - el.start.y;
      const dz = (el.end.z ?? 0) - (el.start.z ?? 0);
      const lenMm = Math.hypot(dx, dy, dz);
      if (!Number.isFinite(lenMm) || lenMm <= 0) continue;
      const sys = model.elements[el.systemId];
      const sysKind = sys?.kind === "mep_system" ? String(sys.systemKind ?? "").toLowerCase() : "";
      const classId = String(el.classId ?? "").toLowerCase();
      const key = `${sysKind} ${classId}`;
      if (key.includes("storm")) stormPipeLengthMm += lenMm;
      else if (key.includes("sanitary") || key.includes("sewer")) sanitaryPipeLengthMm += lenMm;
      else if (key.includes("fire")) firePipeLengthMm += lenMm;
      else if (key.includes("water") || key.includes("domestic")) waterPipeLengthMm += lenMm;
      continue;
    }

    if (el.kind === "part") {
      const classId = String(el.classId ?? "");
      const typeId = String(el.typeId ?? "");
      if (classId === "civil.esc_construction_entrance" || typeId === "civil-esc-ce") {
        constructionEntranceCount += 1;
      } else if (classId === "civil.esc_inlet_protection" || typeId === "civil-esc-ip") {
        inletProtectionCount += 1;
      }
      continue;
    }

    if (String(el.kind) === "civil.feature_line" && isPlainRecord(el)) {
      const role = typeof el.role === "string" ? el.role : "";
      if (
        role !== "silt_fence" &&
        role !== "super_silt_fence" &&
        role !== "curb_top" &&
        role !== "curb_bottom" &&
        role !== "gutter"
      ) {
        continue;
      }
      const rawVerts = Array.isArray(el.vertices) ? el.vertices : [];
      const verts: { x: number; y: number }[] = [];
      for (const v of rawVerts) {
        if (!isPlainRecord(v)) continue;
        const x = typeof v.xMm === "number" ? v.xMm : typeof v.x === "number" ? v.x : Number.NaN;
        const y = typeof v.yMm === "number" ? v.yMm : typeof v.y === "number" ? v.y : Number.NaN;
        if (Number.isFinite(x) && Number.isFinite(y)) verts.push({ x, y });
      }
      const lenMm = polylineLengthMm(verts, el.closed === true);
      if (lenMm <= 0) continue;
      if (role === "silt_fence" || role === "super_silt_fence") siltFenceLengthMm += lenMm;
      else curbLengthMm += lenMm;
    }
  }

  const out: { -readonly [K in keyof CivilNarrativeQuantities]?: number } = {};
  if (disturbedAreaMm2 > 0) out.disturbedAreaM2 = disturbedAreaMm2 / 1_000_000;
  if (imperviousAreaMm2 > 0) out.imperviousAreaM2 = imperviousAreaMm2 / 1_000_000;
  if (parcelAreaMm2 > 0) out.parcelAreaM2 = parcelAreaMm2 / 1_000_000;
  if (seedingAreaMm2 > 0) out.seedingAreaM2 = seedingAreaMm2 / 1_000_000;
  if (stormPipeLengthMm > 0) out.stormPipeLengthM = stormPipeLengthMm / 1_000;
  if (sanitaryPipeLengthMm > 0) out.sanitaryPipeLengthM = sanitaryPipeLengthMm / 1_000;
  if (waterPipeLengthMm > 0) out.waterPipeLengthM = waterPipeLengthMm / 1_000;
  if (firePipeLengthMm > 0) out.firePipeLengthM = firePipeLengthMm / 1_000;
  if (siltFenceLengthMm > 0) out.siltFenceLengthM = siltFenceLengthMm / 1_000;
  if (curbLengthMm > 0) out.curbLengthM = curbLengthMm / 1_000;
  if (constructionEntranceCount > 0) out.constructionEntranceCount = constructionEntranceCount;
  if (inletProtectionCount > 0) out.inletProtectionCount = inletProtectionCount;
  return out;
}

function normalizeDetailParameters(
  detailId: string,
  raw: Readonly<Record<string, Measure | number>> | undefined,
  helper: string,
): Record<string, number> | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ScriptRunError(`${helper}: parameters must be an object mapping parameter keys to numbers or length measures.`);
  }
  const descriptor = getCivilStandardDetail(detailId);
  const specByKey = new Map((descriptor?.parameters ?? []).map((p) => [p.key, p] as const));
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number") {
      out[key] = value;
      continue;
    }
    if (typeof value === "object" && value !== null && "kind" in value) {
      const spec = specByKey.get(key);
      if (spec && spec.unit !== "mm") {
        throw new ScriptRunError(`${helper}: parameter "${key}" expects a plain number (${spec.unit}), not a Measure.`);
      }
      if (value.kind !== "length") {
        throw new ScriptRunError(`${helper}: parameter "${key}" expects a length Measure or number in mm, got ${value.kind}.`);
      }
      out[key] = measureIn(value, "mm");
      continue;
    }
    throw new ScriptRunError(`${helper}: parameter "${key}" must be a finite number or length Measure.`);
  }
  return out;
}

/** Lists/filters available versioned parametric civil standard details (pure read). */
export function standardDetails(spec?: CivilStandardDetailsFilter): readonly CivilStandardDetailSummary[] {
  const helper = "civil.standardDetails";
  if (spec !== undefined) {
    assertKnownOptions(spec, STANDARD_DETAILS_OPTIONS, helper);
    if (spec.category !== undefined && !VALID_DETAIL_CATEGORIES.includes(spec.category)) {
      throw new ScriptRunError(`${helper}: category "${String(spec.category)}" must be one of ${VALID_DETAIL_CATEGORIES.join(", ")}.`);
    }
  }
  return listCivilStandardDetails(spec);
}

/**
 * Places a parameterized, vector-clean civil standard detail onto a sheet by
 * creating a civil detail view, expanding its deterministic vector geometry
 * with recorded library source metadata, and placing its viewport at `at`
 * (top-left paper mm on the sheet).
 */
export function placeStandardDetail(
  ctx: ScriptContext,
  sheet: string,
  at: CivilSheetPoint,
  detailId: string,
  options: CivilPlaceStandardDetailOptions = {},
): CivilPlacedStandardDetail {
  const helper = "civil.placeStandardDetail";
  assertKnownOptions(options, PLACE_STANDARD_DETAIL_OPTIONS, helper);
  if (!at || typeof at !== "object" || Array.isArray(at)) {
    throw new ScriptRunError(`${helper}: at must be { x, y } sheet paper coordinates.`);
  }
  assertKnownOptions(at, SHEET_POINT_OPTIONS, `${helper} at`);
  if (typeof detailId !== "string" || !detailId.trim()) {
    throw new ScriptRunError(`${helper}: detailId must be a non-empty civil standard detail id.`);
  }
  if (options.scale !== undefined && (typeof options.scale !== "number" || !Number.isFinite(options.scale) || options.scale <= 0)) {
    throw new ScriptRunError(`${helper}: scale must be a positive finite number.`);
  }
  if (options.rotationDeg !== undefined && (typeof options.rotationDeg !== "number" || !Number.isFinite(options.rotationDeg))) {
    throw new ScriptRunError(`${helper}: rotationDeg must be a finite number.`);
  }
  if (options.title !== undefined && options.title !== "show" && options.title !== "when_many" && options.title !== "none") {
    throw new ScriptRunError(`${helper}: title must be "show", "when_many", or "none".`);
  }

  const atX = lengthOptionIn(at.x, "mm", `${helper} at.x`);
  const atY = lengthOptionIn(at.y, "mm", `${helper} at.y`);
  const numericParams = normalizeDetailParameters(detailId, options.parameters, helper);

  const { sheetId, unitSystem } = onWorking(ctx, helper, (model) => ({
    sheetId: resolveSheetId(model, sheet, helper),
    unitSystem: unitSystemOf(model),
  }));

  let built;
  try {
    built = buildCivilStandardDetail(detailId, {
      ...(numericParams ? { parameters: numericParams } : {}),
      unitSystem,
    });
  } catch (err) {
    throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
  }

  const scale = options.scale ?? built.definition.defaultScale ?? 16;
  const viewId = options.viewId?.trim() || ctx.id("civil-dtl");
  const viewName = (options.viewName?.trim() || built.definition.name).slice(0, 100);
  const idPrefix = options.idPrefix?.trim() || ctx.id("cd");
  const rotationDeg = options.rotationDeg ?? 0;

  // 1. Create the detail view
  ctx.edit({
    type: "create_view",
    viewId,
    name: viewName,
    viewType: "detail",
    props: { scale },
  });

  // 2. Expand deterministic vector geometry into the detail view
  const commands = detailAssemblyCommands(built.definition, {
    ownerId: viewId,
    idPrefix,
    ...(rotationDeg !== 0 ? { rotationDeg } : {}),
    detailGroup: idPrefix,
  });
  const itemIds: string[] = [];
  for (const step of commands) {
    ctx.edit(step);
    if ("itemId" in step && typeof step.itemId === "string") itemIds.push(step.itemId);
  }

  // 2b. Fit the detail view crop tightly to its vector geometry and callouts
  ctx.edit({ type: "set_view_crop", viewId, fit: true });

  // 3. Record builtin library provenance when unrotated and server supports detail_source
  if (rotationDeg === 0 && sliceOf(ctx)?.features?.includes(DETAIL_SOURCE_FEATURE)) {
    const contentHash = contentHashOf(makeItem("detail_assembly", built.item));
    ctx.edit({
      type: "set_view_properties",
      viewId,
      props: {
        detailSource: {
          itemId: built.id,
          scope: "builtin",
          scopeName: "Built-in",
          revision: built.revision,
          contentHash,
          placedDigest: detailDrawingDigest(built.definition),
        },
      },
    });
  }

  // 4. Measure exact printed frame size and place viewport with top-left at `at`
  const printed = documents.printedSize(ctx, viewId, scale);
  const paperWidthMm = Math.round(Math.max(printed.widthMm, built.definition.widthMm / scale) * 10) / 10;
  const paperHeightMm = Math.round(Math.max(printed.heightMm, built.definition.heightMm / scale) * 10) / 10;
  const viewportId = ctx.id("vp");
  ctx.edit({
    type: "place_viewport",
    viewportId,
    sheetId,
    viewId,
    center: {
      x: Math.round((atX + paperWidthMm * 0.5) * 100) / 100,
      y: Math.round((atY + paperHeightMm * 0.5) * 100) / 100,
    },
    scale,
    ...(options.title !== undefined ? { title: options.title } : {}),
  });

  return {
    detailId: built.id,
    revision: built.revision,
    name: built.definition.name,
    viewId,
    viewportId,
    sheetId,
    scale,
    itemIds,
    itemCount: itemIds.length,
    parameters: built.parameters,
    atMm: { x: atX, y: atY },
    paperWidthMm,
    paperHeightMm,
  };
}

/** Lists/filters available civil narrative and specification table templates (pure read). */
export function standardNarratives(spec?: CivilStandardNarrativesFilter): readonly CivilStandardNarrativeSummary[] {
  const helper = "civil.standardNarratives";
  if (spec !== undefined) {
    assertKnownOptions(spec, STANDARD_NARRATIVES_OPTIONS, helper);
    if (spec.category !== undefined && !VALID_NARRATIVE_CATEGORIES.includes(spec.category)) {
      throw new ScriptRunError(`${helper}: category "${String(spec.category)}" must be one of ${VALID_NARRATIVE_CATEGORIES.join(", ")}.`);
    }
    if (spec.kind !== undefined && !VALID_NARRATIVE_KINDS.includes(spec.kind)) {
      throw new ScriptRunError(`${helper}: kind "${String(spec.kind)}" must be one of ${VALID_NARRATIVE_KINDS.join(", ")}.`);
    }
  }
  return listCivilNarrativeTemplates(spec);
}

/**
 * Places a structured civil narrative or specification table block onto a sheet
 * at top-left paper position `at`, optionally binding live site model
 * quantities (disturbed area, impervious area, pipe lengths, silt fence, etc.)
 * formatted in the model's display units (or `"not modeled"` when absent).
 */
export function placeNarrativeBlock(
  ctx: ScriptContext,
  sheet: string,
  at: CivilSheetPoint,
  narrativeId: string,
  options: CivilPlaceNarrativeBlockOptions = {},
): CivilPlacedNarrativeBlock {
  const helper = "civil.placeNarrativeBlock";
  assertKnownOptions(options, PLACE_NARRATIVE_BLOCK_OPTIONS, helper);
  if (!at || typeof at !== "object" || Array.isArray(at)) {
    throw new ScriptRunError(`${helper}: at must be { x, y } sheet paper coordinates.`);
  }
  assertKnownOptions(at, SHEET_POINT_OPTIONS, `${helper} at`);
  if (typeof narrativeId !== "string" || !narrativeId.trim()) {
    throw new ScriptRunError(`${helper}: narrativeId must be a non-empty civil narrative id.`);
  }
  if (options.quantities !== undefined) {
    assertKnownOptions(options.quantities, NARRATIVE_QUANTITIES_OPTIONS, `${helper} quantities`);
    try {
      validateCivilNarrativeQuantities(options.quantities);
    } catch (err) {
      throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const atX = lengthOptionIn(at.x, "mm", `${helper} at.x`);
  const atY = lengthOptionIn(at.y, "mm", `${helper} at.y`);
  const widthMm = options.width !== undefined ? lengthOptionIn(options.width, "mm", `${helper} width`) : undefined;
  const maxHeightMm = options.maxHeight !== undefined ? lengthOptionIn(options.maxHeight, "mm", `${helper} maxHeight`) : undefined;
  const columnGapMm = options.columnGap !== undefined ? lengthOptionIn(options.columnGap, "mm", `${helper} columnGap`) : undefined;
  const textSizeMm = options.textSize !== undefined ? lengthOptionIn(options.textSize, "mm", `${helper} textSize`) : 2.0;

  const bindQuantities = options.bindQuantities !== false;
  const { sheetId, unitSystem, modelQuantities } = onWorking(ctx, helper, (model) => ({
    sheetId: resolveSheetId(model, sheet, helper),
    unitSystem: unitSystemOf(model),
    modelQuantities: bindQuantities ? extractCivilNarrativeQuantities(model) : {},
  }));

  const mergedQuantities: CivilNarrativeQuantities = {
    ...modelQuantities,
    ...(options.quantities ?? {}),
  };

  let rendered;
  try {
    rendered = renderCivilNarrativeBlock(narrativeId, {
      unitSystem,
      bindQuantities,
      quantities: mergedQuantities,
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.columns !== undefined ? { columns: options.columns } : {}),
      ...(widthMm !== undefined ? { widthMm } : {}),
      ...(maxHeightMm !== undefined ? { maxHeightMm } : {}),
      ...(columnGapMm !== undefined ? { columnGapMm } : {}),
      ...(options.projectName !== undefined ? { projectName: options.projectName } : {}),
      ...(options.preparedBy !== undefined ? { preparedBy: options.preparedBy } : {}),
      ...(options.jurisdictionNote !== undefined ? { jurisdictionNote: options.jurisdictionNote } : {}),
      ...(options.extraNotes !== undefined ? { extraNotes: options.extraNotes } : {}),
      ...(options.graphics !== undefined ? { graphics: options.graphics } : {}),
    });
  } catch (err) {
    throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (rendered.kind === "spec_sheet") {
    const itemId = options.id?.trim() || ctx.id(`civil-${rendered.id}`);
    ctx.edit({
      type: "add_field_block",
      itemId,
      sheetId,
      at: { x: atX, y: atY },
      textSize: textSizeMm,
      block: {
        template: rendered.title,
        title: rendered.title,
        table: rendered.spec,
      },
    });
    return {
      kind: "spec_sheet",
      narrativeId: rendered.id,
      revision: rendered.revision,
      title: rendered.title,
      sheetId,
      itemId,
      atMm: { x: atX, y: atY },
      boundQuantities: rendered.boundQuantities,
    };
  }

  // Table-based narrative (seeding schedule or certification block) -> static schedule placed with top-left at `at`
  const viewId = documents.staticTable(ctx, {
    ...(options.id?.trim() ? { id: options.id.trim() } : {}),
    name: (options.tableName?.trim() || rendered.title).slice(0, 100),
    columns: rendered.columns.map((c) => ({
      key: c.key,
      label: c.label,
      ...(c.align !== undefined ? { align: c.align } : {}),
      ...(c.widthMm !== undefined ? { widthMm: c.widthMm } : {}),
    })),
    rows: rendered.rows.map((row) => ({ ...row })),
    footerNotes: [...rendered.footerNotes],
    ...(options.graphics !== undefined ? { graphics: options.graphics } : {}),
  });

  const printed = documents.printedSize(ctx, viewId);
  const viewportId = ctx.id("vp");
  ctx.edit({
    type: "place_viewport",
    viewportId,
    sheetId,
    viewId,
    center: {
      x: Math.round((atX + printed.widthMm * 0.5) * 100) / 100,
      y: Math.round((atY + printed.heightMm * 0.5) * 100) / 100,
    },
  });

  return {
    kind: "table",
    narrativeId: rendered.id,
    revision: rendered.revision,
    title: rendered.title,
    sheetId,
    viewId,
    viewportId,
    atMm: { x: atX, y: atY },
    paperWidthMm: printed.widthMm,
    paperHeightMm: printed.heightMm,
    boundQuantities: rendered.boundQuantities,
  };
}
