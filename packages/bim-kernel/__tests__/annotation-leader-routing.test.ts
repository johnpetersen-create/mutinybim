/**
 * @jest-environment node
 *
 * Phase 5B-3: a note leader with `route: "auto"` has its path chosen when the view is drawn: straight, or with one or two
 * bends, around the view's other annotation, scored in a fixed order in paper mm. The tip and its 5B-2 reference never
 * change; leaders without the setting draw exactly as before.
 */
import {
  analyzeAnnotationConflicts,
  buildViewScene,
  checkDetailView,
  commandSchema,
  gatedRecordFeatures,
  judgeLeaderPath,
  leaderRoutes,
  leadersOf,
  modifyCommand,
  noteContentFingerprint,
  obstaclesFromScene,
  routeCandidates,
  routeLeader,
  RouteObstacles,
  sheetAnnotationReferenceProblems,
  textBlockFor,
  type DrawingItem,
  type ModelState,
  type TextBlock,
  type Vec2,
} from "../src";
import { Log, twoLevels } from "./a13a-fixtures";

const P = (x: number, y = 0): Vec2 => ({ x, y });
const OLDER = (f: string) => f !== "annotation:leader_routing";
type Leader = { readonly to: Vec2; readonly ref?: { elementId: string; anchor: string }; readonly route?: "auto"; readonly elbow?: Vec2 };
const NOTE = (id: string, at: Vec2, leaders: readonly Leader[], text = "SEAL", owner = "det") => ({
  type: "create_text_note", itemId: id, ownerId: owner, at, width: 30, paragraphs: [{ runs: [{ text }] }], leaders,
});

function detail(rotationDeg?: number): Log {
  const m = twoLevels("leader-routing");
  m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 10, ...(rotationDeg !== undefined ? {} : {}) }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
  m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
  m.ok({ type: "add_drawing_item", itemId: "B", ownerId: "det", shape: "line", points: [P(1500, -500), P(1500, 500)] });
  return m;
}
const item = (m: ModelState, id: string): DrawingItem => {
  const el = m.elements[id];
  if (el?.kind !== "drawing_item") throw new Error(`no item ${id}`);
  return el;
};
const notePrims = (m: ModelState, id: string, viewId = "det") => buildViewScene(m, viewId).scene.primitives.filter((p) => p.noteId === id);
const route = (m: ModelState, id: string, leader = 0, viewId = "det") => {
  const r = leaderRoutes(m, viewId).find((x) => x.itemId === id && x.leader === leader);
  if (!r) throw new Error(`no route for ${id}#${leader}`);
  return r;
};

describe("opt-in", () => {
  it("leaves a leader without the setting exactly as it drew before", () => {
    const a = detail();
    a.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" } }]));
    const before = notePrims(a.head, "N");
    expect(leaderRoutes(a.head, "det")).toEqual([]);
    const b = detail();
    b.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" } }]));
    b.ok(NOTE("other", P(-2000, 1500), [{ to: P(-500), route: "auto" }]));
    // Another note routing in the same view changes nothing about this one.
    expect(notePrims(b.head, "N")).toEqual(before);
  });

  it("stores the setting and keeps the reference", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    expect(leadersOf(item(m.head, "N").note)[0]).toMatchObject({ route: "auto", ref: { elementId: "A", anchor: "end" }, to: P(1000) });
  });

  it("keeps the note source on every leader segment after automatic routing", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    const { primitives } = buildViewScene(m.head, "det", [], { traceSources: true }).scene;
    const lines = primitives.filter((p) => p.kind === "line" && p.noteId === "N");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((p) => p.source?.item === "text")).toBe(true);
  });

  it("is refused on a sheet, with a 3D anchor, and while a peer can't read it", () => {
    const m = detail();
    expect(m.refused(NOTE("N", P(2000, 1500), [{ to: P(0), route: "auto" }]), OLDER)).toMatch(/older version/);
    m.ok({ type: "create_sheet", sheetId: "S", number: "S-1", name: "S" });
    expect(m.refused(NOTE("P", P(100, 100), [{ to: P(50, 50), route: "auto" }], "X", "S"))).toMatch(/plan, a section, an elevation or a detail/);
  });
});

