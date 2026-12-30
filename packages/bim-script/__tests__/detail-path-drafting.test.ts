/**
 * @jest-environment node
 *
 * General detail drafting: `drafting.path`, `drafting.distribute`, `drafting.regionBelow` and `drafting.elevationMarker`
 * draw native detail items from explicit inputs, take graphic styles, never fill in an engineering value, and
 * generalize: the same calls draw other sizes, scales, orientations and trades.
 */
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  buildViewScene,
  canonicalJson,
  commandSchema,
  executeCommand,
  lengthText,
  resolveNote,
  planCommit,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, drafting, reinforcement, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const IN = 25.4;
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
const META = { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" };

function empty(): ModelState {
  let m: ModelState = { modelId: "sd", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const r = withUpgradePolicy(() => true, () => executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 3048 } as Command));
  if (!r.ok) throw new Error(r.error.message);
  m = r.model;
  return m;
}

async function build(body: (ctx: ScriptContext, view: string) => void, base: ModelState = empty(), scale = 24, discipline = "structure"): Promise<ModelState> {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const view = drafting.view(ctx, { name: "Detail", scale, discipline, id: "d-1" });
      body(ctx, view);
    },
  });
  const slice = sliceModel(base, script.manifest.reads, [], FEATURES);
  const output = await runScript(script, { slice, values: {}, scriptHash: "sd" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  let cur = base;
  const set = new Set<string>(FEATURES);
  for (const batch of output.batches) {
    const r = withUpgradePolicy((f) => set.has(f), () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(`batch failed: ${r.error.message}`);
    cur = r.model;
  }
  return cur;
}
/** The message a script that must be refused stops with. */
async function refused(body: (ctx: ScriptContext, view: string) => void): Promise<string> {
  try {
    await build(body);
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
}

const itemsIn = (m: ModelState, view = "d-1"): DrawingItem[] => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && (e as DrawingItem).ownerId === view);
const shapes = (m: ModelState) => itemsIn(m).reduce<Record<string, number>>((a, i) => ({ ...a, [i.shape]: (a[i.shape] ?? 0) + 1 }), {});
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.01);


const bar = (ctx: ScriptContext, view: string, pts: Array<[number, number]>, extra: Record<string, unknown> = {}) =>
  drafting.path(ctx, { view, points: pts.map(([x, y]) => p(x, y)), ...extra } as never);
const bounds = (items: DrawingItem[]) => {
  const xs = items.flatMap((i) => i.points.map((q) => q.x));
  const ys = items.flatMap((i) => i.points.map((q) => q.y));
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

describe("drafting.path", () => {
  it("an L path from stated points and radius: two lines and a quarter arc, one group, model millimetres", async () => {
    let placed: { group: string; items: readonly string[] } | undefined;
    const m = await build((ctx, view) => {
      placed = bar(ctx, view, [[0, 30], [0, 0], [18, 0]], { bendRadius: units.in(3) });
    });
    expect(shapes(m)).toEqual({ line: 2, arc: 1 });
    expect(placed?.items).toHaveLength(3);
    expect(new Set(itemsIn(m).map((i) => i.detailGroup))).toEqual(new Set([placed?.group]));
    const arc = itemsIn(m).find((i) => i.shape === "arc") as DrawingItem;
    near(arc.points[0]!.x, 3 * IN); near(arc.points[0]!.y, 3 * IN);
  });
  it("an end turn adds its arc and tail; the stated side decides the direction", async () => {
    const left = await build((ctx, view) => void bar(ctx, view, [[0, 0], [40, 0]], { endTurn: { angleDeg: 90, bendRadius: units.in(2), extension: units.in(8), side: "left" } }));
    const right = await build((ctx, view) => void bar(ctx, view, [[0, 0], [40, 0]], { endTurn: { angleDeg: 90, bendRadius: units.in(2), extension: units.in(8), side: "right" } }));
    expect(shapes(left)).toEqual({ line: 2, arc: 1 });
    const tailL = itemsIn(left).filter((i) => i.shape === "line")[1] as DrawingItem;
    const tailR = itemsIn(right).filter((i) => i.shape === "line")[1] as DrawingItem;
    near(tailL.points[1]!.y - tailL.points[0]!.y, 8 * IN);
    near(tailR.points[1]!.y - tailR.points[0]!.y, -8 * IN);
  });
  it("a U path, a start turn and a path drawn at a width", async () => {
    const m = await build((ctx, view) => {
      bar(ctx, view, [[0, 24], [0, 0], [12, 0], [12, 24]], { bendRadius: units.in(2), width: units.in(0.5), startTurn: { angleDeg: 135, bendRadius: units.in(1.5), extension: units.in(4), side: "right" } });
    });
    expect(itemsIn(m).filter((i) => i.shape === "arc").length).toBeGreaterThanOrEqual(6);
  });
  it("repeat places copies at the stated spacing and direction in the same group", async () => {
    const m = await build((ctx, view) => void bar(ctx, view, [[0, 0], [20, 0]], { repeat: { count: 5, spacing: units.in(12), directionDeg: 90 } }));
    expect(itemsIn(m).map((i) => Math.round(i.points[0]!.y / IN)).sort((a, b) => a - b)).toEqual([0, 12, 24, 36, 48]);
    expect(new Set(itemsIn(m).map((i) => i.detailGroup)).size).toBe(1);
  });
  it("a closed path is a rounded rectangle; cornerTails add two tails at the stated vertex", async () => {
    const m = await build((ctx, view) => {
      bar(ctx, view, [[0, 0], [12, 0], [12, 12], [0, 12]], { closed: true, bendRadius: units.in(1), cornerTails: { vertex: 2, angleDeg: 135, extension: units.in(3) } });
    });
    expect(shapes(m)).toEqual({ line: 6, arc: 4 });
  });
});

describe("a missing or impossible drafting value is refused, never filled in", () => {
  it("bend radius, turns, tails, width and spacing", async () => {
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [10, 0], [10, 10]]))).toMatch(/No bend radius is assumed/);
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [10, 0]], { endTurn: { angleDeg: 90, bendRadius: units.in(1), side: "left" } }))).toMatch(/endTurn needs extension/);
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [10, 0], [10, 10], [0, 10]], { closed: true }))).toMatch(/No bend radius is assumed/);
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [10, 0], [10, 10]], { bendRadius: units.in(1), closed: false, startTurn: undefined, width: units.in(0) }))).toMatch(/width/);
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [10, 0], [10, 10], [0, 10]], { closed: true, bendRadius: units.in(1), startTurn: { angleDeg: 90, bendRadius: units.in(1), extension: units.in(1), side: "left" } }))).toMatch(/no ends to turn/);
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [10, 0], [10, 10], [0, 10]], { closed: true, bendRadius: units.in(1), cornerTails: { vertex: 1, angleDeg: 90, extension: units.in(1) } }).items)).toBe("");
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [0, 10], [10, 10], [10, 0]], { closed: true, bendRadius: units.in(1), cornerTails: { vertex: 1, angleDeg: 90, extension: units.in(1) } }))).toMatch(/counter-clockwise/);
    expect(await refused((ctx, view) => void drafting.distribute(ctx, { view, path: [p(0, 0), p(10, 0)], diameter: units.in(0.5) }))).toMatch(/either a count or a spacing/);
    expect(await refused((ctx) => void reinforcement.label(ctx, { bar: "" }))).toMatch(/bar's name/);
  });
  it("impossible geometry is refused in words", async () => {
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [2, 0], [2, 10]], { bendRadius: units.in(5) }))).toMatch(/too large for the leg/);
    expect(await refused((ctx, view) => void bar(ctx, view, [[0, 0], [10, 0], [10, 10]], { bendRadius: units.in(0.2), width: units.in(0.5) }))).toMatch(/half the width/);
  });
});

