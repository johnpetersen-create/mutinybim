// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind,
  localBounds,
  planObstaclesInBand,
  resolveGeometry,
  sha256HexOf,
  STANDING_SPOTS_BAND,
  standingSpots,
  type BimElement,
  type LookPoint,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type PlanObstacle,
  type StandingSpot,
  type StandingSpotRefusal,
  type WalkGame,
} from "@permitzip/bim-kernel";
import { elementName, type Finding } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { equipment, type PlanPoint } from "./kit-building";
import { checks, clashRuleIds, type ClashCheckSpec, type ClashType } from "./kit-checks";
import type { GameRuleSpec, GameSpec } from "./kit-games";
import { parts } from "./kit-parts";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { onCompleteWorking } from "./working";

/**
 * `games.fromFindings`: a walk game made from what the model's own checks find.
 * It runs one check, picks findings a walking person can see and get to, and puts
 * a stand by each, and by a few things no finding names. The stands and their
 * numbers come from the findings, so running it again after the design has changed
 * brings the same game up to date.
 */

/** The part people use to make a call. Default: a post with a flag. */
export interface GameStandSpec {
  /** A part type's id. */
  readonly type: string;
  /** Its interaction, and the state that means it was called. It starts in another. */
  readonly interaction: string;
  readonly state: string;
}

/** What `games.fromFindings` checks with: a `checks.clashes` spec without its reach, which is always the game's whole level. */
export type GameCheckSpec = Omit<ClashCheckSpec, "scope" | "level" | "ids" | "involving" | "idPrefix" | "maxFindings" | "types">;

/** A mistake of your own for the game: something you saw that no check looks for. */
export interface OwnFindSpec {
  /** Stays the same from run to run, and so does its number. Default: made from `about`, or else from where it is. */
  readonly id?: string;
  /** What it is about: an element's id, or a mark. With several of that name, the one on the game's level. */
  readonly about?: string;
  /** Where it is seen from. The stand goes as near there as it can. Default: beside the thing, in sight of it. */
  readonly at?: PlanPoint;
  /** One sentence: what is wrong. A right call reads it. At most 160 characters. */
  readonly why: string;
}

export interface FindingGameSpec {
  /** The 3D view that holds the game. Default: made from the name, so the same name brings the same game up to date. */
  readonly id?: string;
  readonly name: string;
  readonly title?: string;
  readonly intro?: string;
  readonly level: string;
  /** How many mistakes to look for, your own among them. Default 8, at most 20. */
  readonly finds?: number;
  /** Mistakes of your own. They come first, and stay in the game until you take them out of the list or what they are about is gone. */
  readonly own?: readonly OwnFindSpec[];
  /** How many stands go by things no finding names. Default 4, at most 10. */
  readonly decoys?: number;
  /** Which findings to use. Default: hard clashes, clearances, dedicated space and door clearance. */
  readonly types?: readonly ClashType[];
  /** Only findings about something of one of these disciplines ("plumbing"). */
  readonly disciplines?: readonly string[];
  /** Only the findings this says yes to. */
  readonly pick?: (finding: Finding) => boolean;
  /** What a right call reads. Default: the finding's own words. */
  readonly say?: (finding: Finding) => string;
  readonly check?: GameCheckSpec;
  /** Where people begin. Default: the most open place in the level's largest space. */
  readonly start?: PlanPoint;
  /** The width that stays open round every stand, and that must reach it. Default 36 in. */
  readonly passage?: Measure;
  /** The same through a doorway. Default 32 in. */
  readonly doorway?: Measure;
  /** How far apart two finds are. Default 2.5 m. */
  readonly apart?: Measure;
  readonly stand?: GameStandSpec;
  /** Default 10 for a right call. */
  readonly points?: number;
  /** What a wrong call costs. Default 5. */
  readonly wrongPoints?: number;
  /** Default 600. */
  readonly timeLimitSeconds?: number;
}

export interface GameFind {
  /** The stand's mark, and first in what a call reads. It stays the same for as long as the finding does. */
  readonly number: number;
  readonly stand: string;
  /** Made from the finding's id, for an id of your own that must come from it. */
  readonly key: string;
  /** What is wrong, in the words a right call reads. */
  readonly says: string;
  /** What it is about. */
  readonly elementIds: readonly string[];
  /** Absent: one of your own. */
  readonly finding?: Finding;
}