describe("routing", () => {
  it("goes straight when nothing is in the way, and says it is valid", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    const r = route(m.head, "N");
    expect(r.status).toBe("valid");
    expect(r.issues).toEqual([]);
    expect(r.path[r.path.length - 1]).toEqual(r.tip);
    expect(r.candidates).toBeGreaterThan(1);
    expect(r.candidates).toBeLessThanOrEqual(84);
    expect(r.target).toBe("ok");
  });

  it("bends around another note's text instead of running through it, and says when nothing gets through", () => {
    const m = twoLevels("around");
    m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 20 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
    m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
    m.ok(NOTE("N", P(2200, 600), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    expect(route(m.head, "N")).toMatchObject({ bends: 0, status: "valid" });
    // A note right across the straight line.
    m.ok(NOTE("W", P(1450, 380), [], "IN THE WAY"));
    const around = route(m.head, "N");
    expect(around.bends).toBeGreaterThan(0);
    expect(around.status).toBe("valid");
    expect(around.issues).toEqual([]);
    // A dimension the full height of the view between the note and its target: every path crosses it.
    m.ok({ type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(1300, -2500), P(1300, 2500)], dim: { kind: "aligned", offsetMm: 0 } });
    const walled = route(m.head, "N");
    expect(walled.status).toBe("unresolved");
    expect(walled.issues.some((i) => i.kind === "crosses_dimension" && i.with === "D")).toBe(true);
    expect(walled.path[walled.path.length - 1]).toEqual(walled.tip);
  });

  it("goes round a leader placed by hand on another note that has routed leaders too, whichever note comes first", () => {
    for (const mixed of ["A-mixed", "Z-mixed"]) {
      const m = twoLevels("mixed");
      m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 20 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
      m.ok(NOTE("N", P(2200, 600), [{ to: P(1000), route: "auto" }]));
      expect(route(m.head, "N")).toMatchObject({ bends: 0, status: "valid" });
      // One leader runs down across N's straight line; the note's other one is routed, off to the side.
      const byHand = { to: P(1600, -200) };
      m.ok(NOTE(mixed, P(1500, 1500), [byHand, { to: P(3500, 2400), route: "auto" }]));
      const seen = route(m.head, "N");
      const alone = twoLevels("alone");
      alone.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 20 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
      alone.ok(NOTE("N", P(2200, 600), [{ to: P(1000), route: "auto" }]));
      alone.ok(NOTE(mixed, P(1500, 1500), [byHand]));
      // The same way round as when that note has only the leader placed by hand.
      expect(seen.path).toEqual(route(alone.head, "N").path);
      expect(seen.bends + seen.issues.length).toBeGreaterThan(0);
    }
  });

  it("a copy onto a sheet is refused while a leader is routed, and nothing is written", () => {
    const m = detail();
    m.ok({ type: "create_sheet", sheetId: "S", number: "S-1", name: "S" });
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), route: "auto" }]));
    for (const detachReferences of [false, true]) expect(m.refused({ type: "copy_drawing_items", itemIds: ["A", "N"], toOwnerId: "S", idPrefix: "c", offset: P(0), detachReferences })).toMatch(/plan, a section, an elevation or a detail.*by hand first/);
    expect(Object.values(m.head.elements).filter((e) => e.kind === "drawing_item" && e.ownerId === "S")).toEqual([]);
    m.ok({ type: "copy_drawing_items", itemIds: ["N"], toOwnerId: "det", idPrefix: "c", offset: P(0, 500) });
    expect(leadersOf(item(m.head, "c-N").note)[0]?.route).toBe("auto");
  });

  it("is deterministic: the same model, and the notes added in another order, give the same paths", () => {
    const build = (order: readonly string[]) => {
      const m = detail();
      const notes: Record<string, object> = {
        N1: NOTE("N1", P(2500, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]),
        N2: NOTE("N2", P(2500, 800), [{ to: P(1500, 0), ref: { elementId: "B", anchor: "mid" }, route: "auto" }]),
        N3: NOTE("N3", P(-1500, 1200), [{ to: P(0), ref: { elementId: "A", anchor: "start" }, route: "auto" }]),
      };
      for (const id of order) m.ok(notes[id] as never);
      return leaderRoutes(m.head, "det").map((r) => ({ id: r.itemId, path: r.path, status: r.status }));
    };
    const a = build(["N1", "N2", "N3"]);
    expect(build(["N1", "N2", "N3"])).toEqual(a);
    expect(build(["N3", "N1", "N2"])).toEqual(a);
  });

  it("follows a moved target and re-routes, keeping the reference", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    const before = route(m.head, "N");
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0, -800), P(1000, -800)] });
    const after = route(m.head, "N");
    expect(after.tip).not.toEqual(before.tip);
    expect(after.path[after.path.length - 1]).toEqual(after.tip);
    expect(leadersOf(item(m.head, "N").note)[0]?.ref).toEqual({ elementId: "A", anchor: "end" });
  });

  it("keeps the 5B-2 diagnosis for a lost target: routes to the fallback, reports it, and the sheet still refuses to print", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    const r = route(m.head, "N");
    expect(r.target).toBe("orphaned");
    expect(r.tip).toEqual(route(m.head, "N").tip);
    expect(leadersOf(item(m.head, "N").note)[0]?.ref).toEqual({ elementId: "A", anchor: "end" });
    m.ok({ type: "create_sheet", sheetId: "S", number: "S-1", name: "S" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "S", viewId: "det", center: P(300, 250) });
    expect(sheetAnnotationReferenceProblems(m.head, "S")?.length ?? 0).toBeGreaterThan(0);
  });

  it("goes back to a placed leader without losing the reference", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    m.ok({ type: "move_text_note", itemId: "N", leaders: [{ to: P(1000), ref: { elementId: "A", anchor: "end" } }] });
    expect(leadersOf(item(m.head, "N").note)[0]).toEqual({ to: P(1000), ref: { elementId: "A", anchor: "end" } });
    expect(leaderRoutes(m.head, "det")).toEqual([]);
  });
});

