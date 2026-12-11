import {
  MATERIAL_BOTTOM_ID_KEY,
  MATERIAL_EXTERIOR_ID_KEY,
  MATERIAL_ID_KEY,
  MATERIAL_INTERIOR_ID_KEY,
  MATERIAL_LAYER_SET_KEY,
  MATERIAL_PATTERNS,
  MATERIAL_TOP_ID_KEY,
  allMaterialLayerSets,
  allMaterials,
  asElementId,
  assemblyThermalSummary,
  boxOf,
  containsPoint,
  elementsOfKind,
  layerSetThicknessMm,
  materialLayerSetOf,
  materialOf,
  partVisualAssetSchema,
  spaceOutlines,
  type Discipline,
  type MaterialDef,
  type MaterialLayer,
  type MaterialLayerSet,
  type MaterialPattern,
  type MaterialTextureMaps,
  type ModelState,
  type PartTypeDefinition,
  type PartVisualAsset,
  type Room,
  type Space,
  type Vec2,
  type View3dCamera,
} from "@permitzip/bim-kernel";
import {
  extractExportScene,
  writeGlb,
  type ExportDetail,
  type ExportMeshScene,
  type ExportScope,
} from "@permitzip/bim-kernel/formats";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking, onWorkingIfAny, sliceOf } from "./working";

/**
 * `rendering`: script-first realistic rendering, PBR materials, visual asset
 * attachment, saved realistic/walkthrough 3D views, and GLB mesh inspection.
 *
 * Every mutation flows through ordinary kernel commands (`set_element_values`,
 * `save_part_types`, `create_view`, `set_3d_view_camera`) so validation,
 * undo, conflict detection, and approval previews stay 100% unified.
 */

/** Element value key overriding which wall face is treated as exterior (`"left"` or `"right"`). */
export const MATERIAL_EXTERIOR_SIDE_KEY = "material.exterior_side";

/** Default walkthrough eye height above the room/space finished floor (1.68 m ≈ 5 ft 6 in). */
const DEFAULT_WALKTHROUGH_EYE_HEIGHT_MM = 1680;
/** Default perspective FOV for architectural realistic views (degrees). */
const DEFAULT_REALISTIC_FOV_DEG = 50;
/** Default perspective FOV for interior eye-level walkthrough views (degrees). */
const DEFAULT_WALKTHROUGH_FOV_DEG = 60;
/** Maximum camera orthoHeightMm accepted by `camera3dSchema`. */
const MAX_CAMERA_MM = 2_000_000;
/** Default base64 character cap so `exportGlbSummary` stays comfortably under `MAX_SCRIPT_REPORT_BYTES` (16 KB). */
const DEFAULT_MAX_GLB_BASE64_CHARS = 12_000;

/** Named 3D atmosphere / time-of-day presets supported by the viewer lighting controller. */
export const LIGHTING_PRESETS = [
  "morning",
  "noon",
  "afternoon",
  "evening",
  "night",
  "night_blackout",
  "night_blackout_90min",
  "no_shadows",
] as const;
export type LightingPreset = (typeof LIGHTING_PRESETS)[number];

/** Plain JSON-serializable summary of a registered `kernel.material` entry including PBR fields. */
export interface RenderingMaterialInfo {
  readonly id: string;
  readonly name: string;
  readonly category?: string;
  readonly color: string;
  readonly roughness?: number;
  readonly metalness?: number;
  readonly opacity?: number;
  readonly pattern?: MaterialPattern;
  readonly reflectance?: number;
  readonly visibleTransmittance?: number;
  readonly clearcoat?: number;
  readonly clearcoatRoughness?: number;
  readonly ior?: number;
  readonly transmission?: number;
  readonly sheen?: number;
  readonly sheenColor?: string;
  readonly emissive?: string;
  readonly emissiveIntensity?: number;
  readonly textures?: MaterialTextureMaps;
}

/** Optional filter for `rendering(ctx).materials(filter)`. */
export interface MaterialFilter {
  /** Restrict to materials with this procedural 3D pattern (`"wood"`, `"glass"`, `"brick"`, …). */
  readonly pattern?: MaterialPattern;
  /** Case-insensitive substring filter over material id, name, category, or pattern. */
  readonly query?: string;
}

/** Per-face material assignments written by `rendering(ctx).setFaceMaterials(...)`. */
export interface FaceMaterialsSpec {
  /** Core / fallback body material (`values["material.id"]`). */
  readonly primary?: string;
  /** Exterior face finish (`values["material.exterior_id"]`). */
  readonly exterior?: string;
  /** Interior face finish (`values["material.interior_id"]`). */
  readonly interior?: string;
  /** Top finish face for horizontal hosts (`values["material.top_id"]`). */
  readonly top?: string;
  /** Bottom / soffit finish face for horizontal hosts (`values["material.bottom_id"]`). */
  readonly bottom?: string;
  /** Explicit wall exterior face override (`values["material.exterior_side"]`). */
  readonly exteriorSide?: "left" | "right";
}

/** High-fidelity visual glTF/GLB asset descriptor attached to an existing `part_type`. */
export interface VisualAssetSpec {
  /** Asset URI (`https://...`, relative `/...`, or `data:model/gltf-binary|gltf+json;base64,...`). */
  readonly uri: string;
  /** Asset format (`"glb"` or `"gltf"`); inferred from `uri` when omitted (default `"glb"`). */
  readonly format?: "glb" | "gltf";
  /** Optional content digest (`sha384:<hex>`, `sha512:<hex>`, or `sha256:<hex>`). */
  readonly digest?: string;
  /** Uniform scale multiplier applied after converting glTF metres to model millimetres (default 1). */
  readonly scale?: number;
  /** Local offset in model millimetres `[x, y, z]` in the part's own frame. */
  readonly offsetMm?: readonly [number, number, number];
  /** Local Euler rotation in degrees `[rx, ry, rz]` applied in the part's frame. */
  readonly rotationDeg?: readonly [number, number, number];
  /** Hint for whether the rendered visual mesh casts shadows (viewer-side option). */
  readonly castShadow?: boolean;
  /** Hint for whether the rendered visual mesh receives shadows (viewer-side option). */
  readonly receiveShadow?: boolean;
}

