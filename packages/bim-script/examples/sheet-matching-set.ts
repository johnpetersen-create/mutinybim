import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    const [house] = documents.titleBlocksInUse(ctx);
    const sheet = documents.sheet(ctx, {
      number: "G-NEXT",
      name: "General notes",
      discipline: "general",
      titleBlock: house?.titleBlock,
      titleBlockRow: house?.titleBlockRow,
    });
    ctx.report("Title block", documents.inspectSheet(ctx, sheet).titleBlock);
    ctx.note({ publicNote: "Starts the next sheet with the title block the rest of the set uses." });
    ctx.label("Add a sheet that matches the set");
  },
});
