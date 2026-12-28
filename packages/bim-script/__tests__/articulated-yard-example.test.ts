/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { ARTICULATED_YARD_SHOWCASE, showcaseArticulatedYardSheet } from "@permitzip/bim-first-party/seed";
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { proveArticulatedYard } from "@permitzip/bim-moves";
import example, { ARTICULATED_YARD_CASES } from "../examples/check-articulated-yard";
import { checks, kitDeclarations, kitExample, runScript, searchReference, sliceModel } from "../src";
import { typeCheck } from "./support/type-check";

jest.mock("@permitzip/bim-moves", () => {
  const actual = jest.requireActual<typeof import("@permitzip/bim-moves")>("@permitzip/bim-moves");
  return { ...actual, proveArticulatedYard: jest.fn(actual.proveArticulatedYard) };
});

it("rejects stale, malformed and getter replays without a new articulation solve", async () => {
  const [clear, hit] = ARTICULATED_YARD_CASES;
  const solve = jest.mocked(proveArticulatedYard);
  solve.mockClear();
  const result = await checks.articulatedYard(hit.input);
  expect(result.check).toMatchObject({ ok: true, verdict: "Blocked", hit: { body: "rear" } });
  expect(solve).toHaveBeenCalledTimes(1);
  const wire: unknown = JSON.parse(JSON.stringify(result.witness));
  expect(await checks.articulatedYard(hit.input, { witness: wire })).toEqual(result);
  expect(await checks.articulatedYard(clear.input, { witness: wire })).toEqual({ witness: null, check: { ok: false, reason: "rejected" } });
  const access = jest.fn(() => wire);
  for (const replay of [{ get witness() { return access(); } }, Object.create({ witness: wire }) as { witness: unknown }, { witness: undefined }, { witness: {} }]) {
    expect(await checks.articulatedYard(hit.input, replay)).toMatchObject({ witness: null, check: { ok: false } });
  }
  expect(access).not.toHaveBeenCalled();
  expect(solve).toHaveBeenCalledTimes(1);
});

// Run the actual G-473 seed's command list on a disposable level-only model.
// The full demo seed is independently built by showcase:outline.
function freshYardSheet(): ModelState {
  const initial: ModelState = { modelId: "g473-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: readonly Command[] = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, ...showcaseArticulatedYardSheet()];
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const applied = executeCommand(m, command);
    if (!applied.ok) throw new Error(applied.error.message);
    return { ...applied.model, revision: asRevision(m.revision + 1) };
  }, initial));
}
it("G-473 uses recorded independently replayed checks for its actual model rectangles and note", async () => {
  const { records, sheetId } = ARTICULATED_YARD_SHOWCASE;
  expect(records.map(r => r.input)).toEqual(ARTICULATED_YARD_CASES.map(c => c.input));
  for (const record of records) {
    const { witness } = await checks.articulatedYard(record.input);
    expect((await checks.articulatedYard(record.input, { witness })).check).toEqual(record.check);
  }
  expect(records.map(r => r.check.verdict)).toEqual(["Clear", "Blocked"]);
  const model = freshYardSheet();
  expect(model.elements[asElementId(sheetId)]).toMatchObject({ kind: "sheet", number: "G-473" });
  const note = model.elements[asElementId("note-g473-articulated-yard")];
  const noteText = JSON.stringify(note);
  for (const record of records) {
    expect(noteText).toContain(`${record.label}: ${record.check.verdict}`);
    if (record.check.hit) expect(noteText).toContain(`Witnessed ${record.check.hit.body} contact at ${record.check.hit.ms} ms`);
  }
  for (const [i, record] of records.entries()) {
    const id = `showcase-articulated-yard-${i + 1}`;
    const part = model.elements[asElementId(id)];
    if (part?.kind !== "part") throw new Error(`Missing chassis ${id}`);
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") throw new Error(`Missing chassis type ${id}`);
    expect(type.definition.geometry).toHaveLength(2);
    for (const [j, rect] of [record.input.front, record.input.rear].entries()) {
      expect(type.definition.geometry[j]).toMatchObject({ kind: "box", center: [(rect[0] + rect[1]) / 2 - record.input.frontMm, (rect[2] + rect[3]) / 2, 125], size: [rect[1] - rect[0], rect[3] - rect[2], 250] });
    }
    for (const post of record.input.posts) {
      expect(model.elements[asElementId(`${id}-${post.id}`)]).toMatchObject({ kind: "part", mark: post.id.toUpperCase() });
    }
  }
  const actual = await runScript(example, { slice: sliceModel(model, example.manifest.reads), values: {}, scriptHash: "sha256:articulated-yard" });
  expect(actual).toMatchObject({ kind: "edits", batches: [], steps: 0, report: records.map(r => ({ label: r.label, value: r.check })) });
}, 120_000);

it("finds and compiles the standalone reference example", () => {
  expect(searchReference("checks.articulatedYard", 3).map(h => h.name)).toContain("checks.articulatedYard");
  const source = kitExample("check-articulated-yard")?.source;
  if (!source) throw new Error("Missing generated yard example");
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/yard.ts", source]]), { skipLibCheck: false })).toEqual([]);
});
