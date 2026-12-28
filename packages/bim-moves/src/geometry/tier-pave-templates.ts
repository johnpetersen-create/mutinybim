// SPDX-License-Identifier: Apache-2.0
/**
 * Synthetic rigid working envelopes in metres and degrees. These are small,
 * independently editable declarations, not rated travel limits. Only the named
 * pieces are checked. Auxiliary guides, forces, cable paths and play are separate.
 */
import type { TierBody, TierDrive, TierDriver, TierFixture, TierJoint, TierRequirement } from "./tier-pave-witness";

// Checked internal array access. Missing proof data never becomes a number.
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing tier proof value");
  return value;
}


export const TIER_MACHINES = [
  "M088", "M089", "M097", "M098", "M100", "M101", "M102", "M104", "M107", "M142", "M146",
  "M209", "M225", "M244", "M246", "M251", "M255", "M256", "M290", "M292", "M305", "M317", "M350",
] as const;
export type TierMachine = typeof TIER_MACHINES[number];
type V = readonly [number, number, number];
const O: V = [0, 0, 0];
const direct = (driver: number, factor = 1): TierDrive => ({ kind: "direct", driver, factor });
const gear = (driver: number, teethIn = 20, teethOut = 40): TierDrive => ({ kind: "gear", driver, teethIn, teethOut, sign: 1 });
const rope = (driver: number, parts = 2): TierDrive => ({ kind: "rope", driver, parts });
const screw = (driver: number, lead = 0.01): TierDrive => ({ kind: "screw", driver, lead });
const roll = (driver: number, radius = 0.25): TierDrive => ({ kind: "roll", driver, radius });

function rig() {
  const bodies: TierBody[] = [], joints: TierJoint[] = [], drivers: TierDriver[] = [], requirements: TierRequirement[] = [];
  const deg = (id: string, lo: number, hi: number) => drivers.push({ id, unit: "deg", range: [lo, hi] }) - 1;
  const metres = (id: string, lo: number, hi: number) => drivers.push({ id, unit: "m", range: [lo, hi] }) - 1;
  function joint(id: string, parent: number, kind: TierJoint["kind"], axis: TierJoint["axis"], at: V, terms: TierDrive[], offset = 0) {
    return joints.push({ id, parent, kind, axis, at, offset, terms }) - 1;
  }
  const body = (id: string, frame: number, center: V = O, half: V = [0.08, 0.08, 0.08]) => bodies.push({ id, frame, center, half });
  function finish(): TierFixture {
    const tip = present(bodies.at(-1));
    // A ground plane slab and a separate lower bound on the marked centre.
    if (!requirements.length) requirements.push({ id: "centre-height", measure: { kind: "position", frame: tip.frame, point: tip.center, axis: 2 }, relation: ">=", limit: 0.1 });
    return { drivers, joints, bodies, requirements, maxDepth: 8, maxLeaves: 128,
      obstacles: [{ id: "slab", min: [-50, -50, -0.2], max: [50, 50, 0] }] };
  }
  return { body, joint, deg, metres, requirements, finish };
}

export interface TowerSettings { slew?: number; wheel?: number; payout?: number; roof?: number; depth?: number }
/** M100. A compensated two-part fall, as in chain-sheave-clash.test.ts.
 * The runs to the heel and tip cancel in x. Payout adds twice the descent.
 * The roller rolls without slip. The load stays world aligned. */
export function towerCrane({ slew = 30, wheel = 1800, payout = 6, roof = 4, depth = 6 }: TowerSettings = {}): TierFixture {
  const { deg, metres, joint, body, requirements, finish } = rig();
  const jib = joint("jib", -1, "R", 2, [0, 0, 8], [gear(deg("slew motor", -2 * slew, 2 * slew))]);
  const car = joint("trolley", jib, "P", 0, O, [roll(deg("wheel", 720, wheel))]);
  const load = joint("hook", car, "plumb", 2, O, [rope(metres("payout", 2, payout))]);
  body("jib", jib, [4, 0, 0.2], [4.5, 0.15, 0.2]);
  body("car", car, O, [0.2, 0.2, 0.15]);
  body("load", load, O, [0.35, 0.35, 0.3]);
  requirements.push({ id: "underside", measure: { kind: "position", frame: load, point: [0, 0, -0.3], axis: 2 }, relation: ">", limit: roof });
  return { ...finish(), maxDepth: depth, obstacles: [{ id: "roof", min: [2, -7, 0], max: [9, 7, roof] }] };
}

/** The serial cases declare independent joints. Fixed offsets are expressed
 * in the parent *before* each joint turns. A tilt about -y raises a +x boom. */
