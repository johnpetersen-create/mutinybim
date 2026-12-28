// SPDX-License-Identifier: Apache-2.0
/**
 * Paint for the wall faces rooms show: the measured faces of `roomWallFinishes`, the recipe each one takes, and what to
 * buy of every product. A recipe is the caller's own record of what a finish is built from, with its source and
 * revision. Nothing about a product is assumed: a missing coverage leaves its line unworked, and says so.
 */
import { measure, type Measure } from "@permitzip/bim-units";
import { contentDigestOfSync } from "../authorship/content-digest";
import { utf8Bytes, type ContentDigest } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { levelOf } from "../fields/providers/level-room";
import { elementsOfKind } from "../store";
import type { ElementId, ModelState } from "../types";
import { completeSum } from "../math/complete-sum";
import { coatingQuantities } from "./coating-quantities";
import { roomWallFinishes, type RoomFaceNotMeasured, type RoomNotRead, type RoomWallFace } from "./room-wall-finishes";
import { wholePackages } from "./whole-packages";

/** One coat system in a recipe, such as its primer or its topcoat. What isn't known yet can be left out: the line is then not worked. */
export interface FinishRecipeProduct {
  readonly product: string;
  /** A whole number, 1 or more. */
  readonly coats?: number;
  /** One coat of this volume covers this area. */
  readonly coverage?: { readonly area: Measure; readonly volume: Measure };
  /** A ratio. State 0 for none. */
  readonly waste?: Measure;
  /** What one container holds. Absent: the volume is worked and no containers are counted. */
  readonly containerVolume?: Measure;
}

export interface FinishRecipe {
  readonly id: string;
  /** Change it whenever a figure changes, so two takeoffs can be told apart. */
  readonly revision: string;
  /** Where the figures come from, such as a data sheet and its date. */
  readonly source: string;
  /** Faces that show this material take the recipe. Absent: only faces that name the recipe do. */
  readonly materialId?: string;
  /** In the order they go on. */
  readonly products: readonly FinishRecipeProduct[];
}

/** One wall face, or every face of one wall that a read room shows. */
export interface WallPaintFace {
  readonly wallId: string;
  readonly side?: "left" | "right" | "end";
  readonly spaceId?: string;
  /** Use this recipe whatever material the face shows. */
  readonly recipeId?: string;
}

export interface WallPaintOptions {
  readonly recipes: readonly FinishRecipe[];
  /** Rooms to read. Default: every room. */
  readonly spaceIds?: readonly string[];
  /** Only these faces of those rooms. Default: every face. */
  readonly faces?: readonly WallPaintFace[];
}

export type WallPaintGap =
  /** The model can't say which material the face shows. The face's `materialProblem` says why. */
  | "material_not_told"
  /** No recipe names the material. */
  | "no_recipe"
  /** An opening in the face can't be placed, so its net area isn't known. */
  | "net_area_not_known"
  /** Another read room shows the same part of the same face. Read one of the two. */
  | "shown_by_two_rooms";

export interface WallPaintRow extends Pick<RoomWallFace, "wallId" | "side" | "start" | "end" | "lengthMm" | "heightMm" | "openings" | "material" | "materialProblem" | "candidates" | "unplacedOpenings"> {
  readonly spaceId: ElementId;
  readonly roomNumber: string;
  readonly roomName: string;
  readonly grossArea: Measure;
  readonly openingsArea: Measure | null;
  readonly netArea: Measure | null;
  readonly recipeId: string | null;
  /** `face`: the caller named it. `material`: the face's material did. */
  readonly recipeFrom?: "face" | "material";
  /** Absent: the row's net area is in the product lines. */
  readonly gap?: WallPaintGap;
  /** With `shown_by_two_rooms`: the other rooms. */
  readonly alsoShownBy?: readonly ElementId[];
}

export type RecipeField = "coats" | "coverage" | "waste";

