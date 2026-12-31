/**
 * @jest-environment node
 *
 * M2 (round 15): Mechanical › Analyze › Size ducts sizes every duct run of
 * the selected air system from the airflow it carries, by the system's own
 * sizing rule (friction rate and velocity limit, round 12), as one edit with
 * a list of what changed and what couldn't be sized. Round 14 sized one run
 * at a time from its Properties (`suggestDuctSize` per run); there was no
 * whole-system plan.
 */
import { sizeLabel, validateModel, type RunSize } from "@permitzip/bim-kernel";
import { DIFFUSER, FT, IN, K15Model, SA, lib } from "../../bim-kernel/__tests__/k15-fixtures";
import { previewAirConnect } from "../src/connect/terminals";
import { airSystemsOfSelection, planSizeAirSystems, sizeDuctsLines } from "../src/routing/size-system";

/** A 24x20 supply trunk (far too big) with `n` 150 CFM diffusers connected to it, and a dead-end 10" round stub carrying nothing. */
function oversized(n: number): K15Model {
  const m = new K15Model();
  m.ok({ type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 24 * IN, height: 20 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: -4 * FT, y: 0 }, { x: (8 * n + 4) * FT, y: 0 }] });
  for (let i = 0; i < n; i++) m.place(`sd-${i + 1}`, DIFFUSER, (4 + 8 * i) * FT, 5 * FT, 8 * FT, `SD-${i + 1}`);
  const ids = Array.from({ length: n }, (_, i) => `sd-${i + 1}`);
  const preview = previewAirConnect(m.head, ids, "ci");
  if ("refused" in preview) throw new Error(preview.refused);
  for (const command of preview.plan.commands) m.ok(command);
  m.ok({ type: "route_run", idPrefix: "stub", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 10 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: -4 * FT, y: -20 * FT }, { x: 10 * FT, y: -20 * FT }] });
  return m;
}

describe("Size ducts on a whole air system", () => {
  it("a diffuser in the selection finds its system through the duct it is connected to", () => {
    const m = oversized(2);
    expect(airSystemsOfSelection(m.head.elements, ["sd-1"])).toEqual(["sys-sa"]);
    expect(airSystemsOfSelection(m.head.elements, ["trunk-s1", "sd-2"])).toEqual(["sys-sa"]);
  });

  it("plans every run by the system's own rule, lists what changes and what can't be sized, changes nothing", () => {
    const m = oversized(4);
    const head = m.head;
    const plan = planSizeAirSystems(m.head, ["sys-sa"]);
    expect(m.head).toBe(head);
    expect(plan.systems).toEqual([expect.objectContaining({ systemId: "sys-sa", name: "Supply Air 1", criteria: expect.objectContaining({ frictionInPer100Ft: 0.08, maxVelocityFpm: 2000 }) })]);
    // The trunk carries 600 CFM: it narrows, keeping its 20" depth no deeper than the ceiling set it.
    const trunk = plan.changes.find((c) => c.runId.startsWith("trunk-"));
    if (!trunk) throw new Error(`the trunk wasn't resized: ${JSON.stringify(plan)}`);
    expect(trunk.cfm).toBe(600);
    expect(trunk.to.shape === "rect" && trunk.to.height).toBe(20 * IN);
    expect(trunk.to.shape === "rect" && trunk.to.width).toBeLessThan(24 * IN);
    expect(trunk.frictionInPer100Ft).toBeLessThanOrEqual(0.08);
    // At 600 CFM a 20" deep trunk could be 8" wide, but it carries 8" taps: it stays 2" wider than they are.
    expect(trunk.limitedBy).toBe("branches");
    expect(trunk.to.shape === "rect" && trunk.to.width).toBe(10 * IN);
    // The stub serves nothing: named with the reason, not resized.
    expect(plan.refused.map((r) => r.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/carries no airflow yet/)]));
    expect(plan.commands).toHaveLength(1);
    expect(plan.commands[0]?.type).toBe("batch_edits");
  });

  it("applies as one edit (one undo); a second press has nothing left to change", () => {
    const m = oversized(4);
    const plan = planSizeAirSystems(m.head, ["sys-sa"]);
    const before = m.log.length;
    for (const command of plan.commands) m.ok(command);
    expect(m.log.length).toBe(before + 1);
    const trunk = plan.changes.find((c) => c.runId.startsWith("trunk-"));
    if (!trunk) throw new Error("no trunk change");
    expect(sizeLabel(m.seg(trunk.runId).size)).toBe(sizeLabel(trunk.to));
    expect(validateModel(m.head)).toEqual([]);
    const again = planSizeAirSystems(m.head, ["sys-sa"]);
    expect(again.changes).toEqual([]);
    expect(again.commands).toEqual([]);
    expect(again.kept).toBeGreaterThan(0);
  });

  it("follows the system's own friction rate: a tighter rule gives a bigger duct", () => {
    const loose = oversized(10);
    const tight = oversized(10);
    tight.ok({ type: "set_system_design", systemId: "sys-sa", design: { sizing: { frictionInPer100Ft: 0.04 } } });
    const width = (m: K15Model) => {
      const c = planSizeAirSystems(m.head, ["sys-sa"]).changes.find((x) => x.runId.startsWith("trunk-"));
      return c?.to.shape === "rect" ? c.to.width : 0;
    };
    expect(width(tight)).toBeGreaterThan(width(loose));
  });

  it("nothing selected on an air system plans nothing", () => {
    const m = oversized(1);
    expect(airSystemsOfSelection(m.head.elements, ["lvl-1"])).toEqual([]);
    expect(planSizeAirSystems(m.head, []).commands).toEqual([]);
  });
});

