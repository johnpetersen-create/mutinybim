/** @jest-environment node */
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { evaluateClashes, sliceAsModel, sliceModel } from "../src";
import { evaluateClashReport } from "../src/kit-checks";

const rule = "wall-thickness-differs-from-type";

it("checks the selected walls' types and distinguishes an unread type from one with no size", () => {
  const m = twoLevels();
  m.ok({ type: "create_element_type", typeId: "sized", name: "Exterior", forKinds: ["wall"], size: { thicknessMm: 432 } });
  m.ok({ type: "create_element_type", typeId: "plain", name: "Plain", forKinds: ["wall"] });
  for (const [elementId, typeId, y] of [["thin", "sized", 0], ["other", "plain", 3000]] as const) {
    m.ok({ type: "create_element", elementId, kind: "wall", levelId: "L1", typeId, size: { thicknessMm: 367 },
      placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } });
  }
  const named = { onlyRules: [rule] };
  const missing = sliceModel(m.head, { kinds: ["wall"] });
  const issue = /wall type "(sized|plain)".*reads.ids.*element_type/;
  expect(() => evaluateClashes(sliceAsModel(missing), named, [], missing)).toThrow(issue);
  expect(() => evaluateClashReport(sliceAsModel(missing), named, [], missing)).toThrow(issue);

  const selected = (wall: string, type: string) => {
    const slice = sliceModel(m.head, { kinds: ["wall"], ids: [type] });
    return evaluateClashes(sliceAsModel(slice), { ...named, ids: [wall] }, [], slice);
  };
  expect(selected("other", "plain")).toEqual([]);
  expect(() => selected("thin", "plain")).toThrow(/wall type "sized"/);
  const hits = selected("thin", "sized");
  expect(hits).toMatchObject([{ rule, elementIds: ["sized", "thin"] }]);
  const allTypes = sliceModel(m.head, { kinds: ["wall", "element_type"] });
  expect(evaluateClashes(sliceAsModel(allTypes), named, [], allTypes)).toEqual(hits);
});
