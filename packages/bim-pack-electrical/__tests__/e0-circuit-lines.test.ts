/**
 * @jest-environment node
 *
 * E0 B7: square circuit lines. In Electrical Demo 2 (29:41–30:41) the square
 * style joined receptacles nearest-neighbour and always turned the same
 * corner, so a line ran all the way across the room and came back over the
 * runs before it ("looks like a bus"), and the home-run tag printed over the
 * panel's "P1". Square lines now grow a tree from the home run, pick the
 * corner per line against what is already drawn, step a parallel run beside
 * another instead of on top of it, and keep the home-run tag clear of text.
 */
import { builtinPartType, withUpgradePolicy, type ModelState, type PartInstance, type Primitive, type Vec2, type ViewElement } from "@permitzip/bim-kernel";
import { circuitJoinNear, circuitJoinsOnPaper, layoutCircuitGraphics, deriveCircuitGraphics, drawCircuitGraphics, type CircuitGraphic, type CircuitGraphicsProps } from "../src/annotation/circuit-graphics";
import { Building, TYPES } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const SCALE = 48;
/** Runs closer than this side by side (paper mm) read as one line on the print. */
const STACKED_MM = 0.5;

function plan(b: Building, circuitGraphics: CircuitGraphicsProps): void {
  b.ok({ type: "create_view", viewId: "v-e1", name: "Level 1 Power", viewType: "floor_plan", crop: { min: { x: -12000, y: -8000 }, max: { x: 12000, y: 12000 } }, props: { level: "Level 1", scale: SCALE, discipline: "electrical", circuitGraphics } });
}

function view(m: ModelState): ViewElement {
  const v = m.elements["v-e1"];
  if (v?.kind !== "view") throw new Error("missing view");
  return v;
}

function shownParts(m: ModelState): Map<string, PartInstance> {
  const out = new Map<string, PartInstance>();
  for (const el of Object.values(m.elements)) if (el.kind === "part") out.set(el.id, el);
  return out;
}

type Seg = { readonly key: string; readonly a: Vec2; readonly b: Vec2 };

function segments(gs: readonly CircuitGraphic[]): Seg[] {
  const out: Seg[] = [];
  gs.forEach((g) => {
    const lines = [...g.paths, ...(g.homeRun ? [[g.homeRun.from, g.homeRun.tip]] : [])];
    lines.forEach((line, li) => {
      for (let i = 0; i + 1 < line.length; i++) out.push({ key: `${g.key}#${li}`, a: line[i]!, b: line[i + 1]! });
    });
  });
  return out;
}

/** Horizontal and vertical pieces that lie on top of each other for more than a hair (model mm). */
function stacked(gs: readonly CircuitGraphic[]): string[] {
  const tol = STACKED_MM * SCALE;
  const segs = segments(gs);
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const p = segs[i]!;
      const q = segs[j]!;
      for (const axis of ["x", "y"] as const) {
        const across = axis === "x" ? "y" : "x";
        const pRuns = Math.abs(p.a[across] - p.b[across]) < 1e-6;
        const qRuns = Math.abs(q.a[across] - q.b[across]) < 1e-6;
        if (!pRuns || !qRuns || Math.abs(p.a[across] - q.a[across]) > tol) continue;
        const lo = Math.max(Math.min(p.a[axis], p.b[axis]), Math.min(q.a[axis], q.b[axis]));
        const hi = Math.min(Math.max(p.a[axis], p.b[axis]), Math.max(q.a[axis], q.b[axis]));
        if (hi - lo > tol) out.push(`${p.key} and ${q.key} share ${Math.round(hi - lo)} mm along ${across}=${Math.round(p.a[across])}`);
      }
    }
  }
  return out;
}

/**
 * An L-shaped room (a 10 m leg along the bottom, a 4 m leg up the left side),
 * panel P1 outside the bottom-left corner, five receptacles round the walls:
 * two up the left wall, three along the bottom. One circuit, P1-1.
 */
function lRoom(): Building {
  const b = new Building();
  b.place("p1", "panel208", { panel_name: "P1" }, "P1", { x: -4000, y: 0 });
  b.place("r1", "receptacle", { voltage: 120, load_va: 180 }, "R1", { x: 2000, y: 300 });
  b.place("r2", "receptacle", { voltage: 120, load_va: 180 }, "R2", { x: 300, y: 2500 });
  b.place("r3", "receptacle", { voltage: 120, load_va: 180 }, "R3", { x: 5000, y: 300 });
  b.place("r4", "receptacle", { voltage: 120, load_va: 180 }, "R4", { x: 300, y: 6000 });
  b.place("r5", "receptacle", { voltage: 120, load_va: 180 }, "R5", { x: 8000, y: 300 });
  b.ok({ type: "create_service_link", linkId: "c1", sourceId: "p1", positions: [1], members: ["r1", "r2", "r3", "r4", "r5"].map((elementId) => ({ elementId })) });
  return b;
}

