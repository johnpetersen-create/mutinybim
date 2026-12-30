import { builtinPartType, distance, fillPoints, mixPoints, packParameterValueProblem, planRings, resolveLevelRef, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart, PlanPoint } from "./kit-building";
import type { CivilPlantSpec } from "./kit-civil";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { onCompleteWorking, withWorkingEdits } from "./working";

/**
 * `civil.plantingLayout`: fills one bed with one plant, or a mix, at a set spacing. It works out the places first and creates
 * nothing unless asked. Spacing, setback and pattern are the caller's: nothing here knows a horticultural rule.
 */

export type CivilPlantCategory = "shade_tree" | "ornamental_tree" | "evergreen_tree" | "shrub" | "groundcover";

/** One plant of a mix. */
export interface CivilPlantingMixItem {
  readonly plant: Omit<CivilPlantSpec, "at" | "level" | "onSlab" | "id">;
  /** Its part of the places beside the other weights: 50, 30 and 20, or 5, 3 and 2. */
  readonly weight: number;
  /** Fewer than this refuses the layout. Default 1. */
  readonly atLeast?: number;
  /** Plant schedule values, as `schedule` gives them for one plant. */
  readonly schedule?: CivilPlantingLayoutSpec["schedule"];
}

export interface CivilPlantingLayoutSpec {
  /** The bed: a zone whose purpose is `civil.landscape_bed`, or a slab such as a `civil.groundcover` area. Any other zone is refused. A slab's holes are left out. */
  readonly bed: string;
  /** What to plant, as `civil.plant` takes it, less its place. Leave out for a `mix`. */
  readonly plant?: Omit<CivilPlantSpec, "at" | "level" | "onSlab" | "id">;
  /** Two or more plants to share the places by weight, in place of `plant`. Each needs its own mark or species. */
  readonly mix?: readonly CivilPlantingMixItem[];
  /** How many of a mix's plants of one kind to keep together. Default 1. */
  readonly groupSize?: number;
  /** Centre to centre of neighbouring plants. */
  readonly spacing: Measure;
  /** Least distance from a plant's centre to the bed's edge, its holes and each exclusion. */
  readonly edgeSetback: Measure;
  readonly pattern: "square" | "triangular";
  /** Direction of the rows, degrees counter-clockwise from +X. Default 0. */
  readonly rowAngleDeg?: number;
  /**
   * Moves each plant off the grid by up to `distance`, the same way every time for one `seed`, keeping the same places
   * and the edge setback. Neighbours are then at least the spacing less twice the distance apart. At most a quarter of
   * the spacing.
   */
  readonly scatter?: { readonly distance: Measure; readonly seed: number };
  /** Areas to keep clear, each a ring of corners. */
  readonly exclusions?: readonly (readonly PlanPoint[])[];
  /** More places than this refuses the layout. Default 250, at most 2000. */
  readonly maxPlants?: number;
  /** Names this layout within the bed, for a second plant type in the same bed. Default: the species, or "mix". */
  readonly name?: string;
  /** Height of the plants' base above the level, for a zone. On a slab they stand on its top. */
  readonly height?: Measure;
  /** Plant schedule values. Names default to the plant type's own; `category` is required for palms. */
  readonly schedule?: { readonly botanicalName?: string; readonly commonName?: string; readonly category?: CivilPlantCategory; readonly container?: string };
  /** `true` places the plants. Absent or `false`: works out the layout and changes nothing. */
  readonly create?: boolean;
}

export interface CivilPlantingPlace {
  /** The id the plant has, or would have. The same bed, name, row and column always give the same id. */
  readonly id: string;
  readonly row: number;
  readonly column: number;
  readonly xMm: number;
  readonly yMm: number;
  /** `open`: free to plant. `taken`: a plant already stands here or closer than one spacing minus twice the scatter distance (zero by default). */
  readonly status: "open" | "taken";
  /** The plant that takes the place. */
  readonly takenBy?: string;
  /** In a mix, the mark or species that goes here or stands here from an earlier run. */
  readonly plant?: string;
}