export interface PaintProductUse {
  readonly recipeId: string;
  readonly recipeRevision: string;
  /** Its place in the recipe, from 1. */
  readonly layer: number;
  readonly netArea: Measure;
  readonly coats?: number;
  /** Null while `missing` names a figure the recipe doesn't state. */
  readonly requiredVolume: Measure | null;
  readonly missing: readonly RecipeField[];
}

export interface PaintProductLine {
  readonly product: string;
  readonly uses: readonly PaintProductUse[];
  /** Before waste. Null when any use has a figure missing. */
  readonly appliedVolume: Measure | null;
  readonly wasteVolume: Measure | null;
  readonly requiredVolume: Measure | null;
  /** Rounded up once over every use. Absent without a container size or a required volume. */
  readonly containers?: { readonly count: number; readonly containerVolume: Measure; readonly purchaseVolume: Measure; readonly leftoverVolume: Measure };
}

export interface WallPaintTakeoff {
  readonly rows: readonly WallPaintRow[];
  readonly products: readonly PaintProductLine[];
  /** The recipes that at least one counted row takes. */
  readonly recipes: readonly { readonly id: string; readonly revision: string; readonly source: string; readonly digest: ContentDigest }[];
  /** Stretches of the read rooms with no measured face. */
  readonly notMeasured: readonly { readonly spaceId: ElementId; readonly elementId: ElementId; readonly lengthMm: number; readonly reason: RoomFaceNotMeasured }[];
  readonly notRead: readonly { readonly spaceId: string; readonly reason: RoomNotRead }[];
  /** Chosen faces that no read room shows, such as an outside face. */
  readonly facesNotFound: readonly WallPaintFace[];
  /** True when every chosen face was counted and every product line was worked. */
  readonly complete: boolean;
  /** Changes with any row, opening, recipe or gap. Keep it with a saved takeoff. */
  readonly digest: ContentDigest;
}

export interface WallPaintRowChange {
  readonly spaceId: ElementId;
  readonly wallId: ElementId;
  readonly side: RoomWallFace["side"];
  readonly change: "added" | "removed" | "changed";
  readonly netAreaBefore?: Measure | null;
  readonly netAreaNow?: Measure | null;
}

export interface WallPaintReview {
  /** `stale`: something the saved takeoff was worked from has changed. Work it again before using its figures. */
  readonly status: "current" | "stale";
  readonly rows: readonly WallPaintRowChange[];
  /** Recipes whose figures, source or revision differ, or that only one of the two uses. */
  readonly recipes: readonly { readonly id: string; readonly revisionBefore: string | null; readonly revisionNow: string | null }[];
}

const m2 = (value: number): Measure => measure("area", value, "m2");
const m3 = (value: number): Measure => measure("volume", value, "m3");
const digestOf = (value: unknown): ContentDigest => contentDigestOfSync(utf8Bytes(canonicalJson(value)), "sha512");
/** Array.isArray without its narrowing to any[]. */
const isList = (value: unknown): boolean => Array.isArray(value);
const SIDES: ReadonlySet<unknown> = new Set(["left", "right", "end"]);
/** Less overlap than this is round-off where two rooms meet. */
const TOUCH_MM = 1;

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const total = (values: readonly number[], what: string): number => {
  const sum = completeSum(values);
  if (sum === null) throw new RangeError(`${what} is too large to add up.`);
  return sum;
};

const productKey = (name: string): string => name.trim().toLowerCase();

function missingIn(p: FinishRecipeProduct): RecipeField[] {
  return (["coats", "coverage", "waste"] as const).filter((field) => p[field] === undefined);
}

/** One product of a recipe over an area, or null while the recipe leaves a figure out. Refuses a wrong unit or value. */
function volumesOf(recipe: FinishRecipe, p: FinishRecipeProduct, areaM2: number): { readonly applied: number; readonly waste: number; readonly required: number } | null {
  const { coats = 1, coverage = { area: m2(1), volume: m3(1) }, waste = measure("ratio", 0, "1"), containerVolume } = p;
  try {
    const [q] = coatingQuantities([{ product: p.product, areas: [{ label: recipe.id, area: m2(areaM2) }], coats, coverage, waste, ...(containerVolume ? { containerVolume } : {}) }]);
    return !q || missingIn(p).length > 0 ? null : { applied: q.appliedVolume.value, waste: q.wasteVolume.value, required: q.requiredVolume.value };
  } catch (error) {
    throw new RangeError(`Recipe "${recipe.id}": ${error instanceof Error ? error.message : String(error)}`);
  }
}

