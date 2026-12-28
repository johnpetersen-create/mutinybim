/**
 * @jest-environment node
 *
 * Phase 5B-4: whole-view annotation composition. A read-only proposal moves only eligible notes (every leader routed,
 * not locked, drawn), never their tips or references; applying it is ordinary `move_text_note` edits. The proposal's
 * state after is what the redrawn view shows.
 */
import {
  analyzeAnnotationConflicts,
  buildViewScene,
  canonicalJson,
  collectLeaderRoutes,
  commandSchema,
  composeViewAnnotations,
  DEFAULT_SETTINGS,
  executeCommand,
  leaderRoutes,
  sceneToSvg,
  withUpgradePolicy,
  modifyCommand,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
  type ViewComposition,
} from "../src";
import { Log, twoLevels } from "./a13a-fixtures";

const P = (x: number, y: number) => ({ x, y });
const ALL = () => true;
const OLDER = (f: string) => f !== "annotation:leader_routing";

function exec(m: ModelState, c: unknown, policy: (f: string) => boolean = ALL): ModelState {
  const r = withUpgradePolicy(policy, () => executeCommand(m, c as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}
const empty = (): ModelState => ({ modelId: "comp", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

/** Four routed notes piled on one spot, a note placed by hand beside them, four short lines on a wall. */
function crowded(opts: { scale?: number; k?: number; rotation?: number; order?: "forward" | "reverse" } = {}): ModelState {
  const k = opts.k ?? 1;
  const scale = opts.scale ?? 20;
  const Q = (x: number, y: number) => P(x * k, y * k);
  const cmds: unknown[] = [
    { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale } },
    { type: "add_drawing_item", itemId: "wall", ownerId: "v", shape: "line", points: [Q(0, 0), Q(0, 2000)], lineStyle: { weight: "wide" } },
  ];
  const lines = [1, 2, 3, 4].map((i) => ({ type: "add_drawing_item", itemId: `ln${i}`, ownerId: "v", shape: "line", points: [Q(0, 300 + 400 * (i - 1)), Q(400, 300 + 400 * (i - 1))] }));
  const notes = [1, 2, 3, 4].map((i) => ({
    type: "create_text_note", itemId: `n${i}`, ownerId: "v", at: Q(700, 1200 - 60 * (i - 1)), width: 30, textSize: 2.381,
    paragraphs: [{ runs: [{ text: `NOTE NUMBER ${i}` }] }],
    leaders: [{ to: Q(400, 300 + 400 * (i - 1)), ref: { elementId: `ln${i}`, anchor: "end" }, arrow: "filled_arrow", route: "auto" }],
  }));
  const manual = { type: "create_text_note", itemId: "m1", ownerId: "v", at: Q(700, 1300), width: 30, textSize: 2.381, paragraphs: [{ runs: [{ text: "PLACED BY HAND" }] }], leaders: [{ to: Q(0, 1800), arrow: "filled_arrow" }] };
  const body = [...lines, ...notes, manual];
  cmds.push(...(opts.order === "reverse" ? [...body].reverse().sort((a, b) => (String(a.type) === "add_drawing_item" ? -1 : 0) - (String(b.type) === "add_drawing_item" ? -1 : 0)) : body));
  cmds.push({ type: "set_view_crop", viewId: "v", crop: { min: Q(-300, -300), max: Q(1800, 2300) } });
  let m = empty();
  for (const c of cmds) m = exec(m, c);
  return m;
}

function apply(m: ModelState, c: ViewComposition, policy: (f: string) => boolean = ALL): ModelState {
  let out = m;
  for (const mv of c.moves) out = exec(out, { type: "move_text_note", itemId: mv.itemId, at: mv.at }, policy);
  return out;
}
const note = (m: ModelState, id: string) => {
  const el = m.elements[id];
  return el?.kind === "drawing_item" ? el : undefined;
};

describe("composeViewAnnotations: preview", () => {
  it("changes nothing in the model, and gives the same proposal every time", () => {
    const m = crowded();
    const before = canonicalJson(m);
    const a = composeViewAnnotations(m, "v");
    expect(canonicalJson(m)).toBe(before);
    expect(canonicalJson(composeViewAnnotations(m, "v"))).toBe(canonicalJson(a));
  });

  it("is the same whatever order the notes were made in", () => {
    const a = composeViewAnnotations(crowded(), "v");
    const b = composeViewAnnotations(crowded({ order: "reverse" }), "v");
    expect(canonicalJson(b.moves)).toBe(canonicalJson(a.moves));
    expect(b.status).toBe(a.status);
  });

  it("improves a crowded view and says honestly what is left", () => {
    const c = composeViewAnnotations(crowded(), "v");
    expect(c.moves.length).toBeGreaterThan(0);
    expect(c.after.definiteConflicts).toBeLessThan(c.before.definiteConflicts);
    expect(c.after.routes.unresolved).toBeLessThanOrEqual(c.before.routes.unresolved);
    // The reported state after is the redrawn view: the proposal applied for real reads the same.
    const applied = apply(crowded(), c);
    const again = composeViewAnnotations(applied, "v", { maxMoveMm: 0.001 });
    expect(again.before).toEqual(c.after);
    // Every note it calls unresolved names what is wrong; status follows the notes.
    for (const n of c.notes.filter((x) => x.outcome === "unresolved")) expect(n.reason).toBeTruthy();
    expect(c.status).toBe(c.notes.some((n) => n.outcome === "unresolved") ? "unresolved" : c.notes.some((n) => n.outcome === "compromise") ? "compromised" : "composed");
  });

  it("never moves a note placed by hand, a locked note, or one that wasn't selected", () => {
    const c = composeViewAnnotations(crowded(), "v", { lock: ["n1"], only: ["n1", "n2", "n3"] });
    const moved = new Set(c.moves.map((m) => m.itemId));
    expect(moved.has("m1")).toBe(false);
    expect(moved.has("n1")).toBe(false);
    expect(moved.has("n4")).toBe(false);
    expect(c.notes.find((n) => n.itemId === "m1")).toMatchObject({ outcome: "fixed", reason: "leader placed by hand" });
    expect(c.notes.find((n) => n.itemId === "n1")).toMatchObject({ outcome: "fixed", reason: "locked" });
    expect(c.notes.find((n) => n.itemId === "n4")).toMatchObject({ outcome: "fixed", reason: "not selected" });
  });

  it("leaves a view whose notes are already clear alone", () => {
    let m = empty();
    m = exec(m, { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 20 } });
    m = exec(m, { type: "add_drawing_item", itemId: "ln", ownerId: "v", shape: "line", points: [P(0, 0), P(400, 0)] });
    m = exec(m, { type: "create_text_note", itemId: "n", ownerId: "v", at: P(700, 400), width: 30, textSize: 2.381, paragraphs: [{ runs: [{ text: "CLEAR" }] }], leaders: [{ to: P(400, 0), ref: { elementId: "ln", anchor: "end" }, route: "auto" }] });
    const c = composeViewAnnotations(m, "v");
    expect(c.status).toBe("composed");
    expect(c.moves).toEqual([]);
    expect(c.notes).toEqual([expect.objectContaining({ itemId: "n", outcome: "kept" })]);
  });

  it("does not trade a clear note for an improvement to its neighbor", () => {
    let m = exec(empty(), { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 20 } });
    const common = { type: "create_text_note", ownerId: "v", width: 15, textSize: 0.8 };
    // The two lines of text are 2.8 mm apart on paper. Only the long one reaches the fixed X.
    // The first ring is 3 mm away and both tips are far away, so only a swap is within reach.
    m = exec(m, { ...common, itemId: "a", at: P(0, 0), paragraphs: [{ runs: [{ text: "XXXXXXXXXXXX" }] }], leaders: [{ to: P(500, 500), route: "auto" }] });
    m = exec(m, { ...common, itemId: "b", at: P(0, -56), paragraphs: [{ runs: [{ text: "B" }] }], leaders: [{ to: P(-500, -500), route: "auto" }] });
    m = exec(m, { ...common, itemId: "fixed", at: P(100, 0), paragraphs: [{ runs: [{ text: "X" }] }] });
    m = exec(m, { type: "set_view_crop", viewId: "v", crop: { min: P(-700, -700), max: P(700, 700) } });
    const c = composeViewAnnotations(m, "v", { maxMoveMm: 2.9 });
    expect(c.before.definiteConflicts).toBeGreaterThan(0);
    expect(c.notes.find((n) => n.itemId === "b")?.before).toEqual({ prohibited: 0, unresolvedRoutes: 0, tooClose: 0, compromisedRoutes: 0, lineworkUnderText: 0 });
    const swapped = exec(exec(m, { type: "move_text_note", itemId: "a", at: P(0, -56) }), { type: "move_text_note", itemId: "b", at: P(0, 0) });
    expect(composeViewAnnotations(swapped, "v").before.definiteConflicts).toBe(0);
    expect(c.moves).toEqual([]);
    expect(c.notes.find((n) => n.itemId === "b")?.outcome).toBe("kept");
  });

  it("keeps the empty end of a rotated note box inside the crop", () => {
    let m = exec(empty(), { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 20 } });
    // Only moving down clears the horizontal strip. The box extends 30 mm down from its anchor,
    // so the tight window has exactly the 1 mm margin left even though its single letter fits.
    m = exec(m, { type: "create_text_note", ownerId: "v", itemId: "strip", at: P(-260, 60), width: 30, textSize: 2.38, paragraphs: [{ runs: [{ text: "MMMMMMMMM" }] }] });
    m = exec(m, { type: "create_text_note", ownerId: "v", itemId: "turn", at: P(0, 0), width: 30, rotation: 90, textSize: 2.38, paragraphs: [{ runs: [{ text: "X" }] }], leaders: [{ to: P(0, -500), route: "auto" }] });
    const compose = (bottom: number) => composeViewAnnotations(exec(m, { type: "set_view_crop", viewId: "v", crop: { min: P(-400, bottom), max: P(400, 200) } }), "v", { maxMoveMm: 3.1 });
    const tight = compose(-620);
    expect(tight.before.definiteConflicts).toBeGreaterThan(0);
    expect(tight.moves).toEqual([]);
    const roomy = compose(-800);
    expect(roomy.moves).toHaveLength(1);
    expect(roomy.moves[0]?.at.y).toBeLessThan(0);
    expect(roomy.after.definiteConflicts).toBe(0);
  });

  it("says when there is nothing it may move, and lists tags and dimensions it never moves", () => {
    let m = empty();
    m = exec(m, { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 20 } });
    m = exec(m, { type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [P(0, 0), P(400, 0)], dim: { kind: "aligned", offsetMm: -6 } });
    m = exec(m, { type: "create_text_note", itemId: "g", ownerId: "v", at: P(0, 400), width: 30, textSize: 2.381, paragraphs: [{ runs: [{ text: "GENERAL NOTE" }] }] });
    const c = composeViewAnnotations(m, "v");
    expect(c.status).toBe("nothing_to_compose");
    expect(c.unsupported).toEqual([{ itemId: "d", shape: "dimension" }]);
    expect(c.notes).toEqual([expect.objectContaining({ itemId: "g", outcome: "fixed", reason: "no leader" })]);
  });

  it("reports a layout it can't fix, and proposes nothing that the drawing shows is no better", () => {
    let m = empty();
    m = exec(m, { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 20 } });
    m = exec(m, { type: "add_drawing_item", itemId: "ln", ownerId: "v", shape: "line", points: [P(0, 0), P(400, 0)] });
    // A dimension the full height of the view between the note and its target: no position within reach helps.
    m = exec(m, { type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [P(500, -3000), P(500, 3000)], dim: { kind: "aligned", offsetMm: 0 } });
    m = exec(m, { type: "create_text_note", itemId: "n", ownerId: "v", at: P(800, 300), width: 30, textSize: 2.381, paragraphs: [{ runs: [{ text: "CAGED" }] }], leaders: [{ to: P(400, 0), ref: { elementId: "ln", anchor: "end" }, route: "auto" }] });
    m = exec(m, { type: "set_view_crop", viewId: "v", crop: { min: P(-200, -400), max: P(1600, 700) } });
    const c = composeViewAnnotations(m, "v", { maxMoveMm: 8 });
    expect(c.status).toBe("unresolved");
    expect(c.moves).toEqual([]);
    expect(c.notes[0]).toMatchObject({ itemId: "n", outcome: "unresolved" });
    expect(c.notes[0]?.reason).toMatch(/can't get past|dimension/);
  });

  it("refuses a 3D view and a view that doesn't exist", () => {
    let m = exec(empty(), { type: "create_view", viewId: "iso", name: "iso", viewType: "three_d" });
    expect(() => composeViewAnnotations(m, "iso")).toThrow(/not a 3D view/);
    m = exec(m, { type: "create_view", viewId: "v", name: "v", viewType: "detail" });
    expect(() => composeViewAnnotations(m, "nope")).toThrow(/does not exist/);
  });
});