export interface FindingGame {
  /** The 3D view with the game. Null: there was nothing to find, and no game to bring up to date. */
  readonly view: string | null;
  readonly finds: readonly GameFind[];
  readonly decoys: readonly { readonly number: number; readonly stand: string; readonly element: string }[];
  /** Numbers the game had that nothing stands behind any more. */
  readonly gone: readonly number[];
  /** Findings that fit what was asked for. */
  readonly findings: number;
  /** Findings looked at and left out, by why. */
  readonly leftOut: Readonly<Record<StandingSpotRefusal, number>>;
  /** Your own that got no stand, by their place in the list, and why. `not_there`: nothing has that id or mark. `taken`: something else has its stand's id. */
  readonly ownLeftOut: readonly { readonly index: number; readonly why: StandingSpotRefusal | "not_there" | "taken" }[];
  /** Things the game named as stands that weren't made for it, or no longer look it. They were left as they are, and the game no longer names them. */
  readonly leftAlone: readonly string[];
}

export interface GameFindStatus {
  readonly number: number;
  readonly stand: string;
  readonly key: string;
  /** False: the checks no longer find it, or what one of your own is about is gone. */
  readonly wrong: boolean;
  readonly says: string;
  readonly elementIds: readonly string[];
  /** Absent: it is fixed, or one of your own. */
  readonly finding?: Finding;
}

const GAME_OPTIONS = knownOptionKeys<FindingGameSpec>({
  id: true, name: true, title: true, intro: true, level: true, finds: true, own: true, decoys: true, types: true, disciplines: true, pick: true, say: true, check: true,
  start: true, passage: true, doorway: true, apart: true, stand: true, points: true, wrongPoints: true, timeLimitSeconds: true,
});
const OWN_OPTIONS = knownOptionKeys<OwnFindSpec>({ id: true, about: true, at: true, why: true });
const TYPES: readonly ClashType[] = ["hard", "clearance", "dedicated_space", "door_clearance"];
const MAX_FINDS = 20;
const MAX_DECOYS = 10;
const MM_PER_FT = 304.8;
const SAY_CHARS = 200;
const WHY_CHARS = 160;
/** What a person sees walking along without looking up. */
const EASY_TO_SEE_MM = 2400;
const SEVERITIES = ["error", "warning", "info"];
/** How the key of one of the author's own begins. */
const OWN = "own-";
const KEY = new RegExp(`^(${OWN})?[0-9a-f]{10}$`);
/** What every game made here has, whatever it finds. */
const ROLE = "finder";
const FOUND = "found";
const RIGHT = "Right: ";
const STAND_TYPE = "games.call-stand";
/** The stand's own record of the game it was made for: the id of its view. */
const MADE_FOR = "made_for";
const STAND: GameStandSpec = { type: STAND_TYPE, interaction: "call", state: "Called" };
/** Things too big to stand beside and mean. */
const DECOY_MAX_MM = 3000;

const mm = (value: number): Measure => measure("length", value, "mm");
const keyOf = (id: string): string => sha256HexOf(id).slice(0, 10);

function lengthMm(value: Measure | undefined, fallback: number, what: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "object" || value.kind !== "length") throw new ScriptRunError(`games.fromFindings ${what} must be a length, such as units.in(36).`);
  refuseExtraUnit(value, `games.fromFindings ${what}`);
  const size = measureIn(value, "mm");
  if (!(size > 0)) throw new ScriptRunError(`games.fromFindings ${what} must be more than zero.`);
  return size;
}
function whole(value: number | undefined, fallback: number, least: number, most: number, what: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < least || value > most) throw new ScriptRunError(`games.fromFindings ${what} must be a whole number from ${least} to ${most}.`);
  return value;
}

/** A post with a flag that swings up when someone calls it. Its front is -y. */
function standType(): PartTypeDefinition {
  const stand = parts.part("Call stand", { type: "With a flag", category: "generic" });
  stand.instanceParam("flag", { label: "Flag", kind: "angle", min: 0, max: 90, default: 0 });
  stand.instanceParam(MADE_FOR, { label: "Made for the game", kind: "text", default: "" });
  stand.cylinder({ diameter: mm(240), height: mm(20) }, { id: "base", material: "#3b3f46" });
  stand.cylinder({ diameter: mm(36), height: mm(1080) }, { base: mm(20), id: "post", material: "#c9ccd1" });
  stand.box({ length: mm(180), width: mm(16), height: mm(120) }, { y: mm(-26), base: mm(960), id: "plate", material: "#f4c430" });
  stand.box({ length: mm(24), width: mm(8), height: mm(170) }, { y: mm(30), base: mm(900), id: "arm", material: "#d7263d" });
  stand.mechanism({
    bodies: [{ id: "arm", name: "Flag", features: ["arm"] }],
    joints: [{ kind: "revolute", id: "hinge", name: "Flag hinge", parent: "ground", child: "arm", axis: { at: { x: 0, y: 30, z: 1070 }, along: "y" }, value: { formula: "2 * flag" } }],
    closures: [],
  });
  stand.interaction({ id: STAND.interaction, name: "Call stand", trigger: "use", seconds: 0.35, states: [{ name: "Waiting", action: "Take it back", values: { flag: 0 } }, { name: STAND.state, action: "Call a mistake here", values: { flag: 90 } }] });
  return stand.build();
}