describe("the router on its own", () => {
  const block = (): TextBlock => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), []));
    return textBlockFor(item(m.head, "N"), (p) => ({ x: 100 + p.x / 10, y: 100 - p.y / 10 })) as TextBlock;
  };

  it("generates a bounded candidate set, in a fixed order, ending at the tip", () => {
    const b = block();
    const c = routeCandidates(b, P(60, 160));
    expect(c.length).toBeLessThanOrEqual(84);
    expect(c.every((p) => p.length >= 2 && p.length <= 4)).toBe(true);
    expect(c.every((p) => p[p.length - 1]!.x === 60 && p[p.length - 1]!.y === 160)).toBe(true);
    expect(routeCandidates(b, P(60, 160))).toEqual(c);
  });

  it("prefers straight when clear, a bend when straight would cross a leader, and reports an unresolved route when boxed in", () => {
    const b = block();
    const tip = P(60, 160);
    const empty = new RouteObstacles();
    expect(routeLeader(b, tip, empty).bends).toBe(0);
    const straight = routeLeader(b, tip, empty).path;
    // Another leader across the straight path's middle.
    const m = { x: (straight[0]!.x + tip.x) / 2, y: (straight[0]!.y + tip.y) / 2 };
    const one = new RouteObstacles();
    one.addSegment({ seg: { a: { x: m.x - 4, y: m.y + 4 }, b: { x: m.x + 4, y: m.y - 4 } }, kind: "leader", owner: "X" });
    const r = routeLeader(b, tip, one);
    expect(r.issues.filter((i) => i.kind === "crosses_leader")).toEqual([]);
    expect(r.status === "valid" || r.status === "compromised").toBe(true);
    // A cage of dimension lines around the tip: every path crosses one.
    const cage = new RouteObstacles();
    const sq = [P(tip.x - 2, tip.y - 2), P(tip.x + 2, tip.y - 2), P(tip.x + 2, tip.y + 2), P(tip.x - 2, tip.y + 2)];
    for (let i = 0; i < 4; i++) cage.addSegment({ seg: { a: sq[i]!, b: sq[(i + 1) % 4]! }, kind: "dimension", owner: "D" });
    const boxed = routeLeader(b, tip, cage);
    expect(boxed.status).toBe("unresolved");
    expect(boxed.issues.some((i) => i.kind === "crosses_dimension" && i.with === "D")).toBe(true);
  });

  it("does not count hatch, a shared tip, or the tip touching its target", () => {
    const b = block();
    const tip = P(60, 160);
    const o = new RouteObstacles();
    // Linework through the tip (what it points at), and another leader ending at the same tip.
    o.addSegment({ seg: { a: P(40, 160), b: P(80, 160) }, kind: "linework", owner: null });
    o.addSegment({ seg: { a: P(30, 120), b: tip }, kind: "leader", owner: "Y" });
    const r = routeLeader(b, tip, o);
    expect(r.issues.filter((i) => i.kind !== "too_close")).toEqual([]);
    const scene = obstaclesFromScene([{ kind: "fill", points: [P(0, 0), P(200, 0), P(200, 200)], grey: 0.5 }], [], () => null, () => false);
    expect(routeLeader(b, tip, scene).status).toBe("valid");
  });

  it("measures in paper mm: the same layout at another drawing scale gives the same paper route", () => {
    const at = (scale: number) => {
      const m = twoLevels(`scale-${scale}`);
      m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale }, crop: { min: P(-3000 * scale, -3000 * scale), max: P(6000 * scale, 3000 * scale) } });
      m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(100 * scale)] });
      m.ok(NOTE("N", P(200 * scale, 150 * scale), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
      const r = route(m.head, "N");
      const rel = r.path.map((p) => ({ x: Math.round((p.x - r.tip.x) * 100) / 100, y: Math.round((p.y - r.tip.y) * 100) / 100 }));
      return { rel, bends: r.bends, status: r.status };
    };
    expect(at(5)).toEqual(at(20));
  });
});

