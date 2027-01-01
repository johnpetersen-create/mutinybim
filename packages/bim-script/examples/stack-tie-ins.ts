// SPDX-License-Identifier: Apache-2.0
/**
 * New branches into a vertical stack: which point to give, and how close they
 * may sit.
 *
 * A branch is measured from the stack's centreline. A point on the stack's
 * face is the same branch when it leaves straight out from that centre. A pipe
 * already drawn up to the centreline joins too: its own end is cut back to make
 * room for the fitting, and nothing else moves.
 *
 * Fittings keep their real lengths. Two too close together, or one too near the
 * bend at the foot, are refused with both heights and the spacing they need.
 *
 * Run it: `npm run example -- stack-tie-ins`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const X = 2120 * 304.8;
const Y = 1400 * 304.8;
// Clear of the building in the Showcase demo, on its own synthetic system.
const at = (xMm: number, yFt: number) => ({ x: mm(X + xMm), y: mm(Y + yFt * 304.8) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Tie three sanitary branches into one stack: from its centre, from its face and from a pipe drawn to its centre." },
  reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const system = { id: "stack-tie-ins-san", kind: "sanitary", name: "Sanitary (stack demo)" } as const;
    const pipe = (inches: number) => ({ level, domain: "pipe", system, size: routes.pipe(units.in(inches), "pvc") }) as const;
    const stack = routes.along(ctx, { ...pipe(4), id: "tie-stack", height: ft(12), points: [at(0, 0), { ...at(0, 0), height: ft(1) }] });

    const od = routes.reviewBasis(ctx, { members: [stack.segment(1)] }).members[0]?.outsideDiameterMm;
    if (!od) throw new Error("The stack needs a listed outside diameter to draw from its face.");
    routes.branch(ctx, { ...pipe(2), id: "tie-centre", trunk: stack.segment(1), height: ft(4), points: [at(0, 0), at(0, 6)] });
    routes.branch(ctx, { ...pipe(2), id: "tie-face", trunk: stack.segment(1), height: ft(6), points: [at(od / 2, 0), at(6 * 304.8, 0)] });
    const drawn = routes.along(ctx, { ...pipe(2), id: "tie-drawn", height: ft(8), points: [at(0, 6), at(0, 0)] });
    routes.connectInto(ctx, { id: "tie-join", from: [{ elementId: drawn.segment(1), port: "end" }], into: stack.segment(1) });

    ctx.report("takeoffs on the stack", ctx.model.ofKind("run_fitting").filter((f) => f.host?.segmentId === stack.segment(1)).map((f) => ({ fitting: f.label, heightFt: Math.round(((12 * 304.8 - (f.host?.s ?? 0)) / 304.8) * 100) / 100 })));
  },
});
