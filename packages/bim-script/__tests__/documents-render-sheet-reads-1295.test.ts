/**
 * @jest-environment node
 *
 * `documents.renderSheet(ctx, "M-101")` by sheet number. When the script did not
 * read sheets, the sheet is missing from the slice and the refusal has to name the
 * reads to add rather than say the sheet does not exist. When the script did read
 * sheets and the sheet really is not there, it still says it was not found.
 */
import { DEFAULT_SETTINGS, SHEET_MARKUPS_FEATURE, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, markups, runScript, sliceModel } from "../src/index";

const FEATURES = [SHEET_MARKUPS_FEATURE] as const;

function runCmd(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(model, cmd));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
  return r.model;
}

function makeModel(): ModelState {
  let m: ModelState = { modelId: "script-sheet-reads", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = runCmd(m, { type: "create_view", viewId: "view-mech", name: "Level 1 Mechanical", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m = runCmd(m, { type: "create_sheet", sheetId: "sheet-m101", number: "M-101", name: "MECHANICAL PLAN" });
  m = runCmd(m, { type: "place_viewport", viewportId: "vp-mech", sheetId: "sheet-m101", viewId: "view-mech", center: { x: 300, y: 250 } });
  return m;
}

/** The refusal a script gets, or null when it runs. */
async function refusal(reads: { kinds?: string[]; ids?: string[]; levels?: boolean; all?: boolean }, sheetRef: string): Promise<string | null> {
  const model = makeModel();
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      documents.renderSheet(ctx, sheetRef);
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  try {
    await runScript(script, { slice, values: {}, scriptHash: `sheet-reads-${sheetRef}-${JSON.stringify(reads)}` });
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

describe("documents.renderSheet by sheet number", () => {
  it("gives markup readers the same sheet guidance without revealing another sheet", async () => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["drawing_item"] },
      parameters: {},
      run(ctx) {
        markups.list(ctx, "M-999");
      },
    });
    const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
    const message = await refusal({ kinds: ["drawing_item"] }, "M-999");
    expect(message).toMatch(/"sheet" to reads\.kinds/);
    expect(message).not.toContain("MECHANICAL PLAN");
    await expect(runScript(script, { slice, values: {}, scriptHash: "markup-sheet-reads" })).rejects.toThrow(message!);
  });

  it("names the reads to add when the script did not read sheets", async () => {
    const words = await refusal({ kinds: ["viewport", "view"] }, "M-101");
    expect(words).toMatch(/isn't in what this script reads/);
    expect(words).toMatch(/"sheet" to reads\.kinds/);
    expect(words).not.toMatch(/was not found/);
  });

  it("names reads.kinds when the script names no kinds at all", async () => {
    const words = await refusal({ levels: true }, "M-101");
    expect(words).toMatch(/isn't in what this script reads/);
    expect(words).toMatch(/"sheet" to reads\.kinds/);
  });

  it("renders even when reads.ids names only one other record, so the advice stays about the kind", async () => {
    // Measured: ids narrow what else is read, not whether a kind the script allows comes in.
    const words = await refusal({ kinds: ["sheet", "viewport", "view"], ids: ["view-mech"] }, "M-101");
    expect(words).toBeNull();
  });

  it("says not found, not add a read, for a reads.all slice that omits the complete flag", async () => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["viewport", "view"] },
      parameters: {},
      run(ctx) {
        documents.renderSheet(ctx, "M-999");
      },
    });
    // A host can send reads.all without the optional complete flag; the slice still holds everything.
    const base = sliceModel(model, script.manifest.reads, [], FEATURES);
    const slice = { ...base, complete: undefined, reads: { ...base.reads, all: true } };
    try {
      await runScript(script, { slice, values: {}, scriptHash: "sheet-reads-all-no-complete" });
      throw new Error("expected a refusal");
    } catch (e) {
      expect((e as Error).message).toBe('Sheet "M-999" was not found.');
    }
  });

  it("still says not found when sheets are read but that sheet does not exist", async () => {
    const words = await refusal({ kinds: ["sheet", "viewport", "view"] }, "M-999");
    expect(words).toBe('Sheet "M-999" was not found.');
  });

  it.each(["sheet-m101", " m-101 ", "mechanical plan"])("renders a sheet read by %s", async (ref) => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "view"] },
      parameters: {},
      run(ctx) {
        documents.renderSheet(ctx, ref);
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sheet-reads-render" });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;
    expect(output.renders).toHaveLength(1);
    expect(output.renders![0]!.targetId).toBe("sheet-m101");
  });
});
