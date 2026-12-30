/**
 * A utility service boundary for a handoff to an electrical engineer (Showcase sheet G-942, third table). Read-only:
 * nothing is edited, so there is nothing to approve. The service point is a part and its electrical connector in the
 * model. What each side provides is kept as stated. The project's estimate and the utility's charge stay two separate
 * amounts with their own pins: never converted or added. Not a service size, an availability answer or a cost.
 */
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["mdp", "underlay-g942-utility-letter", "underlay-g942-service-estimate"], levels: true },
  parameters: {},
  run(ctx) {
    // Neither page is linked in the Showcase, so both pins read as missing and the estimate isn't evidenced.
    const letter = (locator: string) => ({ underlayId: "underlay-g942-utility-letter", digest: "sha256:" + "5e81".repeat(16), locator });
    const report = electrical.utilityBoundary(ctx, {
      servicePoint: {
        identifier: "Main service at switchboard MDP",
        endpoint: { partId: "mdp", connectorId: "feeder" },
        utilitySide: "Pad transformer and service conductors up to the MDP line terminals",
        customerSide: "MDP from its line terminals, and everything downstream",
        source: letter("Service letter, point of delivery"),
      },
      // The service lands on MDP's own line terminals, so no feeder is needed between the two.
      receiving: { partId: "mdp", connectorId: "feeder" },
      estimate: {
        reference: "Service estimate EST-04",
        amount: { minor: 1_850_000, currency: "USD" },
        source: { underlayId: "underlay-g942-service-estimate", digest: "sha256:" + "c07a".repeat(16), locator: "Estimate EST-04, service line" },
      },
      requiredInputs: [
        { id: "fault-current", description: "Available fault current at the service point, from the utility" },
        { id: "metering", description: "Meter location and type" },
        { id: "letter", description: "Signed service letter", source: letter("Service letter, signature block") },
      ],
    });
    ctx.report("Service point", { ...report.servicePoint, receiving: report.receiving, sameEquipment: report.sameEquipment });
    ctx.report("Estimate and utility charge, kept apart", { estimate: report.estimate, utilityCharge: report.utilityCharge });
    ctx.report("Still missing", report.missing);
    ctx.report("Full utility boundary report", report);
  },
});
