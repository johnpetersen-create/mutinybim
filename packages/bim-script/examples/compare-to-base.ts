/**
 * Two layouts were branched from the same saved design. What did each change,
 * and does either touch the receiving route? Save the base on Main, make each
 * option a branch from that saved revision, save each option, and put their
 * saved ids and revisions below. The host reads every branch as you: a branch
 * you can't read, one made from another revision, or one saved again since
 * the pin is reported, never compared anyway. Showcase G-978 shows the same
 * comparison on two options worked on the model as it stands.
 */
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    compareToBase: {
      base: { lineageId: "main", versionId: "design-base", revision: 14 },
      options: [
        { id: "west", saved: { lineageId: "west-layout", versionId: "west-review", revision: 20 } },
        { id: "east", saved: { lineageId: "east-layout", versionId: "east-review", revision: 22 } },
      ],
      elementIds: ["room-11", "wall-7", "door-3", "equipment-2"],
      interfaces: [
        { id: "route", label: "Receiving route", elementIds: ["room-11", "wall-7", "door-3"] },
        { id: "riser", label: "Shared riser", elementIds: ["equipment-2"] },
      ],
    },
  },
  parameters: {},
  run(ctx) {
    const review = branches.compareToBase(ctx, {
      options: [
        {
          id: "west", title: "West service layout",
          requirements: [{ id: "R-1", statement: "Keep the receiving route clear", reference: "Design brief, note 4" }],
          openAssumptions: [{ id: "A-1", statement: "Door and equipment clearances need review" }],
          reviewRoles: [{ id: "arch", role: "Architecture reviewer", forInterfaceIds: ["route"] }],
        },
        { id: "east", title: "East service layout", reviewRoles: [{ id: "mech", role: "Mechanical reviewer", forInterfaceIds: ["riser"] }] },
      ],
    });
    if (review.state !== "compared") {
      ctx.report("Options not compared", { reason: review.reason, ...(review.problem ? { problem: review.problem } : {}) });
      return;
    }
    ctx.report("Options against the saved base", {
      base: review.base,
      options: review.options.map((o) => o.state === "compared"
        ? { id: o.id, title: o.title, added: o.added, removed: o.removed, changed: o.changed, unresolved: o.unresolved,
            touches: o.interfaces.filter((g) => g.state !== "unchanged").map((g) => `${g.label}: ${g.state}`), reviewRoles: o.reviewRoles }
        : { id: o.id, title: o.title, notCompared: o.reason }),
    });
  },
});
