/** @jest-environment node */
import { VIEW_LINK_CORNER_RADIUS_FEATURE, builtinPartType, withUpgradePolicy, type Vec2 } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import {
  circuitGraphicsSchema, circuitJoinNear, circuitJoinsOnPaper, deriveCircuitGraphics,
  layoutCircuitGraphics, previewWireCurve, withCircuitChamferRadius, withCircuitWaypoints, type CircuitGraphicsProps,
} from "../src/annotation/circuit-graphics";

// The 600 × 300 mm fixture symbols leave an L from (-leg, 0) through (0, 0) to (0, 1000).
function plan(leg = 150, third = false) {
  const b = new Building();
  b.place("p", "panel208", {}, "P", { x: -5000, y: 0 });
  b.place("a", "receptacle", {}, "A", { x: -leg - 300, y: 0 });
  b.place("b", "receptacle", {}, "B", { x: 0, y: 1150 });
  if (third) b.place("d", "receptacle", {}, "D", { x: 2000, y: 2600 });
  const members = (third ? ["a", "b", "d"] : ["a", "b"]).map(elementId => ({ elementId }));
  b.ok({ type: "create_service_link", linkId: "c", sourceId: "p", positions: [1], members });
  b.ok({ type: "create_view", viewId: "v", name: "Power", viewType: "floor_plan", props: { level: "Level 1", discipline: "electrical", scale: 60 } });
  return b;
}

function graphics(b: Building, settings: CircuitGraphicsProps, scale = 60) {
  const m = b.head;
  const v = m.elements.v;
  if (v?.kind !== "view") throw new Error("Missing plan");
  const view = { ...v, props: { ...v.props, circuitGraphics: { homeRuns: false, ...settings } } };
  const shown = new Map(Object.values(m.elements).flatMap(p => p.kind === "part" ? [[p.id, p] as const] : []));
  const paper = ({ x, y }: Vec2) => ({ x: x / scale, y: -y / scale });
  const paths = deriveCircuitGraphics(m, view, shown, scale);
  const joins = circuitJoinsOnPaper(m, view, shown, scale, paper);
  return { view, path: paths[0]!.paths[0]!, joins, lines: layoutCircuitGraphics(paths, paper)[0]!.lines };
}

const rounded = { style: "chamfered", chamferRadiusMm: 1.5 } as const;

it.each([[150, 67.5], [320, 144], [600, 220], [800, 220]])("uses the whole available terminal leg (%i mm) only on request", (leg, automatic) => {
  const b = plan(leg);
  expect(graphics(b, { style: "chamfered" }).path[1]!.x).toBeCloseTo(-automatic);
  const { path } = graphics(b, rounded);
  expect(path[0]).toEqual({ x: -leg, y: 0 });
  expect(path.at(-1)).toEqual({ x: 0, y: 1000 });
  expect(path[1]!.x).toBeCloseTo(-90);
  for (const p of path.slice(1, -1)) expect(Math.hypot(p.x + 90, p.y - 90)).toBeCloseTo(90);
  expect(graphics(b, { ...rounded, style: "orthogonal" }).path[1]).toEqual({ x: 0, y: 0 });
});

it.each([48, 96])("prints, picks and previews a pinned wire at the same radius at 1:%i", scale => {
  const hints = { c: { waypoints: { "a|b": [{ x: -1200, y: 0 }, { x: -1200, y: 1150 }] } } };
  const { joins, lines } = graphics(plan(2000), { ...rounded, hints }, scale);
  const j = joins[0]!;
  expect(j.chamferRadiusMm).toBe(1.5);
  expect(j.points[1]!.x).toBeCloseTo(-1200 / scale - 1.5);
  expect(j.points.at(-2)!.x).toBeCloseTo(-1200 / scale + 1.5);
  expect(lines).toEqual([j.points]);
  expect(circuitJoinNear(joins, j.points[4]!, 0.01)?.linkId).toBe("c");
  const preview = previewWireCurve(j.points[0]!, j.waypointsPaper, j.points.at(-1)!, j.style, j.chamferRadiusMm);
  expect(preview).toHaveLength(j.points.length);
  preview.forEach((p, i) => {
    expect(p.x).toBeCloseTo(j.points[i]!.x);
    expect(p.y).toBeCloseTo(j.points[i]!.y);
  });
});

