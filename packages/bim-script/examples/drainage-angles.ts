// SPDX-License-Identifier: Apache-2.0
/** Synthetic drains: read which takeoffs reach a trunk, then route the one with the fewest bends. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Synthetic pipe that shows takeoff and elbow angles. Not a complete drainage system." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Synthetic angled drains", elevation: ft(110), buildingStory: false });
    const system = { id: "example-angle-drain", kind: "sanitary", name: "Synthetic angled drain" } as const;
    const at = (x: number, y: number) => ({ x: ft(4000 + x), y: ft(4000 + y) });
    const fall = { rise: units.in(0.25), per: ft(1) };
    const base = { level, domain: "pipe" as const, system, slope: fall };
    const small = routes.pipe(units.in(2), "pvc");

    // The trunk falls east.
    const main = routes.along(ctx, { ...base, id: "example-angle-main", size: routes.pipe(units.in(4), "pvc"), height: ft(8), flow: "with_points", points: [at(0, 0), at(40, 0)] });
    const trunk = main.segment(1);

    // 1. Free to leave any way: both takeoffs run straight in. The wye comes in at 45°, with no elbow.
    const straight = routes.branchOptions(ctx, { trunk, from: at(8, 6), size: small });
    const wye = straight.options.find((o) => o.angleDeg === 45);
    if (!wye) throw new Error("No wye reaches the trunk from there.");
    routes.branch(ctx, { ...base, id: "example-angle-wye", trunk, size: small, angleDeg: wye.angleDeg, points: wye.points });

    // 2. The pipe already heads 67½° clockwise from east: a 22½° bend turns it into a wye or square.
    const headed = routes.branchOptions(ctx, { trunk, from: at(24, 8), size: small, headingDeg: -67.5, leg: ft(3) });
    const one = headed.options[0];
    if (!one) throw new Error(headed.refused.map((r) => r.reason).join(" "));
    routes.branch(ctx, { ...base, id: "example-angle-bend", trunk, size: small, angleDeg: one.angleDeg, points: one.points });

    // 3. No elbow makes a 40° or 85° turn, so the answer is a reason instead of a route.
    const none = routes.branchOptions(ctx, { trunk, from: at(24, 8), size: small, headingDeg: -5 });

    // 4. A 60° bend after a 45° leg. The leg heads 105°, where the elbow puts it.
    const c = Math.cos(Math.PI / 4) * 10;
    const r = (105 * Math.PI) / 180;
    routes.along(ctx, { ...base, id: "example-angle-turn", size: small, height: ft(8), flow: "with_points",
      points: [at(0, -40), at(c, c - 40), at(c + Math.cos(r) * 10, c - 40 + Math.sin(r) * 10)] });

    ctx.report("Straight in", straight.options.map((o) => ({ angleDeg: o.angleDeg, bends: o.bends })));
    ctx.report("Heading 67.5 degrees below east", headed.options.map((o) => ({ angleDeg: o.angleDeg, turnDeg: o.turnDeg })));
    ctx.report("No route", none.refused.map((x) => x.reason));
  },
});
