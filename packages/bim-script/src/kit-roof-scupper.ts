// SPDX-License-Identifier: Apache-2.0
import { editableLinePlacement, lengthText, paramValue, unitSystemOf } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { building, equipment, type PlacedPart, type PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { partTypeRef } from "./part-type-ref";
import { onWorking } from "./working";

export interface PlaceRoofScupperSpec {
  readonly level: string;
  /** The parapet or outside wall it goes through. */
  readonly wall: string;
  /** Distance along the wall from its start to the scupper's centre. */
  readonly along: Measure;
  /** A point outside the building: the side the water leaves on. */
  readonly outside: PlanPoint;
  /** `"scupper"`: a lined opening into a conductor head. `"nozzle"`: the wall end of an indoor overflow leader. */
  readonly kind?: "scupper" | "nozzle";
  /** The scupper's sill, or the nozzle's centreline, above the level. */
  readonly height: Measure;
  /** A type of your own with a `wall_depth`, instead of the library's. */
  readonly type?: string;
  /** Cut the wall for it (the default). `false` when the opening is already there. */
  readonly cutWall?: boolean;
  readonly mark?: string;
  readonly id?: string;
}

export interface PlacedRoofScupper extends PlacedPart {
  /** The port the leader joins: `out` on a scupper, `in` on a nozzle. */
  readonly leader: ReturnType<PlacedPart["connector"]>;
  /** The opening cut for it, or null. */
  readonly opening: string | null;
}

const length = (v: number): Measure => measure("length", v, "mm");
const KEYS = knownOptionKeys<PlaceRoofScupperSpec>({ level: true, wall: true, along: true, outside: true, kind: true, height: true, type: true, cutWall: true, mark: true, id: true });
const LIBRARY = { scupper: "builtin:roof-scupper-overflow@1", nozzle: "builtin:overflow-downspout-nozzle@1" } as const;

export function placeRoofScupper(ctx: ScriptContext, spec: PlaceRoofScupperSpec): PlacedRoofScupper {
  const what = "plumbing.placeRoofScupper";
  assertKnownOptions(spec, KEYS, what);
  const kind = spec.kind ?? "scupper";
  const type = spec.type ?? LIBRARY[kind];
  const { partType } = partTypeRef(ctx, type, what);
  const { depth, hole, port } = onWorking(ctx, what, (model) => {
    const wall = model.elements[spec.wall];
    if (wall?.kind !== "wall") throw new ScriptRunError(`${what}: "${spec.wall}" is not a wall. A scupper goes through a parapet or an outside wall.`);
    const along = measureIn(spec.along, "mm");
    const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    if (!(along > 0 && along < length)) throw new ScriptRunError(`${what}: that point isn't on ${wall.id}, which is ${lengthText(length, unitSystemOf(model))} long.`);
    const pinned = model.elements[type];
    const definition = pinned?.kind === "part_type" ? pinned.definition : partType;
    if (!definition?.instanceParams.some((p) => p.name === "wall_depth")) throw new ScriptRunError(`${what}: ${type} has no wall_depth, so it can't reach through the wall.`);
    const storm = definition.connectors.find((c) => c.domain === "pipe" && c.systemKind === "storm");
    if (!storm) throw new ScriptRunError(`${what}: ${type} has no storm port for the leader.`);
    const size = (name: string) => {
      const v = paramValue(definition, {}, name);
      return typeof v === "number" ? v : null;
    };
    const [width, height, bore] = [size("opening_width"), size("opening_height"), size("connection_size")];
    return { depth: wall.thickness, port: storm.id, hole: width !== null && height !== null ? { width, height } : bore !== null ? { width: bore + 6, height: null } : null };
  });
  const cut = spec.cutWall !== false;
  if (cut && !hole) throw new ScriptRunError(`${what}: ${type} doesn't say how big a hole it needs (opening_width and opening_height, or connection_size). Cut the wall yourself and pass cutWall: false.`);
  const part = equipment.place(ctx, {
    level: spec.level, type, height: spec.height, values: { wall_depth: depth },
    onWall: { wall: spec.wall, along: spec.along, toward: spec.outside },
    ...(spec.mark ? { mark: spec.mark } : {}), ...(spec.id ? { id: spec.id } : {}),
  });
  let opening: string | null = null;
  if (cut && hole) {
    // Room for the scupper's 3 mm lining, or a small gap round the nozzle's pipe.
    // The part is measured from its own level. A multi-storey wall can start on another one.
    const at = onWorking(ctx, what, (model) => {
      const placed = model.elements[part.id];
      const wall = model.elements[spec.wall];
      const wallLevelId = wall?.kind === "wall" ? editableLinePlacement(wall, model.elements)?.levelId : undefined;
      if (placed?.kind !== "part" || !wallLevelId) throw new ScriptRunError(`${what}: the scupper and its wall need levels to locate the opening.`);
      if (placed.levelId === wallLevelId) return placed.offsetMm;
      const partLevel = model.elements[placed.levelId];
      const wallLevel = model.elements[wallLevelId];
      if (partLevel?.kind !== "level" || wallLevel?.kind !== "level") throw new ScriptRunError(`${what}: include both levels in the script's reads to cut a wall from another level.`);
      return placed.offsetMm + partLevel.elevationMm - wallLevel.elevationMm;
    });
    opening = hole.height === null
      ? building.wallOpening(ctx, { wall: spec.wall, along: spec.along, diameter: length(hole.width + 6), sillFrom: "level", sill: length(at - hole.width / 2 - 3), id: `${part.id}-opening` })
      : building.wallOpening(ctx, { wall: spec.wall, along: spec.along, width: length(hole.width + 6), height: length(hole.height + 6), sillFrom: "level", sill: length(at - 3), id: `${part.id}-opening` });
  }
  return { ...part, leader: part.connector(port), opening };
}
