/**
 * @jest-environment node
 *
 * A structural graphics profile's symbols and titles: tick and arrowhead sizes, inches under a foot, the view title,
 * the title and elevation helpers, and a native spot elevation. A view without the profile draws as it did.
 */
import { asElementId, buildSheetSceneFor, buildViewScene, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Primitive, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FEATURES: string[] = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
const EMPTY: ModelState = { modelId: "sv", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function run(m: ModelState, command: unknown): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

async function build(profiled: boolean, body: (ctx: ScriptContext, view: string) => void): Promise<ModelState> {
  const script = defineScript({
    kind: "layout",
    reads: {},
    parameters: {},
    run(ctx) {
      body(ctx, drafting.view(ctx, { id: "v", name: "Detail", scale: 16, discipline: "structure", ...(profiled ? {} : { graphicsProfile: null }) }));
    },
  });
  const output = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sv" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  return output.batches.reduce<ModelState>(run, EMPTY);
}

const prims = (m: ModelState): readonly Primitive[] => buildViewScene(m, asElementId("v")).scene.primitives;
const words = (all: readonly Primitive[]): string[] => all.flatMap((q) => (q.kind === "text" ? [q.text] : []));
const items = (m: ModelState): DrawingItem[] => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item");
const length = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(b.x - a.x, b.y - a.y);

const dimension = (ctx: ScriptContext, view: string, style?: { units: "ft_in" }) =>
  drafting.dimension(ctx, { view, from: p(0, 0), to: p(9, 0), kind: "linear", ...(style ? { style: style as never } : {}) });

describe("symbols on a profiled view", () => {
  it.each([[true, 2.4, "9\""], [false, 3.11, "0'-9\""]] as const)("profile %s: a tick of %s mm and %s", async (profiled, tick, text) => {
    const drawn = prims(await build(profiled, (ctx, view) => dimension(ctx, view)));
    const ticks = drawn.filter((q) => q.kind === "line" && Math.abs(Math.abs(q.b.x - q.a.x) - Math.abs(q.b.y - q.a.y)) < 1e-6);
    expect(ticks).toHaveLength(2);
    for (const t of ticks) if (t.kind === "line") expect(length(t.a, t.b)).toBeCloseTo(tick, 1);
    expect(words(drawn)).toContain(text);
  });

  it("keeps the units a dimension names", async () => {
    expect(words(prims(await build(true, (ctx, view) => dimension(ctx, view, { units: "ft_in" }))))).toContain("0'-9\"");
  });

  it.each([[true, 3.2], [false, 2.6]] as const)("profile %s: a filled arrowhead %s mm long", async (profiled, head) => {
    const drawn = prims(await build(profiled, (ctx, view) => {
      drafting.note(ctx, { view, at: p(40, 20), width: units.in(1), text: "BAR", leaders: [{ to: p(0, 0), arrow: "filled_arrow" }] });
    }));
    const arrow = drawn.find((q) => q.kind === "fill" && q.grey === 0 && q.points.length === 3);
    if (arrow?.kind !== "fill") throw new Error("no arrowhead");
    const [tip, a, b] = arrow.points as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }];
    expect(length(tip, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })).toBeCloseTo(head, 2);
  });

  it("draws a native spot elevation from stated words, and refuses one with nothing to read", async () => {
    const m = await build(true, (ctx, view) => drafting.dimension(ctx, { view, from: p(0, 0), to: p(-10, 8), kind: "spot_elevation", textOverride: "EL. 98'-6\"" }));
    expect(items(m)[0]?.dim?.kind).toBe("spot_elevation");
    expect(words(prims(m))).toContain("EL. 98'-6\"");
    await expect(build(true, (ctx, view) => drafting.dimension(ctx, { view, from: p(0, 0), to: p(-10, 8), kind: "spot_elevation" }))).rejects.toThrow(/textOverride/);
  });
});

