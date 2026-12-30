// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- imported-object-disciplines --showcase
 *
 * Whose plans draw an imported object in ink?
 *
 * An IFC object that fits no category comes in as a generic model, stored under
 * the discipline "general". A view drawn for one discipline still shows it as
 * that discipline's own work when its IFC class belongs there. Showcase sheet
 * G-921 has four such objects: two planters and a boulder their file calls only
 * "an object", which every discipline draws in ink, and a roof plate, an IFC
 * slab, which is the architect's and the structural engineer's.
 *
 * The script draws the four on a plan for each of three disciplines and reads
 * `documents.planVisibility`: `discipline` is what is stored and never changes,
 * `drawnFor` lists whose plans draw the object in ink, `tone` is how this plan
 * prints it. Each plan marks only its own discipline's parts (`partMarkFilter`):
 * the roof plate has its mark on the architect's and the engineer's plans, and
 * the three nobody identified have none. On an empty model the objects aren't there, so it says so and stops.
 */
import { defineScript, documents } from "@permitzip/bim-script";

const OBJECTS = ["imp.showcase-mesh.3mEsH0PlanterA00000001", "imp.showcase-mesh.3mEsH0PlanterB00000002", "imp.showcase-mesh.3mEsH0Boulder000000003", "imp.showcase-mesh.3mEsH0RoofPlate0000004"];

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["imp.showcase-mesh.3mEsH0PlanterA00000001", "imp.showcase-mesh.3mEsH0PlanterB00000002", "imp.showcase-mesh.3mEsH0Boulder000000003", "imp.showcase-mesh.3mEsH0RoofPlate0000004"] },
  parameters: {},
  run(ctx) {
    const objects = OBJECTS.flatMap((id) => ctx.model.find(id) ?? []);
    if (objects.length === 0) {
      ctx.report("No imported objects", "This model has none of the objects on G-921. Run with --showcase.");
      return;
    }
    const reports = ["architecture", "structure", "plumbing"].map((discipline) => {
      const plan = documents.planView(ctx, { level: "Level 1", name: `Imported objects - ${discipline}`, discipline, scale: 100, partMarkFilter: { disciplines: [discipline] } });
      return { discipline, elements: documents.planVisibility(ctx, plan).elements };
    });
    for (const { id } of objects) {
      const seen = reports.map(({ discipline, elements }) => ({ discipline, found: elements.find((e) => e.id === id) }));
      const first = seen[0]?.found;
      ctx.report(first?.mark ?? id, {
        storedUnder: first?.discipline,
        drawnFor: first?.drawnFor,
        tones: Object.fromEntries(seen.map(({ discipline, found }) => [discipline, found?.tone ?? "not drawn"])),
      });
    }
    ctx.label("Whose plans draw the imported objects in ink");
    ctx.note({ publicNote: "Adds an architectural, a structural and a plumbing plan of Level 1 to compare how each draws the imported objects." });
  },
});