describe("square circuit lines never stack or retrace", () => {
  it("turns between perpendicular wall stubs without doubling back through either receptacle", () => withUpgradePolicy(() => true, () => {
    const b = new Building();
    b.ok({ type: "add_architecture", levelId: "lvl-1", openings: [], rooms: [], casework: [], walls: [
      { wallId: "west", start: { x: -75, y: -625 }, end: { x: -75, y: 2000 }, thicknessMm: 150, heightMm: 3000 },
      { wallId: "north", start: { x: -2000, y: -625 }, end: { x: -75, y: -625 }, thicknessMm: 150, heightMm: 3000 },
    ] });
    b.place("p", "panel208", { panel_name: "P" }, "P", { x: 3000, y: 0 });
    b.ok({
      type: "place_part", partId: "a", typeId: "round", levelId: "lvl-1", position: { x: 0, y: 0 }, rotationDeg: 270,
      partType: { ...TYPES.receptacle, symbol: [{ kind: "circle", center: [0, 0], radius: 70 }] },
      host: { kind: "wall_face", elementId: "west", side: -1, stationMm: 625 },
    });
    b.ok({
      type: "place_part", partId: "b", typeId: "round", levelId: "lvl-1", position: { x: -600, y: -700 }, rotationDeg: 180,
      host: { kind: "wall_face", elementId: "north", side: -1, stationMm: 1400 },
    });
    b.ok({ type: "create_service_link", linkId: "c", sourceId: "p", positions: [1], members: [{ elementId: "a" }, { elementId: "b" }] });
    plan(b, { style: "chamfered", homeRuns: false });
    const v = view(b.head);
    const shown = shownParts(b.head);
    const graphics = deriveCircuitGraphics(b.head, v, shown, 60);
    const path = graphics[0]!.paths[0]!;
    expect(path[0]!.x).toBeCloseTo(70);
    expect(path.at(-1)!.y).toBeCloseTo(-770);
    expect(stacked(graphics)).toEqual([]);
    // The automatic turn stays outside both wall faces. Printing and picking agree.
    expect(path.every(p => p.x > 0 || p.y < -700)).toBe(true);
    const paper = ({ x, y }: Vec2) => ({ x: x / 60, y: y / 60 });
    const [join] = circuitJoinsOnPaper(b.head, v, shown, 60, paper);
    expect(join?.points).toEqual(layoutCircuitGraphics(graphics, paper)[0]!.lines[0]);

    // Explicitly pinned vertices still win, even if the author chose the other turn.
    const pins = [{ x: 250, y: 0 }, { x: -600, y: 0 }, { x: -600, y: -950 }];
    const hints = { c: { waypoints: { "a|b": pins } } };
    const pinned = { ...v, props: { ...v.props, circuitGraphics: { ...v.props?.circuitGraphics, hints } } };
    const manual = deriveCircuitGraphics(b.head, pinned, shown, 60)[0]!.paths[0]!;
    expect(manual).toEqual(expect.arrayContaining([pins[0], pins[2]]));
  }));

  it("five receptacles in an L-shaped room: no two runs on top of each other", () => {
    const b = lRoom();
    plan(b, { style: "orthogonal" });
    const gs = deriveCircuitGraphics(b.head, view(b.head), shownParts(b.head), SCALE);
    const g = gs.find((x) => x.key === "c1");
    expect(g?.joins).toHaveLength(4);
    // Every receptacle is on the drawing.
    expect(new Set(g?.joins.flat())).toEqual(new Set(["r1", "r2", "r3", "r4", "r5"]));
    expect(stacked(gs)).toEqual([]);
  });

  it("the bottom wall reads as a clean run: R1 to R3 to R5, nothing back across it", () => {
    const b = lRoom();
    plan(b, { style: "orthogonal" });
    const g = deriveCircuitGraphics(b.head, view(b.head), shownParts(b.head), SCALE).find((x) => x.key === "c1")!;
    const sorted = g.joins.map(([x, y]) => [x, y].sort().join("-")).sort();
    expect(sorted).toEqual(["r1-r2", "r1-r3", "r2-r4", "r3-r5"]);
  });

  it("a second circuit whose usual corner would ride the first's run turns the other corner", () => {
    const b = new Building();
    b.place("p1", "panel208", { panel_name: "P1" }, "P1", { x: -6000, y: 0 });
    b.place("a", "receptacle", { voltage: 120, load_va: 180 }, "A", { x: 0, y: 0 });
    b.place("b", "receptacle", { voltage: 120, load_va: 180 }, "B", { x: 4000, y: 3000 });
    b.place("c", "receptacle", { voltage: 120, load_va: 180 }, "C", { x: 1500, y: -2000 });
    b.place("d", "receptacle", { voltage: 120, load_va: 180 }, "D", { x: 4000, y: 1500 });
    b.ok({ type: "create_service_link", linkId: "c1", sourceId: "p1", positions: [1], members: [{ elementId: "a" }, { elementId: "b" }] });
    b.ok({ type: "create_service_link", linkId: "c2", sourceId: "p1", positions: [3], members: [{ elementId: "c" }, { elementId: "d" }] });
    plan(b, { style: "orthogonal", homeRuns: false });
    const gs = deriveCircuitGraphics(b.head, view(b.head), shownParts(b.head), SCALE);
    expect(stacked(gs)).toEqual([]);
    // C to D goes up first, then across: the across-first corner would run up x = 4000 on top of c1.
    const cd = gs.find((x) => x.key === "c2")!.paths[0]!;
    expect(cd.some((p) => Math.abs(p.x - 1500) < 1e-6 && Math.abs(p.y - 1500) < 1e-6)).toBe(true);
  });

  it("three in a row still draw as one straight run each, with the corner the old style used when nothing is in the way", () => {
    const b = new Building();
    b.place("l1", "panel208", { panel_name: "L1" }, "L1", { x: -8000, y: 0 });
    b.place("r1", "receptacle", { voltage: 120, load_va: 180 }, "r1", { x: 0, y: 0 });
    b.place("r2", "receptacle", { voltage: 120, load_va: 180 }, "r2", { x: 3000, y: 0 });
    b.place("r3", "receptacle", { voltage: 120, load_va: 180 }, "r3", { x: 6000, y: 2000 });
    b.ok({ type: "create_service_link", linkId: "c1", sourceId: "l1", positions: [1], members: [{ elementId: "r3" }, { elementId: "r1" }, { elementId: "r2" }] });
    plan(b, { style: "orthogonal" });
    const g = deriveCircuitGraphics(b.head, view(b.head), shownParts(b.head), SCALE).find((x) => x.key === "c1")!;
    expect(g.paths[0]).toEqual([
      { x: 300, y: 0 },
      { x: 2700, y: 0 },
    ]);
    // Across first, then up into r3 from below (the old default).
    expect(g.paths[1]).toEqual([
      { x: 3300, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 1850 },
    ]);
  });
});

