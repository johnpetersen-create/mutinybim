/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  PackSet,
  installedFirstPartyPacks,
  runPackCalc,
  runPackConformance,
} from "@permitzip/bim-pack";
import { defineScript, runScript, sliceModel } from "@permitzip/bim-script";
import fixtures from "./fixtures.json";
import {
  FABRIC_CALC,
  FABRIC_FORCE_DENSITY_CALC,
  FABRIC_PACK,
  FABRIC_PACK_ID,
  addOnPack,
  type CableNetSolution,
} from "../src";
import { formatFourCornerSailReport, runFourCornerSailExample } from "../examples/four-corner-sail";

describe("@permitzip/bim-pack-fabric add-on contract and calc", () => {
  const packSet = PackSet.create([...installedFirstPartyPacks(), FABRIC_PACK]);

  it("passes pack conformance, publishes a valid JSON Schema, and exports addOnPack for opt-in hosts", () => {
    const conformance = runPackConformance(FABRIC_PACK);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);
    expect(addOnPack).toBe(FABRIC_PACK);
    expect(FABRIC_PACK.manifest.id).toBe(FABRIC_PACK_ID);
    expect(FABRIC_FORCE_DENSITY_CALC.info.inputSchema).toBeTruthy();

    const exampleRun = runPackCalc(packSet, {
      calc: FABRIC_CALC.forceDensity,
      inputs: FABRIC_FORCE_DENSITY_CALC.info.example,
    });
    expect(exampleRun.ok).toBe(true);
  });

  it("runs fabric.force_density through runPackCalc and returns full 3D anchor pulls", () => {
    const saddle = fixtures.solve.find((f) => f.name === "saddle")!;
    const res = runPackCalc(packSet, {
      calc: FABRIC_CALC.forceDensity,
      inputs: {
        anchors_m: saddle.anchors_m,
        branches: saddle.branches,
        loads_kN: saddle.loads_kN,
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const val = (key: string) => res.run.values.find((v) => v.key === key)?.value;
    expect(val("max_tension_kN")).toBeCloseTo(6, 9);
    expect(val("min_tension_kN")).toBeCloseTo(6, 9);
    expect(val("max_anchor_pull_kN")).toBeCloseTo(6, 9);
    expect(val("planar")).toBe(false);
    expect(Number(val("max_residual_kN"))).toBeLessThan(1e-11);

    const detail = res.run.detail as CableNetSolution;
    expect(detail.pull_on_anchor_kN["A1"]).toEqual([-4, -4, -2]);
    expect(detail.pull_on_anchor_kN["A2"]).toEqual([4, -4, 2]);
    expect(detail.pull_on_anchor_kN["A3"]).toEqual([4, 4, -2]);
    expect(detail.pull_on_anchor_kN["A4"]).toEqual([-4, 4, 2]);

    // Explicitly documents scope boundary (cable net, not fabric membrane).
    expect(res.run.issues.some((i) => i.severity === "info" && /membrane/i.test(i.message))).toBe(true);
    expect(res.run.citations.length).toBeGreaterThan(0);
  });

  it("warns in calc issues when the solved cable net is planar (flat_tilted)", () => {
    const tilted = fixtures.solve.find((f) => f.name === "flat_tilted")!;
    const res = runPackCalc(packSet, {
      calc: FABRIC_CALC.forceDensity,
      inputs: {
        anchors_m: tilted.anchors_m,
        branches: tilted.branches,
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.run.values.find((v) => v.key === "planar")?.value).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && /planar/i.test(i.message))).toBe(true);
  });

  it("refuses invalid nets cleanly through runPackCalc", () => {
    for (const bad of fixtures.must_refuse) {
      const res = runPackCalc(packSet, {
        calc: FABRIC_CALC.forceDensity,
        inputs: {
          anchors_m: bad.anchors_m,
          branches: bad.branches,
        },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason.length).toBeGreaterThan(10);
    }
  });

  it("is callable from a MutinyBIM script via ctx.calc", async () => {
    const model: ModelState = {
      modelId: "fabric-script-test",
      revision: 0 as ModelState["revision"],
      elements: {},
      connections: [],
      settings: {
        ...DEFAULT_SETTINGS,
        packs: [{ id: FABRIC_PACK.manifest.id, version: FABRIC_PACK.manifest.version }],
      },
    };

    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const listed = ctx.calcs().find((c) => c.id === FABRIC_CALC.forceDensity);
        if (!listed) throw new Error("fabric.force_density missing from ctx.calcs()");
        const res = ctx.calc({
          calc: FABRIC_CALC.forceDensity,
          inputs: {
            anchors_m: {
              A1: [2, 2, 1],
              A2: [-2, 2, -1],
              A3: [-2, -2, 1],
              A4: [2, -2, -1],
            },
            branches: [
              { from: "A1", to: "C", q_kN_per_m: 2 },
              { from: "A2", to: "C", q_kN_per_m: 2 },
              { from: "A3", to: "C", q_kN_per_m: 2 },
              { from: "A4", to: "C", q_kN_per_m: 2 },
            ],
          },
        });
        if (!res.ok) throw new Error(res.reason);
        const detail = res.run.detail as CableNetSolution;
        ctx.report("fabric_sail", {
          planar: detail.planar,
          pullA1: detail.pull_on_anchor_kN["A1"],
          maxTension_kN: res.run.values.find((v) => v.key === "max_tension_kN")?.value,
        });
        ctx.label("Solved 4-corner cable net via fabric.force_density");
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, {}),
      values: {},
      scriptHash: "fabric-test-hash",
      packs: packSet,
    });
    expect("report" in out ? out.report : undefined).toBeDefined();
    const reports = "report" in out && out.report ? out.report : [];
    const entry = reports.find((r) => r.label === "fabric_sail");
    expect(entry?.value).toEqual({
      planar: false,
      pullA1: [-4, -4, -2],
      maxTension_kN: 6,
    });
  });

  it("runs the standalone four-corner sail example cleanly", () => {
    const report = runFourCornerSailExample();
    expect(report.saddle.planar).toBe(false);
    expect(report.saddle.pull_on_anchor_kN["A1"]).toEqual([-4, -4, -2]);
    expect(report.flat.planar).toBe(true);
    const text = formatFourCornerSailReport(report);
    expect(text).toContain("fabric.force_density");
    expect(text).toContain("PLANAR");
  });
});
