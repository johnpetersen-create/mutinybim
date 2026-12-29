import { isRecess, measureElement, recessProblems, storedCuts, wallCutsOf, type ModelState } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorkingIfAny, sliceOf } from "./working";

/** building.wallRecess / removeWallRecess / wallRecesses: a box cut part way into one face of a wall. */

export interface WallRecessSpec {
  readonly wall: string;
  /** Looking from the wall's start to its end. */
  readonly face: "left" | "right";
  /** Where it starts along the wall, from the wall's start. Leave it out and it runs to the wall's start, wherever that goes. */
  readonly from?: Measure;
  /** Where it stops along the wall, from the wall's start. Leave it out and it runs to the wall's end, wherever that goes. */
  readonly to?: Measure;
  /** Its bottom and top above the wall's foot, as a door's sill is. */
  readonly bottom: Measure;
  readonly top: Measure;
  /** How far it goes into the wall from that face. */
  readonly depth: Measure;
  /** Names it on the wall (letters, digits, `_ . -`, at most 40). A name the wall already has replaces that recess. Default: a fresh one, so a script that may run again should give one. */
  readonly id?: string;
}
const RECESS_OPTIONS = knownOptionKeys<WallRecessSpec>({ wall: true, face: true, from: true, to: true, bottom: true, top: true, depth: true, id: true });

/** `building.wallRecesses`: a wall's recesses as stored, and whether each is cut. */
export interface WallRecessesRead {
  readonly wall: string;
  readonly length: Measure;
  readonly thickness: Measure;
  /** The wall's `qto.volume`: its openings and recesses are out of it. */
  readonly volume: Measure;
  readonly recesses: readonly {
    readonly id: string;
    readonly face: "left" | "right";
    /** Absent: it runs to that end of the wall. */
    readonly from?: Measure;
    readonly to?: Measure;
    readonly bottom: Measure;
    readonly top: Measure;
    readonly depth: Measure;
    /** False: it is kept on the wall but not cut now; `problems` says why. */
    readonly cut: boolean;
  }[];
  /** In words, what is wrong with any of them: not cut and why, cut off by the wall's edge, over a door, a window or another recess on the same face, or where another wall meets. Empty: nothing. */
  readonly problems: readonly string[];
}

const mm = (v: Measure, what: string): number => {
  try {
    return measureIn(v, "mm");
  } catch {
    throw new ScriptRunError(`${what} has to be a length, such as units.ft(3) or units.in(4).`);
  }
};

/** A wall saved in the model may have doors, a type or neighbours this script didn't read: nothing can be said about it without them. */
function wallToRead(ctx: ScriptContext, id: string, helper: string) {
  const slice = sliceOf(ctx);
  const missing = slice && slice.elements[id] ? ["wall", "opening", "element_type"].filter((kind) => !sliceHoldsAll(slice, kind)) : [];
  if (missing.length > 0) throw new ScriptReadError(`${helper} needs the wall's doors, windows, type and neighbours. Include ${missing.map((k) => `"${k}"`).join(", ")} in reads.kinds.`);
  const wall = ctx.model.get(id);
  if (wall.kind !== "wall") throw new ScriptRunError(`${id} is a ${String(wall.kind)}; ${helper} is for a wall.`);
  return wall;
}

export function wallRecess(ctx: ScriptContext, spec: WallRecessSpec): string {
  assertKnownOptions(spec, RECESS_OPTIONS, "wallRecess");
  wallToRead(ctx, spec.wall, "building.wallRecess");
  const id = spec.id ?? ctx.id("recess");
  ctx.edit({
    type: "set_wall_cut", wallId: spec.wall, cutId: id,
    cut: {
      kind: "recess", face: spec.face,
      ...(spec.from === undefined ? {} : { fromMm: mm(spec.from, "from") }), ...(spec.to === undefined ? {} : { toMm: mm(spec.to, "to") }),
      bottomMm: mm(spec.bottom, "bottom"), topMm: mm(spec.top, "top"), depthMm: mm(spec.depth, "depth"),
    },
  });
  return id;
}

export function removeWallRecess(ctx: ScriptContext, wall: string, id: string): void {
  ctx.edit({ type: "set_wall_cut", wallId: wall, cutId: id, cut: null });
}

export function wallRecesses(ctx: ScriptContext, id: string): WallRecessesRead {
  const wall = wallToRead(ctx, id, "building.wallRecesses");
  const elements: ModelState["elements"] = onWorkingIfAny(ctx, (model) => model.elements) ?? {};
  const length = (v: number): Measure => measure("length", v, "mm");
  const cut = new Set(onWorkingIfAny(ctx, () => wallCutsOf(elements, wall).recesses.map((r) => r.id)) ?? []);
  const problems = onWorkingIfAny(ctx, () => recessProblems(elements, wall)) ?? [];
  const volume = onWorkingIfAny(ctx, () => measureElement(elements, wall)?.values["qto.volume"]) ?? 0;
  // A cut this version can't read has no numbers to give; `problems` names it.
  const recesses = storedCuts(wall).filter(isRecess).map((c): WallRecessesRead["recesses"][number] => ({
    id: c.id, face: c.face, ...(c.fromMm === undefined ? {} : { from: length(c.fromMm) }), ...(c.toMm === undefined ? {} : { to: length(c.toMm) }),
    bottom: length(c.bottomMm), top: length(c.topMm), depth: length(c.depthMm), cut: cut.has(c.id),
  }));
  return {
    wall: id, length: length(Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y)), thickness: length(wall.thickness), volume: measure("volume", volume, "m3"), recesses,
    problems: problems.map((p) => `${p.cutId === null ? "One of them" : `Recess ${p.cutId}`} ${p.words}`),
  };
}
