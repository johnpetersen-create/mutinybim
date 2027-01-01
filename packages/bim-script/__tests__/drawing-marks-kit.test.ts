// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What a plan says about what is on it: the trade a part prints as (#326), a
 * hot water return beside its supply (#327), notes near a crop (#328) and a
 * run's own labels moved in one view (#329). Each is read off the sheet, in
 * SVG and in the PDF's own text.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, builtinPartType, buildSheetSceneFor, buildViewScene, DEFAULT_SETTINGS, executeCommand, sceneToSvg, withUpgradePolicy, type Command, type ModelState, type RunFitting, type RunSegment, type SheetScene, type ViewElement } from "@permitzip/bim-kernel";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { serverProtocol } from "@permitzip/bim-sync";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { defineScript, documents, equipment, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const { mm, in: inch } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, model));
}
const PLAN = { level: "L1", scale: 50, cropView: true, detailLevel: "coarse" } as const;
function build(commands: readonly Command[] = []): ModelState {
  const empty: ModelState = { modelId: "drawing-marks", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return apply(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_view", viewId: "plan", name: "Plumbing plan", viewType: "floor_plan", props: { ...PLAN, discipline: "plumbing" } },
    { type: "create_view", viewId: "other", name: "Coordination plan", viewType: "floor_plan", props: { ...PLAN, discipline: "mechanical" } },
    ...["plan", "other"].map((viewId): Command => ({ type: "set_view_crop", viewId, crop: { min: { x: 0, y: 0 }, max: { x: 12000, y: 8000 } } })),
    { type: "create_sheet", sheetId: "p-101", number: "P-101", name: "Plan" },
    { type: "place_viewport", viewportId: "vp", sheetId: "p-101", viewId: "plan", center: { x: 300, y: 300 } },
    { type: "create_sheet", sheetId: "m-101", number: "M-101", name: "Plan" },
    { type: "place_viewport", viewportId: "vp2", sheetId: "m-101", viewId: "other", center: { x: 300, y: 300 } },
    ...commands,
  ]);
}
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const before = JSON.stringify(model);
  const script = defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("done", true); } });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "drawing-marks" });
  expect(JSON.stringify(model)).toBe(before);
  return out.kind === "edits" ? apply(model, out.batches.flatMap((b) => b.commands)) : model;
}
const refused = (model: ModelState, body: (ctx: ScriptContext) => void) => expect(run(model, body)).rejects;

const viewOf = (m: ModelState, id: string): ViewElement => {
  const v = m.elements[id];
  if (v?.kind !== "view") throw new Error(`no view ${id}`);
  return v;
};
const sheet = (m: ModelState, id = "p-101") => buildSheetSceneFor(m, id, { projectName: "Test" });
const wordsOf = (m: ModelState, id = "p-101") => sheet(m, id).primitives.flatMap((p) => (p.kind === "text" ? [p] : []));
/** Every string the PDF sets, with where it starts (pt from the page's lower left). An embedded font's glyphs are read back through its own Unicode map. */
async function pdfWords(m: ModelState, id = "p-101"): Promise<{ text: string; x: number; y: number }[]> {
  const pdf = await renderSheetPdf(sheet(m, id), { title: id, modelRevision: 1, snapshotSha256: "0".repeat(64), renderer: "test" });
  const doc = await PDFDocument.load(pdf.bytes);
  const page = doc.getPage(0).node;
  const read = (stream: PDFRawStream) => new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode());
  const letters = new Map<string, Map<string, string>>();
  for (const [name, ref] of page.Resources()?.lookup(PDFName.of("Font"), PDFDict).entries() ?? []) {
    const map = doc.context.lookup(ref, PDFDict).lookup(PDFName.of("ToUnicode"));
    if (map instanceof PDFRawStream) letters.set(name.asString(), new Map([...read(map).matchAll(/<([0-9a-fA-F]{4})>\s*<([0-9a-fA-F]{4})>/g)].map((g) => [(g[1] ?? "").toLowerCase(), String.fromCharCode(parseInt(g[2] ?? "", 16))])));
  }
  const contents = page.Contents();
  const refs = contents && "asArray" in contents ? contents.asArray() : contents ? [contents] : [];
  return refs.flatMap((r) => {
    const stream = r instanceof PDFRawStream ? r : doc.context.lookup(r);
    if (!(stream instanceof PDFRawStream)) return [];
    return [...read(stream).matchAll(/(\/\S+) [\d.]+ Tf[^<]*? ([-\d.]+) ([-\d.]+) Tm[^<]*?<([0-9A-Fa-f]*)> Tj/g)].map((t) => {
      const map = letters.get(t[1] ?? "");
      const codes = (t[4] ?? "").match(map ? /.{4}/g : /../g) ?? [];
      return { x: Number(t[2]), y: Number(t[3]), text: codes.map((h) => (map ? map.get(h.toLowerCase()) ?? "?" : String.fromCharCode(parseInt(h, 16)))).join("") };
    });
  });
}
const notesOf = (scene: SheetScene) => (scene.textBlocks ?? []).map((b) => b.layout.lines.map((l) => l.pieces.map((piece) => piece.text).join("")).join(" "));
const svg = (m: ModelState, id = "p-101") => sceneToSvg(sheet(m, id));
const pipes = (m: ModelState, systemId: string) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.systemId === systemId);
const takeoffOf = (m: ModelState): RunFitting => {
  const f = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host !== undefined);
  if (!f) throw new Error("no takeoff");
  return f;
};
const water = (ctx: ScriptContext, id: string, kind: string, y: number, from = 1000, to = 11000) =>
  routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id, kind }, height: mm(2700), points: [at(from, y), at(to, y)], id: `${id}-run` });

