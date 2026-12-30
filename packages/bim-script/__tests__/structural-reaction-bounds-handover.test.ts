// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { checkLoadedHandoverForRequest, proveLoadedHandover, type LoadHandoverInput } from "@permitzip/bim-moves";
import { simpleBeam, simpleBeamReactionBounds, type SimpleBeamReactionBoundsInput } from "@permitzip/bim-pack-structural";
import { qty, to } from "@permitzip/bim-units";
import handoverExample from "../examples/structural-reaction-bounds-handover";
import { checks, runScript, searchReference, sliceModel, structural } from "../src";

const BITS = new DataView(new ArrayBuffer(8));
function nextUp(x: number): number {
  if (x === 0) return Number.MIN_VALUE;
  BITS.setFloat64(0, x);
  const b = BITS.getBigUint64(0);
  BITS.setBigUint64(0, x > 0 ? b + 1n : b - 1n);
  return BITS.getFloat64(0);
}
const nextDown = (x: number): number => -nextUp(-x);

function singleShoeRequest(loadN: readonly [number, number], capacityN: number): LoadHandoverInput {
  return {
    domain: [0, 1],
    loadN,
    holders: [{ id: "shoe", engages: [0, 0], releases: [1, 1], capacityN: [capacityN, capacityN] }],
  };
}

