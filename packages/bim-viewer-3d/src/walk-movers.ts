import * as THREE from "three";
import { z } from "zod";
import { STILL_MOVER, type Usable } from "@permitzip/bim-kernel";
import { activePackSet, PackSetError } from "@permitzip/bim-kernel/packs";
import { WalkDoor } from "./walk-door";
import { fitsOpening, type DoorOpening } from "./walk-fittings";
import type { Solid } from "./native-geometry";
import { WALK_MOVER_POINT, type WalkMover } from "./walk-mover-point";
import { WalkThermostat } from "./walk-thermostat";

const point = z.object({ x: z.number().finite(), y: z.number().finite() });
const doorHow = z.looseObject({
  operation: z.string().max(80),
  sectional: z.boolean().optional(),
  straightLiftMm: z.number().positive().optional(),
  along: point.refine((v) => Math.hypot(v.x, v.y) > 1e-6, "has no direction"),
  /** The middle of the threshold, model millimetres. */
  foot: point,
  widthMm: z.number().positive(),
  heightMm: z.number().positive(),
  sweeps: z.array(z.object({ hinge: point, toward: point, out: point, r: z.number().positive() })).max(8),
});
type DoorHow = z.infer<typeof doorHow>;

const prisms = (solids: readonly Solid[]) => solids.filter((s) => s.mesh?.prismEnds?.length);

/** The opening in scene metres, with its foot at the bottom of what is drawn. */
function openingOf(how: DoorHow, solids: readonly Solid[]): DoorOpening {
  const main = prisms(solids)[0];
  return {
    foot: new THREE.Vector3(how.foot.x / 1000, main ? main.center[1] - main.size[1] / 2 : 0, -how.foot.y / 1000),
    along: new THREE.Vector3(how.along.x, 0, -how.along.y).normalize(),
    width: how.widthMm / 1000,
    height: how.heightMm / 1000,
  };
}

/** What moves a thing whose own bodies and joints say how: walk-play.ts draws it, so there is no row for it. */
export const OWN_JOINTS = "part";

interface BuiltinMover extends WalkMover {
  /** What a target that says only what draws it is used as: a leaf opens and shuts, a readout goes up and down. */
  readonly plain?: Usable;
}

const DOOR: BuiltinMover = {
  id: "door",
  label: "A door's leaf or curtain",
  plain: {
    id: "door", name: "Door", trigger: "use", delaySeconds: 0.34, seconds: 0.6, clearMm: 720, aim: { missMm: 800 }, mover: "door",
    states: [{ name: "Closed", action: "Close door", values: { open: 0 } }, { name: "Open", action: "Open door", values: { open: 1 } }],
  },
  problem(how) {
    const read = doorHow.safeParse(how);
    return read.success ? null : `its ${read.error.issues[0]?.path.join(".") || "description"} can't be read`;
  },
  body(solids) {
    const main = prisms(solids);
    // A door drawn as three prisms or fewer is a frame, or a box standing in for one.
    return main.reduce((n, s) => n + (s.mesh?.prismEnds?.length ?? 0), 0) > 3 ? main.slice(0, 1) : [];
  },
  owns(how, own) {
    const read = doorHow.safeParse(how);
    if (!read.success) return () => false;
    const opening = openingOf(read.data, own);
    // Asked again and again about the few things round the door, and a redraw gives each a new list.
    const known = new WeakMap<object, boolean>();
    return (solids) => {
      const fits = known.get(solids) ?? fitsOpening(opening, solids);
      known.set(solids, fits);
      return fits;
    };
  },
  start({ elementId, scene, colliders, how, solids, material, meshes, take, riders }) {
    const read = doorHow.parse(how);
    const opening = openingOf(read, solids);
    const near = { x: opening.foot.x, z: opening.foot.z, reach: opening.width / 2 + 0.3 };
    const fits = (other: readonly Solid[]) => fitsOpening(opening, other);
    const fittings = riders?.(near, fits) ?? take(near, fits).map((mesh) => ({ mesh, putOn: false, ride: null }));
    const drawn = meshes();
    let door: WalkDoor;
    try {
      door = new WalkDoor(scene, read, solids, material, fittings, { root: colliders, id: elementId }, drawn);
    } finally {
      for (const mesh of drawn) mesh.geometry.dispose();
    }
    const { smoothstep } = THREE.MathUtils;
    let turned = 0;
    return {
      // Its levers turn once a hand has closed on them, and come up again when the leaf is away.
      step(fraction, _values, lead) {
        turned = lead < 1 ? (fraction === 0 ? smoothstep(lead, 0.6, 1) : 0) : Math.min(turned, 1 - smoothstep(fraction, 0.3, 0.75));
        door.step(fraction, turned);
      },
      hold: (eye, seconds) => door.hold(eye, seconds),
      dispose: () => door.dispose(),
    };
  },
};

const THERMOSTAT: BuiltinMover = {
  id: "thermostat",
  label: "A reading with up and down keys",
  plain: { id: "thermostat", name: "Thermostat", trigger: "use", level: { param: "reading", min: 60, max: 85, step: 1, start: 72, unit: "°F" }, aim: { missMm: 280 }, mover: "thermostat" },
  readout: (scene) => new WalkThermostat(scene),
};

/** A plain switch or breaker: nothing in its drawing says how it moves, so it stays as it is while people throw it. */
const STILL: BuiltinMover = { id: STILL_MOVER, label: "Stays as it is drawn" };

const BUILTIN: ReadonlyMap<string, BuiltinMover> = new Map([DOOR, THERMOSTAT, STILL].map((m) => [m.id, m]));

export function plainUse(moverId: string): Usable | undefined {
  return BUILTIN.get(moverId)?.plain;
}

/** One of the viewer's own movers, whatever add-ons are in force. */
export function builtinMover(id: string): WalkMover | undefined {
  return BUILTIN.get(id);
}

/** The mover with this id: one of the viewer's, or an add-on's. Ask with the model's add-ons in force, and keep the answer. */
export function walkMover(id: string): WalkMover | undefined {
  const set = activePackSet();
  return BUILTIN.get(id) ?? set.memo("viewer.walk_mover#by_id", () => new Map(set.items(WALK_MOVER_POINT).map((m) => [m.id, m]))).get(id);
}

const checked = new WeakMap<object, { readonly mover: WalkMover; readonly why: string | null }>();

/** Why this can't be moved here, in words; null when it can. Worked out once for each `how` and mover. */
export function moverProblem(use: Usable, mover: WalkMover | undefined): string | null {
  if (use.mover === undefined) return null;
  const known = use.how && checked.get(use.how);
  if (known && known.mover === mover) return known.why;
  let why: string | null;
  try {
    why = mover ? (mover.problem?.(use.how) ?? null) : `nothing here draws "${use.mover}"`;
  } catch {
    why = `"${use.mover}" failed on it`;
  }
  // A missing mover may arrive with an add-on, so that answer isn't kept.
  if (use.how && mover) checked.set(use.how, { mover, why });
  return why;
}

/** What draws a use here, or why nothing can. Ask with the model's add-ons in force. */
export function moverFor(use: Usable): { readonly mover?: WalkMover; readonly why: string | null } {
  if (use.mover === undefined) return { why: null };
  try {
    const mover = walkMover(use.mover);
    const why = moverProblem(use, mover);
    return mover && why === null ? { mover, why } : { why };
  } catch (err) {
    // Written for another version of this point: the message names both.
    return { why: err instanceof PackSetError ? err.message : `"${use.mover}" failed on it` };
  }
}