describe("the trade a placed part prints as (#326)", () => {
  const BOOSTER = "builtin:plumbing-booster-pump@1";
  const place = (ctx: ScriptContext) => equipment.place(ctx, { level: "L1", type: BOOSTER, definition: builtinPartType(BOOSTER)?.definition, at: at(5000, 5000), height: mm(500), id: "booster", mark: "BP-1", discipline: "mechanical" });
  /** How its body and mark print. Its service clearance is dashed grey in every view. */
  const tones = (m: ModelState, view: string) => new Set(buildViewScene(m, view).scene.primitives.flatMap((p) => (p.kind === "circle" || (p.kind === "text" && p.text === "BP-1") ? [p.tone ?? "ink"] : [])));

  it("prints a mechanical booster grey on the plumbing plan, then in full once it is plumbing, and back", async () => {
    const before = await run(build(), (ctx) => { place(ctx); });
    expect(tones(before, "plan")).toEqual(new Set(["halftone"]));
    const after = await run(before, (ctx) => { expect(equipment.setDiscipline(ctx, { parts: "booster", discipline: "plumbing" })).toEqual(["booster"]); });
    expect(tones(after, "plan")).toEqual(new Set(["ink"]));
    expect(tones(after, "other")).toEqual(new Set(["halftone"]));
    expect(svg(after)).not.toBe(svg(before));
    const [was, is] = [before.elements.booster, after.elements.booster];
    expect(is).toEqual({ ...was, version: is?.version, authoredRev: is?.authoredRev, partition: { ...was?.partition, discipline: "plumbing" } });
    for (const [id, el] of Object.entries(before.elements)) if (id !== "booster") expect(after.elements[id]).toEqual(el);
  });

  it("refuses a trade its water ports rule out, one nobody knows, a pipe, and no change", async () => {
    const m = await run(build(), (ctx) => { place(ctx); water(ctx, "cw", "domestic_cold_water", 2000); });
    const set = (parts: string, discipline: string | null) => refused(m, (ctx) => { equipment.setDiscipline(ctx, { parts, discipline }); });
    await set("booster", "fire_sprinkler").toThrow(/BP-1 can't belong to/);
    await set("booster", "architecture").toThrow(/BP-1 can't belong to/);
    await set("booster", "no_such_trade").toThrow();
    await set("booster", "mechanical").toThrow(/already/i);
    await set(pipes(m, "cw")[0]?.id ?? "", "plumbing").toThrow();
    await set("nothing", "plumbing").toThrow();
  });

  it("one view can print it in full and leave the part alone", async () => {
    const before = await run(build(), (ctx) => { place(ctx); });
    const category = "mep.pipe_accessory";
    const after = apply(before, [{ type: "set_view_properties", viewId: "plan", props: { categoryOverrides: { [category]: { halftone: false } } } }]);
    expect(tones(after, "plan")).toEqual(new Set(["ink"]));
    expect(after.elements.booster).toBe(before.elements.booster);
  });
});

describe("a return drawn on its supply's system (#327)", () => {
  const drawn = () => run(build(), (ctx) => {
    water(ctx, "hw", "domestic_hot_water", 3000);
    routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: { id: "hw", kind: "domestic_hot_water" }, from: { kind: "run_branch", segmentId: "hw-run-s1" }, height: mm(2700), points: [at(4000, 3000), at(4000, 6000), at(10000, 6000)], id: "back" });
  });
  const hwr = { id: "hwr", kind: "domestic_hot_water_return", name: "Hot water return" };

  it("prints HWR beside HW in SVG and PDF, dashed its own way, still joined, with nothing moved", async () => {
    const before = await drawn();
    expect(wordsOf(before).some((w) => w.text === "HWR")).toBe(false);
    const after = await run(before, (ctx) => {
      const { systemId, elementIds } = routes.setBranchSystem(ctx, { takeoff: takeoffOf(before).id, system: hwr });
      expect(systemId).toBe("hwr");
      expect(elementIds.length).toBeGreaterThanOrEqual(4);
    });
    const printed = new Set(wordsOf(after).map((w) => w.text));
    expect(printed.has("HW") && printed.has("HWR")).toBe(true);
    expect(svg(after)).toContain(">HWR<");
    const pdf = (await pdfWords(after)).map((w) => w.text);
    expect(pdf).toEqual(expect.arrayContaining(["HW", "HWR"]));
    const dashes = (m: ModelState) => new Set(buildViewScene(m, "plan").scene.primitives.flatMap((p) => ("dash" in p && p.dash ? [JSON.stringify(p.dash)] : [])));
    expect(dashes(after).size).toBeGreaterThan(dashes(before).size);
    expect(takeoffOf(after).host).toEqual(takeoffOf(before).host);
    for (const s of pipes(after, "hwr")) {
      const was = before.elements[s.id];
      expect(was?.kind === "run_segment" && [was.start, was.end, was.size]).toEqual([s.start, s.end, s.size]);
    }
    expect(pipes(after, "hw").length).toBe(pipes(before, "hw").length - pipes(after, "hwr").length);
    const engine = new LintEngine(activeLintRules());
    engine.build(after);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.severity === "error" && f.elementIds.some((id) => id === "hwr" || after.elements[id]?.kind === "run_fitting")).map((f) => f.message)).toEqual([]);
    const back = await run(after, (ctx) => { routes.setBranchSystem(ctx, { takeoff: takeoffOf(after).id, system: { id: "hw", kind: "domestic_hot_water" } }); });
    expect(pipes(back, "hwr")).toEqual([]);
  });

  it("refuses drainage, cold water, a second hot water system and a pipe that isn't a takeoff", async () => {
    const m = await drawn();
    const to = (system: { id: string; kind: string }, takeoff: string = takeoffOf(m).id) => refused(m, (ctx) => { routes.setBranchSystem(ctx, { takeoff, system }); });
    await to({ id: "s", kind: "sanitary" }).toThrow(/sanitary/i);
    await to({ id: "cw", kind: "domestic_cold_water" }).toThrow(/cold water/i);
    await to({ id: "hw2", kind: "domestic_hot_water" }).toThrow(/same thing/);
    await to(hwr, "hw-run-s1").toThrow(/isn't a fitting/);
  });

  it("takes the branch as drawn, and refuses a run that leaves nothing", async () => {
    const m = await run(build(), (ctx) => {
      const pipe = { level: "L1", domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: { id: "hw", kind: "domestic_hot_water" }, height: mm(2700) } as const;
      const main = routes.along(ctx, { ...pipe, points: [at(1000, 3000), at(11000, 3000)] });
      const back = routes.branch(ctx, { ...pipe, trunk: main.segment(1), points: [at(4000, 3000), at(4000, 6000)] });
      routes.setBranchSystem(ctx, { takeoff: back, system: hwr });
      expect(() => routes.setBranchSystem(ctx, { takeoff: main, system: hwr })).toThrow(/doesn't leave a trunk/);
    });
    expect(pipes(m, "hwr")).toHaveLength(1);
  });

  it("refuses a branch that comes back to its trunk", async () => {
    const loop = await run(await run(build(), (ctx) => { water(ctx, "hw", "domestic_hot_water", 3000); }), (ctx) => {
      const pipe = { level: "L1", domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: { id: "hw", kind: "domestic_hot_water" }, height: mm(2700), from: { kind: "run_branch", segmentId: "hw-run-s1" } } as const;
      const out = routes.along(ctx, { ...pipe, points: [at(3000, 3000), at(3000, 6000), at(5500, 6000)], id: "back" });
      routes.along(ctx, { ...pipe, points: [at(8000, 3000), at(8000, 6000), at(5500, 6000)], to: routes.atRunEnd(out.segment(2), "end"), id: "home" });
    });
    await refused(loop, (ctx) => { routes.setBranchSystem(ctx, { takeoff: takeoffOf(loop).id, system: hwr }); }).toThrow(/comes back/);
  });
});

