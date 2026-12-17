// SPDX-License-Identifier: Apache-2.0
/**
 * Grade horizontal dry vents back to their stack.
 *
 * A vent has to be "graded and connected so as to drain back to the drainage
 * pipe by gravity" (IPC 2021 905.2), so a horizontal vent header falls toward
 * the stack it joins. Two ways to get there:
 *
 * 1. A new header: `routes.branch` (or `routes.along`) on the vent system
 *    with `slope`. A branch falls into the stack it leaves; a run on its own
 *    falls the way `flow` says. With no slope a vent stays level.
 * 2. A header already drawn level: `routes.slope` grades it in place. List
 *    its straight pieces in drain order (the one at the stack first). The
 *    stack end holds, the far end rises, and the vent riser hanging off the
 *    far end stretches. `keep: "upstream"` drops the stack end instead.
 *    Moving a tee preserves its arms' pitch. Grade each arm back to the tee
 *    separately using the same example fall.
 *
 * Not `drag_run` with `grip`: that moves one end of a piece together with
 * everything joined at that end (how a rise is made taller), so a header
 * held at both ends refuses it.
 *
 * The script draws its own synthetic stack and headers first (outside the
 * building in the Showcase demo), so it runs on any model. To grade a header
 * already in your model, keep only the `routes.slope` call and list its
 * pieces' ids.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- vent-header-slope`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {
    fall: { type: "quantity", kind: "length", unit: "in", label: "Fall per foot of header (1/8 in. per ft)", default: units.in(0.125) },
  },
  run(ctx, v) {
    // Use the highest datum as the base of this standalone exercise. An
    // intervening floor would split the stack and move the header tees.
    const highest = ctx.model.levels().at(-1);
    const level = highest?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // Outside the building in the Showcase demo, on its own synthetic vent system.
    const at = (x: number, y: number) => ({ x: units.mm(260000 + x * 304.8), y: units.mm(200000 + y * 304.8) });
    const vent = { id: ctx.id("graded-vent"), kind: "vent" as const, name: "Graded vent header exercise" };
    const base = { level, domain: "pipe" as const, system: vent, size: routes.pipe(units.in(2), "pvc") };
    const slope = { rise: v.fall, per: units.ft(1) };

    // A 3 in. vent stack from 2 ft to 14 ft.
    const stack = routes.along(ctx, { ...base, id: "demo-graded-stack", size: routes.pipe(units.in(3), "pvc"), height: units.ft(2), points: [at(0, 0), { ...at(0, 0), height: units.ft(14) }] });

    // 1. A new header routed graded: it leaves the stack at 10 ft and rises 1/8 in. per ft away from it.
    routes.branch(ctx, { ...base, id: "demo-graded-new", trunk: stack.segment(1), height: units.ft(10), slope, points: [at(0, 0), at(14, 0)] });

    // 2. A header drawn level at 11 ft (as found), turning once, then down to a lavatory's vent riser at 5 ft.
    const level11 = routes.branch(ctx, {
      ...base,
      id: "demo-graded-old",
      trunk: stack.segment(1),
      height: units.ft(11),
      points: [at(0, 0), at(0, -10), at(8, -10), { ...at(8, -10), height: units.ft(5) }],
    });
    // Two 1 1/2 in. branch vents leave the header's second piece from opposite sides at one point
    // (the kernel makes that one double vent tee), each running level 3 ft, then down to its fixture at 5 ft.
    const branchSize = routes.pipe(units.in(1.5), "pvc");
    const branches = [3, -3].map((dy, i) =>
      routes.branch(ctx, { ...base, id: `demo-graded-branch-${i + 1}`, size: branchSize, trunk: level11.segment(2), height: units.ft(11), points: [at(4, -10), at(4, -10 + dy), { ...at(4, -10 + dy), height: units.ft(5) }] }),
    );
    // Grade it in place, in drain order: the piece at the stack first. The riser (piece 3) stretches;
    // the double vent tee rides up the graded piece, its branch vents rise with it and their drops stretch.
    routes.slope(ctx, { segments: [level11.segment(1), level11.segment(2)], slope });
    for (const branch of branches) routes.slope(ctx, { segments: [branch.segment(1)], toward: "start", slope });
    ctx.report("vent-header-slope", { regraded: [level11.segment(1), level11.segment(2)], branchVents: branches.map((b) => b.segment(1)) });

    ctx.note({ publicNote: "Grade horizontal vent headers to drain back to the stack (IPC 905.2): one routed with a slope, one re-graded in place with its double vent tee and branch vents." });
    ctx.label("Grade two vent headers back to their stack and both branches back to the double tee");
  },
});
