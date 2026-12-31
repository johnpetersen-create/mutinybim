/** @jest-environment node */
import { strict as assert } from "node:assert";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { conductorText, feederTypeOf, feederTypeSchema } from "../src/catalog/feeder-types";
import { feederCellEdit } from "../src/fields/feeder-cell";
import { oneLineConductorText } from "../src/fields/electrical-resolver";

test("a feeder keeps its explicit bonding role through schedule edits and labels", () => {
  const b = referenceDistribution();
  const entry = feederTypeSchema.parse({
    type: "feeder_type", mark: "FTEST", poles: 3, ratingA: 200, description: "",
    conductors: { sets: 2, phaseSize: "4/0", neutralSize: "4/0", groundSize: "2", material: "cu" },
    insulation: "THHN", conduit: null, conduitBelowGrade: null,
  });
  b.ok({ type: "save_catalog_entry", entry });
  const cell = (field = "conductors_bracketed") => {
    const c = feederCellEdit(b.head.elements, entry.mark, field);
    assert(c);
    return c;
  };
  const edit = (value: string, field?: string) => {
    const cmd = cell(field).command(value);
    if (typeof cmd === "string") throw Error(cmd);
    b.ok(cmd);
    const saved = feederTypeOf(b.head.elements, entry.mark);
    assert(saved);
    return saved.conductors;
  };
  assert.equal(cell().rawValue, "2 sets of [4#4/0, #2 G]");
  const set = edit("2 sets of [3#4/0, #1 N, #2 SSBJ]");
  assert.equal(set.neutralSize, "1");
  assert.equal(set.groundRole, "ssbj");
  assert.deepEqual(edit(cell().rawValue), set);
  assert.match(conductorText(set, 3), /1-#2 SSBJ/);
  assert.equal(oneLineConductorText(set, 3), "(2) SETS 3#4/0 CU, 1#1 N, 1#2 SSBJ");
  assert.equal(edit("#3", "ground").groundRole, "ssbj");
  for (const bad of ["4#4/0, #2 G", "4#4/0, #2 SSBJ, #2 EGC", "4#4/0, #2 N"]) {
    assert.equal(typeof cell().command(bad), "string");
  }
  const primary = edit("2 sets of [4#4/0, #2 EGC]");
  assert.match(conductorText(primary, 3), /1-#2 EGC/);
  assert.equal(oneLineConductorText(primary, 3), "(2) SETS 4#4/0 CU, 1#2 EGC");
  const cleared = edit("", "ground");
  assert.equal(cleared.groundRole, undefined);
  assert.equal(cleared.groundSize, undefined);
  assert(!feederTypeSchema.safeParse({ ...entry, conductors: { ...cleared, groundRole: "ssbj" } }).success);
});
