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
import { lightingControlsDiagramGraph, layoutLightingControlsDiagram } from "../src/diagrams/controls-diagram";
import { rotatePlanVector, builtinFormTemplate, diagramHintsSchema, evaluateFormSchedule, builtinPartType, drawPartSymbol, type PartLabelBox, visiblePlanParts, withUpgradePolicy, type ModelState, type PartInstance, type Primitive, type Vec2, type ViewElement, ONE_LINE_TEXT_MM, oneLineTextHeight } from "@permitzip/bim-kernel";
import { circuitGraphicsSchema, circuitHomeRunsOnPaper, circuitJoinNear, circuitJoinsOnPaper, circuitSwitchLegLabelsOnPaper, layoutCircuitGraphics, deriveCircuitGraphics, drawCircuitGraphics, type CircuitGraphic, type CircuitGraphicsProps } from "../src/annotation/circuit-graphics";
import { partTypeSnapshots } from "../../bim-kernel/__tests__/fixtures/part-type-snapshots";
import { lightingZones } from "../src/controls/switch-groups";
import { Building, TYPES } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { EffectGraph, effectReads, EffectRun } from "@permitzip/bim-kernel";
import { ELECTRICAL_EFFECTS } from "../src/connections/effects";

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

it("keeps an original circuit with @ in its id editable while excluding its typical copies", () => {
  const b = new Building();
  b.place("panel", "panel208", { panel_name: "P1" }, "P1", { x: -4000, y: 0 });
  b.place("r1", "receptacle", { voltage: 120, load_va: 180 }, "R1", { x: 0, y: 0 });
  b.place("r2", "receptacle", { voltage: 120, load_va: 180 }, "R2", { x: 2000, y: 0 });
  b.ok({ type: "create_service_link", linkId: "branch@1", sourceId: "panel", positions: [1], members: [{ elementId: "r1" }, { elementId: "r2" }] });
  b.ok({ type: "create_group", groupId: "unit", name: "Unit 001" });
  b.ok({ type: "assign_elements_to_group", ids: ["r1", "r2"], groupId: "unit" });
  b.ok({ type: "set_group_typical", groupId: "unit", label: "Unit", mark: "001", array: { count: 2, columns: 2, spacingMm: { x: 5000, y: 0 } } });
  plan(b, { style: "arcs", allCopies: true });
  const m = b.head, v = view(m), shown = shownParts(m);
  const drawn = deriveCircuitGraphics(m, v, shown, SCALE);
  expect(drawn).toHaveLength(2);
  expect(circuitJoinsOnPaper(m, v, shown, SCALE, p => p)).toMatchObject([{ linkId: "branch@1", points: drawn[0]?.paths[0] }]);
});

it("combines multi-wire branch circuits with @ in their ids", () => withUpgradePolicy(() => true, () => {
  const b = new Building();
  b.place("panel", "panel208", { panel_name: "P1" }, "P1", { x: -4000, y: 0 });
  for (const position of [1, 3]) {
    const id = `r${position}`;
    b.place(id, "receptacle", { voltage: 120, load_va: 180 }, id, { x: position * 1000, y: 0 });
    b.ok({ type: "create_service_link", linkId: `branch@${position}`, sourceId: "panel", positions: [position], members: [{ elementId: id }] });
  }
  plan(b, { style: "arcs", hints: { "branch@1": { mwbcGroup: "shared" }, "branch@3": { mwbcGroup: "shared" } } });
  expect(deriveCircuitGraphics(b.head, view(b.head), shownParts(b.head), SCALE)).toMatchObject([
    { linkId: "branch@1", homeRun: { label: "P1-1,3", arrows: 2, mwbcHots: 2 } },
    { linkId: "branch@3", homeRun: null },
  ]);
}));

it("keeps the leg and designations editable for a switch with @ in its id", () => {
  const b = new Building();
  for (const [id, typeId, x] of [["sw@1", "builtin:switch-single-pole@1", -2000], ["light", "builtin:downlight-6-led@1", 0]] as const) {
    const partType = builtinPartType(typeId)?.definition;
    if (!partType) throw new Error(typeId);
    b.ok({ type: "place_part", partId: id, typeId, partType, levelId: "lvl-1", position: { x, y: 0 }, values: { switch_leg: "a" } });
  }
  plan(b, { style: "arcs" });
  const m = b.head, v = view(m), shown = shownParts(m);
  expect(circuitJoinsOnPaper(m, v, shown, SCALE, p => p)).toMatchObject([{ linkId: "switch:sw@1", a: "sw@1", b: "light" }]);
  expect(circuitSwitchLegLabelsOnPaper(m, v, shown, SCALE, p => p).map(label => label.memberId)).toEqual(["sw@1", "light"]);
});

it("hides a branch in just one plan without hiding its devices or another branch", () => withUpgradePolicy(() => true, () => {
  const b = lRoom();
  b.place("light", "light", { voltage: 120, load_va: 40 }, "A", { x: -2000, y: 2000 });
  b.ok({ type: "create_service_link", linkId: "lights", sourceId: "p1", positions: [3], members: [{ elementId: "light" }] });
  plan(b, { style: "arcs", homeRuns: true });
  const original = view(b.head);
  const hide = (ids: string[]) => b.ok({ type: "set_view_properties", viewId: original.id, props: { hiddenElementIds: ids } });
  hide(["c1"]);
  const v = view(b.head);
  const shown = visiblePlanParts(b.head, v);
  expect(shown.has("r1")).toBe(true);
  expect(shown.has("light")).toBe(true);
  const graphics = (planView: ViewElement) => deriveCircuitGraphics(b.head, planView, shown, SCALE);
  expect(graphics(v)).toMatchObject([{ linkId: "lights", homeRun: { label: "P1-3" } }]);
  expect(circuitJoinsOnPaper(b.head, v, shown, SCALE, p => p)).toEqual([]);
  expect(graphics(original).map(g => g.linkId)).toEqual(["c1", "lights"]);
  hide(["lights"]);
  expect(graphics(view(b.head))).toMatchObject([{ linkId: "c1", homeRun: { label: "P1-1" } }]);
  hide([]);
  expect(graphics(view(b.head))).toEqual(graphics(original));
}));

