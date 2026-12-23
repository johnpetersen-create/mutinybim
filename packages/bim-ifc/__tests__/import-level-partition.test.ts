/**
 * @jest-environment node
 *
 * The levels and part types an IFC import adds state the global partition, like
 * those the editor makes, so servers and database columns that fall back to a
 * default partition file them with the whole model too.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { GLOBAL_PARTITION, elementsOfKind, landImport, modelLevels, planLevelSync, sliceModel, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { IfcText, architectureAndStructure, hostModel } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const importInto = (model: ModelState) => importIfc(architectureAndStructure().text, { model, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Sample", disciplines: ["architecture"] });

it("writes its new levels in the global partition, so a sync finds them in step", () => {
  const empty = { ...hostModel([]), elements: {} };
  const m = landImport(empty, importInto(empty).records).model;
  const levels = elementsOfKind(m.elements, "level");
  expect(levels.map((l) => l.name).sort()).toEqual(["Level 1", "Level 2"]);
  for (const l of levels) expect(l.partition).toEqual(GLOBAL_PARTITION);
  expect(modelLevels(m)).toHaveLength(2);
  const storeys = levels.map((l, i) => ({ storeyId: l.source!.storeyId, name: l.source!.storeyName, elevationMm: l.elevationMm, levelId: `new-${i}` }));
  expect(planLevelSync(m, "ref", storeys).changes).toBe(false);
});

it("uses a level an older import stored without a partition, and adds no second one", () => {
  const empty = { ...hostModel([]), elements: {} };
  const older = importInto(empty).records.map((r) => {
    if (r.kind !== "level") return r;
    const { partition: _none, ...bare } = r;
    return bare;
  });
  const m = landImport(empty, older).model;
  expect(modelLevels(m)).toHaveLength(2);
  const again = importIfc(architectureAndStructure().text, { model: m, referenceId: "ref", sourceKey: "v2", sourceId: "v2", label: "Sample", disciplines: ["structure"] });
  expect(again.records.filter((r) => r.kind === "level")).toEqual([]);
});

describe("part types", () => {
  /** A cylinder on each of two storeys, each a type of its own. */
  function twoParts(): string {
    const t = IfcText.start("mm");
    t.storey("Level 1", 0);
    t.storey("Level 2", 3600);
    t.product("Level 1", "IFCBUILDINGELEMENTPROXY", "Drum", [1000, 1000, 0], t.body([t.extrude(t.circle(300), 900)]), "$");
    t.product("Level 2", "IFCBUILDINGELEMENTPROXY", "Tank", [2000, 1000, 0], t.body([t.extrude(t.circle(500), 1500)]), "$");
    return t.text();
  }
  const empty = { ...hostModel([]), elements: {} };
  const records = () => importIfc(twoParts(), { model: empty, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Sample", disciplines: ["architecture"] }).records;
  const land = (r: readonly BimElement[]) => withUpgradePolicy(() => true, () => landImport(empty, r).model);
  const unstated = (r: BimElement): BimElement => {
    if (r.kind !== "part_type") return r;
    const { partition: _none, ...bare } = r;
    return bare;
  };

  it("are written in the global partition", () => {
    const types = elementsOfKind(land(records()).elements, "part_type");
    expect(types).toHaveLength(2);
    for (const t of types) expect(t.partition).toEqual(GLOBAL_PARTITION);
  });

  it.each([["from this import", (r: BimElement) => r], ["from an import that left the partition out", unstated]])("come with an area whose parts use them: %s", (_from, stored) => {
    const area = sliceModel(land(records().map(stored)), { areas: [{ level: "Level 2" }] });
    const parts = elementsOfKind(area.elements, "part");
    expect(parts).toHaveLength(1);
    expect(area.elements[parts[0]!.typeId]).toMatchObject({ kind: "part_type" });
  });
});