describe("composeViewAnnotations: applying", () => {
  it("moves only note boxes: every tip and reference is what it was, and every target still resolves", () => {
    const m = crowded();
    const c = composeViewAnnotations(m, "v");
    const out = apply(m, c);
    for (const id of ["n1", "n2", "n3", "n4", "m1"]) {
      expect(note(out, id)?.note?.leaders ?? note(out, id)?.note?.leader).toEqual(note(m, id)?.note?.leaders ?? note(m, id)?.note?.leader);
    }
    for (const r of leaderRoutes(out, "v")) expect(r.target).toBe("ok");
    for (const mv of c.moves) expect(note(out, mv.itemId)?.points[0]).toEqual(mv.at);
  });

  it("keeps every moved box inside the view's window", () => {
    const m = crowded();
    const out = apply(m, composeViewAnnotations(m, "v"));
    const { scene, frame } = buildViewScene(out, "v");
    const x0 = frame.center.x - frame.size.x / 2;
    const x1 = frame.center.x + frame.size.x / 2;
    const y0 = frame.center.y - frame.size.y / 2;
    const y1 = frame.center.y + frame.size.y / 2;
    for (const b of scene.textBlocks ?? []) {
      expect(b.origin.x).toBeGreaterThanOrEqual(x0);
      expect(b.origin.x + b.layout.width).toBeLessThanOrEqual(x1 + 1e-6);
      expect(b.origin.y).toBeGreaterThanOrEqual(y0);
      expect(b.origin.y + b.layout.height).toBeLessThanOrEqual(y1 + 1e-6);
    }
  });

  it("undoes and redoes as ordinary note moves, and replays to the same model", () => {
    const log = new Log(crowded());
    const start = log.head;
    const c = composeViewAnnotations(start, "v");
    const done = c.moves.map((mv) => log.ok({ type: "move_text_note", itemId: mv.itemId, at: mv.at }));
    const out = log.head;
    for (const ch of [...done].reverse()) log.ok({ type: "undo", revision: ch.revision });
    for (const mv of c.moves) expect(note(log.head, mv.itemId)?.points[0]).toEqual(note(start, mv.itemId)?.points[0]);
    expect(canonicalJson(composeViewAnnotations(log.head, "v").moves)).toBe(canonicalJson(c.moves));
    expect(canonicalJson(apply(crowded(), c).elements)).toBe(canonicalJson(apply(start, c).elements));
    for (const mv of c.moves) expect(note(out, mv.itemId)?.points[0]).toEqual(mv.at);
  });

  it("can't be applied through an older peer, which would drop the routing", () => {
    const m = crowded();
    const c = composeViewAnnotations(m, "v");
    expect(c.moves.length).toBeGreaterThan(0);
    expect(() => apply(m, c, OLDER)).toThrow(/older version/);
  });

  it("draws the applied layout the same in the scene and its SVG", () => {
    const out = apply(crowded(), composeViewAnnotations(crowded(), "v"));
    const { scene } = buildViewScene(out, "v");
    const svg = sceneToSvg(scene);
    for (const q of scene.primitives) if (q.kind === "line" && q.noteId === "n1") expect(svg).toContain(`<line x1="${q.a.x.toFixed(2)}" y1="${q.a.y.toFixed(2)}" x2="${q.b.x.toFixed(2)}" y2="${q.b.y.toFixed(2)}"`);
  });
});

