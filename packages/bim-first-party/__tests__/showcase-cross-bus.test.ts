/**
 * @jest-environment node
 *
 * E-205: the Showcase switchboard SWBD-X feeds sections SWBD-X1 and SWBD-X2
 * through cross-bus links stored as branches (the sections name no input).
 * The main's schedule must still carry both sections' loads.
 */
import { partTypeImportReport } from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ElectricalLoadEngine } from "@permitzip/bim-pack-electrical";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { CROSS_BUS_MAIN, CROSS_BUS_SHEET, CROSS_BUS_VIEW } from "../src/seed/showcase-cross-bus";

describe("Showcase E-205 cross-bus lineup", () => {
  const model = createShowcaseDemoModel();
  const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);

  it("SWBD-X carries both sections' loads through its bus links", () => {
    const main = engine.report(model, CROSS_BUS_MAIN);
    expect(main?.connectedVa).toBeCloseTo(3_345, 6);
    expect(main?.links.map((l) => [l.linkId, l.feeds, l.incomplete ?? false])).toEqual([
      ["xbus-x1", "swbd-x1", false],
      ["xbus-x2", "swbd-x2", false],
    ]);
    expect(engine.report(model, "swbd-x1")?.connectedVa).toBeCloseTo(2_345, 6);
    expect(engine.report(model, "swbd-x2")?.connectedVa).toBeCloseTo(1_000, 6);
  });

  it("exposes all six connections on enclosure faces with explicit flow directions", () => {
    const ids = ["type-showcase-swbd-main", "type-showcase-swbd-section", "type-showcase-xbus-wh", "type-showcase-xbus-rec"];
    const ports = ids.flatMap(id => {
      const type = model.elements[id];
      if (type?.kind !== "part_type") throw new Error("Missing " + id);
      expect(partTypeImportReport(type.definition).problems).toEqual([]);
      return type.definition.connectors;
    });
    expect(ports.map(p => p.flowDirection)).toEqual(["in", "bidirectional", "bidirectional", "bidirectional", "in", "in"]);
  });

  it("puts the SWBD-X panel schedule on sheet E-205", () => {
    const sheet = model.elements[CROSS_BUS_SHEET];
    expect(sheet?.kind === "sheet" && sheet.number).toBe("E-205");
    const vp = Object.values(model.elements).find((el) => el.kind === "viewport" && el.viewId === CROSS_BUS_VIEW);
    expect(vp && vp.kind === "viewport" && vp.sheetId).toBe(CROSS_BUS_SHEET);
  });
});