/** What disciplines an element belongs to, by what it is filed under. */
const disciplineOf = (el: BimElement | undefined): string | undefined => el?.partition?.discipline;

/** The next of each group in turn, the group of the worst first. */
function inTurns<T>(list: readonly T[], groupOf: (item: T) => string): T[] {
  const groups = new Map<string, T[]>();
  for (const item of list) {
    const group = groupOf(item);
    const there = groups.get(group);
    if (there) there.push(item); else groups.set(group, [item]);
  }
  const out: T[] = [];
  for (let i = 0; out.length < list.length; i++) for (const group of groups.values()) {
    const item = group[i];
    if (item !== undefined) out.push(item);
  }
  return out;
}

/** What is easy to see from where people walk first, the worst of it first, and disciplines and rules in turn. */
function worstFirst(findings: readonly Finding[], floorFt: number, groupOf: (finding: Finding) => string): Finding[] {
  const rank = ({ at, severity }: Finding) => ((at.z_ft - floorFt) * MM_PER_FT <= EASY_TO_SEE_MM ? 0 : SEVERITIES.length) + SEVERITIES.indexOf(severity);
  return inTurns([...findings].sort((a, b) => rank(a) - rank(b)), groupOf);
}

interface OwnFind { readonly index: number; readonly key: string; readonly why: string; readonly about?: string; readonly at?: { readonly x: number; readonly y: number } }

function ownFinds(given: readonly OwnFindSpec[] | undefined, caller: string): OwnFind[] {
  if (given === undefined) return [];
  if (!Array.isArray(given)) throw new ScriptRunError(`${caller} own must be a list of { about, at, why }.`);
  if (given.length > MAX_FINDS) throw new ScriptRunError(`${caller} own: at most ${MAX_FINDS}.`);
  const keys = new Set<string>();
  return given.map((own: OwnFindSpec, index) => {
    const what = `${caller} own[${index}]`;
    assertKnownOptions(own, OWN_OPTIONS, what);
    const why = typeof own.why === "string" ? own.why.trim() : "";
    if (!why || why.length > WHY_CHARS) throw new ScriptRunError(`${what} needs why: what is wrong, in at most ${WHY_CHARS} characters.`);
    const about = own.about?.trim();
    const at = own.at && { x: measureIn(own.at.x, "mm"), y: measureIn(own.at.y, "mm") };
    if (!about && !at) throw new ScriptRunError(`${what} needs about (an id or a mark), or at: { x, y }.`);
    const key = OWN + keyOf(own.id?.trim() || about || `${Math.round(at?.x ?? 0)},${Math.round(at?.y ?? 0)}`);
    if (keys.has(key)) throw new ScriptRunError(`${what} is the same as one before it. Give each an id of its own.`);
    keys.add(key);
    return { index, key, why, ...(about ? { about } : {}), ...(at ? { at } : {}) };
  });
}

/** The elements each id or mark names, the id's own first, in one pass over the model. A mark can be on every floor. */
function named(model: ModelState, names: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const out = new Map(names.map((name): [string, string[]] => [name, model.elements[name] ? [name] : []]));
  const marks = new Map<string, string[][]>();
  for (const [name, ids] of out) {
    const low = name.toLowerCase();
    marks.set(low, [...(marks.get(low) ?? []), ids]);
  }
  if (marks.size > 0) for (const el of Object.values(model.elements)) {
    if ("mark" in el && typeof el.mark === "string") for (const ids of marks.get(el.mark.trim().toLowerCase()) ?? []) if (!ids.includes(el.id)) ids.push(el.id);
  }
  return out;
}

interface Extent { readonly min: LookPoint["at"]; readonly max: LookPoint["at"] }

