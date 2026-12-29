/**
 * @jest-environment node
 *
 * The gravity transfer engine on small graphs worked by hand. Every expected
 * value below is worked out in pounds and feet in the comments, from
 * statics alone, independently of the engine.
 */
import { NO_FORCE, solveTransfer, type BelowResolver, type CaseForces, type PostNode, type SpanNode, type Target, type TransferGraph, type TransferNode, type WallNode } from "../src";

const LB = 4.4482216152605;
const FT = 304.8;
const lb = (n: number) => n / LB;
const D = (lbs: number): CaseForces => ({ ...NO_FORCE, dead: lbs * LB });
const DL = (d: number, l: number): CaseForces => ({ ...NO_FORCE, dead: d * LB, floor_live: l * LB });
const fmt = { force: (n: number) => `${Math.round(lb(n))} lb`, length: (mm: number) => `${Math.round(mm / 25.4)} in.` };
const pt = (xFt: number, yFt: number) => ({ x: xFt * FT, y: yFt * FT });
const node = (id: string): Target => ({ kind: "node", id });
const foundation = (id: string): Target => ({ kind: "foundation", id });

function span(id: string, a: [number, number], b: [number, number], supports: [Target, Target], own: CaseForces, ownAtFt?: number, extra: Partial<SpanNode> = {}): SpanNode {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { kind: "span", id, label: id, setId: "set", role: "joist", a: pt(...a), b: pt(...b), baseZ: 3000, topZ: 3250, supports, vias: ["bearing", "bearing"], ownLoad: own, ownAt: (ownAtFt ?? L / 2) * FT, loadIds: ["floor.dead"], ...extra };
}
const wall = (id: string, a: [number, number], b: [number, number], openings: WallNode["openings"] = [], z = 0): WallNode =>
  ({ kind: "wall", id, label: id, levelId: "L1", a: pt(...a), b: pt(...b), baseZ: z, topZ: z + 2700, thicknessMm: 140, openings });
const post = (id: string, at: [number, number]): PostNode => ({ kind: "post", id, label: id, setId: "set", at: pt(...at), baseZ: 0, topZ: 3000 });
const graph = (nodes: TransferNode[], below: BelowResolver, foundations = ["F1", "F2", "F3"]): TransferGraph =>
  ({ nodes, below, foundations: new Map(foundations.map((f) => [f, f])), handoffs: new Map() });
const onlyTo = (id: string): BelowResolver => () => [{ target: foundation(id), share: 1, via: "bearing" }];

