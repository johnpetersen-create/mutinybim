/**
 * Edit the shared F225 type on Showcase E-101. The feeder count comes from
 * the links. An explicit set of conductors on an individual link stays put.
 * Run with: npm run example -- feeder-schedule --showcase
 */
import { defineScript, routes } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["service_catalog", "service_link"] },
  parameters: {},
  run(ctx) {
    const mark = "F225";
    const matches = (value: unknown) => typeof value === "string" && routes.catalogKey(value) === mark;
    const entry = ctx.model.ofKind("service_catalog").map((record) => record.entry).find((value) =>
      value && typeof value === "object" && "type" in value && value.type === "feeder_type" && "mark" in value && matches(value.mark)
    );
    const feeders = ctx.model.ofKind("service_link").filter((link) => {
      if (link.role !== "feeder") return false;
      const data = routes.serviceDesign(ctx, link.id, "electrical");
      return data && typeof data === "object" && "feederType" in data && matches(data.feederType);
    });
    ctx.report("Feeders using " + mark, feeders.map((link) => link.id));
    if (!entry || typeof entry !== "object" || !feeders.some((link) => link.id === "fdr-hp1") || !feeders.some((link) => link.id === "fdr-lp1")) {
      ctx.report("No edits", "Open Showcase to edit F225 on the HP-1 and LP-1 feeders.");
      return;
    }
    // Read the recorded role. An absent role on a legacy set stays absent.
    const wires = "conductors" in entry ? entry.conductors : undefined;
    const role = wires && typeof wires === "object" && "groundRole" in wires ? wires.groundRole : undefined;
    ctx.report("F225 ground role", role === "egc" ? "EGC" : role === "ssbj" ? "SSBJ" : "Unspecified");
    ctx.label("Update the F225 feeder remarks");
    // Change only the description. Keep the conductor set, both raceways and the sizing basis.
    ctx.note({ publicNote: "Update the remarks on the shared Showcase feeder type." });
    ctx.edit({ type: "save_catalog_entry", entry: { ...entry, type: "feeder_type", description: "Panel feeders to HP-1 and LP-1" } });
  },
});