/** How far each body on a level reaches, over all its pieces. A piece with no height of its own is on the floor. */
function extents(obstacles: readonly PlanObstacle[], floorMm: number): ReadonlyMap<string, Extent> {
  const out = new Map<string, Extent>();
  for (const { id, outline, zMm } of obstacles) {
    const was = out.get(id);
    const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y), zs = [zMm?.bottom ?? floorMm, zMm?.top ?? floorMm];
    if (was) { xs.push(was.min.x, was.max.x); ys.push(was.min.y, was.max.y); zs.push(was.min.z, was.max.z); }
    out.set(id, { min: { x: Math.min(...xs), y: Math.min(...ys), z: Math.min(...zs) }, max: { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) } });
  }
  return out;
}
const middleOf = ({ min, max }: Extent): LookPoint["at"] => ({ x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 });

interface Stand { readonly number: number; readonly find: boolean; readonly id: string; readonly key: string; readonly part: PartInstance | undefined }

interface Stands { readonly made: Stand[]; readonly others: { readonly number: number; readonly id: string }[] }

/** What the game names as a stand: the ones made here for it, and the rest, which someone else put there. */
function namedStands(model: ModelState, view: string, game: WalkGame | undefined): Stands {
  const made: Stands["made"] = [], others: Stands["others"] = [];
  for (const [name, id] of Object.entries(game?.bindings.parts ?? {})) {
    const [, kind, digits] = /^(find|decoy)-(\d+)$/.exec(name) ?? [];
    if (!kind || !id) continue;
    const number = Number(digits), el = model.elements[id], key = id.startsWith(`${view}-`) ? id.slice(view.length + 1) : "";
    // Gone already: only its number is left to keep.
    if (KEY.test(key) && (!el || (el.kind === "part" && madeFor(model, el, view, number, game?.rules?.find((r) => r.id === name)?.when)))) {
      made.push({ number, find: kind === "find", id, key, part: el?.kind === "part" ? el : undefined });
    } else others.push({ number, id });
  }
  return { made, others };
}

/** The same, with the stands that are the game's own though it no longer names them: they hold its id, at the id they were given here. */
function standsOf(model: ModelState, view: string, game: WalkGame | undefined): Stands {
  const { made, others } = namedStands(model, view, game);
  const known = new Set(made.map((s) => s.id)), numbers = new Set(made.map((s) => s.number));
  if (game) for (const part of elementsOfKind(model.elements, "part")) {
    if (part.typeId !== STAND_TYPE || part.values[MADE_FOR] !== view || known.has(part.id) || !part.id.startsWith(`${view}-`)) continue;
    const number = Number(part.mark), key = part.id.slice(view.length + 1);
    if (!KEY.test(key) || !Number.isInteger(number) || number < 1 || numbers.has(number)) continue;
    numbers.add(number);
    made.push({ number, find: game.rules?.some((r) => r.id === `find-${number}`) ?? false, id: part.id, key, part });
  }
  return { made, others };
}

/** The part says itself that it was made for this game. The stand made here holds the game's id. Another type has its number for a mark, and does what the game's rule waits for. */
function madeFor(model: ModelState, part: PartInstance, view: string, number: number, waits: NonNullable<WalkGame["rules"]>[number]["when"] = []): boolean {
  if (part.typeId === STAND_TYPE) return part.values[MADE_FOR] === view;
  const type = model.elements[part.typeId];
  const does = new Set((type?.kind === "part_type" ? type.definition.interactions ?? [] : []).map((i) => i.id));
  return part.mark === String(number) && waits.some((w) => "interaction" in w && typeof w.interaction === "string" && does.has(w.interaction));
}

/** Every game's stands. No finding or decoy is about one of them. */
function standsOfAll(model: ModelState): ReadonlySet<string> {
  return new Set([
    ...elementsOfKind(model.elements, "part").filter((p) => p.typeId === STAND_TYPE).map((p): string => p.id),
    ...elementsOfKind(model.elements, "view").flatMap((v) => (v.deleted ? [] : namedStands(model, v.id, v.props?.walkGame).made.map((s) => s.id))),
  ]);
}

/** A game someone wrote by hand is theirs: it is never written over. */
function mayReplace(model: ModelState, view: string, caller: string): void {
  const game = gameOn(model, view);
  if (!game) return;
  const { made, others } = standsOf(model, view, game);
  const like = game.roles.some((r) => r.id === ROLE) && game.counters?.some((c) => c.id === FOUND);
  if (!like || (others.length > 0 && made.length === 0)) throw new ScriptRunError(`${caller}: "${view}" already holds a game that wasn't made here, so it was left as it is. Give this one another id or name.`);
}

const gameOn = (model: ModelState, view: string): WalkGame | undefined => {
  const el = model.elements[view];
  return el?.kind === "view" && !el.deleted ? el.props?.walkGame : undefined;
};