/** Saved realistic 3D perspective view specification. */
export interface RealisticViewSpec {
  /** Optional explicit view id; generated deterministically via `ctx.id("view3d")` when omitted. */
  readonly id?: string;
  /** Unique view name shown in the Project Browser. */
  readonly name: string;
  /** Camera eye position `[x, y, z]` as typed length `Measure`s. */
  readonly eye: readonly [Measure, Measure, Measure];
  /** Camera look-at target `[x, y, z]` as typed length `Measure`s. */
  readonly target: readonly [Measure, Measure, Measure];
  /** Perspective vertical field of view in degrees (`5–120°`, default `50°`). */
  readonly fovDeg?: number;
  /** Optional atmosphere / time-of-day lighting preset hint (e.g. `"morning"`, `"noon"`, `"evening"`). */
  readonly lightingPreset?: string;
  /** Optional associated level name or id. */
  readonly level?: string;
  /** Optional discipline tag stored on the view (e.g. `"architecture"`, `"mechanical"`). */
  readonly discipline?: string;
}

/** Eye-level walkthrough camera preset centered inside a room or space. */
export interface WalkthroughPresetSpec {
  /** Optional explicit view id; generated deterministically via `ctx.id("view3d")` when omitted. */
  readonly id?: string;
  /** Target room or space element id. */
  readonly roomId?: string;
  /** Target room/space name or number (case-insensitive; used when `roomId` is omitted). */
  readonly roomName?: string;
  /** Saved view name; defaults to `"Walkthrough - <Room Name>"`. */
  readonly name?: string;
  /** Eye height above the room/space floor (typed length `Measure`; default `1.68 m`). */
  readonly eyeHeight?: Measure;
  /** Horizontal look heading in degrees counter-clockwise from `+X` East (default `0°`). */
  readonly lookDirectionDeg?: number;
  /** Optional atmosphere / time-of-day lighting preset hint. */
  readonly lightingPreset?: string;
  /** Perspective vertical field of view in degrees (`5–120°`, default `60°`). */
  readonly fovDeg?: number;
  /** Optional discipline tag stored on the view. */
  readonly discipline?: string;
}

/** Options for `rendering(ctx).exportGlbSummary(opts)`. */
export interface ExportGlbSummaryOptions {
  /** Tessellation detail: `"coarse"`, `"medium"` (default), or `"fine"`. */
  readonly detail?: ExportDetail;
  /** Include base64-encoded GLB bytes in the returned summary (default `true`). */
  readonly includeBase64?: boolean;
  /** Maximum length of `glbBase64` before truncating to stay under script output caps (default `12000`). */
  readonly maxBase64Chars?: number;
  /** Optional subset of element or part-type ids to export (default: whole working model). */
  readonly elementIds?: readonly string[];
  /** Optional level id or name to scope the export. */
  readonly level?: string;
  /** Center the exported mesh horizontally at `(0, 0)` with base at `z = 0`. */
  readonly centerAtOrigin?: boolean;
}

/** Summary of a serialized glTF 2.0 Binary (`.glb`) scene produced from the working model. */
export interface GlbExportSummary {
  readonly bytes: number;
  readonly nodeCount: number;
  readonly materialCount: number;
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly glbBase64: string;
  readonly truncated: boolean;
}

/** Summary returned when `exportGlbSummary({ includeBase64: false })` omits the base64 payload. */
export interface GlbExportSummaryWithoutBase64 {
  readonly bytes: number;
  readonly nodeCount: number;
  readonly materialCount: number;
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly truncated: false;
}

/** Union summary returned when `includeBase64` is a dynamic boolean. */
export interface GlbExportSummaryResult {
  readonly bytes: number;
  readonly nodeCount: number;
  readonly materialCount: number;
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly glbBase64?: string;
  readonly truncated: boolean;
}

/** Plain JSON-serializable summary of a registered `kernel.material_layer_set` assembly. */
export interface RenderingLayerSetInfo {
  readonly id: string;
  readonly name: string;
  readonly totalThicknessMm: number;
  readonly rImperial: number;
  readonly uValueImperial: number;
  readonly exteriorMaterialId?: string;
  readonly interiorMaterialId?: string;
  readonly layers: readonly MaterialLayer[];
}

/** Optional filter for `rendering(ctx).layerSets(filter)`. */
export interface LayerSetFilter {
  /** Case-insensitive substring filter over layer-set id, name, or member material ids. */
  readonly query?: string;
}

/** Strongly-typed script-first rendering API bound to a `ScriptContext`. */
export interface RenderingKit {
  /** Lists registered `kernel.material` entries including full PBR & texture metadata. */
  materials(filter?: MaterialFilter): readonly RenderingMaterialInfo[];
  /** Looks up one registered material by id or case-insensitive name/alias (or `null`). */
  material(id: string): RenderingMaterialInfo | null;
  /** Lists registered `kernel.material_layer_set` assemblies with total thickness, R-value, and exterior/interior finish ids. */
  layerSets(filter?: LayerSetFilter): readonly RenderingLayerSetInfo[];
  /** Validates `materialId` against registered materials and assigns `values["material.id"]`. */
  setMaterial(elementIds: string | readonly string[], materialId: string): void;
  /** Validates `layerSetId` against registered `kernel.material_layer_set` assemblies and assigns (or clears with `null`) `values["material.layer_set"]`. */
  setLayerSet(elementIds: string | readonly string[], layerSetId: string | null): void;
  /** Validates every supplied material id and assigns per-face material keys and/or `material.exterior_side`. */
  setFaceMaterials(elementIds: string | readonly string[], faces: FaceMaterialsSpec): void;
  /** Validates and attaches a glTF/GLB `visualAsset` to an existing `part_type` while preserving all connectors, params, and parametric fallback geometry. */
  attachVisualAsset(partTypeId: string, asset: VisualAssetSpec): void;
  /** Creates a saved realistic perspective 3D view (`visualStyle: "realistic"`) with the specified camera and returns its view id. */
  realisticView(spec: RealisticViewSpec): string;
  /** Computes an eye-level walkthrough camera centered inside a room or space and creates a saved realistic 3D view, returning its view id. */
  walkthroughPreset(spec: WalkthroughPresetSpec): string;
  /** Builds a kernel `ExportMeshScene` and serializes to GLB, omitting base64 when `includeBase64: false`. */
  exportGlbSummary(opts: ExportGlbSummaryOptions & { readonly includeBase64: false }): GlbExportSummaryWithoutBase64;
  /** Builds a kernel `ExportMeshScene` and serializes to GLB, returning byte/node/material counts and capped `glbBase64`. */
  exportGlbSummary(opts?: ExportGlbSummaryOptions & { readonly includeBase64?: true }): GlbExportSummary;
  /** Builds a kernel `ExportMeshScene` and serializes to GLB. */
  exportGlbSummary(opts?: ExportGlbSummaryOptions): GlbExportSummaryResult;
}

