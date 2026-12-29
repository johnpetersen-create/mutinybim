/**
 * @jest-environment node
 *
 * #2273 second step on the script side: check findings as BCF 3.0 topics with
 * documents.bcfFindingTopics and documents.exportModel format "bcf" and
 * findings. A finding from checks.clashes is sent as it is: its point turns
 * from feet into model millimetres (a legacy 0, 0, 0 is no point), its fix hint
 * into text. The preview refuses what the file would, and the request the
 * host gets writes the same topics.
 */
import { readStoredZip, writeBcf } from "@permitzip/bim-ifc";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src/index";

function runCmd(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, cmd, { actorId: "u-1", actor: { id: "u-1", name: "A. Asker", kind: "human" }, at: "2026-12-01T09:00:00.000Z" }));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
  return r.model;
}

function makeModel(): ModelState {
  let m: ModelState = { modelId: "script-bcf-findings", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  const wall = (id: string, start: { x: number; y: number }, end: { x: number; y: number }) =>
    ({ version: 1, authoredRev: {}, id, kind: "wall", start, end, thickness: 200, height: 3000, wallType: "Partition", partition: { level: "lvl-1", zone: "Z1", discipline: "architecture" } }) as unknown as ModelState["elements"][string];
  return { ...m, elements: { ...m.elements, "w-1": wall("w-1", { x: 0, y: 0 }, { x: 6000, y: 0 }), "w-2": wall("w-2", { x: 3000, y: -2000 }, { x: 3000, y: 2000 }) } };
}

/** Two findings as checks.clashes gives them: feet, a fix hint, one with a point and one with the legacy 0, 0, 0. */
const CLASH = { id: "clash-hard:w-1|w-2", rule: "clash-hard", severity: "error", elementIds: ["w-1", "w-2"], at: { level: "Level 1", x_ft: 9.8, y_ft: 0, z_ft: 4.9 }, message: "Wall w-1 crosses wall w-2", fix: { tool: "bim_edit", hint: "Join the walls or move one." } } as const;
const NO_POINT = { id: "clearance-front:w-2", rule: "clearance-front", severity: "warning", elementIds: ["w-2"], at: { level: "Level 1", x_ft: 0, y_ft: 0, z_ft: 15 }, message: "Wall w-2 blocks a working space" } as const;

async function run(body: (ctx: ScriptContext) => void, opts: { kinds?: string[]; model?: ModelState } = {}) {
  const script = defineScript({ kind: "layout", reads: opts.kinds ? { kinds: opts.kinds } : { all: true }, parameters: {}, run: body });
  const slice = sliceModel(opts.model ?? makeModel(), script.manifest.reads, [], []);
  const out = await runScript(script, { slice, values: {}, scriptHash: `bcf-findings-${Math.random()}` });
  if (out.kind === "branch_action") throw new Error("Expected a layout output.");
  return out;
}

describe("#2273 documents.exportModel bcf with findings", () => {
  it("queues the findings in millimetres, and bcfFindingTopics reads the same topics", async () => {
    const out = await run((ctx) => {
      ctx.report("topics", documents.bcfFindingTopics(ctx, [CLASH, NO_POINT]).map((t) => ({ title: t.title, type: t.topicType, priority: t.priority, aimedAt: t.viewpoint?.aimedAt ?? null })));
      documents.exportModel(ctx, { format: "bcf", findings: [CLASH, NO_POINT], fileName: "clashes.bcf" });
    });
    expect(out.report?.[0]?.value).toEqual([
      { title: "Wall w-1 crosses wall w-2", type: "Clash", priority: "Error", aimedAt: "clash point" },
      { title: "Wall w-2 blocks a working space", type: "Clearance", priority: "Warning", aimedAt: "elements" },
    ]);
    const req = out.exports?.[0];
    expect(req).toMatchObject({ target: "bcf", scope: { kind: "model" }, fileName: "clashes.bcf" });
    expect(req).not.toHaveProperty("questions");
    expect(req?.findings).toHaveLength(2);
    expect(req?.findings?.[0]).toEqual({ id: CLASH.id, rule: "clash-hard", severity: "error", message: CLASH.message, elementIds: ["w-1", "w-2"], level: "Level 1", point: { x: 9.8 * 304.8, y: 0, z: 4.9 * 304.8 }, fixHint: "Join the walls or move one." });
    expect(req?.findings?.[1]).not.toHaveProperty("point");

    // The host writes the same topics from the request.
    const model = makeModel();
    const written = writeBcf({ model, project: { id: model.modelId, name: "t" }, timeStamp: "2026-12-28T09:00:00Z", findings: req!.findings! });
    expect(written.findingTopics.map((t) => [t.findingId, t.components.map((c) => c.elementId)])).toEqual([[CLASH.id, ["w-1", "w-2"]], [NO_POINT.id, ["w-2"]]]);
    expect([...readStoredZip(written.bytes).keys()].filter((n) => n.endsWith("viewpoint.bcfv"))).toHaveLength(2);
  });

  it("refuses what the file can't hold, in words", async () => {
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf", findings: [] }); })).rejects.toThrow(/1 to 500 check findings/);
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf", findings: [CLASH], questions: ["Q-1"] }); })).rejects.toThrow(/questions or findings, not both/);
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "ifc", findings: [CLASH] }); })).rejects.toThrow(/findings is for format "bcf" only/);
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf", findings: [CLASH, CLASH] }); })).rejects.toThrow(/listed twice/);
    await expect(run((ctx) => { documents.bcfFindingTopics(ctx, [{ ...CLASH, id: "" }]); })).rejects.toThrow(/isn't a check finding/);
    // A partial read can't tell a deleted element from an unread one.
    await expect(run((ctx) => { documents.bcfFindingTopics(ctx, [CLASH]); }, { kinds: ["level"] })).rejects.toThrow(/needs the whole model/);
    // ctx.export checks the findings where they come in, too.
    await expect(run((ctx) => { ctx.export({ target: "bcf", scope: { kind: "model" }, label: "x", findings: [{ id: "x" }] as never }); })).rejects.toThrow(/ctx.export findings/);
  });

  it("rejects repeated topic ids after trimming in direct export preview", async () => {
    const one = { id: "clash-42", rule: CLASH.rule, severity: CLASH.severity, message: CLASH.message, elementIds: ["w-1"] };
    await expect(run((ctx) => {
      ctx.export({ target: "bcf", scope: { kind: "model" }, label: "x", findings: [one, { ...one, id: " clash-42 ", elementIds: ["w-2"] }] });
    })).rejects.toThrow(/clash-42 is listed twice/);
    const out = await run((ctx) => {
      ctx.export({ target: "bcf", scope: { kind: "model" }, label: "x", findings: [one, { ...one, id: " clash-43 " }] });
    });
    expect(out.exports?.[0]?.findings?.map((f) => f.id)).toEqual(["clash-42", "clash-43"]);
  });

  it("names an element the model no longer has, never dropping it", async () => {
    const out = await run((ctx) => {
      ctx.report("t", documents.bcfFindingTopics(ctx, [{ ...CLASH, elementIds: ["w-1", "w-gone"] }]).map((t) => ({ ids: t.elementIds, missing: t.missingElementIds })));
    });
    expect(out.report?.[0]?.value).toEqual([{ ids: ["w-1"], missing: ["w-gone"] }]);
  });
});
