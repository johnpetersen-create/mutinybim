import type { ImportPoint } from "@permitzip/bim-kernel";
import { GeometryReader, IDENTITY, apply, compose, hostFrame, rotate, type Frame } from "./import/geometry";
import { resolvedLengthScale, schemaEntity } from "./import/read-products";
import { isIfcGuid } from "./guid";
import { type ReadEntity, type StepToken } from "./read";
import { stepReal } from "./step";
import { StepPatch, StepPatchError } from "./step-patch";

/**
 * Move objects inside an IFC file by their placements alone (`step-patch.ts` keeps the rest of the file). A placement
 * only the moved object uses is rewritten where it stands; a shared one is never changed. What belongs to a moved
 * object goes with it (its openings and ports); whatever else is placed relative to it stays where it was.
 */

/** How the link sits in the model, mm and degrees: `readIfcSource`'s placement. */
export interface BasePlacement {
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  readonly rotationDeg: number;
}

/** One object's rigid move in the model, mm: turned about `about` (a plumb axis), then shifted by `by`. */
export interface BaseMove {
  readonly by: ImportPoint;
  readonly turnDeg: number;
  readonly about: { readonly x: number; readonly y: number };
  /** A door or window slid along its wall: its hole has to be one of its own. */
  readonly slid?: true;
}

export interface BaseObject {
  readonly globalId: string;
  readonly entity: string;
  readonly name: string | null;
}

/** The export can't be done without guessing. `objects` are the ones it is about, each with why. */
export class IfcBaseRefusal extends Error {
  constructor(message: string, readonly objects: readonly { readonly object: string; readonly why: string }[] = []) {
    super(message);
    this.name = "IfcBaseRefusal";
  }
}

export const objectWords = (o: BaseObject): string => `${o.entity}${o.name ? ` "${o.name.slice(0, 80)}"` : ""} (${o.globalId})`;

const minus = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const plus = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
/** The other way round: a frame's axes are square to each other, so its inverse is its transpose. */
function inverse(f: Frame): Frame {
  const t: Frame = { o: IDENTITY.o, x: { x: f.x.x, y: f.y.x, z: f.z.x }, y: { x: f.x.y, y: f.y.y, z: f.z.y }, z: { x: f.x.z, y: f.y.z, z: f.z.z } };
  return { ...t, o: rotate(t, minus(IDENTITY.o, f.o)) };
}
const apart = (a: ImportPoint, b: ImportPoint): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const turned = (f: Frame): boolean => apart(f.x, IDENTITY.x) > 1e-12;
const same = (a: Frame, b: Frame): boolean => a === b || (apart(a.o, b.o) < 1e-6 && apart(a.x, b.x) < 1e-12);

/** A move of the model as a move of the file's own world, mm. */
function inFile(move: BaseMove, link: BasePlacement | undefined): Frame {
  const turn = hostFrame({ dx: 0, dy: 0, dz: 0, rotationDeg: move.turnDeg });
  const link_ = hostFrame(link);
  const about = { ...move.about, z: 0 };
  const inModel = move.turnDeg === 0 ? { ...IDENTITY, o: move.by } : { ...turn, o: plus(minus(about, rotate(turn, about)), move.by) };
  if (move.turnDeg === 0) return { ...IDENTITY, o: rotate(inverse({ ...link_, o: IDENTITY.o }), move.by) };
  // Both turn about a plumb axis, so the turn is the same in the file and only the shift differs.
  return { ...turn, o: compose(compose(inverse(link_), inModel), link_).o };
}

const refOf = (t: StepToken | undefined): number | null => (t?.kind === "ref" ? t.id : null);
const refsOf = (t: StepToken | undefined): number[] => (t?.kind === "ref" ? [t.id] : t?.kind === "list" ? t.items.flatMap(refsOf) : []);
const textOf = (t: StepToken | undefined): string | null => (t?.kind === "string" ? t.value : null);

const PLACEMENTS = new Set(["IFCLOCALPLACEMENT", "IFCGRIDPLACEMENT", "IFCLINEARPLACEMENT"]);
/** Relations by which a feature belongs to the element it is on: [element, features]. */
const FEATURES: Readonly<Record<string, readonly [number, number]>> = { IFCRELVOIDSELEMENT: [4, 5], IFCRELPROJECTSELEMENT: [4, 5], IFCRELADHERESTOELEMENT: [4, 5] };

