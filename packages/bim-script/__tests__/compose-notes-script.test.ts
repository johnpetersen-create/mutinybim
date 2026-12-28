/**
 * @jest-environment node
 *
 * `drafting.composeNotes` and `drafting.applyComposition`: a preview that sends no edits, applying as note moves only,
 * a stale proposal refused, lock and only, the plain refusals, and the applied layout the same in scene, SVG and PDF.
 */
import { buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, leaderRoutes, sceneToSvg, withUpgradePolicy, type Command, type ModelState, type Revision, type ViewComposition } from "@permitzip/bim-kernel";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const pt = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

async function build(body: (ctx: ScriptContext, view: string) => unknown, base?: ModelState, options: { ids?: string[]; areaOnly?: boolean } = {}): Promise<{ model: ModelState; reports: readonly { label: string; value: unknown }[]; edits: readonly Command[] }> {
  const start: ModelState = base ?? { modelId: "cn", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: options.ids ? { ids: options.ids } : base ? { ids: Object.keys(base.elements) } : {}, parameters: {},
    run(ctx) {
      const view = base ? "d-1" : drafting.view(ctx, { name: "Jamb", scale: 10, discipline: "architecture", id: "d-1" });
      const out = body(ctx, view);
      if (out !== undefined) ctx.report("out", out);
    },
  });
  const slice = sliceModel(start, script.manifest.reads, [], FEATURES, {}, options.areaOnly ? { areaOnly: true } : {});
  const output = await runScript(script, { slice, values: {}, scriptHash: "cn" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}: ${JSON.stringify(output).slice(0, 400)}`);
  let cur = start;
  const set = new Set<string>(FEATURES);
  for (const batch of output.batches) {
    const r = withUpgradePolicy((f) => set.has(f), () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(`batch failed: ${r.error.message}`);
    cur = r.model;
  }
  return { model: cur, reports: (output.report ?? []) as { label: string; value: unknown }[], edits: output.batches as Command[] };
}

/** A jamb with three routed notes in a heap and one placed by hand, on a sheet. */
async function heap(): Promise<ModelState> {
  const { model } = await build((ctx, view) => {
    drafting.line(ctx, { view, from: pt(0, -200), to: pt(0, 1400), lineStyle: "wide" });
    drafting.line(ctx, { view, from: pt(-60, 1000), to: pt(260, 1000), id: "head" });
    drafting.line(ctx, { view, from: pt(-60, 200), to: pt(260, 200), id: "sill" });
    drafting.line(ctx, { view, from: pt(200, 560), to: pt(260, 560), id: "trim" });
    drafting.note(ctx, { view, at: pt(520, 760), text: "HEAD FLASHING, LAP OVER WRB", width: units.mm(34), id: "n-head", leaders: [{ to: drafting.follow(ctx, "head", "end"), route: "auto" }] });
    drafting.note(ctx, { view, at: pt(530, 730), text: "SILL PAN FLASHING, END DAMS", width: units.mm(34), id: "n-sill", leaders: [{ to: drafting.follow(ctx, "sill", "end"), route: "auto" }] });
    drafting.note(ctx, { view, at: pt(540, 700), text: "INTERIOR TRIM", width: units.mm(34), id: "n-trim", leaders: [{ to: drafting.follow(ctx, "trim", "end"), route: "auto" }] });
    drafting.note(ctx, { view, at: pt(520, 1260), text: "WRB, PLACED BY HAND", width: units.mm(34), id: "n-hand", leaders: [{ to: pt(0, 1200), elbow: pt(400, 1230) }] });
    drafting.fitCrop(ctx, view);
    ctx.edit({ type: "create_sheet", sheetId: "sh", number: "A-1", name: "A" });
    ctx.edit({ type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: view, center: { x: 200, y: 150 } });
  });
  return model;
}

describe("drafting.composeNotes", () => {
  it("previews without sending a single edit, and says what it would do", async () => {
    const m = await heap();
    const { edits, reports } = await build((ctx, view) => drafting.composeNotes(ctx, { view }), m);
    expect(edits).toEqual([]);
    const p = reports[0]?.value as ViewComposition;
    expect(p.moves.length).toBeGreaterThan(0);
    expect(p.after.definiteConflicts).toBeLessThan(p.before.definiteConflicts);
    expect(p.notes.find((n) => n.itemId === "n-hand")).toMatchObject({ outcome: "fixed", reason: "leader placed by hand" });
  });

  it("refuses an existing view read by ID alone instead of reporting an empty drawing", async () => {
    const m = await heap();
    await expect(build((ctx, view) => drafting.composeNotes(ctx, { view }), m, { ids: ["d-1"] }))
      .rejects.toThrow(/drafting\.composeNotes needs the whole drawing.*reads: \{ all: true \}/);
  });

  it.each(["leaderRoutes", "annotationConflicts", "check"] as const)("refuses %s on a partial read, rather than report an empty or clean drawing", async (helper) => {
    const m = await heap();
    const call = (ctx: ScriptContext, view: string) => (helper === "check" ? drafting.check(ctx, view, { annotations: true }) : drafting[helper](ctx, view));
    await expect(build(call, m, { ids: ["d-1"] })).rejects.toThrow(/needs the whole drawing.*reads: \{ all: true \}/);
    await expect(build(call, m, { areaOnly: true })).rejects.toThrow(/without a level or zone/);
  });

  it("reports routes and conflicts from a whole read, and from a detail new in the run", async () => {
    const m = await heap();
    const whole = (await build((ctx, view) => ({ routes: drafting.leaderRoutes(ctx, view).length, conflicts: drafting.annotationConflicts(ctx, view).counts.total, checked: drafting.check(ctx, view, { annotations: true }).annotationConflicts?.counts.total }), m)).reports[0]?.value as { routes: number; conflicts: number; checked: number };
    expect(whole.routes).toBe(3);
    expect(whole.conflicts).toBeGreaterThan(0);
    expect(whole.checked).toBe(whole.conflicts);
    const fresh = await build((ctx) => {
      const view = drafting.view(ctx, { name: "New", scale: 10, id: "d-2" });
      drafting.line(ctx, { view, from: pt(0, 0), to: pt(200, 0), id: "new-line" });
      drafting.note(ctx, { view, at: pt(300, 100), text: "NEW", leaders: [{ to: drafting.follow(ctx, "new-line", "end"), route: "auto" }] });
      return { routes: drafting.leaderRoutes(ctx, view).length, clean: drafting.annotationConflicts(ctx, view).clean };
    }, m, { ids: ["d-1"] });
    expect(fresh.reports[0]?.value).toEqual({ routes: 1, clean: true });
  });

  it("still lets the plain check run on a partial read, as before", async () => {
    const m = await heap();
    await expect(build((ctx, view) => drafting.check(ctx, view).dimCount, m, { ids: ["d-1"] })).resolves.toBeDefined();
  });

  it("refuses a complete snapshot of just one area", async () => {
    const m = await heap();
    await expect(build((ctx, view) => drafting.composeNotes(ctx, { view }), m, { areaOnly: true }))
      .rejects.toThrow(/without a level or zone/);
  });

  it("can still preview and apply a new detail without reading an unrelated existing view", async () => {
    const { model: base } = await build(() => undefined);
    const { reports, model } = await build((ctx) => {
      const view = drafting.view(ctx, { name: "New detail", scale: 10, id: "d-2" });
      drafting.line(ctx, { view, from: pt(-60, 1000), to: pt(260, 1000), id: "head" });
      drafting.line(ctx, { view, from: pt(-60, 200), to: pt(260, 200), id: "sill" });
      drafting.note(ctx, { view, at: pt(520, 760), text: "HEAD FLASHING", width: units.mm(34), leaders: [{ to: drafting.follow(ctx, "head", "end"), route: "auto" }] });
      drafting.note(ctx, { view, at: pt(520, 760), text: "SILL FLASHING", width: units.mm(34), leaders: [{ to: drafting.follow(ctx, "sill", "end"), route: "auto" }] });
      drafting.fitCrop(ctx, view);
      return drafting.applyComposition(ctx, drafting.composeNotes(ctx, { view }));
    }, base, { ids: [] });
    expect(reports[0]?.value).toBeGreaterThan(0);
    expect(model.elements["d-1"]).toEqual(base.elements["d-1"]);
  });

  it("respects lock and only", async () => {
    const m = await heap();
    const { reports } = await build((ctx, view) => drafting.composeNotes(ctx, { view, lock: ["n-head"], only: ["n-head", "n-sill"] }), m);
    const p = reports[0]?.value as ViewComposition;
    const moved = new Set(p.moves.map((x) => x.itemId));
    expect(moved.has("n-head") || moved.has("n-trim") || moved.has("n-hand")).toBe(false);
  });

  it("refuses a 3D view and a bad maxMoveMm, in words", async () => {
    const m = await heap();
    await expect(build((ctx, view) => drafting.composeNotes(ctx, { view, maxMoveMm: 0 }), m)).rejects.toThrow(/maxMoveMm must be more than 0/);
    await expect(build((ctx) => {
      ctx.edit({ type: "create_view", viewId: "iso", name: "iso", viewType: "three_d" });
      return drafting.composeNotes(ctx, { view: "iso" });
    })).rejects.toThrow(/3D view/);
  });
});

describe("drafting.applyComposition", () => {
  it("sends only note moves, keeps every tip and reference, and prints the same in scene, SVG and PDF", async () => {
    const m = await heap();
    const { model, edits } = await build((ctx, view) => drafting.applyComposition(ctx, drafting.composeNotes(ctx, { view })), m);
    const flat = edits.flatMap((e) => (e.type === "batch_edits" ? (e as { commands: readonly Command[] }).commands : [e]));
    expect(flat.length).toBeGreaterThan(0);
    for (const e of flat) expect(e).toMatchObject({ type: "move_text_note" });
    for (const e of flat) expect(Object.keys(e).sort()).toEqual(["at", "itemId", "type"]);
    for (const id of ["n-head", "n-sill", "n-trim", "n-hand"]) {
      const before = m.elements[id];
      const after = model.elements[id];
      expect(after?.kind === "drawing_item" ? after.note?.leaders ?? after.note?.leader : null).toEqual(before?.kind === "drawing_item" ? before.note?.leaders ?? before.note?.leader : null);
    }
    for (const r of leaderRoutes(model, "d-1")) expect(r.target).toBe("ok");
    const scene = buildSheetSceneFor(model, "sh", { projectName: "t" });
    const svg = sceneToSvg(scene);
    for (const q of scene.primitives) if (q.kind === "line" && q.noteId === "n-sill") expect(svg).toContain(`<line x1="${q.a.x.toFixed(2)}" y1="${q.a.y.toFixed(2)}" x2="${q.b.x.toFixed(2)}" y2="${q.b.y.toFixed(2)}"`);
    const pdf = async (x: ModelState) => Buffer.from((await renderSheetPdf(buildSheetSceneFor(x, "sh", { projectName: "t" }), { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" })).bytes);
    expect((await pdf(model)).equals(await pdf(model))).toBe(true);
    expect((await pdf(model)).equals(await pdf(m))).toBe(false);
  });

  it("refuses to apply a complete preview when the current read omits a fixed obstacle", async () => {
    const m = await heap();
    const { reports } = await build((ctx, view) => drafting.composeNotes(ctx, { view }), m);
    const proposal = reports[0]?.value as ViewComposition;
    expect(proposal.moves.length).toBeGreaterThan(0);
    const ids = Object.keys(m.elements).filter((id) => id !== "n-hand");
    await expect(build((ctx) => drafting.applyComposition(ctx, proposal), m, { ids }))
      .rejects.toThrow(/drafting\.applyComposition needs the whole drawing.*reads: \{ all: true \}/);
  });

  it("refuses a proposal the view no longer matches, and moves nothing", async () => {
    const m = await heap();
    await expect(build((ctx, view) => {
      const p = drafting.composeNotes(ctx, { view });
      ctx.edit({ type: "move_text_note", itemId: "n-trim", at: { x: 900, y: 300 } });
      return drafting.applyComposition(ctx, p);
    }, m)).rejects.toThrow(/the view changed since this proposal was made/);
  });
});
