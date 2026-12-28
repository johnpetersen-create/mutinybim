/**
 * @jest-environment node
 *
 * #2273 on the script side: documents.bcfTopics and documents.exportModel
 * format "bcf". The preview refuses what the file would (an empty list, an
 * unknown question, a model with no questions), refuses a scope or a
 * questions list where it can't apply, and refuses a partial read that could
 * leave an answer, a reply or a saved view out of a topic unseen. Numbers are
 * sent as question ids, so renumbering after approval can't change the file.
 */
import { readStoredZip, writeBcf } from "@permitzip/bim-ifc";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src/index";

function runCmd(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, cmd, { actorId: "u-1", actor: { id: "u-1", name: "A. Asker", kind: "human" }, at: "2026-12-01T09:00:00.000Z" }));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
  return r.model;
}

function makeModel(withQuestion = true): ModelState {
  let m: ModelState = { modelId: "script-bcf", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  if (withQuestion) m = runCmd(m, { type: "add_question", questions: [{ questionId: "q-1", number: "Q-1", text: "Is this level 1?", askOf: "Architect", anchor: { elementIds: ["lvl-1"] } }] } as Command);
  return m;
}

const ALL_KINDS = ["question", "question_answer", "question_reply", "view", "sheet"];

async function run(body: (ctx: ScriptContext) => void, opts: { kinds?: string[]; model?: ModelState; areaOnly?: boolean } = {}) {
  const script = defineScript({ kind: "layout", reads: opts.kinds ? { kinds: opts.kinds } : { all: true }, parameters: {}, run: body });
  const slice = sliceModel(opts.model ?? makeModel(), script.manifest.reads, [], []);
  const out = await runScript(script, { slice: opts.areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: `bcf-${Math.random()}` });
  if (out.kind === "branch_action") throw new Error("Expected a layout output.");
  return out;
}

describe("#2273 documents.exportModel bcf", () => {
  it("keeps IFC evidence, CAD reference ZIPs and BCF question lists separate in one script", async () => {
    const model = runCmd(makeModel(), { type: "create_sheet", sheetId: "s", number: "S1", name: "Site" });
    const out = await run((ctx) => {
      documents.exportModel(ctx, { format: "dwg", scope: { sheet: "S1" }, zip: true });
      documents.exportModel(ctx, { format: "bcf", questions: ["Q-1"] });
      documents.exportModel(ctx, { format: "ifc", recordEvidenceIds: ["lvl-1"] });
    }, { model });
    expect(out.exports).toMatchObject([
      { target: "dwg", scope: { kind: "sheet", sheetId: "s" }, zip: true },
      { target: "bcf", questions: ["q-1"] },
      { target: "ifc", recordEvidenceIds: ["lvl-1"] },
    ]);
    expect(out.exports?.[0]).not.toHaveProperty("questions");
    expect(out.exports?.[1]).not.toHaveProperty("zip");
    expect(out.exports?.[1]).not.toHaveProperty("recordEvidenceIds");
    expect(out.exports?.[2]).not.toHaveProperty("questions");
  });

  it.each(["bcf", "glb", "dwg"])("uses the same IFC evidence scope refusal for %s through either export API", async (format) => {
    const error = "Record evidence applies only to a full IFC export or an IFC element selection.";
    const recordEvidenceIds = ["lvl-1"];
    await expect(run((ctx) => {
      documents.exportModel(ctx, { format, recordEvidenceIds });
    })).rejects.toThrow(error);
    await expect(run((ctx) => {
      ctx.export({ target: format, scope: { kind: "model" }, label: "Evidence", recordEvidenceIds });
    })).rejects.toThrow(error);
  });

  it("queues one bcf export naming the questions by id, and bcfTopics reads the same plan", async () => {
    const out = await run((ctx) => {
      ctx.report("topics", documents.bcfTopics(ctx).map((t) => t.title));
      documents.exportModel(ctx, { format: "bcf", questions: ["Q-1"] });
    });
    expect(out.exports).toEqual([expect.objectContaining({ target: "bcf", scope: { kind: "model" }, questions: ["q-1"] })]);
    expect(out.report?.[0]?.value).toEqual(["Q-1 Is this level 1?"]);
    const all = await run((ctx) => { documents.exportModel(ctx, { format: "bcf" }); });
    expect(all.exports?.[0]).not.toHaveProperty("questions");
  });

  it("refuses a misspelled filter instead of reading every question", async () => {
    await expect(run((ctx) => { documents.bcfTopics(ctx, { questons: ["Q-1"] } as never); }))
      .rejects.toThrow(/Unknown documents\.bcfTopics option "questons".*did you mean "questions"/);
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf", questons: ["Q-1"] } as never); }))
      .rejects.toThrow(/Unknown documents\.exportModel option "questons".*did you mean "questions"/);
  });

  it("refuses an empty list, an unknown question, a model with none, a scope and questions on another format", async () => {
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf", questions: [] }); })).rejects.toThrow("Name at least one question");
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf", questions: ["Q-7"] }); })).rejects.toThrow('No question in this model is "Q-7"');
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf" }); }, { model: makeModel(false) })).rejects.toThrow("This model has no questions");
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf", scope: { level: "Level 1" } }); })).rejects.toThrow("leave scope out");
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "ifc", questions: ["Q-1"] }); })).rejects.toThrow('questions is for format "bcf" only');
  });

  it("refuses a read that leaves replies or views out, naming the kinds to add", async () => {
    await expect(run((ctx) => { documents.bcfTopics(ctx); }, { kinds: ["question"] })).rejects.toThrow('"question_answer", "question_reply", "view"');
    await expect(run((ctx) => { documents.exportModel(ctx, { format: "bcf" }); }, { kinds: ["question", "question_answer", "question_reply"] })).rejects.toThrow('Add "view", "sheet" to reads.kinds');
  });

  it("refuses to call an unread subject deleted: a read of the question kinds alone can't tell", async () => {
    await expect(run((ctx) => { documents.bcfTopics(ctx); }, { kinds: ALL_KINDS })).rejects.toThrow("can't tell whether these subject elements were deleted or only not read: lvl-1");
    // With everything read, a subject that really is gone is named as missing.
    const gone = run((ctx) => { ctx.report("missing", documents.bcfTopics(ctx)[0]!.missingElementIds); }, { model: (() => { const m = makeModel(); const { "lvl-1": _lvl, ...rest } = m.elements; return { ...m, elements: rest as ModelState["elements"] }; })() });
    await expect(gone.then((o) => o.report?.[0]?.value)).resolves.toEqual(["lvl-1"]);
  });
});