const MATERIAL_FILTER_OPTIONS = knownOptionKeys<MaterialFilter>({
  pattern: true,
  query: true,
});

const LAYER_SET_FILTER_OPTIONS = knownOptionKeys<LayerSetFilter>({
  query: true,
});

const FACE_MATERIALS_OPTIONS = knownOptionKeys<FaceMaterialsSpec>({
  primary: true,
  exterior: true,
  interior: true,
  top: true,
  bottom: true,
  exteriorSide: true,
});

const VISUAL_ASSET_OPTIONS = knownOptionKeys<VisualAssetSpec>({
  uri: true,
  format: true,
  digest: true,
  scale: true,
  offsetMm: true,
  rotationDeg: true,
  castShadow: true,
  receiveShadow: true,
});

const REALISTIC_VIEW_OPTIONS = knownOptionKeys<RealisticViewSpec>({
  id: true,
  name: true,
  eye: true,
  target: true,
  fovDeg: true,
  lightingPreset: true,
  level: true,
  discipline: true,
});

const WALKTHROUGH_PRESET_OPTIONS = knownOptionKeys<WalkthroughPresetSpec>({
  id: true,
  roomId: true,
  roomName: true,
  name: true,
  eyeHeight: true,
  lookDirectionDeg: true,
  lightingPreset: true,
  fovDeg: true,
  discipline: true,
});

const EXPORT_GLB_OPTIONS = knownOptionKeys<ExportGlbSummaryOptions>({
  detail: true,
  includeBase64: true,
  maxBase64Chars: true,
  elementIds: true,
  level: true,
  centerAtOrigin: true,
});

const KNOWN_PATTERNS: ReadonlySet<string> = new Set(MATERIAL_PATTERNS);
const KNOWN_DETAILS: ReadonlySet<string> = new Set<ExportDetail>(["coarse", "medium", "fine"]);

function mm(m: Measure, what: string): number {
  if (!m || typeof m !== "object" || m.kind !== "length") {
    throw new ScriptRunError(`${what} must be a length Measure (e.g. units.m(...) or units.ft(...)).`);
  }
  const value = measureIn(m, "mm");
  if (!Number.isFinite(value)) {
    throw new ScriptRunError(`${what} must be a finite length.`);
  }
  return Math.round(value * 1000) / 1000;
}

function tuple3Mm(
  tuple: readonly [Measure, Measure, Measure],
  what: string,
): { readonly x: number; readonly y: number; readonly z: number } {
  if (!Array.isArray(tuple) || tuple.length !== 3) {
    throw new ScriptRunError(`${what} must be a [x, y, z] tuple of three length Measures.`);
  }
  const [mx, my, mz] = tuple;
  return {
    x: mm(mx, `${what}[0] (x)`),
    y: mm(my, `${what}[1] (y)`),
    z: mm(mz, `${what}[2] (z)`),
  };
}

function validFovDeg(fovDeg: number): number {
  if (!Number.isFinite(fovDeg) || fovDeg < 5 || fovDeg > 120) {
    throw new ScriptRunError(`Field of view (${fovDeg}°) must be between 5° and 120°.`);
  }
  return fovDeg;
}

function toMaterialInfo(m: MaterialDef): RenderingMaterialInfo {
  return {
    id: m.id,
    name: m.name,
    ...(m.category !== undefined ? { category: m.category } : {}),
    color: m.color,
    ...(m.roughness !== undefined ? { roughness: m.roughness } : {}),
    ...(m.metalness !== undefined ? { metalness: m.metalness } : {}),
    ...(m.opacity !== undefined ? { opacity: m.opacity } : {}),
    ...(m.pattern !== undefined ? { pattern: m.pattern } : {}),
    ...(m.reflectance !== undefined ? { reflectance: m.reflectance } : {}),
    ...(m.visibleTransmittance !== undefined ? { visibleTransmittance: m.visibleTransmittance } : {}),
    ...(m.clearcoat !== undefined ? { clearcoat: m.clearcoat } : {}),
    ...(m.clearcoatRoughness !== undefined ? { clearcoatRoughness: m.clearcoatRoughness } : {}),
    ...(m.ior !== undefined ? { ior: m.ior } : {}),
    ...(m.transmission !== undefined ? { transmission: m.transmission } : {}),
    ...(m.sheen !== undefined ? { sheen: m.sheen } : {}),
    ...(m.sheenColor !== undefined ? { sheenColor: m.sheenColor } : {}),
    ...(m.emissive !== undefined ? { emissive: m.emissive } : {}),
    ...(m.emissiveIntensity !== undefined ? { emissiveIntensity: m.emissiveIntensity } : {}),
    ...(m.textures !== undefined ? { textures: { ...m.textures } } : {}),
  };
}

function normalizeElementIds(elementIds: string | readonly string[], helper: string): string[] {
  const raw = typeof elementIds === "string" ? [elementIds] : [...elementIds];
  const ids = raw.map((id) => (typeof id === "string" ? id.trim() : "")).filter((id) => id.length > 0);
  if (ids.length === 0) {
    throw new ScriptRunError(`${helper} requires at least one non-empty element id.`);
  }
  return ids;
}

function readRegisteredMaterials(ctx: ScriptContext): readonly MaterialDef[] {
  return onWorkingIfAny(ctx, () => allMaterials()) ?? allMaterials();
}

