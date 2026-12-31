/**
 * Rooftop equipment & roof interface handoff on a saved Showcase revision (Showcase sheet G-942, fifth table; #2348).
 * Read-only: nothing is edited, so there is nothing to approve. Reads roof-east-flat (plan area minus its 3 ft square
 * opening, 5 slope zones), access and service clearance reservations, and RTU-1's footprint from part geometry,
 * keeping what the model says apart from what a pinned source says and what nobody has supplied yet. Not a load or
 * capacity check.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    ids: [
      "roof-east-flat",
      "rtu-1",
      "underlay-roof-rtu-submittal",
      "underlay-roof-access-plan",
    ],
    levels: true,
    kinds: ["part_type"],
  },
  parameters: {},
  run(ctx) {
    // Neither submittal page is linked in the Showcase, so both pins read as missing and mass/curb remain unverified.
    const submittal = (locator: string) => ({
      underlayId: "underlay-roof-rtu-submittal",
      digest: "sha256:" + "3a9f".repeat(16),
      locator,
    });
    const accessPlan = {
      underlayId: "underlay-roof-access-plan",
      digest: "sha256:" + "6c2b".repeat(16),
      locator: "Roof access plan, east mechanical zone",
    };

    const report = building.roofInterface(ctx, {
      roofId: "roof-east-flat",
      reserve: [
        {
          id: "service-walkway",
          kind: "access",
          label: "Service walkway to RTU-1",
          area: units.of("area", 45, "ft2"),
          source: accessPlan,
        },
        {
          id: "rtu-service-clearance",
          kind: "clearance",
          label: "48 in. front service clearance",
          outline: [
            { x: units.mm(12500), y: units.mm(2500) },
            { x: units.mm(15500), y: units.mm(2500) },
            { x: units.mm(15500), y: units.mm(3700) },
            { x: units.mm(12500), y: units.mm(3700) },
          ],
        },
      ],
      installations: [
        {
          id: "RTU-1",
          label: "East roof packaged DX rooftop unit",
          partId: "rtu-1",
          curb: {
            stated: "14 in. insulated roof curb per submittal",
            openingIndex: 0,
            source: submittal("Submittal RTU-1, curb detail"),
          },
          mass: {
            value: units.of("mass", 1300, "lb"),
            source: submittal("Submittal RTU-1, operating weight table"),
          },
        },
      ],
    });

    ctx.report("Roof summary", report.roof);
    ctx.report("Reservations", report.reservations);
    ctx.report("Installations", report.installations);
    ctx.report("Still missing", report.missing);
    ctx.report("Full roof interface report", report);
  },
});