describe("drafting.distribute, drafting.regionBelow and drafting.elevationMarker", () => {
  it("dots by count, by spacing from the centre, and along a bent path", async () => {
    const m = await build((ctx, view) => {
      drafting.distribute(ctx, { view, path: [p(0, 0), p(30, 0)], count: 4, diameter: units.in(1), id: "row" });
      drafting.distribute(ctx, { view, path: [p(0, 10), p(30, 10)], spacing: units.in(8), align: "center", diameter: units.in(1), id: "sp" });
      drafting.distribute(ctx, { view, path: [p(0, 20), p(20, 20), p(20, 40)], count: 3, diameter: units.in(1), id: "path" });
    });
    const regions = itemsIn(m).filter((i) => i.shape === "region");
    expect(regions).toHaveLength(11);
    const rowX = regions.filter((r) => r.id.startsWith("row")).map((r) => Math.round(r.points.reduce((a, q) => a + q.x, 0) / r.points.length / IN)).sort((a, b) => a - b);
    expect(rowX).toEqual([0, 10, 20, 30]);
    expect(regions[0]?.fill).toMatchObject({ pattern: "solid", grey: 0 });
  });
  it("a region lies beneath its path, with the hatch and outline the caller states", async () => {
    const m = await build((ctx, view) => void drafting.regionBelow(ctx, { view, path: [p(-40, 0), p(0, -6), p(40, 0)], depth: units.in(24), hatch: "earth", boundary: false }));
    const earth = itemsIn(m)[0] as DrawingItem;
    expect(earth.fill).toMatchObject({ pattern: "earth", boundary: false });
    near(Math.min(...earth.points.map((q) => q.y)), -30 * IN);
    expect(await refused((ctx, view) => void drafting.regionBelow(ctx, { view, path: [p(10, 0), p(0, 0)], depth: units.in(24) }))).toMatch(/left to right/);
    // no hatch is chosen for the caller: it draws exactly what a bare drafting.region draws
    const plain = await build((ctx, view) => {
      drafting.regionBelow(ctx, { view, path: [p(0, 0), p(10, 0)], depth: units.in(4) });
      drafting.region(ctx, { view, rect: { at: p(0, 10), width: units.in(10), height: units.in(4) } });
    });
    expect((itemsIn(plain)[0] as DrawingItem).fill).toEqual((itemsIn(plain)[1] as DrawingItem).fill);
  });
  const marker = (ctx: ScriptContext, view: string, extra: Record<string, unknown>) => drafting.elevationMarker(ctx, { view, at: p(0, 0), glyph: "triangle", size: units.in(0.1875), textHeight: units.in(0.09375), ...extra } as never);
  const noteText = (m: ModelState) => itemsIn(m).filter((i) => i.note).map((i) => JSON.stringify(i.note));
  // The plain one-line marker. A structural detail takes a graphics profile, which sets the words over and under the line (structural-vocabulary.test.ts).
  const plainBuild = (body: (ctx: ScriptContext, view: string) => void) => build(body, empty(), 24, "mechanical");
  it("states the elevation given, wherever the marker is, with only the wording the caller gave", async () => {
    const m = await plainBuild((ctx, view) => {
      marker(ctx, view, { elevation: units.ft(100), label: "T.O. CONC.", lineLength: units.in(40), id: "a" });
      drafting.elevationMarker(ctx, { view, at: p(0, 200), glyph: "target", elevation: units.ft(100), label: "T.O. CONC.", size: units.in(0.1875), textHeight: units.in(0.09375), id: "b" });
      marker(ctx, view, { elevation: units.ft(-2), id: "c" });
    });
    const texts = noteText(m);
    expect(texts).toHaveLength(3);
    expect(texts.filter((t) => t.includes("T.O. CONC. EL. 100'-0"))).toHaveLength(2);
    expect(texts.some((t) => t.includes('"EL. -2\'-0')) || texts.some((t) => t.includes("EL. -2'-0"))).toBe(true);
  });
  it("reads a model level when it is named, and needs exactly one source", async () => {
    const m = await plainBuild((ctx, view) => void marker(ctx, view, { level: "Level 1", label: "F.F." }));
    expect(noteText(m).join("")).toContain("F.F. EL. 10'-0");
    const msg = /not both and not neither/;
    expect(await refused((ctx, view) => void marker(ctx, view, {}))).toMatch(msg);
    expect(await refused((ctx, view) => void marker(ctx, view, { elevation: units.ft(1), level: "Level 1" }))).toMatch(msg);
    expect(await refused((ctx, view) => void marker(ctx, view, { level: "Nope" }))).toMatch(/no level "Nope"/);
  });
  it("keeps measured callouts and elevations live while typed sizes stay literal", async () => {
    const m = await plainBuild((ctx, view) => {
      marker(ctx, view, { label: "GRADE", elevation: units.ft(-2) });
      drafting.calloutStack(ctx, {
        view, side: "left", x: units.in(48), topY: units.in(72),
        notes: [{ text: ['TYPE 3"\nCOVER ', units.in(3), " MIN."], bold: true }],
      });
    });
    const notes = itemsIn(m).filter((i) => i.note);
    const text = (system: "metric" | "imperial") => notes.flatMap((i) =>
      resolveNote(i, system)!.note.paragraphs.map((p) => p.runs.map((r) => r.text).join("")));
    expect(text("metric")).toEqual([`GRADE EL. -${lengthText(609.6, "metric")}`, 'TYPE 3"', "COVER 76 mm MIN."]);
    expect(text("imperial")).toEqual([`GRADE EL. -${lengthText(609.6)}`, 'TYPE 3"', 'COVER 3" MIN.']);
    const line = notes[1]!.note!.paragraphs[1]!;
    expect(line.align).toBe("right");
    expect(line.runs.every((run) => run.bold)).toBe(true);
    expect(line.runs[1]?.lengthLabel?.mm).toBeCloseTo(76.2);
  });
  it("refuses misspelt nested drawing options before reading the model", () => {
    const ctx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    const turn = { angleDeg: 90, bendRadius: units.in(3), extension: units.in(10), side: "left" as const, extensoin: units.in(8) };
    const rules = { text_text: 1, leader_txet: 2 };
    const annotations = { includeHatch: true, textClearenceMm: 1 };
    const entry = { text: "TEST", boldd: true };
    const rebar = { bar: "#4", spcaing: units.in(6) };
    expect(() => drafting.path(ctx, { view: "v", points: [], endTurn: turn })).toThrow(/extensoin.*extension/);
    expect(() => drafting.annotationConflicts(ctx, "v", { clearance: { rules } })).toThrow(/leader_txet.*leader_text/);
    expect(() => drafting.check(ctx, "v", { annotations })).toThrow(/textClearenceMm.*textClearanceMm/);
    expect(() => drafting.calloutStack(ctx, { view: "v", side: "left", x: units.in(0), topY: units.in(0), notes: [entry] })).toThrow(/boldd.*bold/);
    expect(() => reinforcement.label(ctx, rebar)).toThrow(/spcaing.*spacing/);
  });
  it("the glyph, its level line and its note are one group", async () => {
    const m = await build((ctx, view) => void marker(ctx, view, { elevation: units.ft(0), lineLength: units.in(30), id: "d" }));
    expect(new Set(itemsIn(m).map((i) => i.detailGroup)).size).toBe(1);
  });
  it("labels read the stated values and the project's units", async () => {
    let text = "";
    let metric = "";
    await build((ctx) => {
      text = reinforcement.label(ctx, { count: 4, bar: "#5", spacing: units.in(12), note: "TOP" });
      metric = reinforcement.label(ctx, { bar: "16M", spacing: units.in(12), at: "C/C", onCenter: "" });
    });
    expect(text).toBe('(4) #5 @ 12" O.C. TOP');
    expect(metric).toBe('16M C/C 12"');
  });
});

