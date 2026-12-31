// SPDX-License-Identifier: Apache-2.0
/**
 * Horizontal branches into a level main: at its height, a little below it,
 * well below it and well above it.
 *
 * `routes.connectInto` joins an end where it stands. At the main's height it
 * goes straight into the side, however short the gap. At another height it
 * rises or drops first: with square elbows where they fit, or on a 45° slope
 * where the height change is too small for them.
 *
 * A gravity drain keeps its own rules. It joins at its fall or from above, and
 * a branch lower than the drain is refused, because it would run uphill.
 *
 * Run it: `npm run example -- horizontal-branches`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const { ft } = units;
// Clear of the building in the Showcase demo, on its own synthetic system.
const at = (x: number, y: number) => ({ x: ft(2040 + x), y: ft(1400 + y) });
const MAIN_FT = 10;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Join four horizontal branches to a chilled water main from different heights." },
  reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const pipe = { level, domain: "pipe", size: routes.pipe(units.in(2), "steel"), system: { id: "horizontal-branches-chw", kind: "chilled_water_supply", name: "Chilled water (branch demo)" } } as const;
    const main = routes.along(ctx, { ...pipe, id: "hb-main", height: ft(MAIN_FT), points: [at(0, 0), at(40, 0)] });

    const branches = [
      { id: "hb-same", x: 5, gap: 0.5, offset: 0, what: "same height, 6 in. short of the main" },
      { id: "hb-near", x: 15, gap: 4, offset: -4 / 12, what: "4 in. below" },
      { id: "hb-below", x: 25, gap: 4, offset: -2, what: "2 ft below" },
      { id: "hb-above", x: 35, gap: 4, offset: 2, what: "2 ft above" },
    ].map((b) => ({ ...b, run: routes.along(ctx, { ...pipe, id: b.id, height: ft(MAIN_FT + b.offset), points: [at(b.x, 10), at(b.x, b.gap)] }) }));

    // One call, one edit: every branch joins, or none does.
    routes.connectInto(ctx, { id: "hb-join", from: branches.map((b) => ({ elementId: b.run.segment(1), port: "end" })), into: main.segment(1) });

    ctx.report("how each branch turns", branches.map((b, i) => ({
      branch: b.what,
      bends: ctx.model.ofKind("run_fitting").filter((f) => f.id.startsWith(`hb-join-${i + 1}`) && f.fittingType === "elbow").map((f) => `${Math.round(f.angleDeg ?? 90)}°`),
    })));
  },
});
