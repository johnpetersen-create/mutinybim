// SPDX-License-Identifier: Apache-2.0
/**
 * Lower a connected supply tree under a bulkhead, riser and all (#1377).
 *
 * Unit 1C's supply leaves the top of its air handler, rises to 10'-0", turns
 * east into a bullhead tee (a part with three duct connectors) and splits
 * north and south. Each trunk has a side tap to a sidewall register and ends
 * in one. The tree has to sit 250 mm lower to pass under another duct.
 *
 * Demonstrates:
 * - `routes.changeHeight` lowering the trunks, their elbows and taps, the
 *   bullhead tee part and the four registers (joined only to the tree) by
 *   250 mm in one undo step, while the riser, joined to the air handler that
 *   stays, shrinks by 250 mm at its top;
 * - `building.copyToLevels` with a per-target `dzMm`: the same unit copied to
 *   Level 2 as unit 2C, rejoined to 2C's own air handler with `linkTo`, and
 *   set 70 mm lower than the source on that floor; its riser stretches.
 *
 * Moving runs up or down and across in one move is still refused, as is a
 * drop that would shrink the riser below its shortest straight piece (that
 * refusal names the riser).
 *
 * Run it: `npm run example -- change-height`.
 */
import { building, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const IN = 25.4;
// An isolated demonstration area, away from the building and other Showcase demos.
const at = (x: number, y: number) => ({ x: ft(1400 + x), y: ft(1400 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type"] },
  parameters: {},
  notes: { publicNote: "Lower unit 1C's supply tree by 250 mm with its riser stretching; copy it to Level 2 set 70 mm lower." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // The model's own Level 2 when it has one (Showcase's is 12 ft up), else one 12 ft up.
    const l2 = ctx.model.levels().find((l) => l.name === "Level 2")?.id ?? building.level(ctx, { name: "Level 2", elevation: ft(12) });
    const sa = { id: "sa-unit-c", kind: "supply_air", name: "Unit Supply" } as const;
    const trunkSize = routes.rect(inch(10), inch(8));
    const tapSize = routes.rect(inch(6), inch(6));

    // 1. Part types: an air handler with its supply out of the top, a bullhead tee, and a sidewall register (neck to the west).
    const box = (size: [number, number, number], z = 0) => ({ geometry: [{ kind: "box", center: [0, 0, z], size }], symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }] });
    const duct = (id: string, label: string, position: [number, number, number], direction: [number, number, number], w: number, h: number) =>
      ({ id, label, domain: "duct", systemKind: "supply_air", position, direction, shape: "rect", width: w * IN, height: h * IN });
    const type = (familyName: string, typeName: string, category: string, connectors: unknown[], size: [number, number, number], z = 0) =>
      ({ familyName, typeName, category, typeParams: [], typeValues: {}, instanceParams: [], connectors, ...box(size, z), tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "example" } });
    ctx.edit({
      type: "save_part_types",
      label: "Unit C supply parts",
      types: [
        { typeId: "example.unit-c.air-handler", definition: type("Air handler", "Vertical, 600 cfm", "mechanical_equipment", [duct("supply", "Supply", [0, 0, 508], [0, 0, 1], 10, 8)], [610, 508, 508], 254) },
        { typeId: "example.unit-c.bullhead-tee", definition: type("Bullhead tee", "10\"x8\"", "duct_accessory", [duct("in", "In", [-203, 0, 0], [-1, 0, 0], 10, 8), duct("north", "North", [0, 203, 0], [0, 1, 0], 10, 8), duct("south", "South", [0, -203, 0], [0, -1, 0], 10, 8)], [406, 406, 254]) },
        { typeId: "example.unit-c.sidewall-register", definition: type("Sidewall register", "6\"x6\"", "air_terminal", [duct("neck", "Neck", [-38, 0, 0], [-1, 0, 0], 6, 6)], [76, 305, 203]) },
      ],
    } as never);

    // 2. The air handler on the floor (its supply is on top, 20" up), and Level 2's own at the same spot.
    const ah1 = equipment.place(ctx, { id: "ah-1c", type: "example.unit-c.air-handler", level: l1, at: at(0, 0), mark: "1C-AH" });
    const ah2 = equipment.place(ctx, { id: "ah-2c", type: "example.unit-c.air-handler", level: l2, at: at(0, 0), mark: "2C-AH" });

    // 3. The bullhead tee at 10'-0", and the riser from the air handler up and east into it.
    const tee = equipment.place(ctx, { id: "bt-1c", type: "example.unit-c.bullhead-tee", level: l1, at: at(12, 0), height: ft(10), mark: "1C-BT" });
    routes.along(ctx, { id: "sa-1c-riser", level: l1, domain: "duct", size: trunkSize, system: sa, height: ft(10), from: ah1.connector("supply"), to: tee.connector("in"), points: [] });

    // 4. North and south trunks out of the tee, each ending in a sidewall register; a side tap off each to another register.
    const register = (id: string, x: number, y: number, rotation: number) =>
      equipment.place(ctx, { id, type: "example.unit-c.sidewall-register", level: l1, at: at(x, y), height: ft(10), rotationDeg: rotation, mark: id.replace(/^sr-/, "").toUpperCase() });
    const north = register("sr-1c-n", 12, 16, 90);
    const south = register("sr-1c-s", 12, -16, -90);
    const trunkN = routes.along(ctx, { id: "sa-1c-north", level: l1, domain: "duct", size: trunkSize, system: sa, from: tee.connector("north"), to: north.connector("neck"), points: [] });
    const trunkS = routes.along(ctx, { id: "sa-1c-south", level: l1, domain: "duct", size: trunkSize, system: sa, from: tee.connector("south"), to: south.connector("neck"), points: [] });
    const tapN = register("sr-1c-ne", 18, 8, 0);
    const tapS = register("sr-1c-se", 18, -8, 0);
    routes.branch(ctx, { id: "sa-1c-north-tap", trunk: trunkN.segment(1), level: l1, domain: "duct", size: tapSize, system: sa, height: ft(10), points: [at(12, 8), at(17, 8)], to: tapN.connector("neck") });
    routes.branch(ctx, { id: "sa-1c-south-tap", trunk: trunkS.segment(1), level: l1, domain: "duct", size: tapSize, system: sa, height: ft(10), points: [at(12, -8), at(17, -8)], to: tapS.connector("neck") });

    // 5. Copy unit 1C to Level 2 as 2C, joined to 2C-AH, and set 70 mm lower there: its riser stretches.
    const copy = building.copyToLevels(ctx, {
      prefixes: ["sa-1c-", "bt-1c", "sr-1c-"],
      levels: [{ level: l2, token: "2c", linkTo: { [ah1.id]: ah2 }, dzMm: units.mm(-70) }],
      fromToken: "1c",
      marks: "renumber",
    });

    // Attach a bearer to the north trunk. Its top touches the underside of the duct.
    ctx.edit({
      type: "save_part_types",
      types: [{ typeId: "example.unit-c.bearer", definition: {
        familyName: "Trunk support", typeName: "Bearer", category: "generic", connectors: [], typeParams: [], typeValues: {}, instanceParams: [],
        geometry: [{ kind: "box", center: [0, 0, -4 * IN - 20], size: [420, 40, 40] }],
        symbol: [{ kind: "rect", center: [0, 0], size: [420, 40] }], tagFields: ["mark"], source: { kind: "script" },
      } }],
    });
    const bearer = equipment.place(ctx, { id: "bearer-1c", type: "example.unit-c.bearer", level: l1, at: at(12, 5), height: ft(10), mark: "1C-S" });
    routes.setSupport(ctx, bearer.id, trunkN.segment(1));

    // 6. Lower unit 1C's tree by 250 mm under the bulkhead: name its runs; the tee and the registers, joined only to them,
    //    go along. The riser, joined to 1C-AH (which stays), shrinks at its top.
    const lowered = routes.changeHeight(ctx, { prefixes: ["sa-1c-"], by: units.mm(-250), carrySupports: true });

    ctx.report("lowered", { by: lowered.by, moved: lowered.elementIds.length, parts: lowered.partIds, stretched: lowered.stretchIds });
    ctx.report("copied", { to: copy.copies.map((c) => c.levelName), dzMm: copy.copies.map((c) => c.dzMm), stretched: copy.copies.map((c) => c.stretched), openEnds: copy.openEnds });
    ctx.label(`Lowered unit 1C ${-lowered.by} mm (${lowered.elementIds.length} pieces, ${lowered.partIds.length} of them parts; ${lowered.stretchIds.join(", ")} stretched) and copied it to Level 2 ${-(copy.copies[0]?.dzMm ?? 0)} mm lower (${copy.copies[0]?.stretched.join(", ")} stretched)`);
  },
});