it.each(["builtin:cabinet-exhaust-390@1", "builtin:inline-fan-10@1"])("draws and picks the switch leg that operates an exhaust fan in Walk (%s)", typeId => withUpgradePolicy(() => true, () => {
  const b = new Building();
  const fan = builtinPartType(typeId);
  const sw = builtinPartType("builtin:switch-single-pole@1");
  if (!fan || !sw) throw new Error("Missing fan or switch");
  b.place("panel", "panel208", { panel_name: "P1" }, "P1", { x: -4000, y: 0 });
  b.ok({ type: "place_part", partId: "sw", typeId: sw.id, partType: sw.definition, levelId: "lvl-1", position: { x: -2000, y: 0 }, values: { switch_leg: "a" } });
  b.ok({ type: "place_part", partId: "fan", typeId: fan.id, partType: fan.definition, levelId: "lvl-1", position: { x: 0, y: 0 } });
  b.ok({ type: "place_part", partId: "other", typeId: fan.id, levelId: "lvl-1", position: { x: 2000, y: 0 } });
  b.ok({ type: "create_service_link", linkId: "branch", sourceId: "panel", positions: [1], members: ["sw", "fan", "other"].map(elementId => ({ elementId })) });
  b.ok({ type: "set_element_values", elementIds: ["fan"], values: { "electrical.switch_leg": "A" } });
  plan(b, { style: "arcs" });
  const m = b.head;
  const controls = lightingControlsDiagramGraph(m.elements, diagramHintsSchema.parse({}));
  expect(controls.reads).toContain("fan");
  expect(controls.roots.flatMap(root => [root, ...root.children]).find(node => node.id === "zone:a")?.lines)
    .not.toContainEqual({ text: "LOAD: NO LOADS" });
  const graph = new EffectGraph(effectReads(ELECTRICAL_EFFECTS, m.elements));
  const handle = graph.handle("sw");
  if (!handle) throw new Error("No switch handle");
  const walk = new EffectRun(graph);
  walk.put(handle.node, false);
  expect([walk.isRunning("fan"), walk.isRunning("other")]).toEqual([false, true]);
  const shown = visiblePlanParts(m, view(m));
  const [power, ...legs] = deriveCircuitGraphics(m, view(m), shown, SCALE);
  expect(new Set(power?.joins.flat())).toEqual(new Set(["sw", "fan", "other"]));
  expect(legs).toMatchObject([{ kind: "switch_leg", dashed: true, joins: [["sw", "fan"]] }]);
  const picked = circuitJoinsOnPaper(m, view(m), shown, SCALE, p => p);
  expect(picked.filter(j => j.kind === "switch_leg").map(j => [j.a, j.b])).toEqual([["sw", "fan"]]);
  b.ok({ type: "set_element_values", elementIds: ["fan"], values: { "electrical.control_emergency_mode": "unswitched" } });
  const next = b.head;
  expect(lightingControlsDiagramGraph(next.elements, diagramHintsSchema.parse({})).reads).not.toContain("fan");
  expect(deriveCircuitGraphics(next, view(next), visiblePlanParts(next, view(next)), SCALE).map(g => g.kind)).toEqual(["circuit"]);
}));

it("keeps a zone letter alone from making a mechanical source or passive unit a switched load", () => withUpgradePolicy(() => true, () => {
  const b = new Building();
  const sw = builtinPartType("builtin:switch-single-pole@1");
  if (!sw) throw new Error("Missing switch");
  b.ok({ type: "place_part", partId: "sw", typeId: sw.id, partType: sw.definition, levelId: "lvl-1", position: { x: -2000, y: 0 }, values: { switch_leg: "a" } });
  const source = { ...TYPES.mech1, connectors: TYPES.mech1.connectors.map(c => ({ ...c, role: "source" as const })) };
  const passive = { ...TYPES.mech1, instanceParams: [], connectors: [] };
  for (const [id, partType, x] of [["source", source, 0], ["passive", passive, 2000]] as const) {
    b.ok({ type: "place_part", partId: id, typeId: "type-" + id, partType, levelId: "lvl-1", position: { x, y: 0 } });
  }
  b.ok({ type: "set_element_values", elementIds: ["source", "passive"], values: { "electrical.switch_leg": "a" } });
  plan(b, { style: "arcs" });
  const m = b.head;
  const shown = visiblePlanParts(m, view(m));
  expect([...shown.keys()].sort()).toEqual(["passive", "source", "sw"]);
  expect(deriveCircuitGraphics(m, view(m), shown, SCALE)).toEqual([]);
}));