function lookupMaterial(ctx: ScriptContext, ref: string): MaterialDef | null {
  return onWorkingIfAny(ctx, () => materialOf(ref)) ?? materialOf(ref);
}

function suggestMaterials(query: string, catalog: readonly MaterialDef[], limit = 5): readonly string[] {
  const q = query.trim().toLowerCase();
  const tokens = q.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const scored = catalog.map((m) => {
    const idLow = m.id.toLowerCase();
    const nameLow = m.name.toLowerCase();
    const catLow = (m.category ?? "").toLowerCase();
    const patLow = (m.pattern ?? "").toLowerCase();
    let score = 0;
    if (q && (idLow.includes(q) || nameLow.includes(q))) score += 10;
    for (const tok of tokens) {
      if (idLow.includes(tok)) score += 4;
      if (nameLow.includes(tok)) score += 3;
      if (catLow.includes(tok) || patLow.includes(tok)) score += 2;
    }
    return { id: m.id, score };
  });
  const matched = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((s) => s.id);
  if (matched.length > 0) return matched;
  return catalog.slice(0, limit).map((m) => m.id);
}

function requireMaterial(ctx: ScriptContext, materialId: string, contextLabel: string): MaterialDef {
  if (typeof materialId !== "string" || materialId.trim().length === 0) {
    throw new ScriptRunError(`${contextLabel}: materialId must be a non-empty string.`);
  }
  const found = lookupMaterial(ctx, materialId);
  if (found) return found;
  const catalog = readRegisteredMaterials(ctx);
  if (catalog.length === 0) {
    throw new ScriptRunError(
      `Unknown material "${materialId}" (${contextLabel}): no materials are registered in the active add-ons.`,
    );
  }
  const suggestions = suggestMaterials(materialId, catalog);
  throw new ScriptRunError(
    `Unknown material "${materialId}" (${contextLabel}). Did you mean ${suggestions.map((s) => `"${s}"`).join(", ")}? Call rendering(ctx).materials() to list all ${catalog.length} registered materials.`,
  );
}

function inferVisualAssetFormat(uri: string, explicit?: "glb" | "gltf"): "glb" | "gltf" {
  if (explicit !== undefined) return explicit;
  const trimmed = uri.trim();
  if (/^data:model\/gltf\+json/i.test(trimmed) || /\.gltf(?:[?#]|$)/i.test(trimmed)) {
    return "gltf";
  }
  return "glb";
}

function resolveLevelName(ctx: ScriptContext, levelRef: string): string {
  const trimmed = levelRef.trim();
  if (!trimmed) throw new ScriptRunError("Level must be a non-empty level name or id.");
  return (
    onWorkingIfAny(ctx, (model) => {
      const direct = model.elements[trimmed];
      if (direct?.kind === "level") return direct.name;
      const lower = trimmed.toLowerCase();
      for (const lv of elementsOfKind(model.elements, "level")) {
        if (lv.name.trim().toLowerCase() === lower) return lv.name;
      }
      return trimmed;
    }) ?? trimmed
  );
}

function polygonInteriorCenter(outline: readonly Vec2[]): Vec2 {
  const n = outline.length;
  if (n === 0) return { x: 0, y: 0 };
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    if (!a || !b) continue;
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  let candidate: Vec2;
  if (Math.abs(area2) > 1e-6) {
    candidate = { x: cx / (3 * area2), y: cy / (3 * area2) };
  } else {
    let sx = 0;
    let sy = 0;
    for (const pt of outline) {
      sx += pt.x;
      sy += pt.y;
    }
    candidate = { x: sx / n, y: sy / n };
  }
  if (containsPoint(outline, candidate)) return candidate;

  // Concave polygon fallback: test bounding-box midpoint, then sample horizontal scanlines.
  const b = boxOf(outline);
  const mid: Vec2 = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  if (containsPoint(outline, mid)) return mid;

  let bestPoint: Vec2 = candidate;
  let bestSpan = -1;
  const rows = 7;
  for (let r = 1; r <= rows; r++) {
    const y = b.minY + ((b.maxY - b.minY) * r) / (rows + 1);
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const p1 = outline[i];
      const p2 = outline[(i + 1) % n];
      if (!p1 || !p2) continue;
      if ((p1.y <= y && p2.y > y) || (p2.y <= y && p1.y > y)) {
        const t = (y - p1.y) / (p2.y - p1.y);
        xs.push(p1.x + t * (p2.x - p1.x));
      }
    }
    xs.sort((u, v) => u - v);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = xs[k];
      const x1 = xs[k + 1];
      if (x0 === undefined || x1 === undefined) continue;
      const span = x1 - x0;
      if (span > bestSpan) {
        const probe: Vec2 = { x: (x0 + x1) / 2, y };
        if (containsPoint(outline, probe)) {
          bestSpan = span;
          bestPoint = probe;
        }
      }
    }
  }
  return bestPoint;
}

function levelInfoForRoomOrSpace(
  model: ModelState,
  target: Room | Space,
): { readonly elevationMm: number; readonly levelName?: string } {
  if (target.kind === "space" && target.levelId) {
    const lv = model.elements[target.levelId];
    if (lv?.kind === "level") {
      return { elevationMm: lv.elevationMm, levelName: lv.name };
    }
  }
  const partLevel = target.partition?.level?.trim();
  if (partLevel) {
    const lower = partLevel.toLowerCase();
    for (const lv of elementsOfKind(model.elements, "level")) {
      if (lv.id === partLevel || lv.name.trim().toLowerCase() === lower) {
        return { elevationMm: lv.elevationMm, levelName: lv.name };
      }
    }
    return { elevationMm: 0, levelName: partLevel };
  }
  return { elevationMm: 0 };
}

function roomOrSpaceLabel(target: Room | Space): string {
  const name = target.name.trim();
  const num = target.number.trim();
  if (name && num) return `${num} ${name}`;
  return name || num || target.id;
}