describe("notes on a plan (#328)", () => {
  const note = (id: string, x: number, y: number, extra: object = {}): Command => ({ type: "create_text_note", itemId: id, ownerId: "plan", at: { x, y }, width: 60, paragraphs: [{ runs: [{ text: `NOTE ${id.toUpperCase()}` }] }], ...extra } as Command);
  const prints = (m: ModelState, text: string, id = "p-101") => notesOf(sheet(m, id)).some((w) => w.includes(text));

  it("prints a note whose words are in the crop though its box runs past it, in the view, SVG and PDF, and only there", async () => {
    const m = build([note("mid", 4000, 4000), note("low", 4000, 300), note("right", 11000, 4000)]);
    const drawn = notesOf(buildViewScene(m, "plan").scene);
    const pdf = (await pdfWords(m)).map((w) => w.text).join("|");
    for (const text of ["NOTE MID", "NOTE LOW", "NOTE RIGHT"]) {
      expect(drawn.join("|")).toContain(text);
      expect(svg(m)).toContain(text.replace(" ", "\u00a0"));
      expect(pdf).toContain(text);
      expect(prints(m, text, "m-101")).toBe(false);
    }
  });

  it("leaves out a note hidden by its id, in that view, and prints it again", async () => {
    const m = build([note("mid", 4000, 4000), note("two", 4000, 6000)]);
    const hid = await run(m, (ctx) => { documents.setView(ctx, "plan", { hideElements: ["mid"] }); });
    expect([prints(hid, "NOTE MID"), prints(hid, "NOTE TWO")]).toEqual([false, true]);
    expect(svg(hid)).not.toContain('data-note-id="mid"');
    expect((await pdfWords(hid)).map((w) => w.text).join("|")).not.toContain("NOTE MID");
    expect(prints(await run(hid, (ctx) => { documents.setView(ctx, "plan", { hideElements: [] }); }), "NOTE MID")).toBe(true);
  });

  it("crops a note wholly outside, says so, and prints it when notes may reach past the crop", () => {
    const m = build([note("mid", 4000, 4000), note("far", 30000, 4000)]);
    expect([prints(m, "NOTE MID"), prints(m, "NOTE FAR")]).toEqual([true, false]);
    const found = (model: ModelState) => {
      const engine = new LintEngine(activeLintRules());
      engine.build(model);
      return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "annotation-lost-anchor").map((f) => f.elementIds[0]);
    };
    expect(found(m)).toEqual(["far"]);
    expect(found(apply(m, [{ type: "set_view_properties", viewId: "plan", props: { hiddenElementIds: ["far"] } }]))).toEqual([]);
  });
});