describe("manually routed branch spans", () => {
  it("pins only enabled arc flips and leaves explicit false on the automatic tree", () => {
    const b = lRoom();
    plan(b, { style: "arcs", homeRuns: false });
    const m = b.head;
    const v = view(m);
    const shown = shownParts(m);
    const route = (flip: boolean) => deriveCircuitGraphics(m, {
      ...v, props: { ...v.props, circuitGraphics: { style: "arcs", homeRuns: false, hints: {
        c1: { flipArc: { "r4|r5": flip } },
      } } },
    }, shown, SCALE);
    expect(route(false)).toEqual(deriveCircuitGraphics(m, v, shown, SCALE));
    expect(route(true)[0]!.joins.map(([a, b]) => [a, b].sort().join("|"))).toContain("r4|r5");
  });

  it.each(["arcs", "chamfered", "orthogonal"] as const)("keeps a longer edited pair in the drawing and the grips (%s)", style => {
    const b = lRoom();
    plan(b, { style, homeRuns: false });
    const m = b.head;
    const v = view(m);
    const shown = shownParts(m);
    const pins = [{ x: 300, y: 7000 }, { x: 8000, y: 7000 }];
    const edited = { ...v, props: { ...v.props, circuitGraphics: { style, homeRuns: false, hints: {
      c1: { waypoints: { "r4|r5": pins } },
    } } } };
    const baseline = deriveCircuitGraphics(m, v, shown, SCALE)[0]!;
    const branch = deriveCircuitGraphics(m, edited, shown, SCALE)[0]!;
    const pair = (g: CircuitGraphic) => g.joins.map(([a, b]) => [a, b].sort().join("|"));
    expect(pair(baseline)).not.toContain("r4|r5");
    expect(pair(branch)).toContain("r4|r5");
    expect(branch.joins).toHaveLength(4);
    expect(new Set(branch.joins.flat()).size).toBe(5);
    const grip = circuitJoinsOnPaper(m, edited, shown, SCALE, p => p).find(j => j.waypointsModel.length);
    expect(grip?.waypointsModel).toEqual(grip?.a === "r4" ? pins : [...pins].reverse());
    shown.delete("r4");
    expect(deriveCircuitGraphics(m, edited, shown, SCALE)).toEqual(deriveCircuitGraphics(m, v, shown, SCALE));
  });
});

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
  function row(withSwitches = false, separateFeed = false) {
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
    const members = separateFeed ? ["f1", "f3"] : ["f1", "f2", "f3"];
    if (separateFeed) b.ok({ type: "create_service_link", linkId: "other", sourceId: "panel", positions: [3], members: [{ elementId: "f2" }] });
    if (withSwitches) {
      b.ok({ type: "set_parameters", id: "sw", scope: "type", values: { voltage: 277 } });
      b.ok({ type: "place_part", partId: "sw2", typeId: "builtin:switch-dimmer@1", levelId: "lvl-1", position: { x: 6000, y: 0 }, values: { switch_leg: "b" } });
      b.ok({ type: "set_parameters", id: "f3", scope: "instance", values: { switch_leg: "b" } });
      members.push("sw", "sw2");
    }
    b.ok({ type: "create_service_link", linkId: "power", sourceId: "panel", positions: [1], members: members.map(elementId => ({ elementId })) });
    plan(b, {});
    return b.head;
  }

  it("keeps the editor's wire handles in sync with circuit category visibility", () => {
    const model = row(true);
    const plan = view(model);
    const toPaper = (p: Vec2) => ({ x: p.x / SCALE, y: -p.y / SCALE });
    const inspect = (visible: boolean) => {
      const v = { ...plan, props: { ...plan.props, categoryOverrides: { "mep.service_link": { visible, halftone: true } } } };
      const shown = visiblePlanParts(model, v);
      expect(shown.has("sw")).toBe(true);
      const prims: Primitive[] = [];
      drawCircuitGraphics({ scale: SCALE, toPaper, window: { min: { x: -200, y: -100 }, max: { x: 200, y: 100 } }, prims }, model, v, shown);
      return {
        ink: prims.length,
        joins: circuitJoinsOnPaper(model, v, shown, SCALE, toPaper).length,
        arrows: circuitHomeRunsOnPaper(model, v, shown, SCALE, toPaper).length,
        letters: circuitSwitchLegLabelsOnPaper(model, v, shown, SCALE, toPaper).length,
      };
    };
    expect(inspect(false)).toEqual({ ink: 0, joins: 0, arrows: 0, letters: 0 });
    const screened = inspect(true);
    expect(screened.ink).toBeGreaterThan(0);
    expect(screened.joins).toBeGreaterThan(0);
    expect(screened.arrows).toBe(1);
    expect(screened.letters).toBeGreaterThan(0);
  });

  it.each(["arcs", "orthogonal", "chamfered"] as const)("joins powered switches with %s and reaches each light by its leg alone", style => {
    const m = row(true);
    const shown = shownParts(m);
    const v = { ...view(m), props: { ...view(m).props, circuitGraphics: { style } } };
    const branches = deriveCircuitGraphics(m, v, shown, SCALE);
    expect(branches[0]?.joins).toEqual([["sw", "sw2"]]);
    expect(branches[0]?.homeRun?.memberId).toBe("sw");
    expect(branches.slice(1).map(g => g.joins)).toEqual([[["sw", "f1"], ["f1", "f2"]], [["sw2", "f3"]]]);
    const picked = circuitJoinsOnPaper(m, v, shown, SCALE, p => p);
    expect(picked.filter(j => j.linkId === "power").map(j => [j.a, j.b])).toEqual([["sw", "sw2"]]);
    expect(m.elements.power).toMatchObject({ members: expect.arrayContaining(["sw", "sw2", "f1", "f2", "f3"].map(elementId => expect.objectContaining({ elementId }))) });
  });

  it("keeps reused letters on their own branches, including multi-way controls", () => {
    const b = new Building();
    b.place("panel", "panel480", { panel_name: "H1" }, "H1", { x: -5000, y: 0 });
    for (const [id, typeId, x] of [
      ["s1", "builtin:switch-three-way@1", -2000],
      ["s2", "builtin:switch-three-way@1", 2000],
      ["s3", "builtin:switch-dimmer@1", 4000],
      ["lamp1", "builtin:downlight-6-led@1", -1200],
      ["lamp2", "builtin:downlight-6-led@1", 6000],
    ] as const) {
      const partType = builtinPartType(typeId)?.definition;
      if (!partType) throw new Error(typeId);
      b.ok({ type: "place_part", partId: id, typeId, ...(b.head.elements[typeId] ? {} : { partType }), levelId: "lvl-1", position: { x, y: 0 }, values: { switch_leg: "a" } });
    }
    for (const id of ["s1", "s3"]) b.ok({ type: "set_parameters", id, scope: "type", values: { voltage: 277 } });
    b.ok({ type: "create_service_link", linkId: "first", sourceId: "panel", positions: [1], members: ["s1", "s2", "lamp1"].map(elementId => ({ elementId })) });
    b.ok({ type: "create_service_link", linkId: "second", sourceId: "panel", positions: [3], members: ["s3", "lamp2"].map(elementId => ({ elementId })) });
    plan(b, {});
    const m = b.head;
    const diagram = lightingControlsDiagramGraph(m.elements, diagramHintsSchema.parse({}));
    expect(diagram.roots[0]?.children).toHaveLength(2);
    const schedule = evaluateFormSchedule(m, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    expect(schedule.grid.rows).toHaveLength(2);
    const shown = shownParts(m);
    const render = (showCircuits: boolean) => deriveCircuitGraphics(m, {
      ...view(m), props: { ...view(m).props, circuitGraphics: { showCircuits } },
    }, shown, SCALE);
    for (const power of [true, false]) {
      const legs = render(power).filter(g => g.kind === "switch_leg");
      expect(legs.map(g => g.joins)).toEqual([[["s1", "s2"], ["s1", "lamp1"]], [["s3", "lamp2"]]]);
      expect(legs.map(g => g.multiController)).toEqual([true, false]);
      expect(legs.flatMap(g => g.numbers.map(n => n.text))).toEqual(Array(5).fill("a"));
      expect(new Set(legs.map(g => g.key)).size).toBe(2);
    }
    expect(render(true).filter(g => g.kind === "circuit").flatMap(g => g.joins)).toEqual([["s1", "s2"]]);
    shown.delete("s3");
    expect(render(true).filter(g => g.kind === "switch_leg").flatMap(g => g.joins)).toEqual([["s1", "s2"], ["s1", "lamp1"]]);
    expect(render(true).find(g => g.linkId === "second")?.homeRun?.memberId).toBe("lamp2");
    // Cropping out the matching lamp and the other switch must not create
    // a control connection between the two remaining, unrelated branches.
    shown.delete("lamp1");
    for (const id of ["s1", "s2"]) {
      const control = shown.get(id);
      if (!control) throw new Error(id);
      shown.set(id, { ...control, values: { ...control.values, control_type: "0-10v" } });
    }
    expect(render(false).filter(g => g.kind === "switch_leg")).toEqual([]);
    const cropped = lightingControlsDiagramGraph({ ...m.elements, ...Object.fromEntries(shown) },
      diagramHintsSchema.parse({ excludeEquipmentIds: ["lamp1", "s3"] }));
    expect(cropped.roots[0]?.children).toHaveLength(2);
    expect(cropped.reads).toEqual(expect.arrayContaining(["lamp1", "s3"]));
    expect(cropped.reads).toEqual([...new Set(cropped.reads)].sort());
  });

  function keypadPlan(familyName = "Scene keypad", role = "", protocol = "low_voltage", separateFeed = false) {
    const base = row(true, separateFeed);
    const elements = { ...base.elements };
    const t = elements["builtin:switch-dimmer@1"];
    if (t?.kind !== "part_type") throw new Error("missing control type");
    elements[t.id] = { ...t, definition: { ...t.definition, familyName, hosting: "wall_face",
      typeValues: { ...t.definition.typeValues, device_role: role } } };
    for (const id of ["sw", "sw2", "f1", "f2", "f3"]) {
      const p = elements[id];
      if (p?.kind !== "part") throw new Error(id);
      const leg = id === "sw2" || id === "f3" ? "21b" : "21a";
      // The kit writes both leg and protocol to controllers AND loads. Both
      // per-type instance parameters and pack values must work on one branch.
      elements[id] = { ...p, mark: id, values: id === "sw2" || id === "f3"
        ? { "electrical.switch_leg": leg, "electrical.control_type": protocol }
        : { switch_leg: leg, control_type: protocol } };
    }
    return { ...base, elements };
  }

  it.each(["sw", "f1"])("uses only live %s types to draw switch legs", id => {
    const m = keypadPlan();
    const { missing, deleted, restored } = partTypeSnapshots(m, id);
    const legs = (model: ModelState) => deriveCircuitGraphics(model, view(model), shownParts(model), SCALE)
      .filter(g => g.kind === "switch_leg").flatMap(g => g.joins.flat());
    expect(legs(m)).toContain(id);
    expect(legs(deleted)).toEqual(legs(missing));
    expect(legs(deleted)).not.toContain(id);
    expect(legs(restored)).toEqual(legs(m));
  });

  it("requires matching, low-voltage signal declarations to operate loads on more than one circuit", () => {
    const model = keypadPlan("Scene keypad", "", "low_voltage", true);
    const zones = (lastSignal: string, lastProtocol: string, dedicatedController = false) => {
      const elements = { ...model.elements };
      // f2 has another supply. Its matching letter cannot authorize a shared leg.
      for (const id of ["sw", "f1", "f2"]) {
        const part = elements[id];
        if (part?.kind !== "part") throw Error(id);
        elements[id] = { ...part,
          values: { ...part.values, ...(dedicatedController && id === "f1" ? { "electrical.switch_leg": "other" } : {}),
            "electrical.control_type": id === "f2" ? lastProtocol : "low_voltage",
            "electrical.control_signal": id === "f2" ? lastSignal : "Studio occupancy" } };
      }
      return lightingZones(elements).filter(z => z.leg === "21a");
    };
    expect(zones("", "low_voltage")).toHaveLength(2);
    expect(zones("Hall occupancy", "low_voltage")).toHaveLength(2);
    expect(zones("Studio occupancy", "line_voltage")).toHaveLength(2);
    expect(zones("Hall occupancy", "low_voltage", true)).toHaveLength(2);
    expect(zones("", "low_voltage", true)).toHaveLength(2);
    expect(zones("Studio occupancy", "low_voltage", true)).toHaveLength(1);
    const together = zones("Studio occupancy", "low_voltage");
    expect(together).toHaveLength(1);
    expect(together[0]?.loads.map(load => load.id).sort()).toEqual(["f1", "f2"]);
  });

  it.each([["dali", "0-10v", "DALI"], ["0-10v", "dali", "0-10V Dimming"]])(
    "keeps a generic sensor from bridging %s and %s across two circuits", (first, second, label) => {
      const model = keypadPlan("Scene keypad", "", "low_voltage", true);
      for (const id of ["sw", "f1", "f2"]) {
        const part = model.elements[id];
        if (part?.kind !== "part") throw Error(id);
        model.elements[id] = { ...part, values: { ...part.values,
          "electrical.control_type": id === "sw" ? "low_voltage" : id === "f1" ? first : second,
          "electrical.control_signal": "Studio occupancy" } };
      }
      const split = lightingZones(model.elements).filter(z => z.leg === "21a");
      expect(split).toHaveLength(2);
      expect(split.find(z => z.controllers.length)?.loads.map(p => p.id)).toEqual(["f1"]);
      const other = model.elements.f2;
      if (other?.kind !== "part") throw Error("missing f2");
      const elements = { ...model.elements, f2: { ...other, values: { ...other.values, "electrical.control_type": first } } };
      expect(lightingZones(elements).filter(z => z.leg === "21a")).toHaveLength(1);
      const form = evaluateFormSchedule({ ...model, elements }, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
      expect(form.grid.rows.find(r => r[0] === "21A")?.[4]).toBe(label);
      const diagram = lightingControlsDiagramGraph(elements, diagramHintsSchema.parse({}));
      const zone = diagram.roots.flatMap(r => r.children).find(z => z.id === "zone:21a");
      expect(zone?.lines[1]?.text).toBe(first === "dali" ? "DALI" : "0-10V DIM");
    });

  it("keeps the printed zone header above the divider when a label wraps", () => {
    const model = keypadPlan();
    const elements = { ...model.elements };
    const leg = "north reception and support rooms floor two controls";
    for (const id of ["sw", "f1", "f2"]) {
      const part = elements[id];
      if (part?.kind !== "part") throw Error(id);
      elements[id] = { ...part, values: { ...part.values, "electrical.switch_leg": leg } };
    }
    const hints = diagramHintsSchema.parse({});
    const graph = lightingControlsDiagramGraph(elements, hints);
    const drawing = layoutLightingControlsDiagram({ elements, graph, hints, roots: graph.roots });
    const zone = drawing.items.filter(item => item.nodeId === `zone:${leg}`);
    const label = zone.find(item => item.shape === "text" && item.lines[0]?.text === `ZONE ${leg.toUpperCase()}`);
    const divider = zone.find(item => item.shape === "line" && item.points[0].y === item.points[1].y);
    if (label?.shape !== "text" || divider?.shape !== "line") throw Error("missing header");
    expect(label.at.y - oneLineTextHeight(label.lines, label.widthMm, ONE_LINE_TEXT_MM)).toBeGreaterThan(divider.points[0].y);
  });

  it.each(["shared", "dedicated", "unwired"] as const)("reflects each physical branch and separates controller power (%s)", mode => {
    const model = keypadPlan("Scene keypad", "", "low_voltage", true);
    const elements = { ...model.elements };
    for (const id of ["sw", "f1", "f2"]) {
      const part = elements[id];
      if (part?.kind !== "part") throw Error(id);
      elements[id] = { ...part,
        ...(mode === "unwired" && id === "f2" ? { served: {} } : {}),
        values: { ...part.values, ...(mode !== "shared" && id === "f1" ? { "electrical.switch_leg": "other" } : {}),
          "electrical.control_signal": "Studio occupancy" } };
    }
    if (mode === "unwired") delete elements.other;
    const hints = diagramHintsSchema.parse({});
    const graph = lightingControlsDiagramGraph(elements, hints);
    const drawing = layoutLightingControlsDiagram({ elements, graph, hints, roots: graph.roots });
    const lines = drawing.items.flatMap(item => item.nodeId === "zone:21a" && item.shape === "text" ? item.lines.map(line => line.text) : []);
    const taps = drawing.items.flatMap(item => item.nodeId === "zone:21a" && item.shape === "line" && item.points[1].y === drawing.entries!.panel!.y
      ? [item.points[0].x] : []);
    expect(new Set(taps).size).toBe(mode === "shared" ? 2 : mode === "dedicated" ? 1 : 0);
    const schedule = evaluateFormSchedule({ ...model, elements }, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    const row = schedule.grid.rows.find(r => r[0] === "21A");
    const feeds = mode === "shared" ? "H1-1, H1-3" : mode === "dedicated" ? "H1-3" : "";
    expect(lines).toContain(feeds || "CKT TBD");
    expect(row?.[5]).toBe(feeds || "—");
    if (mode !== "shared") {
      expect(lines).toContain("CTRL POWER: H1-1");
      expect(row?.[2]).toContain("Power: H1-1");
    }
  });

  it("draws solid power to wall keypads and separate low-voltage legs to each zone", () => {
    const m = keypadPlan();
    const shown = shownParts(m);
    const draw = (settings: CircuitGraphicsProps = {}) => deriveCircuitGraphics(m,
      { ...view(m), props: { ...view(m).props, circuitGraphics: { style: "chamfered", ...settings } } }, shown, SCALE);
    const [feed, ...legs] = draw();
    expect(feed?.joins).toEqual([["sw", "sw2"]]);
    expect(feed?.homeRun?.memberId).toBe("sw");
    expect(legs.map(g => g.joins)).toEqual([[["sw", "f1"], ["f1", "f2"]], [["sw2", "f3"]]]);
    for (const leg of legs) expect(leg).toMatchObject({ kind: "switch_leg", lowVoltage: true, dashed: true });
    expect(draw({ showSwitchedFixturePower: true })[0]?.joins).toHaveLength(4);
    shown.delete("sw");
    expect(new Set(draw()[0]?.joins.flat())).toEqual(new Set(["sw2", "f1", "f2"]));
  });

  it.each(["emergency_mode", "electrical.control_emergency_mode"])("keeps a constant-hot light with a zone letter off the switch leg (%s)", key => {
    const m = keypadPlan();
    const f = m.elements.f2;
    const peer = m.elements.f1;
    if (f?.kind !== "part" || peer?.kind !== "part") throw new Error("missing lights");
    m.elements.f2 = { ...f, values: { ...f.values, [key]: "unswitched" } };
    m.elements.f1 = { ...peer, values: { ...peer.values, [key]: "switched" } };
    const shown = shownParts(m);
    const [power, ...legs] = deriveCircuitGraphics(m, view(m), shown, SCALE);
    expect(power?.joins.flat()).toContain("f2");
    expect(legs.map(g => g.joins)).toEqual([[["sw", "f1"]], [["sw2", "f3"]]]);
    const picked = circuitJoinsOnPaper(m, view(m), shown, SCALE, p => p);
    expect(picked.filter(j => j.kind === "switch_leg").flatMap(j => [j.a, j.b])).not.toContain("f2");
    const form = evaluateFormSchedule(m, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    expect(form.grid.rows.map(r => [r[2], r[3], r[6]])).toEqual([
      ["sw", "f1", "Switched EM (UL 924)"], ["sw2", "f3", "Normal"], ["Unswitched", "f2", "Unswitched EM"],
    ]);
    const diagram = lightingControlsDiagramGraph(m.elements, diagramHintsSchema.parse({}));
    const zones = diagram.roots.flatMap(r => r.children);
    expect(zones.find(z => z.service === "emergency")?.lines).toContainEqual({ text: "LOAD: f2" });
    expect(zones.find(z => z.elementId === "sw")?.lines).toContainEqual({ text: "LOAD: f1" });
  });

  it("draws a solid emergency feed even when the fixture retains a wireless control protocol", () => {
    const m = keypadPlan();
    const part = m.elements.f2;
    if (part?.kind !== "part") throw new Error("missing fixture");
    m.elements.f2 = { ...part, values: { ...part.values, "electrical.control_emergency_mode": "unswitched", "electrical.control_type": "wireless" } };
    const hints = diagramHintsSchema.parse({});
    const graph = lightingControlsDiagramGraph(m.elements, hints);
    const drawing = layoutLightingControlsDiagram({ elements: m.elements, graph, hints, roots: graph.roots });
    const emergency = graph.roots.flatMap(root => root.children).find(zone => zone.service === "emergency");
    if (!emergency) throw new Error("missing emergency feed");
    const drops = drawing.items.flatMap(item => item.shape === "line" && item.nodeId === emergency.id ? [item] : []);
    expect(drops.length).toBeGreaterThan(0);
    expect(drops.some(drop => drop.dashed)).toBe(false);
    expect(drawing.items.some(item => item.shape === "line" && item.nodeId !== emergency.id && item.dashed)).toBe(true);
    expect(emergency.lines).toContainEqual({ text: "CONSTANT HOT" });
    const legend = drawing.items.flatMap(item => item.shape === "text" && item.nodeId === "legend" ? item.lines.map(line => line.text) : []).join(" ");
    expect(legend).toContain("CONSTANT HOT");
    expect(legend).toContain("LOW-VOLT CAT5 / 24V");
    expect(legend).not.toContain("RF WIRELESS LINK");
  });

  it("does not label a normal zone as constant hot when its controller is absent", () => {
    const m = keypadPlan();
    const hints = diagramHintsSchema.parse({ excludeEquipmentIds: ["sw", "sw2"] });
    const graph = lightingControlsDiagramGraph(m.elements, hints);
    const drawing = layoutLightingControlsDiagram({ elements: m.elements, graph, hints, roots: graph.roots });
    const text = drawing.items.flatMap(item => item.shape === "text" ? item.lines.map(line => line.text) : []);
    expect(text).toContain("NO CONTROLLER");
    expect(text.join(" ")).not.toMatch(/CONSTANT HOT|UNSWITCHED/);
    expect(graph.roots[0]?.children[0]?.lines).toContainEqual({ text: "CTRL: NONE ASSIGNED" });
  });

  it("keeps emergency feeds on their actual panels and leaves a missing feed open", () => {
    const b = new Building();
    for (const i of [1, 2, 3]) {
      b.place(`lamp${i}`, "light", { voltage: 120, load_va: 40 }, `E${i}`, { x: i * 2000, y: 2000 });
      if (i === 3) continue;
      b.place(`p${i}`, "panel208", { panel_name: `P${i}` }, `P${i}`, { x: i * 2000, y: 0 });
      b.ok({ type: "create_service_link", linkId: `feed${i}`, sourceId: `p${i}`, positions: [1], members: [{ elementId: `lamp${i}` }] });
    }
    const elements = { ...b.head.elements };
    for (const id of ["lamp1", "lamp2", "lamp3"]) {
      const light = elements[id];
      if (light?.kind !== "part") throw new Error(id);
      elements[id] = { ...light, values: { ...light.values, emergency_mode: "unswitched", control_type: "wireless" } };
    }
    const hints = diagramHintsSchema.parse({});
    const graph = lightingControlsDiagramGraph(elements, hints);
    const drawing = layoutLightingControlsDiagram({ elements, graph, hints, roots: graph.roots });
    for (const i of [1, 2]) {
      const panel = graph.roots.find(node => node.id === `p${i}`);
      expect(panel?.children.map(node => node.elementId)).toEqual([`lamp${i}`]);
    }
    const detached = graph.roots.find(node => node.elementId === "lamp3");
    if (!detached) throw new Error("Missing unconnected lamp");
    const items = drawing.items.filter(item => item.nodeId === detached.id);
    expect(items.flatMap(item => item.shape === "text" ? item.lines.map(line => line.text) : [])).toContain("SOURCE TBD");
    expect(drawing.items.some(item => item.shape === "line" && item.dashed)).toBe(false);
    const schedule = evaluateFormSchedule({ ...b.head, elements }, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    expect(schedule.grid.rows.map(row => row[4])).toEqual(["Constant Hot", "Constant Hot", "Constant Hot"]);
  });

  it("counts custom controls as controllers in both lighting forms and diagrams", () => {
    const m = keypadPlan("Programmable station", "lighting_control");
    const form = evaluateFormSchedule(m, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    expect(form.grid.rows.map(row => row.slice(2, 5))).toEqual([["sw", "f1, f2", "Low Voltage"], ["sw2", "f3", "Low Voltage"]]);
    const diagram = lightingControlsDiagramGraph(m.elements, diagramHintsSchema.parse({}));
    expect(diagram.roots.flatMap(r => r.children.map(z => z.elementId))).toEqual(["sw", "sw2"]);
    expect(deriveCircuitGraphics(m, view(m), shownParts(m), SCALE)[0]?.joins).toEqual([["sw", "sw2"]]);
  });

  it("uses the load protocol ahead of a controller description in the schedule and diagram", () => {
    const m = keypadPlan("Programmable station", "lighting_control", "Scene selector");
    for (const [id, protocol] of [["f1", "0-10v"], ["f3", "dali"]] as const) {
      const part = m.elements[id];
      if (part?.kind !== "part") throw new Error(id);
      m.elements[id] = { ...part, values: { ...part.values, "electrical.control_type": protocol } };
    }
    const form = evaluateFormSchedule(m, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    const diagram = lightingControlsDiagramGraph(m.elements, diagramHintsSchema.parse({}));
    expect({
      schedule: form.grid.rows.map(row => [row[4], row.at(-1)]),
      diagram: diagram.roots.flatMap(r => r.children.map(z => z.lines[1]?.text)),
    }).toEqual({
      schedule: [["0-10V Dimming", "Continuous dimming"], ["DALI", "Continuous dimming"]],
      diagram: ["0-10V DIM", "DALI"],
    });
  });

  it("keeps a custom protocol when it is the only value on the leg", () => {
    const m = keypadPlan("Programmable station", "lighting_control", "custom bus");
    const form = evaluateFormSchedule(m, { kind: "lighting_controls", template: builtinFormTemplate("lighting_controls") });
    expect(form.grid.rows[0]?.[4]).toBe("custom bus");
    const diagram = lightingControlsDiagramGraph(m.elements, diagramHintsSchema.parse({}));
    expect(diagram.roots[0]?.children[0]?.lines[1]?.text).toBe("CUSTOM BUS");
  });

  it("does not promote a controlled receptacle, keypad without a protocol or access device", () => {
    for (const m of [keypadPlan("Controlled receptacle"), keypadPlan("Keypad", "", ""), keypadPlan("Keypad", "access_control")]) {
      const feed = deriveCircuitGraphics(m, view(m), shownParts(m), SCALE);
      expect(feed).toHaveLength(1);
      expect(feed[0]?.joins).toHaveLength(4);
    }
  });

  it("preserves other loads, power-only views, number tags and a manually pinned home run", () => {
    const m = row(true);
    const shown = shownParts(m);
    const v = view(m);
    const branch = (circuitGraphics: CircuitGraphicsProps) => deriveCircuitGraphics(m, { ...v, props: { ...v.props, circuitGraphics } }, shown, SCALE)[0]!;
    expect(branch({ showSwitchedFixturePower: true }).joins).toHaveLength(4);
    expect(branch({ switchLegs: false }).joins).toHaveLength(4);
    expect(branch({ style: "numbers" }).numbers).toHaveLength(5);
    const pinned = branch({ hints: { power: { homeRun: { memberId: "f2", tipOffset: { x: 0, y: 900 } } } } });
    expect(pinned.homeRun).toMatchObject({ memberId: "f2", tip: { x: 2000, y: 900 } });
    expect(pinned.joins).toEqual([["sw", "sw2"]]);
    shown.delete("sw");
    expect(new Set(branch({}).joins.flat())).toEqual(new Set(["f1", "f2", "sw2"]));
    expect(branch({}).homeRun?.memberId).toBe("sw2");
    const f3 = shown.get("f3")!;
    shown.set("f3", { ...f3, values: { ...f3.values, emergency_mode: "unswitched" } });
    expect(branch({}).joins.flat()).toContain("f3");
  });

  it("shows home runs independently of both power lines and circuit numbers", () => {
    const m = row(true);
    const v = view(m);
    const graphics = (settings: CircuitGraphicsProps) => deriveCircuitGraphics(m, {
      ...v, props: { ...v.props, circuitGraphics: { showCircuits: false, ...settings } },
    }, shownParts(m), SCALE);
    for (const style of ["arcs", "numbers"] as const) {
      const [branch, ...legs] = graphics({ style, homeRuns: true });
      expect(branch).toMatchObject({ kind: "circuit", joins: [], paths: [], numbers: [], homeRun: { label: "H1-1" } });
      expect(legs.map(g => g.kind)).toEqual(["switch_leg", "switch_leg"]);
      expect(graphics({ style, homeRuns: false }).map(g => g.kind)).toEqual(["switch_leg", "switch_leg"]);
      expect(graphics({ style }).map(g => g.kind)).toEqual(["switch_leg", "switch_leg"]);
    }
    expect(graphics({ style: "off", homeRuns: true })).toEqual([]);
  });

  it("keeps switch legs when the supply circuit and its numbers are hidden", () => {
    const m = row(true);
    const v = { ...view(m), props: { ...view(m).props, hiddenElementIds: ["power"], circuitGraphics: { style: "numbers" as const } } };
    expect(deriveCircuitGraphics(m, v, shownParts(m), SCALE).map(g => g.kind)).toEqual(["switch_leg", "switch_leg"]);
  });

  it("requires a boolean and compatible peers before writing the switched fixture option", () => {
    const b = lRoom();
    plan(b, {});
    const circuitGraphics = { showSwitchedFixturePower: true };
    expect(circuitGraphicsSchema.safeParse({ showSwitchedFixturePower: "true" }).success).toBe(false);
    const edit = { type: "set_view_properties", viewId: "v-e1", props: { circuitGraphics } } as const;
    expect(withUpgradePolicy(() => false, () => b.refused(edit))).toMatch(/older/);
    withUpgradePolicy(() => true, () => b.ok(edit));
    expect(view(b.head).props?.circuitGraphics).toEqual(circuitGraphics);
  });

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

  it("picks a label saved by leg letter on a single controller", () => {
    const m = row();
    const v = view(m);
    const hints = { "switch:a": { memberLabelOffsets: { f1: { x: 280, y: 75 } } } };
    const edited = { ...v, props: { ...v.props, circuitGraphics: { hints } } };
    const labels = circuitSwitchLegLabelsOnPaper(m, edited, shownParts(m), SCALE, p => p);
    expect(labels.find(l => l.memberId === "f1")).toMatchObject({ custom: true, hintKey: "switch:a", atPaper: { x: 280, y: 75 } });
  });

  it("keeps a letter-based label editable beside a controller's saved wire route", () => {
    const m = row();
    const v = view(m);
    const bend = { x: 1000, y: 350 };
    const offset = { x: 280, y: 75 };
    const hints = {
      "switch:sw": { waypoints: { "f1|f2": [bend] }, memberLabelOffsets: { f2: { x: 120, y: 50 } } },
      "switch:a": { memberLabelOffsets: { f1: offset, f2: offset } },
    };
    const edited = { ...v, props: { ...v.props, circuitGraphics: { hints } } };
    const shown = shownParts(m);
    const joins = circuitJoinsOnPaper(m, edited, shown, SCALE, p => p);
    expect(joins.find(j => j.waypointsModel.length)).toMatchObject({ linkId: "switch:sw", waypointsModel: [bend] });
    const labels = circuitSwitchLegLabelsOnPaper(m, edited, shown, SCALE, p => p);
    expect(labels.find(l => l.memberId === "f1")).toMatchObject({ custom: true, hintKey: "switch:a", atPaper: offset });
    expect(labels.find(l => l.memberId === "f2")).toMatchObject({ custom: true, hintKey: "switch:sw", atPaper: { x: 2120, y: 50 } });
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

describe("lighting controls on a shared leg", () => {
  function lightingPlan(withBranch = false) {
    const b = new Building();
    const sensor = builtinPartType("builtin:occupancy-sensor-ceiling@1")!.definition;
    const lamp = builtinPartType("builtin:downlight-6-led@1")!.definition;
    const dimmer = builtinPartType("builtin:switch-dimmer@1")!.definition;
    // The first controller by ID is in the middle. Two loads sit near opposite ends.
    for (const [id, x] of [["z", 0], ["a", 4000], ["b", 8000]] as const) {
      const control = id === "a" && withBranch ? { typeId: "dimmer", partType: dimmer } : { typeId: "sensor", ...(id === "z" ? { partType: sensor } : {}) };
      b.ok({ type: "place_part", partId: id, ...control, levelId: "lvl-1", position: { x, y: 0 }, values: { switch_leg: "g2" } });
    }
    const fixtures: [string, number, number][] = [["left", 0, 1200], ["right", 8000, 1200]];
    if (withBranch) fixtures.push(["middle", 4000, 1200], ["l2", 0, 3400], ["m2", 4000, 3400], ["r2", 8000, 3400]);
    for (const [id, x, y] of fixtures) {
      b.ok({ type: "place_part", partId: id, typeId: "lamp", ...(id === "left" ? { partType: {
        ...lamp, symbol: [...lamp.symbol, { kind: "text", at: [1.5, 0], anchor: "start", text: "L.2", heightMm: 2, units: "paper" }],
      } } : {}), levelId: "lvl-1", position: { x, y }, values: { "electrical.switch_leg": "g2" } });
    }
    if (withBranch) {
      b.place("panel", "panel480", { panel_name: "H1" }, "H1", { x: -5000, y: 1200 });
      b.ok({ type: "create_service_link", linkId: "power", sourceId: "panel", positions: [1], members: fixtures.map(([elementId]) => ({ elementId })) });
    }
    plan(b, {});
    return b.head;
  }

  it("chains travelers by location and starts each load cluster at its nearest controller", () => {
    const m = lightingPlan();
    const v = view(m);
    for (const style of ["arcs", "orthogonal", "chamfered"] as const) {
      const [leg] = deriveCircuitGraphics(m, { ...v, props: { ...v.props, circuitGraphics: { style } } }, shownParts(m), SCALE);
      expect(leg?.joins).toEqual([["z", "a"], ["a", "b"], ["z", "left"], ["b", "right"]]);
    }
  });

  it("joins equally distant lights in ID order", () => {
    const m = lightingPlan();
    const v = view(m);
    const shown = shownParts(m);
    shown.delete("z");
    shown.delete("b");
    // Both lights are the same distance from the one sensor left.
    const [leg] = deriveCircuitGraphics(m, { ...v, props: { ...v.props, circuitGraphics: { style: "arcs" } } }, shown, SCALE);
    expect(leg?.joins).toEqual([["a", "left"], ["a", "right"]]);
  });

  it("keeps the chamfered control branches clear of the solid supply to the same six fixtures", () => {
    const m = lightingPlan(true);
    const v = view(m);
    const graphics = deriveCircuitGraphics(m, { ...v, props: { ...v.props, circuitGraphics: { style: "chamfered", homeRuns: false } } }, shownParts(m), SCALE);
    expect(graphics.map(g => g.kind)).toEqual(["circuit", "switch_leg"]);
    expect(graphics[1]?.joins).toHaveLength(8);
    expect(stacked(graphics)).toEqual([]);
    expect(graphics[1]?.joins).toEqual(expect.arrayContaining([["z", "left"], ["b", "right"], ["a", "middle"]]));
  });

  it("keeps an edited span between loads and an explicit label offset", () => {
    const m = lightingPlan();
    const v = view(m);
    const bend = { x: 4000, y: 2500 };
    const offset = { x: -500, y: 400 };
    const hints = { "switch:g2": { bends: { "left|right": bend }, flipArc: { "b|z": true }, memberLabelOffsets: { left: offset } } };
    const edited = { ...v, props: { ...v.props, circuitGraphics: { hints } } };
    const joins = circuitJoinsOnPaper(m, edited, shownParts(m), SCALE, p => p);
    expect(joins.find(j => j.waypointsModel.length)?.waypointsModel).toEqual([bend]);
    expect(joins.find(j => j.flipped)).toMatchObject({ a: "b", b: "z" });
    expect(joins).toHaveLength(4);
    const labels = circuitSwitchLegLabelsOnPaper(m, edited, shownParts(m), SCALE, p => p);
    expect(labels.find(l => l.memberId === "left")).toMatchObject({ custom: true, atPaper: { x: -500, y: 1600 } });
  });

  it("keeps a single controller's edited path and label when more controls become visible", () => {
    const m = lightingPlan();
    const v = view(m);
    const bend = { x: 4200, y: 2600 };
    const memberLabelOffsets = { left: { x: 200, y: -400 } };
    const hints = { "switch:z": { waypoints: { "left|right": [bend] }, memberLabelOffsets } };
    const edited = { ...v, props: { ...v.props, circuitGraphics: { hints } } };
    const single = shownParts(m);
    single.delete("a");
    single.delete("b");
    for (const shown of [single, shownParts(m)]) {
      const joins = circuitJoinsOnPaper(m, edited, shown, SCALE, p => p);
      const pinned = joins.filter(j => j.waypointsModel.length);
      expect(pinned).toHaveLength(1);
      expect(pinned[0]).toMatchObject({ linkId: "switch:z", waypointsModel: [bend] });
      const labels = circuitSwitchLegLabelsOnPaper(m, edited, shown, SCALE, p => p);
      expect(labels.find(l => l.memberId === "left")).toMatchObject({ hintKey: "switch:z", custom: true, atPaper: { x: 200, y: 800 } });
    }
  });

  it("prefers shared edits and never guesses between competing controller hints", () => {
    const m = lightingPlan();
    const v = view(m);
    const single = { bends: { "left|right": { x: 4000, y: 2100 } } };
    const group = { bends: { "left|right": { x: 4000, y: 3300 } } };
    const pinned = (hints: CircuitGraphicsProps["hints"]) => {
      const edited = { ...v, props: { ...v.props, circuitGraphics: { hints } } };
      return circuitJoinsOnPaper(m, edited, shownParts(m), SCALE, p => p).filter(j => j.waypointsModel.length);
    };
    expect(pinned({ "switch:z": single, "switch:g2": group })[0]).toMatchObject({ linkId: "switch:g2", waypointsModel: [group.bends["left|right"]] });
    expect(pinned({ "switch:z": single, "switch:b": group })).toEqual([]);
    expect(pinned({ "switch:other": single })).toEqual([]);
  });

  it("keeps an edited load span when only one controller remains visible", () => {
    const m = lightingPlan();
    const v = view(m);
    const bend = { x: 4000, y: 2500 };
    const hints = { "switch:g2": { bends: { "left|right": bend } } };
    const edited = { ...v, props: { ...v.props, circuitGraphics: { hints } } };
    const shown = shownParts(m);
    shown.delete("z");
    shown.delete("b");
    // The middle sensor is closer to both lights than they are to each other.
    const joins = circuitJoinsOnPaper(m, edited, shown, SCALE, p => p);
    expect(joins).toHaveLength(2);
    expect(joins.find(j => j.waypointsModel.length)).toMatchObject({ linkId: "switch:g2", waypointsModel: [bend] });
  });

  it("keeps automatic switch letters clear of later pinned letters in print and picking", () => {
    const m = lightingPlan();
    const shown = shownParts(m);
    const v = view(m);
    for (const turn of [0, 30]) {
      const turned: ViewElement = { ...v, props: { ...v.props, orientation: "working_angle", workingAngleDeg: turn } };
      const toPaper = (p: Vec2) => {
        const { x, y } = rotatePlanVector(p, -turn);
        return { x: x / SCALE, y: -y / SCALE };
      };
      const before = circuitSwitchLegLabelsOnPaper(m, turned, shown, SCALE, p => p);
      const target = before.find(l => l.memberId === "z")!.atPaper;
      const lamp = before.find(l => l.memberId === "left")!.memberAnchorModel;
      const hints = { "switch:g2": { memberLabelOffsets: { left: { x: target.x - lamp.x, y: target.y - lamp.y } } } };
      const edited = { ...turned, props: { ...turned.props, circuitGraphics: { hints } } };
      const labels = circuitSwitchLegLabelsOnPaper(m, edited, shown, SCALE, toPaper);
      const pinned = labels.find(l => l.memberId === "left")!;
      const auto = labels.find(l => l.memberId === "z")!;
      expect(pinned.custom).toBe(true);
      expect(pinned.atPaper.x).toBeCloseTo(toPaper(target).x);
      expect(pinned.atPaper.y).toBeCloseTo(toPaper(target).y);
      expect(auto.custom).toBe(false);
      const prims: Primitive[] = [];
      drawCircuitGraphics({ toPaper, scale: SCALE, window: { min: { x: -50, y: -100 }, max: { x: 230, y: 200 } }, prims }, m, edited, shown);
      const letters = prims.filter(p => p.kind === "text" && p.text === "g2");
      expect(letters).toHaveLength(5);
      for (const l of labels) expect(letters).toContainEqual(expect.objectContaining({ at: l.atPaper }));
      const first = letters[0]!;
      if (first.kind !== "text") throw new Error("missing letter");
      const dx = Math.abs(pinned.atPaper.x - auto.atPaper.x);
      const dy = Math.abs(pinned.atPaper.y - auto.atPaper.y);
      expect(dx >= first.size * 1.2 || dy >= first.size * 1.25).toBe(true);

      // At 1.4 cap heights the anchors are distinct but the printed G2 still overlaps.
      const delta = rotatePlanVector({ x: 1.4 * first.size * SCALE, y: 0 }, turn);
      const near = { x: target.x + delta.x - lamp.x, y: target.y + delta.y - lamp.y };
      const closeHints = { "switch:g2": { memberLabelOffsets: { left: near } } };
      const close = { ...turned, props: { ...turned.props, circuitGraphics: { hints: closeHints } } };
      const spaced = circuitSwitchLegLabelsOnPaper(m, close, shown, SCALE, toPaper);
      const a = spaced.find(l => l.memberId === "left")!.atPaper;
      const b = spaced.find(l => l.memberId === "z")!.atPaper;
      expect(a.x).toBeCloseTo(toPaper(target).x + 1.4 * first.size);
      expect(a.y).toBeCloseTo(toPaper(target).y);
      expect(Math.abs(a.x - b.x) >= 1.7 * first.size || Math.abs(a.y - b.y) >= 1.25 * first.size).toBe(true);
    }
  });

  it("prints and picks the letter clear of embedded fixture and sensor text at both scales", () => {
    const m = lightingPlan();
    const shown = shownParts(m);
    for (const scale of [48, 96]) {
      const toPaper = ({ x, y }: Vec2) => ({ x: x / scale, y: -y / scale });
      const labels = circuitSwitchLegLabelsOnPaper(m, view(m), shown, scale, toPaper);
      const prims: Primitive[] = [];
      drawCircuitGraphics({ toPaper, scale, window: { min: { x: -50, y: -100 }, max: { x: 230, y: 100 } }, prims }, m, view(m), shown);
      expect(labels).toHaveLength(5);
      // The three-character fixture mark starts 1.5 paper mm to the right of center.
      expect(labels.find(l => l.memberId === "left")!.atPaper.x).toBeGreaterThan(4.5);
      for (const label of labels) {
        const boxes: PartLabelBox[] = [];
        drawPartSymbol(m, shown.get(label.memberId)!, () => {}, () => {}, null, "medium", { scale, takenBoxes: boxes, showMark: false });
        const words = boxes.find(box => box.words)!;
        expect(label.atPaper.x).toBeGreaterThanOrEqual(words.max.x / scale);
        expect(prims).toContainEqual(expect.objectContaining({ kind: "text", text: "g2", at: label.atPaper }));
      }
    }
  });
});

describe("explicit feeder paths", () => {
  function distribution() {
    const b = new Building();
    b.place("mdp", "switchboard", { panel_name: "MDP" }, "MDP", { x: 0, y: 0 });
    b.place("h1", "panel480", { panel_name: "H1" }, "H1", { x: 4000, y: 3000 });
    b.ok({ type: "create_service_link", linkId: "f", sourceId: "mdp", positions: [1, 3, 5], members: [{ elementId: "h1" }], electrical: { ratingA: 225 } });
    plan(b, { style: "orthogonal", homeRuns: true });
    return b.head;
  }

  const pins = [{ x: 4000, y: 1500 }, { x: 0, y: 1500 }];
  const hints = { f: { waypoints: { "h1|mdp": pins } } };
  const paper = ({ x, y }: Vec2) => ({ x: x / SCALE, y: y / SCALE });

  it("prints and picks the same pinned source-to-load path without a home run", () => {
    const m = distribution();
    const shown = shownParts(m);
    const v = { ...view(m), props: { ...view(m).props, circuitGraphics: { style: "orthogonal" as const, hints } } };
    const gs = deriveCircuitGraphics(m, v, shown, SCALE);
    expect(gs).toHaveLength(1);
    expect(gs[0]).toMatchObject({ key: "f", joins: [["mdp", "h1"]], homeRun: null, numbers: [] });
    const [join] = circuitJoinsOnPaper(m, v, shown, SCALE, paper);
    expect(join?.waypointsModel).toEqual([...pins].reverse());
    expect(join?.points).toEqual(layoutCircuitGraphics(gs, paper)[0]!.lines[0]);
    expect(join?.points).toEqual(expect.arrayContaining(pins.map(paper)));
    const hidden = { ...v, props: { ...v.props, hiddenElementIds: ["f"] } };
    expect(circuitJoinsOnPaper(m, hidden, shown, SCALE, paper)).toEqual([]);
    for (const id of ["mdp", "h1"]) {
      const visible = new Map(shown);
      visible.delete(id);
      expect(deriveCircuitGraphics(m, v, visible, SCALE)).toEqual([]);
    }
  });

  it("leaves unrequested, reset, unrelated and disabled feeders off the plan", () => {
    const m = distribution();
    const settings: CircuitGraphicsProps[] = [
      { style: "arcs" },
      { style: "orthogonal", hints: { f: { waypoints: { "h1|mdp": [] } } } },
      { style: "chamfered", hints: { f: { waypoints: { "h1|other": pins } } } },
      { style: "orthogonal", showCircuits: false, homeRuns: true, hints },
      { style: "numbers", hints },
      { style: "off", hints },
    ];
    for (const circuitGraphics of settings) {
      const v = { ...view(m), props: { ...view(m).props, circuitGraphics } };
      expect(deriveCircuitGraphics(m, v, shownParts(m), SCALE)).toEqual([]);
    }
  });
});

it("keeps home runs on different panels separate when group names contain colons", () => withUpgradePolicy(() => true, () => {
  const b = new Building();
  b.place("panel", "panel208", { panel_name: "P1" }, "P1", { x: -4000, y: 0 });
  b.place("panel:east", "panel208", { panel_name: "P2" }, "P2", { x: 4000, y: 0 });
  for (const [sourceId, position, x] of [["panel", 1, -2000], ["panel", 3, -1000], ["panel:east", 5, 2000]] as const) {
    const id = `r${position}`;
    b.place(id, "receptacle", { voltage: 120, load_va: 180 }, id, { x, y: 0 });
    b.ok({ type: "create_service_link", linkId: `c${position}`, sourceId, positions: [position], members: [{ elementId: id }] });
  }
  plan(b, { style: "arcs", hints: { c1: { mwbcGroup: "east:lights" }, c3: { mwbcGroup: "east:lights" }, c5: { mwbcGroup: "lights" } } });
  const runs = deriveCircuitGraphics(b.head, view(b.head), shownParts(b.head), SCALE);
  expect(runs.find(g => g.linkId === "c1")?.homeRun).toMatchObject({ label: "P1-1,3", arrows: 2, mwbcHots: 2 });
  expect(runs.find(g => g.linkId === "c3")?.homeRun).toBeNull();
  expect(runs.find(g => g.linkId === "c5")?.homeRun?.label).toBe("P2-5");
}));
