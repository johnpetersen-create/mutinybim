// SPDX-License-Identifier: Apache-2.0
/**
 * Independent sheet numbering scopes for separate drawing packages in one model.
 *
 * Two packages ("Sample East" and "Sample West") each create their own X1 and X2
 * sheets without globally renumbering either package. Display groups remain
 * independent, explicit sheet IDs resolve cleanly for viewports, callouts and
 * schedules, and per-sheet exports keep distinct filenames.
 *
 * Run it: `npm run example -- scoped-sheet-packages`
 */
import { defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: create two independently numbered drawing packages sharing X1 and X2." },
  run(ctx) {
    const created: { readonly scope: string; readonly x1: string; readonly x2: string }[] = [];
    for (const pkg of ["Sample East", "Sample West"]) {
      const x1 = documents.sheet(ctx, {
        number: "X1",
        name: `${pkg} Overview`,
        group: pkg,
        numberingScope: pkg,
        discipline: "general",
      });
      const x2 = documents.sheet(ctx, {
        number: "X2",
        name: `${pkg} Details`,
        group: pkg,
        numberingScope: pkg,
        discipline: "general",
      });
      created.push({ scope: pkg, x1, x2 });
    }
    const east = created[0]!;
    const west = created[1]!;
    const eastDetail = documents.detailView(ctx, { name: "Sample East Detail", scale: 12 });
    const westDetail = documents.detailView(ctx, { name: "Sample West Detail", scale: 12 });
    documents.place(ctx, east.x1, eastDetail, { x: units.in(12), y: units.in(12) });
    documents.place(ctx, west.x1, westDetail, { x: units.in(12), y: units.in(12) });

    ctx.label("Create Sample East and Sample West scoped sheet packages");
    ctx.report("Scoped packages", {
      east: documents.sheets(ctx, { order: "number", numberingScope: "Sample East" }).map((s) => ({ id: s.id, number: s.number, scope: s.numberingScope })),
      west: documents.sheets(ctx, { order: "number", numberingScope: "Sample West" }).map((s) => ({ id: s.id, number: s.number, scope: s.numberingScope })),
    });
  },
});
