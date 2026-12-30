import { elementFloorMm, insideWords, lengthText, LOOK_INSIDE_RADIUS_MM, lookInside as lookInsideModel, THROUGH_REACH_MM, throughModel, unitSystemOf, wallBaseAtMm, type CrossedElement, type InsideWindow, type InsideWords, type ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export type { CrossedElement, CrossedLayer, InsideElement, InsideStep, InsideWindow, InsideWords, LayersMissing, StatedLayer } from "@permitzip/bim-kernel";

type Place = { readonly x: Measure; readonly y: Measure; readonly z: Measure };

/** Where to look in: from a point toward another, or straight at a place on a wall. */
export type LookInsideSpec = { /** The round window's radius (default 600 mm, as in a walk). */ readonly radius?: Measure } & (
  | { readonly from: Place; readonly toward: Place; /** How far to look (default 2 m, or as far as `toward` when that is more). */ readonly reach?: Measure }
  | {
      readonly wall: string;
      /** Along the wall from its start. */
      readonly along: Measure;
      /** Above the wall's base. */
      readonly height: Measure;
      /** The face to look at, seen from the wall's start to its end (default "left"). */
      readonly face?: "left" | "right";
    }
);

export interface LookInsideResult {
  /** What the round window shows, as in a walk. Null: the model has nothing there. */
  readonly window: InsideWindow | null;
  /** The window in words, in the project's units: what is under its middle, the layers, and what the model doesn't say ("No framing modeled here"). Null with no window. */
  readonly words: InsideWords | null;
  /** Everything the middle of the line goes through, nearest first, past the window's depth too. */
  readonly crossed: readonly CrossedElement[];
}

const TOWARD_OPTIONS = knownOptionKeys<Extract<LookInsideSpec, { from: unknown }>>({ radius: true, from: true, toward: true, reach: true });
const WALL_OPTIONS = knownOptionKeys<Extract<LookInsideSpec, { wall: unknown }>>({ radius: true, wall: true, along: true, height: true, face: true });

/** A wall is looked at from this far off its face. */
const OFF_FACE_MM = 100;

const mmOf = (m: Measure, what: string): number => {
  if (!m || typeof m !== "object" || m.kind !== "length") throw new ScriptRunError(`${what} is a length, like units.ft(4).`);
  return measureIn(m, "mm");
};
const placeOf = (p: Place, what: string) => {
  if (!p) throw new ScriptRunError(`building.lookInside needs ${what}: { x, y, z }.`);
  return { x: mmOf(p.x, `${what}.x`), y: mmOf(p.y, `${what}.y`), z: mmOf(p.z, `${what}.z`) };
};

function lineOf(model: ModelState, spec: LookInsideSpec) {
  if ("wall" in spec) {
    const wall = model.elements[spec.wall];
    if (wall?.kind !== "wall") throw new ScriptRunError(`"${spec.wall}" isn't a wall. Use from and toward for anything else.`);
    if (wall.placement?.kind === "path") throw new ScriptRunError(`Wall "${spec.wall}" isn't straight, so along and face don't say where to look. Use from and toward.`);
    const [dx, dy] = [wall.end.x - wall.start.x, wall.end.y - wall.start.y];
    const long = Math.hypot(dx, dy) || 1;
    const along = mmOf(spec.along, "along");
    const words = (lengthMm: number) => lengthText(lengthMm, unitSystemOf(model));
    if (along < 0 || along > long) throw new ScriptRunError(`along is ${words(along)}, but the wall is ${words(long)} long.`);
    const baseMm = elementFloorMm(model, wall) + wallBaseAtMm(wall, along);
    // The left of the way it runs.
    const side = spec.face === "right" ? -1 : 1;
    const out = { x: (-dy / long) * side, y: (dx / long) * side };
    const off = wall.thickness / 2 + OFF_FACE_MM;
    return {
      from: { x: wall.start.x + (dx / long) * along + out.x * off, y: wall.start.y + (dy / long) * along + out.y * off, z: baseMm + mmOf(spec.height, "height") },
      direction: { x: -out.x, y: -out.y, z: 0 },
      reachMm: THROUGH_REACH_MM,
    };
  }
  const from = placeOf(spec.from, "from"), toward = placeOf(spec.toward, "toward");
  const direction = { x: toward.x - from.x, y: toward.y - from.y, z: toward.z - from.z };
  const far = Math.hypot(direction.x, direction.y, direction.z);
  if (!(far > 0)) throw new ScriptRunError("from and toward are the same place, so there is no way to look.");
  return { from, direction, reachMm: spec.reach ? mmOf(spec.reach, "reach") : Math.max(THROUGH_REACH_MM, far) };
}

/** What the window of a walk (hold 3) shows at this place, and everything a line through its middle crosses. */
export function lookInside(ctx: ScriptContext, spec: LookInsideSpec): LookInsideResult {
  assertKnownOptions(spec, "wall" in spec ? WALL_OPTIONS : TOWARD_OPTIONS, "building.lookInside");
  const radiusMm = spec.radius ? mmOf(spec.radius, "radius") : LOOK_INSIDE_RADIUS_MM;
  if (!(radiusMm > 0)) throw new ScriptRunError("radius must be above 0.");
  return onCompleteWorking(ctx, "building.lookInside", (model) => {
    const line = lineOf(model, spec);
    const window = lookInsideModel(model, { ...line, radiusMm });
    return { window, words: window && insideWords(window, unitSystemOf(model)), crossed: throughModel(model, line) };
  }, "building.lookInside says what is and isn't in a place, so it needs the whole model. Set reads: { all: true } and run the script again.");
}