/** One reinforced section composed only from generic primitives, from its own dimensions. Used with several parameter sets. */
interface Section { width: number; depth: number; cover: number; tie: number; bar: number; count: number; scale: number }
function reinforcedSection(ctx: ScriptContext, view: string, s: Section): { items: string[] } {
  const items: string[] = [];
  items.push(drafting.region(ctx, { view, rect: { at: p(0, 0), width: units.in(s.width), height: units.in(s.depth) }, id: `conc-${s.width}` }));
  const t = s.cover + s.tie / 2;
  const tie = drafting.path(ctx, { view, points: [p(t, t), p(s.width - t, t), p(s.width - t, s.depth - t), p(t, s.depth - t)], closed: true, bendRadius: units.in(s.tie * 2), group: `tie-${s.width}` });
  const inset = s.cover + s.tie + s.bar / 2;
  const row = (y: number) => drafting.distribute(ctx, { view, path: [p(inset, y), p(s.width - inset, y)], count: s.count, diameter: units.in(s.scale / 16), group: `row-${s.width}-${y}` });
  items.push(...tie.items, ...row(inset).items, ...row(s.depth - inset).items);
  return { items };
}

describe("generalizes beyond one detail", () => {
  const SETS: Section[] = [
    { width: 12, depth: 12, cover: 1.5, tie: 0.375, bar: 0.75, count: 2, scale: 12 },
    { width: 18, depth: 24, cover: 3, tie: 0.5, bar: 0.625, count: 3, scale: 24 },
    { width: 40, depth: 16, cover: 2, tie: 0.5, bar: 1, count: 5, scale: 48 },
  ];
  it.each(SETS)("a section %#: bars and tie sit inside the concrete by the stated cover, at any size and scale", async (s) => {
    const m = await build((ctx, view) => void reinforcedSection(ctx, view, s), empty(), s.scale);
    const conc = itemsIn(m).filter((i) => i.shape === "region" && i.id.startsWith("conc"));
    const tie = itemsIn(m).filter((i) => i.detailGroup?.startsWith("tie"));
    const dots = itemsIn(m).filter((i) => i.id.includes("-d"));
    expect(dots).toHaveLength(2 * s.count);
    const c = bounds(conc as DrawingItem[]);
    const t = bounds(tie);
    near(t.x0 - c.x0, (s.cover + s.tie / 2) * IN); near(c.x1 - t.x1, (s.cover + s.tie / 2) * IN);
    near(t.y0 - c.y0, (s.cover + s.tie / 2) * IN); near(c.y1 - t.y1, (s.cover + s.tie / 2) * IN);
    // dots are exaggerated symbols: compare their centres
    const centres = (dots as DrawingItem[]).map((i) => ({ x: i.points.reduce((a, q) => a + q.x, 0) / i.points.length, y: i.points.reduce((a, q) => a + q.y, 0) / i.points.length }));
    const d = { x0: Math.min(...centres.map((q) => q.x)), x1: Math.max(...centres.map((q) => q.x)), y0: Math.min(...centres.map((q) => q.y)), y1: Math.max(...centres.map((q) => q.y)) };
    expect(d.x0).toBeGreaterThan(t.x0); expect(d.x1).toBeLessThan(t.x1);
    expect(d.y0).toBeGreaterThan(t.y0); expect(d.y1).toBeLessThan(t.y1);
  });
  it("any orientation: the same group rotated or mirrored with drafting.modify keeps its shapes and styles", async () => {
    const m = await build((ctx, view) => {
      const style = drafting.graphicStyle(ctx, { name: "Bar", projectionPen: "wide", id: "gs-g" });
      const bar1 = drafting.path(ctx, { view, points: [p(0, 30), p(0, 0), p(18, 0)], bendRadius: units.in(3), style, id: "r" });
      const bar2 = drafting.path(ctx, { view, points: [p(0, 30), p(0, 0), p(18, 0)], bendRadius: units.in(3), style, id: "m" });
      drafting.modify(ctx, { view, items: [...bar1.items], op: { op: "rotate", center: p(0, 0), angleDeg: 90 } });
      drafting.modify(ctx, { view, items: [...bar2.items], op: { op: "mirror", axisFrom: p(0, 0), axisTo: p(0, 1) } });
    });
    const r = itemsIn(m).filter((i) => i.id.startsWith("r-"));
    const mir = itemsIn(m).filter((i) => i.id.startsWith("m-"));
    expect(shapes(m)).toEqual({ line: 4, arc: 2 });
    expect(r.every((i) => i.styleRef === "gs-g") && mir.every((i) => i.styleRef === "gs-g")).toBe(true);
    // rotated 90° ccw: the 30 in leg that ran +y now runs -x; the 18 in leg that ran +x now runs +y
    const rb = bounds(r); near(rb.x0, -30 * IN); near(rb.y1, 18 * IN);
    // mirrored across the y axis: the foot runs -x
    const mb = bounds(mir); near(mb.x0, -18 * IN); near(mb.y1, 30 * IN);
  });
  it("any trade: the same path draws a conduit run with bends, at its width, in a mechanical detail", async () => {
    const m = await build((ctx, view) => void drafting.path(ctx, { view, points: [p(0, 0), p(60, 0), p(60, 40), p(100, 40)], bendRadius: units.in(6), width: units.in(2), weight: "medium" }), empty(), 16, "mechanical");
    expect(shapes(m).arc).toBeGreaterThanOrEqual(4);
    expect(itemsIn(m).every((i) => i.lineStyle?.weight === "medium")).toBe(true);
  });
  it("annotations are data: leader targets follow the geometry, and placement and side change with the inputs", async () => {
    const at = async (side: "left" | "right", x: number) => {
      const m = await build((ctx, view) => {
        const g = drafting.path(ctx, { view, points: [p(0, 0), p(40, 0)], id: "bar" });
        void g;
        drafting.calloutStack(ctx, { view, side, x: units.in(x), topY: units.in(20), notes: [{ text: reinforcement.label(ctx, { count: 3, bar: "#6" }), to: p(40, 0) }] });
      });
      return itemsIn(m).filter((i) => i.note);
    };
    const [l, r] = [await at("left", -10), await at("right", 50)];
    const lx = (l[0]!.points[0] as { x: number }).x;
    const rx = (r[0]!.points[0] as { x: number }).x;
    expect(lx).toBeLessThan(0);
    expect(rx).toBeGreaterThan(40 * IN);
  });
});