function checkRecipes(recipes: readonly FinishRecipe[]): void {
  if (!isList(recipes) || recipes.length === 0) throw new RangeError("Give at least one recipe.");
  const ids = new Set<string>();
  const materials = new Map<string, string>();
  const sizes = new Map<string, number | undefined>();
  for (const [i, r] of recipes.entries()) {
    if (!text(r?.id)) throw new RangeError(`Recipe ${i + 1} needs an id.`);
    if (ids.has(r.id)) throw new RangeError(`Two recipes have the id "${r.id}".`);
    ids.add(r.id);
    if (!text(r.revision)) throw new RangeError(`Recipe "${r.id}" needs a revision, such as "1" or a date.`);
    if (!text(r.source)) throw new RangeError(`Recipe "${r.id}" needs a source: say where its figures come from.`);
    if (r.materialId !== undefined) {
      if (!text(r.materialId)) throw new RangeError(`Recipe "${r.id}": materialId must be a material's id.`);
      const other = materials.get(r.materialId);
      if (other !== undefined) throw new RangeError(`Recipes "${other}" and "${r.id}" both name the material ${r.materialId}. Keep one, and name the other on the faces that take it.`);
      materials.set(r.materialId, r.id);
    }
    if (!isList(r.products) || r.products.length === 0) throw new RangeError(`Recipe "${r.id}" needs at least one product.`);
    const own = new Set<string>();
    for (const p of r.products) {
      if (!text(p?.product)) throw new RangeError(`Recipe "${r.id}": every product needs a name.`);
      const key = productKey(p.product);
      if (own.has(key)) throw new RangeError(`Recipe "${r.id}" lists "${p.product}" twice. List it once with all its coats.`);
      own.add(key);
      volumesOf(r, p, 0);
      // One product is bought in one size, so its containers can be rounded once.
      if (sizes.has(key) && sizes.get(key) !== p.containerVolume?.value) throw new RangeError(`"${p.product}" has different container sizes in two recipes. Give it one size, or give each size its own product name.`);
      sizes.set(key, p.containerVolume?.value);
    }
  }
}

interface Placed {
  readonly row: WallPaintRow;
  /** Along the wall, and up from the project datum, mm. */
  readonly along: readonly [number, number];
  readonly up: readonly [number, number];
}

const overlap = (a: readonly [number, number], b: readonly [number, number]): boolean => Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > TOUCH_MM;

/** Where a face lies on its wall, so a room and the part of it that is also a room are not both counted. */
function placeOf(model: Pick<ModelState, "elements">, spaceId: ElementId, face: RoomWallFace): Pick<Placed, "along" | "up"> {
  const wall = model.elements[face.wallId];
  const space = model.elements[spaceId];
  const datum = (space && levelOf(model.elements, space)?.elevationMm) ?? 0;
  const up = [datum + face.bottomMm, datum + face.topMm] as const;
  if (wall?.kind !== "wall") return { along: [0, face.lengthMm], up };
  const run = { x: wall.end.x - wall.start.x, y: wall.end.y - wall.start.y };
  const length = Math.hypot(run.x, run.y);
  // A bare end runs across its wall, so its place is measured that way.
  const axis = face.side === "end" ? { x: -run.y / length, y: run.x / length } : { x: run.x / length, y: run.y / length };
  const at = (p: RoomWallFace["start"]): number => (p.x - wall.start.x) * axis.x + (p.y - wall.start.y) * axis.y;
  const [s, e] = [at(face.start), at(face.end)];
  return { along: [Math.min(s, e), Math.max(s, e)], up };
}