describe("composeViewAnnotations: paper space", () => {
  it("proposes the same paper moves at 1:10 as at 1:20 when the drawing is the same on paper", () => {
    const a = composeViewAnnotations(crowded({ scale: 20, k: 1 }), "v");
    const b = composeViewAnnotations(crowded({ scale: 10, k: 0.5 }), "v");
    expect(b.notes.map((n) => [n.itemId, n.outcome, n.movePaperMm])).toEqual(a.notes.map((n) => [n.itemId, n.outcome, n.movePaperMm]));
  });

  it("works in a plan turned 30 degrees, moving notes in paper terms", () => {
    const log = twoLevels("comp-turned");
    log.ok({ type: "create_view", viewId: "p", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50, orientation: "working_angle", workingAngleDeg: 30 }, crop: { min: P(-5000, -5000), max: P(15000, 10000) } });
    for (const i of [1, 2, 3]) log.ok({ type: "add_drawing_item", itemId: `l${i}`, ownerId: "p", shape: "line", points: [P(0, i * 1500), P(1000, i * 1500)] });
    for (const i of [1, 2, 3]) log.ok({ type: "create_text_note", itemId: `t${i}`, ownerId: "p", at: P(2500, 3000 + i * 120), width: 30, paragraphs: [{ runs: [{ text: `TURNED ${i}` }] }], leaders: [{ to: P(1000, i * 1500), ref: { elementId: `l${i}`, anchor: "end" }, route: "auto" }] });
    const m = log.head;
    const c = composeViewAnnotations(m, "p");
    expect(c.moves.length).toBeGreaterThan(0);
    expect(c.after.definiteConflicts).toBeLessThan(c.before.definiteConflicts);
    const out = apply(m, c);
    expect(composeViewAnnotations(out, "p", { maxMoveMm: 0.001 }).before).toEqual(c.after);
    // A paper move of (dx, dy) is a model move turned by the plan's angle and scaled 50 times.
    const mv = c.notes.find((n) => n.movePaperMm.x !== 0 || n.movePaperMm.y !== 0);
    if (!mv) throw new Error("nothing moved");
    const model = { x: mv.to.x - mv.from.x, y: mv.to.y - mv.from.y };
    expect(Math.hypot(model.x, model.y) / 50).toBeCloseTo(Math.hypot(mv.movePaperMm.x, mv.movePaperMm.y), 1);
  });
});