describe("the home-run tag keeps clear of the panel's own text", () => {
  type Text = Extract<Primitive, { kind: "text" }>;
  const box = (t: Text) => {
    const w = t.text.length * t.size * 0.6;
    const x0 = t.anchor === "start" ? t.at.x : t.anchor === "end" ? t.at.x - w : t.at.x - w / 2;
    return { x0, x1: x0 + w, y0: t.at.y - t.size, y1: t.at.y + t.size * 0.25 };
  };
  const meet = (p: Text, q: Text) => {
    const a = box(p);
    const c = box(q);
    return a.x0 < c.x1 && c.x0 < a.x1 && a.y0 < c.y1 && c.y0 < a.y1;
  };

  function draw(seed: readonly Primitive[]): Text[] {
    const b = new Building();
    b.place("p1", "panel208", { panel_name: "P1" }, "P1", { x: -2000, y: 0 });
    b.place("r1", "receptacle", { voltage: 120, load_va: 180 }, "R1", { x: 0, y: 0 });
    b.place("r2", "receptacle", { voltage: 120, load_va: 180 }, "R2", { x: 3000, y: 0 });
    b.ok({ type: "create_service_link", linkId: "c1", sourceId: "p1", positions: [1], members: [{ elementId: "r1" }, { elementId: "r2" }] });
    plan(b, { style: "orthogonal" });
    const prims: Primitive[] = [...seed];
    const toPaper = (p: Vec2): Vec2 => ({ x: 200 + p.x / SCALE, y: 150 - p.y / SCALE });
    drawCircuitGraphics({ toPaper, scale: SCALE, window: { min: { x: 0, y: 0 }, max: { x: 400, y: 300 } }, prims }, b.head, view(b.head), shownParts(b.head));
    return prims.filter((p): p is Text => p.kind === "text");
  }

  it("with nothing there, the tag sits past the arrow tip as it always has", () => {
    const tag = draw([]).find((t) => t.text === "P1-1")!;
    expect(tag.anchor).toBe("end");
    // r1's left edge is 300 mm left of it; the arrow is 8 mm of paper; the tag starts 1.8 mm past the tip.
    expect(tag.at.x).toBeCloseTo(200 - 300 / SCALE - 8 - 1.2 - 0.6, 6);
  });

  it("with the panel's P1 printed where the tag would go, the tag moves beside the arrow", () => {
    const usual = draw([]).find((t) => t.text === "P1-1")!;
    const panelMark: Text = { kind: "text", at: { x: usual.at.x - 2, y: usual.at.y }, text: "P1", size: 2.5, anchor: "middle" };
    const texts = draw([panelMark]);
    const tag = texts.find((t) => t.text === "P1-1")!;
    expect(meet(tag, panelMark)).toBe(false);
  });
});