describe("structural reaction bounds -> Moves loaded handover (#3977)", () => {
  it("eliminates mirror asymmetry on the 740 mm / 3,600 N repro while preserving scalar simpleBeam and strict Moves", () => {
    // Scalar simpleBeam retains its exact historical shape and unrounded values.
    const raw185 = simpleBeam({
      span: qty("length", 740, "mm"),
      uniform: qty("line_load", 0, "N/m"),
      pointLoads: [{ load: qty("force", 3600, "N"), at: qty("length", 185, "mm") }],
    });
    const raw555 = simpleBeam({
      span: qty("length", 740, "mm"),
      uniform: qty("line_load", 0, "N/m"),
      pointLoads: [{ load: qty("force", 3600, "N"), at: qty("length", 555, "mm") }],
    });
    expect(Object.keys(raw185).sort()).toEqual(["endReaction", "maxMoment", "maxMomentAt", "startReaction", "utilisation"]);
    expect(to(raw185.startReaction, "N")).toBeLessThan(2700);
    expect(to(raw555.endReaction, "N")).toBeGreaterThan(2700);

    // Producer-side reaction bounds into Moves loaded handover give identical verdicts across the mirror.
    for (const atMm of [185, 555] as const) {
      const bounds = simpleBeamReactionBounds({
        span: { value: 740, unit: "mm" },
        uniform: { value: 0, unit: "N/m" },
        pointLoads: [{ load: { value: 3600, unit: "N" }, at: { value: atMm, unit: "mm" } }],
      });
      const heavyN = atMm === 185 ? bounds.startReactionN : bounds.endReactionN;
      for (const [capN, expected] of [[2699, "short"], [2700, "not_proven"], [2701, "met"]] as const) {
        const req = singleShoeRequest(heavyN, capN);
        const proof = proveLoadedHandover(req);
        expect(proof.result.verdict).toBe(expected);
        expect(checkLoadedHandoverForRequest(proof, req)).toEqual({ accepted: true, reason: null });
        expect(checkLoadedHandoverForRequest(proof, singleShoeRequest(heavyN, capN + 0.5)).accepted).toBe(false);
      }
    }
  });

  it("achieves 100% mirror symmetry across all 360 reflected pairs (12 spans x 10 loads x 3 eighths)", () => {
    const spansMm = [240, 360, 480, 560, 640, 740, 880, 960, 1120, 1240, 1480, 1960];
    const loadsN = [800, 1200, 1600, 2400, 3200, 3600, 4800, 6400, 7200, 9600];
    const eighths = [1, 2, 3];

    let pairs = 0;
    for (const spanMm of spansMm) {
      for (const loadN of loadsN) {
        for (const k of eighths) {
          const exactHeavy = (loadN * (8 - k)) / 8;
          expect(Number.isInteger(exactHeavy)).toBe(true);

          const left = simpleBeamReactionBounds({
            span: { value: spanMm, unit: "mm" },
            uniform: { value: 0, unit: "N/m" },
            pointLoads: [{ load: { value: loadN, unit: "N" }, at: { value: (spanMm * k) / 8, unit: "mm" } }],
          });
          const right = simpleBeamReactionBounds({
            span: { value: spanMm, unit: "mm" },
            uniform: { value: 0, unit: "N/m" },
            pointLoads: [{ load: { value: loadN, unit: "N" }, at: { value: (spanMm * (8 - k)) / 8, unit: "mm" } }],
          });

          for (const [capN, expected] of [
            [exactHeavy - 1, "short"],
            [exactHeavy, "not_proven"],
            [exactHeavy + 1, "met"],
          ] as const) {
            const reqL = singleShoeRequest(left.startReactionN, capN);
            const reqR = singleShoeRequest(right.endReactionN, capN);
            const proofL = proveLoadedHandover(reqL);
            const proofR = proveLoadedHandover(reqR);
            expect(proofL.result.verdict).toBe(expected);
            expect(proofR.result.verdict).toBe(expected);
            expect(checkLoadedHandoverForRequest(proofL, reqL).accepted).toBe(true);
            expect(checkLoadedHandoverForRequest(proofR, reqR).accepted).toBe(true);
          }
          pairs++;
        }
      }
    }
    expect(pairs).toBe(360);
  });

  it("handles one representable ULP either side of equality and enclosure endpoints without false met or false short", () => {
    for (const atMm of [185, 555] as const) {
      const bounds = simpleBeamReactionBounds({
        span: { value: 740, unit: "mm" },
        uniform: { value: 0, unit: "N/m" },
        pointLoads: [{ load: { value: 3600, unit: "N" }, at: { value: atMm, unit: "mm" } }],
      });
      const [lo, hi] = atMm === 185 ? bounds.startReactionN : bounds.endReactionN;

      // Exact equality and 1 ULP either side of 2,700 N straddle the enclosure -> not_proven (never false met on a real deficit).
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], nextDown(2700))).result.verdict).toBe("not_proven");
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], 2700)).result.verdict).toBe("not_proven");
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], nextUp(2700))).result.verdict).toBe("not_proven");

      // Exact transition at enclosure endpoints: strict comparison is untouched.
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], nextDown(lo))).result.verdict).toBe("short");
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], lo)).result.verdict).toBe("not_proven");
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], nextDown(hi))).result.verdict).toBe("not_proven");
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], hi)).result.verdict).toBe("met");
      expect(proveLoadedHandover(singleShoeRequest([lo, hi], nextUp(hi))).result.verdict).toBe("met");
    }
  });

  it("preserves mirror symmetry across imperial unit conversion and partial/uniform loading", () => {
    // 20 ft span, 400 plf uniform + 2 kip at 5 ft vs 15 ft + 100 plf partial on [0, 4 ft] vs [16, 20 ft].
    const a: SimpleBeamReactionBoundsInput = {
      span: { value: 20, unit: "ft" },
      uniform: { value: 400, unit: "plf" },
      partialLoads: [{ load: { value: 100, unit: "plf" }, from: { value: 0, unit: "ft" }, to: { value: 4, unit: "ft" } }],
      pointLoads: [{ load: { value: 2, unit: "kip" }, at: { value: 60, unit: "in" } }],
    };
    const b: SimpleBeamReactionBoundsInput = {
      span: { value: 20, unit: "ft" },
      uniform: { value: 400, unit: "plf" },
      partialLoads: [{ load: { value: 100, unit: "plf" }, from: { value: 16, unit: "ft" }, to: { value: 20, unit: "ft" } }],
      pointLoads: [{ load: { value: 2, unit: "kip" }, at: { value: 180, unit: "in" } }],
    };
    const resA = simpleBeamReactionBounds(a);
    const resB = simpleBeamReactionBounds(b);
    // Exact heavy reaction: 400*20/2 + 400*18/20 + 2000*15/20 = 4000 + 360 + 1500 = 5,860 lbf.
    const approxN = 5860 * 0.45359237 * 9.80665;
    for (const loadN of [resA.startReactionN, resB.endReactionN]) {
      expect(proveLoadedHandover(singleShoeRequest(loadN, approxN - 1)).result.verdict).toBe("short");
      expect(proveLoadedHandover(singleShoeRequest(loadN, approxN)).result.verdict).toBe("not_proven");
      expect(proveLoadedHandover(singleShoeRequest(loadN, approxN + 1)).result.verdict).toBe("met");
    }
  });

  it("keeps Moves refusal controls intact for uplift, zero, and over-limit (>1e8 N) structural reactions", () => {
    const uplift = simpleBeamReactionBounds({
      span: { value: 10, unit: "m" },
      uniform: { value: -500, unit: "N/m" },
    });
    const zero = simpleBeamReactionBounds({
      span: { value: 10, unit: "m" },
      uniform: { value: 0, unit: "N/m" },
    });
    const overLimit = simpleBeamReactionBounds({
      span: { value: 10, unit: "m" },
      uniform: { value: 0, unit: "N/m" },
      pointLoads: [{ load: { value: 2e8, unit: "N" }, at: { value: 5, unit: "m" } }],
    });
    for (const band of [uplift.startReactionN, zero.startReactionN, overLimit.startReactionN]) {
      const req = singleShoeRequest(band, 1e8);
      const proof = proveLoadedHandover(req);
      expect(proof.result).toMatchObject({ verdict: "not_proven", stop: "unsupported_input", verified: null, failure: null });
      expect(checkLoadedHandoverForRequest(proof, req).accepted).toBe(true);
    }
  });

  it("exposes structural.simpleBeamReactionBounds in the script kit, search reference, and runnable example", async () => {
    expect(searchReference("simple beam reaction bounds", 5).map((hit) => hit.name)).toContain("structural.simpleBeamReactionBounds");
    expect(searchReference("loaded handover reaction bounds", 5).map((hit) => hit.name)).toContain("checks.loadedHandover");

    const bounds = structural.simpleBeamReactionBounds({
      span: { value: 740, unit: "mm" },
      uniform: { value: 0, unit: "N/m" },
      pointLoads: [{ load: { value: 3600, unit: "N" }, at: { value: 185, unit: "mm" } }],
    });
    const { witness, check } = await checks.loadedHandover(singleShoeRequest(bounds.startReactionN, 2700));
    expect(check).toEqual({ accepted: true, verdict: "not_proven", stop: "capacity_or_holder_state_uncertain" });
    expect((await checks.loadedHandover(singleShoeRequest(bounds.startReactionN, 2700), { witness })).check).toEqual(check);

    const model: ModelState = { modelId: "synthetic", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const answer = await runScript(handoverExample, {
      slice: sliceModel(model, handoverExample.manifest.reads),
      values: {},
      scriptHash: "sha256:reaction-bounds-handover",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits result, got ${answer.kind}`);
    expect(answer.steps).toBe(0);
    const entry = (answer.report ?? []).find((item) => item.label === "Mirrored simple-beam reaction bounds to Moves loaded handover");
    const report = entry?.value as {
      exactHeavyReactionN: number;
      mirroredVerdictsMatch: boolean;
      cases: readonly { verdicts: Record<string, { verdict: string; replayed: boolean }> }[];
    };
    expect(report).toBeDefined();
    expect(report.exactHeavyReactionN).toBe(2700);
    expect(report.mirroredVerdictsMatch).toBe(true);
    expect(report.cases).toHaveLength(2);
    for (const c of report.cases) {
      expect(c.verdicts["2699N"]).toMatchObject({ verdict: "short", replayed: true });
      expect(c.verdicts["2700N"]).toMatchObject({ verdict: "not_proven", replayed: true });
      expect(c.verdicts["2701N"]).toMatchObject({ verdict: "met", replayed: true });
    }
  });
});
