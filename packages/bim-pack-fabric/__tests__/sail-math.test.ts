/** @jest-environment node */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { z } from "zod";
import fixturesJson from "./fixtures.json";
import { solveCableNet, type CableNetResult, type Vec3 } from "../src/solver";

interface SailSpec {
  readonly anchors_m: Record<string, Vec3>;
  readonly divisions?: number;
  readonly qInterior_kN_per_m?: number;
  readonly qEdge_kN_per_m?: number;
  readonly qA4Factor?: number;
  readonly centerLoadZ_kN?: number;
}

interface BuiltSailNet {
  readonly anchors_m: Record<string, Vec3>;
  readonly branches: readonly { readonly from: string; readonly to: string; readonly q_kN_per_m: number }[];
  readonly loads_kN: Record<string, Vec3>;
  readonly quads: readonly (readonly [string, string, string, string])[];
  readonly centerNodeId: string;
  readonly divisions: number;
}

interface SailMathApi {
  readonly FOUR_CORNER_IDS: readonly string[];
  solveCableNet(input: unknown, options?: unknown): CableNetResult;
  buildFourCornerSailNet(spec: SailSpec): BuiltSailNet;
  solveFourCornerSail(spec: SailSpec):
    | { readonly ok: true; readonly net: BuiltSailNet; readonly solution: Extract<CableNetResult, { ok: true }>["solution"] }
    | { readonly ok: false; readonly code: string; readonly reason: string };
  planeZForFourthCorner(anchors_m: Record<string, Vec3>, targetAnchorId: string): number | null;
}

const vec3Tuple = z.tuple([z.number(), z.number(), z.number()]);
const fixturesSchema = z.object({
  solve: z.array(
    z.object({
      name: z.string(),
      anchors_m: z.record(z.string(), vec3Tuple),
      branches: z.array(z.object({ from: z.string(), to: z.string(), q_kN_per_m: z.number() })),
      loads_kN: z.record(z.string(), vec3Tuple).optional(),
    }),
  ),
  must_refuse: z.array(
    z.object({
      name: z.string(),
      anchors_m: z.record(z.string(), vec3Tuple),
      branches: z.array(z.object({ from: z.string(), to: z.string(), q_kN_per_m: z.number() })),
    }),
  ),
});

const parsedFixtures = fixturesSchema.parse(fixturesJson);

function loadSailMath(): SailMathApi {
  const mathPath = join(__dirname, "../examples/sail-math.js");
  const code = readFileSync(mathPath, "utf8");
  const sandbox: { module: { exports: unknown }; globalThis: Record<string, unknown> } = {
    module: { exports: {} },
    globalThis: {},
  };
  vm.runInNewContext(code, sandbox, { filename: mathPath });
  return sandbox.module.exports as SailMathApi;
}