export interface CivilPlantingLayout {
  readonly bed: string;
  readonly name: string;
  readonly pattern: "square" | "triangular";
  readonly spacingMm: number;
  readonly edgeSetbackMm: number;
  /** Places that fit: `open` plus `taken`. */
  readonly count: number;
  readonly open: number;
  readonly taken: number;
  readonly places: readonly CivilPlantingPlace[];
  /** Plants this layout made before that are no longer on their places: moved in plan, or to another level than the bed's. While any remain, `create` is refused. */
  readonly outOfPlace: readonly string[];
  /** How a mix shares the places: `count` for each plant, with the `open` ones among them. Absent for one plant. */
  readonly mix?: readonly { readonly plant: string; readonly count: number; readonly open: number }[];
  /** Ids of the plants this call placed. Empty for a preview. */
  readonly created: readonly string[];
}

const SPEC_OPTIONS = knownOptionKeys<CivilPlantingLayoutSpec>({
  bed: true, plant: true, mix: true, groupSize: true, spacing: true, edgeSetback: true, pattern: true, rowAngleDeg: true, scatter: true, exclusions: true, maxPlants: true, name: true, height: true, schedule: true, create: true,
});
const SCATTER_OPTIONS = knownOptionKeys<NonNullable<CivilPlantingLayoutSpec["scatter"]>>({ distance: true, seed: true });
const MIX_OPTIONS = knownOptionKeys<CivilPlantingMixItem>({ plant: true, weight: true, atLeast: true, schedule: true });
const PLANT_OPTIONS = knownOptionKeys<CivilPlantingMixItem["plant"]>({
  species: true, rotationDeg: true, mark: true, trunkHeight: true, frondLength: true, plantHeight: true, length: true, width: true,
});
const SCHEDULE_OPTIONS = knownOptionKeys<NonNullable<CivilPlantingLayoutSpec["schedule"]>>({
  botanicalName: true, commonName: true, category: true, container: true,
});
const DEFAULT_MAX = 250;
const HARD_MAX = 2000;
const PLANT_CLASS = "civil.plant";
const BED_CLASS = "civil.landscape_bed";
/** The Civil add-on's standard planting types, which the plant schedule counts with no class of their own. */
const STANDARD_PLANT_TYPES = new Set(["civil-tree-deciduous", "civil-tree-evergreen", "civil-shrub-mass", "civil-shrub"]);
/** The model keeps a placed plant to the whole millimetre, so it may sit this far from its place, mm. */
const SLACK_MM = 1;
const HELPER = "civil.plantingLayout";

export function lengthMm(value: Measure, what: string, helper = HELPER): number {
  if (value?.kind !== "length") throw new ScriptRunError(`${helper}: ${what} must be a length with a unit, such as units.ft(3).`);
  refuseExtraUnit(value, `${helper}: ${what}`);
  return measureIn(value, "mm");
}

export interface Bed {
  readonly levelId: string;
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly slab: boolean;
}

export function bedOf(model: ModelState, id: string, helper = HELPER): Bed {
  const el = model.elements[id];
  if (!el) throw new ScriptRunError(`${helper}: there is no element "${id}" to plant.`);
  if (el.kind === "zone" && String(el.purpose) !== BED_CLASS && el.classId !== BED_CLASS) {
    throw new ScriptRunError(`${helper}: zone "${id}" isn't a landscape bed${el.purpose ? ` (its purpose is ${String(el.purpose)})` : ""}. Name a zone whose purpose is ${BED_CLASS}, or a slab.`);
  }
  if (el.kind === "zone" && el.bounds?.kind === "outline") return { levelId: el.bounds.levelId, outline: el.bounds.outline, holes: [], slab: false };
  if (el.kind === "slab") {
    const rings = planRings(el);
    if (!rings) throw new ScriptRunError(`${helper}: the holes in "${id}" can't be read, so its planting area isn't known.`);
    const levels = Object.values(model.elements).filter((e) => e.kind === "level");
    const level = resolveLevelRef(levels, el.placement?.levelId ?? el.partition?.level ?? "");
    if (!level.ok) throw new ScriptRunError(`${helper}: the level "${id}" is on isn't known. ${level.message}`);
    return { levelId: level.level.id, outline: rings.outline, holes: rings.holes, slab: true };
  }
  throw new ScriptRunError(`${helper}: "${id}" is a ${el.kind.replace(/_/g, " ")}${el.kind === "zone" ? " with no outline of its own" : ""}. Name a landscape bed zone with an outline, or a slab.`);
}

