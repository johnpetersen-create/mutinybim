// SPDX-License-Identifier: Apache-2.0
/**
 * Compare two existing frozen gates without editing the project (#2261).
 *
 * On Showcase, G-963 compares the site office as drawn and as built.
 * Elsewhere this report compares the first and last frozen gates. It needs
 * at least two. No stage is frozen or advanced, no sheet is added and the
 * lineage on each gate is a recorded label. It does not create a project copy.
 *
 * Run it with npm run example -- gate-compare or on Showcase.
 */
import { cost, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Compare two frozen gates");
    const gates = cost.gates(ctx);
    ctx.report("Gates", gates.map((g) => ({ id: g.id, label: g.label, stage: g.stageId, copy: g.lineageId, frozenAt: g.frozenAt, frozenBy: g.frozenBy, intact: g.intact })));
    const design = gates.find((g) => g.id === "gate-g963-design-record");
    const built = gates.find((g) => g.id === "gate-g963-as-built");
    const from = design && built ? design : gates[0];
    const to = design && built ? built : gates[gates.length - 1];
    if (!from || !to || from.id === to.id) {
      ctx.report("Gate comparison", "Open a project with two frozen gates or use Showcase sheet G-963.");
      return;
    }
    const ids = { from: from.id, to: to.id };
    const cmp = cost.compareGates(ctx, ids);
    ctx.report("Gate comparison", {
      from: cmp.from.label, to: cmp.to.label, sameCopy: cmp.sameLineage,
      lines: cmp.lines.map((l) => ({ group: l.label, measure: l.measure, before: l.before, after: l.after, change: l.delta, unit: l.unit })),
    });
    // A live block stores just the IDs. Report its definition without placing it.
    ctx.report("Live block", cost.gateComparisonBlock(ids));
  },
});
