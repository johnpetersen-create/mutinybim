/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, clipSegment, partPlanOutline, type PartInstance, type Vec2 } from "@permitzip/bim-kernel";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { circuitJoinsOnPaper, deriveCircuitGraphics, layoutCircuitGraphics, type CircuitGraphicsProps } from "../src/annotation/circuit-graphics";

function plan(secondSwitchX = 3000) {
  const b = new Building();
  b.place("panel", "panel480", { panel_name: "H1" }, "H1", { x: -5000, y: 0 });
  for (const [id, typeId, x, leg] of [
    ["a", "builtin:switch-dimmer@1", -3000, "a"],
    ["b", "builtin:switch-dimmer@1", secondSwitchX, "b"],
    ["f1", "builtin:downlight-6-led@1", -1500, "a"],
    ["f2", "builtin:downlight-6-led@1", 1500, "b"],
  ] as const) {
    const partType = builtinPartType(typeId)?.definition;
    if (!partType) throw new Error(typeId);
    b.ok({ type: "place_part", partId: id, typeId, ...(b.head.elements[typeId] ? {} : { partType }), levelId: "lvl-1", position: { x, y: 0 }, values: { switch_leg: leg } });
  }
  b.ok({ type: "set_parameters", id: "a", scope: "type", values: { voltage: 277 } });
  b.ok({ type: "create_service_link", linkId: "power", sourceId: "panel", positions: [1], members: ["a", "f1", "b", "f2"].map(elementId => ({ elementId })) });
  // A 600 x 300 fixture on neither leg sits between the switches.
  b.place("other", "light", { voltage: 277, load_va: 40 }, "L", { x: 0, y: 0 });
  b.ok({ type: "create_view", viewId: "v", name: "Controls", viewType: "ceiling_plan", props: { level: "Level 1", discipline: "electrical", scale: 24 } });
  return b.head;
}

function render(settings: CircuitGraphicsProps, hidden = false) {
  const m = plan(), v = m.elements.v;
  if (v?.kind !== "view") throw Error("missing view");
  const view = { ...v, props: { ...v.props, circuitGraphics: { homeRuns: false, ...settings } } };
  const shown = new Map<string, PartInstance>(Object.values(m.elements).flatMap(p => p.kind === "part" ? [[p.id, p] as const] : []));
  const boxes = ["other", "f1", "f2"].map(id => {
    const fixture = shown.get(id);
    if (!fixture) throw Error("missing fixture");
    const box = partPlanOutline(m, fixture, { scale: 24 }).bounds;
    if (!box) throw Error("missing fixture symbol");
    return box;
  });
  if (hidden) shown.delete("other");
  const graphics = deriveCircuitGraphics(m, view, shown, 24);
  const power = graphics[0], path = power?.paths[0];
  if (!power || !path) throw Error("missing switch feed");
  const paper = (p: Vec2) => ({ x: p.x / 24, y: -p.y / 24 });
  const pick = circuitJoinsOnPaper(m, view, shown, 24, paper).find(j => j.linkId === "power");
  const printed = layoutCircuitGraphics([power], paper)[0]?.lines;
  const hits = boxes.map(box => path.some((p, i) => {
    const prev = path[i - 1];
    return prev && clipSegment(prev, p, box.min, box.max) !== null;
  }));
  return { power, graphics, hits, pick, printed, path };
}

it.each(["chamfered", "orthogonal"] as const)("keeps %s switch feeds clear of visible lights in editing and print", style => {
  const { power, graphics, hits, pick, printed, path } = render({ style });
  expect(power.joins).toEqual([["a", "b"]]);
  expect(graphics.slice(1).map(g => g.joins)).toEqual([[["a", "f1"]], [["b", "f2"]]]);
  expect(hits).toEqual([false, false, false]);
  expect(Math.max(...path.map(p => Math.abs(p.y)))).toBeGreaterThan(150);
  expect(printed).toEqual([pick?.points]);
});

it("respects explicit waypoints and ignores hidden symbols", () => {
  const pinned = render({ style: "orthogonal", hints: { power: { waypoints: { "a|b": [{ x: 0, y: 0 }] } } } });
  expect(pinned.hits[0]).toBe(true);
  const hidden = render({ style: "orthogonal" }, true);
  expect(hidden.hits[0]).toBe(true);
  expect(hidden.hits.slice(1)).toEqual([false, false]);
});

