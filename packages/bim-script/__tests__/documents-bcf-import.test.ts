/**
 * @jest-environment node
 *
 * #2273 import slice through the kit: documents.previewBcfImport reads a BCF
 * file (bytes, base64 or a data: URI) against the whole working model and
 * changes nothing; documents.applyBcfImport queues the same plan's questions
 * and replies as edits. Partial or area-only reads, unknown option keys, an
 * empty topic list, unknown topic GUIDs and text that isn't base64 are
 * refused in words.
 */
import { runInNewContext } from "node:vm";
import { writeBcf } from "@permitzip/bim-ifc";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src/index";
import { bcfFileBytes } from "../src/kit-bcf";

function runCmd(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, cmd, { actorId: "u-1", actor: { id: "u-1", name: "A. Asker", kind: "human" }, at: "2026-12-01T09:00:00.000Z" }));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
  return r.model;
}

function makeModel(): ModelState {
  let m: ModelState = { modelId: "script-bcf-import", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = runCmd(m, { type: "add_question", questions: [{ questionId: "q-1", number: "Q-1", text: "Is this level 1?", askOf: "Architect", anchor: { elementIds: ["lvl-1"] } }] } as Command);
  return runCmd(m, { type: "reply_question", questionId: "q-1", text: "Checking." } as Command);
}

async function run(body: (ctx: ScriptContext) => void, opts: { kinds?: string[]; model?: ModelState; areaOnly?: boolean } = {}) {
  const script = defineScript({ kind: "layout", reads: opts.kinds ? { kinds: opts.kinds } : { all: true }, parameters: {}, run: body });
  const slice = sliceModel(opts.model ?? makeModel(), script.manifest.reads, [], []);
  const out = await runScript(script, { slice: opts.areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: `bcf-import-${Math.random()}` });
  if (out.kind === "branch_action") throw new Error("Expected a layout output.");
  return out;
}

const model = makeModel();
const file = writeBcf({ model, project: { id: model.modelId, name: "Script" }, timeStamp: "2026-12-27T09:00:00Z" }).bytes;
const base64 = Buffer.from(file).toString("base64");

describe("#2273 documents.previewBcfImport / applyBcfImport", () => {
  it("decodes bytes, base64 (with line breaks) and a data: URI to the same bytes, and refuses what isn't base64", () => {
    const wrapped = base64.replace(/(.{76})/g, "$1\n");
    for (const given of [file, base64, wrapped, `data:application/octet-stream;base64,${base64}`]) expect(Buffer.from(bcfFileBytes(given, "t")).equals(Buffer.from(file))).toBe(true);
    expect(() => bcfFileBytes("not base64!", "t")).toThrow("isn't base64");
    expect(() => bcfFileBytes("", "t")).toThrow("empty file");
    expect(() => bcfFileBytes("data:text/plain,hello", "t")).toThrow("only when it carries base64");
    expect(() => bcfFileBytes(42, "t")).toThrow("as bytes");
    expect(() => bcfFileBytes("A".repeat(12_000_000), "t")).toThrow("at most");
  });

  it("accepts a sliced Uint8Array constructed inside the script VM for preview and apply", async () => {
    const view: Uint8Array = runInNewContext("new Uint8Array([0, ...bytes, 0]).subarray(1, bytes.length + 1)", { bytes: Array.from(file) });
    expect(view).not.toBeInstanceOf(Uint8Array);
    const result = await run((ctx) => {
      const preview = documents.previewBcfImport(ctx, view);
      const actual = documents.applyBcfImport(ctx, view);
      ctx.report("plan", [preview.topics.length, actual.created.length, actual.replies]);
    });
    expect(result.report?.[0]?.value).toEqual([1, 0, 0]);
  });

  it("previews our own export as matched with nothing new, and queues nothing", async () => {
    const out = await run((ctx) => {
      const plan = documents.previewBcfImport(ctx, base64);
      ctx.report("plan", plan.topics.map((t) => [t.question?.number, t.action]));
      const applied = documents.applyBcfImport(ctx, base64);
      ctx.report("applied", [applied.created, applied.replies]);
    });
    expect(out.report?.[0]?.value).toEqual([["Q-1", "nothing"]]);
    expect(out.report?.[1]?.value).toEqual([[], 0]);
    expect(out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).toEqual([]);
  });

  it("refuses partial and area-only reads, unknown option keys, an empty or unknown topic list and an unreadable file, in words", async () => {
    await expect(run((ctx) => { documents.previewBcfImport(ctx, base64); }, { kinds: ["question"] })).rejects.toThrow("needs the whole model");
    await expect(run((ctx) => { documents.previewBcfImport(ctx, base64); }, { areaOnly: true })).rejects.toThrow("needs the whole model");
    await expect(run((ctx) => { documents.previewBcfImport(ctx, base64, { project: "x" } as never); })).rejects.toThrow("project");
    await expect(run((ctx) => { documents.applyBcfImport(ctx, base64, { topics: [] }); })).rejects.toThrow("name at least one topic GUID");
    await expect(run((ctx) => { documents.applyBcfImport(ctx, base64, { topics: ["00000000-0000-4000-8000-000000000000"] }); })).rejects.toThrow("has no topic 00000000-0000-4000-8000-000000000000");
    await expect(run((ctx) => { documents.previewBcfImport(ctx, base64, { projectId: " " }); })).rejects.toThrow("projectId");
    await expect(run((ctx) => { documents.previewBcfImport(ctx, Buffer.from("just text").toString("base64")); })).rejects.toThrow("can't read that file");
  });
});