export interface Standing { readonly id: string; readonly at: Vec2; readonly typeId: string; readonly mark: string | undefined }

/** Every plant on the level, whoever placed it. */
export function plantsOn(model: ModelState, levelId: string, plantTypes: ReadonlySet<string>): readonly Standing[] {
  const isPlant = (el: BimElement): boolean =>
    el.kind === "part" && el.levelId === levelId && (el.classId === PLANT_CLASS || plantTypes.has(el.typeId) || STANDARD_PLANT_TYPES.has(el.typeId));
  return Object.values(model.elements).flatMap((el) => (el.kind === "part" && isPlant(el) ? [{ id: el.id, at: el.position, typeId: el.typeId, mark: el.mark }] : []));
}

function scheduleValues(spec: Pick<CivilPlantingLayoutSpec, "schedule">, typeId: string, helper: string): Record<string, string | number> {
  const own = builtinPartType(typeId)?.definition.typeValues ?? {};
  const text = (key: string): string | undefined => (typeof own[key] === "string" ? own[key] : undefined);
  const category = spec.schedule?.category ?? (text("plant_category") === "shrub" ? "shrub" : undefined);
  if (!category) throw new ScriptRunError(`${helper}: say what kind of plant it is with schedule.category, such as "ornamental_tree". The schedule has no entry for a ${text("plant_category") ?? "plant"} of its own.`);
  const botanical = spec.schedule?.botanicalName ?? text("botanical_name");
  const common = spec.schedule?.commonName ?? text("common_name");
  return {
    "civil.plant_category": category,
    "civil.plant_quantity": 1,
    ...(botanical ? { "civil.botanical_name": botanical } : {}),
    ...(common ? { "civil.common_name": common } : {}),
    ...(spec.schedule?.container ? { "civil.plant_container": spec.schedule.container } : {}),
  };
}

export interface PlantingKind extends CivilPlantingMixItem { readonly key: string; readonly typeId: string; readonly values: Record<string, string | number> }

/** The plants to lay out: the one `plant`, or each of the `mix`. */
export function kindsOf(spec: Pick<CivilPlantingLayoutSpec, "plant" | "mix" | "schedule" | "groupSize">, typeIdOf: (plant: CivilPlantingMixItem["plant"]) => string, helper = HELPER): readonly PlantingKind[] {
  if ((spec.plant === undefined) === (spec.mix === undefined)) throw new ScriptRunError(`${helper}: give plant for one plant, or mix for several.`);
  if (spec.mix !== undefined && !Array.isArray(spec.mix)) throw new ScriptRunError(`${helper}: mix must be a list of plants.`);
  if (spec.mix && spec.schedule) throw new ScriptRunError(`${helper}: in a mix, give each plant its own schedule.`);
  if (!spec.mix && spec.groupSize !== undefined) throw new ScriptRunError(`${helper}: groupSize is for a mix.`);
  const items: readonly CivilPlantingMixItem[] = spec.mix ?? (spec.plant ? [{ plant: spec.plant, weight: 1, ...(spec.schedule ? { schedule: spec.schedule } : {}) }] : []);
  return items.map((item) => {
    assertKnownOptions(item, MIX_OPTIONS, `${helper}.mix`);
    assertKnownOptions(item.plant, PLANT_OPTIONS, `${helper}.plant`);
    if (item.schedule) assertKnownOptions(item.schedule, SCHEDULE_OPTIONS, `${helper}.schedule`);
    const typeId = typeIdOf(item.plant);
    if (item.plant.species === "clipped_hedge") throw new ScriptRunError(`${helper}: a clipped hedge is one continuous run, not spaced plants. Place it with civil.plant.`);
    const values = scheduleValues(item, typeId, helper);
    for (const [key, value] of Object.entries(values)) {
      const problem = packParameterValueProblem(key, value);
      if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
    }
    return { ...item, key: item.plant.mark ?? item.plant.species, typeId, values };
  });
}

/** What sharing out needs to know of a place. */
export type PlantingSpot = Pick<CivilPlantingPlace, "id" | "xMm" | "yMm" | "takenBy" | "plant"> & { readonly status: string };