describe("composeViewAnnotations: stability, mirroring, masks, bounds", () => {
  const live = (m: ModelState) => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.ownerId === "v" && !e.deleted);

  it("a composed view composes to itself: nothing more to move", () => {
    const once = apply(crowded(), composeViewAnnotations(crowded(), "v"));
    expect(composeViewAnnotations(once, "v").moves).toEqual([]);
  });

  it("never moves a note further than maxMoveMm on paper", () => {
    for (const maxMoveMm of [4, 12, 30]) {
      const c = composeViewAnnotations(crowded(), "v", { maxMoveMm });
      for (const n of c.notes) expect(Math.hypot(n.movePaperMm.x, n.movePaperMm.y)).toBeLessThanOrEqual(maxMoveMm + 1e-6);
    }
  });

  it("after mirroring the targets, composing again keeps every reference and reports from the new tips", () => {
    const m = crowded();
    const plan = modifyCommand(live(m), ["ln1", "ln2", "ln3", "ln4"], { op: "mirror", a: P(0, 0), b: P(0, 1) }, "v", "mi");
    if (!plan.ok) throw new Error(plan.reason);
    const mirrored = exec(m, commandSchema.parse(plan.command));
    const c = composeViewAnnotations(mirrored, "v");
    const out = apply(mirrored, c);
    for (const r of leaderRoutes(out, "v")) expect(r.target).toBe("ok");
    for (const id of ["n1", "n2", "n3", "n4"]) expect(note(out, id)?.note?.leaders).toEqual(note(mirrored, id)?.note?.leaders);
    expect(composeViewAnnotations(out, "v", { maxMoveMm: 0.001 }).before).toEqual(c.after);
  });

  it("treats a note's mask as covering what is under it", () => {
    // A routed note dropped onto a masked note placed by hand: words apart, masks overlapping.
    let m = empty();
    for (const c of [
      { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 20 } },
      { type: "add_drawing_item", itemId: "ln", ownerId: "v", shape: "line", points: [P(0, 0), P(400, 0)] },
      { type: "create_text_note", itemId: "hand", ownerId: "v", at: P(800, 600), width: 30, textSize: 2.381, mask: true, paragraphs: [{ runs: [{ text: "MASKED BY HAND" }] }], leaders: [{ to: P(0, 900) }] },
      { type: "create_text_note", itemId: "r", ownerId: "v", at: P(800, 600 - 75), width: 30, textSize: 2.381, mask: true, paragraphs: [{ runs: [{ text: "ROUTED" }] }], leaders: [{ to: P(400, 0), ref: { elementId: "ln", anchor: "end" }, route: "auto" }] },
      { type: "set_view_crop", viewId: "v", crop: { min: P(-300, -500), max: P(2000, 1500) } },
    ]) m = exec(m, c);
    const c = composeViewAnnotations(m, "v");
    const r = c.notes.find((n) => n.itemId === "r");
    expect(r?.before?.prohibited).toBeGreaterThan(0);
    expect(r?.outcome).toBe("moved");
    expect(r?.after?.prohibited).toBe(0);
  });

  it("stays bounded: 60 crowded notes compose in well under the budget, each tried a fixed number of places", () => {
    let m = empty();
    m = exec(m, { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 20 } });
    for (let i = 0; i < 60; i++) {
      const cx = (i % 8) * 1400;
      const cy = Math.floor(i / 8) * 700;
      m = exec(m, { type: "add_drawing_item", itemId: `l${i}`, ownerId: "v", shape: "line", points: [P(cx, cy), P(cx + 400, cy)] });
      m = exec(m, { type: "create_text_note", itemId: `n${String(i).padStart(2, "0")}`, ownerId: "v", at: P(cx + 600 - (i % 2 ? 1360 : 0), cy + 300 - (i % 2 ? 40 : 0)), width: 24, textSize: 2.381, paragraphs: [{ runs: [{ text: `NOTE ${i}` }] }], leaders: [{ to: P(cx + 400, cy), ref: { elementId: `l${i}`, anchor: "end" }, route: "auto" }] });
    }
    m = exec(m, { type: "set_view_crop", viewId: "v", crop: { min: P(-1500, -800), max: P(12000, 6000) } });
    const t = performance.now();
    const c = composeViewAnnotations(m, "v");
    expect(performance.now() - t).toBeLessThan(10_000);
    expect(c.after.definiteConflicts).toBeLessThan(c.before.definiteConflicts);
    // Per note per pass: 40 ring + 16 near the tip + 5 level with it, plus at most 6 swaps.
    expect(c.candidatesTried).toBeLessThanOrEqual(60 * 2 * (40 + 16 + 5 + 6));
  });
});

