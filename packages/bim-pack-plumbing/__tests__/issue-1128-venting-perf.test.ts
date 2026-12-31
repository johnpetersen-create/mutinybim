/**
 * @jest-environment node
 *
 * #1128 item 9, measured: the venting rules on a model of many sanitary systems.
 * Workload: `GROUPS` bathroom groups (a branch, a lavatory with a dry vent, a water closet
 * and a floor drain), each on its own sanitary and vent system, so the per-system rules
 * run 2 x GROUPS times in one check.
 *
 * Before the fix each run of a venting rule made its whole-model scan again: the check cost
 * (systems x scan). Now the scans are made once per check, so the check costs about one of
 * each scan. The row: the venting rules' check (`onlyRules`) at most 3 x one pass of the
 * scans plus 250 ms, and at least 10 x cheaper than (systems x one trap scan).
 *
 * ISSUE_1128_PERF=1 runs it (it builds a few thousand elements through real commands).
 */
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { analyzeVentLayout, checkCircuitVenting, checkIslandVenting, checkStackVenting, plumbingRules } from "../src";
import { checkTrapVenting } from "../src/checks/trap-venting";
import { FT, IN, PVC, VentBuilding, fixtureType } from "./issue-1128-fixtures";

const RUN = process.env.ISSUE_1128_PERF === "1";
const GROUPS = Number(process.env.ISSUE_1128_GROUPS ?? 150);

const VENTING = ["wet-vent-sizing", "circuit-vent-check", "island-vent-check", "stack-vent-check", "unvented-fixture-trap", "trap-arm-length", "trap-arm-fall", "fixture-drain-vertical-before-vent", "wet-vent-order", "wet-vent-connections", "dry-vent-rise", "dry-vent-rise-review", "vent-drain-back", "air-admittance-valve-check", "vent-header-sizing", "vent-header-review"];

function manyBathGroups(groups: number): VentBuilding {
  const b = new VentBuilding();
  const lav = fixtureType("Lavatory", { dfu: 1, wasteIn: 1.25, vent: true, ventZMm: 0, rimMm: 150 });
  const wc = fixtureType("Water Closet", { dfu: 4, wasteIn: 3 });
  const fd = fixtureType("Floor Drain", { dfu: 2, wasteIn: 2 });
  for (let g = 0; g < groups; g++) {
    const y = g * 12 * FT;
    const san = { id: `san-${g}`, kind: "sanitary" as const, name: `Sanitary ${g}` };
    const vent = { id: `vent-${g}`, kind: "vent" as const, name: `Vent ${g}` };
    const z = (x: number) => -12 * IN - (x / FT) * 0.25 * IN;
    b.ok({ type: "route_run", idPrefix: `t${g}`, levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -12 * IN, slopeInPerFt: 0.25, system: san, points: [{ x: 0, y }, { x: 20 * FT, y }] });
    const drain = (id: string, typeId: string, type: ReturnType<typeof fixtureType>, x: number, armFt: number, sizeIn: number, offsetMm: number) => {
      b.place(id, typeId, type, { x, y: y - armFt * FT }, offsetMm);
      b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(sizeIn), elevationMm: z(x) + armFt * 0.25 * IN, slopeInPerFt: 0.25, system: san, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x, y: y - armFt * FT }, { x, y }], to: { kind: "run_branch", segmentId: `t${g}-s1` } });
    };
    drain(`lav-${g}`, "pt-lav", lav, 4 * FT, 2, 1.5, 2.5 * FT);
    drain(`wc-${g}`, "pt-wc", wc, 9 * FT, 3, 3, 0);
    drain(`fd-${g}`, "pt-fd", fd, 14 * FT, 5, 2, 0);
    b.ok({ type: "route_run", idPrefix: `lav-${g}-v`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: vent, from: { kind: "part", partId: `lav-${g}`, connectorId: "v" }, points: [{ x: 4 * FT, y: y - 2 * FT, elevationMm: 7 * FT }, { x: 4 * FT, y: y - 5 * FT, elevationMm: 7 * FT }, { x: 4 * FT, y: y - 5 * FT, elevationMm: 9 * FT }] });
  }
  return b;
}

const ms = (fn: () => void): number => {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
};
const best = (n: number, fn: () => void): number => Math.min(...Array.from({ length: n }, () => ms(fn)));

(RUN ? describe : describe.skip)("issue-1128-venting-perf", () => {
  it(`the venting rules on ${GROUPS} bathroom groups cost about one pass of the scans, not one per system`, () => {
    const model = manyBathGroups(GROUPS).head;
    const elements = Object.keys(model.elements).length;
    const trap = best(3, () => checkTrapVenting(model));
    const pass = best(3, () => {
      checkTrapVenting(model);
      checkCircuitVenting(model);
      checkStackVenting(model);
      checkIslandVenting(model);
      analyzeVentLayout(model);
    });
    const layout = best(3, () => analyzeVentLayout(model));
    const circuit = best(3, () => checkCircuitVenting(model));
    const stack = best(3, () => checkStackVenting(model));
    const island = best(3, () => checkIslandVenting(model));
    const engine = new LintEngine(plumbingRules);
    const build = ms(() => engine.build(model));
    let found = 0;
    const check = best(3, () => {
      found = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, onlyRules: VENTING }).length;
    });
    const systems = 2 * GROUPS;
    console.log(JSON.stringify({ groups: GROUPS, elements, systems, trapScanMs: Math.round(trap), onePassMs: Math.round(pass), layoutMs: Math.round(layout), circuitMs: Math.round(circuit), stackMs: Math.round(stack), islandMs: Math.round(island), indexBuildMs: Math.round(build), ventingCheckMs: Math.round(check), perSystemBeforeMs: Math.round(GROUPS * trap), findings: found }));
    expect(found).toBe(0);
    expect(check).toBeLessThan(3 * pass + 250);
    expect(check * 10).toBeLessThan(GROUPS * trap);
  }, 600_000);
});