const RTU = lib("builtin:rtu-5-ton@1");
const rect = (width: number, height: number): RunSize => ({ shape: "rect", width: width * IN, height: height * IN });
const round = (diameter: number): RunSize => ({ shape: "round", diameter: diameter * IN });

/** A supply trunk of `size` with `n` diffusers (8" necks) of `cfm` each connected to it. */
function fed(size: RunSize, n: number, cfm: number): K15Model {
  const m = new K15Model();
  m.ok({ type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "duct", size, elevationMm: 10 * FT, system: SA, points: [{ x: -4 * FT, y: 0 }, { x: (8 * n + 4) * FT, y: 0 }] });
  connect(m, Array.from({ length: n }, (_, i) => ({ id: `sd-${i + 1}`, x: 4 + 8 * i, y: 8 })), cfm);
  return m;
}

function connect(m: K15Model, at: readonly { readonly id: string; readonly x: number; readonly y: number }[], cfm: number): void {
  for (const d of at) m.place(d.id, DIFFUSER, d.x * FT, d.y * FT, 8 * FT, d.id.toUpperCase());
  const preview = previewAirConnect(m.head, at.map((d) => d.id), `ci-${at[0]?.id ?? ""}`);
  if ("refused" in preview) throw new Error(preview.refused);
  for (const command of preview.plan.commands) m.ok(command);
  for (const d of at) m.ok({ type: "set_parameters", id: d.id, scope: "instance", values: { airflow: cfm } });
}

/** Apply the plan the way the button does, and say what the model holds after. */
function press(m: K15Model) {
  const plan = planSizeAirSystems(m.head, ["sys-sa"]);
  for (const command of plan.commands) m.ok(command);
  expect(validateModel(m.head)).toEqual([]);
  for (const c of plan.changes) expect(sizeLabel(m.seg(c.runId).size)).toBe(sizeLabel(c.to));
  // Nothing half done: what it said it couldn't change is all a second press still wants.
  const again = planSizeAirSystems(m.head, ["sys-sa"]);
  expect(again.changes).toEqual([]);
  expect(again.refused.map((x) => x.runId)).toEqual(plan.refused.map((x) => x.runId));
  return plan;
}
const trunkSize = (m: K15Model) => sizeLabel(m.seg("trunk-s1").size);

