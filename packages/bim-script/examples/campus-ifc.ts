/**
 * IFC of chosen pieces (Showcase G-926). Each campus building gets one file with one slab and one run segment, their
 * storey and the site, and nothing else from the model. By default the script only checks that both samples are in
 * the model; set write_files to export the two IFC files.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["slab", "run_segment"] },
  parameters: { write_files: { type: "boolean", label: "Export both IFC samples", default: false } },
  run(ctx, { write_files }) {
    const samples = [
      { name: "studio", elements: ["slab-l1-main", "sa-main-s3"] },
      { name: "data-hall", elements: ["slab-dh-l1", "show-hall-tray-s1"] },
    ];
    for (const { name, elements } of samples) {
      const [slab, segment] = elements;
      const ready = ctx.model.ofKind("slab").some((el) => el.id === slab)
        && ctx.model.ofKind("run_segment").some((el) => el.id === segment);
      ctx.report(name, { elements, ready });
      if (write_files) {
        if (!ready) throw new Error(`Open the Showcase to export the ${name} sample: ${elements.join(" and ")} are not in this model.`);
        documents.exportModel(ctx, { format: "ifc", scope: { elements }, fileName: `${name}-sample.ifc` });
      }
    }
  },
});
