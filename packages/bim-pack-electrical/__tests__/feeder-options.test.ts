/** @jest-environment node */
import { ELECTRICAL_SCRIPT_READS, readPanel } from "@permitzip/bim-pack-electrical";
import { referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const b = referenceBuilding();
b.ok({ type: "save_catalog_entry", entry: { type: "circuit_template", name: "Office", description: "", rules: [{ room: "office", devices: "receptacles" }] } });
const wholeModel = { complete: true, holdsAll: () => true };
type Answer = { refused?: string; schedule?: string };
const run = (id: string, input: unknown) => {
  const def = ELECTRICAL_SCRIPT_READS.find((r) => r.id === id);
  if (!def) throw new Error(`no read ${id}`);
  return def.run(b.head, input, wholeModel as never) as Answer;
};

describe("a misspelled option on the feeder proposal", () => {
  const feeder = (options: object) => run("electrical.feeder_proposal", { panel: "H1", nec_edition: "2023", ...options });

  it.each([{ lengthFt: 900 }, { materail: "aluminum" }, { conduitt: "pvc40" }, { necEdition: "2020" }])("is refused by name, not sized without it: %j", (options) => {
    const out = feeder(options);
    expect(out.refused).toContain(Object.keys(options)[0]);
    expect(out.schedule).toBeUndefined();
  });

  it("stays quiet for the right spelling, and the length counts", () => {
    const plain = feeder({});
    const far = feeder({ length_ft: 900 });
    const full = feeder({ length_ft: 900, material: "aluminum", conduit: "pvc40", occupancy: "hospital", method: "standard" });
    for (const out of [plain, far, full]) {
      expect(out.refused).toBeUndefined();
      expect(out.schedule).toEqual(expect.any(String));
    }
    expect(far.schedule).not.toBe(plain.schedule);
  });
});

describe("the other electrical reads", () => {
  const unit = { panel: "H1", rooms: ["101"] };

  it.each([
    ["electrical.catalog", { knd: "feeder_types" }, "knd"],
    ["electrical.rebalance_plan", { panel: "H1", keepCircuits: ["H1-1"] }, "keepCircuits"],
    ["electrical.circuit_template_plan", { template: "Office", units: [unit], unit }, '"unit"'],
    ["electrical.circuit_template_plan", { template: "Office", units: [{ ...unit, lable: "Unit A" }] }, "lable"],
  ])("%s refuses %j", (id, input, name) => {
    expect(run(id, input).refused).toContain(name);
  });

  it("stay quiet for the right spelling", () => {
    expect(run("electrical.catalog", undefined).refused).toBeUndefined();
    expect(Object.keys(run("electrical.catalog", { kind: "feeder_types" }))).toEqual(["feeder_types"]);
    expect(run("electrical.rebalance_plan", { panel: "H1", keep_circuits: ["H1-1"], max_moves: 2 }).refused).toBeUndefined();
    // Past the option names: the made-up building has no rooms, so the room is what it asks about.
    expect(run("electrical.circuit_template_plan", { template: "Office", units: [{ ...unit, label: "Unit A" }] }).refused).toBe('No room "101".');
  });

  // These two already refuse an unknown name, in a set sentence of their own that doesn't repeat it.
  const ownWords = ["electrical.raceway_product", "electrical.supply_path"];
  it.each(ELECTRICAL_SCRIPT_READS.map((r) => r.id).filter((id) => !ownWords.includes(id)))("%s names an option it doesn't know", (id) => {
    const input = id === "electrical.disconnect_plan" ? { action: "remove", equipment: "H1", notAnOption: 1 } : { notAnOption: 1 };
    expect(run(id, input).refused).toContain("notAnOption");
  });
});

it("a misspelled panel selector never falls through to uncircuited devices", () => {
  const result = readPanel(b.head, { panle: "H1" });
  expect(result).toMatchObject({ refused: expect.stringContaining("panle") });
  expect(result).not.toHaveProperty("uncircuited_devices");
  expect(readPanel(b.head, {})).toHaveProperty("uncircuited_devices");
  expect(readPanel(b.head, { panel: "H1" })).toHaveProperty("circuits");
});