describe("power and switched lighting on the same plan", () => {
  function row() {
    const b = new Building();
    b.place("panel", "panel480", { panel_name: "H1" }, "H1", { x: -5000, y: 0 });
    for (const [id, typeId, x] of [
      ["sw", "builtin:switch-dimmer@1", -2000],
      ["f1", "builtin:downlight-6-led@1", 0],
      ["f2", "builtin:downlight-6-led@1", 2000],
      ["f3", "builtin:downlight-6-led@1", 4000],
    ] as const) {
      const partType = builtinPartType(typeId)?.definition;
      if (!partType) throw new Error(typeId);
      b.ok({ type: "place_part", partId: id, typeId, ...(b.head.elements[typeId] ? {} : { partType }), levelId: "lvl-1", position: { x, y: 0 }, values: { switch_leg: "a" } });
    }
    b.ok({ type: "create_service_link", linkId: "power", sourceId: "panel", positions: [1], members: ["f1", "f2", "f3"].map(elementId => ({ elementId })) });
    plan(b, {});
    return b.head;
  }

  it("prints and picks the solid and dashed arcs independently at both drawing scales", () => {
    const m = row();
    const shown = shownParts(m);
    for (const scale of [48, 96]) {
      const paper = ({ x, y }: Vec2) => ({ x: x / scale, y: y / scale });
      const joins = circuitJoinsOnPaper(m, view(m), shown, scale, paper);
      const laid = layoutCircuitGraphics(deriveCircuitGraphics(m, view(m), shown, scale), paper);
      expect(laid.map(g => g.source.dashed)).toEqual([false, true]);
      for (const a of ["f1", "f2"]) {
        const pair = joins.filter(j => j.a === a);
        expect(pair).toHaveLength(2);
        for (const j of pair) {
          const mid = j.points[Math.floor(j.points.length / 2)];
          if (!mid) throw new Error("missing arc");
          expect(circuitJoinNear(joins, mid, 1)?.linkId).toBe(j.linkId);
          const ink = laid.find(g => g.source.key === j.linkId);
          expect(ink?.lines.some(line => line.some(p => Math.hypot(p.x - mid.x, p.y - mid.y) < 0.01))).toBe(true);
        }
      }
    }
  });

  it("leaves manual bends, reversed arcs and switch-only drawings alone", () => {
    const m = row();
    const v = view(m);
    const leg = (circuitGraphics: CircuitGraphicsProps) => deriveCircuitGraphics(m, { ...v, props: { ...v.props, circuitGraphics } }, shownParts(m), SCALE)
      .find(g => g.kind === "switch_leg")?.paths[1];
    const auto = leg({ showCircuits: false });
    expect(auto).toBeDefined();
    expect(leg({ hints: { power: { flipArc: { "f1|f2": true } } } })).toEqual(auto);
    const pinned = { "switch:sw": { bends: { "f1|f2": { x: 1000, y: 350 } } } };
    expect(leg({ hints: pinned })).toEqual(leg({ hints: pinned, showCircuits: false }));
    const flipped = { "switch:sw": { flipArc: { "f1|f2": true } } };
    expect(leg({ hints: flipped })).toEqual(leg({ hints: flipped, showCircuits: false }));
  });
});