function findRoomOrSpace(
  ctx: ScriptContext,
  model: ModelState,
  roomId?: string,
  roomName?: string,
): Room | Space {
  const slice = sliceOf(ctx);
  const partialHint =
    slice && !slice.complete ? ' Add "room" and/or "space" to reads.kinds and run again.' : "";
  if (roomId !== undefined) {
    const id = roomId.trim();
    const direct = model.elements[id];
    if (!direct) {
      throw new ScriptRunError(`Room or space "${roomId}" was not found in the working model.${partialHint}`);
    }
    if (direct.kind !== "room" && direct.kind !== "space") {
      throw new ScriptRunError(`Element "${roomId}" is a ${direct.kind}, not a room or space.`);
    }
    return direct;
  }

  const wanted = (roomName ?? "").trim().toLowerCase();
  if (!wanted) {
    throw new ScriptRunError("rendering.walkthroughPreset requires either roomId or roomName.");
  }

  const candidates: Array<Room | Space> = [
    ...elementsOfKind(model.elements, "room"),
    ...elementsOfKind(model.elements, "space"),
  ];
  const exact = candidates.filter((el) => {
    const nameLow = el.name.trim().toLowerCase();
    const numLow = el.number.trim().toLowerCase();
    const fullLow = roomOrSpaceLabel(el).toLowerCase();
    return nameLow === wanted || numLow === wanted || fullLow === wanted;
  });
  if (exact.length === 1 && exact[0]) return exact[0];
  if (exact.length > 1) {
    throw new ScriptRunError(
      `${exact.length} rooms/spaces match "${roomName}" (${exact.map((e) => e.id).join(", ")}). Pass roomId to disambiguate.`,
    );
  }

  const partial = candidates.filter((el) => roomOrSpaceLabel(el).toLowerCase().includes(wanted));
  if (partial.length === 1 && partial[0]) return partial[0];
  if (partial.length > 1) {
    throw new ScriptRunError(
      `${partial.length} rooms/spaces partially match "${roomName}" (${partial.map((e) => `${e.id} "${roomOrSpaceLabel(e)}"`).join(", ")}). Pass roomId to disambiguate.`,
    );
  }

  const available = candidates
    .slice(0, 8)
    .map((e) => `${e.id} ("${roomOrSpaceLabel(e)}")`)
    .join(", ");
  throw new ScriptRunError(
    `No room or space named "${roomName}" was found${available ? ` (available: ${available})` : ""}.${partialHint}`,
  );
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Pure-JS base64 encoder safe in both Node and restricted script sandboxes. */
function bytesToBase64(bytes: Uint8Array): string {
  const maybeBuffer = (globalThis as { readonly Buffer?: { from(input: Uint8Array): { toString(enc: "base64"): string } } }).Buffer;
  if (maybeBuffer && typeof maybeBuffer.from === "function") {
    return maybeBuffer.from(bytes).toString("base64");
  }
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < len ? (bytes[i + 1] ?? 0) : 0;
    const b2 = i + 2 < len ? (bytes[i + 2] ?? 0) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >> 18) & 0x3f] ?? "";
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f] ?? "";
    out += i + 1 < len ? (BASE64_ALPHABET[(triple >> 6) & 0x3f] ?? "") : "=";
    out += i + 2 < len ? (BASE64_ALPHABET[triple & 0x3f] ?? "") : "=";
  }
  return out;
}

/**
 * Create a script-first `rendering` kit bound to the active `ScriptContext`.
 *
 * Exposes PBR material inspection, validated primary and per-face material assignment,
 * visual glTF/GLB asset attachment on part types, realistic perspective and room-centered
 * walkthrough 3D views, and GLB mesh export summaries.
 */