it("shares a short run between bends without crossing or duplicating tangent points", () => {
  const path = previewWireCurve({ x: -5, y: 0 }, [{ x: 0, y: 0 }, { x: 0, y: 2 }], { x: 5, y: 2 }, "chamfered", 1.5);
  expect(path[1]!.x).toBeCloseTo(-1);
  expect(path.at(-2)!.x).toBeCloseTo(1);
  for (let i = 1; i < path.length; i++) {
    expect(path[i]!.y).toBeGreaterThanOrEqual(path[i - 1]!.y);
    expect(path[i]).not.toEqual(path[i - 1]);
  }
});

it("leaves the unused part of a short shared leg for the next bend", () => {
  const path = previewWireCurve({ x: -0.5, y: 0 }, [{ x: 0, y: 0 }, { x: 0, y: 2 }], { x: 5, y: 2 }, "chamfered", 1.5);
  expect(path[0]).toEqual({ x: -0.5, y: 0 });
  expect(path.at(-2)!.x).toBeCloseTo(1.5);
  expect(path.filter(p => Math.abs(p.x) < 1e-8)).toHaveLength(1);
});

function switchPlan() {
  const b = plan();
  for (const [partId, typeId, x, y] of [["sw", "builtin:switch-dimmer@1", 5000, 0], ["lt", "builtin:downlight-6-led@1", 8000, 3000]] as const) {
    b.ok({ type: "place_part", partId, typeId, partType: builtinPartType(typeId)!.definition, levelId: "lvl-1", position: { x, y }, values: { switch_leg: "a" } });
  }
  return b;
}

it("uses the same paper radius on switch legs", () => {
  const { path, joins } = graphics(switchPlan(), { ...rounded, showCircuits: false });
  expect(joins[0]?.kind).toBe("switch_leg");
  expect(path[1]!.x).toBeCloseTo(8000 - 90);
});

it("stores, preserves and resets the script option and refuses unsupported writes", async () => {
  const b = plan();
  const edit = defineScript({
    kind: "layout", reads: { kinds: ["view"] }, parameters: {},
    run(ctx) {
      documents.setCircuitGraphics(ctx, "v", rounded);
      documents.setCircuitGraphics(ctx, "v", { homeRuns: false });
      documents.setCircuitGraphics(ctx, "v", { chamferRadiusMm: null });
    },
  });
  const slice = { ...sliceModel(b.head, edit.manifest.reads), features: [VIEW_LINK_CORNER_RADIUS_FEATURE] };
  const result = await runScript(edit, { slice, values: {}, scriptHash: "wire-radius" });
  if (result.kind !== "edits") throw new Error("Expected graphics edits");
  expect(result.batches.flatMap(batch => batch.commands).map(c => c.type === "set_view_properties" && c.props.circuitGraphics)).toEqual([
    rounded, { ...rounded, homeRuns: false }, { style: "chamfered", homeRuns: false },
  ]);
  for (const n of [0, -1, NaN, Infinity]) expect(circuitGraphicsSchema.safeParse({ ...rounded, chamferRadiusMm: n }).success).toBe(false);
  const reason = withUpgradePolicy(() => false, () => b.refused({ type: "set_view_properties", viewId: "v", props: { circuitGraphics: rounded } }));
  expect(reason).toMatch(/older/);
});

it("overrides one branch span in either direction while its neighbor inherits the plan radius", () => {
  const b = plan(800, true);
  const hints = { c: { chamferRadiiMm: { "a|b": 2.5 } } };
  const { view, path, joins, lines } = graphics(b, { ...rounded, hints });
  expect(path[1]!.x).toBeCloseTo(-150);
  expect(joins[0]).toMatchObject({ a: "a", b: "b", chamferRadiusMm: 2.5, chamferRadiusOverrideMm: 2.5 });
  expect(joins[1]).toMatchObject({ a: "b", b: "d", chamferRadiusMm: 1.5 });
  expect(joins[1]).not.toHaveProperty("chamferRadiusOverrideMm");
  expect(lines).toEqual(joins.map(j => j.points));
  const reset = withCircuitChamferRadius(view, "c", "b", "a", null);
  expect(reset.hints?.c).toBeUndefined();
  expect(graphics(b, reset).path[1]!.x).toBeCloseTo(-90);
  expect(graphics(b, { ...reset, chamferRadiusMm: undefined }).path[1]!.x).toBeCloseTo(-220);
  expect(graphics(b, { ...rounded, hints, style: "orthogonal" }).joins[0]).not.toHaveProperty("chamferRadiusMm");
});

