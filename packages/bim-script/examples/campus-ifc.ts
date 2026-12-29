/**
 * IFC of chosen pieces (Showcase G-926). Each sample gets one file with only its chosen pieces, their storey and the
 * site, and nothing else from the model: one slab and one run segment from each campus building, and a studio fit-out
 * of a wall with the window cut in it, a worktable and a duct elbow. By default the script only checks that every
 * sample is in the model; set write_files to export the three IFC files.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["slab", "run_segment", "wall", "opening", "part", "run_fitting"] },
  parameters: { write_files: { type: "boolean", label: "Export the IFC samples", default: false } },
  run(ctx, { write_files }) {
    const samples = [
      { name: "studio", elements: ["slab-l1-main", "sa-main-s3"] },
      { name: "data-hall", elements: ["slab-dh-l1", "show-hall-tray-s1"] },
      // A window goes with the wall it is cut in: the wall alone is refused, so it is never written uncut.
      { name: "studio-fit-out", elements: ["w-l1-w", "win-101", "tbl-studio-1", "sa-main-f2"] },
    ];
    const kinds = ["slab", "run_segment", "wall", "opening", "part", "run_fitting"] as const;
    const present = new Set<string>(kinds.flatMap((kind) => ctx.model.ofKind(kind).map((el) => el.id)));
    for (const { name, elements } of samples) {
      const missing = elements.filter((id) => !present.has(id));
      ctx.report(name, { elements, ready: missing.length === 0 });
      if (write_files) {
        if (missing.length > 0) throw new Error(`Open the Showcase to export the ${name} sample: ${missing.join(", ")} not in this model.`);
        documents.exportModel(ctx, { format: "ifc", scope: { elements }, fileName: `${name}-sample.ifc` });
      }
    }
  },
});