const WORDS = ["A", "SILL", "HEAD FLASHING, LAP OVER WRB", "SEALANT AND BACKER ROD", "T.O. SLAB", "EDGE ANGLE, SEE SCHEDULE"];
/** A repeatable random detail: 3 to 11 lines, each with a note that follows its end. Some are locked or placed by hand. */
function scattered(seed: number): { model: ModelState; lock: string[]; held: string[] } {
  let state = seed;
  const rnd = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  let m = exec(empty(), { type: "create_view", viewId: "v", name: "v", viewType: "detail", props: { scale: 10 } });
  const count = 3 + Math.floor(rnd() * 9);
  const lock: string[] = [];
  const held: string[] = [];
  for (let i = 0; i < count; i++) {
    const y = Math.round(rnd() * 900);
    const end = P(200 + Math.round(rnd() * 200), y);
    m = exec(m, { type: "add_drawing_item", itemId: `l${i}`, ownerId: "v", shape: "line", points: [P(0, y), end] });
    const itemId = `n${String(i).padStart(2, "0")}`;
    const hand = rnd() < 0.2;
    if (hand) held.push(itemId);
    else if (rnd() < 0.15) {
      lock.push(itemId);
      held.push(itemId);
    }
    m = exec(m, {
      type: "create_text_note", itemId, ownerId: "v", at: P(450 + Math.round(rnd() * 600), 100 + Math.round(rnd() * 800)),
      width: 10 + Math.round(rnd() * 30), textSize: 2.381, mask: rnd() < 0.5, paragraphs: [{ runs: [{ text: WORDS[Math.floor(rnd() * WORDS.length)] as string }] }],
      leaders: [hand ? { to: end } : { to: end, ref: { elementId: `l${i}`, anchor: "end" }, route: "auto" }],
    });
  }
  return { model: exec(m, { type: "set_view_crop", viewId: "v", crop: { min: P(-150, -150), max: P(1400, 1100) } }), lock, held };
}

