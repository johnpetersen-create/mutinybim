// SPDX-License-Identifier: Apache-2.0
/**
 * White PVC pipe and galvanized duct that turn the corner in their own finish.
 *
 * Paint the straights with `rendering.setMaterial`. An elbow, tee, reducer or
 * cap with no finish of its own looks like the runs it joins when they agree,
 * in 3D, in stills and in exports; nothing is stored on it. When the runs
 * differ, or one has no finish, it keeps its system's color.
 *
 * A fitting takes a finish the way a straight does, to make it differ, and
 * `null` takes it off again. Set `elbow` to see each. A finish is a look only:
 * sizes, takeoff and pressure loss don't read it.
 *
 * Run it: `npm run example -- fitting-finish`, or paste it to an assistant
 * connected to the MutinyBIM tool server. Showcase sheet M-221 draws the same
 * two corners beside an elbow of its own finish and one between two that differ.
 */
import { building, defineScript, rendering, routes, units } from "@permitzip/bim-script";

// Clear of the building in the Showcase demo, north of the M-221 sheet's own copy.
const at = (xFt: number, yFt: number) => ({ x: units.mm(420_000 + xFt * 304.8), y: units.mm(320_000 + yFt * 304.8) });

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {
    elbow: {
      type: "choice", label: "Pipe elbow", default: "follows",
      choices: [
        { value: "follows", label: "No finish of its own: follows its two straights" },
        { value: "own", label: "Copper of its own" },
        { value: "cleared", label: "Copper, taken off again: follows its straights" },
      ],
    },
  },
  run(ctx, { elbow }) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    routes.along(ctx, {
      id: "white", level, domain: "pipe", size: routes.pipe(units.in(2), "pvc"), height: units.ft(9),
      system: { id: ctx.id("finish-condensate"), kind: "condensate", name: "Condensate (finish example)" },
      points: [at(0, 0), at(6, 0), at(6, 6)],
    });
    routes.along(ctx, {
      id: "galv", level, domain: "duct", size: routes.rect(units.in(14), units.in(10)), height: units.ft(9),
      system: { id: ctx.id("finish-supply"), kind: "supply_air", name: "Supply air (finish example)" },
      points: [at(10, 0), at(16, 0), at(16, 6)],
    });

    rendering.setMaterial(ctx, ["white-s1", "white-s2"], "plumbing_gas.pvc_white");
    rendering.setMaterial(ctx, ["galv-s1", "galv-s2"], "mechanical.galvanized_duct");
    if (elbow !== "follows") rendering.setMaterial(ctx, "white-f1", "plumbing_gas.copper_type_l");
    if (elbow === "cleared") rendering.setMaterial(ctx, "white-f1", null);

    // One material in the export means the elbow looks like its two straights.
    const looks = (prefix: string) => rendering.exportGlbSummary(ctx, { elementIds: [`${prefix}-s1`, `${prefix}-f1`, `${prefix}-s2`], includeBase64: false }).materialCount;
    ctx.report("Materials seen on each corner", { pipe: looks("white"), duct: looks("galv") });
    ctx.note({ publicNote: "Give pipe and duct straights a finish; their elbows follow." });
    ctx.label("White PVC pipe and galvanized duct, elbows in the same finish");
  },
});
