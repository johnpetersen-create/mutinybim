/**
 * People by name: somebody stands at a counter and somebody walks past it.
 *
 * A host offers people by name. A script names the ones it wants in
 * `reads.partTypes` and places each like any part. The person's file is read
 * only then, and stays with the model. Where the files aren't there yet, this
 * script stands a plain post in each person's place and says so.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- people-by-name`.
 */
import { defineScript, units, parts, building, equipment } from "@permitzip/bim-script";

const ft = units.ft;

export default defineScript({
  kind: "layout",
  // A pattern offers whoever is there. Name one exactly, "people.office-man", and the run stops with the reason when they can't be had.
  reads: { partTypes: ["people.*"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Lobby", elevation: ft(0) });
    ctx.edit({ type: "save_part_types", label: "Counter", types: [{ typeId: "example.counter", definition: parts.part("Counter", { type: "8 ft", category: "generic" }).box({ length: ft(8), width: ft(2), height: units.in(42) }).build() }] });
    equipment.place(ctx, { level, type: "example.counter", at: { x: ft(10), y: ft(10) } });

    const missing: string[] = [];
    for (const [type, x, y, rotationDeg] of [["people.office-man", 10, 7, 90], ["people.casual-woman", 16, 6, 180]] as const) {
      let person: string = type;
      if (!ctx.model.libraryPart(type)) {
        missing.push(type);
        person = `example.stand-in.${type}`;
        ctx.edit({ type: "save_part_types", label: "Stand-in", types: [{ typeId: person, definition: parts.part("Stand-in", { type, category: "generic" }).box({ length: ft(1), width: ft(1.5), height: ft(5.75) }).build() }] });
      }
      equipment.place(ctx, { level, type: person, at: { x: ft(x), y: ft(y) }, rotationDeg });
    }
    ctx.label(missing.length > 0 ? `This server doesn't have the files of ${missing.join(" and ")} yet, so a post stands in for each.` : "Two people in the lobby.");
  },
});