function checkFaces(faces: readonly WallPaintFace[], recipes: ReadonlyMap<string, FinishRecipe>): void {
  if (!isList(faces) || faces.length === 0) throw new RangeError("faces must name at least one wall face. Leave it out for every face.");
  for (const [i, f] of faces.entries()) {
    if (!text(f?.wallId)) throw new RangeError(`Face ${i + 1} needs a wallId.`);
    if (f.side !== undefined && !SIDES.has(f.side)) throw new RangeError(`Face ${i + 1}: side must be left, right or end, looking from the wall's start to its end.`);
    if (f.spaceId !== undefined && !text(f.spaceId)) throw new RangeError(`Face ${i + 1}: spaceId must be a room's id.`);
    if (f.recipeId !== undefined && !recipes.has(f.recipeId)) throw new RangeError(`Face ${i + 1} names the recipe "${f.recipeId}", which isn't in recipes.`);
  }
}

/** The product lines behind the counted rows, in the order the recipes first name them. */
function productLines(recipes: readonly FinishRecipe[], areaByRecipe: ReadonlyMap<string, number>): PaintProductLine[] {
  type Use = PaintProductUse & { readonly worked: ReturnType<typeof volumesOf> };
  const lines = new Map<string, { readonly product: string; readonly size?: Measure; readonly uses: Use[] }>();
  for (const r of recipes) {
    const areaM2 = areaByRecipe.get(r.id);
    if (areaM2 === undefined) continue;
    r.products.forEach((p, i) => {
      const line = lines.get(productKey(p.product)) ?? { product: p.product, ...(p.containerVolume ? { size: p.containerVolume } : {}), uses: [] };
      lines.set(productKey(p.product), line);
      const worked = volumesOf(r, p, areaM2);
      line.uses.push({
        recipeId: r.id, recipeRevision: r.revision, layer: i + 1, netArea: m2(areaM2), ...(p.coats !== undefined ? { coats: p.coats } : {}),
        requiredVolume: worked ? m3(worked.required) : null, missing: missingIn(p), worked,
      });
    });
  }
  return [...lines.values()].map(({ product, size, uses }) => {
    const own = uses.map(({ worked: _worked, ...use }) => use);
    const worked = uses.flatMap((u) => (u.worked ? [u.worked] : []));
    if (worked.length < uses.length) return { product, uses: own, appliedVolume: null, wasteVolume: null, requiredVolume: null };
    const [applied, waste, required] = (["applied", "waste", "required"] as const).map((part) => total(worked.map((w) => w[part]), `The volume of "${product}"`)) as [number, number, number];
    const line = { product, uses: own, appliedVolume: m3(applied), wasteVolume: m3(waste), requiredVolume: m3(required) };
    if (!size) return line;
    const count = wholePackages(required / size.value);
    if (!Number.isSafeInteger(count)) throw new RangeError(`"${product}": that is too many containers to count.`);
    return { ...line, containers: { count, containerVolume: size, purchaseVolume: m3(count * size.value), leftoverVolume: m3(Math.max(0, count * size.value - required)) } };
  });
}

/** Keep named rooms and look up only spaces whose stored boundary includes a wall given without its room.
 * An open space keeps its last boundary, so a matching one still reports that it couldn't be read. */
function roomsForFaces(model: Pick<ModelState, "elements">, faces: readonly WallPaintFace[]): string[] {
  const rooms = new Set<string>();
  const walls = new Set<string>();
  for (const face of faces) {
    if (face.spaceId === undefined) walls.add(face.wallId);
    else rooms.add(face.spaceId);
  }
  if (walls.size > 0) {
    for (const space of elementsOfKind(model.elements, "space")) {
      if (space.bounds.kind === "bounded" && space.bounds.boundary.some((edge) => walls.has(edge.elementId))) rooms.add(space.id);
    }
  }
  return [...rooms];
}

/** Completion is derived from the measured result. Check it again when reading a saved copy. */
function isComplete(t: Omit<WallPaintTakeoff, "digest" | "complete">): boolean {
  return t.rows.length > 0 && t.rows.every((r) => !r.gap) && t.products.every((p) => p.requiredVolume !== null)
    && t.notMeasured.length === 0 && t.notRead.length === 0 && t.facesNotFound.length === 0;
}

