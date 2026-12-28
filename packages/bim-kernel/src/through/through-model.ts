import { asCeiling } from "../ceilings/read";
import { organizationOf } from "../organization/model";
import { phaseStandingOf } from "../organization/standing";
import { isStudSpaceLayer, layerBandsMm, layerSetOf, layerToleranceMm } from "../elements/material-layers";
import { materialIn } from "../materials";
import { bindingFaceRow } from "../surfaces/faces";
import type { BimElement, MaterialLayer, ModelState } from "../types";
import type { Point3 } from "../view3d";
import { bodyPlanBoxes, bodySpans, lineBodyOf, longPieceAcross, NO_BODY_KINDS, type LineBody } from "./body-line";
import { elementWords } from "./element-words";

/**
 * What a straight line goes through, in order: each element's body with where
 * the line enters and leaves it, and the material layers it crosses there.
 *
 * Only what the model holds. Layers the model doesn't place are listed with
 * the reason (`layersMissing`), never in a guessed order. World millimetres.
 */

/** A stated layer, wherever it lies. */
export interface StatedLayer {
  readonly materialId: string;
  /** The material's own name. Null when the model has none for it. */
  readonly name: string | null;
  readonly color: string | null;
  readonly function: string | null;
  /** Its stated thickness, straight through it. */
  readonly thicknessMm: number;
  /** Members with space between them, so other things can stand in it. */
  readonly hollow: boolean;
}

/** A layer where the line crosses it. */
export interface CrossedLayer extends StatedLayer {
  /** Along the line from its start. */
  readonly fromMm: number;
  readonly toMm: number;
}

/**
 * Why an element's layers aren't placed. `none`: it states none. `side`: nothing says which face the first is on.
 * `thickness`: they don't add up to its body. `shape`: layers of this kind or form of element have no stated place.
 */
export type LayersMissing = "none" | "side" | "thickness" | "shape";

export interface CrossedElement {
  readonly elementId: string;
  readonly kind: string;
  /** Its own name, and its size in the project's units. */
  readonly name: string;
  readonly size: string | null;
  /** Along the line from its start. `toMm` null: its body isn't closed, so nothing says where the line leaves it. */
  readonly fromMm: number;
  readonly toMm: number | null;
  /** The layers crossed between `fromMm` and `toMm`, in the line's order. Empty when `layersMissing` says why. */
  readonly layers: readonly CrossedLayer[];
  readonly layersMissing: LayersMissing | null;
  /** The layers it states when they can't be placed, as stored: no order through the element is implied. */
  readonly statedLayers: readonly StatedLayer[];
}

export interface ThroughLine {
  readonly from: Point3;
  /** Which way the line runs. Any length above 0. */
  readonly direction: Point3;
  /** How far it runs. Default 2 m. */
  readonly reachMm?: number;
  /** Only these elements, as they are, from a caller that already knows what stands near. Default: every body near the line that stands in the active phase, shown in some view or not. */
  readonly ids?: Iterable<string>;
}

export const THROUGH_REACH_MM = 2000;
const COMPLETE = "pf-complete";
const NO_BODY: ReadonlySet<string> = new Set(NO_BODY_KINDS);

const isDeleted = (el: BimElement): boolean => "deleted" in el && el.deleted === true;

/** The bodies among `ids`, or among all that a plan box around the line meets those that stand in the active phase. What a view or a group hides is still in the model. */
export function bodiesNear(model: ModelState, a: Point3, b: Point3, ids?: Iterable<string>, marginMm = 0): { readonly el: BimElement; readonly body: LineBody }[] {
  const [minX, maxX] = [Math.min(a.x, b.x) - marginMm, Math.max(a.x, b.x) + marginMm];
  const [minY, maxY] = [Math.min(a.y, b.y) - marginMm, Math.max(a.y, b.y) + marginMm];
  const [minZ, maxZ] = [Math.min(a.z, b.z) - marginMm, Math.max(a.z, b.z) + marginMm];
  const near = ids ?? bodyPlanBoxes(model).filter((box) => box.maxX >= minX && box.minX <= maxX && box.maxY >= minY && box.minY <= maxY).map((box) => box.id);
  const standing = ids ? null : phaseStandingOf(model, { phaseId: organizationOf(model).activePhaseId, phaseFilterId: COMPLETE });
  const out: { el: BimElement; body: LineBody }[] = [];
  for (const id of new Set(near)) {
    const el = model.elements[id];
    if (!el || isDeleted(el) || NO_BODY.has(el.kind) || standing?.of(el) === "absent") continue;
    const body = lineBodyOf(model, id);
    if (!body || body.max.x < minX || body.min.x > maxX || body.max.y < minY || body.min.y > maxY || body.max.z < minZ || body.min.z > maxZ) continue;
    out.push({ el, body });
  }
  return out;
}