it.each(["switch:sw", "switch:a"])("uses the same override for drawing, picking and reset with %s", hintKey => {
  const b = switchPlan();
  const hints = { [hintKey]: { chamferRadiiMm: { "lt|sw": 2 } } };
  const { view, path, joins } = graphics(b, { ...rounded, hints, showCircuits: false });
  expect(path[1]!.x).toBeCloseTo(8000 - 120);
  const j = joins[0]!;
  expect(j).toMatchObject({ linkId: hintKey, chamferRadiusMm: 2, chamferRadiusOverrideMm: 2 });
  const reset = withCircuitChamferRadius(view, j.linkId, j.a, j.b, null);
  expect(graphics(b, reset).path[1]!.x).toBeCloseTo(8000 - 90);
});

it("keeps the override through waypoint edits and leaves the other hints intact on reset", () => {
  const b = plan(2000, true);
  const c = {
    priority: 0, homeRun: { note: "Test" }, chamferRadiiMm: { "b|d": 3 },
    bends: { "b|d": { x: 1000, y: 1150 } }, flipArc: { "a|b": true },
    memberLabelOffsets: { a: { x: -10, y: 30 } }, mwbcGroup: "group",
  };
  const { view } = graphics(b, { ...rounded, hints: { c } });
  const props = withCircuitChamferRadius(view, "c", "b", "a", 2.25);
  expect(props.hints?.c?.chamferRadiiMm).toEqual({ "a|b": 2.25, "b|d": 3 });
  const pts = [{ x: -1200, y: 0 }, { x: -1200, y: 1150 }];
  const pinned = withCircuitWaypoints(graphics(b, props).view, "c", "a", "b", pts);
  const { view: edited, joins } = graphics(b, pinned, 48);
  const j = joins[0]!;
  expect(j.points[1]!.x).toBeCloseTo(-1200 / 48 - 2.25);
  const preview = previewWireCurve(j.points[0]!, j.waypointsPaper, j.points.at(-1)!, j.style, j.chamferRadiusMm);
  expect(preview[1]!.x).toBeCloseTo(j.points[1]!.x);
  expect(withCircuitChamferRadius(edited, "c", "a", "b", null).hints?.c).toEqual({ ...c, waypoints: { "a|b": pts } });
});

it("stores and clears a span radius from a script and refuses invalid or unsupported writes", async () => {
  const b = plan();
  const edit = defineScript({
    kind: "layout", reads: { kinds: ["view"] }, parameters: {},
    run(ctx) {
      documents.setCircuitGraphics(ctx, "v", { style: "chamfered" });
      documents.setWireChamferRadius(ctx, "v", "c", "b", "a", 2);
      documents.setCircuitGraphics(ctx, "v", { chamferRadiusMm: 1.5 });
      documents.setWireChamferRadius(ctx, "v", "c", "a", "b", null);
    },
  });
  const slice = { ...sliceModel(b.head, edit.manifest.reads), features: [VIEW_LINK_CORNER_RADIUS_FEATURE] };
  const result = await runScript(edit, { slice, values: {}, scriptHash: "span-radius" });
  if (result.kind !== "edits") throw new Error("Expected graphics edits");
  const hints = { c: { chamferRadiiMm: { "a|b": 2 } } };
  const settings = result.batches.flatMap(batch => batch.commands).map(cmd => cmd.type === "set_view_properties" ? cmd.props.circuitGraphics : undefined);
  expect(settings[1]).toEqual({ style: "chamfered", hints });
  expect(settings[2]).toEqual({ ...rounded, hints });
  expect(settings[3]).toEqual({ ...rounded, hints: {} });
  for (const key of ["b|a", "a|a", "a|b|d", "a|"]) expect(circuitGraphicsSchema.safeParse({ hints: { c: { chamferRadiiMm: { [key]: 2 } } } }).success).toBe(false);
  for (const n of [0, -1, NaN, Infinity]) expect(circuitGraphicsSchema.safeParse({ hints: { c: { chamferRadiiMm: { "a|b": n } } } }).success).toBe(false);
  const reason = withUpgradePolicy(() => false, () => b.refused({ type: "set_view_properties", viewId: "v", props: { circuitGraphics: { hints } } }));
  expect(reason).toMatch(/older/);
});