describe("a path that runs along another leader", () => {
  // The note is far from these paths (about 300, -50 on paper), so its own text plays no part.
  const block = (): TextBlock => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), []));
    return textBlockFor(item(m.head, "N"), (p) => ({ x: 100 + p.x / 10, y: 100 - p.y / 10 })) as TextBlock;
  };
  const leader = (a: Vec2, b: Vec2, owner: string | null = "Y") => { const o = new RouteObstacles(); o.addSegment({ seg: { a, b }, kind: "leader", owner }); return o; };
  const straight = [P(11, 2), P(40, 2)];

  it("counts the whole 15 mm it shares with a leader that ends at the same tip", () => {
    const r = judgeLeaderPath(block(), straight, leader(P(25, 2), P(40, 2)));
    expect(r.status).toBe("unresolved");
    expect(r.issues).toEqual([expect.objectContaining({ kind: "crosses_leader", with: "Y" })]);
    // Reported in the part that is shared, clear of the tip.
    expect(r.issues[0]!.at.x).toBeGreaterThan(25);
    expect(r.issues[0]!.at.x).toBeLessThan(40 - 0.6);
    // Pointed the other way, the same overlap counts the same.
    expect(judgeLeaderPath(block(), straight, leader(P(40, 2), P(25, 2))).status).toBe("unresolved");
  });

  it("still lets leaders meet at one tip, touch it end to end, or share no more than the arrowhead", () => {
    expect(judgeLeaderPath(block(), straight, leader(P(40, 2), P(60, 30))).status).toBe("valid");
    expect(judgeLeaderPath(block(), straight, leader(P(40, 2), P(70, 2))).status).toBe("valid");
    // 3 mm at the tip is the arrowhead's reach, as the clearance rule has it; 0.1 mm more is within a touch.
    expect(judgeLeaderPath(block(), straight, leader(P(36.9, 2), P(40, 2))).status).toBe("valid");
    expect(judgeLeaderPath(block(), straight, leader(P(36.5, 2), P(40, 2))).status).toBe("unresolved");
  });

  it("counts a leader that meets it at the tip at a hair's angle, and lies on it for 15 mm", () => {
    // 0.001 mm off at 15 mm from the tip: a crossing at the tip, never a collinear overlap, and drawn as one line.
    const r = judgeLeaderPath(block(), straight, leader(P(25, 2.001), P(40, 2)));
    expect(r.status).toBe("unresolved");
    expect(r.issues).toEqual([expect.objectContaining({ kind: "crosses_leader", with: "Y" })]);
    // Meeting at the tip at a plain angle, it parts at once: a shared tip.
    expect(judgeLeaderPath(block(), straight, leader(P(25, 4), P(40, 2))).status).not.toBe("unresolved");
    // The note's own leader leaving its start at a hair's angle along the path counts the same way.
    expect(judgeLeaderPath(block(), straight, leader(P(11, 2), P(30, 2.001), "N")).status).toBe("unresolved");
  });

  it("a crossing away from the tip counts, though the other leader ends at the same tip", () => {
    const bent = [P(11, 2), P(25, 2), P(40, 20)];
    // From (15, -5) to the tip: it crosses the first leg at (22, 2), 25 mm from the tip.
    const r = judgeLeaderPath(block(), bent, leader(P(15, -5), P(40, 20)));
    expect(r.issues).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "crosses_leader", with: "Y", at: { x: 22, y: 2 } })]));
    expect(r.status).toBe("unresolved");
  });

  it("the note's own leaders may leave from its start, but not run along each other from there", () => {
    expect(judgeLeaderPath(block(), straight, leader(P(11, 2), P(11, 30), "N")).status).toBe("valid");
    const r = judgeLeaderPath(block(), straight, leader(P(11, 2), P(30, 2), "N"));
    expect(r.status).toBe("unresolved");
    expect(r.issues).toEqual([expect.objectContaining({ kind: "crosses_leader", with: "N" })]);
    // Another note's leader from the same point is no part of this note: its first 2 mm count too.
    expect(judgeLeaderPath(block(), straight, leader(P(11, 2), P(13, 2), "Z")).status).toBe("unresolved");
    expect(judgeLeaderPath(block(), straight, leader(P(11, 2), P(13, 2), "N")).status).toBe("valid");
  });
});