function runCheck(ctx: ScriptContext, level: string, check: GameCheckSpec = {}): readonly Finding[] {
  return checks.clashes(ctx, { ...check, scope: "all", level });
}

const levelName = (model: ModelState, id: string): string => {
  const level = model.elements[id];
  if (level?.kind !== "level") throw new ScriptRunError(`games.fromFindings needs the level "${id}".`);
  return level.name;
};

/** Things no finding names, away from everything a finding is about, in an order of their own that stays the same. */
function plainThings(model: ModelState, bodies: ReadonlyMap<string, Extent>, floorMm: number, named: ReadonlySet<string>, findings: readonly LookPoint[], awayMm: number): LookPoint[] {
  const out: LookPoint[] = [];
  for (const [id, extent] of bodies) {
    const { min, max } = extent, kind = model.elements[id]?.kind;
    if (named.has(id) || !kind || kind === "wall") continue;
    if (Math.max(max.x - min.x, max.y - min.y) > DECOY_MAX_MM || max.z < floorMm + 300 || min.z > floorMm + 2600) continue;
    const at = middleOf(extent);
    if (findings.some((f) => Math.hypot(f.at.x - at.x, f.at.y - at.y) < awayMm)) continue;
    out.push({ id, at, of: [id] });
  }
  return out.map((point) => ({ point, key: keyOf(point.id) })).sort((a, b) => (a.key < b.key ? -1 : 1)).map(({ point }) => point);
}

