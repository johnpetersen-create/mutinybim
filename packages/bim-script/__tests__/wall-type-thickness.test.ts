/** @jest-environment node */
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, runScript, searchReference, units, evaluateClashes, sliceAsModel, sliceModel } from "../src";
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

it("finds the wall type helper and uses the same thickness on both levels", async () => {
  for (const query of ["building.wallType", "wall type", "create a wall type"]) {
    expect(searchReference(query)[0]?.name).toBe("building.wallType");
  }
  const m = twoLevels();
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["wall", "element_type"] },
    run(ctx) {
      const typo = { name: "P6", thicknes: units.in(6) };
      expect(() => building.wallType(ctx, typo)).toThrow(/thicknes.*thickness/);
      const typeId = building.wallType(ctx, { name: "P6", id: "p6", thickness: units.in(6) });
      for (const level of ["L1", "L2"]) {
        building.wall(ctx, { id: "wall-" + level, level, typeId, height: units.m(3),
          from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.m(4), y: units.mm(0) } });
      }
    },
  });
  const result = await runScript(script, { slice: sliceModel(m.head, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:wall-type" });
  if (result.kind !== "edits") throw new Error("Expected wall edits");
  for (const batch of result.batches) m.ok(batch);
  expect(m.head.elements.p6).toMatchObject({ kind: "element_type", forKinds: ["wall"], size: { thicknessMm: 152.4 } });
  for (const levelId of ["L1", "L2"]) {
    expect(m.head.elements["wall-" + levelId + "-1"]).toMatchObject({ kind: "wall", typeId: "p6", placement: { levelId }, thickness: 152.4 });
  }
});