describe("a run's own labels moved in one view (#329)", () => {
  const model = () => run(build(), (ctx) => { water(ctx, "cw", "domestic_cold_water", 3000); water(ctx, "hw", "domestic_hot_water", 4500); });
  const codes = (m: ModelState, text = "CW", id = "p-101") => wordsOf(m, id).filter((w) => w.text === text).map((w) => w.at);
  const runId = "cw-run-s1";

  it("moves one code along its pipe on the view, SVG and PDF, and nothing else", async () => {
    const before = await model();
    const was = codes(before);
    expect(was.length).toBeGreaterThan(1);
    const after = await run(before, (ctx) => { documents.moveRunLabel(ctx, { view: "Plumbing plan", run: runId, code: mm(12), which: 1 }); });
    const is = codes(after);
    expect(is).toHaveLength(was.length);
    expect((is[0]?.x ?? 0) - (was[0]?.x ?? 0)).toBeCloseTo(12, 3);
    expect(is[0]?.y).toBeCloseTo(was[0]?.y ?? NaN, 6);
    expect(is.slice(1)).toEqual(was.slice(1));
    expect(codes(after, "HW")).toEqual(codes(before, "HW"));
    expect(svg(after, "m-101")).toBe(svg(before, "m-101"));
    expect(svg(after)).not.toBe(svg(before));
    const pdf = async (m: ModelState) => (await pdfWords(m)).filter((w) => w.text === "CW").map((w) => w.x);
    const [a, b] = [await pdf(before), await pdf(after)];
    expect((b[0] ?? 0) - (a[0] ?? 0)).toBeCloseTo((12 * 72) / 25.4, 1);
    for (const id of Object.keys(before.elements)) if (id !== "plan") expect(after.elements[id]).toEqual(before.elements[id]);
  });

  it("keeps labels on unread runs when moving another, and refuses incomplete print results", async () => {
    const before = await run(await model(), (ctx) => {
      documents.moveRunLabel(ctx, { view: "plan", run: "hw-run-s1", aside: mm(5) });
    });
    const partial = (body: (ctx: ScriptContext) => void) => {
      const script = defineScript({ kind: "route", reads: { ids: ["plan", runId] }, parameters: {}, run(ctx) { body(ctx); ctx.report("done", true); } });
      const slice = sliceModel(before, script.manifest.reads, [], serverProtocol().features);
      expect(slice.elements["hw-run-s1"]).toBeUndefined();
      return runScript(script, { slice, values: {}, scriptHash: "partial-move" });
    };
    await expect(partial((ctx) => { documents.runLabelMoves(ctx, { view: "plan" }); })).rejects.toThrow(/all: true/);
    const out = await partial((ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: runId, aside: mm(3) }); });
    if (out.kind !== "edits") throw new Error("Expected the label move");
    const after = apply(before, out.batches.flatMap((b) => b.commands));
    expect(viewOf(after, "plan").props?.runLabelMoves).toEqual({
      "hw-run-s1": { aside: { all: 5 } },
      [runId]: { aside: { all: 3 } },
    });
  });

  it("stops at the pipe's end, and goes with the pipe when it is deleted", async () => {
    const moved = await run(await model(), (ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: runId, code: mm(400) }); });
    // The plan's left edge prints at 180 mm on the sheet, so the pipe ends at 180 + 11000 / 50.
    const along = codes(moved).map((p) => p.x);
    expect(along.length).toBeGreaterThan(0);
    expect(Math.max(...along)).toBeLessThan(400);
    expect(Math.max(...along)).toBeGreaterThan(390);
    const drained = apply(moved, [{ type: "delete_elements", ids: [runId] } as never]);
    expect(codes(drained)).toEqual([]);
    expect(codes(await run(drained, (ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: "hw-run-s1", code: mm(3) }); }), "HW").length).toBeGreaterThan(0);
  });

  it("moves the size label on the page and puts both back", async () => {
    const before = await model();
    const size = (m: ModelState) => wordsOf(m).filter((w) => /1"/.test(w.text)).map((w) => w.at);
    if (size(before).length === 0) throw new Error("no size label drawn");
    const after = await run(before, (ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: runId, code: mm(5), size: { right: mm(20), up: mm(8) } }); });
    expect(size(after)).not.toEqual(size(before));
    const back = await run(after, (ctx) => { expect(documents.resetRunLabel(ctx, { view: "plan", run: runId })).toEqual([runId]); });
    expect(svg(back)).toBe(svg(before));
    expect(viewOf(back, "plan").props?.runLabelMoves).toBeUndefined();
  });

  it("reports the first code back in line after only its perpendicular offset returns to zero", async () => {
    const before = await model();
    const moved = await run(before, (ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: runId, aside: mm(7), which: 1 }); });
    expect(codes(moved)).not.toEqual(codes(before));
    const returned = await run(moved, (ctx) => {
      documents.moveRunLabel(ctx, { view: "plan", run: runId, aside: mm(0), which: 1 });
      expect(documents.runLabelMoves(ctx, { view: "plan" })).toEqual([{ runId, label: "code", which: 1, result: "placed" }]);
    });
    expect(codes(returned)).toEqual(codes(before));
    expect(svg(returned, "m-101")).toBe(svg(before, "m-101"));
  });

  it("prints a code off its pipe on the view, SVG and PDF, says what became of it, and puts it back (#415)", async () => {
    const before = await model();
    const was = codes(before);
    const after = await run(before, (ctx) => {
      documents.moveRunLabel(ctx, { view: "plan", run: runId, code: mm(4), aside: mm(9), which: 1 });
      expect(documents.runLabelMoves(ctx, { view: "plan" })).toEqual([{ runId, label: "code", which: 1, result: "placed" }]);
      expect(documents.runLabelMoves(ctx, { view: "Coordination plan" })).toEqual([]);
    });
    const is = codes(after);
    expect(is).toHaveLength(was.length);
    const off = is.find((p) => Math.abs(p.y - (was[0]?.y ?? 0)) > 1);
    expect(off?.x).toBeCloseTo((was[0]?.x ?? NaN) + 4, 3);
    expect(off?.y).toBeCloseTo((was[0]?.y ?? NaN) - 9, 3);
    expect(svg(after, "m-101")).toBe(svg(before, "m-101"));
    const pdf = async (m: ModelState) => (await pdfWords(m)).filter((w) => w.text === "CW").map((w) => w.y).sort((a, b) => b - a);
    const [a, b] = [await pdf(before), await pdf(after)];
    expect(b).toHaveLength(a.length);
    expect((b[0] ?? 0) - (a[0] ?? 0)).toBeCloseTo((9 * 72) / 25.4, 1);
    for (const id of Object.keys(before.elements)) if (id !== "plan") expect(after.elements[id]).toEqual(before.elements[id]);
    // Moving it along again leaves it off its pipe; 0 puts it back in the line.
    const again = await run(after, (ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: runId, code: mm(2), which: 1 }); });
    expect(viewOf(again, "plan").props?.runLabelMoves).toEqual({ [runId]: { code: { "0": 2 }, aside: { "0": 9 } } });
    const inLine = await run(after, (ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: runId, code: mm(0), aside: mm(0), which: 1 }); });
    expect(codes(inLine)).toEqual(was);
    const back = await run(after, (ctx) => { documents.resetRunLabel(ctx, { view: "plan", run: runId }); });
    expect(svg(back)).toBe(svg(before));
  });

  it("says a label put outside the crop doesn't print (#415)", async () => {
    await run(await model(), (ctx) => {
      documents.moveRunLabel(ctx, { view: "plan", run: runId, aside: mm(400), which: 1 });
      expect(documents.runLabelMoves(ctx, { view: "plan" })).toEqual([{ runId, label: "code", which: 1, result: "outside_crop" }]);
      documents.moveRunLabel(ctx, { view: "plan", run: runId, size: { up: mm(400) } });
      expect(documents.runLabelMoves(ctx, { view: "plan" })).toContainEqual({ runId, label: "size", result: "outside_crop" });
    });
  });

  it("refuses a run it can't find, a fitting, a sheet's schedule, and a move of nothing", async () => {
    const m = await model();
    const move = (spec: object) => refused(m, (ctx) => { documents.moveRunLabel(ctx, { view: "plan", run: runId, ...spec }); });
    await move({ run: "gone", code: mm(5) }).toThrow(/isn't in what/);
    await move({ run: "L1", code: mm(5) }).toThrow(/isn't a straight run/);
    await move({}).toThrow(/needs `code`/);
    await move({ code: mm(5), which: 0 }).toThrow(/counts the codes/);
    await move({ code: mm(5000) }).toThrow();
    const direct = executeCommand(m, { type: "set_view_properties", viewId: "plan", props: { runLabelMoves: { gone: { code: { all: 5 } } } } });
    expect(direct.ok).toBe(false);
  });
});
