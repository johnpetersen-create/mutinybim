// SPDX-License-Identifier: Apache-2.0
/**
 * Swap a terminal for a different neck size, with its branch, in one edit.
 *
 * A kitchen exhaust grille E2 (4"x4" inlet) sits at the end of a 4"x4"
 * branch. To balance the ERV it is swapped for the 50 CFM grille of the same
 * family, whose inlet is 6"x4". Retyping the grille alone is refused (its new
 * inlet doesn't fit the 4"x4" branch), and resizing the branch alone leaves
 * the grille behind a transition. `routes.resize` with `retypeEnd` does both
 * at once: the branch becomes 6"x4", E2 takes the new type with its place,
 * mark and connection, and no transition is placed. One edit, one undo step.
 *
 * Run it: `npm run example -- swap-terminal-neck-size`.
 */
import { building, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

/** A 12x12 ceiling exhaust grille with a rectangular inlet `width` x 4 in. */
function grille(width: number, cfm: number) {
  const part = parts.part("Exhaust grille, ceiling", { type: `12x12, ${width}"x4" inlet, ${cfm} CFM`, category: "air_terminal" });
  part.box({ length: inch(12), width: inch(12), height: inch(2) });
  part.connector("top", { id: "inlet", label: "Inlet", domain: "duct", systemKind: "exhaust_air", shape: "rect", width: inch(width), height: inch(4) });
  return part.build();
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Swap a kitchen exhaust grille for the next neck size up and resize its branch in the same edit." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    ctx.edit({ type: "save_part_types", label: "Kitchen exhaust grilles", types: [
      { typeId: "example.eg-4x4", definition: grille(4, 25) },
      { typeId: "example.eg-6x4", definition: grille(6, 50) },
    ] });

    // A 4"x4" exhaust branch at 10 ft ending on grille E2 in the ceiling at 9 ft.
    const e2 = equipment.place(ctx, { level, type: "example.eg-4x4", at: at(14, 6), height: ft(9), mark: "E2" });
    const branch = routes.along(ctx, {
      id: "ea-e2",
      level,
      domain: "duct",
      size: routes.rect(inch(4), inch(4)),
      system: { id: "ea-erv", kind: "exhaust_air", name: "ERV exhaust" },
      height: ft(10),
      points: [at(0, 0), at(14, 0)],
      to: e2.connector("inlet"),
    });
    // Over the grille the branch turns down to its inlet: three straight pieces, two elbows.
    const segments = [1, 2, 3].map((n) => branch.segment(n));

    // The swap: the branch takes 6"x4" and E2 takes the 6"x4" grille, in one edit.
    routes.resize(ctx, { segments, size: routes.rect(inch(6), inch(4)), retypeEnd: { part: e2.id, type: "example.eg-6x4" } });

    const swapped = ctx.model.find(e2.id);
    ctx.report("swap", { part: e2.id, type: swapped?.kind === "part" ? swapped.typeId : null, segments });
    ctx.label("E2 swapped for the 50 CFM 6\"x4\" grille; its branch is 6\"x4\" with no transition");
  },
});
