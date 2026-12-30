/**
 * @jest-environment node
 *
 * Material marks and break termination on the structural graphics profile: the earth band and stipples, the grout
 * bed, and a break line that stops only what is grouped with it. A view without the profile hatches as before.
 */
import { asElementId, buildViewScene, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Primitive, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FEATURES: string[] = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
const EMPTY: ModelState = { modelId: "sm", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function run(m: ModelState, command: unknown): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

async function build(body: (ctx: ScriptContext, view: string) => void, more: { profiled?: boolean; scale?: number } = {}): Promise<ModelState> {
  const script = defineScript({
    kind: "layout",
    reads: {},
    parameters: {},
    run(ctx) {
      const view = drafting.view(ctx, { id: "v", name: "Detail", scale: more.scale ?? 16, discipline: "structure", ...(more.profiled === false ? { graphicsProfile: null } : {}) });
      body(ctx, view);
      drafting.fitCrop(ctx, view, { margin: units.in(6) });
    },
  });
  const output = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sm" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  return output.batches.reduce<ModelState>(run, EMPTY);
}

type Line = Extract<Primitive, { kind: "line" }>;
const scene = (m: ModelState): readonly Primitive[] => buildViewScene(m, asElementId("v")).scene.primitives;
const linesOf = (m: ModelState): Line[] => scene(m).filter((q): q is Line => q.kind === "line");
const items = (m: ModelState): DrawingItem[] => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item");
const diagonal = (l: Line) => Math.abs(Math.abs(l.b.x - l.a.x) - Math.abs(l.b.y - l.a.y)) < 1e-6;
const upright = (l: Line) => Math.abs(l.a.x - l.b.x) < 1e-6;
const horizontal = (l: Line) => Math.abs(l.a.y - l.b.y) < 1e-6;
const paperLength = (l: Line) => Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y);

const earthUnderGrade = (ctx: ScriptContext, view: string) => {
  drafting.region(ctx, { view, points: [p(-30, -30), p(30, -30), p(30, 0), p(-30, 0)], hatch: "earth" });
  drafting.line(ctx, { view, from: p(-30, 0), to: p(30, 0) });
};

describe("earth", () => {
  it.each([16, 32])("at 1:%s is a band of the same paper depth along the grade, with no outline round the ground", async (scale) => {
    const lines = linesOf(await build(earthUnderGrade, { scale }));
    const strokes = lines.filter((l) => diagonal(l) && !horizontal(l));
    expect(strokes.length).toBeGreaterThan(6);
    const grade = lines.find((l) => horizontal(l) && paperLength(l) > 40)!;
    for (const l of strokes) for (const y of [l.a.y, l.b.y]) expect(Math.abs(y - grade.a.y)).toBeLessThanOrEqual(3.2 + 1e-6);
    expect(lines.filter(upright)).toEqual([]);
  });

  it("runs along the grade on both sides of a footing buried just under it", async () => {
    const m = await build((ctx, view) => {
      earthUnderGrade(ctx, view);
      drafting.region(ctx, { view, points: [p(-18, -20), p(18, -20), p(18, 0), p(-18, 0)], hatch: "solid", grey: 1 });
    });
    const lines = linesOf(m);
    const grade = lines.find((l) => horizontal(l) && paperLength(l) > 80)!;
    const atGrade = lines.filter((l) => diagonal(l) && !horizontal(l) && Math.abs(Math.min(l.a.y, l.b.y) - (grade.a.y + 0.3)) < 1e-3).map((l) => (l.a.x + l.b.x) / 2);
    const middle = (grade.a.x + grade.b.x) / 2;
    expect(atGrade.some((x) => x < middle - 30)).toBe(true);
    expect(atGrade.some((x) => x > middle + 30)).toBe(true);
    expect(atGrade.filter((x) => Math.abs(x - middle) < 25)).toEqual([]);
  });

  it("stops at a solid standing in it, and keeps the plain hatch when a spacing is given or there is no profile", async () => {
    const withPier = await build((ctx, view) => {
      earthUnderGrade(ctx, view);
      drafting.region(ctx, { view, points: [p(-6, -20), p(6, -20), p(6, 6), p(-6, 6)], hatch: "solid", grey: 1 });
    });
    const xs = linesOf(withPier).filter((l) => upright(l) && paperLength(l) > 5).map((l) => l.a.x);
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    const grade = Math.max(...linesOf(withPier).filter((l) => horizontal(l) && paperLength(l) > 30).map((l) => l.a.y));
    const under = linesOf(withPier).filter((l) => diagonal(l) && !horizontal(l) && !upright(l) && (l.a.y + l.b.y) / 2 > grade - 40);
    expect(under.length).toBeGreaterThan(6);
    const middle = (l: Line) => ({ x: (l.a.x + l.b.x) / 2, y: (l.a.y + l.b.y) / 2 });
    const bottom = Math.max(...linesOf(withPier).filter(upright).flatMap((l) => [l.a.y, l.b.y]));
    expect(under.filter((l) => middle(l).x > left + 0.01 && middle(l).x < right - 0.01 && middle(l).y < bottom - 0.01 && middle(l).y > grade)).toEqual([]);
    const spaced = await build((ctx, view) => void drafting.region(ctx, { view, points: [p(-30, -30), p(30, -30), p(30, 0), p(-30, 0)], hatch: "earth", spacing: units.mm(2) }));
    const plain = await build(earthUnderGrade, { profiled: false });
    for (const m of [spaced, plain]) expect(linesOf(m).some((l) => paperLength(l) > 10 && diagonal(l))).toBe(true);
  });
});

describe("concrete and grout", () => {
  const block = (hatch: "concrete" | "sand") => (ctx: ScriptContext, view: string) => void drafting.region(ctx, { view, points: [p(0, 0), p(40, 0), p(40, 20), p(0, 20)], hatch });
  const dots = (m: ModelState) => scene(m).filter((q) => q.kind === "fill" && q.points.length === 6);

  it("stipples concrete with a few triangles, the same on every redraw", async () => {
    const m = await build(block("concrete"));
    expect(dots(m).length).toBeGreaterThan(20);
    expect(linesOf(m).filter((l) => paperLength(l) > 1 && paperLength(l) < 2).length).toBeGreaterThanOrEqual(3);
    expect(scene(m)).toEqual(scene(m));
  });

  it("stipples sand and grout more closely, with no triangles", async () => {
    const [sand, concrete] = [await build(block("sand")), await build(block("concrete"))];
    expect(dots(sand).length).toBeGreaterThan(dots(concrete).length * 3);
    expect(linesOf(sand).filter((l) => !horizontal(l) && !upright(l))).toEqual([]);
  });

  it.each([[undefined, 2], [units.in(5), 5]])("draws a grout bed as a trapezoid (projection %s)", async (projection, out) => {
    const [bed] = items(await build((ctx, view) => void drafting.groutBed(ctx, { view, from: p(-9, 0), to: p(9, 0), thickness: units.in(2), ...(projection ? { projection } : {}) })));
    const IN = 25.4;
    expect(bed?.fill).toEqual({ pattern: "sand" });
    expect(bed?.points.map((q) => [q.x / IN, q.y / IN].map((n) => Math.round(n * 100) / 100))).toEqual([[-9, 0], [9, 0], [9 + out, -2], [-9 - out, -2]]);
  });
});

describe("a break line that stops linework", () => {
  const wall = (ctx: ScriptContext, view: string) => {
    const outline = drafting.region(ctx, { view, points: [p(-4, 0), p(4, 0), p(4, 30), p(-4, 30)], hatch: "solid", grey: 1 });
    const bar = drafting.path(ctx, { view, points: [p(1, 30), p(1, 2), p(12, 2)], bendRadius: units.in(1) });
    drafting.line(ctx, { view, from: p(-20, 0), to: p(-20, 30) });
    return { outline, bar };
  };
  const highest = (all: Line[]) => Math.min(...all.flatMap((l) => [l.a.y, l.b.y]));

  it("stops the named items at the zig-zag and leaves their geometry and their neighbour alone", async () => {
    let ids: readonly string[] = [];
    const before = await build((ctx, view) => void wall(ctx, view));
    const m = await build((ctx, view) => {
      const w = wall(ctx, view);
      ids = [w.outline, ...w.bar.items];
      drafting.breakLine(ctx, { view, id: "brk", from: p(-9, 22), to: p(9, 22), cuts: [w.outline, w.bar] });
    });
    const uprights = (of: ModelState) => linesOf(of).filter((l) => upright(l) && paperLength(l) > 5);
    const x = uprights(before).map((l) => Math.round(l.a.x * 100)).sort((a, b) => a - b);
    const neighbour = x[0]!;
    // The neighbour at -20 still reaches the top; the wall and bar now end at the break, 8 in (12.7 mm on paper) lower.
    expect(highest(uprights(m).filter((l) => Math.round(l.a.x * 100) === neighbour))).toBeCloseTo(highest(uprights(before)), 3);
    expect(highest(uprights(m).filter((l) => Math.round(l.a.x * 100) !== neighbour))).toBeCloseTo(highest(uprights(before)) + (8 * 25.4) / 16, 3);
    const group = items(m).filter((i) => i.detailGroup !== undefined);
    expect(new Set(group.map((i) => i.detailGroup)).size).toBe(1);
    expect(group.map((i) => i.id as string).sort()).toEqual(["brk", ...ids].sort());
    const stored = (of: ModelState) => items(of).filter((i) => i.shape !== "component").map((i) => i.points);
    expect(stored(m)).toEqual(stored(before));
  });

  it("does not stop items that only share its group without crossing it, and refuses notes", async () => {
    await expect(build((ctx, view) => {
      const note = drafting.note(ctx, { view, at: p(0, 0), text: "NOTE" });
      drafting.breakLine(ctx, { view, from: p(-9, 22), to: p(9, 22), cuts: [note] });
    })).rejects.toThrow(/not a drawing item|can't stop/);
  });
});
