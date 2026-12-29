/** @jest-environment node */
import { asElementId, datumSnapLines } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, runScript, searchReference, sliceModel, units, type ScriptContext } from "../src";

const from = { x: units.in(5), y: units.mm(-250) };
const to = { x: units.in(5), y: units.m(3) };

async function draw(run: (ctx: ScriptContext) => void) {
  const log = twoLevels();
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["reference_plane"] }, run });
  const result = await runScript(script, {
    slice: sliceModel(log.head, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:reference-plane",
  });
  if (result.kind !== "edits") throw new Error("Expected plane edits");
  for (const batch of result.batches) log.ok(batch);
  return log.head;
}

it("finds native reference planes before underlay hosting instructions", () => {
  for (const query of ["reference plane", "building.referencePlane", "create a reference plane"]) {
    expect(searchReference(query)[0]?.name).toBe("building.referencePlane");
  }
});

it("creates a named snap line only on the requested level and returns its id", async () => {
  const model = await draw(ctx => {
    const id = building.referencePlane(ctx, { level: "Level 2", name: "Finish face", id: "face", from, to });
    expect(id).toBe("face");
    expect(ctx.model.find(id)).toMatchObject({ kind: "reference_plane", levelId: "L2", name: "Finish face" });
  });
  expect(datumSnapLines(model, asElementId("L1"))).toEqual([]);
  expect(datumSnapLines(model, asElementId("L2"))).toEqual([
    { datumId: "face", label: "Finish face", start: { x: 127, y: -250 }, end: { x: 127, y: 3000 } },
  ]);
});

it("rejects a misspelled option and leaves coincident points to the kernel", async () => {
  const spec = { level: "L1", from, to, nmae: "Face" };
  await expect(draw(ctx => { building.referencePlane(ctx, spec); })).rejects.toThrow(/nmae.*name/);
  await expect(draw(ctx => { building.referencePlane(ctx, { level: "L1", from, to: from }); })).rejects.toThrow(/same point/);
});