export interface MovedBase {
  readonly text: string;
  /** Objects placed relative to a moved one that stayed where they were: only their offset was rewritten. */
  readonly stayed: readonly BaseObject[];
  /** Room boundaries and wall connections that name a moved object. They describe it where it was. */
  readonly staleRelations: number;
  readonly changedRecords: number;
  readonly addedRecords: number;
}

/**
 * The file with `moves` (by GlobalId) made. `inModel` are the GlobalIds the model holds: a door or a part of a moved
 * object that isn't among them has no place of its own in the model to go by, so the move is refused.
 */
export function moveInFile(text: string, moves: ReadonlyMap<string, BaseMove>, inModel: ReadonlySet<string>, link: BasePlacement | undefined): MovedBase {
  const patch = new StepPatch(text);
  const { file } = patch;
  const scale = resolvedLengthScale(file);
  if (typeof scale === "string") throw new IfcBaseRefusal(`Moving objects requires a single project length unit with a known positive conversion to millimetres. In this file that isn't so: ${scale}.`);
  const reader = new GeometryReader(file, scale);
  /** Why a placement can't be read, or null. */
  const unread = (t: StepToken | undefined): string | null => (reader.resolvedPlacement(t) ? null : reader.unresolvedPlacementReason(t));
  const products = new Map<number, ReadEntity>();
  const byGlobalId = new Map<string, number[]>();
  for (const e of file.entities.values()) {
    const globalId = textOf(e.args[0]);
    if (globalId === null || !isIfcGuid(globalId)) continue;
    const at = refOf(e.args[5]);
    if (e.type.startsWith("IFCREL") || (at !== null && !PLACEMENTS.has(file.entities.get(at)?.type ?? ""))) continue;
    products.set(e.id, e);
    byGlobalId.set(globalId, [...(byGlobalId.get(globalId) ?? []), e.id]);
  }
  const objectOf = (id: number): BaseObject => {
    const e = file.entities.get(id);
    // The file is read a byte at a time, so a name's own letters are put back together here.
    return { globalId: textOf(e?.args[0]) ?? `#${id}`, entity: e ? schemaEntity(e.type) : "object", name: readable(textOf(e?.args[2])) };
  };
  const refuse = (what: string, ...ids: readonly [number, string][]): never => {
    throw new IfcBaseRefusal(what, ids.map(([id, why]) => ({ object: objectWords(objectOf(id)), why })));
  };
  const held = (id: number): boolean => inModel.has(textOf(file.entities.get(id)?.args[0]) ?? "");

  // ------------------------------------------------------------ what moves, by file record
  const motion = new Map<number, Frame>();
  const slid = new Set<number>();
  for (const [globalId, move] of moves) {
    const ids = byGlobalId.get(globalId) ?? [];
    const id = ids[0];
    if (id === undefined || ids.length > 1) throw new IfcBaseRefusal("A moved object can't be told apart in the IFC file.", [{ object: globalId, why: `${ids.length} objects have this GlobalId` }]);
    motion.set(id, inFile(move, link));
    if (move.slid) slid.add(id);
  }
  const at = (id: number): Frame => motion.get(id) ?? IDENTITY;
  const moved = (id: number): boolean => motion.has(id);

  const fillers = new Map<number, number[]>();
  const wholes: Array<readonly [number, number]> = [];
  const ports: Array<readonly [number, number]> = [];
  const features: Array<readonly [number, number]> = [];
  for (const e of file.entities.values()) {
    const [a, b] = [refsOf(e.args[4]), refsOf(e.args[5])];
    const feature = FEATURES[e.type];
    if (feature) for (const child of refsOf(e.args[feature[1]])) for (const host of refsOf(e.args[feature[0]])) features.push([host, child]);
    else if (e.type === "IFCRELFILLSELEMENT") for (const hole of a) fillers.set(hole, [...(fillers.get(hole) ?? []), ...b]);
    else if (e.type === "IFCRELCONNECTSPORTTOELEMENT") for (const port of a) for (const el of b) ports.push([el, port]);
    else if (e.type === "IFCRELNESTS" || e.type === "IFCRELAGGREGATES") for (const whole of a) for (const part of b) (file.entities.get(part)?.type === "IFCDISTRIBUTIONPORT" ? ports : wholes).push([whole, part]);
  }

  // A model-held opening has its own placement. Otherwise it follows its
  // filler, or each host when unfilled. Ports follow their owners too.
  const followers = new Map<number, number[]>();
  function follows(owner: number, child: number): void {
    const children = followers.get(owner);
    if (children) children.push(child);
    else followers.set(owner, [child]);
  }
  for (const [host, hole] of features) if (!held(hole)) follows(fillers.get(hole)?.[0] ?? host, hole);
  for (const [owner, port] of ports) follows(owner, port);

  // Propagate once per record, even for nested owners. Check every edge
  // afterwards, when an owner with no move really does mean identity.
  const queue = [...motion.keys()];
  const carriedBy = new Map<number, number>();
  for (const owner of queue) {
    for (const child of followers.get(owner) ?? []) {
      if (moved(child)) continue;
      motion.set(child, at(owner));
      carriedBy.set(child, owner);
      queue.push(child);
    }
  }
  for (const [owner, children] of followers) {
    for (const child of children) {
      if (same(at(owner), at(child))) continue;
      const other = carriedBy.get(child);
      refuse("An opening, feature or port and its owners disagree about where it should go.",
        [child, "conflicting placements"], [owner, moved(owner) ? "owner moved differently" : "owner stayed"],
        ...(other === undefined ? [] : [[other, "other owner moved"] as [number, string]]));
    }
  }

  const holed = new Set<number>();
  for (const [host, hole] of features) {
    holed.add(host);
    const inIt = fillers.get(hole) ?? [];
    for (const door of inIt) {
      if (moved(host) && !held(door)) refuse("A moved wall holds a door or window that isn't in the model, so where it belongs now can't be known.", [host, "moved"], [door, "in it, and not in the model"]);
      if (moved(host) && !moved(door)) refuse("A wall moved and a door or window in its hole didn't.", [host, "moved"], [door, "stayed"]);
    }
    for (const door of inIt) if (!same(at(door), at(hole))) refuse("Objects that share one hole moved differently.", [hole, "the hole"], [door, "in it"]);
    for (const door of inIt) slid.delete(door);
    slid.delete(hole);
  }
  for (const id of slid) refuse("A door or window slid along its wall, but the file has no separate hole for it: the hole is part of the wall's own shape.", [id, "slid"]);
  for (const [whole, part] of wholes) {
    if (same(at(whole), at(part)) || (!moved(whole) && !holed.has(whole))) continue;
    refuse("An object and a part of it can't be moved apart: the whole's openings also cut its parts.", [whole, moved(whole) ? "moved" : "stayed"], [part, moved(part) ? "moved" : held(part) ? "stayed" : "its part, not in the model"]);
  }

  // ------------------------------------------------------------ placements
  for (const id of motion.keys()) {
    const placed = products.get(id)?.args[5];
    const why = refOf(placed) === null ? "it has no placement" : unread(placed);
    if (why) refuse("An object's place in the file isn't written in a way this can change.", [id, why]);
  }
  const goesOf = new Map<number, Frame>();
  const productsAt = (l: number): number[] => patch.usersOf(l).filter((u) => file.entities.get(u)?.type !== "IFCLOCALPLACEMENT");
  const placements = [...file.entities.values()].filter((e) => PLACEMENTS.has(e.type));
  for (const l of placements) {
    const users = productsAt(l.id);
    // With an object on it that stays, the placement stays. Else it goes with the first object on it.
    const [first] = users;
    if (first !== undefined && users.every(moved)) goesOf.set(l.id, at(first));
  }
  const number = (v: number): string => stepReal(Math.abs(v) < 1e-15 ? 0 : v);
  /** Rewrite placement `target`'s own axes so that what the file has at `l` ends at `goes`, its parent having gone to `parent`. */
  const place = (target: number, l: ReadEntity, goes: Frame, parent: Frame, who: number): void => {
    const why = unread({ kind: "ref", id: l.id });
    const axes = file.entities.get(refOf(l.args[1]) ?? -1);
    if (why || axes?.type !== "IFCAXIS2PLACEMENT3D") refuse("An object's place in the file isn't written in a way this can change.", [who, why ?? "its placement isn't a plain one"]);
    const world = reader.placement({ kind: "ref", id: l.id });
    const out = inverse({ ...reader.placement(l.args[0]), o: IDENTITY.o });
    const change = turned(goes) || turned(parent) ? compose(inverse(parent), goes) : { ...IDENTITY, o: minus(goes.o, parent.o) };
    const shift = rotate(out, turned(change) ? minus(apply(change, world.o), world.o) : change.o);
    const axis = patch.claim(target, 1);
    const old = patch.items(Number(patch.args(axis)[0]?.slice(1)), 0);
    if (old.length !== 3) refuse("An object's place in the file isn't written in a way this can change.", [who, "its placement's point has no height"]);
    [shift.x, shift.y, shift.z].forEach((d, i) => {
      if (Math.abs(d) >= 1e-9) patch.setItem(patch.claim(axis, 0), 0, i, number(Number(old[i]) + d / scale));
    });
    if (!turned(change)) return;
    // Both directions or neither (IfcAxis2Placement3D's own rule), so a default one is written out too.
    [world.z, world.x].forEach((v, i) => {
      const next = rotate(out, rotate(change, v));
      const before = rotate(out, v);
      const has = refOf(axes?.args[i + 1]) !== null;
      if (has && apart(next, before) < 1e-12) return;
      const value = `(${[next.x, next.y, next.z].map(number).join(",")})`;
      if (has) patch.setArg(patch.claim(axis, i + 1), 0, value);
      else patch.setArg(axis, i + 1, `#${patch.add(`IFCDIRECTION(${value});`)}`);
    });
  };
  const parentGoes = (l: ReadEntity): Frame => goesOf.get(refOf(l.args[0]) ?? -1) ?? IDENTITY;
  const stayed: BaseObject[] = [];
  for (const l of placements) {
    const goes = goesOf.get(l.id) ?? IDENTITY;
    const users = productsAt(l.id);
    for (const id of users) {
      if (same(at(id), goes)) continue;
      const own = patch.claim(id, 5);
      if (!same(at(id), parentGoes(l))) place(own, l, at(id), parentGoes(l), id);
    }
    if (same(goes, parentGoes(l))) continue;
    place(l.id, l, goes, parentGoes(l), users[0] ?? l.id);
    if (goes === IDENTITY) stayed.push(...users.filter((id) => !moved(id)).map(objectOf));
  }

  // ------------------------------------------------------------ every object where it should be, read back
  const done = patch.finish();
  const after = new GeometryReader(done.file, scale);
  for (const [id, e] of products) {
    if (refOf(e.args[5]) === null || unread(e.args[5])) continue;
    const want = compose(at(id), reader.placement(e.args[5]));
    const got = after.placement(done.file.entities.get(id)?.args[5]);
    if (apart(want.o, got.o) > 0.001 || apart(want.x, got.x) > 1e-9 || apart(want.z, got.z) > 1e-9) throw new StepPatchError(`The new IFC file failed its own check: ${objectWords(objectOf(id))} isn't where it should be. Nothing was written.`);
  }
  const staleRelations = [...file.entities.values()].filter((e) => /^IFCREL(SPACEBOUNDARY|CONNECTSPATHELEMENTS)/.test(e.type) && e.args.some((a) => refsOf(a).some(moved))).length;
  return { text: done.text, stayed, staleRelations, changedRecords: patch.changedCount, addedRecords: patch.addedCount };
}

/** A name read one byte at a time, with the letters a UTF-8 file wrote as several bytes put back together. */
function readable(name: string | null): string | null {
  if (name === null || !/[\u0080-\u00ff]/.test(name) || /[^\u0000-\u00ff]/.test(name)) return name;
  return new TextDecoder().decode(Uint8Array.from(name, (c) => c.charCodeAt(0)));
}