/** The drawing read independently of the composer: who is in a definite conflict, and each note's routes. */
function look(m: ModelState) {
  const { routes } = collectLeaderRoutes(() => buildViewScene(m, "v"));
  const definite = analyzeAnnotationConflicts(m, "v").conflicts.filter((c) => c.classification === "definite");
  return { conflicted: new Set(definite.flatMap((c) => c.itemIds)), routesOf: (id: string) => routes.filter((r) => r.itemId === id).map((r) => r.status) };
}

/** Every note that was clear and isn't afterwards, or moved: empty when the rule holds. */
function disturbed(seed: number): { broken: string[]; clear: number } {
  const { model, lock, held } = scattered(seed);
  const c = composeViewAnnotations(model, "v", { lock });
  const moved = new Set(c.moves.map((x) => x.itemId));
  const before = look(model);
  const after = look(apply(model, c));
  const broken: string[] = [];
  let clear = 0;
  for (const id of held) if (moved.has(id)) broken.push(`${id}: moved although locked or placed by hand`);
  // Whatever stayed put and collided with nothing still collides with nothing: locked, hand-placed or merely tight.
  for (const n of c.notes) if (!moved.has(n.itemId) && !before.conflicted.has(n.itemId) && after.conflicted.has(n.itemId)) broken.push(`${n.itemId}: stayed put and now collides`);
  for (const n of c.notes) {
    const wordsClear = !n.before || Object.values(n.before).every((v) => v === 0);
    if (!moved.has(n.itemId) && !before.routesOf(n.itemId).includes("unresolved") && after.routesOf(n.itemId).includes("unresolved")) broken.push(`${n.itemId}: stayed put and its leader is now blocked`);
    if (!wordsClear || before.conflicted.has(n.itemId) || before.routesOf(n.itemId).some((r) => r !== "valid")) continue;
    clear++;
    if (moved.has(n.itemId)) broken.push(`${n.itemId}: was clear and moved`);
    if (after.conflicted.has(n.itemId)) broken.push(`${n.itemId}: was clear and now collides`);
    if (after.routesOf(n.itemId).some((r) => r !== "valid")) broken.push(`${n.itemId}: was clear and its route got worse`);
  }
  return { broken, clear };
}