/** Names each free place's plant. A place this layout planted before keeps its plant, so a second run only fills gaps. */
export function shareOut<P extends PlantingSpot>(places: readonly P[], kinds: readonly PlantingKind[], standing: readonly Standing[], groupSize: number, helper = HELPER): readonly P[] {
  const plantAt = new Map(standing.map((p) => [p.id, p]));
  const kept = (place: P): string | undefined => {
    const el = place.takenBy === place.id ? plantAt.get(place.id) : undefined;
    return el && kinds.find((k) => k.typeId === el.typeId && k.plant.mark === el.mark)?.key;
  };
  const mine = places.flatMap((place) => {
    const keep = kept(place);
    return place.status === "open" || keep !== undefined ? [{ id: place.id, at: { x: place.xMm, y: place.yMm }, ...(keep === undefined ? {} : { keep }) }] : [];
  });
  const mixed = mixPoints(mine, kinds, groupSize);
  if (!mixed.ok) throw new ScriptRunError(`${helper}: ${mixed.problem}. Nothing was placed.`);
  const keyOf = new Map(mine.map((p, i) => [p.id, mixed.keys[i]]));
  return places.map((place) => {
    const plant = keyOf.get(place.id);
    return plant === undefined ? place : { ...place, plant };
  });
}

export const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Places a plant on each spot and puts them all on the plant schedule. Nothing is left behind if one is refused. */
export function plantAll<P extends PlantingSpot>(ctx: ScriptContext, helper: string, spots: readonly P[], kinds: readonly PlantingKind[], place: (spot: P, plant: Omit<CivilPlantSpec, "level">) => PlacedPart): readonly string[] {
  return withWorkingEdits(ctx, helper, () => {
    const byKey = new Map(kinds.map((k) => [k.key, k]));
    const kindOf = (p: P): PlantingKind => {
      const kind = kinds.length > 1 ? byKey.get(p.plant ?? "") : kinds[0];
      if (!kind) throw new ScriptRunError(`${helper}: no plant was chosen for ${p.id}.`);
      return kind;
    };
    const ids = spots.map((p) => place(p, { ...kindOf(p).plant, id: p.id, at: { x: measure("length", p.xMm, "mm"), y: measure("length", p.yMm, "mm") } }).id);
    ctx.edit({ type: "set_element_class", elementIds: ids, classId: PLANT_CLASS });
    for (const kind of kinds) {
      const its = spots.flatMap((p, i) => (kindOf(p) === kind ? [ids[i] ?? p.id] : []));
      if (its.length > 0) ctx.edit({ type: "set_element_values", elementIds: its, values: kind.values });
    }
    return ids;
  });
}

