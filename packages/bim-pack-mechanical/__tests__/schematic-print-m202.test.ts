// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The Showcase's live HVAC system and chilled water schematics print on M-202:
 * plumbing appliances stay off them, edge labels wrap to their segment without
 * splitting a size, and the sheet prints without label collisions.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel, RISER_TAKEOFF_SYSTEM } from "@permitzip/bim-first-party/seed";
import { diagramNodes, sheetProof } from "@permitzip/bim-kernel";
import { isSchematicCategory, isSchematicLoopKind } from "../src/connections/couplings";
import { findClearVerticalX, fitEdgeLabel } from "../src/diagrams/edge-labels";
import { hvacSystemSchematicGraph } from "../src/diagrams/hvac-system-schematic";
import { hydronicSchematicGraph } from "../src/diagrams/hydronic-schematic";

installFirstPartyAddOns();
const model = createShowcaseDemoModel("showcase-m202");

describe("Showcase system schematics on M-202", () => {
  it("keeps condensate drains, plumbing appliances, and redundant orphan boxes off mechanical schematics", () => {
    expect(isSchematicLoopKind("chilled_water_supply")).toBe(true);
    expect(isSchematicLoopKind("condensate")).toBe(false);
    expect(isSchematicCategory("plumbing_fixture")).toBe(false);
    expect(isSchematicCategory("mechanical_equipment")).toBe(true);

    const view = model.elements["view-diag-hvac-system"];
    if (view?.kind !== "view" || view.props?.diagram?.kind !== "hvac_system_schematic") throw new Error("Expected the M-202 HVAC schematic");
    expect(view.props.diagram.hints?.hidden).toContain(RISER_TAKEOFF_SYSTEM);
    const hvac = hvacSystemSchematicGraph(model.elements, view.props.diagram.hints);
    const hydro = hydronicSchematicGraph(model.elements, {});
    for (const graph of [hvac, hydro]) {
      const names = diagramNodes(graph).map((n) => n.name);
      expect(names).not.toContain("WH-2");
      expect(names).not.toContain("CN-1");
      expect(names).toEqual(expect.arrayContaining(["CH-1", "CH-2", "CRAH-1", "CRAH-2", "CRAH-3", "CRAH-4"]));
      expect(graph.warnings).toEqual([]);
      const edges = graph.edges ?? [];
      expect(edges.some((e) => e.fromNodeId === "dc-ch-2" && e.toNodeId === "dc-crah-3")).toBe(true);
      expect(edges.some((e) => e.kind === "return" && e.toNodeId === "dc-ch-1")).toBe(true);
    }

    // Air branches report each terminal's own CFM rather than the central trunk CFM.
    const airLoads = (hvac.edges ?? []).filter((e) => e.label === "SA" || e.label === "EA" || e.label === "RA").map((e) => e.load);
    expect(airLoads).toEqual(expect.arrayContaining(["150 CFM", "450 CFM", "400 CFM", "700 CFM", "1,000 CFM"]));
  });

  it("wraps edge labels without splitting a size phrase and routes verticals clear of equipment boxes", () => {
    expect(fitEdgeLabel("CHWS · 600 GPM", 60)).toEqual(["CHWS · 600 GPM"]);
    const lines = fitEdgeLabel('CWS Primary CHW 6" Sch 40 · 600 GPM', 28);
    expect(lines.some((l) => l.includes('6" Sch 40'))).toBe(true);
    expect(lines[lines.length - 1]).toBe("600 GPM");
    for (const l of lines) expect(l.length * 2.0).toBeLessThanOrEqual(28);

    const clearX = findClearVerticalX(
      50,
      -50,
      100,
      [{ id: "crah-4", minX: 10, maxX: 74, minY: -20, maxY: 20 }],
      new Set(["ef-1"]),
      1,
      4,
    );
    expect(clearX).toBeGreaterThanOrEqual(78);
  });

  it("prints sheet M-202 with both schematics and zero label collisions or tight pairs", () => {
    const sheet = model.elements["sheet-m202"];
    expect(sheet?.kind).toBe("sheet");
    const proof = sheetProof(model, "sheet-m202", { projectName: "MutinyBIM Showcase" });
    expect(proof.views.map((v) => v.viewId).sort()).toEqual(["view-diag-chw-hydronic", "view-diag-hvac-system"]);
    expect(proof.findings.filter((f) => f.kind === "collision" || f.kind === "tight")).toEqual([]);
  });
});