describe("titles", () => {
  const onSheet = (m: ModelState) => {
    let out = run(m, { type: "create_sheet", sheetId: "s", number: "S-1", name: "S" });
    out = run(out, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 200, y: 200 } });
    return buildSheetSceneFor(out, "s", { projectName: "t" }).primitives;
  };
  const line = (ctx: ScriptContext, view: string) => void drafting.line(ctx, { view, from: p(0, 0), to: p(20, 0) });

  it("numbers a profiled view in a circle, in regular weight, with a bare scale", async () => {
    const drawn = onSheet(await build(true, line));
    expect(drawn.find((q) => q.kind === "text" && q.text === "DETAIL")).not.toHaveProperty("bold");
    expect(drawn.some((q) => q.kind === "circle" && q.r === 4.75)).toBe(true);
    expect(words(drawn)).toContain("3/4\" = 1'-0\"");
    expect(drawn.some((q) => q.kind === "line" && q.widthMm === 0.35)).toBe(true);
  });

  it("keeps the standard title without a profile, and a project's own title style with one", async () => {
    expect(words(onSheet(await build(false, line)))).toContain("SCALE: 3/4\" = 1'-0\"");
    const styled = run(await build(true, line), { type: "create_text_style", styleId: "t", name: "View title", textSizeMm: 3.5, bold: true, uppercase: true, background: "transparent", defaultFor: ["view_title"] });
    const drawn = onSheet(styled);
    expect(drawn.find((q) => q.kind === "text" && q.text === "1  DETAIL")).toHaveProperty("bold", true);
    expect(words(drawn)).toContain("SCALE: 3/4\" = 1'-0\"");
  });

  it.each([true, false])("drafting.detailTitle on a profiled view (%s) follows it", async (profiled) => {
    const m = await build(profiled, (ctx, view) => void drafting.detailTitle(ctx, { view, at: p(0, -10), title: "PIER" }));
    const rule = items(m).find((i) => i.shape === "line");
    const title = items(m).find((i) => i.shape === "text");
    expect(rule?.lineStyle?.weight).toBe(profiled ? undefined : "wide");
    expect(title?.note?.paragraphs?.[0]?.runs[0]?.bold === true).toBe(!profiled);
    const ruleLength = length(rule!.points[0]!, rule!.points[1]!);
    if (profiled) expect(ruleLength).toBeLessThan(5.5 * 25.4 * 16 / 2);
    else expect(ruleLength).toBeCloseTo(5.5 * 25.4 * 16, 0);
  });
});

describe("drafting.elevationMarker", () => {
  const marker = (ctx: ScriptContext, view: string) =>
    void drafting.elevationMarker(ctx, { view, at: p(0, 0), elevation: units.ft(100), label: "F.F.", glyph: "target", size: units.in(0.19), textHeight: units.mm(2.4) });

  it("on a profiled view puts the description over the level line and the value under it, as annotation", async () => {
    const m = await build(true, marker);
    const notes = items(m).filter((i) => i.shape === "text");
    expect(notes.map((n) => n.note?.paragraphs?.[0]?.runs[0]?.text)).toEqual(["F.F.", "100'-0\""]);
    expect(notes[0]!.points[0]!.y).toBeGreaterThan(0);
    expect(notes[1]!.points[0]!.y).toBeLessThan(0);
    for (const n of notes) expect(n.note?.mask).not.toBe(true);
    expect(items(m).filter((i) => i.shape === "line").map((i) => i.styleRef)).toEqual(["struct.annotation"]);
    expect(items(m).find((i) => i.shape === "circle")?.styleRef).toBe("struct.annotation");
  });

  it("on a profiled view needs no glyph or size: a quartered circle at the far end of a line that starts clear of the point", async () => {
    const m = await build(true, (ctx, view) => void drafting.elevationMarker(ctx, { view, at: p(0, 0), elevation: units.ft(100), label: "T.O. SLAB", side: "left" }));
    const lines = items(m).filter((i) => i.shape === "line");
    expect(lines).toHaveLength(1);
    const [from, to] = lines[0]!.points;
    expect(from!.x).toBeLessThan(0);
    expect(to!.x).toBeLessThan(from!.x);
    expect(items(m).filter((i) => i.shape === "circle")).toHaveLength(1);
    expect(items(m).filter((i) => i.shape === "region")).toHaveLength(2);
  });

  it("prints words in place of a value nobody here sets, and takes only one of the three", async () => {
    const m = await build(true, (ctx, view) => void drafting.elevationMarker(ctx, { view, at: p(0, 0), label: "FINISHED GRADE", valueText: "REF. CIVIL" }));
    expect(items(m).filter((i) => i.shape === "text").map((n) => n.note?.paragraphs?.[0]?.runs[0]?.text)).toEqual(["FINISHED GRADE", "REF. CIVIL"]);
    await expect(build(true, (ctx, view) => void drafting.elevationMarker(ctx, { view, at: p(0, 0), elevation: units.ft(1), valueText: "REF. CIVIL" }))).rejects.toThrow(/one of elevation/);
  });

  it("still needs glyph and sizes on a view without a profile", async () => {
    await expect(build(false, (ctx, view) => void drafting.elevationMarker(ctx, { view, at: p(0, 0), elevation: units.ft(1) }))).rejects.toThrow(/give glyph, size and textHeight/);
  });

  it("without a profile keeps one line of words and no style", async () => {
    const m = await build(false, marker);
    expect(items(m).filter((i) => i.shape === "text").map((n) => n.note?.paragraphs?.[0]?.runs[0]?.text)).toEqual(["F.F. EL. 100'-0\""]);
    expect(items(m).some((i) => i.styleRef !== undefined)).toBe(false);
  });
});