describe("styles, rendering, print and editing", () => {
  const styled = async () =>
    build((ctx, view) => {
      const barStyle = drafting.graphicStyle(ctx, { name: "Rebar", projectionPen: "wide", id: "gs-bar" });
      const dot = drafting.graphicStyle(ctx, { name: "Rebar section", fill: "solid", grey: 0, cutPen: "thin", id: "gs-dot" });
      drafting.path(ctx, { view, points: [p(0, 0), p(20, 0), p(20, 10)], bendRadius: units.in(2), style: barStyle, id: "bar" });
      drafting.path(ctx, { view, points: [p(0, 6), p(20, 6)], style: barStyle, weight: "thin", id: "own" });
      drafting.distribute(ctx, { view, path: [p(6, 3), p(12, 3)], count: 2, diameter: units.in(0.6), style: dot, id: "dot" });
      const sheet = documents.sheet(ctx, { number: "S-9", name: "Reinforcement" });
      documents.place(ctx, sheet, view, { x: units.in(10), y: units.in(10) });
    });

  it("every item names the style; the item's own weight wins; the style's pen draws the rest", async () => {
    const m = await styled();
    expect(itemsIn(m).every((i) => i.styleRef !== undefined)).toBe(true);
    const prims = buildViewScene(m, "d-1").scene.primitives.filter((q) => q.kind === "line");
    expect(prims.some((q) => q.pen === "wide")).toBe(true);
    expect(prims.some((q) => q.pen === "thin")).toBe(true);
  });
  it("prints to PDF, and refuses a style that sets what a path can't draw", async () => {
    const m = await styled();
    const sheetId = Object.values(m.elements).find((e) => e.kind === "sheet")!.id;
    const scene = buildSheetSceneFor(m, sheetId, { projectName: "t" });
    expect(scene.graphicStyleUse?.problems).toEqual([]);
    expect((await renderSheetPdf(scene, META)).bytes.length).toBeGreaterThan(1000);
    const bad = await build((ctx, view) => {
      const s = drafting.graphicStyle(ctx, { name: "Fill on a bar", fill: "opaque", id: "gs-bad" });
      drafting.path(ctx, { view, points: [p(0, 0), p(10, 0)], style: s });
      const sheet = documents.sheet(ctx, { number: "S-8", name: "Bad" });
      documents.place(ctx, sheet, view, { x: units.in(10), y: units.in(10) });
    });
    const id = Object.values(bad.elements).find((e) => e.kind === "sheet")!.id;
    await expect(renderSheetPdf(buildSheetSceneFor(bad, id, { projectName: "t" }), META)).rejects.toThrow(/styles/);
  });
  it("is native and editable: it survives save and reopen, copy, undo and a changed point", async () => {
    const m = await styled();
    const reopened = JSON.parse(canonicalJson(m)) as ModelState;
    expect(buildViewScene(reopened, "d-1").scene.primitives).toEqual(buildViewScene(m, "d-1").scene.primitives);
    let seq = 0;
    const history: Changeset[] = [];
    const run = (head: ModelState, command: unknown) => {
      const d = withUpgradePolicy(() => true, () => planCommit(head, history, { idempotencyKey: `k${++seq}`, baseRevision: head.revision, actor: { id: "a", name: "A", kind: "human" }, command: commandSchema.parse(command) }, () => "2026-12-24T00:00:00Z"));
      if (!d.ok) throw new Error(d.error.message);
      history.push(d.changeset);
      return d;
    };
    const first = itemsIn(m).find((i) => i.id.startsWith("bar"))!;
    const moved = run(m, { type: "update_drawing_item", itemId: first.id, points: first.points.map((q) => ({ x: q.x + 100, y: q.y })) });
    expect((moved.model.elements[first.id] as DrawingItem).points[0]!.x).toBeCloseTo(first.points[0]!.x + 100);
    expect((moved.model.elements[first.id] as DrawingItem).styleRef).toBe("gs-bar");
    const undone = run(moved.model, { type: "undo", revision: moved.changeset.revision });
    expect((undone.model.elements[first.id] as DrawingItem).points).toEqual(first.points);
    const v2 = run(m, { type: "create_view", viewId: "d-2", name: "Copy", viewType: "detail", props: { scale: 24 } });
    const ids = itemsIn(m).filter((i) => i.detailGroup === first.detailGroup).map((i) => i.id);
    const copied = run(v2.model, { type: "copy_drawing_items", itemIds: ids, toOwnerId: "d-2", idPrefix: "cp" });
    const copies = itemsIn(copied.model, "d-2");
    expect(copies).toHaveLength(ids.length);
    expect(copies.every((i) => i.styleRef === "gs-bar")).toBe(true);
    const groups = new Set(copies.map((i) => i.detailGroup));
    expect(groups.size).toBe(1);
    expect(groups.has(first.detailGroup)).toBe(false);
  });
  it("drafting.groups lists what was drawn", async () => {
    let info: ReadonlyArray<{ group: string; items: number; kinds: Record<string, number> }> = [];
    const m = await build((ctx, view) => {
      drafting.path(ctx, { view, points: [p(0, 0), p(20, 0), p(20, 10)], bendRadius: units.in(2), group: "bar-a" });
      drafting.distribute(ctx, { view, path: [p(0, 5), p(10, 5)], count: 3, diameter: units.in(1), group: "dots-a" });
      info = drafting.groups(ctx, view);
    });
    expect(info.map((g) => [g.group, g.items])).toEqual([["bar-a", 3], ["dots-a", 3]]);
    expect(info[0]?.kinds).toEqual({ line: 2, arc: 1 });
    expect(itemsIn(m)).toHaveLength(6);
  });
});
