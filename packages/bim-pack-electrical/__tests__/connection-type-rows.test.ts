/** @jest-environment node */
import { builtinFormTemplate, evaluateFormSchedule } from "@permitzip/bim-kernel";
import { referenceDistribution, TYPES } from "../../bim-kernel/__tests__/fixtures/electrical-building";

it("keeps distinct connection labels and designators separate at equal load", () => {
  const b = referenceDistribution();
  const partType = { ...TYPES.receptacle, instanceParams: [
    ...TYPES.receptacle.instanceParams,
    { name: "designator", label: "Designator", kind: "text" as const },
    { name: "connection", label: "Connection", kind: "text" as const },
  ] };
  let x = 0;
  const add = (id: string, designator: string, connection: string) => {
    b.ok({ type: "place_part", partId: id, typeId: "outlet-type", ...(x === 0 ? { partType } : {}),
      levelId: "lvl-1", position: { x, y: 1000 }, mark: id, values: { voltage: 120, load_va: 180, designator, connection } });
    x += 1000;
  };
  add("a", "R1", "5-15R");
  add("b", "R1", "5-20R");
  add("c", "R2", "5-15R");
  add("d", "R1", "5-15R");
  const { grid } = evaluateFormSchedule(b.head, { kind: "connection_types", template: builtinFormTemplate("connection_types") });
  const rows = grid.rows.map((row, i) => [row[0], row[2], row.at(-1), grid.rowIds[i]]);
  expect(rows).toHaveLength(3);
  expect(rows).toContainEqual(["R1", "5-15R", "2", ["a", "d"]]);
  expect(rows).toContainEqual(["R1", "5-20R", "1", ["b"]]);
  expect(rows).toContainEqual(["R2", "5-15R", "1", ["c"]]);

  // A custom column must not print one member's mark for the whole group.
  const template = builtinFormTemplate("connection_types");
  const columns = [{ heading: "Outlet", value: "{designator}[ / {mark}]" }, { heading: "Qty", value: "{count}" }];
  const individual = evaluateFormSchedule(b.head, { kind: "connection_types",
    template: { ...template, body: { ...template.body, columns } } });
  expect(individual.grid.rows).toHaveLength(4);
  expect(individual.grid.rows).toContainEqual(["R1 / a", "1"]);
  expect(individual.grid.rows).toContainEqual(["R1 / d", "1"]);
  expect(individual.grid.rowIds).toContainEqual(["d"]);
});