/** Paint for wall faces. Throws a `RangeError` saying which input is wrong. */
export function wallPaintTakeoff(model: Pick<ModelState, "elements">, options: WallPaintOptions): WallPaintTakeoff {
  checkRecipes(options.recipes);
  const byId = new Map(options.recipes.map((r) => [r.id, r]));
  const byMaterial = new Map(options.recipes.flatMap((r) => (r.materialId !== undefined ? [[r.materialId, r] as const] : [])));
  if (options.faces) checkFaces(options.faces, byId);
  const found = new Set<WallPaintFace>();

  const spaceIds = options.spaceIds ?? (options.faces ? roomsForFaces(model, options.faces) : undefined);
  const read = roomWallFinishes(model, spaceIds ? { spaceIds } : {});
  const placed: Placed[] = [];
  for (const room of read.rooms) {
    for (const face of room.faces) {
      const chosen = options.faces?.filter((f) => f.wallId === face.wallId && (f.side ?? face.side) === face.side && (f.spaceId ?? room.spaceId) === room.spaceId);
      // Choosing a face twice still counts it once.
      if (chosen?.length === 0) continue;
      for (const f of chosen ?? []) found.add(f);
      const named = new Set((chosen ?? []).flatMap((f) => (f.recipeId !== undefined ? [f.recipeId] : [])));
      if (named.size > 1) throw new RangeError(`Wall ${face.wallId} in room ${room.number} is given two recipes: ${[...named].sort().join(" and ")}. Name one.`);
      const [recipeId = null] = named;
      const recipe = recipeId ?? (face.material ? byMaterial.get(face.material.materialId)?.id : undefined) ?? null;
      const gap: WallPaintGap | undefined = recipe === null ? (face.material ? "no_recipe" : "material_not_told") : face.netM2 === null ? "net_area_not_known" : undefined;
      placed.push({
        ...placeOf(model, room.spaceId, face),
        row: {
          spaceId: room.spaceId, roomNumber: room.number, roomName: room.name, wallId: face.wallId, side: face.side, start: face.start, end: face.end,
          lengthMm: face.lengthMm, heightMm: face.heightMm, openings: face.openings, material: face.material,
          ...(face.materialProblem ? { materialProblem: face.materialProblem } : {}), ...(face.candidates ? { candidates: face.candidates } : {}),
          ...(face.unplacedOpenings ? { unplacedOpenings: face.unplacedOpenings } : {}),
          grossArea: m2(face.grossM2), openingsArea: face.openingsM2 === null ? null : m2(face.openingsM2), netArea: face.netM2 === null ? null : m2(face.netM2),
          recipeId: recipe, ...(recipe !== null ? { recipeFrom: recipeId !== null ? "face" as const : "material" as const } : {}),
          ...(gap ? { gap } : {}),
        },
      });
    }
  }

  const onFace = new Map<string, Placed[]>();
  for (const p of placed) {
    const key = `${p.row.wallId}\n${p.row.side}`;
    onFace.set(key, [...(onFace.get(key) ?? []), p]);
  }
  const rows = placed.map((p): WallPaintRow => {
    const others = (onFace.get(`${p.row.wallId}\n${p.row.side}`) ?? []).filter((o) => o.row.spaceId !== p.row.spaceId && overlap(o.along, p.along) && overlap(o.up, p.up));
    return others.length === 0 ? p.row : { ...p.row, gap: "shown_by_two_rooms", alsoShownBy: [...new Set(others.map((o) => o.row.spaceId))].sort() };
  });

  const areas = new Map<string, number[]>();
  for (const r of rows) if (!r.gap && r.recipeId !== null && r.netArea) areas.set(r.recipeId, [...(areas.get(r.recipeId) ?? []), r.netArea.value]);
  const products = productLines(options.recipes, new Map([...areas].map(([id, list]) => [id, total(list, "The painted area")])));
  const recipes = options.recipes.filter((r) => areas.has(r.id)).map((r) => ({ id: r.id, revision: r.revision, source: r.source, digest: digestOf(r) }));
  // With faces chosen, a stretch matters only on a chosen wall.
  const chosenAt = (spaceId: string, wallId: string): boolean => options.faces?.some((f) => f.wallId === wallId && (f.spaceId ?? spaceId) === spaceId) ?? true;
  const notMeasured = read.rooms.flatMap((room) => room.notMeasured.filter((n) => chosenAt(room.spaceId, n.elementId)).map((n) => ({ spaceId: room.spaceId, ...n })));
  const facesNotFound = (options.faces ?? []).filter((f) => !found.has(f));
  const body = { rows, products, recipes, notMeasured, notRead: read.notRead, facesNotFound };
  return { ...body, complete: isComplete(body), digest: digestOf(body) };
}