/** `save` is `games.save`, handed in so the two files need not know each other. */
export function gameFromFindings(ctx: ScriptContext, spec: FindingGameSpec, save: (ctx: ScriptContext, spec: GameSpec) => string): FindingGame {
  const caller = "games.fromFindings";
  assertKnownOptions(spec, GAME_OPTIONS, caller);
  if (typeof spec.name !== "string" || !spec.name.trim()) throw new ScriptRunError(`${caller} needs a name.`);
  if (typeof spec.level !== "string") throw new ScriptRunError(`${caller} needs the level the game is on.`);
  const own = ownFinds(spec.own, caller);
  const count = whole(spec.finds, 8, 1, MAX_FINDS, "finds");
  const decoyCount = whole(spec.decoys, 4, 0, MAX_DECOYS, "decoys");
  const widthMm = lengthMm(spec.passage, 914.4, "passage");
  const doorWidthMm = Math.min(lengthMm(spec.doorway, 812.8, "doorway"), widthMm);
  const apartMm = lengthMm(spec.apart, 2500, "apart");
  const view = spec.id?.trim() || `game-${spec.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "findings"}`;
  const levelId = levelOf(ctx, spec.level, `${caller} level`);
  const start = spec.start && { x: measureIn(spec.start.x, "mm"), y: measureIn(spec.start.y, "mm") };
  const stand = spec.stand ?? STAND;

  // The one check. What it says about the game's own stands is not a mistake in the design.
  const level = onCompleteWorking(ctx, caller, (model) => { mayReplace(model, view, caller); return levelName(model, levelId); }, `${caller} looks for what stands in the way and what no finding names. Set reads: { all: true } and run the script again.`);
  const found = runCheck(ctx, level, spec.check);

  if (!spec.stand && onCompleteWorking(ctx, caller, (model) => !model.elements[STAND_TYPE])) ctx.edit({ type: "save_part_types", types: [{ typeId: STAND_TYPE, definition: standType() }] });

  const made = onCompleteWorking(ctx, caller, (model) => {
    const { elements } = model;
    const type = elements[stand.type];
    if (type?.kind !== "part_type") throw new ScriptRunError(`${caller} stand: no part type "${stand.type}" here.`);
    const size = localBounds(resolveGeometry(type.definition));
    const { made: had, others } = standsOf(model, view, gameOn(model, view));
    const stands = standsOfAll(model);
    const findings = found.filter((f) => !f.elementIds.some((id) => stands.has(id)));
    const point = (f: Finding): LookPoint => ({ id: f.id, at: { x: f.at.x_ft * MM_PER_FT, y: f.at.y_ft * MM_PER_FT, z: f.at.z_ft * MM_PER_FT }, of: f.elementIds });
    const kept = new Map(had.map((s) => [s.key, s] as const));
    // Something else has the id a stand here would get.
    const taken = (key: string) => elements[`${view}-${key}`] !== undefined && !kept.get(key)?.part;
    const was = (key: string, p: LookPoint): LookPoint => { const part = kept.get(key)?.part; return part ? { ...p, was: part.position } : p; };
    const keptFirst = <T extends LookPoint>(list: readonly T[], find: boolean) => {
      const mine = (p: T) => kept.get(keyOf(p.id))?.find === find;
      return [...list.filter(mine), ...list.filter((p) => !mine(p))];
    };

    const rules = clashRuleIds(spec.types ?? TYPES);
    const disciplines = spec.disciplines?.length ? new Set(spec.disciplines) : null;
    const inPlay = findings.filter((f) => f.elementIds.length > 0 && rules.has(f.rule)
      && (!disciplines || f.elementIds.some((id) => disciplines.has(disciplineOf(elements[id]) ?? "")))
      && (!spec.pick || spec.pick(f)));
    const group = (f: Finding) => `${[...new Set(f.elementIds.map((id) => disciplineOf(elements[id]) ?? ""))].sort().join("+")} ${f.rule}`;
    const read = planObstaclesInBand(model, levelId, STANDING_SPOTS_BAND);
    const floorMm = read.bandMm.bottom - STANDING_SPOTS_BAND.bottomMm;
    const wanted = keptFirst(worstFirst(inPlay, floorMm / MM_PER_FT, group).filter((f) => !taken(keyOf(f.id))).map((f) => was(keyOf(f.id), point(f))), true);

    // The author's own, by key: that is their id in the search.
    const ids = named(model, own.flatMap((o) => (o.about ? [o.about] : [])));
    const bodies = extents(read.obstacles, floorMm);
    const ownLeftOut: { index: number; why: StandingSpotRefusal | "not_there" | "taken" }[] = [];
    const ownPoints = own.flatMap((o): LookPoint[] => {
      if (taken(o.key)) { ownLeftOut.push({ index: o.index, why: "taken" }); return []; }
      const those = o.about === undefined ? [] : ids.get(o.about) ?? [];
      // The one on this level, when several have the name.
      const id = those.find((it) => bodies.has(it)) ?? those[0];
      if (o.about !== undefined && id === undefined) { ownLeftOut.push({ index: o.index, why: "not_there" }); return []; }
      const body = id === undefined ? undefined : bodies.get(id);
      const at = body ? middleOf(body) : (o.at && { ...o.at, z: floorMm });
      if (!at) { ownLeftOut.push({ index: o.index, why: "hidden" }); return []; }
      return [was(o.key, { id: o.key, at, of: id === undefined ? [] : [id], ...(o.at ? { from: o.at } : {}) })];
    });

    const all = [...findings.map(point), ...ownPoints];
    const plain = decoyCount > 0
      ? plainThings(model, bodies, floorMm, new Set([...stands, ...all.flatMap((p) => p.of)]), all, apartMm).filter((p) => !taken(keyOf(p.id)))
      : [];
    // Only this game's own stands are out of the way: they move. Another game's stay where they are.
    const placed = standingSpots(model, {
      read, ...(start ? { start } : {}), ignore: new Set(had.map((s) => s.id)), apartMm, widthMm, doorWidthMm,
      sizeMm: Math.hypot(size.max[0] - size.min[0], size.max[1] - size.min[1]), heightMm: size.max[2],
      wanted: [{ points: [...ownPoints, ...wanted], count: Math.max(count, ownPoints.length) }, { points: keptFirst(plain.map((p) => was(keyOf(p.id), p)), false), count: decoyCount }],
    });

    // Numbers stay with what they were given to. New ones take the next free, by key, so no number says which stands are right.
    const [finds = [], decoys = []] = placed.spots;
    const mine = new Map(own.map((o) => [o.key, o] as const));
    for (const o of own) { const why = placed.refused.get(o.key); if (why) ownLeftOut.push({ index: o.index, why }); }
    const about = new Map(ownPoints.map((p) => [p.id, p.of] as const));
    const spots = [...finds.map((spot) => ({ spot, find: true })), ...(finds.length > 0 ? decoys.map((spot) => ({ spot, find: false })) : [])].map((s) => ({ ...s, key: mine.has(s.spot.id) ? s.spot.id : keyOf(s.spot.id) }));
    const numbers = new Map(spots.flatMap(({ key }) => { const n = kept.get(key)?.number; return n === undefined ? [] : [[key, n] as const]; }));
    // A number that goes this time isn't given out again now: someone may still have it written down.
    let next = Math.max(0, ...[...had, ...others].map((s) => s.number));
    for (const { key } of [...spots].sort((a, b) => (a.key < b.key ? -1 : 1))) if (!numbers.has(key)) numbers.set(key, ++next);
    const byId = new Map(inPlay.map((f) => [f.id, f] as const));
    const behind = (id: string): Pick<GameFind, "says" | "elementIds" | "finding"> | undefined => {
      const finding = byId.get(id), o = mine.get(id);
      if (o) return { says: o.why, elementIds: about.get(id) ?? [] };
      return finding && { says: spec.say?.(finding) ?? finding.message, elementIds: finding.elementIds, finding };
    };
    return {
      had, leftAlone: [...new Set(others.filter(({ id }) => elements[id]).map(({ id }) => id))].sort(), start: placed.start, ownLeftOut: ownLeftOut.sort((a, b) => a.index - b.index), findings: inPlay.length, refused: placed.refused, inPlay: new Set(inPlay.map((f) => f.id)),
      spots: spots.map(({ spot, find, key }) => ({ spot, find, key, number: numbers.get(key) ?? 0, behind: find ? behind(spot.id) : undefined, part: kept.get(key)?.part, name: elements[spot.id] ? elementName(elements, elements[spot.id] as BimElement) : "" })),
    };
  });

  const leftOut: Record<StandingSpotRefusal, number> = { hidden: 0, near_another: 0, no_room: 0, not_reached: 0 };
  for (const [id, why] of made.refused) if (made.inPlay.has(id)) leftOut[why]++;
  const standId = (key: string) => `${view}-${key}`;
  const now = new Set(made.spots.map(({ key }) => key));
  const old = made.had.filter((s) => !now.has(s.key));
  const finds = made.spots.flatMap(({ behind, number, key }): GameFind[] => (behind ? [{ number, stand: standId(key), key, ...behind }] : [])).sort((a, b) => a.number - b.number);
  const decoys = made.spots.flatMap(({ find, spot, number, key, name }) => (find ? [] : [{ number, stand: standId(key), element: spot.id, name }])).sort((a, b) => a.number - b.number);
  const result = { finds, decoys: decoys.map(({ name: _, ...decoy }) => decoy), gone: old.filter((s) => s.find).map((s) => s.number).sort((a, b) => a - b), findings: made.findings, leftOut, ownLeftOut: made.ownLeftOut, leftAlone: made.leftAlone };
  const { start: begin } = made;
  if (!begin && (made.had.length > 0 || made.findings > 0 || own.length > made.ownLeftOut.length)) throw new ScriptRunError(`${caller}: nothing on "${level}" to walk on. Give start: { x, y }.`);
  if (!begin || (finds.length === 0 && made.had.length === 0)) return { view: null, ...result };

  for (const { spot, key, number, part } of made.spots) stands(ctx, view, stand.type, levelId, standId(key), spot, number, part);

  const called = (name: string) => ({ part: name, interaction: stand.interaction, state: stand.state });
  const name = (find: boolean, number: number) => `${find ? "find" : "decoy"}-${number}`;
  // What one of the author's own is about is named in the game, since no check can say it again.
  const abouts = finds.flatMap((f): [string, string][] => { const [id] = f.elementIds; return !f.finding && id ? [[`about-${f.number}`, id]] : []; });
  const names = [...finds.map((f) => ({ name: name(true, f.number), id: f.stand })), ...decoys.map((d) => ({ name: name(false, d.number), id: d.stand }))];
  const words = (number: number, text: string) => `${number}. ${text}`.slice(0, SAY_CHARS);
  const rules: GameRuleSpec[] = [
    ...finds.map((f): GameRuleSpec => ({
      id: name(true, f.number), when: { kind: "used", ...called(name(true, f.number)) }, times: 1,
      do: [{ kind: "count", counter: "score", by: spec.points ?? 10 }, { kind: "count", counter: FOUND, by: 1 }, { kind: "sound", sound: "chime" }, { kind: "say", text: words(f.number, RIGHT + f.says), seconds: 12 }],
    })),
    ...decoys.map((d): GameRuleSpec => ({
      id: name(false, d.number), when: { kind: "used", ...called(name(false, d.number)) }, times: 1,
      do: [{ kind: "sound", sound: "buzzer" }, { kind: "say", text: words(d.number, d.name ? `No finding names this one (${d.name}).` : "No finding names this one."), seconds: 6 }],
    })),
  ];
  save(ctx, {
    id: view, name: spec.name, ...(spec.title ? { title: spec.title } : {}), level: levelId, timeLimitSeconds: spec.timeLimitSeconds ?? 600,
    intro: finds.length === 0 ? "Everything this game had to find is fixed." : spec.intro ?? `${finds.length} of the ${names.length} stands are by something that is wrong. Look around each one and call it if you see it. A wrong call costs points.`,
    parts: Object.fromEntries([...names.map((n) => [n.name, n.id] as const), ...abouts]),
    roles: [{ id: ROLE, name: "Finder", many: 8, start: { x: mm(begin.x), y: mm(begin.y) } }],
    counters: [{ id: FOUND, label: "Found" }],
    ...(finds.length > 0 ? { objectives: [{ id: "all", label: finds.length === 1 ? "Find what is wrong" : `Find all ${finds.length}`, role: ROLE, kind: "event", when: { kind: "counter", counter: FOUND, atLeast: finds.length } }] } : {}),
    ...(decoys.length > 0 ? { penalties: [{ id: "wrong", label: "Called something no finding names", points: spec.wrongPoints ?? 5, when: decoys.map((d) => ({ kind: "used" as const, ...called(name(false, d.number)) })) }] } : {}),
    locks: names.map((n) => ({ part: n.name, if: [{ kind: "state" as const, ...called(n.name), not: true }], say: "Already called." })),
    rules,
  });
  // Last, once the game no longer names them.
  const stale = old.flatMap((s) => (s.part ? [s.id] : []));
  if (stale.length > 0) ctx.edit({ type: "delete_elements", ids: stale, policy: "cascade" });
  return { view, ...result };
}