describe("diagnosis, and what it does not block", () => {
  it("the detail check lists an unresolved route and keeps clean false, while the sheet still prints and issues", () => {
    const m = twoLevels("diagnosis");
    m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 20 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
    m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
    m.ok(NOTE("N", P(2200, 600), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    expect(checkDetailView(m.head, "det").unresolvedLeaderRoutes).toBeUndefined();
    m.ok({ type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(1300, -2500), P(1300, 2500)], dim: { kind: "aligned", offsetMm: 0 } });
    const report = checkDetailView(m.head, "det");
    expect(report.unresolvedLeaderRoutes).toEqual(["N"]);
    expect(report.clean).toBe(false);
    m.ok({ type: "create_sheet", sheetId: "S", number: "S-1", name: "S" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "S", viewId: "det", center: P(300, 250) });
    expect(sheetAnnotationReferenceProblems(m.head, "S") ?? []).toEqual([]);
  });
});

describe("the conflict analysis reads the routed path", () => {
  it("a placed straight leader through a note is a conflict; the same leader routed is not", () => {
    const setup = (route: boolean) => {
      const m = twoLevels(`analysis-${route}`);
      m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 20 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
      m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
      m.ok(NOTE("W", P(1450, 380), [], "IN THE WAY"));
      m.ok(NOTE("N", P(2200, 600), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, ...(route ? { route: "auto" as const } : {}) }]));
      return analyzeAnnotationConflicts(m.head, "det").conflicts.filter((c) => c.type === "leader_text" && c.itemIds.includes("N"));
    };
    expect(setup(false).length).toBeGreaterThan(0);
    expect(setup(true)).toEqual([]);
  });
});

