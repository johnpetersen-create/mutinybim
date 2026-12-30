import { avatarOf, AVATAR_BEHAVIOR, partAvatarSchema, type AvatarPose } from "../part-model/avatar";
import { broughtPictures } from "../materials/part-materials";
import { MESH_FILE_FORMAT, visualFileNamed } from "../part-model/mesh-file";
import { visualFileIn } from "../part-model/visual-file";
import { formulaNames, parseFormula } from "../part-model/formula";
import type { AnyPartModel } from "../part-model/schema-3";
import { PART_BEHAVIOR_POINT } from "../part-model/behavior-point";
import type { PartBehavior } from "../part-model/behaviors";
import type { PartPosition } from "../part-model/clearance";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { OPENING_ACCESSORY_PARAM, OPENING_WRAP_OFFSET, OPENING_WRAP_PARAMS, referencedParams, storedPartTypeDefinitionSchema, WALL_RECESS_OFFSET, WALL_RECESS_PARAMS, type ParamDef, type PartConnector, type PartTypeDefinition } from "../parts";
import type { PlayContext } from "./face";
import { GUEST_SOURCE } from "./guest-source";
import { playMaterial } from "./material";
import { namedOnly, sentOf, travels, type Decided } from "./named";
import { playValueKept } from "./values";

/** Parameters code looks up by name, whatever the part's drawing says. */
const NAMED: readonly string[] = [OPENING_ACCESSORY_PARAM.name, OPENING_WRAP_OFFSET.name, WALL_RECESS_OFFSET.name, ...[...OPENING_WRAP_PARAMS, ...WALL_RECESS_PARAMS].map((p) => p.name), "material_id"];

/** Its label is a note to whoever fills the part in, so the name stands in for it. */
const PARAM: Decided<ParamDef> = {
  name: true, label: false, kind: true, unit: true, min: true, max: true, maxLength: true, choices: true, required: true, default: true, showDefaultAsBlank: false, formula: true,
};
/** What it is joined by and how that is drawn. Loads, ratings and what it is called stay behind. */
const CONNECTOR = ["id", "domain", "systemKind", "position", "direction", "shape", "width", "height", "diameter", "widthAxis", "intake"] as const satisfies readonly (keyof PartConnector)[];
/** The space a position needs is for checks, not for walking. */
const POSITION: Decided<PartPosition> = { id: true, name: true, role: true, envelopes: false, values: true, sweep: true };

function connector(from: PartConnector): Record<string, unknown> {
  const out: Record<string, unknown> = { label: from.id };
  for (const key of CONNECTOR) if (from[key] !== undefined) out[key] = from[key];
  return out;
}

/** Every text in some JSON: its words and, unless `keys` is false, its keys. */
export function wordsIn(value: unknown, out: Set<string> = new Set(), keys = true): Set<string> {
  if (typeof value === "string") out.add(value);
  else if (Array.isArray(value)) for (const v of value) wordsIn(v, out, keys);
  else if (typeof value === "object" && value !== null) {
    for (const [key, v] of Object.entries(value)) {
      if (keys) out.add(key);
      wordsIn(v, out, keys);
    }
  }
  return out;
}

/** Sketches, features and bodies are named for the part editor. Their ids are what joins them. */
function unnamed<T>(value: T): T {
  if (Array.isArray(value)) return value.map(unnamed) as T;
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) out[key] = key === "name" && "id" in value ? value.id : unnamed(v);
  return out as T;
}

/**
 * The part's drawing without its names, its table of sizes, its plan symbols
 * or where a file that shapes it is kept: the file's digest says which one
 * it is. Its sketches and features are hundreds of fields deep and nearly all
 * of them draw, so what is sent is what the drawing's schema names, less
 * these. The play copy's test lists every text in that schema.
 */
function playedModel(model: AnyPartModel): AnyPartModel {
  const { features } = model;
  return {
    ...unnamed(model),
    types: [],
    ...("symbols" in model ? { symbols: [] } : {}),
    features: features.map((f) => f.kind === "imported" ? { ...unnamed(f), body: { ...f.body, fileId: "guest" } }
      : f.kind === "skin" && f.surface ? { ...unnamed(f), surface: { ...f.surface, fileId: "guest" } }
      : unnamed(f)),
  } as AnyPartModel;
}

/** What an avatar's pose is called is a note to whoever makes it, as is what a small movement is called. */
const POSE: Decided<AvatarPose> = { name: false, values: true };

function playedAvatar(stored: object): object {
  const { motions, layers, ...avatar } = partAvatarSchema.parse(stored);
  const poses = (list: readonly AvatarPose[]) => list.map((pose) => sentOf(pose, POSE));
  return {
    ...avatar,
    ...(motions ? { motions: motions.map((motion) => ({ ...motion, poses: poses(motion.poses) })) } : {}),
    ...(layers ? { layers: layers.map(({ name: _, ...layer }) => ({ ...layer, poses: poses(layer.poses) })) } : {}),
  };
}