describe("Size ducts when some runs can't be resized", () => {
  it("resizes the trunk and names each branch its diffuser's neck holds at 8 in.", () => {
    const m = fed(rect(24, 12), 6, 400);
    const plan = press(m);
    expect(plan.changes.map((c) => c.runId)).toEqual(["trunk-s1"]);
    expect(trunkSize(m)).toBe('30"x12"');
    expect(plan.refused).toHaveLength(6);
    const { lines } = sizeDuctsLines(plan);
    expect(lines.filter((l) => !l.ok).map((l) => l.text)).toEqual(Array.from({ length: 6 }, (_, i) => `8"Ø supply air duct can't change to 11"Ø: SD-${i + 1}'s neck doesn't fit 11"Ø; it needs a transition`));
  });

  it("a branch that keeps its size doesn't widen the trunk for the size it didn't get", () => {
    const m = fed(rect(24, 20), 2, 400);
    press(m);
    // The branches ask for 11", which would hold the trunk at 14". They stay 8", so 10" is enough.
    expect(trunkSize(m)).toBe('10"x20"');
  });

  it("makes a trunk wider than its branches will be, and widens it before they grow", () => {
    const m = new K15Model();
    m.place("rtu", RTU, -6 * FT, 0, 14 * FT, "RTU-1");
    m.ok({ type: "route_run", idPrefix: "drop", levelId: "lvl-1", domain: "duct", size: rect(20, 10), elevationMm: 10 * FT, system: SA, from: { kind: "part", partId: "rtu", connectorId: "supply" }, points: [{ x: 0, y: 0 }] });
    m.ok({ type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "duct", size: rect(12, 20), system: SA, from: { kind: "run_end", elementId: "drop-s2", port: "end" }, points: [{ x: 40 * FT, y: 0 }] });
    m.ok({ type: "route_run", idPrefix: "branch", levelId: "lvl-1", domain: "duct", size: round(10), system: SA, from: { kind: "run_branch", segmentId: "trunk-s1" }, points: [{ x: 20 * FT, y: 0 }, { x: 20 * FT, y: 40 * FT }] });
    connect(m, [{ id: "sd-1", x: 28, y: 12 }, { id: "sd-2", x: 28, y: 24 }, { id: "sd-3", x: 28, y: 34 }], 300);
    const plan = press(m);
    expect(sizeLabel(m.seg("branch-s1").size)).toBe('14"Ø');
    expect(trunkSize(m)).toBe('16"x20"');
    expect(plan.changes.find((c) => c.runId === "trunk-s1")?.limitedBy).toBe("branches");
    const [batch] = plan.commands;
    const order = batch?.type === "batch_edits" ? batch.commands.map((c) => (c.type === "resize_run" ? c.segmentId : c.type)) : [];
    expect(order.indexOf("trunk-s1")).toBeLessThan(order.indexOf("branch-s1"));
  });

  it("says when the trunk can't keep its depth", () => {
    const deeper = press(fed(rect(16, 8), 6, 400)).changes.find((c) => c.runId === "trunk-s1");
    expect(deeper && sizeLabel(deeper.to)).toBe('24"x14"');
    expect(deeper?.heightHeld).toBe(false);
    const text = (m: K15Model) => sizeDuctsLines(planSizeAirSystems(m.head, ["sys-sa"])).lines.find((l) => l.elementId === "trunk-s1")?.text;
    expect(text(fed(rect(16, 8), 6, 400))).toMatch(/; the depth changes, because no width at 8" deep carries this airflow\)$/);
    expect(text(fed(rect(24, 12), 6, 400))).not.toMatch(/depth/);
  });

  it.each([[24, 20], [20, 10], [12, 8], [12, 6]])("every plan for a %sx%s trunk applies whole", (w, h) => {
    for (const n of [2, 6]) for (const cfm of [150, 250, 400]) press(fed(rect(w, h), n, cfm));
  });
});
