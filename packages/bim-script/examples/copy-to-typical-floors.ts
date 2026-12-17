// SPDX-License-Identifier: Apache-2.0
/**
 * Typical floors: copy one unit's finished supply ductwork, its diffusers and
 * its bulkhead soffit from Level 1 to Levels 2 and 3 in one edit (#1275), the
 * way Revit's Paste Aligned to Selected Levels repeats a floor.
 *
 * Demonstrates:
 * - `building.copyToLevels` taking parts, run segments, fittings (the tap on
 *   the trunk goes with it) and a soffit, all on Level 1, picked by id prefix;
 * - ids named by the level token: `sa-1b-trunk-s1` becomes `sa-2b-trunk-s1`
 *   and `sa-3b-trunk-s1`; marks renumbered the same way (`1B-SD-1` → `2B-SD-1`);
 * - heights kept above each copy's own floor (the trunk at 10'-0", the
 *   diffusers at 8'-0", the soffit at 9'-0");
 * - every link inside the unit rewired to the copies, and the one link that
 *   leaves it (the trunk's start, on the shared main, which stays on Level 1)
 *   reported as an open end per floor.
 *
 * A riser that runs through the floors is one object: copying it is refused
 * in words, as are an id that already exists and the source level as a target.
 *
 * Run it: `npm run example -- copy-to-typical-floors`.
 */
import { building, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type", "ceiling"] },
  parameters: {},
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Level 2", elevation: ft(12) });
    const l3 = building.level(ctx, { name: "Level 3", elevation: ft(24) });
    const sa = { id: "sa-typical", kind: "supply_air", name: "Supply Air" } as const;

    // 1. The shared main on Level 1 (not copied), and unit 1B's trunk off its end, down onto diffuser 1B-SD-1.
    const main = routes.along(ctx, { id: "sa-main", level: l1, domain: "duct", size: routes.rect(inch(14), inch(10)), system: sa, height: ft(10), points: [at(-10, 0), at(0, 0)] });
    const sd1 = equipment.place(ctx, { id: "sd-1b-1", type: "builtin:supply-diffuser-24@1", level: l1, at: at(20, 0), height: ft(8), mark: "1B-SD-1" });
    const sd2 = equipment.place(ctx, { id: "sd-1b-2", type: "builtin:supply-diffuser-24@1", level: l1, at: at(10, 4), height: ft(8), mark: "1B-SD-2" });
    const trunk = routes.along(ctx, { id: "sa-1b-trunk", level: l1, domain: "duct", size: routes.rect(inch(14), inch(10)), system: sa, height: ft(10), from: routes.atRunEnd(main.segment(1), "end"), to: sd1.connector("neck"), points: [] });
    // 2. A tap off the trunk to 1B-SD-2.
    routes.branch(ctx, { id: "sa-1b-br", trunk: trunk.segment(1), level: l1, domain: "duct", size: routes.round(inch(8)), system: sa, height: ft(10), points: [at(8, 0), at(8, 4)], to: sd2.connector("neck") });
    // 3. The bulkhead soffit the trunk runs in.
    building.ceiling(ctx, { id: "soffit-1b-1", level: l1, form: "soffit", height: ft(9), outline: [at(0, -2), at(22, -2), at(22, 2), at(0, 2)] });

    // 4. Unit 1B: everything whose id carries 1b. One copy per typical floor; tokens follow the level numbers (1b → 2b, 3b).
    const copy = building.copyToLevels(ctx, { prefixes: ["sa-1b-", "sd-1b-", "soffit-1b-"], levels: [l2, l3], fromToken: "1b", marks: "renumber" });
    const perFloor = Object.keys(copy.copies[0]?.ids ?? {}).length;

    ctx.report("copied", {
      from: copy.sourceLevelName,
      to: copy.copies.map((c) => c.levelName),
      perFloor,
      copied: copy.copied,
      openEnds: copy.copies.map((c) => c.openEnds.map((e) => `${e.copyId} ${e.port} (was on ${e.wasLinkedTo.elementId})`)),
      level2: copy.copies[0]?.ids,
    });
    ctx.label(`Copied ${perFloor} elements of unit 1B from ${copy.sourceLevelName} to ${copy.copies.map((c) => c.levelName).join(" and ")}; ${copy.openEnds} open ends where the unit meets the shared main`);
  },
});
