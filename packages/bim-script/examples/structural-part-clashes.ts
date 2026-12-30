// SPDX-License-Identifier: Apache-2.0
/**
 * Tendons, tie rods and reinforcing against each other.
 *
 * An ordinary clash check starts from services and equipment, so it never
 * compares two pieces of structure. Ask for `structural_parts` to do that.
 * Here a tendon runs through one tie rod and passes a second one. A cage
 * names the pier it is cast into, so that overlap is left out as far as the
 * cage stays inside. Moving the tendon clears the clash.
 *
 * Give the parts a structural class first (`equipment.setClass`): the check
 * reads parts drawn under structure, and native reinforcing bars. It finds
 * overlaps only, not concrete cover, bar spacing or strength.
 *
 * Run it: `npm run example -- structural-part-clashes`. See Showcase S-544.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3600 + xFt), y: ft(1700 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "component", "beam", "column"] },
  parameters: {},
  notes: { publicNote: "Check a tendon, two tie rods and a cast-in cage against each other." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const rod = (name: string, axis: "x" | "z", length: number) => {
      const part = parts.part(name, { type: `1 in. x ${length} ft`, category: "generic" });
      part.cylinder({ diameter: inch(1), length: ft(length), axis }, axis === "x" ? { z: ft(0) } : {});
      return part.build();
    };
    const pier = parts.part("Pier", { type: "24 x 24 x 48", category: "generic" });
    pier.box({ length: inch(24), width: inch(24), height: inch(48) });
    const cage = parts.part("Pier cage", { type: "18 x 18 x 42", category: "generic" });
    for (const x of [-9, 9]) for (const y of [-9, 9]) cage.cylinder({ diameter: inch(1), length: inch(42) }, { x: inch(x), y: inch(y) });

    const tieRod = { type: ctx.id("tie-rod"), definition: rod("Tie rod", "z", 8) };
    const pierId = equipment.place(ctx, { level, type: ctx.id("pier"), definition: pier.build(), at: at(0, 0), mark: "PR-1" }).id;
    const cageId = equipment.place(ctx, { level, type: ctx.id("cage"), definition: cage.build(), at: at(0, 0), height: inch(3), mark: "CG-1" }).id;
    const through = equipment.place(ctx, { level, ...tieRod, at: at(6, 0), mark: "TR-1" }).id;
    const clear = equipment.place(ctx, { level, ...tieRod, at: at(10, 0.5), mark: "TR-2" }).id;
    const tendon = equipment.place(ctx, { level, type: ctx.id("tendon"), definition: rod("Tendon", "x", 10), at: at(8, 0), height: ft(4), mark: "PT-1" }).id;

    const ids = [pierId, cageId, through, clear, tendon];
    equipment.setClass(ctx, { parts: ids, classId: "struct.framing_part" });
    equipment.castIn(ctx, cageId, pierId);

    const check = () => checks.clashReport(ctx, { ids, involving: true, types: ["structural_parts"], detail: "full" }).findings?.map((f) => f.message);
    ctx.report("Ordinary clash check", checks.clashReport(ctx, { ids, involving: true, types: ["hard", "self"] }).total);
    ctx.report("Structural parts", check());
    ctx.edit({ type: "move_elements", ids: [tendon], delta: { x: 0, y: -3 * 25.4 } });
    ctx.report("After the tendon moves 3 in.", check());
    ctx.label("A tendon, two tie rods and a cage in its pier");
  },
});