describe("standalone sail-math.js parity and four-corner helpers", () => {
  const sailMath = loadSailMath();

  it("matches src/solver.ts to machine precision on all 6 solve fixtures and both refusal fixtures", () => {
    for (const tc of parsedFixtures.solve) {
      const tsRes = solveCableNet(tc);
      const jsRes = sailMath.solveCableNet(tc);
      expect(tsRes.ok).toBe(true);
      expect(jsRes.ok).toBe(true);
      if (!tsRes.ok || !jsRes.ok) continue;

      expect(jsRes.solution.planar).toBe(tsRes.solution.planar);
      expect(jsRes.solution.outOfPlaneMax_m).toBeCloseTo(tsRes.solution.outOfPlaneMax_m, 12);
      for (const id of Object.keys(tsRes.solution.free_m)) {
        for (let axis = 0; axis < 3; axis++) {
          expect(jsRes.solution.free_m[id]![axis]).toBeCloseTo(tsRes.solution.free_m[id]![axis]!, 12);
        }
      }
      for (const id of Object.keys(tsRes.solution.pull_on_anchor_kN)) {
        for (let axis = 0; axis < 3; axis++) {
          expect(jsRes.solution.pull_on_anchor_kN[id]![axis]).toBeCloseTo(
            tsRes.solution.pull_on_anchor_kN[id]![axis]!,
            12,
          );
        }
      }
    }

    for (const bad of parsedFixtures.must_refuse) {
      const tsRes = solveCableNet(bad);
      const jsRes = sailMath.solveCableNet(bad);
      expect(tsRes.ok).toBe(false);
      expect(jsRes.ok).toBe(false);
      if (!tsRes.ok && !jsRes.ok) {
        expect(jsRes.code).toBe(tsRes.code);
      }
    }
  });

  it("builds and solves a 6x6 hypar sail net in metres with exact parity to src/solver.ts", () => {
    const anchors_m: Record<string, Vec3> = {
      A1: [2, 2, 1],
      A2: [-2, 2, -1],
      A3: [-2, -2, 1],
      A4: [2, -2, -1],
    };
    const res = sailMath.solveFourCornerSail({
      anchors_m,
      divisions: 6,
      qInterior_kN_per_m: 2,
      qEdge_kN_per_m: 6,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.net.quads).toHaveLength(36);
    expect(res.net.branches).toHaveLength(84);
    expect(res.solution.planar).toBe(false);
    expect(res.solution.equilibrium.balanced).toBe(true);

    // Must match TypeScript solver identically on the generated 84-branch net.
    const tsCheck = solveCableNet(res.net);
    expect(tsCheck.ok).toBe(true);
    if (!tsCheck.ok) return;
    for (const id of sailMath.FOUR_CORNER_IDS) {
      for (let axis = 0; axis < 3; axis++) {
        expect(res.solution.pull_on_anchor_kN[id]![axis]).toBeCloseTo(
          tsCheck.solution.pull_on_anchor_kN[id]![axis]!,
          12,
        );
      }
    }
  });

  it("planeZForFourthCorner puts a corner exactly on the plane of the other three anchors", () => {
    const anchors_m: Record<string, Vec3> = {
      A1: [2, 2, 1.5],
      A2: [-2, 2, 0.5],
      A3: [-2, -2, -1.5],
      A4: [2, -2, 4.0], // intentionally off-plane
    };
    const flatZ = sailMath.planeZForFourthCorner(anchors_m, "A4");
    expect(flatZ).not.toBeNull();
    expect(flatZ!).toBeCloseTo(-0.5, 12);

    const flatRes = sailMath.solveFourCornerSail({
      anchors_m: { ...anchors_m, A4: [2, -2, flatZ!] },
      divisions: 6,
    });
    expect(flatRes.ok).toBe(true);
    if (flatRes.ok) {
      expect(flatRes.solution.planar).toBe(true);
      expect(flatRes.solution.outOfPlaneMax_m).toBeLessThan(1e-12);
    }
  });

  it("solves a survey-coordinate saddle near x=630000, y=5526000 identically to src/solver.ts", () => {
    const surveyNet = {
      anchors_m: {
        A1: [630002, 5526002, 1] as Vec3,
        A2: [629998, 5526002, -1] as Vec3,
        A3: [629998, 5525998, 1] as Vec3,
        A4: [630002, 5525998, -1] as Vec3,
      },
      branches: [
        { from: "A1", to: "C", q_kN_per_m: 2 },
        { from: "A2", to: "C", q_kN_per_m: 2 },
        { from: "A3", to: "C", q_kN_per_m: 2 },
        { from: "A4", to: "C", q_kN_per_m: 2 },
      ],
    };
    const tsRes = solveCableNet(surveyNet);
    const jsRes = sailMath.solveCableNet(surveyNet);
    expect(tsRes.ok).toBe(true);
    expect(jsRes.ok).toBe(true);
    if (!tsRes.ok || !jsRes.ok) return;
    for (let axis = 0; axis < 3; axis++) {
      expect(jsRes.solution.free_m["C"]![axis]).toBeCloseTo(tsRes.solution.free_m["C"]![axis]!, 12);
    }
    for (const id of sailMath.FOUR_CORNER_IDS) {
      for (let axis = 0; axis < 3; axis++) {
        expect(jsRes.solution.pull_on_anchor_kN[id]![axis]).toBeCloseTo(
          tsRes.solution.pull_on_anchor_kN[id]![axis]!,
          12,
        );
      }
    }
  });

  it("sail-toy.html is a single self-contained file whose embedded sail-math.js matches standalone sail-math.js verbatim", () => {
    const html = readFileSync(join(__dirname, "../examples/sail-toy.html"), "utf8");
    const standalone = readFileSync(join(__dirname, "../examples/sail-math.js"), "utf8");

    // Zero external URLs and zero external <script src=...> tags.
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/<script\b[^>]*\bsrc=/i);

    // Embedded <script id="sail-math"> must match standalone sail-math.js verbatim.
    const mathMatch = html.match(/<script id="sail-math">([\s\S]*?)<\/script>/);
    expect(mathMatch).toBeTruthy();
    expect(mathMatch![1]!.trim()).toBe(standalone.trim());

    // Both the embedded math script and the UI drawing/controls script parse cleanly.
    expect(() => new vm.Script(mathMatch![1]!)).not.toThrow();
    const uiMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(uiMatch).toBeTruthy();
    expect(() => new vm.Script(uiMatch![1]!)).not.toThrow();
  });
});
