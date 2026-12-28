/**
 * @jest-environment node
 *
 * documents.setSheet updates one sheet field at a time and clears
 * discipline, browser group, and sort order with null.
 */
import { ALIGNMENT_GUIDES_FEATURE, DEFAULT_SETTINGS, planCommit, snapSheetDelta, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, serverProtocol } from "@permitzip/bim-sync";
import { defineScript, documents, parts, units, runScript, sliceModel } from "../src";

const peerReads = () => true;

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy(peerReads, () =>
    planCommit(
      model,
      [],
      {
        idempotencyKey: `ss-${++seq}`,
        baseRevision: model.revision,
        actor: { id: "avery", name: "Avery", kind: "human" },
        command,
      },
      () => "2026-11-22T00:00:00.000Z",
    ),
  );
  if (!d.ok) throw new Error(`${command.type}: ${d.error.code} — ${d.error.message}`);
  return d.model;
}

describe("documents.setSheet category fields", () => {
  it("can change the ISO sheet size and clear discipline, group, and sort order with null", async () => {
    let model: ModelState = { modelId: "m-ss", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    let sheetId = "";
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        sheetId = documents.sheet(ctx, { number: "E-101", name: "Power", titleBlock: "iso_a4_mutinybim", discipline: "electrical", group: "Power", sortOrder: 10, id: "s-power" });
        documents.setSheet(ctx, sheetId, { discipline: "mechanical", titleBlock: "iso_a1_mutinybim" });
        documents.setSheet(ctx, sheetId, { discipline: null, group: null, sortOrder: null });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:ss" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");
    const commands = out.batches[0]?.commands ?? [];
    expect(commands[0]).toMatchObject({ type: "create_sheet", titleBlock: "iso_a4_mutinybim" });
    expect(commands[1]).toMatchObject({ type: "set_sheet_properties", sheetId, discipline: "mechanical", titleBlock: "iso_a1_mutinybim" });
    expect(commands[1]).not.toHaveProperty("number");
    expect(commands[1]).not.toHaveProperty("name");
    expect(commands[2]).toMatchObject({ type: "set_sheet_properties", sheetId, discipline: null, group: null, sortOrder: null });
    for (const c of out.batches) model = commit(model, c);
    const sheet = model.elements[sheetId];
    expect(sheet?.kind).toBe("sheet");
    if (sheet?.kind !== "sheet") return;
    expect(sheet.props?.titleBlock).toBe("iso_a1_mutinybim");
    expect(sheet.number).toBe("E-101");
    expect(sheet.title).toBe("Power");
    expect(sheet.props?.discipline).toBeUndefined();
    expect(sheet.props?.group).toBeUndefined();
    expect(sheet.props?.sortOrder).toBeUndefined();
  });
});

it("reads header positions on the working sheet and stops snapping when guides are hidden", async () => {
  const model: ModelState = { modelId: "m-guides", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { kinds: ["sheet"] },
    parameters: {},
    run(ctx) {
      const titleBlockRow = documents.titleBlockDefinition({
        alignmentGuides: { columns: 4, rows: 3, centerlines: false, headerOffsetMm: 12 },
        slots: [{ kind: "revisions" }, { kind: "sheet_id", heightMm: 30, titleCapMm: 3, numberCapMm: 9 }],
      });
      const id = documents.sheet(ctx, { number: "D-100", name: "Details", titleBlockRow, showAlignmentGuides: true });
      const grid = documents.alignmentGuides(ctx, id);
      if (!grid) throw new Error("Expected visible guides");
      expect(grid.columnCenters).toEqual([]);
      expect(grid.clearColumns).toHaveLength(4);
      for (const { left, right } of grid.clearColumns) expect(right - left).toBeCloseTo(177.8, 6);
      expect(grid.headerRows).toEqual(grid.rows.slice(0, -1).map(y => y + 12));
      const [header] = grid.headerRows;
      if (header === undefined) throw new Error("Missing header");
      const point = { x: 50, y: header - 1 };
      expect(snapSheetDelta(grid, { min: point, max: point }, { x: 0, y: 0 }, 2).y).toBeCloseTo(1);
      // A wider title strip or a different grid must not leave stale snap targets.
      for (const [columns, stripWidthMm] of [[4, 200], [3, 90]] as const) {
        const updated = documents.titleBlockDefinition({
          stripWidthMm, alignmentGuides: { columns, rows: 2, centerlines: true },
          slots: [{ kind: "revisions" }],
        });
        documents.setSheet(ctx, id, { titleBlockRow: updated });
        const next = documents.alignmentGuides(ctx, id);
        expect(next?.clearColumns).toEqual([]);
        expect(next?.columns).toHaveLength(columns + 1);
      }
      documents.setSheet(ctx, id, { showAlignmentGuides: false });
      expect(documents.alignmentGuides(ctx, id)).toBeNull();
    },
  });
  const run = (features: readonly string[]) => runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:guides",
  });
  await expect(run([])).rejects.toThrow("Update the model server");
  const out = await run([ALIGNMENT_GUIDES_FEATURE]);
  expect(out.kind).toBe("edits");
});

