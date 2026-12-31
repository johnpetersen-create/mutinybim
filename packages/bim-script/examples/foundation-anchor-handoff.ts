/**
 * Pad, anchor & foundation interface handoff on a saved Showcase revision (Showcase sheet G-942, sixth table; #2348).
 * Read-only: nothing is edited, so there is nothing to approve. Reads pads FTG-1A, FTG-2A, and S521-F1 (with its
 * modeled base plate & anchor assembly S521-BP1), emits site coordinates because the Showcase site record names
 * EPSG:2283 and NAVD88, keeps reaction signs intact (including negative uplift), and lists missing geotechnical/source
 * pins instead of inventing soil bearing capacity or anchor ratings. Not a foundation or anchor design check.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    ids: [
      "ftg-1a",
      "ftg-2a",
      "s521-f1",
      "s521-bp1",
      "type-ftg-5x5",
      "underlay-struct-reactions",
      "underlay-geotech-report",
    ],
    levels: true,
    kinds: ["component"],
  },
  parameters: {},
  run(ctx) {
    // Neither source PDF is linked in the Showcase, so both pins read as missing and reactions/geotech stay unverified.
    const reactionsDoc = (locator: string) => ({
      underlayId: "underlay-struct-reactions",
      digest: "sha256:" + "8e4d".repeat(16),
      locator,
    });

    const report = building.foundationHandoff(ctx, {
      pads: ["ftg-1a", "ftg-2a", "s521-f1"],
      anchors: [
        {
          id: "ANCH-F1A",
          padId: "ftg-1a",
          offsets: [
            { x: units.in(-5), y: units.in(-3) },
            { x: units.in(5), y: units.in(-3) },
            { x: units.in(5), y: units.in(3) },
            { x: units.in(-5), y: units.in(3) },
          ],
          source: reactionsDoc("Anchor bolt plan, grid 1-A"),
        },
        {
          id: "ANCH-BP1",
          padId: "s521-f1",
          assemblyId: "s521-bp1",
        },
      ],
      reactions: [
        {
          id: "RX-1A-GRAV",
          padId: "ftg-1a",
          loadCase: "Service D+L",
          signConvention: "positive vertical downward, +X east, +Y north",
          vertical: units.of("force", 42, "kip"),
          shearX: units.of("force", 3.5, "kip"),
          momentY: units.of("moment", -12, "kip.ft"),
          source: reactionsDoc("Column reaction schedule, F1A"),
        },
        {
          id: "RX-2A-UPLIFT",
          padId: "ftg-2a",
          loadCase: "0.6D + 0.6W (uplift)",
          signConvention: "positive vertical downward, negative vertical uplift",
          vertical: units.of("force", -14.5, "kip"),
          shearY: units.of("force", -6.2, "kip"),
          source: reactionsDoc("Column reaction schedule, F2A"),
        },
      ],
      basisInputs: [
        {
          id: "geotech",
          kind: "geotechnical",
          description: "Geotechnical report: allowable soil bearing pressure, frost depth and subgrade preparation",
          source: {
            underlayId: "underlay-geotech-report",
            digest: "sha256:" + "1b7c".repeat(16),
            locator: "Geotech report, section 4.2",
          },
        },
      ],
    });

    ctx.report("Site datum", report.site);
    ctx.report("Foundation pads", report.pads);
    ctx.report("Anchors and reactions", { anchors: report.anchors, reactions: report.reactions });
    ctx.report("Still missing", report.missing);
    ctx.report("Full foundation handoff report", report);
  },
});
