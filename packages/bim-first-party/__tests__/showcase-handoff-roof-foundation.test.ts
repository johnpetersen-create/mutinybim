/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-942 (#2348): verifies all engineering handoff tables (fire evidence, electrical load basis,
 * utility service boundary, transformer candidates, roof equipment interface, and foundation / pad anchor handoff),
 * live parity against `roofInterfaceReport` and `foundationHandoffReport`, and clean sheet geometry with zero
 * overlaps, zero overhangs, and zero print-proof findings.
 */
import { roofInterfaceReport } from "@permitzip/bim-pack-architecture";
import { foundationHandoffReport } from "@permitzip/bim-pack-structural";
import {
  buildSheetSceneFor,
  sceneToSvg,
  sheetProof,
  sheetViewportOverhangs,
  sheetViewportOverlaps,
  sheetViewports,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import {
  FIRE_EVIDENCE_SHEET,
  FIRE_EVIDENCE_TABLE,
  FOUNDATION_GEOTECH_PAGE,
  FOUNDATION_HANDOFF_INPUT,
  FOUNDATION_HANDOFF_TABLE,
  FOUNDATION_REACTIONS_PAGE,
  LOAD_BASIS_TABLE,
  ROOF_INTERFACE_ACCESS_PLAN,
  ROOF_INTERFACE_INPUT,
  ROOF_INTERFACE_SUBMITTAL,
  ROOF_INTERFACE_TABLE,
  TRANSFORMER_CANDIDATES_TABLE,
  UTILITY_BOUNDARY_TABLE,
  foundationHandoffTableRows,
  roofInterfaceTableRows,
  showcaseInUnits,
} from "../src/seed";
import { blocksOver, withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

describe("Showcase sheet G-942 roof interface & foundation handoff tables (#2348)", () => {
  it("places all six handoff tables on G-942 with zero overlaps, overhangs, or print-proof findings", () => {
    const model = showcase();
    const sheet = model.elements[FIRE_EVIDENCE_SHEET];
    if (sheet?.kind !== "sheet") throw new Error("G-942 sheet missing");
    const viewports = sheetViewports(model, sheet);
    const viewIds = new Set<string>(viewports.map((vp) => vp.view.id));

    for (const tableId of [
      FIRE_EVIDENCE_TABLE,
      LOAD_BASIS_TABLE,
      UTILITY_BOUNDARY_TABLE,
      TRANSFORMER_CANDIDATES_TABLE,
      ROOF_INTERFACE_TABLE,
      FOUNDATION_HANDOFF_TABLE,
    ]) {
      expect(model.elements[tableId]?.kind).toBe("view");
      expect(viewIds.has(tableId)).toBe(true);
    }

    expect(sheetViewportOverlaps(model, FIRE_EVIDENCE_SHEET)).toEqual([]);
    expect(sheetViewportOverhangs(model, FIRE_EVIDENCE_SHEET)).toEqual([]);
    expect(blocksOver(model, FIRE_EVIDENCE_SHEET)).toEqual([]);
    expect(sheetProof(model, FIRE_EVIDENCE_SHEET, { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);

    // Metric copy must emit zero generated unit leaks and zero geometry/overlap findings.
    const metric = showcaseInUnits(model, "metric");
    const metricProof = sheetProof(metric, FIRE_EVIDENCE_SHEET, { projectName: "MutinyBIM Showcase" });
    expect(metricProof.findings.filter((f) => f.kind !== "unit_leak" || f.source === "generated")).toEqual([]);
  });

  it("seeds the roof equipment interface table live from roofInterfaceReport", () => {
    const model = showcase();
    // Neither submittal/access page is linked in Showcase, so pins stay missing.
    expect(model.elements[ROOF_INTERFACE_SUBMITTAL]).toBeUndefined();
    expect(model.elements[ROOF_INTERFACE_ACCESS_PLAN]).toBeUndefined();

    const report = roofInterfaceReport(model, ROOF_INTERFACE_INPUT);
    expect(report.state).toBe("unverified");
    expect(report.roof.state).toBe("read");
    expect(report.roof.id).toBe("roof-east-flat");
    expect(report.roof.slopeZonesCount).toBe(5);
    expect(report.roof.openingCount).toBe(1);
    expect(report.installations).toHaveLength(1);
    expect(report.installations[0]).toMatchObject({
      id: "RTU-1",
      state: "unverified",
      modeled: { partId: "rtu-1", state: "read", onRoofPlan: "inside" },
      supplied: {
        curb: { openingIndex: 0, openingMatchesModel: true, evidenced: false, source: { status: "missing" } },
        mass: { evidenced: false, source: { status: "missing" } },
      },
    });

    const table = model.elements[ROOF_INTERFACE_TABLE];
    if (table?.kind !== "view") throw new Error("G-942 missing roof interface table");
    const rows = (table.props as { scheduleV2?: { source?: { rows?: unknown } } } | undefined)?.scheduleV2?.source?.rows;
    expect(rows).toEqual(roofInterfaceTableRows(report));

    const svg = sceneToSvg(buildSheetSceneFor(model, FIRE_EVIDENCE_SHEET, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("ROOF EQUIPMENT INTERFACE");
    expect(svg).toContain("ROOF-EAST-FLAT");
    expect(svg).toContain("RTU-1");
  });

  it("seeds the foundation / pad anchor handoff table live from foundationHandoffReport", () => {
    const model = showcase();
    // Neither structural reactions nor geotech PDF is linked in Showcase.
    expect(model.elements[FOUNDATION_REACTIONS_PAGE]).toBeUndefined();
    expect(model.elements[FOUNDATION_GEOTECH_PAGE]).toBeUndefined();

    const report = foundationHandoffReport(model, FOUNDATION_HANDOFF_INPUT);
    expect(report.state).toBe("unverified");
    expect(report.site).toMatchObject({ state: "defined", crsCode: "EPSG:2283", verticalDatum: "NAVD88", coordinatesIncluded: true });
    expect(report.pads.map((p) => [p.id, p.state, p.mark])).toEqual([
      ["ftg-1a", "read", "F1A"],
      ["ftg-2a", "read", "F2A"],
      ["s521-f1", "read", "AF-1"],
    ]);
    expect(report.pads[2]?.modeledAnchorAssemblies.map((a) => [a.id, a.mark, a.rodCount])).toEqual([["s521-bp1", "BP1", 4]]);
    expect(report.reactions.map((r) => [r.id, (r.values.vertical?.value ?? 0) < 0, r.evidenced])).toEqual([
      ["RX-1A-GRAV", false, false],
      ["RX-2A-UPLIFT", true, false],
    ]);

    const table = model.elements[FOUNDATION_HANDOFF_TABLE];
    if (table?.kind !== "view") throw new Error("G-942 missing foundation handoff table");
    const rows = (table.props as { scheduleV2?: { source?: { rows?: unknown } } } | undefined)?.scheduleV2?.source?.rows;
    expect(rows).toEqual(foundationHandoffTableRows(report));

    const svg = sceneToSvg(buildSheetSceneFor(model, FIRE_EVIDENCE_SHEET, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("FOUNDATION / PAD ANCHOR HANDOFF");
    expect(svg).toContain("EPSG:2283");
    expect(svg).toContain("BP1");
    expect(svg).toContain("RX-2A-UPLIFT");
  });
});
