/**
 * @jest-environment node
 *
 * #1128 item 9: each venting rule runs per system, but its scan reads the whole
 * model. On a model with many sanitary systems the same scan used to repeat once
 * per system. One check run now makes each scan once, however many systems there are,
 * and reports the same findings under the same systems.
 */
import type { Command, ModelState, RunSize } from "@permitzip/bim-kernel";
import type { Finding, LintEngine as LintEngineClass, RuleDef } from "@permitzip/bim-lint";
import type { DrainageBuilding as DrainageBuildingClass } from "../../bim-kernel/__tests__/drainage-fixtures";

// Calls per scan, in plain counters (the repo's Jest config resets `jest.fn` implementations between tests).
// The Jest setup has already loaded the add-ons, so the modules under test are loaded again below, with the counters in place.
jest.mock("../src/checks/venting", () => {
  const actual = jest.requireActual("../src/checks/venting");
  const count = (name: string) => (...args: unknown[]) => {
    const g = globalThis as { __scanCalls?: Record<string, number> };
    g.__scanCalls ??= {};
    g.__scanCalls[name] = (g.__scanCalls[name] ?? 0) + 1;
    return actual[name](...args);
  };
  return { ...actual, checkCircuitVenting: count("checkCircuitVenting"), checkStackVenting: count("checkStackVenting"), checkIslandVenting: count("checkIslandVenting") };
});
jest.mock("../src/checks/trap-venting", () => {
  const actual = jest.requireActual("../src/checks/trap-venting");
  return {
    ...actual,
    checkTrapVenting: (...args: unknown[]) => {
      const g = globalThis as { __scanCalls?: Record<string, number> };
      g.__scanCalls ??= {};
      g.__scanCalls.checkTrapVenting = (g.__scanCalls.checkTrapVenting ?? 0) + 1;
      return actual.checkTrapVenting(...args);
    },
  };
});
jest.mock("../src/checks/vent-layout", () => {
  const actual = jest.requireActual("../src/checks/vent-layout");
  return {
    ...actual,
    analyzeVentLayout: (...args: unknown[]) => {
      const g = globalThis as { __scanCalls?: Record<string, number> };
      g.__scanCalls ??= {};
      g.__scanCalls.analyzeVentLayout = (g.__scanCalls.analyzeVentLayout ?? 0) + 1;
      return actual.analyzeVentLayout(...args);
    },
  };
});

const scanCalls = (): Record<string, number> => ((globalThis as { __scanCalls?: Record<string, number> }).__scanCalls ??= {});
const resetCalls = (): void => {
  const c = scanCalls();
  for (const k of Object.keys(c)) delete c[k];
};
interface Loaded {
  readonly kernel: typeof import("@permitzip/bim-kernel");
  readonly LintEngine: typeof LintEngineClass;
  readonly config: import("@permitzip/bim-lint").LintConfig;
  readonly plumbingRules: readonly RuleDef[];
  readonly DrainageBuilding: typeof DrainageBuildingClass;
  readonly FT: number;
  readonly fixtureType: typeof import("./issue-1128-fixtures").fixtureType;
}

let loaded: Loaded;
beforeAll(() => {
  jest.isolateModules(() => {
    require("../../bim-first-party/src").installFirstPartyAddOns();
    const lint = require("@permitzip/bim-lint");
    const fixtures = require("../../bim-kernel/__tests__/drainage-fixtures");
    loaded = {
      kernel: require("@permitzip/bim-kernel"),
      LintEngine: lint.LintEngine,
      config: { ...lint.DEFAULT_LINT_CONFIG, ruleset: "issue" },
      plumbingRules: require("../src").plumbingRules,
      DrainageBuilding: fixtures.DrainageBuilding,
      FT: fixtures.FT,
      fixtureType: require("./issue-1128-fixtures").fixtureType,
    };
  });
}, 120_000);

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SYSTEMS = 6;

/** Six sanitary systems, each one unvented sink on its own short branch, and three vent systems that vent nothing. */
function manySystems(): ModelState {
  const { kernel, DrainageBuilding, FT, fixtureType } = loaded;
  const building = new DrainageBuilding();
  const b = { ok: (command: Command): ModelState => kernel.withUpgradePolicy(() => true, () => building.ok(command)), get head() { return building.head; } };
  for (let i = 0; i < SYSTEMS; i++) {
    const y = i * 10 * FT;
    const system = { id: `sys-san-${i}`, kind: "sanitary" as const, name: `Sanitary ${i}` };
    b.ok({ type: "place_part", partId: `sink-${i}`, typeId: "pt-sink", ...(i === 0 ? { partType: fixtureType("Sink", { dfu: 2, wasteIn: 1.5 }) } : {}), levelId: "lvl-1", position: { x: 0, y }, offsetMm: 2 * FT, rotationDeg: 0, mark: `S-${i}`, values: {} });
    b.ok({ type: "route_run", idPrefix: `br-${i}`, levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 1 * FT, system, from: { kind: "part", partId: `sink-${i}`, connectorId: "waste" }, points: [{ x: 0, y, elevationMm: 1 * FT }, { x: 12 * FT, y, elevationMm: 1 * FT }] });
  }
  for (let i = 0; i < 3; i++) {
    b.ok({ type: "route_run", idPrefix: `vent-${i}`, levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 8 * FT, system: { id: `sys-vent-${i}`, kind: "vent", name: `Vent ${i}` }, points: [{ x: 30 * FT, y: i * 5 * FT, elevationMm: 8 * FT }, { x: 40 * FT, y: i * 5 * FT, elevationMm: 8 * FT }] });
  }
  return b.head;
}

function lint(model: ModelState): Finding[] {
  const e = new loaded.LintEngine(loaded.plumbingRules);
  e.build(model);
  return e.check({ config: loaded.config });
}

describe("#1128: a check run makes each whole-model venting scan once", () => {
  it("six sanitary systems and three vent systems: one scan of each kind, not one per system", () => {
    const model = manySystems();
    resetCalls();

    const findings = lint(model);

    expect(scanCalls()).toEqual({ checkTrapVenting: 1, checkCircuitVenting: 1, checkStackVenting: 1, checkIslandVenting: 1, analyzeVentLayout: 1 });

    // The findings are the same as before: every sink is reported once, under its own system.
    const unvented = findings.filter((f) => f.rule === "unvented-fixture-trap");
    expect(unvented.map((f) => f.elementIds.find((id) => id.startsWith("sink-"))).sort()).toEqual(Array.from({ length: SYSTEMS }, (_, i) => `sink-${i}`));
    for (const f of unvented) {
      const sink = f.elementIds.find((id) => id.startsWith("sink-")) as string;
      expect(f.elementIds).toContain(`sys-san-${sink.slice("sink-".length)}`);
    }
  });

  it("a second run on the same engine scans again (nothing is kept between runs)", () => {
    const model = manySystems();
    const e = new loaded.LintEngine(loaded.plumbingRules);
    e.build(model);
    resetCalls();
    e.check({ config: loaded.config });
    e.check({ config: loaded.config });
    expect(scanCalls().checkTrapVenting).toBe(2);
  });
});
