// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Water, air, vapor and thermal control as records on real parts and layers.
 * Every length here is measured from the bodies: change a body and the lap,
 * the finding and the order change with it.
 */
import { BARRIER_RULES, barriersOf } from "@permitzip/bim-pack-architecture";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { serverProtocol } from "@permitzip/bim-sync";
import { barriers, building, ctxFirstKitCalls, defineScript, equipment, parts, rendering, resolveValues, runScript, searchReference, sliceModel, units, type BarrierReview, type ScriptContext, type ScriptDefinition } from "../src";
import example from "../examples/barrier-laps";

const EMPTY: ModelState = { modelId: "script-barriers", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const inch = units.in, ft = units.ft;

function apply(start: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((model, cmd) => {
    const res = executeCommand(model, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (model.revision + 1) as Revision };
  }, start));
}

async function run(script: ScriptDefinition, start = EMPTY, values: Record<string, boolean> = {}) {
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], serverProtocol().features), values: resolveValues(script.manifest, values), scriptHash: "barriers-test" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  return { model: apply(start, out.batches), report: (label: string) => out.report?.find((r) => r.label === label)?.value };
}
const script = (body: (ctx: ScriptContext) => void) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });

/** What the model check says, by rule. */
function checked(model: ModelState) {
  const engine = new LintEngine(BARRIER_RULES);
  engine.build(model);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).map((f) => ({ rule: f.rule, severity: f.severity, message: f.message, ids: f.elementIds }));
}
const rulesOf = (model: ModelState) => checked(model).map((f) => f.rule);

/** A wall 20 ft long, outside to the south, whose outer layer is a 0.04 in. sheet. Strips stand on its outer face. */
const SHEET = 0.04;
interface Site { readonly level: string; readonly wall: string; strip(name: string, box: { x: number; width: number; z: number; height: number; off?: number }): string }
function site(ctx: ScriptContext): Site {
  const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const material = (id: string) => rendering.defineMaterial(ctx, { id: `project.${id}`, name: id, color: "#888888" });
  const set = rendering.defineLayerSet(ctx, { id: "project.w", name: "Wall", layers: [
    { material: material("sheet"), thickness: inch(SHEET), function: "membrane" }, { material: material("board"), thickness: inch(6), function: "structure" },
  ] });
  const wall = building.wall(ctx, { id: "wall", level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, height: ft(10), thickness: inch(6 + SHEET) });
  rendering.setFaceMaterials(ctx, wall, { exteriorSide: "right" });
  rendering.setLayerSet(ctx, wall, set);
  return {
    level, wall,
    strip(name, { x, width, z, height, off = 0 }) {
      const p = parts.part(name, { type: "Strip", category: "generic" });
      p.box({ length: inch(width), width: inch(SHEET), height: inch(height) }, { id: "leaf" });
      ctx.edit({ type: "save_part_types", label: name, types: [{ typeId: `t.${name}`, definition: p.build() }] });
      return equipment.place(ctx, { level, type: `t.${name}`, at: { x: inch(x), y: inch(-(6 + SHEET) / 2 - SHEET * (off + 0.5)) }, height: inch(z), mark: name }).id;
    },
  };
}
const EDGES = ["top", "bottom", "start", "end"] as const;
/** Every edge that isn't lapped is said to stop at a bar, so a test sees only what it is about. */
const barred = (ctx: ScriptContext, ...pieces: readonly string[]) => pieces.forEach((piece) => barriers.end(ctx, { piece, edges: EDGES, end: "termination_bar" }));

