import { exampleFloorDrain, partTypeProtocolFeatures, PARTS_FORMULA_INVERSE_TRIG_FEATURE, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { commandPartDefinitions } from "../src/part-command-definitions";

const ordinary = exampleFloorDrain();
const inverse: PartTypeDefinition = {
  ...ordinary,
  instanceParams: [...ordinary.instanceParams, { name: "theta", label: "Theta", kind: "angle", formula: "asin(0.5)" }],
};
const position = { x: 0, y: 0 };

describe("part definitions carried by sync commands", () => {
  it.each([
    ["place_part", { type: "place_part", partId: "p-1", typeId: "t-1", partType: inverse, levelId: "L1", position }],
    ["set_part_type", { type: "set_part_type", partIds: ["p-1"], typeId: "t-1", partType: inverse }],
    ["resize_stretch", { type: "resize_stretch", retypeEnd: { partId: "p-1", typeId: "t-1", partType: inverse } }],
    ["plan_part", { type: "plan_part", partId: "p-1", typeId: "t-1", partType: inverse }],
    ["save_part_types", { type: "save_part_types", types: [{ typeId: "t-1", definition: inverse }] }],
    ["place_devices", {
      type: "place_devices", label: "Place devices", levelId: "L1",
      partTypes: [{ typeId: "t-1", definition: inverse }], devices: [{ partId: "p-1", typeId: "t-1", position }],
    }],
    ["place_service_layout", {
      type: "place_service_layout", label: "Service layout", levelId: "L1",
      partTypes: [{ typeId: "t-1", definition: inverse }], equipment: [{ partId: "p-1", typeId: "t-1", position, values: {} }],
      feeders: [],
    }],
  ])("retains the declared %s definition both alone and in a batch", (_name, command) => {
    for (const input of [command, { type: "batch_edits", commands: [command] }]) {
      const definitions = commandPartDefinitions(input);
      expect(definitions).toHaveLength(1);
      expect(definitions?.flatMap(partTypeProtocolFeatures)).toEqual([PARTS_FORMULA_INVERSE_TRIG_FEATURE]);
    }
  });

  it("does not require inverse trig for an ordinary definition or a reference to an existing type", () => {
    const definitions = commandPartDefinitions({
      type: "save_part_types", types: [{ typeId: "t-1", definition: ordinary }],
    });
    expect(definitions).toHaveLength(1);
    expect(definitions?.flatMap(partTypeProtocolFeatures)).not.toContain(PARTS_FORMULA_INVERSE_TRIG_FEATURE);
    expect(commandPartDefinitions({ type: "plan_part", partId: "p-1", typeId: "t-1" })).toEqual([]);
  });
});
