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
 *   reported as an open end per floor;
 * - unit 1A, fed from its own air handler on every floor (1A-AH, 2A-AH and
 *   3A-AH, already placed at the same spot), copied with each target's
 *   `linkTo`: the copied trunk joins that floor's air handler's `supply`, so
 *   the copy has zero open ends (#1372). `rejoin: "coincident"` finds the same
 *   air handlers by place; a connector that isn't at the same place, faces
 *   another way or doesn't fit is refused in words.
 *
 * A riser that runs through the floors is one object: copying it is refused
 * in words, as are an id that already exists and the source level as a target.
 *
 * Run it: `npm run example -- copy-to-typical-floors`.
 */
import { building, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
// An isolated demonstration area, away from the building and other Showcase units.
const at = (x: number, y: number) => ({ x: ft(1300 + x), y: ft(1200 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type", "ceiling"] },
  parameters: {},
  notes: { publicNote: "Copy units 1B and 1A to the typical floors; rejoin unit 1A's trunk to each floor's own air handler." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Level 2", elevation: ft(12) });
    const l3 = building.level(ctx, { name: "Level 3", elevation: ft(24) });
    const sa = { id: "sa-typical", kind: "supply_air", name: "Supply Air" } as const;

    // 1. The shared main on Level 1 (not copied), and unit 1B's trunk off its end, down onto diffuser 1B-SD-1.
    const main = routes.along(ctx, { id: "sa-typical-main", level: l1, domain: "duct", size: routes.rect(inch(14), inch(10)), system: sa, height: ft(10), points: [at(-10, 0), at(0, 0)] });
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

    // 5. Unit 1A is fed from its own air handler, one per floor at the same spot: 1A-AH here, 2A-AH and 3A-AH above.
    const ah = parts.part("Air handler", { type: "Horizontal, 800 cfm", category: "mechanical_equipment" });
    ah.box({ length: inch(30), width: inch(20), height: inch(20) });
    ah.connector("front", { id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(14), height: inch(10) });
    ctx.edit({ type: "save_part_types", label: "Air handler", types: [{ typeId: "example.air-handler.horizontal", definition: ah.build() }] });
    // The unit's supply sits at 10'-0": the box is 20" tall, so it stands 9'-2" up.
    const handler = (level: string, token: string) => equipment.place(ctx, { id: `ah-${token}`, type: "example.air-handler.horizontal", level, at: at(0, 20), height: inch(110), mark: `${token.toUpperCase()}-AH` });
    const ah1a = handler(l1, "1a");
    const ah2a = handler(l2, "2a");
    const ah3a = handler(l3, "3a");
    const sd1a = equipment.place(ctx, { id: "sd-1a-1", type: "builtin:supply-diffuser-24@1", level: l1, at: at(16, 20), height: ft(8), mark: "1A-SD-1" });
    routes.along(ctx, { id: "sa-1a-trunk", level: l1, domain: "duct", size: routes.rect(inch(14), inch(10)), system: sa, height: ft(10), from: ah1a.connector("supply"), to: sd1a.connector("neck"), points: [] });
    // 6. Copy unit 1A and rejoin each floor's trunk to that floor's air handler: zero open ends.
    const unitA = building.copyToLevels(ctx, {
      prefixes: ["sa-1a-", "sd-1a-"],
      levels: [{ level: l2, token: "2a", linkTo: { [ah1a.id]: ah2a } }, { level: l3, token: "3a", linkTo: { [ah1a.id]: ah3a } }],
      fromToken: "1a",
      marks: "renumber",
    });

    ctx.report("unit 1A", {
      perFloor: Object.keys(unitA.copies[0]?.ids ?? {}).length,
      openEnds: unitA.openEnds,
      rejoined: unitA.copies.map((c) => c.rejoined.map((j) => `${c.levelName}: ${j.copyId} ${j.port} → ${j.to.elementId} ${j.to.port}`)),
    });
    ctx.report("copied", {
      from: copy.sourceLevelName,
      to: copy.copies.map((c) => c.levelName),
      perFloor,
      copied: copy.copied,
      openEnds: copy.copies.map((c) => c.openEnds.map((e) => `${e.copyId} ${e.port} (was on ${e.wasLinkedTo.elementId})`)),
      level2: copy.copies[0]?.ids,
    });
    const perFloorA = Object.keys(unitA.copies[0]?.ids ?? {}).length;
    const handlers = unitA.copies.flatMap((c) => c.rejoined.map((j) => j.to.elementId)).join(" and ");
    ctx.label(`Copied units 1B (${perFloor} elements, ${copy.openEnds} open ends at the shared main) and 1A (${perFloorA} elements, rejoined to ${handlers}, ${unitA.openEnds} open ends) to ${copy.copies.map((c) => c.levelName).join(" and ")}`);
  },
});