function createRenderingKit(ctx: ScriptContext): RenderingKit {
  function materials(filter?: MaterialFilter): readonly RenderingMaterialInfo[] {
    if (filter !== undefined) {
      assertKnownOptions(filter, MATERIAL_FILTER_OPTIONS, "rendering.materials");
      if (filter.pattern !== undefined && !KNOWN_PATTERNS.has(filter.pattern)) {
        throw new ScriptRunError(
          `Unknown material pattern "${String(filter.pattern)}". Use one of ${MATERIAL_PATTERNS.join(", ")}.`,
        );
      }
    }
    const query = filter?.query?.trim().toLowerCase() ?? "";
    const all = readRegisteredMaterials(ctx);
    return all
      .filter((m) => {
        if (filter?.pattern !== undefined && m.pattern !== filter.pattern) return false;
        if (query) {
          const hay = `${m.id} ${m.name} ${m.category ?? ""} ${m.pattern ?? ""}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .map(toMaterialInfo);
  }

  function material(id: string): RenderingMaterialInfo | null {
    const found = lookupMaterial(ctx, id);
    return found ? toMaterialInfo(found) : null;
  }

  function toLayerSetInfo(set: MaterialLayerSet): RenderingLayerSetInfo {
    const thermal = assemblyThermalSummary(set);
    const outer = set.layers[0]?.materialId;
    const inner = set.layers[set.layers.length - 1]?.materialId;
    return {
      id: set.id,
      name: set.name ?? set.id,
      totalThicknessMm: Math.round(layerSetThicknessMm(set) * 100) / 100,
      rImperial: Math.round(thermal.rImperial * 100) / 100,
      uValueImperial: Math.round(thermal.uValueImperial * 1000) / 1000,
      ...(outer ? { exteriorMaterialId: outer } : {}),
      ...(inner ? { interiorMaterialId: inner } : {}),
      layers: set.layers,
    };
  }

  function layerSets(filter?: LayerSetFilter): readonly RenderingLayerSetInfo[] {
    if (filter !== undefined) {
      assertKnownOptions(filter, LAYER_SET_FILTER_OPTIONS, "rendering.layerSets");
    }
    const query = filter?.query?.trim().toLowerCase() ?? "";
    const list = allMaterialLayerSets();
    const out: RenderingLayerSetInfo[] = [];
    for (const set of list) {
      if (query) {
        const hay = `${set.id} ${set.name ?? ""} ${set.layers.map((l) => l.materialId).join(" ")}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      out.push(toLayerSetInfo(set));
    }
    return out;
  }

  function setMaterial(elementIds: string | readonly string[], materialId: string): void {
    const ids = normalizeElementIds(elementIds, "rendering.setMaterial");
    const resolved = requireMaterial(ctx, materialId, "rendering.setMaterial");
    ctx.edit({
      type: "set_element_values",
      elementIds: ids,
      values: { [MATERIAL_ID_KEY]: resolved.id },
    });
  }

  function setLayerSet(elementIds: string | readonly string[], layerSetId: string | null): void {
    const ids = normalizeElementIds(elementIds, "rendering.setLayerSet");
    if (layerSetId === null) {
      ctx.edit({
        type: "set_element_values",
        elementIds: ids,
        values: { [MATERIAL_LAYER_SET_KEY]: null },
      });
      return;
    }
    const trimmed = layerSetId.trim();
    if (!trimmed) {
      throw new ScriptRunError("rendering.setLayerSet requires a non-empty layerSetId or null.");
    }
    const found = materialLayerSetOf(trimmed);
    if (!found) {
      const available = allMaterialLayerSets()
        .slice(0, 12)
        .map((s) => s.id)
        .join(", ");
      throw new ScriptRunError(
        `rendering.setLayerSet: unknown layer set "${layerSetId}". Registered layer sets include: ${available || "(none)"}.`,
      );
    }
    ctx.edit({
      type: "set_element_values",
      elementIds: ids,
      values: { [MATERIAL_LAYER_SET_KEY]: found.id },
    });
  }

  function setFaceMaterials(elementIds: string | readonly string[], faces: FaceMaterialsSpec): void {
    assertKnownOptions(faces, FACE_MATERIALS_OPTIONS, "rendering.setFaceMaterials");
    const ids = normalizeElementIds(elementIds, "rendering.setFaceMaterials");
    const values: Record<string, string> = {};

    if (faces.primary !== undefined) {
      values[MATERIAL_ID_KEY] = requireMaterial(ctx, faces.primary, "rendering.setFaceMaterials.primary").id;
    }
    if (faces.exterior !== undefined) {
      values[MATERIAL_EXTERIOR_ID_KEY] = requireMaterial(ctx, faces.exterior, "rendering.setFaceMaterials.exterior").id;
    }
    if (faces.interior !== undefined) {
      values[MATERIAL_INTERIOR_ID_KEY] = requireMaterial(ctx, faces.interior, "rendering.setFaceMaterials.interior").id;
    }
    if (faces.top !== undefined) {
      values[MATERIAL_TOP_ID_KEY] = requireMaterial(ctx, faces.top, "rendering.setFaceMaterials.top").id;
    }
    if (faces.bottom !== undefined) {
      values[MATERIAL_BOTTOM_ID_KEY] = requireMaterial(ctx, faces.bottom, "rendering.setFaceMaterials.bottom").id;
    }
    if (faces.exteriorSide !== undefined) {
      if (faces.exteriorSide !== "left" && faces.exteriorSide !== "right") {
        throw new ScriptRunError(
          `rendering.setFaceMaterials.exteriorSide must be "left" or "right" (got "${String(faces.exteriorSide)}").`,
        );
      }
      values[MATERIAL_EXTERIOR_SIDE_KEY] = faces.exteriorSide;
    }

    if (Object.keys(values).length === 0) {
      throw new ScriptRunError(
        "rendering.setFaceMaterials requires at least one of primary, exterior, interior, top, bottom, or exteriorSide.",
      );
    }

    ctx.edit({
      type: "set_element_values",
      elementIds: ids,
      values,
    });
  }

  function attachVisualAsset(partTypeId: string, asset: VisualAssetSpec): void {
    assertKnownOptions(asset, VISUAL_ASSET_OPTIONS, "rendering.attachVisualAsset");
    const cleanId = typeof partTypeId === "string" ? partTypeId.trim() : "";
    if (!cleanId) {
      throw new ScriptRunError("rendering.attachVisualAsset requires a non-empty partTypeId.");
    }
    if (asset.castShadow !== undefined && typeof asset.castShadow !== "boolean") {
      throw new ScriptRunError("rendering.attachVisualAsset: castShadow must be a boolean.");
    }
    if (asset.receiveShadow !== undefined && typeof asset.receiveShadow !== "boolean") {
      throw new ScriptRunError("rendering.attachVisualAsset: receiveShadow must be a boolean.");
    }

    const candidate = {
      format: inferVisualAssetFormat(asset.uri, asset.format),
      uri: asset.uri,
      ...(asset.digest !== undefined ? { digest: asset.digest } : {}),
      ...(asset.scale !== undefined ? { scale: asset.scale } : {}),
      ...(asset.offsetMm !== undefined ? { offsetMm: [...asset.offsetMm] } : {}),
      ...(asset.rotationDeg !== undefined ? { rotationDeg: [...asset.rotationDeg] } : {}),
    };
    const parsed = partVisualAssetSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      throw new ScriptRunError(
        `Invalid visualAsset for part type "${cleanId}": ${path}${issue?.message ?? "schema validation failed"}`,
      );
    }
    const visualAsset: PartVisualAsset = parsed.data;

    const existing = onWorking(ctx, "rendering.attachVisualAsset", (model) => {
      const el = model.elements[cleanId];
      if (!el) {
        const slice = sliceOf(ctx);
        const hint = slice && !slice.complete ? ' Add "part_type" to reads.kinds or include the id in reads.ids.' : "";
        throw new ScriptRunError(`Part type "${cleanId}" was not found in the working model.${hint}`);
      }
      if (el.kind !== "part_type") {
        throw new ScriptRunError(`Element "${cleanId}" is a ${el.kind}, not a part_type.`);
      }
      return el;
    });

    const updatedDefinition: PartTypeDefinition = {
      ...existing.definition,
      visualAsset,
    };

    ctx.edit({
      type: "save_part_types",
      label: `Attach visual asset to ${existing.definition.typeName}`,
      types: [{ typeId: existing.id, definition: updatedDefinition }],
    });
  }

  function realisticView(spec: RealisticViewSpec): string {
    assertKnownOptions(spec, REALISTIC_VIEW_OPTIONS, "rendering.realisticView");
    const cleanName = typeof spec.name === "string" ? spec.name.trim() : "";
    if (!cleanName) {
      throw new ScriptRunError("rendering.realisticView requires a non-empty view name.");
    }
    if (spec.lightingPreset !== undefined && (typeof spec.lightingPreset !== "string" || spec.lightingPreset.trim().length === 0)) {
      throw new ScriptRunError("rendering.realisticView: lightingPreset must be a non-empty string when provided.");
    }
    const eye = tuple3Mm(spec.eye, "rendering.realisticView eye");
    const target = tuple3Mm(spec.target, "rendering.realisticView target");
    const dx = target.x - eye.x;
    const dy = target.y - eye.y;
    const dz = target.z - eye.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1) {
      throw new ScriptRunError("rendering.realisticView: camera eye and target must be separated by at least 1 mm.");
    }
    const fovDeg = validFovDeg(spec.fovDeg ?? DEFAULT_REALISTIC_FOV_DEG);
    const up = Math.abs(dz / dist) > 0.999 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
    const orthoHeightMm = Math.min(
      MAX_CAMERA_MM,
      Math.max(1000, Math.round(2 * dist * Math.tan(((fovDeg * Math.PI) / 180) / 2))),
    );
    const camera: View3dCamera = { eye, target, up, fovDeg, orthoHeightMm };

    const viewId = spec.id?.trim() || ctx.id("view3d");
    const resolvedLevel = spec.level !== undefined ? resolveLevelName(ctx, spec.level) : undefined;

    ctx.edit({
      type: "create_view",
      viewId,
      name: cleanName,
      viewType: "three_d",
      props: {
        visualStyle: "realistic",
        projection: "perspective",
        detailLevel: "fine",
        cropView: false,
        showCropBox: false,
        ...(resolvedLevel ? { level: resolvedLevel } : {}),
        ...(spec.discipline ? { discipline: spec.discipline as Discipline } : {}),
      },
    });
    ctx.edit({
      type: "set_3d_view_camera",
      viewId,
      camera,
      projection: "perspective",
    });

    return viewId;
  }

  function walkthroughPreset(spec: WalkthroughPresetSpec): string {
    assertKnownOptions(spec, WALKTHROUGH_PRESET_OPTIONS, "rendering.walkthroughPreset");
    if (spec.roomId === undefined && spec.roomName === undefined) {
      throw new ScriptRunError("rendering.walkthroughPreset requires either roomId or roomName.");
    }
    const eyeHeightMm =
      spec.eyeHeight !== undefined
        ? mm(spec.eyeHeight, "rendering.walkthroughPreset eyeHeight")
        : DEFAULT_WALKTHROUGH_EYE_HEIGHT_MM;
    if (eyeHeightMm <= 0) {
      throw new ScriptRunError("rendering.walkthroughPreset: eyeHeight must be greater than zero.");
    }
    const lookDirectionDeg = spec.lookDirectionDeg ?? 0;
    if (!Number.isFinite(lookDirectionDeg)) {
      throw new ScriptRunError("rendering.walkthroughPreset: lookDirectionDeg must be a finite number of degrees.");
    }

    const plan = onWorking(ctx, "rendering.walkthroughPreset", (model) => {
      const targetEl = findRoomOrSpace(ctx, model, spec.roomId, spec.roomName);
      const outline: readonly Vec2[] =
        targetEl.kind === "room"
          ? targetEl.outline
          : (spaceOutlines(model.elements, targetEl)[0] ?? []);
      if (outline.length < 3) {
        throw new ScriptRunError(
          `Room/space "${roomOrSpaceLabel(targetEl)}" (${targetEl.id}) has no floor outline polygon to place a walkthrough camera inside.`,
        );
      }
      const center = polygonInteriorCenter(outline);
      const bounds = boxOf(outline);
      const spanMm = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
      const lookDistMm = Math.max(1500, Math.min(10_000, spanMm * 0.45));
      const { elevationMm, levelName } = levelInfoForRoomOrSpace(model, targetEl);
      const label = roomOrSpaceLabel(targetEl);
      return { center, lookDistMm, elevationMm, levelName, label };
    });

    const eyeZMm = plan.elevationMm + eyeHeightMm;
    const rad = (lookDirectionDeg * Math.PI) / 180;
    const targetXMm = plan.center.x + Math.cos(rad) * plan.lookDistMm;
    const targetYMm = plan.center.y + Math.sin(rad) * plan.lookDistMm;
    const viewName = spec.name?.trim() || `Walkthrough - ${plan.label}`;

    return realisticView({
      ...(spec.id !== undefined ? { id: spec.id } : {}),
      name: viewName,
      eye: [measure("length", plan.center.x, "mm"), measure("length", plan.center.y, "mm"), measure("length", eyeZMm, "mm")],
      target: [measure("length", targetXMm, "mm"), measure("length", targetYMm, "mm"), measure("length", eyeZMm, "mm")],
      fovDeg: spec.fovDeg ?? DEFAULT_WALKTHROUGH_FOV_DEG,
      ...(spec.lightingPreset !== undefined ? { lightingPreset: spec.lightingPreset } : {}),
      ...(plan.levelName !== undefined ? { level: plan.levelName } : {}),
      ...(spec.discipline !== undefined ? { discipline: spec.discipline } : {}),
    });
  }

  function exportGlbSummary(opts: ExportGlbSummaryOptions & { readonly includeBase64: false }): GlbExportSummaryWithoutBase64;
  function exportGlbSummary(opts?: ExportGlbSummaryOptions & { readonly includeBase64?: true }): GlbExportSummary;
  function exportGlbSummary(opts?: ExportGlbSummaryOptions): GlbExportSummaryResult;
  function exportGlbSummary(opts?: ExportGlbSummaryOptions): GlbExportSummaryResult {
    if (opts !== undefined) {
      assertKnownOptions(opts, EXPORT_GLB_OPTIONS, "rendering.exportGlbSummary");
    }
    const detail: ExportDetail = opts?.detail ?? "medium";
    if (!KNOWN_DETAILS.has(detail)) {
      throw new ScriptRunError(
        `rendering.exportGlbSummary: detail must be "coarse", "medium", or "fine" (got "${String(detail)}").`,
      );
    }
    const includeBase64 = opts?.includeBase64 !== false;
    const maxBase64Chars = opts?.maxBase64Chars ?? DEFAULT_MAX_GLB_BASE64_CHARS;
    if (!Number.isFinite(maxBase64Chars) || maxBase64Chars < 0 || !Number.isInteger(maxBase64Chars)) {
      throw new ScriptRunError("rendering.exportGlbSummary: maxBase64Chars must be a non-negative integer.");
    }
    if (opts?.elementIds !== undefined && opts?.level !== undefined) {
      throw new ScriptRunError("rendering.exportGlbSummary: pass either elementIds or level, not both.");
    }

    let scope: ExportScope;
    if (opts?.elementIds !== undefined) {
      const ids = normalizeElementIds(opts.elementIds, "rendering.exportGlbSummary.elementIds");
      scope = { kind: "elements", ids: ids.map(asElementId) };
    } else if (opts?.level !== undefined) {
      scope = { kind: "level", levelId: asElementId(levelOf(ctx, opts.level, "Export level")) };
    } else {
      scope = { kind: "model" };
    }

    return onWorking(ctx, "rendering.exportGlbSummary", (model) => {
      const scene: ExportMeshScene = extractExportScene(model, scope, {
        detail,
        ...(opts?.centerAtOrigin !== undefined ? { centerAtOrigin: opts.centerAtOrigin } : {}),
      });
      const glbBytes = writeGlb(scene);
      const baseSummary = {
        bytes: glbBytes.byteLength,
        nodeCount: scene.nodes.length,
        materialCount: scene.materials.length,
        triangleCount: scene.triangleCount,
        vertexCount: scene.vertexCount,
      };
      if (!includeBase64) {
        return { ...baseSummary, truncated: false };
      }
      const fullBase64 = bytesToBase64(glbBytes);
      const truncated = fullBase64.length > maxBase64Chars;
      const glbBase64 = truncated ? fullBase64.slice(0, maxBase64Chars) : fullBase64;
      return {
        ...baseSummary,
        glbBase64,
        truncated,
      };
    });
  }

  return {
    materials,
    material,
    layerSets,
    setMaterial,
    setLayerSet,
    setFaceMaterials,
    attachVisualAsset,
    realisticView,
    walkthroughPreset,
    exportGlbSummary,
  };
}

