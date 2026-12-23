/**
 * @jest-environment node
 *
 * The levels an IFC import adds state the global partition, like every level
 * the editor makes, so servers and database columns that fall back to a
 * default partition file them with the whole model too.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { GLOBAL_PARTITION, elementsOfKind, landImport, modelLevels, planLevelSync, type ModelState } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { architectureAndStructure, hostModel } from "./i9-fixtures";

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
