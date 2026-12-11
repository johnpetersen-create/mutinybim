import { defineScript } from "@permitzip/bim-script";

// Run on a model that pins an add-on with a Showcase read. Adjust the level
// and declared reads if the add-on needs other records to plan its sheet.
// To add the Showcase and see what the checks find on it (an add-on's own
// rules included), run the opt-in example "showcase-check".
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["service_catalog"] },
  parameters: {},
  run(ctx) {
    for (const { id } of ctx.reads()) {
      if (!id.endsWith(".showcase_commands")) continue;
      const { commands } = ctx.read<{ commands: { type: string }[] }>(id, { levelId: "L1" });
      ctx.report("Proposed Showcase edits", { read: id, commands: commands.map(command => command.type) });
    }
  },
});