it.each(["orthogonal", "chamfered"] as const)("chooses the clear %s elbow before crossing another circuit", style => {
  const b = new Building();
  b.place("panel", "panel208", {}, "P", { x: -4500, y: 0 });
  for (const [id, x, y] of [["a", 0, -1000], ["b", 0, 1000], ["c", -3000, 0], ["d", 3000, 2500]] as const) {
    b.place(id, "receptacle", {}, id, { x, y });
  }
  b.ok({ type: "create_service_link", linkId: "first", sourceId: "panel", positions: [1], members: [{ elementId: "a" }, { elementId: "b" }] });
  b.ok({ type: "create_service_link", linkId: "second", sourceId: "panel", positions: [3], members: [{ elementId: "c" }, { elementId: "d" }] });
  b.ok({ type: "create_view", viewId: "v", name: "Test", viewType: "floor_plan", props: { level: "Level 1", discipline: "electrical", circuitGraphics: { style, homeRuns: false } } });
  const m = b.head, view = m.elements.v;
  if (view?.kind !== "view") throw Error("missing view");
  const shown = new Map<string, PartInstance>(Object.values(m.elements).flatMap(p => p.kind === "part" ? [[p.id, p] as const] : []));
  const path = deriveCircuitGraphics(m, view, shown, 48).find(g => g.key === "second")?.paths[0];
  if (!path) throw Error("missing second circuit");
  expect(path.some((p, i) => {
    const prev = path[i - 1];
    return prev && clipSegment(prev, p, { x: -1, y: -850 }, { x: 1, y: 850 });
  })).toBe(false);
});

it.each(["orthogonal", "chamfered"] as const)("picks the printed %s switch leg around a rotated fine-detail fixture with power hidden", style => {
  const original = plan(), v = original.elements.v, light = original.elements.other;
  if (v?.kind !== "view" || light?.kind !== "part") throw Error("missing test plan");
  const type = original.elements[light.typeId];
  if (type?.kind !== "part_type") throw Error("missing light type");
  const fixture = { ...light, position: { x: -2250, y: 0 }, rotationDeg: 30 };
  const m: typeof original = { ...original, elements: { ...original.elements, other: fixture,
    [light.typeId]: { ...type, definition: { ...type.definition, symbol: [
      { kind: "rect", center: [0, 0], size: [60, 60], detailLevels: ["medium"] },
      { kind: "rect", center: [0, 0], size: [480, 540], detailLevels: ["fine"] },
    ] } },
  } };
  const view = { ...v, props: { ...v.props, detailLevel: "fine" as const, circuitGraphics: {
    style, showCircuits: false, homeRuns: false, switchLegs: true,
  } } };
  const shown = new Map<string, PartInstance>(Object.values(m.elements).flatMap(p => p.kind === "part" ? [[p.id, p] as const] : []));
  const box = partPlanOutline(m, fixture, { scale: 24, detail: "fine" }).bounds;
  const leg = deriveCircuitGraphics(m, view, shown, 24, "fine").find(g => g.kind === "switch_leg" && g.joins.some(([a, b]) => a === "a" && b === "f1"));
  const path = leg?.paths[0];
  if (!box || !leg || !path) throw Error("missing fine-detail obstacle or switch leg");
  expect(path.some((p, i) => {
    const prev = path[i - 1];
    return prev && clipSegment(prev, p, box.min, box.max) !== null;
  })).toBe(false);
  const paper = (p: Vec2) => ({ x: p.x / 24, y: -p.y / 24 });
  const pick = circuitJoinsOnPaper(m, view, shown, 24, paper).find(j => j.kind === "switch_leg" && j.a === "a" && j.b === "f1");
  expect(pick?.points).toEqual(layoutCircuitGraphics([leg], paper)[0]?.lines[0]);
});

it.each(["orthogonal", "chamfered"] as const)("routes a %s control leg past a dimmer on another leg", style => {
  const m = plan(-2250), v = m.elements.v, dimmer = m.elements.b;
  if (v?.kind !== "view" || dimmer?.kind !== "part") throw Error("missing test plan");
  const view = { ...v, props: { ...v.props, circuitGraphics: {
    style, showCircuits: false, homeRuns: false, switchLegs: true,
  } } };
  const shown = new Map<string, PartInstance>(Object.values(m.elements).flatMap(p => p.kind === "part" ? [[p.id, p] as const] : []));
  const box = partPlanOutline(m, dimmer, { scale: 24 }).bounds;
  if (!box) throw Error("missing dimmer symbol");
  const hits = (path: readonly Vec2[]) => path.some((p, i) => {
    const prev = path[i - 1];
    return prev && clipSegment(prev, p, box.min, box.max) !== null;
  });
  const leg = deriveCircuitGraphics(m, view, shown, 24).find(g => g.joins.some(([a, b]) => a === "a" && b === "f1"));
  if (!leg?.paths[0]) throw Error("missing control leg");
  expect(leg.joins).toEqual([["a", "f1"]]);
  expect(hits(leg.paths[0])).toBe(false);
  const paper = (p: Vec2) => ({ x: p.x / 24, y: -p.y / 24 });
  const pick = circuitJoinsOnPaper(m, view, shown, 24, paper).find(j => j.a === "a" && j.b === "f1");
  expect(pick?.points).toEqual(layoutCircuitGraphics([leg], paper)[0]?.lines[0]);

  shown.delete("b");
  const direct = deriveCircuitGraphics(m, view, shown, 24).find(g => g.key === leg.key)?.paths[0];
  if (!direct) throw Error("missing direct leg");
  expect(hits(direct)).toBe(true);
});