export function tierFixture(id: TierMachine): TierFixture {
  const { deg, metres, joint, body, requirements, finish } = rig();
  const yaw = (parent = -1, z = 4) => joint("slew", parent, "R", 2, [0, 0, z], [gear(deg("ring drive", -80, 80))]);
  const travel = () => joint("chassis", -1, "P", 0, O, [roll(deg("travel", 0, 720))]);
  const hoist = (arm: number, at: V) => joint("hook", arm, "plumb", 2, at, [rope(metres("payout", 1, 4))]);
  switch (id) {
    case "M100": return towerCrane();
    case "M097": case "M244": {
      const angle = deg("arc", 0, 100);
      const arc = joint("bend", -1, "R", 2, [0, 0, 4], [gear(angle, 30, 30)]);
      if (id === "M097") body("hook block", hoist(arc, [3, 0, 0]));
      else {
        const track = joint("helical rail", arc, "P", 2, [3, 0, 0], [screw(angle, 1.5)]);
        const wheel = deg("free arc", 120, 160);
        const turn = joint("free bend", -1, "R", 2, [0, 0, 4], [direct(wheel)]);
        const free = joint("free rail", turn, "P", 2, [3, 0, 0], [screw(wheel, 1.5)]);
        body("power dog", track);
        body("free carrier", free, [0, 0, -0.4], [0.2, 0.3, 0.25]);
      }
      break;
    }
    case "M098": {
      const car = joint("car", yaw(), "P", 0, O, [roll(deg("roller", 180, 720))]);
      body("hook block", hoist(car, O));
      break;
    }
    case "M088": case "M089": case "M101": case "M102": case "M104": {
      const mobile = id === "M102" || id === "M104" || id === "M088" || id === "M089";
      const base = yaw(mobile ? travel() : -1);
      const a = deg("luff", 15, 45);
      let arm = joint("heel", base, "R", 1, O, [direct(a, -1)]);
      body("boom", arm, [1, 0, 0], [1, 0.12, 0.12]);
      const level = [direct(a)];
      if (id === "M089") {
        const b = deg("knuckle", -10, 15);
        arm = joint("elbow", arm, "R", 1, [2, 0, 0], [direct(b, -1)]);
        level.push(direct(b));
        body("outer arm", arm, [1, 0, 0], [1, 0.1, 0.1]);
      }
      const extension = id === "M101" || id === "M104" ? [] : id === "M088"
        ? [rope(metres("extension cable", 0.4, 2.4))] : [direct(metres("extension", 0.2, 1.2))];
      // The ideal basket levelling cable reverses the net luff (equal drums).
      const end = joint("tip", arm, "P", 0, [2, 0, 0], extension);
      if (id === "M088" || id === "M089") body("basket", joint("level", end, "R", 1, O, level), O, [0.5, 0.4, 0.3]);
      else body("load", hoist(end, O));
      break;
    }
    case "M107": {
      // Equal-length mirror links. The parallelogram's passive half follows
      // the same angles in reverse order, so both ends are (2L cos q,0,0).
      const base = yaw(travel()), q = deg("opening", 15, 40);
      const a = joint("upper", base, "R", 1, O, [direct(q, -1)]);
      const b = joint("lower", a, "R", 1, [1, 0, 0], [direct(q, 2)]);
      body("gondola", hoist(b, [1, 0, 0]));
      break;
    }
    case "M142": case "M146": {
      const chassis = travel();
      const base = id === "M142" ? joint("truck", chassis, "P", 2, [0, 0, 1.5], []) : yaw(chassis, 1.5);
      if (id === "M142") {
        // Steering pivot at an aisle station. No trajectory inferred from the steer angle.
        const wheel = joint("steer", chassis, "R", 2, [-0.9, 0, 0.3], [direct(deg("steer", -45, 45))]);
        body("steering hub", wheel, O, [0.12, 0.07, 0.07]);
      }
      const mast = joint("tilt", base, "R", 1, O, [direct(deg("tilt", -4, 6))]);
      if (id === "M142") body("forks", joint("lift", mast, "P", 2, O, [rope(metres("lift rope", 0, 3))]), [0.5, 0, 0], [0.5, 0.4, 0.05]);
      else {
        const ext = joint("tunnel", mast, "P", 0, O, [direct(metres("extension", 1, 3))]);
        body("rigid cabin", joint("jack", ext, "P", 2, O, [screw(deg("jack screw", 0, 720))]));
      }
      break;
    }
    case "M209": {
      const disc = joint("mix", -1, "R", 2, [0, 0, 0.2], [direct(deg("azimuth", -15, 15))]);
      const slot = joint("opening", disc, "P", 0, O, [direct(metres("slide", 0, 0.001))]);
      body("disc", slot, O, [0.01, 0.01, 0.002]);
      // Circular ports, 1 mm radii. Non-overlap iff centre distance squared >= (2 mm)^2.
      for (const y of [-0.005, 0.005]) requirements.push({ id: y < 0 ? "hot shut" : "cold shut",
        measure: { kind: "distance2", frame: slot, point: [0.004, 0, 0], target: [0.004, y, 0.2] }, relation: ">=", limit: 0.000004 });
      break;
    }
    case "M225": {
      const hub = joint("hub", -1, "R", 2, [0, 0, 2], [direct(deg("spin", 0, 360))]);
      const stem = metres("collar", 0, 0.03);
      body("sleeve", joint("actuator", hub, "P", 2, O, [direct(stem)]));
      for (const phase of [0, 120, 240]) {
        const spoke = joint("spoke " + phase, hub, "R", 2, O, [], phase);
        body("vane " + phase, joint("pitch " + phase, spoke, "R", 0, [0.15, 0, 0], [{ kind: "linear-cam", driver: stem, degPerMetre: 800 }]),
          [0.25, 0, 0], [0.25, 0.06, 0.01]);
      }
      break;
    }
    case "M246": {
      let parent = -1;
      const links: V[] = [[0, 0, 1.6], [0.1, 0, 0.2], [0.6, 0, 0], [0.45, 0, 0], [0.12, 0, 0], [0.1, 0, 0]];
      for (const [i, axis] of ([2, 1, 1, 0, 1, 0] as const).entries()) {
        parent = joint("joint " + i, parent, "R", axis, present(links[i]), [gear(deg("motor " + i, -30, 30))]);
        if (i === 5) body("tool", parent, [0.15, 0.04, 0]);
        else {
          const [dx, , dz] = present(links[i + 1]);
          body("link " + i, parent, [dx / 2, 0, dz / 2], [dx / 2 + 0.04, 0.04, dz / 2 + 0.04]);
        }
      }
      break;
    }
    case "M251": case "M255": {
      if (id === "M251") {
        const lift = joint("column", yaw(-1, 0.5), "P", 2, O, [screw(deg("lift", 0, 3600))]);
        body("gripper", joint("reach", lift, "P", 0, O, [direct(metres("reach", 0.1, 0.6))]));
      } else {
        const tilt = joint("trunnion", -1, "R", 0, [0, 0, 0.6], [gear(deg("A", -50, 50))]);
        const table = joint("rotary table", tilt, "R", 2, O, [gear(deg("C", -90, 90))]);
        body("stock", table, [0.1, 0, 0.1], [0.08, 0.08, 0.1]);
        let slide = -1;
        for (const axis of [0, 1, 2] as const) slide = joint("slide " + axis, slide, "P", axis, axis === 0 ? [0, 0, 1] : O, [screw(deg(present("XYZ"[axis]), -1800, 1800))]);
        body("spindle", slide, O, [0.025, 0.025, 0.1]);
        requirements.push({ id: "tip to stock datum", relation: ">", limit: 0.0025,
          measure: { kind: "span2", frame: slide, point: [0, 0, -0.1], other: table, end: [0.1, 0, 0.1] } });
      }
      break;
    }
    case "M256": case "M305": {
      const turn = yaw(-1, 1);
      const slide = metres("plunge", -0.2, 0.1);
      const sleeve = joint("coaxial slide", turn, "P", 2, O, [direct(slide)]);
      const surface = id === "M305" ? joint("fold", sleeve, "R", 0, O, [direct(0, 0.5)]) : sleeve;
      body("surface", surface, [0.2, 0, 0], [0.2, 0.15, 0.025]);
      break;
    }
    case "M290": case "M292": {
      const hinge = joint("vertical", -1, "R", 2, [0, 0, 1], [direct(deg("swing", 0, 90))]);
      body("gate", hinge, [0.4, 0, 0], [0.4, 0.04, 0.45]);
      const panel = joint("horizontal", id === "M290" ? hinge : -1, "R", 1, id === "M290" ? [0, 0, 0.5] : [0, 0, 1.5], [direct(deg("fold", -90, 0))]);
      body("panel", panel, [0.5, 0, 0], [0.5, 0.4, 0.04]);
      break;
    }
    case "M317": {
      const elbow = joint("elbow", yaw(-1, 1.2), "R", 2, [0.3, 0, 0], [direct(deg("elbow", -50, 50))]);
      const lift = joint("post", elbow, "P", 2, [0.3, 0, 0], [direct(metres("height", 0, 0.4))]);
      const tilt = joint("tilt", lift, "R", 1, O, [direct(deg("tilt", -25, 25))]);
      body("screen", joint("pivot", tilt, "R", 0, O, [direct(deg("pivot", -90, 90))]), O, [0.03, 0.3, 0.2]);
      break;
    }
    case "M350": {
      // Willis relation for equal bevel side gears: L + R = 2C.
      const carrier = deg("carrier", -45, 45), diff = deg("difference", -20, 20), at: V = [0, 0, 1];
      const cage = joint("cage", -1, "R", 0, at, [direct(carrier)]);
      body("planet pin", joint("spider", cage, "R", 1, O, [{ kind: "gear", driver: diff, teethIn: 30, teethOut: 15, sign: -1 }]), [0, 0.2, 0.1]);
      for (const sign of [1, -1]) body("flange " + sign,
        joint("output " + sign, -1, "R", 0, at, [direct(carrier), direct(diff, sign)]), [0.3 * sign, 0.1, 0]);
      break;
    }
  }
  return finish();
}
