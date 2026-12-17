/**
 * @jest-environment node
 *
 * E-205: a 208/230 V air handler AH-U1 on the 120/208 V single-phase unit
 * panel LP-U1. The panel serves it because one of its ratings (208 V) runs
 * on the panel; its 20 A MCA is read at 208 V; its tag prints both ratings.
 */
import { fieldText } from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ElectricalLoadEngine, equipmentConnectionOf, panelSchedule } from "@permitzip/bim-pack-electrical";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { DUAL_RATED_LINK, DUAL_RATED_PANEL, DUAL_RATED_SHEET, DUAL_RATED_UNIT, DUAL_RATED_VIEW } from "../src/seed/showcase-dual-rated";

describe("Showcase E-205 dual-rated air handler", () => {
  const model = createShowcaseDemoModel();

  it("AH-U1 (208/230 V) is on a 2-pole circuit of LP-U1 (120/208 V 1-phase 3-wire) and loads at 208 V", () => {
    expect(panelSchedule(model.elements, DUAL_RATED_PANEL)?.circuits.map((c) => [c.linkId, c.poles, c.ratingA])).toEqual([[DUAL_RATED_LINK, 2, 30]]);
    expect(equipmentConnectionOf(model.elements, DUAL_RATED_UNIT)).toMatchObject({ voltage: 230, ratedVoltages: [208, 230], poles: 2 });
    const member = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(model, DUAL_RATED_PANEL)?.links[0]?.members[0];
    expect(member).toMatchObject({ from: "mca" });
    expect(member?.va).toBeCloseTo(20 * 208, 6);
    expect(fieldText(model.elements, DUAL_RATED_UNIT, "voltage_phase")).toBe("208/230 V 1PH");
  });

  it("exposes both electrical inlets on their enclosure tops", () => {
    for (const [id, height] of [["type-showcase-unit-panel-208-1ph", 760], ["type-showcase-ah-208-230", 1140]] as const) {
      const type = model.elements[id];
      expect(type?.kind === "part_type" && type.definition.connectors[0]).toMatchObject({
        position: [0, 0, height], direction: [0, 0, 1], flowDirection: "in",
      });
    }
  });

  it("puts the LP-U1 panel schedule on sheet E-205", () => {
    const vp = Object.values(model.elements).find((el) => el.kind === "viewport" && el.viewId === DUAL_RATED_VIEW);
    expect(vp && vp.kind === "viewport" && vp.sheetId).toBe(DUAL_RATED_SHEET);
    const sheet = model.elements[DUAL_RATED_SHEET];
    expect(sheet?.kind === "sheet" && sheet.number).toBe("E-205");
  });
});