export function plantingLayout(
  ctx: ScriptContext,
  spec: CivilPlantingLayoutSpec,
  kit: { readonly typeId: (plant: CivilPlantingMixItem["plant"]) => string; readonly plantTypes: ReadonlySet<string>; readonly plant: (spec: CivilPlantSpec, height: Measure | undefined) => PlacedPart },
): CivilPlantingLayout {
  assertKnownOptions(spec, SPEC_OPTIONS, HELPER);
  if (spec.pattern !== "square" && spec.pattern !== "triangular") throw new ScriptRunError(`${HELPER}: pattern is "square" or "triangular", not "${String(spec.pattern)}".`);
  const kinds = kindsOf(spec, kit.typeId);
  const maxPlants = spec.maxPlants ?? DEFAULT_MAX;
  if (!Number.isInteger(maxPlants) || maxPlants < 1 || maxPlants > HARD_MAX) throw new ScriptRunError(`${HELPER}: maxPlants is a whole number from 1 to ${HARD_MAX}.`);
  const spacingMm = lengthMm(spec.spacing, "spacing");
  const edgeSetbackMm = lengthMm(spec.edgeSetback, "edgeSetback");
  const offset = spec.scatter;
  if (offset !== undefined) {
    if (!offset || typeof offset !== "object") throw new ScriptRunError(`${HELPER}: scatter requires a distance and seed.`);
    assertKnownOptions(offset, SCATTER_OPTIONS, `${HELPER}.scatter`);
  }
  const scatter = offset && { distanceMm: lengthMm(offset.distance, "scatter.distance"), seed: offset.seed };
  const exclusions = (spec.exclusions ?? []).map((ring) => ring.map((p) => ({ x: lengthMm(p.x, "an exclusion's x"), y: lengthMm(p.y, "an exclusion's y") })));
  const name = slug(spec.name ?? spec.plant?.species ?? "mix");
  if (!name) throw new ScriptRunError(`${HELPER}: name needs a letter or a digit.`);

  const { bed, layout } = onCompleteWorking(ctx, HELPER, (model) => {
    const found = bedOf(model, spec.bed);
    if (found.slab && spec.height !== undefined) throw new ScriptRunError(`${HELPER}: plants in a slab stand on its top. Leave out height.`);
    const standing = plantsOn(model, found.levelId, kit.plantTypes);
    const fill = fillPoints({
      outline: found.outline, exclusions: [...found.holes, ...exclusions], spacingMm, setbackMm: edgeSetbackMm,
      pattern: spec.pattern, ...(spec.rowAngleDeg !== undefined ? { angleDeg: spec.rowAngleDeg } : {}), maxPoints: maxPlants,
      standing,
      ...(scatter ? { scatter } : {}),
    });
    if (!fill.ok) {
      throw new ScriptRunError(fill.reason === "too_many"
        ? `${HELPER}: more than ${maxPlants} plants fit in "${spec.bed}" at this spacing. Widen the spacing or raise maxPlants (at most ${HARD_MAX}). Nothing was placed.`
        : `${HELPER}: ${fill.problem}.`);
    }
    const prefix = `${spec.bed}-${name}-r`;
    const laid = fill.points.map((p): CivilPlantingPlace => ({
      id: `${prefix}${p.row + 1}c${p.column + 1}`, row: p.row + 1, column: p.column + 1, xMm: p.at.x, yMm: p.at.y,
      status: p.takenBy === undefined ? "open" : "taken", ...(p.takenBy === undefined ? {} : { takenBy: p.takenBy }),
    }));
    const places = spec.mix ? shareOut(laid, kinds, standing, spec.groupSize ?? 1) : laid;
    const mix = spec.mix && kinds.map((k) => {
      const its = places.filter((p) => p.plant === k.key);
      return { plant: k.key, count: its.length, open: its.filter((p) => p.status === "open").length };
    });
    const placeById = new Map(places.map((p) => [p.id, p]));
    // One moved to another level, or no longer a plant, keeps its id but isn't on its place either.
    const plantAt = new Map(standing.map((p) => [p.id, p.at]));
    const outOfPlace = Object.values(model.elements)
      .filter((el) => el.id.startsWith(prefix) && /^\d+c\d+$/.test(el.id.slice(prefix.length)))
      .filter((el) => {
        const [place, stands] = [placeById.get(el.id), plantAt.get(el.id)];
        return !place || !stands || (spec.mix !== undefined && !place.plant) || distance(stands, { x: place.xMm, y: place.yMm }) > SLACK_MM;
      })
      .map((el) => el.id);
    const open = places.filter((p) => p.status === "open").length;
    return {
      bed: found,
      layout: { bed: spec.bed, name, pattern: spec.pattern, spacingMm, edgeSetbackMm, count: places.length, open, taken: places.length - open, places, outOfPlace, ...(mix ? { mix } : {}), created: [] },
    };
  });
  if (spec.create !== true) return layout;
  if (layout.outOfPlace.length > 0) {
    throw new ScriptRunError(`${HELPER}: "${spec.bed}" already has ${layout.outOfPlace.length} plant${layout.outOfPlace.length === 1 ? "" : "s"} from an earlier "${name}" layout that would be out of place in this one (${layout.outOfPlace.slice(0, 5).join(", ")}${layout.outOfPlace.length > 5 ? ", …" : ""}). Delete them first, or give this layout another name. Nothing was placed.`);
  }
  const open = layout.places.filter((p) => p.status === "open");
  if (open.length === 0) return layout;
  return { ...layout, created: plantAll(ctx, HELPER, open, kinds, (_place, plant) => kit.plant({ ...plant, level: bed.levelId, ...(bed.slab ? { onSlab: spec.bed } : {}) }, spec.height)) };
}
