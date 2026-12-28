/** @jest-environment node */
import { executeCommand, withUpgradePolicy, type PartInstance, type Primitive, type Vec2, type ViewElement } from "@permitzip/bim-kernel";
import { circuitHomeRunsOnPaper, deriveCircuitGraphics, drawCircuitGraphics } from "../src/annotation/circuit-graphics";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function fixture(kind: "floor_plan" | "ceiling_plan" = "floor_plan", modern = true, discipline = "electrical") {
  const b = new Building();
  b.place("p", "panel208", { panel_name: "L2" }, "L2", { x: 4000, y: 0 });
  b.place("r", "receptacle", { voltage: 120, load_va: 180 }, "R1", { x: 0, y: 0 });
  b.ok({ type: "create_service_link", linkId: "branch", sourceId: "p", positions: [7], description: "Outlet [BL]", members: [{ elementId: "r" }] });
  const created = withUpgradePolicy(() => modern, () => executeCommand(b.head, {
    type: "create_view", viewId: "v", name: "Plan", viewType: kind,
    crop: { min: { x: -5000, y: -5000 }, max: { x: 5000, y: 5000 } }, props: { discipline, level: "Level 1", scale: 48 },
  }));
  if (!created.ok) throw new Error(created.error.message);
  const model = created.model;
  const view = model.elements.v;
  const part = model.elements.r;
  if (view?.kind !== "view" || part?.kind !== "part") throw new Error("Missing fixture");
  const shown = new Map<string, PartInstance>([[part.id, part]]);
  const run = (v: ViewElement, scale = 48) => deriveCircuitGraphics(model, v, shown, scale)[0]?.homeRun;
  return { model, view, part, shown, run };
}

it.each(["floor_plan", "ceiling_plan"] as const)("new electrical %s uses a curved arrow and the real source label", kind => {
  const { view, run, model, shown, part } = fixture(kind);
  const original = JSON.stringify(part);
  for (const scale of [48, 64, 96]) {
    const hr = run(view, scale);
    expect(hr?.path?.length).toBeGreaterThan(6);
    if (!hr) throw new Error("Missing home run");
    expect(hr.label).toBe("L2-7 (BL)");
    expect(hr.tip.x).toBeLessThan(hr.from.x);
    expect((hr.tip.y - hr.from.y) / scale).toBeCloseTo(6.72);
    const toPaper = ({ x, y }: Vec2) => ({ x: x / scale, y: -y / scale });
    const prims: Primitive[] = [];
    drawCircuitGraphics({ scale, toPaper, prims, window: { min: { x: -50, y: -50 }, max: { x: 50, y: 50 } } }, model, view, shown);
    const label = prims.find(p => p.kind === "text" && p.text === hr.label);
    if (label?.kind !== "text") throw new Error("Missing printed label");
    expect(label.anchor).toBe("middle");
    expect(label.at.x).toBeCloseTo(toPaper(hr.tip).x);
    expect(label.at.y).toBeLessThan(toPaper(hr.tip).y);
    const pick = circuitHomeRunsOnPaper(model, view, shown, scale, toPaper)[0];
    expect(pick?.labelAtPaper.x).toBeCloseTo(label.at.x);
    expect(pick?.labelAtPaper.y).toBeCloseTo(label.at.y);
    expect(pick?.pathPaper).toEqual(hr.path?.map(toPaper));
  }
  expect(JSON.stringify(part)).toBe(original);
});

it("preserves legacy drawings and other disciplines", () => {
  const legacy = fixture("floor_plan", false);
  expect(legacy.run(legacy.view)?.path).toBeUndefined();
  const other = fixture("floor_plan", true, "mechanical");
  expect(other.view.props?.circuitGraphics).toBeUndefined();
  expect(other.run(other.view)).toBeUndefined();
});

it("preserves hand placed tips, bends, notes and label offsets", () => {
  const { model, view, run } = fixture();
  const homeRun = { memberId: "r", tipOffset: { x: 500, y: 125 }, bendOffset: { x: 280, y: 180 }, labelOffset: { x: 15, y: 50 }, note: "via relay" };
  const edit = withUpgradePolicy(() => true, () => executeCommand(model, {
    type: "set_view_properties", viewId: view.id, props: { circuitGraphics: { curvedHomeRuns: true, hints: { branch: { homeRun } } } },
  }));
  if (!edit.ok) throw new Error(edit.error.message);
  const placed = edit.model.elements.v;
  if (placed?.kind !== "view") throw new Error("Missing view");
  const hr = run(placed);
  expect(hr?.sweep).toBeUndefined();
  expect(hr?.path?.length).toBeGreaterThan(2);
  expect(hr?.tip).toEqual(homeRun.tipOffset);
  expect(hr?.labelAt).toEqual({ x: 515, y: 175 });
  expect(hr?.label).toBe("L2-7 VIA RELAY");
});

it("mirrors at a cropped left edge and respects the plan's working angle", () => {
  const { view, run } = fixture();
  const hr = run({ ...view, cropMin: { x: -180, y: -5000 } });
  expect(hr?.tip.x).toBeGreaterThan(0);
  const turned = run({ ...view, props: { ...view.props, orientation: "working_angle", workingAngleDeg: 45 } });
  expect(turned?.tip.x).toBeLessThan(0);
  if (!turned) throw new Error("Missing rotated home run");
  expect((turned.tip.y - turned.from.y) - (turned.tip.x - turned.from.x)).toBeCloseTo(6.72 * 48 * Math.SQRT2);
});

it("keeps a visible arrow in a short crop even when no direction has the full label margin", () => {
  const { model, shown, view, run } = fixture();
  const tight = { ...view, cropMin: { x: -180, y: -480 }, cropMax: { x: 5000, y: 480 } };
  const hr = run(tight);
  if (!hr) throw new Error("Missing home run");
  expect(hr.tip.x).toBeGreaterThan(0);
  const toPaper = ({ x, y }: Vec2) => ({ x: x / 48, y: -y / 48 });
  const prims: Primitive[] = [];
  drawCircuitGraphics({ scale: 48, toPaper, prims, window: { min: { x: -180 / 48, y: -10 }, max: { x: 5000 / 48, y: 10 } } }, model, tight, shown);
  expect(prims).toContainEqual(expect.objectContaining({ kind: "text", text: hr.label, anchor: "middle" }));
});

it("refuses explicit writes with an older peer", () => {
  const { model, view } = fixture("floor_plan", false);
  const edit = withUpgradePolicy(() => false, () => executeCommand(model, {
    type: "set_view_properties", viewId: view.id, props: { circuitGraphics: { curvedHomeRuns: true } },
  }));
  expect(edit.ok).toBe(false);
  if (!edit.ok) expect(edit.error.message).toMatch(/curved home runs/i);
});
