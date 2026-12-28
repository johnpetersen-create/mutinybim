// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { necEdition, PERMITZIP_DESIGN_CRITERIA } from "@permitzip/bim-calc";
import { disconnectStarter, electricalDiagramGraph, panelSchedule, proposeFeederType } from "@permitzip/bim-pack-electrical";
import { ELECTRICAL_SCRIPT_READS } from "../src/script-reads";
import { Building, distributionType } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function board(b: Building, id: string, voltage: number, label = "", wires = 3, phases: "1" | "3" = "3") {
  const base = distributionType("Switchgear", id, voltage, phases, 12, 600, "MLO", { voltage_system: label });
  b.ok({
    type: "place_part", partId: id, typeId: "type-" + id, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: id,
    partType: {
      ...base,
      typeParams: [...base.typeParams, { name: "wires", label: "Wires", kind: "number", unit: "count" }],
      typeValues: { ...base.typeValues, wires },
    },
  });
}

describe("distribution voltage identification", () => {
  it("keeps the same three-wire system in the service link, panel schedule and one-line", () => {
    const b = new Building();
    board(b, "SW-A", 4160, "4160 V 3P 3W");
    board(b, "SW-B", 4160, "4160 V 3PH 3W");
    b.ok({ type: "create_service_link", linkId: "feed", sourceId: "SW-A", members: [{ elementId: "SW-B" }] });
    expect(panelSchedule(b.head.elements, "SW-B")).toMatchObject({ system: "4160 V 3-phase 3-wire", fedBy: { sourceName: "SW-A", ratingA: null } });
    const graph = electricalDiagramGraph(b.head.elements, { roots: ["SW-A"], utility: false });
    expect(graph.roots[0]?.children[0]?.elementId).toBe("SW-B");
    expect(graph.roots[0]?.lines.map(l => l.text).join(" ")).toContain("4160V 3PH 3W");
    expect(disconnectStarter(b.head.elements, "SW-A", 60)).toHaveProperty("refused");
    b.place("lv", "panel480");
    expect(b.refused({ type: "create_service_link", linkId: "bad", sourceId: "SW-A", members: [{ elementId: "lv" }] })).toMatch(/4160 V/);
    b.valid();
  });

  it.each<[number, string, number, "1" | "3"]>([
    [4160, "", 3, "3"], [4160, "4160V 3P 3W", 4, "3"], [4160, "4160V 3P 3W", 3, "1"],
    [4161, "4160V 3P 3W", 3, "3"], [4160, "4160V 3PH", 3, "3"],
    [4160, "480 V 3PH 3W", 3, "3"], [480, "4160 V 3PH 3W", 3, "3"],
    [4160, "4160 V 3PH 4W", 3, "3"], [12470, "480 V 3PH 3W", 3, "3"],
  ])("rejects incompatible nameplates %i V %s %i wires %s phases", (volts, label, wires, phases) => {
    const b = new Building();
    board(b, "SW", volts, label, wires, phases);
    expect(panelSchedule(b.head.elements, "SW")).toBeNull();
  });

  it("checks the branch output system before applying the low-voltage wire tables", () => {
    const b = new Building();
    board(b, "SW-A", 4160, "4160 V 3P 3W");
    b.place("tx", "transformer");
    const read = ELECTRICAL_SCRIPT_READS.find(row => row.id === "electrical.branch_wire");
    const branch = (sourceId: string) => {
      const linkId = "branch-" + sourceId;
      b.ok({ type: "create_service_link", sourceId, linkId, members: [], ...(sourceId === "tx" ? {} : { positions: [1, 3, 5] }), electrical: { ratingA: 20 } });
      return read?.run(b.head, { linkId, phaseSize: "10", necEdition: "2023" });
    };
    expect(branch("SW-A")).toMatchObject({ refused: expect.stringContaining("1000 V") });
    expect(branch("tx")).toMatchObject({ conductors: { phaseSize: "10", groundSize: "10" } });
  });

  it("refuses low-voltage sizing before calculating a conductor or breaker", () => {
    const result = proposeFeederType(necEdition("2023"), PERMITZIP_DESIGN_CRITERIA, {
      system: { lineToLine: 4160, lineToNeutral: null, phases: 3, wires: 3 }, continuousA: 0, noncontinuousA: 20,
    });
    expect(result.entry).toBeNull();
    expect(result.refusal).toMatch(/1000 V/);
    expect(result.run.steps).toEqual([]);
  });
});
