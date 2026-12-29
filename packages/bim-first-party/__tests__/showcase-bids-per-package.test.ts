/**
 * @jest-environment node
 *
 * Sheet G-971 (#2284, second slice): two made-up HVAC bids leveled within the
 * HVAC bid package of G-990. Against all of Building B's work, every other
 * trade's code reads as a gap in an HVAC bid; within BP-23 only the package's
 * elements are priced and checked, so the one gap left is bid B's part line
 * on 23 64 26. The table prints no amounts.
 */
import { buildSheetSceneFor, sceneToSvg, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { BID_PACKAGES_LEFT_OUT, showcaseBidPackages } from "../src/seed/showcase-bid-packages";
import { BIDS_PER_PACKAGE_SHEET, BIDS_PER_PACKAGE_TABLE, showcaseBidsPerPackage } from "../src/seed/showcase-bids-per-package";

const model = createShowcaseDemoModel();
const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, BIDS_PER_PACKAGE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/&quot;/g, "\"");

describe("Showcase G-971: bids leveled within one bid package", () => {
  it("prices and checks only BP-23's elements, so the only gap left is bid B's part line", () => {
    const { whole, within } = withModelStatePacks(model, () => showcaseBidsPerPackage(model));
    const hvac = withModelStatePacks(model, () => showcaseBidPackages(model)).packages.find((p) => p.id === "BP-23");
    expect(within.scope?.elementIds).toEqual(hvac?.elementIds);
    expect(within.scope?.elementIds).not.toContain(BID_PACKAGES_LEFT_OUT);
    expect(within.scopeGaps.map((g) => [g.system, g.code, g.missingInSources, g.partialInSources])).toEqual([["firm:csi_2018", "23 64 26", [], ["hvac-b"]]]);
    // Against all the work, the other trades read as gaps in both HVAC bids.
    const others = whole.scopeGaps.filter((g) => !g.code.startsWith("23"));
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((g) => g.missingInSources.join() === "hvac-a,hvac-b")).toBe(true);
    // Every line within the package is an HVAC code.
    expect(within.lines.length).toBeGreaterThan(0);
    expect(within.lines.every((l) => l.code.startsWith("23"))).toBe(true);
  });

  it("puts the sheet in the set and prints the table, with no amounts", () => {
    expect(model.elements[BIDS_PER_PACKAGE_SHEET]).toMatchObject({ kind: "sheet", number: "G-971" });
    const item = model.elements[BIDS_PER_PACKAGE_TABLE];
    expect(item?.kind).toBe("drawing_item");
    const svg = page(model);
    expect(svg).toContain("HVAC BIDS WITHIN BP-23");
    expect(svg).toContain("23 64 26");
    expect(svg).toContain("IN PART");
    expect(svg).not.toMatch(/\$|USD/);
  });
});