function stated(model: ModelState, layer: MaterialLayer): StatedLayer {
  const material = materialIn(model.elements, layer.materialId);
  return {
    materialId: layer.materialId,
    name: material?.name ?? null,
    color: material?.color ?? null,
    function: layer.function ?? null,
    thicknessMm: layer.thicknessMm,
    hollow: isStudSpaceLayer(model.elements, layer),
  };
}

/** A layer between two depths, both from the face or the line `depthAt` measures from. */
interface Band {
  readonly layer: MaterialLayer;
  readonly lo: number;
  readonly hi: number;
}

interface Placed {
  readonly bands: readonly Band[];
  /** How deep a point lies, along the way the layers run. Straight along any straight line. */
  depthAt(p: Point3): number;
}

/** Layers may add up to a little less than the body (`layerToleranceMm`), so the outermost ones reach its faces. */
function toFaces(bands: readonly Band[]): Band[] {
  return [...bands].sort((a, b) => a.lo - b.lo).map((band, i, all) => ({ ...band, lo: i === 0 ? -Infinity : band.lo, hi: i === all.length - 1 ? Infinity : band.hi }));
}

const noLayers = (layersMissing: LayersMissing) => ({ layersMissing });

function placeUpright(model: ModelState, el: Extract<BimElement, { kind: "wall" }>): Placed | { readonly layersMissing: LayersMissing } {
  if (el.placement?.kind === "path") return noLayers("shape");
  const placed = layerBandsMm(model.elements, el, el.thickness);
  if (!placed) {
    const total = (layerSetOf(model.elements, el)?.layers ?? []).reduce((sum, l) => sum + l.thicknessMm, 0);
    return noLayers(Math.abs(total - el.thickness) > layerToleranceMm(el.thickness) ? "thickness" : "side");
  }
  const { bands, sided } = placed;
  // As thick from both faces, but of other materials: which is which can't be said without a side.
  if (!sided && bands.some((band, i) => band.layer.materialId !== bands[bands.length - 1 - i]?.layer.materialId)) return noLayers("side");
  const [dx, dy] = [el.end.x - el.start.x, el.end.y - el.start.y];
  const long = Math.hypot(dx, dy);
  if (long < 1e-6) return noLayers("shape");
  return {
    bands: toFaces(bands.map(({ layer, outerMm, innerMm }) => ({ layer, lo: Math.min(outerMm, innerMm), hi: Math.max(outerMm, innerMm) }))),
    depthAt: (p) => ((p.x - el.start.x) * -dy + (p.y - el.start.y) * dx) / long,
  };
}

/** A flat element's layers are listed top first, and run down from its top face. */
function placeFlat(model: ModelState, el: BimElement, layers: readonly MaterialLayer[], at: Point3): Placed | { readonly layersMissing: LayersMissing } {
  const row = bindingFaceRow(el.kind);
  if (!row || row.role === "ceiling" || asCeiling(el)) return noLayers("shape");
  const here = row.faceAt(el, model.elements, at);
  if (!here) return noLayers("shape");
  const thick = here.top - here.underside;
  const total = layers.reduce((sum, l) => sum + l.thicknessMm, 0);
  if (Math.abs(total - thick) > layerToleranceMm(thick)) return noLayers("thickness");
  let depth = 0;
  const bands = layers.map((layer) => {
    const lo = depth;
    depth += layer.thicknessMm;
    return { layer, lo, hi: depth };
  });
  return { bands: toFaces(bands), depthAt: (p) => (row.faceAt(el, model.elements, p) ?? here).top - p.z };
}

