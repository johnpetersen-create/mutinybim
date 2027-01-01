/** @jest-environment node */
import { asRevision, evaluateFormSchedule, formRoute, type FormRoute, type ModelState } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { fpTeeCommand } from "../src/fp-tee";
import { readTree } from "../src/fp-schedule";
import { applyCommand as apply, run } from "./fp-fixture";
import { formOf, marked, metric, wetMain } from "./fp-route-fixture";

const KINDS = ["fp_balanced_study", "fp_loss_detail"];
function routed(m: ModelState, kind = KINDS[0]!): FormRoute {
  const out = formRoute(m, formOf(kind));
  if ("refused" in out) throw Error(out.refused);
  return out.route;
}
const span = (s: FormRoute["sections"][number]) => Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y, s.to.z - s.from.z);

test("sections sit where their pipes run, at any rotation, on a raised level and down a drop", () => {
  for (const deg of [0, 37, 200]) {
    const m = wetMain(deg, 9000, [{ at: 3000, side: 2000 }, { at: 6000, drop: 800 }], 4500);
    const route = routed(m), { audit, rows } = readTree(m, "s");
    expect(route.sections.map(s => [s.id, s.parent])).toEqual(audit.sections.map(s => [s.runId, s.parent]));
    route.sections.forEach((s, i) => {
      expect(span(s)).toBeCloseTo(rows[i]!.toMm - rows[i]!.fromMm, 3);
      expect(s.lengthMm).toBeCloseTo(span(s), 3);
      const parent = route.sections[s.parent];
      if (parent) for (const axis of ["x", "y", "z"] as const) expect(s.from[axis]).toBeCloseTo(parent.to[axis], 2);
    });
    const start = route.sections[0]!;
    expect(start.from.z).toBeCloseTo(7500, 6);
    expect(Math.atan2(start.to.y - start.from.y, start.to.x - start.from.x) * 180 / Math.PI).toBeCloseTo(deg > 180 ? deg - 360 : deg, 4);
    const drop = route.sections.find(s => s.id.startsWith("arm2"))!;
    expect(Math.hypot(drop.to.x - drop.from.x, drop.to.y - drop.from.y)).toBeLessThan(0.01);
    expect(drop.from.z - drop.to.z).toBeCloseTo(800, 3);
    expect(route.marks.filter(k => k.kind === "outlet").map(k => k.id)).toEqual(["H0", "H1", "H2"]);
    expect(route.marks.filter(k => k.kind === "junction")).toHaveLength(2);
  }
});

test("both forms draw the one study of their snapshot", () => {
  const m = wetMain(0, 6000, [{ at: 3000, side: 3000 }]);
  expect(routed(m, KINDS[1])).toEqual(routed(m));
  const next = { ...m, revision: asRevision(m.revision + 1) };
  expect(routed(next).snapshot).not.toBe(routed(m).snapshot);
  const system = m.elements.s!;
  expect(routed({ ...m, elements: { ...m.elements, s: { ...system, name: "Renamed" } as typeof system } }).snapshot).not.toBe(routed(m).snapshot);
});

test("outlets that tie all govern, each with its own path", () => {
  const m = wetMain(20, 6000, [{ at: 3000, side: 3000 }]);
  expect((run(m) as ReturnType<typeof readTree>).audit?.criticalPaths.map(p => p.headId)).toEqual(["H0", "H1"]);
  const route = routed(m);
  expect(route.marks.filter(k => k.kind === "outlet" && k.governs).map(k => k.id)).toEqual(["H0", "H1"]);
  expect(route.sections.every(s => s.governs)).toBe(true);
  const uneven = routed(wetMain(20, 6000, [{ at: 3000, side: 1000 }]));
  expect(uneven.marks.filter(k => k.kind === "outlet" && k.governs).map(k => k.id)).toEqual(["H0"]);
  expect(uneven.sections.filter(s => !s.governs)).toHaveLength(1);
});

test("quantities follow the model's units and come from the report's sections", () => {
  const us = wetMain(0, 6000, [{ at: 3000, side: 2000 }]), si = metric(us);
  const { rows, audit } = readTree(us, "s");
  const a = routed(us), b = routed(si);
  expect(a.quantities.map(q => [q.id, q.unit])).toEqual([["flow", "gpm"], ["pressure", "psi"], ["change", "psi"], ["velocity", "ft/s"]]);
  expect(b.quantities.map(q => [q.id, q.unit])).toEqual([["flow", "L/s"], ["pressure", "kPa"], ["change", "kPa"], ["velocity", "m/s"]]);
  expect([a.units, b.units]).toEqual(["imperial", "metric"]);
  rows.forEach((row, i) => {
    expect(a.sections[i]!.values).toEqual({ flow: row.flowGpm, pressure: row.outletPsi, change: row.outletPsi - row.inletPsi, velocity: audit.sections[i]!.velocityFps });
    expect(b.sections[i]!.values.flow).toBeCloseTo(convert(row.flowGpm, "gpm", "L/s"), 12);
    expect(b.sections[i]!.values.velocity).toBeCloseTo(convert(audit.sections[i]!.velocityFps, "ft/s", "m/s"), 12);
  });
});

test("valves and tees are marked where they sit, and an omitted tee loss says so", () => {
  const base = wetMain(0, 6000, [{ at: 3000, side: 2000 }]);
  const valve = apply(base, { type: "place_run_accessory", accessoryId: "v", segmentId: "main-s1", atMm: 1000, family: "pipe.valve.study_gate", params: { valve_state: "open" } });
  expect(formRoute(valve, formOf(KINDS[0]!))).toEqual({ refused: "AUTHORED_BODY_K_REQUIRED v" });
  const m = apply(valve, { type: "set_fitting_coefficient", fittingId: "v", role: "body", c: 2, by: "Synthetic V1", at: "2026-01-01T00:00:00Z" });
  const mark = (at: ModelState, kind: string) => routed(at).marks.find(k => k.kind === kind)!;
  expect(mark(m, "device")).toMatchObject({ id: "v", section: 0, alongMm: 1000 });
  expect(mark(m, "device").at.x).toBeCloseTo(1000, 6);
  expect(mark(m, "entry")).toMatchObject({ section: 0, alongMm: 0 });
  const tee = mark(m, "junction");
  expect(tee.note).toMatch(/omitted/);
  expect(mark(apply(m, fpTeeCommand(m, tee.id, 0.35, 1.25, "Synthetic T1")), "junction").note).toMatch(/included/);
});

test.each(KINDS)("a partial copy of the model draws no %s route", kind => {
  const m = wetMain(0, 6000, [{ at: 3000, side: 2000 }]);
  expect(formRoute({ ...m, partialRead: true }, formOf(kind))).toEqual({ refused: "INCOMPLETE_SCOPE Complete model and connections required" });
});

test("outlets go by the id the schedule prints, with a mark that says otherwise beside it", () => {
  const base = wetMain(0, 9000, [{ at: 3000, side: 2000 }, { at: 6000, side: 1000 }]);
  const m = marked(base, "SP-1", ["H0", "H1"]);
  const { grid } = evaluateFormSchedule(m, formOf(KINDS[0]!)), head = grid.headings.indexOf("Head");
  const outlets = routed(m).marks.filter(k => k.kind === "outlet");
  expect(outlets.map(k => k.label)).toEqual(grid.rows.map(row => row[head]));
  expect(outlets.map(k => /^mark SP-1, /.test(k.note))).toEqual([true, true, false]);
  expect(outlets[2]!.note).not.toMatch(/mark/);
});