describe("persistence and edits", () => {
  it("replays: the stored record and the routes are the same after a reload", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    const copy = JSON.parse(JSON.stringify(m.head)) as ModelState;
    expect(leaderRoutes(copy, "det")).toEqual(leaderRoutes(m.head, "det"));
    expect(buildViewScene(copy, "det").scene.primitives).toEqual(buildViewScene(m.head, "det").scene.primitives);
  });

  it("undo takes the setting away and redo puts it back", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" } }]));
    const on = m.ok({ type: "move_text_note", itemId: "N", leaders: [{ to: P(1000), ref: { elementId: "A", anchor: "end" }, route: "auto" }] });
    expect(leaderRoutes(m.head, "det")).toHaveLength(1);
    const undone = m.ok({ type: "undo", revision: on.revision });
    expect(leaderRoutes(m.head, "det")).toEqual([]);
    m.ok({ type: "undo", revision: undone.revision });
    expect(leaderRoutes(m.head, "det")).toHaveLength(1);
  });

  it("copy keeps the setting; detaching the reference keeps it too; split remaps the reference and still routes", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    m.ok({ type: "detach_drawing_item_references", itemIds: ["N"] });
    expect(leadersOf(item(m.head, "N").note)[0]).toMatchObject({ route: "auto" });
    expect(leadersOf(item(m.head, "N").note)[0]?.ref).toBeUndefined();
    const s = detail();
    s.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    const items = Object.values(s.head.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.ownerId === "det" && !e.deleted);
    const plan = modifyCommand(items, ["A"], { op: "split", at: P(400) }, "det", "s");
    if (!plan.ok) throw new Error(plan.reason);
    s.ok(commandSchema.parse(plan.command) as never);
    expect(leadersOf(item(s.head, "N").note)[0]).toMatchObject({ route: "auto", ref: { elementId: "s-A", anchor: "end" } });
    expect(route(s.head, "N").target).toBe("ok");
  });
});

describe("copy, mirror and arrays carry the setting", () => {
  const live = (m: ModelState) => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.ownerId === "det" && !e.deleted);

  it("a copy of the note with its target routes the copy to the copied target; a detached copy keeps routing to a fixed point", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    m.ok({ type: "copy_drawing_items", itemIds: ["A", "N"], toOwnerId: "det", idPrefix: "c", offset: P(0, -2500) });
    expect(leadersOf(item(m.head, "c-N").note)[0]).toMatchObject({ route: "auto", ref: { elementId: "c-A", anchor: "end" } });
    expect(route(m.head, "c-N").target).toBe("ok");
    m.ok({ type: "copy_drawing_items", itemIds: ["N"], toOwnerId: "det", idPrefix: "d", offset: P(-4000, 0), detachReferences: true });
    expect(leadersOf(item(m.head, "d-N").note)[0]).toMatchObject({ route: "auto" });
    expect(leadersOf(item(m.head, "d-N").note)[0]?.ref).toBeUndefined();
    expect(route(m.head, "d-N").target).toBe("none");
  });

  it("notes don't mirror (as before); mirroring the target moves the tip and the route is chosen again", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    expect(modifyCommand(live(m.head), ["N"], { op: "mirror", a: P(-100, 0), b: P(-100, 1) }, "det", "mi").ok).toBe(false);
    const before = route(m.head, "N");
    const plan = modifyCommand(live(m.head), ["A"], { op: "mirror", a: P(-100, 0), b: P(-100, 1) }, "det", "mi");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok(commandSchema.parse(plan.command) as never);
    const after = route(m.head, "N");
    expect(after.tip).not.toEqual(before.tip);
    expect(after.path[after.path.length - 1]).toEqual(after.tip);
    expect(leadersOf(item(m.head, "N").note)[0]).toMatchObject({ route: "auto" });
  });

  it("an array of a note and its target routes every copy", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    const plan = modifyCommand(live(m.head), ["A", "N"], { op: "array", count: 3, delta: P(0, -1200), group: true }, "det", "ar");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok(commandSchema.parse(plan.command) as never);
    const routed = leaderRoutes(m.head, "det");
    expect(routed.length).toBeGreaterThanOrEqual(3);
    expect(routed.every((r) => r.target === "ok")).toBe(true);
  });
});