/** What the part does besides stand there, as each kind's own schema names it. A kind whose add-on isn't on does nothing here either. */
function playedBehaviors(stored: readonly PartBehavior[]): PartBehavior[] {
  const rows = activePackSet().items(PART_BEHAVIOR_POINT);
  return stored.flatMap(({ kind, ...behavior }) => {
    const row = rows.find((r) => r.kind === kind);
    const own = row && namedOnly(row.schema, behavior);
    if (typeof own !== "object" || own === null) return [];
    return [{ ...(kind === AVATAR_BEHAVIOR.kind ? playedAvatar(own) : own), kind }];
  });
}

/** Whether the model's own record names this file; `look`: as a part's detailed look, and not as its shape. */
export type Given = (digest: string, look?: boolean) => boolean;

/**
 * Drawn all or partly from a file guests can't have. They get what travels inside the definition, and a stored file the
 * model's own record names (`given`), a solid's or a surface's that bends, which their page asks for by its digest.
 */
export function hasOutsideFile(def: PartTypeDefinition, given: Given): boolean {
  const look = visualFileIn(def);
  if (def.visualAsset !== undefined && !travels(def.visualAsset.uri) && (look === null || !given(look, true))) return true;
  return def.model?.features.some((f) => (f.kind === "skin" ? f.surface !== undefined && !given(f.surface.contentHash) : f.kind === "imported" && !(f.body.format === MESH_FILE_FORMAT && given(f.body.contentHash)))) ?? false;
}

/** Where a guest's copy says a detailed look is: only its digest does. No page takes this for an address, one from before looks were kept with a model included. */
const BY_DIGEST = "stored:";

/** The detailed look a guest gets: one that travels inside the type, or one that is kept with the model, by its digest alone. */
function playedLook(def: PartTypeDefinition): PartTypeDefinition["visualAsset"] {
  const { visualAsset } = def;
  if (!visualAsset || travels(visualAsset.uri)) return visualAsset;
  return visualFileIn(def) === null ? undefined : { ...visualAsset, uri: BY_DIGEST };
}

/** A guest's part type without a look the model has no record of: any script can write a digest, and the page would only ask for what it can't have. */
export function withKeptLook(played: PartTypeDefinition, elements: PlayContext["elements"]): PartTypeDefinition {
  const look = visualFileIn(played);
  if (look === null || visualFileNamed(elements, look)) return played;
  const { visualAsset: _not, ...plain } = played;
  return plain;
}

interface PlayedPartType {
  readonly definition: PartTypeDefinition;
  /** The instance values a placed part keeps. */
  readonly values: ReadonlySet<string>;
}

const played = new WeakMap<PartTypeDefinition, { readonly words: ReadonlySet<string>; readonly packs: PackSet; readonly type: PlayedPartType }>();

/**
 * A part type as a guest gets it: its shape, how it moves, what a person can
 * do with it and what that is called, with only the parameters those read. Its
 * description, source, connections' loads, clearances, drawings' symbols and
 * every other parameter stay behind.
 */
export function playPartType(def: PartTypeDefinition, words: ReadonlySet<string>): PlayedPartType {
  const made = played.get(def);
  const packs = activePackSet();
  if (made?.words === words && made.packs === packs) return made.type;
  const { hosting, datumFrames, model, positions, interactions, behaviors, materials } = def;
  const does = behaviors && playedBehaviors(behaviors);
  const brought = broughtPictures(def), visualAsset = playedLook(def);
  const drawn = namedOnly(storedPartTypeDefinitionSchema, {
    // People pick who to walk as by name. Any other part shows what its interactions are called, never its product.
    ...(avatarOf(def) ? { familyName: def.familyName, typeName: def.typeName } : { familyName: "Part", typeName: "Part" }),
    category: def.category,
    ...(hosting ? { hosting } : {}),
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: def.connectors.map(connector),
    geometry: def.geometry,
    symbol: [],
    tagFields: [],
    source: GUEST_SOURCE,
    ...(model ? { model: playedModel(model) } : {}),
    ...(visualAsset ? { visualAsset } : {}),
    ...(datumFrames ? { datumFrames } : {}),
    ...(positions ? { positions: positions.map((p) => ({ ...sentOf(p, POSITION), envelopes: [] })) } : {}),
    ...(interactions ? { interactions } : {}),
    ...(materials ? { materials: materials.map((m) => playMaterial(m, brought)) } : {}),
  }) as PartTypeDefinition;
  const params = new Map([...def.typeParams, ...def.instanceParams].map((p) => [p.name, p]));
  const kept = new Set<string>();
  const queue = [...referencedParams(drawn), ...wordsIn({ positions: drawn.positions, interactions: drawn.interactions, does }), ...words, ...NAMED, ...[...params.keys()].filter(playValueKept)];
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const param = params.get(name);
    if (!param || kept.has(name)) continue;
    kept.add(name);
    if (param.formula) queue.push(...formulaNames(parseFormula(param.formula)));
  }
  const keep = (list: readonly ParamDef[]) => list.filter((p) => kept.has(p.name)).map((p) => ({ ...sentOf(p, PARAM), label: p.name }));
  const type: PlayedPartType = {
    definition: {
      ...drawn,
      ...(does ? { behaviors: does } : {}),
      typeParams: keep(def.typeParams),
      instanceParams: keep(def.instanceParams),
      typeValues: Object.fromEntries(Object.entries(def.typeValues).filter(([key]) => kept.has(key))),
    },
    values: kept,
  };
  played.set(def, { words, packs, type });
  return type;
}
