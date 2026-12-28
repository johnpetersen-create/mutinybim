/**
 * G-975 compares two independent options. This tender instead allows the heat
 * pump only after triple glazing. Save Main, the glazing copy made from it,
 * and the heat pump copy made from that copy. Replace the example pins below
 * with their saved ids and revisions. Missing copies cannot verify a choice.
 */
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    orderedVariants: {
      base: { lineageId: "main", versionId: "base", revision: 20 },
      order: [
        { id: "triple-glazing", saved: { lineageId: "glazing", versionId: "glazing-save", revision: 21 } },
        { id: "heat-pump-b", saved: { lineageId: "both", versionId: "both-save", revision: 22 } },
      ],
      selected: ["triple-glazing", "heat-pump-b"],
    },
  },
  parameters: {},
  run(ctx) {
    ctx.report("Saved option order", branches.orderedVariants(ctx));
  },
});