export interface RenderingNamespace {
  (ctx: ScriptContext): RenderingKit;
  materials(ctx: ScriptContext, filter?: MaterialFilter): readonly RenderingMaterialInfo[];
  material(ctx: ScriptContext, id: string): RenderingMaterialInfo | null;
  layerSets(ctx: ScriptContext, filter?: LayerSetFilter): readonly RenderingLayerSetInfo[];
  setMaterial(ctx: ScriptContext, elementIds: string | readonly string[], materialId: string): void;
  setLayerSet(ctx: ScriptContext, elementIds: string | readonly string[], layerSetId: string | null): void;
  setFaceMaterials(ctx: ScriptContext, elementIds: string | readonly string[], faces: FaceMaterialsSpec): void;
  attachVisualAsset(ctx: ScriptContext, partTypeId: string, asset: VisualAssetSpec): void;
  realisticView(ctx: ScriptContext, spec: RealisticViewSpec): string;
  walkthroughPreset(ctx: ScriptContext, spec: WalkthroughPresetSpec): string;
  exportGlbSummary(ctx: ScriptContext, opts: ExportGlbSummaryOptions & { readonly includeBase64: false }): GlbExportSummaryWithoutBase64;
  exportGlbSummary(ctx: ScriptContext, opts?: ExportGlbSummaryOptions & { readonly includeBase64?: true }): GlbExportSummary;
  exportGlbSummary(ctx: ScriptContext, opts?: ExportGlbSummaryOptions): GlbExportSummaryResult;
}