it("coordinates explicit part citations in the same preview and leaves unrelated text intact", async () => {
  const model: ModelState = { modelId: "citations", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const id = documents.sheet(ctx, { number: "M.102", name: "Notes" });
      ctx.edit({ type: "create_level", levelId: "demo", name: "Demo", elevationMm: 0 });
      const sample = parts.part("Sample", { type: "Reference", category: "duct_accessory" });
      sample.box({ length: units.in(12), width: units.in(6), height: units.in(10) });
      sample.instanceParam("basis", { kind: "text", label: "Basis" });
      sample.instanceParam("code", { kind: "text", label: "Code" });
      ctx.edit({ type: "place_part", partId: "sample", typeId: "frame", partType: sample.build(), levelId: "demo",
        position: { x: 0, y: 0 }, values: { basis: "See m.102 note 03. Sheet M.102, sheet M.102A. See MX102 note 1.", code: "M.102" } });
      documents.setSheet(ctx, id, { number: "M-201" });
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "citation" });
  if (out.kind !== "edits") throw new Error("Expected edits");
  const saved = out.batches.reduce(commit, model);
  expect(saved.elements.sample).toMatchObject({ values: { basis: "See M-201 note 03. Sheet M-201, sheet M.102A. See MX102 note 1.", code: "M.102" } });
});

it("refuses to coordinate citations when the script only reads sheets", async () => {
  const model = commit(
    { modelId: "partial", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: "other", name: "Unread level", elevationMm: 0 },
  );
  const script = defineScript({
    kind: "layout", reads: { kinds: ["sheet"] }, parameters: {},
    run(ctx) {
      const id = documents.sheet(ctx, { number: "A-101", name: "Plan" });
      documents.setSheet(ctx, id, { number: "A-102" });
    },
  });
  const slice = sliceModel(model, script.manifest.reads);
  expect(slice.complete).not.toBe(true);
  await expect(runScript(script, { slice, values: {}, scriptHash: "partial" }))
    .rejects.toThrow(/coordinateCitations: false/);
});

it("renumbers only the cited sheet, including inherited notes, in one undoable preview", async () => {
  const empty: ModelState = { modelId: "longer", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const sample = parts.part("Sample", { type: "Reference", category: "duct_accessory" });
  sample.box({ length: units.in(12), width: units.in(6), height: units.in(10) });
  sample.instanceParam("basis", { kind: "text", label: "Basis" });
  sample.instanceParam("note", { kind: "text", label: "Note", default: "See M-101 note 04." });
  const basis = "Sheet M-101, note 02. Sheet M-101 A, note 03. Sheet M-101 Appendix.";
  const setup: Command[] = [
    { type: "create_sheet", sheetId: "short", number: "M-101", name: "Plan" },
    { type: "create_sheet", sheetId: "long", number: "M-101 A", name: "Detail" },
    { type: "create_level", levelId: "floor", name: "Floor", elevationMm: 0 },
    { type: "place_part", partId: "frame", typeId: "frame-type", partType: sample.build(), levelId: "floor",
      position: { x: 0, y: 0 }, values: { basis } },
  ];
  const model = setup.reduce(commit, empty);
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) { documents.setSheet(ctx, "short", { number: "M-201" }); },
  });
  const collision = commit(model, { type: "create_sheet", sheetId: "other", number: "M-201 Appendix", name: "Separate sheet" });
  await expect(runScript(script, { slice: sliceModel(collision, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "collision" }))
    .rejects.toThrow(/another live sheet/);
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "longer" });
  if (out.kind !== "edits" || !out.batches[0]) throw new Error("Missing renumber batch");
  const values = { basis: "Sheet M-201, note 02. Sheet M-101 A, note 03. Sheet M-201 Appendix.", note: "See M-201 note 04." };
  expect(out.batches).toHaveLength(1);
  expect(out.batches[0].commands).toMatchObject([
    { type: "set_sheet_properties", sheetId: "short", number: "M-201" },
    { type: "set_parameters", id: "frame", values },
  ]);
  expect(model.elements.frame).toMatchObject({ values: { basis } });
  const seq = await Sequencer.start(new InMemoryCommitStore(model));
  const actor = { id: "lee", name: "Lee", kind: "human" as const };
  expect(await seq.submit({ actor, baseRevision: model.revision, idempotencyKey: "renumber", command: out.batches[0] })).toMatchObject({ status: "committed" });
  const saved = await seq.head();
  expect(saved.elements).toMatchObject({ short: { number: "M-201" }, long: { number: "M-101 A" }, frame: { values } });
  expect(await seq.submit({ actor, baseRevision: saved.revision, idempotencyKey: "undo", command: { type: "undo", revision: saved.revision } })).toMatchObject({ status: "committed" });
  const restored = await seq.head();
  expect(restored.elements).toMatchObject({ short: { number: "M-101" }, long: { number: "M-101 A" }, frame: { values: { basis } } });
  expect(restored.elements.frame).not.toHaveProperty("values.note");
});