const faceKey = (r: WallPaintRow): string => `${r.spaceId}\n${r.wallId}\n${r.side}`;

/** Both inputs can cross a script or storage boundary. Check each before comparing their digests. */
function verifyTakeoff(takeoff: WallPaintTakeoff, which: "saved" | "new"): void {
  if (!takeoff || ![takeoff.rows, takeoff.products, takeoff.recipes, takeoff.notMeasured, takeoff.notRead, takeoff.facesNotFound].every(isList) || typeof takeoff.digest !== "string") {
    throw new RangeError(`Give the whole ${which} takeoff, as wallPaintTakeoff returned it.`);
  }
  const { digest, complete, ...body } = takeoff;
  if (digestOf(body) !== digest) throw new RangeError(`The ${which} takeoff doesn't match its own digest, so it was changed after it was worked. Work it again.`);
  if (complete !== isComplete(body)) throw new RangeError(`The ${which} takeoff's completion flag doesn't match its figures. Work it again.`);
}

/** What changed between a saved takeoff and one worked now with the same options. */
export function wallPaintReview(saved: WallPaintTakeoff, now: WallPaintTakeoff): WallPaintReview {
  verifyTakeoff(saved, "saved");
  verifyTakeoff(now, "new");
  if (saved.digest === now.digest) return { status: "current", rows: [], recipes: [] };
  // One wall can show a room several faces, as where another wall meets it.
  const group = (t: WallPaintTakeoff): Map<string, WallPaintRow[]> => {
    const groups = new Map<string, WallPaintRow[]>();
    for (const r of t.rows) groups.set(faceKey(r), [...(groups.get(faceKey(r)) ?? []), r]);
    return groups;
  };
  const net = (list: readonly WallPaintRow[]): Measure | null => (list.some((r) => !r.netArea) ? null : m2(total(list.map((r) => r.netArea?.value ?? 0), "The painted area")));
  const [before, after] = [group(saved), group(now)];
  const rows = [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((key): WallPaintRowChange[] => {
    const [was, is] = [before.get(key), after.get(key)];
    const row = (is ?? was)?.[0];
    if (!row || (was && is && canonicalJson(was) === canonicalJson(is))) return [];
    const { spaceId, wallId, side } = row;
    return [{ spaceId, wallId, side, change: !was ? "added" : !is ? "removed" : "changed", ...(was ? { netAreaBefore: net(was) } : {}), ...(is ? { netAreaNow: net(is) } : {}) }];
  });
  const [oldRecipes, newRecipes] = [saved, now].map((t) => new Map(t.recipes.map((r) => [r.id, r]))) as [Map<string, WallPaintTakeoff["recipes"][number]>, Map<string, WallPaintTakeoff["recipes"][number]>];
  const recipes = [...new Set([...oldRecipes.keys(), ...newRecipes.keys()])].sort()
    .filter((id) => oldRecipes.get(id)?.digest !== newRecipes.get(id)?.digest)
    .map((id) => ({ id, revisionBefore: oldRecipes.get(id)?.revision ?? null, revisionNow: newRecipes.get(id)?.revision ?? null }));
  return { status: "stale", rows, recipes };
}
