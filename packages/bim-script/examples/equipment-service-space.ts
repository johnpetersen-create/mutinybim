// SPDX-License-Identifier: Apache-2.0
/**
 * Mechanical equipment nobody can reach, found by the coordination check and
 * fixed (rule `equipment-service-space`).
 *
 * Trusses 24 in. on center, and two air handlers 18 in. wide:
 *
 * - AH-1 is slid up between two trusses and states no service side. It fits,
 *   and nothing 30 x 30 in. is clear beside it or below it (the working space
 *   IMC 306.1 asks for in front of an appliance's control side).
 * - AH-2 states 36 in. of filter access below it, and a gypsum ceiling cuts
 *   through that. A lay-in tile ceiling would not be reported.
 *
 * The fixes: hang AH-1 under the trusses, and leave an access opening in the
 * ceiling under AH-2. The same check then reports nothing. The space is a rule
 * setting: pass `ruleParams: { "equipment-service-space": { depth_in: 36 } }`
 * for one check. State where a unit is serviced with `type.clearance`, and
 * `clearance-intrusion` reports the solids inside that zone. Neither rule
 * checks the way to the unit or whether it can be taken out.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- equipment-service-space`.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model, in feet. */
const X0 = 3000;
const Y0 = 1500;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "slab", "ceiling", "element_type", "organization", "part", "part_type"] },
  parameters: {},
  notes: { publicNote: "Find two air handlers with no room to be serviced, then fix both." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // 1. Trusses along y, 24 in. on center, their bottom chords at 9 ft.
    const chords = parts.part("Example flat truss", { type: "12 ft", category: "generic", hosting: "free" });
    chords.box({ length: inch(1.5), width: ft(12), height: inch(3.5) });
    chords.box({ length: inch(1.5), width: ft(12), height: inch(3.5) }, { base: inch(26.5) });
    const unit = (type: string) => {
      const part = parts.part("Example air handler", { type, category: "mechanical_equipment", hosting: "free" });
      part.box({ length: inch(18), width: ft(4), height: inch(18) });
      return part;
    };
    const plain = unit("No service side stated");
    const stated = unit("Filter access below");
    stated.clearance({ id: "filter", name: "Filter access", purpose: "service_access", face: "bottom", depth: inch(36) });
    ctx.edit({
      type: "save_part_types", label: "Example truss and air handlers",
      types: [{ typeId: "example.flat-truss", definition: chords.build() }, { typeId: "example.ah", definition: plain.build() }, { typeId: "example.ah-below", definition: stated.build() }],
    });
    const trusses = Array.from({ length: 10 }, (_, i) => equipment.place(ctx, { level, type: "example.flat-truss", at: at(i * 2, 6), height: ft(9), mark: `T-${i + 1}` }));

    // 2. The two mistakes: a unit between trusses, and a closed ceiling through the other's filter access.
    const ah1 = equipment.place(ctx, { level, type: "example.ah", at: at(3, 6), height: ft(9.5), mark: "AH-1" });
    const ah2 = equipment.place(ctx, { level, type: "example.ah-below", at: at(15, 6), height: ft(9.5), mark: "AH-2" });
    const ceiling = building.ceiling(ctx, { id: "service-ceiling", level, outline: rect(10, 0, 20, 12), height: ft(8), material: "architecture.gypsum_partition" });

    const ids = [...trusses.map((t) => t.id), ah1.id, ah2.id, ceiling];
    const check = () => checks.clashReport(ctx, { ids, involving: true, types: ["clearance"], detail: "full" });
    ctx.report("As drawn", check());

    // 3. Hang AH-1 under the trusses, and leave a 24 x 48 in. access opening under AH-2.
    ctx.edit({ type: "move_elements", ids: [ah1.id], delta: { x: 0, y: 0 }, dzMm: units.in_(ft(-2.5), "mm") });
    const planMm = (p: ReturnType<typeof at>) => ({ x: units.in_(p.x, "mm"), y: units.in_(p.y, "mm") });
    ctx.edit({ type: "edit_ceiling", ceilingId: ceiling, holes: [rect(14, 4, 16, 8).map(planMm)] });
    ctx.report("Both fixed", check());
    ctx.label("Hang an air handler under its trusses, and leave an access opening under another");
  },
});
