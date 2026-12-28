/**
 * @jest-environment node
 *
 * `route: "auto"` in `drafting.note`, `drafting.leaderRouting` and `drafting.leaderRoutes`: a routed leader from a
 * script, what the kit reads back, the plain refusals, a return to a leader placed by hand, and the same routed path
 * in the sheet scene, its SVG and its PDF.
 */
import { buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, sceneToSvg, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });

async function build(body: (ctx: ScriptContext, view: string) => unknown, base?: ModelState): Promise<{ model: ModelState; reports: readonly { label: string; value: unknown }[] }> {
  const start: ModelState = base ?? { modelId: "lr", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: base ? { ids: Object.keys(base.elements) } : {}, parameters: {},
    run(ctx) {
      const view = base ? "d-1" : drafting.view(ctx, { name: "Detail", scale: 24, discipline: "architecture", id: "d-1" });
      const out = body(ctx, view);
      if (out !== undefined) ctx.report("out", out);
    },
  });
  const slice = sliceModel(start, script.manifest.reads, [], FEATURES);
  const output = await runScript(script, { slice, values: {}, scriptHash: "lr" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}: ${JSON.stringify(output)}`);
  let cur = start;
  const set = new Set<string>(FEATURES);
  for (const batch of output.batches) {
    const r = withUpgradePolicy((f) => set.has(f), () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(`batch failed: ${r.error.message}`);
    cur = r.model;
  }
  return { model: cur, reports: (output.report ?? []) as { label: string; value: unknown }[] };
}

const item = (m: ModelState, id: string) => Object.values(m.elements).find((e): e is DrawingItem => e.kind === "drawing_item" && e.id === id);
const sill = (ctx: ScriptContext, view: string) => drafting.line(ctx, { view, from: p(0, 0), to: p(10, 0), id: "sill" });

describe("route: auto in drafting.note", () => {
  it("stores route and the reference, no elbow, and reads back a valid straight route", async () => {
    const { model, reports } = await build((ctx, view) => {
      sill(ctx, view);
      drafting.note(ctx, { view, at: p(20, 8), text: "SILL PAN", id: "nt", leaders: [{ to: drafting.follow(ctx, "sill", "end"), route: "auto" }] });
      return drafting.leaderRoutes(ctx, view);
    });
    const leader = item(model, "nt")?.note?.leader;
    expect(leader).toMatchObject({ route: "auto", ref: { elementId: "sill", anchor: "end" } });
    expect(leader?.elbow).toBeUndefined();
    expect(reports[0]?.value).toEqual([expect.objectContaining({ itemId: "nt", leader: 0, status: "valid", bends: 0, target: "ok" })]);
  });

  it("refuses an elbow with route auto, and route auto on a sheet, in words", async () => {
    await expect(build((ctx, view) => {
      sill(ctx, view);
      drafting.note(ctx, { view, at: p(20, 8), text: "X", leaders: [{ to: p(10, 0), elbow: p(15, 8), route: "auto" }] });
    })).rejects.toThrow(/leave out elbow/);
    await expect(build((ctx) => {
      ctx.edit({ type: "create_sheet", sheetId: "sh", number: "A-1", name: "A" });
      drafting.note(ctx, { view: "sh", at: p(2, 2), text: "X", leaders: [{ to: p(1, 1), route: "auto" }] });
    })).rejects.toThrow(/not a sheet/);
  });

  it("leaves a leader without route exactly as before", async () => {
    const { model } = await build((ctx, view) => {
      drafting.note(ctx, { view, at: p(20, 8), text: "PLACED", id: "nt", leaders: [{ to: p(10, 0) }] });
      return drafting.leaderRoutes(ctx, view);
    });
    expect(item(model, "nt")?.note?.leader?.route).toBeUndefined();
  });
});

describe("drafting.leaderRouting", () => {
  it("turns routing on and back off, keeping the tip and the reference", async () => {
    const first = await build((ctx, view) => {
      sill(ctx, view);
      drafting.note(ctx, { view, at: p(20, 8), text: "SILL PAN", id: "nt", leaders: [{ to: drafting.follow(ctx, "sill", "end"), elbow: p(16, 8) }] });
    });
    const on = await build((ctx, view) => { drafting.leaderRouting(ctx, { view, note: "nt", route: "auto" }); return drafting.leaderRoutes(ctx, view).length; }, first.model);
    expect(item(on.model, "nt")?.note?.leader).toMatchObject({ route: "auto", ref: { elementId: "sill", anchor: "end" }, to: { x: 254, y: 0 } });
    expect(item(on.model, "nt")?.note?.leader?.elbow).toBeUndefined();
    expect(on.reports[0]?.value).toBe(1);
    const off = await build((ctx, view) => { drafting.leaderRouting(ctx, { view, note: "nt", route: "manual" }); return drafting.leaderRoutes(ctx, view).length; }, on.model);
    expect(item(off.model, "nt")?.note?.leader?.route).toBeUndefined();
    expect(item(off.model, "nt")?.note?.leader).toMatchObject({ ref: { elementId: "sill", anchor: "end" }, to: { x: 254, y: 0 } });
    expect(off.reports[0]?.value).toBe(0);
  });

  it("refuses a note that is not in the view, and a leader number it doesn't have", async () => {
    const first = await build((ctx, view) => { drafting.note(ctx, { view, at: p(20, 8), text: "N", id: "nt", leaders: [{ to: p(10, 0) }] }); });
    await expect(build((ctx, view) => drafting.leaderRouting(ctx, { view, note: "nope", route: "auto" }), first.model)).rejects.toThrow(/nope is not a note in d-1/);
    await expect(build((ctx, view) => drafting.leaderRouting(ctx, { view, note: "nt", route: "auto", leaders: [3] }), first.model)).rejects.toThrow(/no leaders\[3\]/);
  });
});

describe("drafting.check and the printed sheet", () => {
  async function routedSheet(): Promise<ModelState> {
    const { model } = await build((ctx, view) => {
      sill(ctx, view);
      drafting.note(ctx, { view, at: p(14, 5), text: "IN THE WAY", width: units.in(1.0), id: "way" });
      drafting.note(ctx, { view, at: p(20, 8), text: "SILL PAN", id: "nt", leaders: [{ to: drafting.follow(ctx, "sill", "end"), route: "auto" }] });
      drafting.fitCrop(ctx, view);
      ctx.edit({ type: "create_sheet", sheetId: "sh", number: "A-1", name: "A" });
      ctx.edit({ type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: view, center: { x: 200, y: 150 } });
    });
    return model;
  }

  it("check lists an unresolved route, and the issue text says what to do", async () => {
    const { reports } = await build((ctx, view) => {
      drafting.line(ctx, { view, from: p(0, 0), to: p(10, 0), id: "ln" });
      drafting.dimension(ctx, { view, from: p(14, -40), to: p(14, 40), offset: units.in(0) });
      drafting.note(ctx, { view, at: p(20, 8), text: "CAGED", id: "nt", leaders: [{ to: drafting.follow(ctx, "ln", "end"), route: "auto" }] });
      const c = drafting.check(ctx, view);
      return { routes: drafting.leaderRoutes(ctx, view), unresolved: c.unresolvedLeaderRoutes, clean: c.clean, issues: c.issues };
    });
    const out = reports[0]?.value as { unresolved: string[]; clean: boolean; issues: string[]; routes: unknown };
    expect(out.unresolved).toEqual(["nt"]);
    expect(out.clean).toBe(false);
    expect(out.issues.some((i) => /Routed leader can't get past/.test(i))).toBe(true);
  });

  it("draws the routed path the same way in the sheet scene, its SVG and its PDF", async () => {
    const m = await routedSheet();
    const scene = buildSheetSceneFor(m, "sh", { projectName: "t" });
    const routed = scene.primitives.filter((q) => q.kind === "line" && q.noteId === "nt");
    // The straight line runs through IN THE WAY, so the route bends: more than one leg.
    expect(routed.length).toBeGreaterThan(1);
    const svg = sceneToSvg(scene);
    for (const q of routed) if (q.kind === "line") expect(svg).toContain(`<line x1="${q.a.x.toFixed(2)}" y1="${q.a.y.toFixed(2)}" x2="${q.b.x.toFixed(2)}" y2="${q.b.y.toFixed(2)}"`);
    const pdf = async (model: ModelState) => Buffer.from((await renderSheetPdf(buildSheetSceneFor(model, "sh", { projectName: "t" }), { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" })).bytes);
    const a = await pdf(m);
    expect((await pdf(m)).equals(a)).toBe(true);
    // Placed by hand again, the PDF changes: the routed path is what was printed.
    const manual = await build((ctx, view) => drafting.leaderRouting(ctx, { view, note: "nt", route: "manual" }), m);
    expect((await pdf(manual.model)).equals(a)).toBe(false);
  });
});
