/**
 * @jest-environment node
 *
 * Showcase sheet E-155 (#2285, third step): Building B busway and cable tray
 * in the bill of materials, by length. The products are stored on the run
 * systems: both 2N busways are the same product with a 28-week lead time,
 * over the 12-week threshold E-153 uses; the Data Hall 01 tray is under it;
 * the Data Hall 02 tray has no product yet. The sheet prints the live
 * schedule, and its lengths follow the runs.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { billOfMaterials, buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { BILL_OF_MATERIALS_LONG_LEAD_WEEKS } from "../src/seed/showcase-bill-of-materials";
import { RUN_BILL_OF_MATERIALS_KINDS, RUN_BILL_OF_MATERIALS_SHEET, RUN_BILL_OF_MATERIALS_VIEW } from "../src/seed/showcase-run-bill-of-materials";

describe("Showcase E-155: busway and cable tray by length", () => {
  const m = createShowcaseDemoModel();
  const bill = billOfMaterials(m.elements, { longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS, runs: { systemKinds: RUN_BILL_OF_MATERIALS_KINDS } });

  it("reads each busway and tray system with its length, product and long-lead flag", () => {
    const bySystem = new Map(bill.runs.map((r) => [r.systemId, r]));
    for (const id of ["show-hall-busway", "show-hall-busway-b"]) {
      expect(bySystem.get(id)).toMatchObject({ product: "Demo Busway Co DB-4000 Cu", cutSheet: "cut-sheet:SUB-26-01-busway-4000A", leadTime: { weeks: 28 }, longLead: true });
      expect(bySystem.get(id)!.quantity).toBeGreaterThan(10);
    }
    expect(bySystem.get("show-hall-tray")).toMatchObject({ product: "Demo Tray Co WB-18x4", leadTime: { weeks: 6 }, longLead: false });
    expect(bySystem.get("show-hall-tray-dh2")).toMatchObject({ selected: false, product: "Generic, not selected", leadTime: null, longLead: false });
    // The busway submittal on the data hall (SUB-26-01) covers busway A.
    expect(bySystem.get("show-hall-busway")!.submittals.map((s) => s.title)).toEqual([expect.stringContaining("SUB-26-01")]);
    expect(bill.problems.filter((p) => bySystem.has(p.typeId))).toEqual([]);
  });

  it("E-155 prints the live schedule with the lengths the read gives", () => {
    expect(m.elements[RUN_BILL_OF_MATERIALS_SHEET]).toMatchObject({ kind: "sheet", number: "E-155" });
    expect(m.elements[RUN_BILL_OF_MATERIALS_VIEW]).toMatchObject({ kind: "view", viewType: "schedule" });
    const scene = buildSheetSceneFor(m, RUN_BILL_OF_MATERIALS_SHEET, { projectName: "Showcase" });
    const words = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
    expect(words).toContain("Demo Busway Co");
    expect(words).toContain("LONG LEAD");
    expect(words).toContain("Generic, not selected");
    expect(words).toContain("Synthetic quote SQ-2285-04 (demo)");
    for (const r of bill.runs) expect(words).toContain(r.systemName);
    expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("BUILDING B — BUSWAY AND CABLE TRAY BY LENGTH");
  });
});
