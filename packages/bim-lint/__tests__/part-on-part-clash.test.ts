/** @jest-environment node */
import { withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { config, engineFor, Model } from "./fixtures";

const box = (familyName: string, category: PartTypeDefinition["category"], center: [number, number, number], size: [number, number, number]): PartTypeDefinition => ({
  familyName,
  typeName: "Standard",
  typeMark: familyName.slice(0, 2).toUpperCase(),
  category,
  geometry: [{ kind: "box", center, size }],
  symbol: [{ kind: "rect", center: [center[0], center[1]], size: [size[0], size[1]] }],
  connectors: [],
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
});

describe("a part mounted on another part", () => {
  it("meets it by design: a reader set into a bollard's face is no clash, a loose one is", () => {
    withUpgradePolicy(
      () => true,
      () => {
        const m = new Model();
        m.ok({ type: "save_part_types", types: [{ typeId: "bollard", definition: box("Bollard", "generic", [0, 0, 500], [150, 150, 1000]) }, { typeId: "reader", definition: box("Reader", "electrical_device", [0, 0, 60], [80, 80, 120]) }] });
        m.ok({ type: "place_part", partId: "bol-1", typeId: "bollard", levelId: "lvl-1", position: { x: 1000, y: 1000 }, mark: "B-1" });
        // 30 mm into the bollard's face, as a recessed reader sits.
        m.ok({ type: "place_part", partId: "cr-1", typeId: "reader", levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "CR-1", host: { kind: "part", elementId: "bol-1", at: { x: 0, y: 75 }, heightMm: 900 } });
        m.ok({ type: "place_part", partId: "cr-2", typeId: "reader", levelId: "lvl-1", position: { x: 1000, y: 925 }, offsetMm: 900, mark: "CR-2" });
        const hard = engineFor(m.head).check({ config: config() }).filter((f) => f.rule === "clash-hard");
        expect(hard.map((f) => f.elementIds)).toEqual([["bol-1", "cr-2"]]);
        // Referencing a carrier without seating is allowed while coordinating.
        // The reader on its opposite face still needs that clash reported.
        m.ok({ type: "set_part_host", ids: ["cr-2"], seat: false, host: { kind: "part", elementId: "bol-1", at: { x: 0, y: 75 }, heightMm: 900 } });
        const unseated = engineFor(m.head).check({ config: config() }).filter((f) => f.rule === "clash-hard");
        expect(unseated.map((f) => f.elementIds)).toEqual([["bol-1", "cr-2"]]);
      },
    );
  });
});
