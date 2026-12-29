// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- hangers-and-pull-box
 * Hangs a pipe from the slab above on clevis hangers and a trapeze, then puts a pull box in a conduit run so its
 * bends count from zero past the box. Hanger capacity, spacing and anchors, and box fill and angle pulls, aren't checked.
 */
import { building, defineScript, electrical, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Hang a pipe from the slab above and put a pull box in a feeder conduit." });
    const level = building.level(ctx, { name: "Hanger study", elevation: ft(460), buildingStory: false });
    const above = building.level(ctx, { name: "Hanger study, slab above", elevation: ft(472), buildingStory: false });
    const p = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
    building.floor(ctx, { level: above, points: [p(-4, -4), p(44, -4), p(44, 8), p(-4, 8)], thickness: inch(8) });

    const pipe = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(4), "copper"), system: { id: "study-hung-cw", kind: "domestic_cold_water", name: "Hung cold water (study)" }, height: ft(9), points: [p(0, 0), p(40, 0)] });
    const clevises = [5, 15, 25].map((x) => routes.placeHanger(ctx, { segment: pipe.segment(1), at: ft(x), rods: "to_structure" }));
    const trapeze = routes.placeHanger(ctx, { segment: pipe.segment(1), at: ft(35), type: "builtin:hanger-trapeze-24@1", rods: ft(1.5) });
    // A length given by hand is a measure; "to_structure" reads the slab again.
    routes.setRodLength(ctx, { hangers: trapeze.id, rods: "to_structure" });

    const feeder = { level, domain: "conduit", size: routes.conduit(inch(2), "emt"), system: { id: "study-feeder", kind: "power", name: "Feeder (study)" }, height: ft(10) } as const;
    const run = routes.along(ctx, { ...feeder, points: [p(0, 20), p(20, 20), p(20, 40), p(50, 40), p(50, 60), p(70, 60)] });
    const box = electrical.placeConduitBox(ctx, { segment: run.segment(3), at: ft(15), mark: "PB-S1" });
    // Four 90° bends are all a run may have between pull points. The box makes room for a fifth.
    routes.along(ctx, { ...feeder, from: routes.atRunEnd(run.segment(5), "end"), turnAtStart: true, points: [p(70, 60), p(70, 80)] });

    ctx.report("Hangers and box", { clevisType: clevises[0]?.typeId, rodsMm: [...clevises, trapeze].map((h) => Math.round(h.rodLengthMm)), box: box.typeId });
    ctx.label("Hung pipe and a conduit pull box");
  },
});
