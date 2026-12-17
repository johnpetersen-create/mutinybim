// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for #353 Air Schematic critical-path highlight, total required ESP (in. w.g.),
 * and combustion-vent filtering.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel, RISER_TAKEOFF_SYSTEM } from "@permitzip/bim-first-party/seed";
import { airSchematicGraph, layoutAirSchematic } from "../src/diagrams/air-schematic";

describe("Air Schematic critical path, required ESP & combustion-vent filtering (#353)", () => {
  beforeAll(() => {
    installFirstPartyAddOns();
  });

  it("filters WH-2 combustion-air/flue vents out of HVAC Air Schematic and computes RTU-1 & EF-1 ESP", () => {
    const model = createShowcaseDemoModel("showcase-air-353");
    // As the M-201 view reads it: the M-203 riser demo (no fan of its own) is hidden there.
    const graph = airSchematicGraph(model.elements, { highlightCriticalPath: true, hidden: [RISER_TAKEOFF_SYSTEM] });

    // No orphan "! NO UNIT" warnings from WH-2 combustion intake / flue vents
    expect(graph.warnings.filter((w) => w.short === "NO UNIT")).toEqual([]);
    // Only true HVAC air-handling units (RTU-1 and EF-1) appear as schematic roots
    expect(graph.roots.map((r) => r.name).sort()).toEqual(["EF-1", "RTU-1"]);

    // RTU-1 and EF-1 unit summaries carry live required ESP (in. w.g.)
    const rtu = graph.roots.find((r) => r.name === "RTU-1");
    expect(rtu?.lines.some((l) => /ESP \d+\.\d{2}/.test(l.text))).toBe(true);

    // Highlighting critical path marks heavy runs, double-bordered critical terminals, and CRIT ΔP labels
    const layout = layoutAirSchematic(graph.roots, { elements: model.elements, highlightCriticalPath: true });
    expect(layout.items.some((it) => it.shape === "line" && it.weight === "heavy")).toBe(true);
    expect(layout.items.some((it) => it.shape === "polyline" && it.nodeId.endsWith(":crit-ring") && it.weight === "heavy")).toBe(true);
    expect(layout.items.some((it) => it.shape === "text" && it.lines.some((l) => l.text.includes("CRIT · ΔP")))).toBe(true);
  });
});