it("rejects both preview and export when sheets or the rest of the model are outside the read", async () => {
  const drawn = runCmd(makeModel(false), { type: "create_sheet", sheetId: "a1", number: "A-101", name: "Floor plan", titleBlock: "iso_a1_mutinybim" });
  const model = runCmd(drawn, { type: "add_question", questions: [{ questionId: "q-1", text: "Which plan?", askOf: "Team",
    anchor: { elementIds: ["lvl-1"], documentRefs: [{ kind: "sheet", id: "a1" }] } }] } as Command);
  const complete = await run((ctx) => { ctx.report("description", documents.bcfTopics(ctx)[0]?.description); }, { model });
  expect(complete.report?.[0]?.value).toContain("sheet A-101 Floor plan");
  for (const body of [
    (ctx: ScriptContext) => { documents.bcfTopics(ctx); },
    (ctx: ScriptContext) => { documents.exportModel(ctx, { format: "bcf" }); },
    (ctx: ScriptContext) => { ctx.export({ target: "bcf", scope: { kind: "model" }, label: "Topics" }); },
  ]) {
    await expect(run(body, { model, kinds: ["question", "question_answer", "question_reply", "view", "level"] })).rejects.toThrow('Add "sheet"');
    await expect(run(body, { model, areaOnly: true })).rejects.toThrow("without a level or zone");
  }
});

it("requires a pin's level and all geometry for a legacy 3D crop, matching the archived pin and camera", async () => {
  let saved = runCmd(makeModel(false), { type: "create_level", levelId: "roof", name: "High roof", elevationMm: 30_000 });
  saved = runCmd(saved, { type: "create_element", elementId: "wall", kind: "wall", levelId: "roof",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { heightMm: 8000, thicknessMm: 200 } } as Command);
  saved = runCmd(saved, { type: "create_view", viewId: "v", name: "Look", viewType: "three_d",
    crop: { min: { x: 0, y: 0 }, max: { x: 10_000, y: 8000 } } } as Command);
  saved = runCmd(saved, { type: "add_question", questions: [{ questionId: "pin", number: "Q-3", text: "Review this?", askOf: "Team",
    anchor: { point: { levelId: "lvl-1", position: { x: 120, y: 390 } }, documentRefs: [{ kind: "view", id: "v" }] } }] } as Command);
  const view = saved.elements.v;
  if (view?.kind !== "view") throw new Error("Expected the saved 3D view");
  const model = { ...saved, elements: { ...saved.elements, v: { ...view, props: {} } } };
  const preview = (ctx: ScriptContext) => {
    const topic = documents.bcfTopics(ctx)[0]!;
    ctx.report("pin", topic.description);
    ctx.report("eye", topic.viewpoint?.camera.point ?? []);
  };
  const complete = await run(preview, { model });
  const archive = writeBcf({ model, project: { id: "site", name: "Test" }, timeStamp: "2026-12-26T12:34:56Z" });
  const files = readStoredZip(archive.bytes);
  const text = (file: string) => new TextDecoder().decode(files.get(archive.topics[0]!.topicGuid + "/" + file));
  const description = complete.report?.[0]?.value;
  expect(description).toContain("Pin on Level 1");
  expect(text("markup.bcf").replaceAll("&quot;", '"')).toContain(description);
  const eye = complete.report?.[1]?.value;
  if (!Array.isArray(eye) || eye.length !== 3) throw new Error("Expected a camera");
  expect(text("viewpoint.bcfv")).toContain(`<CameraViewPoint><X>${eye[0]}</X><Y>${eye[1]}</Y><Z>${eye[2]}</Z></CameraViewPoint>`);
  const withLevels = [...ALL_KINDS, "level"];
  for (const body of [preview, (ctx: ScriptContext) => { documents.exportModel(ctx, { format: "bcf" }); },
    (ctx: ScriptContext) => { ctx.export({ target: "bcf", scope: { kind: "model" }, label: "Topics" }); }]) {
    await expect(run(body, { model, kinds: ALL_KINDS })).rejects.toThrow(/pin.*level/i);
    await expect(run(body, { model, kinds: withLevels })).rejects.toThrow(/3D.*read all/i);
    await expect(run(body, { model: saved, kinds: withLevels })).resolves.toBeDefined();
  }
});