/** The layers an element shows between two points inside it. */
function layersBetween(model: ModelState, el: BimElement, p: Point3, q: Point3, fromMm: number, toMm: number): Pick<CrossedElement, "layers" | "layersMissing" | "statedLayers"> {
  const layers = layerSetOf(model.elements, el)?.layers.filter((l) => l.thicknessMm > 0) ?? [];
  if (layers.length === 0) return { layers: [], layersMissing: "none", statedLayers: [] };
  const middle = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 };
  const placed = el.kind === "wall" ? placeUpright(model, el) : placeFlat(model, el, layers, middle);
  if ("layersMissing" in placed) return { layers: [], layersMissing: placed.layersMissing, statedLayers: layers.map((l) => stated(model, l)) };
  const [d0, d1] = [placed.depthAt(p), placed.depthAt(q)];
  const crossed: CrossedLayer[] = [];
  const across = d1 - d0;
  for (const { layer, lo, hi } of placed.bands) {
    let [t0, t1] = [0, 1];
    if (Math.abs(across) > 1e-6) {
      const ends = [(lo - d0) / across, (hi - d0) / across];
      t0 = Math.max(0, Math.min(...ends));
      t1 = Math.min(1, Math.max(...ends));
    } else if (d0 < lo || d0 >= hi) continue;
    if ((t1 - t0) * (toMm - fromMm) < 0.01) continue;
    crossed.push({ ...stated(model, layer), fromMm: fromMm + t0 * (toMm - fromMm), toMm: fromMm + t1 * (toMm - fromMm) });
  }
  crossed.sort((a, b) => a.fromMm - b.fromMm);
  return { layers: crossed, layersMissing: null, statedLayers: [] };
}

/** The two ends of a line, world mm. */
export function lineEnds({ from, direction, reachMm = THROUGH_REACH_MM }: Pick<ThroughLine, "from" | "direction" | "reachMm">): { readonly a: Point3; readonly b: Point3 } | null {
  const long = Math.hypot(direction.x, direction.y, direction.z);
  if (!(long > 0) || !(reachMm > 0) || !Number.isFinite(long + reachMm + from.x + from.y + from.z)) return null;
  const k = reachMm / long;
  return { a: from, b: { x: from.x + direction.x * k, y: from.y + direction.y * k, z: from.z + direction.z * k } };
}

/** What a line goes through among `bodies`, by where it goes in. An element it enters twice (a frame's two members) is there twice. */
export function crossedAlong(model: ModelState, bodies: readonly { readonly el: BimElement; readonly body: LineBody }[], a: Point3, b: Point3): CrossedElement[] {
  const reach = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  const at = (t: number): Point3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
  const out: CrossedElement[] = [];
  for (const { el, body } of bodies) {
    for (const { from, to } of bodySpans(body, a, b)) {
      const [fromMm, toMm] = [from * reach, to === null ? null : to * reach];
      const layers = toMm === null ? { layers: [], layersMissing: "shape" as const, statedLayers: [] } : layersBetween(model, el, at(from), at(to ?? from), fromMm, toMm);
      out.push({ elementId: el.id, kind: el.kind, ...elementWords(model, el, longPieceAcross(body, at((from + (to ?? from)) / 2))), fromMm, toMm, ...layers });
    }
  }
  return out.sort((p, q) => p.fromMm - q.fromMm || (p.elementId < q.elementId ? -1 : 1));
}

/**
 * Everything a line goes through, nearest first. "What is inside this wall
 * here" is a line straight at its face. An empty list: the model has nothing there.
 */
export function throughModel(model: ModelState, line: ThroughLine): CrossedElement[] {
  const ends = lineEnds(line);
  return ends ? crossedAlong(model, bodiesNear(model, ends.a, ends.b, line.ids), ends.a, ends.b) : [];
}