/**
 * Script-first photorealistic rendering kit.
 *
 * Works both as a standard kit namespace (`rendering.materials(ctx)`,
 * `rendering.setLayerSet(ctx, ...)`, `rendering.setFaceMaterials(ctx, ...)`, `rendering.realisticView(ctx, ...)`)
 * and as a bound factory (`rendering(ctx).materials()`).
 */
export const rendering: RenderingNamespace = Object.assign(createRenderingKit, {
  materials(ctx: ScriptContext, filter?: MaterialFilter): readonly RenderingMaterialInfo[] {
    return createRenderingKit(ctx).materials(filter);
  },
  material(ctx: ScriptContext, id: string): RenderingMaterialInfo | null {
    return createRenderingKit(ctx).material(id);
  },
  layerSets(ctx: ScriptContext, filter?: LayerSetFilter): readonly RenderingLayerSetInfo[] {
    return createRenderingKit(ctx).layerSets(filter);
  },
  setMaterial(ctx: ScriptContext, elementIds: string | readonly string[], materialId: string): void {
    createRenderingKit(ctx).setMaterial(elementIds, materialId);
  },
  setLayerSet(ctx: ScriptContext, elementIds: string | readonly string[], layerSetId: string | null): void {
    createRenderingKit(ctx).setLayerSet(elementIds, layerSetId);
  },
  setFaceMaterials(ctx: ScriptContext, elementIds: string | readonly string[], faces: FaceMaterialsSpec): void {
    createRenderingKit(ctx).setFaceMaterials(elementIds, faces);
  },
  attachVisualAsset(ctx: ScriptContext, partTypeId: string, asset: VisualAssetSpec): void {
    createRenderingKit(ctx).attachVisualAsset(partTypeId, asset);
  },
  realisticView(ctx: ScriptContext, spec: RealisticViewSpec): string {
    return createRenderingKit(ctx).realisticView(spec);
  },
  walkthroughPreset(ctx: ScriptContext, spec: WalkthroughPresetSpec): string {
    return createRenderingKit(ctx).walkthroughPreset(spec);
  },
  exportGlbSummary(ctx: ScriptContext, opts?: ExportGlbSummaryOptions): GlbExportSummaryResult {
    return createRenderingKit(ctx).exportGlbSummary(opts);
  },
}) as RenderingNamespace;