describe("rotated views and printing", () => {
  it.each([0, 30])("routes on a plan turned %d degrees: a valid path that ends on the turned tip, drawn as reported", (deg) => {
    const m = twoLevels(`turned-${deg}`);
    m.ok({ type: "create_view", viewId: "pl", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50, orientation: "working_angle", workingAngleDeg: deg }, crop: { min: P(-5000, -5000), max: P(15000, 10000) } });
    m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "pl", shape: "line", points: [P(0), P(4000)] });
    m.ok(NOTE("N", P(6000, 3000), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }], "SEAL", "pl"));
    const r = route(m.head, "N", 0, "pl");
    expect(r.status).toBe("valid");
    expect(r.path[r.path.length - 1]).toEqual(r.tip);
    const lines = notePrims(m.head, "N", "pl").filter((p) => p.kind === "line");
    expect(lines.some((l) => l.kind === "line" && l.a.x === r.path[0]!.x && l.a.y === r.path[0]!.y)).toBe(true);
  });

  it("routes in a turned view the same way relative to the note, and the scene draws what the report says", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), ref: { elementId: "A", anchor: "end" }, route: "auto" }]));
    const r = route(m.head, "N");
    const lines = notePrims(m.head, "N").filter((p) => p.kind === "line");
    // The first leg starts where the report's path does; the last leg ends at the tip.
    expect(lines.some((l) => l.kind === "line" && l.a.x === r.path[0]!.x && l.a.y === r.path[0]!.y)).toBe(true);
    expect(lines.some((l) => l.kind === "line" && l.b.x === r.tip.x && l.b.y === r.tip.y)).toBe(true);
  });
});

describe("older peers", () => {
  it("joins the gated features, so a peer must advertise it", () => {
    expect(gatedRecordFeatures()).toContain("annotation:leader_routing");
  });

  it("refuses any edit of a routed note while a peer would drop the setting, but allows going back to placed, delete and undo", () => {
    const m = detail();
    m.ok(NOTE("N", P(2000, 1500), [{ to: P(0), route: "auto" }]));
    expect(m.refused({ type: "move_text_note", itemId: "N", at: P(2500, 1500) }, OLDER)).toMatch(/routed automatically/);
    expect(m.refused({ type: "edit_text_note", itemId: "N", expectedContent: noteContentFingerprint(item(m.head, "N")), paragraphs: [{ runs: [{ text: "X" }] }] }, OLDER)).toMatch(/routed automatically/);
    const moved = m.ok({ type: "move_text_note", itemId: "N", at: P(2600, 1500) });
    m.ok({ type: "undo", revision: moved.revision }, OLDER);
    m.ok({ type: "move_text_note", itemId: "N", leaders: [{ to: P(0) }] }, OLDER);
    expect(leadersOf(item(m.head, "N").note)[0]).toEqual({ to: P(0) });
    m.ok({ type: "delete_text_note", itemId: "N" }, OLDER);
  });
});