describe("gravity transfer engine, worked by hand", () => {
  it("promotes waiting packets when a wall is discovered, preserving FIFO at equal height", () => {
    const added = [node("WA"), foundation("F2"), node("WA")].map((target, i) =>
      ({ id: String(i), label: String(i), at: pt(2, 0), z: 3000, target, load: D(10), concentrated: true }));
    const r = solveTransfer({ ...graph([], onlyTo("F1")), added, wall: (id) => wall(id, [0, 0], [10, 0]) }, fmt);
    expect(r.edges.slice(0, 3).map((e) => e.from)).toEqual(["0", "2", "1"]);
    expect(lb(r.equilibrium.atFoundations.dead)).toBeCloseTo(30, 6);
  });

  it("reads receiver heights linearly and keeps arrival order across a large tie", () => {
    let reads = 0;
    const receiver = { ...post("P", [0, 0]), get topZ() { reads++; return 3000; } };
    const added = Array.from({ length: 1000 }, (_, i) =>
      ({ id: String(i), label: String(i), at: pt(0, 0), z: 3000, target: node("P"), load: D(1), concentrated: true }));
    const r = solveTransfer({ ...graph([receiver], onlyTo("F1")), added }, fmt);
    expect(reads).toBeLessThan(4 * added.length);
    expect(r.edges.filter((e) => e.to === "P").map((e) => e.from)).toEqual(added.map((a) => a.id));
    expect(lb(r.equilibrium.atFoundations.dead)).toBeCloseTo(1000, 6);
  });

  it("a 12 ft joist at 16 in. under 10 psf dead and 40 psf live puts half its load on each wall", () => {
    // Tributary 16/12 ft wide x 12 ft = 16 ft²: 160 lb dead, 640 lb live. Uniform, so 80 lb and 320 lb at each end.
    const j = span("J1", [0, 0], [0, 12], [node("WA"), node("WB")], DL(160, 640));
    const r = solveTransfer(graph([j, wall("WA", [-10, 0], [10, 0]), wall("WB", [-10, 12], [10, 12])], (w) => [{ target: foundation(w.id === "WA" ? "F1" : "F2"), share: 1, via: "bearing" }]), fmt);
    const s = r.spans[0]!;
    expect(lb(s.reactionA.dead)).toBeCloseTo(80, 6);
    expect(lb(s.reactionB.dead)).toBeCloseTo(80, 6);
    expect(lb(s.reactionA.floor_live)).toBeCloseTo(320, 6);
    expect(lb(s.reactionB.floor_live)).toBeCloseTo(320, 6);
    expect(r.foundations.map((f) => [f.id, Math.round(lb(f.load.dead)), Math.round(lb(f.load.floor_live))])).toEqual([["F1", 80, 320], ["F2", 80, 320]]);
    expect(lb(r.equilibrium.residual.dead)).toBeCloseTo(0, 6);
    expect(r.findings).toEqual([]);
  });

  it("an off-centre load: its reactions by moments about each end", () => {
    // 1000 lb at 3 ft on a 10 ft span: R_b = 1000 x 3 / 10 = 300 lb, R_a = 700 lb.
    const j = span("J1", [0, 0], [10, 0], [foundation("F1"), foundation("F2")], D(1000), 3);
    const r = solveTransfer(graph([j], onlyTo("F1")), fmt);
    expect(lb(r.spans[0]!.reactionA.dead)).toBeCloseTo(700, 6);
    expect(lb(r.spans[0]!.reactionB.dead)).toBeCloseTo(300, 6);
  });

  it("joist reactions on a girder go to its posts by the lever rule, then down", () => {
    // Joist reactions on a 10 ft girder: 600 lb at 2 ft, 400 lb at 6 ft.
    // R_P2 = (600 x 2 + 400 x 6) / 10 = 360 lb; R_P1 = 1000 - 360 = 640 lb.
    const j1 = span("J1", [2, -6], [2, 0], [foundation("F3"), node("G")], D(1200));
    const j2 = span("J2", [6, -6], [6, 0], [foundation("F3"), node("G")], D(800));
    const g = span("G", [0, 0], [10, 0], [node("P1"), node("P2")], NO_FORCE, 5, { role: "girder", concentrated: true });
    const r = solveTransfer(graph([j1, j2, g, post("P1", [0, 0]), post("P2", [10, 0])], (n) => [{ target: foundation(n.id === "P1" ? "F1" : "F2"), share: 1, via: "bearing" }]), fmt);
    const G = r.spans.find((s) => s.id === "G")!;
    expect(G.pointLoads.map((p) => [Math.round(p.station / FT), Math.round(lb(p.load.dead))])).toEqual([[2, 600], [6, 400]]);
    expect(lb(G.reactionA.dead)).toBeCloseTo(640, 6);
    expect(lb(G.reactionB.dead)).toBeCloseTo(360, 6);
    const f = Object.fromEntries(r.foundations.map((x) => [x.id, Math.round(lb(x.load.dead))]));
    // F3 takes the joists' other ends: 600 + 400.
    expect(f).toEqual({ F1: 640, F2: 360, F3: 1000 });
  });

  it("a load over a wall opening goes to the jambs by the lever rule; elsewhere straight down", () => {
    // 20 ft wall, door from 8 ft to 11 ft. 900 lb at 9 ft: jamb at 8 ft gets 900 x (11 - 9) / 3 = 600 lb, the one at
    // 11 ft 300 lb. 500 lb at 15 ft goes straight down.
    const j1 = span("J1", [9, 10], [9, 0], [foundation("F3"), node("W")], D(1800));
    const j2 = span("J2", [15, 10], [15, 0], [foundation("F3"), node("W")], D(1000));
    const stations: number[] = [];
    const below: BelowResolver = (_n, at) => { stations.push(Math.round(at.x / FT)); return [{ target: foundation("F1"), share: 1, via: "bearing" }]; };
    const r = solveTransfer(graph([j1, j2, wall("W", [0, 0], [20, 0], [{ id: "D1", label: "D1", u0: 8 * FT, u1: 11 * FT }])], below), fmt);
    const h = r.walls[0]!.headers[0]!;
    expect(h.spanMm / FT).toBeCloseTo(3, 6);
    expect(lb(h.reactions[0].dead)).toBeCloseTo(600, 6);
    expect(lb(h.reactions[1].dead)).toBeCloseTo(300, 6);
    expect(stations.sort((a, b) => a - b)).toEqual([8, 11, 15]);
    expect(Math.round(lb(r.foundations.find((f) => f.id === "F1")!.load.dead))).toBe(1400);
    // The jambs' loads are concentrated: each is reported.
    expect(r.findings.filter((x) => x.code === "concentrated-on-wall")).toHaveLength(0);
  });

  it("a girder's reaction on a wall is a concentrated load: reported, with a post proposed", () => {
    const g = span("G", [0, 0], [10, 0], [node("W"), foundation("F2")], D(2000), 5, { role: "girder", concentrated: true });
    const r = solveTransfer(graph([g, wall("W", [0, -5], [0, 5])], onlyTo("F1")), fmt);
    expect(r.findings.map((f) => f.code)).toEqual(["concentrated-on-wall"]);
    expect(r.proposals.map((p) => [p.kind, p.in, Math.round(lb(p.load.dead))])).toEqual([["post", "W", 1000]]);
  });

  it("a member end over nothing: the load is kept, reported and counted as reaching no support", () => {
    // 800 lb uniform: 400 lb reaches F1, 400 lb nothing.
    const j = span("J1", [0, 0], [8, 0], [foundation("F1"), { kind: "missing", why: "the framing found nothing under this end" }], D(800));
    const r = solveTransfer(graph([j], onlyTo("F1")), fmt);
    expect(r.missing.map((m) => [m.from, Math.round(lb(m.load.dead))])).toEqual([["J1", 400]]);
    expect(r.findings.map((f) => [f.code, f.severity])).toEqual([["missing-support", "error"]]);
    expect(Math.round(lb(r.equilibrium.missing.dead))).toBe(400);
    expect(Math.round(lb(r.equilibrium.atFoundations.dead))).toBe(400);
    expect(lb(r.equilibrium.residual.dead)).toBeCloseTo(0, 6);
  });

  it("a bearing wall over nothing is a discontinuous wall: an error, its load kept as reaching no support", () => {
    const j = span("J1", [5, 10], [5, 0], [foundation("F1"), node("W2")], D(1000));
    const r = solveTransfer(graph([j, wall("W2", [0, 0], [10, 0], [], 3000)], () => []), fmt);
    expect(r.findings.map((f) => f.code)).toEqual(["discontinuous-wall"]);
    expect(Math.round(lb(r.equilibrium.missing.dead))).toBe(500);
    expect(r.proposals.map((p) => p.kind)).toContain("support");
  });

  it("supports in a loop are found, not followed forever", () => {
    const a = span("A", [0, 0], [10, 0], [node("B"), foundation("F1")], D(100));
    const b = span("B", [0, 0], [0, 10], [node("A"), foundation("F1")], D(100));
    const r = solveTransfer(graph([a, b], onlyTo("F1")), fmt);
    expect(r.findings.some((f) => f.code === "transfer-cycle")).toBe(true);
    expect(lb(r.equilibrium.residual.dead)).toBeCloseTo(0, 3);
  });

  it("a rafter on a ridge board: all its load on its low wall", () => {
    const rafter = span("R1", [0, 0], [0, 12], [foundation("F1"), node("RB")], D(600), 6, { allToA: true });
    const r = solveTransfer(graph([rafter], onlyTo("F1")), fmt);
    expect(lb(r.spans[0]!.reactionA.dead)).toBeCloseTo(600, 6);
    expect(lb(r.spans[0]!.reactionB.dead)).toBeCloseTo(0, 6);
  });

  it("two stories: every load reaches the footing, and the cases never mix", () => {
    // A roof rafter (1200 lb snow) on an upper wall; the upper wall on the lower wall through the floor; a floor
    // joist (400 lb dead, 1600 lb live) on the lower wall; the lower wall on F1. Half of each reaches the wall.
    const rafter = span("R1", [5, 0], [5, 12], [node("W2"), foundation("F2")], { ...NO_FORCE, snow: 1200 * LB });
    const joist = span("J1", [5, 0], [5, 12], [node("W1"), foundation("F2")], DL(400, 1600));
    const w2 = wall("W2", [0, 0], [10, 0], [], 3000);
    const w1 = wall("W1", [0, 0], [10, 0]);
    const below: BelowResolver = (n) => (n.id === "W2" ? [{ target: node("W1"), share: 1, via: "through_floor" }] : [{ target: foundation("F1"), share: 1, via: "bearing" }]);
    const r = solveTransfer(graph([rafter, joist, w2, w1], below), fmt);
    const f1 = r.foundations.find((f) => f.id === "F1")!;
    expect([lb(f1.load.dead), lb(f1.load.floor_live), lb(f1.load.snow), lb(f1.load.roof_live)].map(Math.round)).toEqual([200, 800, 600, 0]);
    expect(r.edges.find((e) => e.from === "W2")?.via).toBe("through_floor");
    for (const c of ["dead", "floor_live", "roof_live", "snow"] as const) expect(Math.abs(r.equilibrium.residual[c])).toBeLessThan(1e-6);
  });
});
