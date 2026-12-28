// SPDX-License-Identifier: Apache-2.0
/**
 * How far the big machines on Showcase sheet G-454 go: a hangar door, a
 * counterweight bridge, a gantry crane and a luffing jib crane, each with every
 * control at both of its ends.
 *
 * The ends are read from each machine's type. Where that puts the machine is
 * worked out here from its pins, with plain trigonometry, so it doesn't lean on
 * the formulas that draw it. Then the door, the bridge and the gantry crane are
 * worked the way a person walking would, one press or pull at a time.
 *
 * It reads the Showcase and changes nothing.
 *
 * Run it: `npm run example -- work-big-machines --showcase`. In the editor, open
 * the 3D view "Work the big machines", walk up to one and press E.
 */
import { defineScript, use, type UseStep } from "@permitzip/bim-script";

const RAD = Math.PI / 180;
/** What the drawing of each machine says and its pins don't, millimeters. */
const DOOR = { shut: 1260, edge: 1259 }, BRIDGE = { leaf: 6000, sheaveRadius: 350 }, JIB = { hookAhead: 280, hookUnderHead: 2700 };

/** The bridge's rope from the leaf's end to where it meets the sheave, and round to the back of it. What that gives up, the weight comes down. */
function ropeFromLeaf(sheave: { readonly y: number; readonly z: number }, deg: number): number {
  const y = BRIDGE.leaf * Math.cos(deg * RAD) - sheave.y, z = BRIDGE.leaf * Math.sin(deg * RAD) - sheave.z;
  const straight = Math.sqrt(y * y + z * z - BRIDGE.sheaveRadius ** 2);
  return straight + BRIDGE.sheaveRadius * (Math.PI - Math.atan2(z, y) - Math.atan2(straight, BRIDGE.sheaveRadius));
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Read how far the big machines on Showcase sheet G-454 go. Changed nothing." },
  // Anything in the model may answer a signal, so use.play reads all of it.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const parts = ctx.model.ofKind("part"), types = ctx.model.ofKind("part_type");
    const machine = (mark: string) => {
      const part = parts.find((one) => one.mark === mark);
      const type = types.find((one) => one.id === part?.typeId)?.definition;
      if (!part || !type?.model || !("joints" in type.model)) return null;
      const { joints } = type.model;
      return {
        id: part.id, mark,
        /** The least and the most a control can be. */
        ends: (name: string): readonly [number, number] => {
          const found = type.instanceParams.find((param) => param.name === name);
          if (found?.min === undefined || found.max === undefined) throw new Error(`${mark} has no control "${name}" with two ends.`);
          return [found.min, found.max];
        },
        /** Where a joint is, as the machine is drawn: y along it and z up. */
        pin: (id: string) => {
          const joint = joints.find((one) => one.id === id);
          if (!joint || !("axis" in joint)) throw new Error(`${mark} has no joint "${id}".`);
          return { y: Number(joint.axis.at.y), z: Number(joint.axis.at.z) };
        },
      };
    };
    const [door, bridge, gantry, jib] = [machine("HANGAR DOOR-1"), machine("BRIDGE-1"), machine("GANTRY-1"), machine("JIB CRANE-1")];
    if (!door || !bridge || !gantry || !jib) {
      ctx.report("Open Showcase", "This reads the four machines on sheet G-454.");
      return;
    }
    /** One control, at its least and at its most. */
    const both = (of: typeof door, control: string, reach: (value: number) => Readonly<Record<string, number>>) =>
      of.ends(control).map((value) => ({ [control]: value, ...Object.fromEntries(Object.entries(reach(value)).map(([name, n]) => [name, Math.round(n * 10) / 10])) }));

    ctx.report(door.mark, { open: both(door, "open", (open) => ({ clearWayMm: 2 * (DOOR.shut + open - DOOR.edge) })) });

    // The sheave, from the hinge.
    const hinge = bridge.pin("hinge"), axle = bridge.pin("axle");
    const sheave = { y: axle.y - hinge.y, z: axle.z - hinge.z };
    ctx.report(bridge.mark, {
      raise: both(bridge, "raise", (raise) => ({
        leafEndUpMm: hinge.z + BRIDGE.leaf * Math.sin(raise * RAD),
        weightDownMm: ropeFromLeaf(sheave, 0) - ropeFromLeaf(sheave, raise),
      })),
    });

    // Each of these slides its load straight along, so the control is the distance.
    ctx.report(gantry.mark, {
      travel: both(gantry, "travel", (travel) => ({ loadAlongRailsMm: travel })),
      trolley: both(gantry, "trolley", (trolley) => ({ loadAlongGirdersMm: trolley })),
      raise: both(gantry, "raise", (raise) => ({ loadUpMm: raise })),
    });

    const heel = jib.pin("luff"), head = jib.pin("rope_1"), jibMm = head.y - heel.y, [lowest, highest] = jib.ends("luff");
    const headUp = (luff: number) => heel.z + jibMm * Math.sin(luff * RAD);
    /** The hook goes to the height it is asked for, but no nearer the jib's head than its stop. */
    const hookUp = (hook: number, luff: number) => Math.min(hook, headUp(luff) - JIB.hookUnderHead);
    ctx.report(jib.mark, {
      luff: both(jib, "luff", (luff) => ({ hookReachMm: heel.y + jibMm * Math.cos(luff * RAD) + JIB.hookAhead, headUpMm: headUp(luff) })),
      slew: both(jib, "slew", (slew) => ({ turnedDeg: slew })),
      hook: both(jib, "hook", (hook) => ({ [`hookUpMmAtLuff${lowest}`]: hookUp(hook, lowest), [`hookUpMmAtLuff${highest}`]: hookUp(hook, highest) })),
    });

    // Work the first three by hand. The jib crane is worked from its cab, which needs a person in a walk.
    const work = (name: string, steps: readonly UseStep[]) => {
      const { events, stopped } = use.play(ctx, steps);
      // Each button and lever sends a signal that moves its machine, so a press is two events. Keep the person's.
      ctx.report(`Worked ${name}`, { went: events.flatMap((event) => (event.cause !== "signal" && event.state ? [event.state] : [])), stopped: stopped.length });
    };
    work(door.mark, [{ element: door, use: "open_front", wait: 15 }, { element: door, use: "open_left", wait: 15 }]);
    work(bridge.mark, [{ element: bridge, use: "lever_near", wait: 15 }, { element: bridge, use: "lever_far", wait: 15 }]);
    work(gantry.mark, ["travel", "trolley", "hoist"].flatMap((lever) => [1, 2, 3].map(() => ({ element: gantry, use: lever, wait: 9 }))));
  },
});