describe("a flashed window", () => {
  it("measures every lap, puts the pieces in order and finds nothing wrong", async () => {
    const { model, report } = await run(example);
    expect(report("Found")).toEqual([]);
    expect(checked(model)).toEqual([]);
    // Mounted at the opening, the flashings turn into it without a clash.
    const engine = new LintEngine();
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-hard"] })).toEqual([]);
    expect(report("Laps")).toEqual(expect.arrayContaining([
      "Sill flashing over Wall sheet: 4 in., 4 in. required", "West jamb flashing over Sill flashing: 3 in., 3 in. required",
      "Head flashing over East jamb flashing: 1 in., 1 in. required", "Wall sheet over Head flashing: 4 in., 4 in. required",
    ]));
    expect(report("Install order")).toEqual([
      "1. Install Wall sheet", "2. Install Sill flashing", expect.stringMatching(/^3\. Install (East|West) jamb/), expect.stringMatching(/^4\. Install (East|West) jamb/),
      "5. Install Head flashing", "6. Lay Wall sheet down over Head flashing",
    ]);
    // Nobody said the materials may touch, so that is listed and never passed.
    expect(report("Not checked")).toHaveLength(8);
  });

  it("gives one reversed lap, naming both pieces, when the sill goes behind the wall sheet", async () => {
    const { model } = await run(example, EMPTY, { reverse_sill: true });
    const reversed = checked(model).filter((f) => f.rule === "barrier-reversed-lap");
    expect(reversed).toHaveLength(1);
    expect(reversed[0]?.message).toMatch(/Wall sheet laps over Sill flashing.*faces uphill/);
  });

  it("finds a lap cut short, with both lengths and who asks for it", async () => {
    const { model } = await run(example, EMPTY, { short_lap: true });
    expect(checked(model).filter((f) => f.rule === "barrier-short-lap").map((f) => f.message)).toContainEqual(expect.stringMatching(/^Sill flashing laps Wall sheet 0'-2"\. 0'-4" is required \(Sample detail/));
  });

  it("follows the bodies: delete the head flashing and its laps and the bare edge are reported", async () => {
    const { model } = await run(example);
    const head = barriersOf(model).pieces.find((p) => p.label === "Head flashing");
    if (!head?.element) throw new Error("no head flashing");
    const gone = apply(model, [{ type: "delete_elements", ids: [head.element.id], policy: "disconnect" } as Command]);
    expect(new Set(rulesOf(gone))).toContain("barrier-piece-missing");
  });
});

describe("laps on a wall", () => {
  /** An upper and a lower strip, 6 in. of lap; `upperOut` puts the upper one outside. */
  const pair = (o: { upperOut: boolean; statedUpper?: boolean; bond?: "adhered" | "loose"; cover?: boolean; controls?: "water" | "air"; required?: number; compatible?: boolean }) => script((ctx) => {
    const s = site(ctx);
    const piece = (id: string, name: string) => barriers.piece(ctx, { element: id, controls: o.controls ?? "water", substrate: s.wall, name });
    const lower = piece(s.strip("lower", { x: 60, width: 40, z: 10, height: 30, off: o.upperOut ? 0 : 1 }), "Lower");
    const upper = piece(s.strip("upper", { x: 60, width: 40, z: 34, height: 30, off: o.upperOut ? 1 : 0 }), "Upper");
    const [over, under] = (o.statedUpper ?? o.upperOut) ? [upper, lower] : [lower, upper];
    barriers.lap(ctx, { over, under, ...(o.bond ? { bond: o.bond } : {}), ...(o.required ? { required: inch(o.required), basis: "Test" } : {}), ...(o.compatible === undefined ? {} : { compatible: o.compatible, compatibleBasis: "Test chart" }) });
    const all = [lower, upper];
    if (o.cover) {
      const cover = piece(s.strip("cover", { x: 60, width: 40, z: 38, height: 40, off: 2 }), "Cover");
      barriers.lap(ctx, { over: cover, under: lower, bond: "adhered" });
      barriers.lap(ctx, { over: cover, under: upper, bond: "adhered" });
      all.push(cover);
    }
    barred(ctx, ...all);
    ctx.report("Review", barriers.review(ctx));
  });

  it("passes the upper sheet outside, and fails the lower one outside", async () => {
    expect(rulesOf((await run(pair({ upperOut: true, bond: "loose" }))).model)).toEqual([]);
    const wrong = checked((await run(pair({ upperOut: false, bond: "loose" }))).model);
    expect(wrong.map((f) => [f.rule, f.severity])).toEqual([["barrier-reversed-lap", "error"]]);
  });

  it("only warns where a sealed bond holds the water out, and says nothing where a third piece covers the edge", async () => {
    expect(checked((await run(pair({ upperOut: false, bond: "adhered" }))).model).map((f) => [f.rule, f.severity])).toEqual([["barrier-reversed-lap", "warning"]]);
    expect(rulesOf((await run(pair({ upperOut: false, bond: "loose", cover: true }))).model)).not.toContain("barrier-reversed-lap");
  });

  it("takes a metal cap that really covers the edge, and not one that stops short", async () => {
    const parapet = (capAt: number) => script((ctx) => {
      const s = site(ctx);
      // The leg of the sheet that comes over the top, the wall sheet outside it, and a cap whose drip leg hangs over both.
      const [leg, sheet, cap] = [s.strip("leg", { x: 60, width: 40, z: 100, height: 12 }), s.strip("sheet", { x: 60, width: 40, z: 40, height: 70, off: 1 }), s.strip("cap", { x: 60, width: 40, z: capAt, height: 6, off: 2 })];
      const [under, over] = [leg, sheet].map((element) => barriers.piece(ctx, { element, controls: "water", substrate: s.wall }));
      if (!under || !over) return;
      barriers.lap(ctx, { over, under, bond: "loose" });
      barriers.end(ctx, { piece: over, edges: "top", end: "under_cap", to: cap });
    });
    expect(rulesOf((await run(parapet(108))).model)).not.toContain("barrier-reversed-lap");
    expect(rulesOf((await run(parapet(114))).model)).toContain("barrier-reversed-lap");
  });

  it("finds a lap modelled the other way round from how it is stated", async () => {
    expect(rulesOf((await run(pair({ upperOut: false, statedUpper: true, bond: "loose" }))).model)).toContain("barrier-drawn-other-way");
  });

  it("compares the measured lap with the stated one, and lists it when nobody states one", async () => {
    expect(rulesOf((await run(pair({ upperOut: true, bond: "loose", required: 6 }))).model)).toEqual([]);
    expect(rulesOf((await run(pair({ upperOut: true, bond: "loose", required: 6.5 }))).model)).toEqual(["barrier-short-lap"]);
    const review = (await run(pair({ upperOut: true, bond: "loose" }))).report("Review") as unknown as BarrierReview;
    expect(review.laps[0]?.lapMm).toBeCloseTo(6 * 25.4, 1);
    expect(review.notChecked.map((n) => n.what).sort()).toEqual(["compatibility", "required_lap"]);
  });

  it("asks an air lap to seal", async () => {
    expect(rulesOf((await run(pair({ upperOut: true, bond: "loose", controls: "air" }))).model)).toEqual(["barrier-lap-not-sealed"]);
    expect(rulesOf((await run(pair({ upperOut: true, bond: "adhered", controls: "air" }))).model)).toEqual([]);
    // Unstated is not checked, and it isn't a pass.
    const { model, report } = await run(pair({ upperOut: true, controls: "air" }));
    expect(rulesOf(model)).toEqual([]);
    expect((report("Review") as unknown as BarrierReview).notChecked.map((n) => n.what)).toContain("bond");
  });

  it("repeats a stated incompatibility and never works one out", async () => {
    const bad = checked((await run(pair({ upperOut: true, bond: "loose", compatible: false }))).model);
    expect(bad.map((f) => f.rule)).toEqual(["barrier-not-compatible"]);
    expect(bad[0]?.message).toContain("Test chart");
    expect(rulesOf((await run(pair({ upperOut: true, bond: "loose", compatible: true }))).model)).toEqual([]);
  });
});

describe("edges, gaps and what goes through", () => {
  it("finds two pieces that don't meet, with the distance", async () => {
    const apart = (z: number) => script((ctx) => {
      const s = site(ctx);
      const a = barriers.piece(ctx, { element: s.strip("low", { x: 60, width: 40, z: 10, height: 20 }), controls: "water", substrate: s.wall, name: "Low" });
      const b = barriers.piece(ctx, { element: s.strip("high", { x: 60, width: 40, z, height: 20, off: 1 }), controls: "water", substrate: s.wall, name: "High" });
      barriers.lap(ctx, { over: b, under: a });
      barred(ctx, a, b);
    });
    const [gap, ...more] = checked((await run(apart(32))).model);
    expect([gap?.rule, more]).toEqual(["barrier-gap", []]);
    expect(gap?.message).toContain(`0'-2"`);
    expect(rulesOf((await run(apart(26))).model)).toEqual([]);
  });

  it("finds an edge nobody ends, an end that doesn't reach, and an open edge that faces uphill", async () => {
    const one = (say: (ctx: ScriptContext, piece: string, bead: string) => void) => script((ctx) => {
      const s = site(ctx);
      const piece = barriers.piece(ctx, { element: s.strip("sheet", { x: 60, width: 40, z: 10, height: 20 }), controls: "water", substrate: s.wall, name: "Sheet" });
      barriers.end(ctx, { piece, edges: ["bottom", "start", "end"], end: "termination_bar" });
      say(ctx, piece, s.strip("bead", { x: 60, width: 30, z: 30, height: 0.3 }));
    });
    expect(rulesOf((await run(one(() => undefined))).model)).toEqual(["barrier-edge-no-end"]);
    expect(rulesOf((await run(one((ctx, piece) => barriers.end(ctx, { piece, edges: "top", end: "open_to_drain" })))).model)).toEqual(["barrier-open-edge-uphill"]);
    const short = checked((await run(one((ctx, piece, bead) => barriers.end(ctx, { piece, edges: "top", end: "sealed", to: bead })))).model);
    expect(short.map((f) => f.rule)).toEqual(["barrier-gap"]);
    // The bead is 10 in. shorter than the edge.
    expect(short[0]?.message).toMatch(/top edge of Sheet doesn't reach/);
    expect(rulesOf((await run(one((ctx, piece) => barriers.end(ctx, { piece, edges: "top", end: "reglet" })))).model)).toEqual([]);
  });

  it("tells a joint nobody stated from a length with nothing at it", async () => {
    const seam = (neighbour: number) => script((ctx) => {
      const s = site(ctx);
      const piece = (name: string, box: { x: number; width: number; z: number; height: number; off?: number }) => barriers.piece(ctx, { element: s.strip(name, box), controls: "water", substrate: s.wall, name });
      const sheet = piece("Sheet", { x: 60, width: 40, z: 10, height: 20 }), patch = piece("Patch", { x: 45, width: 10, z: 28, height: 10, off: 1 });
      // Its top edge: 10 in. under the patch, and up to 30 in. against a sheet nobody has said anything about.
      const next = piece("Next", { x: 50 + neighbour / 2, width: neighbour, z: 30, height: 20 });
      barriers.lap(ctx, { over: patch, under: sheet });
      barriers.end(ctx, { piece: sheet, edges: ["bottom", "start", "end"], end: "termination_bar" });
      barred(ctx, patch, next);
    });
    const met = checked((await run(seam(30))).model);
    expect(met.map((f) => [f.rule, f.severity])).toEqual([["barrier-edge-no-end", "warning"]]);
    expect(met[0]?.message).toBe("The top edge of Sheet lies against Next, but no lap or end is stated there");
    // A shorter neighbour leaves the rest bare, and that is still a gap with its own length.
    const part = checked((await run(seam(20))).model);
    expect(part.map((f) => f.rule).sort()).toEqual(["barrier-edge-no-end", "barrier-gap"]);
    expect(part.find((f) => f.rule === "barrier-gap")?.message).toMatch(/^0'-9 [0-9/]+" of the top edge of Sheet is bare/);
  });

  it("takes every edge of a turned-up end as the end dam's, once the end dam is stated", async () => {
    const flashing = (dam: boolean) => script((ctx) => {
      const s = site(ctx);
      const p = parts.part("head", { type: "Head flashing", category: "generic" });
      p.box({ length: inch(40), width: inch(SHEET), height: inch(6) }, { id: "back" })
        .box({ length: inch(40), width: inch(3), height: inch(SHEET) }, { y: inch(-1.5 - SHEET / 2), id: "shelf" })
        .box({ length: inch(SHEET), width: inch(3), height: inch(1) }, { x: inch(20 - SHEET / 2), y: inch(-1.5 - SHEET / 2), id: "right" })
        .box({ length: inch(SHEET), width: inch(3), height: inch(1) }, { x: inch(-20 + SHEET / 2), y: inch(-1.5 - SHEET / 2), id: "left" });
      ctx.edit({ type: "save_part_types", label: "head", types: [{ typeId: "t.head", definition: p.build() }] });
      const placed = equipment.place(ctx, { level: s.level, type: "t.head", at: { x: inch(120), y: inch(-(6 + SHEET) / 2 - SHEET / 2) }, height: inch(60), mark: "H1" }).id;
      const piece = barriers.piece(ctx, { element: placed, controls: "water", substrate: s.wall, name: "Head flashing" });
      const cover = barriers.piece(ctx, { element: s.strip("cover", { x: 120, width: 40, z: 62, height: 10, off: 1 }), controls: "water", substrate: s.wall, name: "Cover" });
      barriers.lap(ctx, { over: cover, under: piece });
      barred(ctx, cover);
      barriers.end(ctx, { piece, edges: ["bottom", "out"], end: "drip_edge" });
      barriers.end(ctx, { piece, edges: ["start", "end"], end: dam ? "end_dam" : "termination_bar" });
    });
    expect(checked((await run(flashing(true))).model)).toEqual([]);
    // Only an end dam covers its leaf. Said any other way, the two leaves' top edges are still open.
    expect(checked((await run(flashing(false))).model).map((f) => f.message)).toEqual([expect.stringMatching(/^0'-[56].* of the top edge of Head flashing is bare/)]);
  });

  it("finds a post through the sheet until a collar that touches both is stated", async () => {
    const through = (collar: "none" | "stated" | "unstated", second: "absent" | "sealed" | "open" = "absent") => script((ctx) => {
      const s = site(ctx);
      const wrb = barriers.piece(ctx, { element: s.wall, layer: 1, controls: ["water", "air"], name: "Wall sheet" });
      barred(ctx, wrb);
      const post = parts.part("post", { type: "Post", category: "generic" });
      post.box({ length: inch(4), width: inch(20), height: inch(4) });
      if (second !== "absent") post.box({ length: inch(4), width: inch(20), height: inch(4) }, { x: inch(24), id: "second" });
      const ring = parts.part("collar", { type: "Collar", category: "generic" });
      ring.box({ length: inch(12), width: inch(SHEET), height: inch(4) }, { base: inch(4), id: "over" }).box({ length: inch(12), width: inch(SHEET), height: inch(4) }, { base: inch(-4), id: "below" })
        .box({ length: inch(4), width: inch(SHEET), height: inch(4) }, { x: inch(4), id: "right" }).box({ length: inch(4), width: inch(SHEET), height: inch(4) }, { x: inch(-4), id: "left" });
      ctx.edit({ type: "save_part_types", label: "post", types: [{ typeId: "t.post", definition: post.build() }, { typeId: "t.collar", definition: ring.build() }] });
      equipment.place(ctx, { level: s.level, type: "t.post", at: { x: inch(120), y: inch(0) }, height: inch(40), mark: "P1" });
      if (collar === "none") return;
      for (const x of second === "sealed" ? [120, 144] : [120]) {
        const placed = equipment.place(ctx, { level: s.level, type: "t.collar", at: { x: inch(x), y: inch(-(6 + SHEET) / 2 - SHEET / 2) }, height: inch(40), mark: x === 120 ? "C1" : "C2" }).id;
        if (collar === "unstated") return;
        const piece = barriers.piece(ctx, { element: placed, controls: ["water", "air"], substrate: s.wall, name: "Collar" });
        barriers.lap(ctx, { over: piece, under: wrb, bond: "adhered" });
        barred(ctx, piece);
      }
      const review = barriers.review(ctx);
      ctx.report("Open along wall", review.findings.filter((f) => f.rule === "barrier-gap").map((f) => f.at.x));
      ctx.report("Gaps", review.findings.filter((f) => f.rule === "barrier-gap").map((f) => f.message));
    });
    const open = checked((await run(through("none"))).model).filter((f) => f.rule === "barrier-gap");
    expect(open.map((f) => f.message)).toEqual([expect.stringMatching(/P1.* goes through Wall sheet.*water and air/)]);
    expect(rulesOf((await run(through("unstated"))).model).filter((r) => r === "barrier-gap").length).toBeGreaterThan(0);
    const closed = await run(through("stated"));
    expect(rulesOf(closed.model)).not.toContain("barrier-gap");
    expect(closed.report("Gaps")).toEqual([]);
    // The second crossing is 12 ft (3657.6 mm) from the origin.
    const pair = await run(through("stated", "open"));
    expect(pair.report("Open along wall")).toEqual([expect.closeTo(3657.6)]);
    const engine = new LintEngine(BARRIER_RULES);
    engine.build(pair.model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "barrier-gap").map((f) => f.at.x_ft)).toEqual([12]);
    const both = await run(through("stated", "sealed"));
    expect(both.report("Gaps")).toEqual([]);
    expect(rulesOf(both.model)).not.toContain("barrier-gap");
  });

  it("finds an opening nothing flashes", async () => {
    const window = (sealed: boolean) => script((ctx) => {
      const s = site(ctx);
      const w = building.window(ctx, { wall: s.wall, along: ft(10), width: ft(3), height: ft(4), sill: ft(3), mark: "W1" });
      const sheet = barriers.piece(ctx, { element: s.wall, layer: "project.sheet", controls: "water", name: "Wall sheet" });
      barred(ctx, sheet);
      if (sealed) barriers.end(ctx, { piece: sheet, edges: EDGES, opening: w, end: "termination_bar" });
    });
    // Bars round the wall say nothing about the window in it.
    expect(checked((await run(window(false))).model).map((f) => f.message)).toEqual([expect.stringMatching(/^Nothing covers the .* edges of Wall sheet at window W1/)]);
    expect(rulesOf((await run(window(true))).model)).toEqual([]);
  });
});

describe("roofs, order and refusals", () => {
  /** Two membranes on a roof that rises north 1/4 in. per foot, lapped 6 in. */
  const roof = (northOver: boolean, rise = 0.25 / 12) => script((ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const deck = (id: string, y0: number, y1: number, lift: number) => building.roof(ctx, {
      id, level, points: [{ x: ft(0), y: ft(y0) }, { x: ft(10), y: ft(y0) }, { x: ft(10), y: ft(y1) }, { x: ft(0), y: ft(y1) }], form: "shed", slopeRise: rise, slopeDirectionDeg: 90,
      baseOffset: inch(120 + lift + (y0 * 12) * rise), thickness: inch(SHEET),
    });
    const south = barriers.piece(ctx, { element: deck("south", 0, 5, northOver ? 0 : SHEET), controls: "water", name: "South sheet" });
    const north = barriers.piece(ctx, { element: deck("north", 4.5, 10, northOver ? SHEET : 0), controls: "water", name: "North sheet" });
    barriers.lap(ctx, { ...(northOver ? { over: north, under: south } : { over: south, under: north }), required: inch(6), basis: "Test", bond: "loose" });
    for (const piece of [south, north]) barriers.end(ctx, { piece, edges: ["north", "south", "east", "west"], end: "termination_bar" });
    ctx.report("Review", barriers.review(ctx));
  });

  it("puts the uphill sheet on top", async () => {
    const good = await run(roof(true));
    expect(checked(good.model)).toEqual([]);
    expect((good.report("Review") as unknown as BarrierReview).laps[0]).toMatchObject({ lies: "across" });
    expect(rulesOf((await run(roof(false))).model)).toEqual(["barrier-reversed-lap"]);
  });

  it("orders under before over, says a loop, and takes the one folded back as closed last", async () => {
    const ring = (last: boolean) => script((ctx) => {
      const s = site(ctx);
      const [a, b, c] = ["A", "B", "C"].map((name, i) => barriers.piece(ctx, { element: s.strip(name, { x: 60, width: 40, z: 10 + i * 5, height: 30, off: i }), controls: "water", substrate: s.wall, name }));
      if (!a || !b || !c) return;
      barriers.lap(ctx, { over: b, under: a, bond: "adhered" });
      barriers.lap(ctx, { over: c, under: b, bond: "adhered" });
      barriers.lap(ctx, { over: a, under: c, bond: "adhered", foldedBack: last });
      ctx.report("Order", barriers.review(ctx).order.map((o) => o.text));
      ctx.report("Order of B and C", barriers.review(ctx, { pieces: [b, c] }).order.map((o) => `${o.step}. ${o.text}`));
    });
    const loop = await run(ring(false));
    expect(checked(loop.model).filter((f) => f.rule === "barrier-install-loop")).toHaveLength(1);
    expect(loop.report("Order")).toEqual([]);
    const closed = await run(ring(true));
    expect(rulesOf(closed.model)).not.toContain("barrier-install-loop");
    expect(closed.report("Order")).toEqual(["Install A", "Install B", "Install C", "Lay A down over C"]);
    expect(closed.report("Order of B and C")).toEqual(["1. Install B", "2. Install C"]);
  });

  it("places a piece among the layers of its wall by where it is drawn, not after all of them", async () => {
    const order = (inner: "gypsum" | "none") => script((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const layer = (id: string, thickness: number, fn: string) => ({ material: rendering.defineMaterial(ctx, { id: `project.${id}`, name: id, color: "#888888" }), thickness: inch(thickness), function: fn });
      const set = rendering.defineLayerSet(ctx, { id: "project.w2", name: "Wall", layers: [
        layer("outer", SHEET, "membrane"), layer("space", 0.5, "air_gap"), layer("membrane", SHEET, "membrane"), layer("board", 6, "structure"), ...(inner === "none" ? [] : [layer("vapor", SHEET, "membrane"), layer("lining", SHEET, "finish")]),
      ] });
      const thick = 6.5 + SHEET * (inner === "none" ? 2 : 4);
      const wall = building.wall(ctx, { id: "wall", level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, height: ft(10), thickness: inch(thick) });
      rendering.setFaceMaterials(ctx, wall, { exteriorSide: "right" });
      rendering.setLayerSet(ctx, wall, set);
      const p = parts.part("strip", { type: "Strip", category: "generic" });
      p.box({ length: inch(40), width: inch(SHEET), height: inch(10) }, { id: "leaf" });
      ctx.edit({ type: "save_part_types", label: "strip", types: [{ typeId: "t.strip", definition: p.build() }] });
      // `deep` runs in from the outer face: in the space behind the outer sheet, or on the inside of the wall.
      const strip = (name: string, z: number, deep: number) => barriers.piece(ctx, {
        element: equipment.place(ctx, { level, type: "t.strip", at: { x: inch(120), y: inch(-thick / 2 + deep) }, height: inch(z), mark: name }).id, controls: "water", substrate: wall, name,
      });
      const layerPiece = (name: string) => barriers.piece(ctx, { element: wall, layer: `project.${name}`, controls: "water", name });
      const outer = layerPiece("outer"), membrane = layerPiece("membrane");
      if (inner !== "none") { layerPiece("lining"); layerPiece("vapor"); }
      // Low is lapped over the membrane, high over low, and the outer sheet over high. Nobody laps the outer sheet and low.
      const low = strip("low", 10, 0.4), high = strip("high", 16, 0.3);
      strip("alone", 60, 0.4);
      if (inner !== "none") strip("room side", 0, thick + 0.1);
      barriers.lap(ctx, { over: low, under: membrane });
      barriers.lap(ctx, { over: high, under: low });
      barriers.lap(ctx, { over: outer, under: high });
      ctx.report("Order", barriers.review(ctx).order.map((o) => o.text.replace("Install ", "")));
    });
    const plain = await run(order("none"));
    expect(rulesOf(plain.model)).not.toContain("barrier-install-loop");
    // `alone` has no lap at all, and still goes on the membrane and under the outer sheet.
    expect(plain.report("Order")).toEqual(["membrane", "low", "high", "alone", "outer"]);
    const both = (await run(order("gypsum"))).report("Order") as string[];
    expect(both).toHaveLength(8);
    // On the inner side the order runs inward from the structure, and neither side waits for the other.
    expect(["vapor", "lining", "room side"].map((n) => both.indexOf(n))).toEqual([...["vapor", "lining", "room side"].map((n) => both.indexOf(n))].sort((x, y) => x - y));
    expect(both.filter((n) => ["membrane", "low", "high", "alone", "outer"].includes(n))).toEqual(["membrane", "low", "high", "alone", "outer"]);
  });

  it("refuses a length with no source, an unknown option, a layer on a part and the same lap twice", async () => {
    const said = async (body: (ctx: ScriptContext, wrb: string, strip: string) => void) => run(script((ctx) => {
      const s = site(ctx);
      body(ctx, barriers.piece(ctx, { element: s.wall, layer: 1, controls: "water" }), barriers.piece(ctx, { element: s.strip("s", { x: 60, width: 40, z: 10, height: 30 }), controls: "water" }));
    }));
    await expect(said((ctx, under, over) => barriers.lap(ctx, { over, under, required: inch(4) }))).rejects.toThrow(/where the required lap comes from/);
    await expect(said((ctx, under, over) => barriers.lap(ctx, { over, under, compatible: true }))).rejects.toThrow(/who states/);
    await expect(said((ctx, under, over) => barriers.lap(ctx, { over, under, lapp: 4 } as never))).rejects.toThrow(/Unknown.*lapp/);
    await expect(said((ctx, under, over) => { barriers.lap(ctx, { over, under }); barriers.lap(ctx, { over, under }); })).rejects.toThrow(/already states this lap/);
    await expect(said((ctx, under, over) => { barriers.lap(ctx, { over, under }); barriers.lap(ctx, { over: under, under: over }); })).rejects.toThrow(/make each place its own piece/);
    await expect(said((ctx, piece) => barriers.end(ctx, { piece, edges: "top", end: "sealed" }))).rejects.toThrow(/Name what the edge is sealed to/);
    await expect(run(script((ctx) => { barriers.piece(ctx, { element: site(ctx).strip("s", { x: 60, width: 40, z: 10, height: 30 }), layer: 1, controls: "water" }); }))).rejects.toThrow(/Only a wall, a floor or a roof has layers/);
  });

  it("says a layer it can't find is not measured, instead of passing it", async () => {
    const { report } = await run(script((ctx) => {
      barriers.piece(ctx, { element: site(ctx).wall, layer: "project.none", controls: "water", name: "Lost" });
      ctx.report("Review", barriers.review(ctx));
    }));
    expect((report("Review") as unknown as BarrierReview).notChecked).toEqual([expect.objectContaining({ what: "shape", message: expect.stringContaining('no layer "project.none"') })]);
  });
});

it("measures the layers behind a recess whole, and says which layer the recess is cut into", async () => {
  const areas = async (angle: number, depthIn: number | null) => {
    const { model } = await run(script((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const material = (id: string) => rendering.defineMaterial(ctx, { id: `project.${id}`, name: id, color: "#888888" });
      const set = rendering.defineLayerSet(ctx, { id: "project.w", name: "Wall", layers: [
        { material: material("board"), thickness: inch(1) }, { material: material("core"), thickness: inch(5), function: "structure" },
      ] });
      const wall = building.wall(ctx, { id: "wall", level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20 * Math.cos(angle)), y: ft(20 * Math.sin(angle)) }, height: ft(10), thickness: inch(6) });
      rendering.setFaceMaterials(ctx, wall, { exteriorSide: "right" });
      rendering.setLayerSet(ctx, wall, set);
      for (const layer of ["board", "core"]) barriers.piece(ctx, { element: wall, layer: `project.${layer}`, controls: "air", name: layer });
    }));
    const wall = Object.values(model.elements).find((el) => el.kind === "wall");
    if (wall?.kind !== "wall") throw new Error("no wall");
    // Put on the wall as it is stored: only what the barriers read matters here.
    const cuts = depthIn === null ? [] : [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 500, topMm: 1500, depthMm: depthIn * 25.4 } as const];
    const solution = barriersOf({ ...model, elements: { ...model.elements, [wall.id]: { ...wall, cuts } } });
    return Object.fromEntries(solution.pieces.map((s) => [s.label, s.problem ?? Math.round(s.panels.reduce((sum, panel) => sum + panel.areaMm2, 0) / 1000)]));
  };
  const face = Math.round((240 * 120 * 25.4 ** 2) / 1000);
  const cut = expect.stringMatching(/^a recess is cut into that layer/);
  for (const angle of [0, 0.3, 1.1, 2.7]) {
    expect(await areas(angle, null)).toEqual({ board: face, core: face });
    expect(await areas(angle, 3)).toEqual({ board: face, core: cut });
    // Its back lies right on the board, so the wall beside the recess touches the board there.
    expect(await areas(angle, 5)).toEqual({ board: face, core: cut });
    expect(await areas(angle, 5.5)).toEqual({ board: cut, core: cut });
  }
});

it("costs nothing in a model with no barrier records", () => {
  expect(barriersOf(EMPTY)).toBe(barriersOf({ ...EMPTY, elements: {} }));
});

it("is found in the reference by the words people use", () => {
  for (const words of ["waterproofing", "reverse lap", "flashing order", "air barrier"]) {
    expect(searchReference(words).slice(0, 8).map((e) => e.name).filter((n) => n.startsWith("barriers."))).not.toEqual([]);
  }
  for (const name of ["barriers.piece", "barriers.lap", "barriers.end", "barriers.review"]) expect(ctxFirstKitCalls().has(name)).toBe(true);
});
