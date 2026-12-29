// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-member-clash --showcase
 *
 * A rafter, mullion or stair stringer imported from IFC is building fabric in
 * the clash check. Such a member comes in as a generic part of its exact
 * shape, with the file's class (IfcMember) kept on its type. The check reads
 * that class: the part is an obstacle, as a wall or a slab is, and nobody has
 * to class it first.
 *
 * On Showcase sheet S-604, rafter RA-1 is let into the two side walls, and
 * supply duct SA-HIGH runs through it. The walls are clear and the duct is a
 * hard clash. The script lists what is reported on the rafter.
 *
 * Not reported: two members, or a member and a wall, that truly overlap. A
 * part has no axis or ends to tell a joint from a mistake. To have a member
 * drawn and listed under Structure, class it with `equipment.setClass`
 * (example structural-frame-parts).
 *
 * On an empty model the rafter isn't there, so the script reports that and
 * stops. Makes no edits.
 */
import { checks, defineScript } from "@permitzip/bim-script";

const RAFTER = "s604-ra-1";
const NAMES: Readonly<Record<string, string>> = { [RAFTER]: "RA-1", "s604-sa-high-s1": "SA-HIGH", "s604-w-1": "W-1", "s604-w-2": "W-2" };

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "slab", "part", "part_type", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.ofKind("part").some((part) => part.id === RAFTER)) {
      ctx.report("No imported rafter", "This model has no rafter RA-1. Run with --showcase.");
      return;
    }
    const name = (id: string) => NAMES[id] ?? id;
    const found = checks.clashes(ctx, { ids: [RAFTER], involving: true, types: ["hard", "soft"], scope: "all" })
      .map((f) => ({ rule: f.rule, between: f.elementIds.map(name).sort() }));
    ctx.report("Clashes on the rafter", found);
    ctx.report("Clear of the walls it is let into", !found.some((f) => f.between.includes("W-1") || f.between.includes("W-2")));
  },
});
