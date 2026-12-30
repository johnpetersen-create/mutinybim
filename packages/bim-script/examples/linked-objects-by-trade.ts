// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- linked-objects-by-trade
 *
 * Whose work is each object of a linked IFC file?
 *
 * A file rarely says so outright. MutinyBIM reads it from the object's IFC
 * class, its type's class (an older file calls a light only a "flow terminal",
 * and its type a light fixture), its subtype and the systems it is in. An
 * object can be several disciplines' work: a floor is the architect's and the
 * structural engineer's. One the file doesn't tell of is everyone's, so asking
 * for a discipline never hides an object nobody could place.
 *
 * The script counts the linked objects of each discipline, then lists the
 * plumbing ones with what the file said of them. Showcase sheet G-964 shows a
 * small services file read this way. With no linked IFC it says so and stops.
 */
import { defineScript } from "@permitzip/bim-script";

const DISCIPLINE = "plumbing";

export default defineScript({
  kind: "layout",
  reads: { linked: true },
  parameters: {},
  run(ctx) {
    const linked = ctx.model.linkedElements();
    if (linked.length === 0) {
      ctx.report("Linked objects by discipline", "No linked IFC is loaded. Link a file and run it again.");
      return;
    }
    // An object of two disciplines is counted under both; "all" is what the file doesn't tell of.
    const counts: Record<string, number> = {};
    for (const object of linked) for (const id of object.disciplines) counts[id] = (counts[id] ?? 0) + 1;
    ctx.report("Linked objects by discipline", counts);

    ctx.report(`Linked objects for ${DISCIPLINE}`, ctx.model.linkedElements({ discipline: DISCIPLINE }).map((object) => ({
      name: object.name,
      ifcClass: object.ifcClass,
      typeClass: object.typeClass ?? null,
      predefinedType: object.predefinedType ?? null,
      systems: object.systems ?? [],
      disciplines: object.disciplines,
    })));
  },
});
