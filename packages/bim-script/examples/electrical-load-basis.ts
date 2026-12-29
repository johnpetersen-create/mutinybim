/**
 * An electrical load basis for a handoff to an electrical engineer (Showcase sheet G-942, second table). Read-only:
 * nothing is edited, so there is nothing to approve. Each row keeps apart what the part says in the model, what a
 * pinned source declares and what is still missing. The subtotals say how many rows fed them. Not a demand or a
 * service size.
 */
import { defineScript, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["rec-110", "underlay-g942-consumer-schedule"] },
  parameters: {},
  run(ctx) {
    // The pump's schedule page isn't linked in the Showcase, so its pin reads as missing and its values aren't counted.
    const schedule = { underlayId: "underlay-g942-consumer-schedule", digest: "sha256:" + "7d3a".repeat(16), locator: "Consumer schedule, row P-01" };
    const report = electrical.loadBasis(ctx, { consumers: [
      { id: "R-04", label: "Wall receptacle, Level 1 east wall", native: { partId: "rec-110", connectorId: "power" } },
      { id: "P-01", label: "Booster pump (schedule only)", declared: { source: schedule, facts: {
        connectedW: units.of("power_real", 2, "kW"), connectedVa: units.of("power_apparent", 2.5, "kVA"), frequency: units.of("frequency", 60, "Hz"),
        coincidence: units.of("ratio", 0.8, "1"), inrush: units.of("current", 18, "A"), phase: "three_phase",
      } } },
      { id: "FUT-1", label: "Future process line", exclusion: "Outside this handoff; a later phase" },
    ] });
    ctx.report("Load basis by consumer", report.rows.map((r) => ({ id: r.id, state: r.state, counted: r.counted, missing: r.missing })));
    ctx.report("Connected subtotals", report.connectedSubtotals);
    ctx.report("Full load basis report", report);
  },
});
