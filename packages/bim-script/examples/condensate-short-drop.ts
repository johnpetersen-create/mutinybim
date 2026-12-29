// SPDX-License-Identifier: Apache-2.0
/**
 * A 1¼ in. condensate drain with a 45° offset that adds 3 in. of fall beyond grade.
 *
 * A square drop (riseStyle "vertical", the default) needs room for two quarter
 * bends: 7⅜ in. at this size. Two eighth bends fit in far less, so a wall
 * head's drain can duck under something and keep falling. Give the lower
 * height at the same point as the higher one, as below. The drop lands where
 * both pipes keep the slope, so its length comes from the two heights.
 *
 * The bends and the shortest piece of pipe are still checked: a drop too short
 * for them is refused, and so is one that would run uphill.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- condensate-short-drop`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
// Clear of the building in the Showcase demo, beside the riser-trap-arm example.
const at = (x: number) => ({ x: ft(600 + x), y: ft(640) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Route a condensate drain with a short 45° drop between two fixed ends." },
  reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const drain = {
      level,
      domain: "pipe",
      size: routes.pipe(units.in(1.25), "pvc"),
      system: { id: "short-drop-cd", kind: "condensate", name: "Condensate (short drop)" },
      slope: { rise: units.in(0.25), per: ft(1) },
    } as const;

    // The stub from the wall head, and the drain it goes on to: 3 in. lower than 7 ft of slope would arrive.
    const top = ft(9);
    const low = ft(9 - 4.75 / 12);
    const stub = routes.along(ctx, { ...drain, height: top, points: [at(0), at(1)] });
    const main = routes.along(ctx, { ...drain, height: low, points: [at(7), at(12)] });

    // Request the offset 2 ft from the stub. Its bends shift to keep both ends at grade.
    const link = routes.along(ctx, { ...drain, riseStyle: "45", from: routes.atRunEnd(stub.segment(1), "end"), to: routes.atRunEnd(main.segment(1), "start"), points: [at(3), { ...at(3), height: low }] });

    ctx.report("condensate-short-drop", {
      pieces: ([1, 2, 3] as const).map((n) => {
        const id = link.segment(n);
        const s = ctx.model.find(id);
        if (s?.kind !== "run_segment") throw new Error("A piece of the drain was not made.");
        const [a, b] = [s.start, s.end] as unknown as readonly { x: number; y: number; z: number }[];
        if (!a || !b) throw new Error("A piece of the drain has no ends.");
        return { id, fallMm: Math.round((a.z - b.z) * 10) / 10, planMm: Math.round(Math.hypot(b.x - a.x, b.y - a.y)) };
      }),
    });
  },
});
