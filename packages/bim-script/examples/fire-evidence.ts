/**
 * Fire evidence for a handoff to a fire engineer (Showcase sheet G-942). Read-only: nothing is edited, so there is
 * nothing to approve. Each row keeps apart what the model says, what a pinned source says and what is still missing.
 */
import { checks, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    ids: ["w-l2-para-e", "type-wall-concrete", "roof-east-flat", "type-roof-flat-concrete", "slab-l2-main", "type-slab-oak",
      "underlay-g942-fire-basis", "underlay-g942-fire-basis-rev-b"],
  },
  parameters: {},
  run(ctx) {
    // The linked page's saved digest. A pin is checked against it; the file itself is not opened.
    const page = "underlay-g942-fire-basis", digest = "sha256:" + "4f1c".repeat(16);
    const hour = { kind: "resistance" as const, duration: units.of("time", 60, "min"), criteria: "Example standard fire test" };
    const report = checks.assemblyFireEvidence(ctx, { rows: [
      { id: "W-1", role: "wall", participants: ["w-l2-para-e"],
        requirement: { fire: hour, basis: { underlayId: page, digest, locator: "Fire basis, row W-1" } },
        declaration: { fire: hour, assemblyReference: "Listed design EX-W60" },
        // This listing pin names an earlier issue of the page, so it reads as stale.
        evidence: [{ source: { underlayId: page, digest: "sha256:" + "9b2e".repeat(16), locator: "Listing EX-W60" },
          coverage: "assembly", assemblyReference: "Listed design EX-W60", performanceKind: "resistance" }] },
      { id: "W-R1", role: "assembly_join", participants: ["w-l2-para-e", "roof-east-flat"],
        requirement: { fire: hour, basis: { underlayId: page, digest, locator: "Fire basis, row W-R1" } } },
      { id: "F-2", role: "floor", participants: ["slab-l2-main"],
        requirement: { fire: hour, basis: { underlayId: "underlay-g942-fire-basis-rev-b", digest, locator: "Fire basis rev B, row F-2" } } },
    ] });
    ctx.report("Fire evidence by assembly", report.rows.map((r) => ({ id: r.id, state: r.state, missing: r.missing })));
    ctx.report("Full fire evidence report", report);
  },
});