describe("composeViewAnnotations: what is clear stays clear", () => {
  // Each of these layouts had a note that was clear at the start, was crowded by an earlier note's move and then moved
  // itself. In layout 42 it ended with its leader crossed.
  it.each([38, 42, 97])("layout %i: a note that started clear is not moved or disturbed", (seed) => {
    const { broken, clear } = disturbed(seed);
    expect(broken).toEqual([]);
    expect(clear).toBeGreaterThan(0);
  });

  it("leaves a note where it is, and says unresolved, rather than disturb a clear one", () => {
    const { model, lock } = scattered(50);
    const c = composeViewAnnotations(model, "v", { lock });
    expect(c.status).toBe("unresolved");
    expect(c.notes.find((n) => n.itemId === "n00")).toMatchObject({ outcome: "unresolved", reason: expect.stringContaining("would disturb annotation that was clear") });
    expect(c.moves.map((x) => x.itemId)).not.toContain("n00");
    expect(disturbed(50).broken).toEqual([]);
  });

  // A locked or hand-placed note that was only tight (not clear, but colliding with nothing) gained a crossed leader.
  it.each([538, 830, 1210, 1642, 1825, 1895])("layout %i: a fixed note that collided with nothing still doesn't", (seed) => {
    expect(disturbed(seed).broken).toEqual([]);
  });

  it("holds over random layouts, for routed, locked and hand-placed notes", () => {
    const broken: string[] = [];
    let clear = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const r = disturbed(seed);
      clear += r.clear;
      broken.push(...r.broken.map((x) => `layout ${seed}, ${x}`));
    }
    expect(broken).toEqual([]);
    expect(clear).toBeGreaterThan(5);
  }, 120_000);
});
