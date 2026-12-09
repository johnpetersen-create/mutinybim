/**
 * @jest-environment node
 *
 * documents.setSheet updates one sheet field at a time and clears
 * discipline, browser group, and sort order with null.
 */
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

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