/** Put a stand where it goes: a new one, or the one that is there. */
function stands(ctx: ScriptContext, view: string, type: string, level: string, id: string, spot: StandingSpot, number: number, there: PartInstance | undefined): void {
  // Its front, -y, is where someone stands to look past it at the point.
  const turn = (((spot.turnDeg + 90) % 360) + 360) % 360;
  if (!there) {
    equipment.place(ctx, { id, type, level, mark: String(number), at: { x: mm(spot.at.x), y: mm(spot.at.y) }, rotationDeg: turn, ...(type === STAND_TYPE ? { values: { [MADE_FOR]: view } } : {}) });
    return;
  }
  const delta = { x: spot.at.x - there.position.x, y: spot.at.y - there.position.y };
  if (Math.hypot(delta.x, delta.y) <= 1) return;
  ctx.edit({ type: "move_elements", ids: [id], delta });
  const angleDeg = turn - there.rotationDeg;
  if (Math.abs(angleDeg % 360) > 0.5) ctx.edit({ type: "rotate_elements", ids: [id], angleDeg });
}

/** What each of the game's numbers stands for now. Runs the check once. */
export function findsOfGame(ctx: ScriptContext, view: string, check?: GameCheckSpec): readonly GameFindStatus[] {
  const caller = "games.finds";
  const { finds, level } = onCompleteWorking(ctx, caller, (model) => {
    const all = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.props?.walkGame && (v.id === view || v.name.trim().toLowerCase() === view.trim().toLowerCase()));
    const found = all.find((v) => v.id === view) ?? all[0];
    const game = found?.props?.walkGame;
    const [levelId] = Object.values(game?.bindings.levels ?? {});
    if (!found || !game || !levelId) throw new ScriptRunError(`${caller}: no view "${view}" holds a game made by games.fromFindings.`);
    const finds = standsOf(model, found.id, game).made.filter((s) => s.find).map((s) => {
      const about = game.bindings.parts?.[`about-${s.number}`];
      return { ...s, says: saidBy(game, s.number), about: about ? [about] : [], there: !about || model.elements[about] !== undefined };
    });
    return { finds, level: levelName(model, levelId) };
  }, `${caller} checks the whole level. Set reads: { all: true } and run the script again.`);
  if (finds.length === 0) return [];
  const byKey = new Map(finds.some((f) => !f.key.startsWith(OWN)) ? runCheck(ctx, level, check).map((f) => [keyOf(f.id), f] as const) : []);
  return finds.map(({ number, id, key, says, about, there }): GameFindStatus => {
    const finding = byKey.get(key), mine = key.startsWith(OWN);
    return { number, stand: id, key, wrong: mine ? there : finding !== undefined, says, elementIds: mine ? about : finding?.elementIds ?? [], ...(finding ? { finding } : {}) };
  }).sort((a, b) => a.number - b.number);
}

/** What a right call of a number reads, without the number. */
function saidBy(game: WalkGame, number: number): string {
  const said = game.rules?.find((r) => r.id === `find-${number}`)?.do.find((d) => d.kind === "say");
  const text = said && "text" in said && typeof said.text === "string" ? said.text : "";
  const from = text.indexOf(RIGHT);
  return from < 0 ? text : text.slice(from + RIGHT.length);
}
