/**
 * @jest-environment node
 *
 * struct.rafter_ties against statics worked by hand.
 *
 * A: 24 ft wide, 72 in. rise, ties at the plate, 32 psf at 16 in. = 42.667 plf. T = w S² / (8 r) = 42.667 x 576 / 48 =
 *    512 lb. Without a tie moment, each rafter is a simple span of 12 ft: 42.667 x 144 / 8 = 768 lb-ft at 6 ft.
 * B: ties a third of the way up (24 in.), every other pair. T = 42.667 x 576 / (8 x 4) x 2 = 1,536 lb.
 *    The rafter at the tie, 4 ft in: 512 x 4 - 42.667 x 16 / 2 = 1,706.7 lb-ft.
 * C: runs of 8 ft and 16 ft, 60 in. rise, 40 plf each side at 12 in. (40 psf). Total 960 lb.
 *    Va = [(40 x 64 - 40 x 256) / 2 + 960 x 16] / 24 = 480 lb; T = (480 x 8 - 40 x 32) / 5 = 512 lb.
 *    From the other side: Vb = 480; (480 x 16 - 40 x 128) / 5 = 512 lb. The two agree.
 * D: 12 psf net uplift on A with collar ties on every third pair: the pull at the ridge is 16 plf x 144 / 2 / 6 ft =
 *    192 lb a pair, 576 lb a tie.
 */
import { RAFTER_TIES_CALC, RAFTER_TIES_EXAMPLE, rafterTieForces, rafterTiesSchema, runRafterTies } from "../src";

const forces = (v: Record<string, unknown>) => rafterTieForces(rafterTiesSchema.parse({ load_source: "hand example", every: 1, tie_above_plate_in: 0, ...v }));
const A = { runs_ft: [12, 12], ridge_above_plate_in: 72, rafter_spacing_in: 16, down_psf: [32, 32] };
const value = (out: ReturnType<typeof runRafterTies>, k: string) => out.values.find((v) => v.key === k)?.value;

it("A: the push of a symmetric pair, tied at the plate", () => {
  const f = forces(A);
  expect(f.tieLb).toBeCloseTo(512, 3);
  expect(f.reactionsLb[0]).toBeCloseTo(512, 3);
  expect(f.rafterMomentLbFt).toBeCloseTo(768, 3);
  expect(f.momentAtFt).toBeCloseTo(6, 3);
  expect(f.ridgePullLb).toBeNull();
});
it("B: a raised tie on every other pair pulls harder and bends the rafters more", () => {
  const f = forces({ ...A, tie_above_plate_in: 24, every: 2 });
  expect(f.tieLb).toBeCloseTo(1536, 3);
  expect(f.rafterMomentLbFt).toBeCloseTo(1706.667, 2);
  expect(f.momentAtFt).toBeCloseTo(4, 3);
  expect(f.inLowerThird).toBe(true);
  expect(forces({ ...A, tie_above_plate_in: 25 }).inLowerThird).toBe(false);
});
it("C: unequal runs give one tie force from either side", () => {
  const f = forces({ runs_ft: [8, 16], ridge_above_plate_in: 60, rafter_spacing_in: 12, down_psf: [40, 40] });
  expect(f.reactionsLb).toEqual([480, 480]);
  expect(f.tieLb).toBeCloseTo(512, 3);
  expect(forces({ runs_ft: [16, 8], ridge_above_plate_in: 60, rafter_spacing_in: 12, down_psf: [40, 40] }).tieLb).toBeCloseTo(512, 3);
});
it("C reversed: an unequal pair has the same 512 lb pull under uniform uplift", () => {
  for (const runs_ft of [[8, 16], [16, 8]] as const) {
    const input = { ...RAFTER_TIES_EXAMPLE, runs_ft, ridge_above_plate_in: 60, rafter_spacing_in: 12, down_psf: [40, 40], net_uplift_psf: 40, collar_every: 1, collar_above_plate_in: 60, collar_connection_source: "Sample strap", collar_connection_capacity_lb: 550 } as const;
    expect(forces(input).ridgePullLb).toBeCloseTo(512, 3);
    expect(value(runRafterTies(input), "status")).toBe("passes");
    expect(value(runRafterTies({ ...input, collar_connection_capacity_lb: 511 }), "status")).toBe("fails");
  }
});
it("E: the same runs equal give the 576 lb the square of the run does; a raised tie under uplift is left open", () => {
  // 12 and 12 ft, 60 in. rise, 40 plf: 40 x 12 x 12 / (2 x 5) = 576 lb, where 8 and 16 ft give 512 lb.
  const plate = { ...RAFTER_TIES_EXAMPLE, runs_ft: [12, 12], ridge_above_plate_in: 60, rafter_spacing_in: 12, down_psf: [40, 40], net_uplift_psf: 40, collar_every: 1, collar_above_plate_in: 60, collar_connection_source: "Sample strap", collar_connection_capacity_lb: 600 } as const;
  expect(forces(plate).ridgePullLb).toBeCloseTo(576, 3);
  expect(forces({ ...plate, collar_every: 2 }).ridgePullLb).toBeCloseTo(1152, 3);
  // Raised 20 in. on 8 and 16 ft runs: moments about a seat give H (60 - 20) / 12 = 40 x 8 x 16 / 2, so 768 lb, not the
  // 512 lb a tie at the plate gives. Compression capacity is unverified.
  const raised = { ...plate, runs_ft: [8, 16], tie_above_plate_in: 20, tie_capacity_lb: 5000, tie_capacity_source: "Sample", heel_connection_capacity_lb: 5000, heel_connection_source: "Sample" } as const;
  expect(forces(raised).ridgePullLb).toBeNull();
  const out = runRafterTies(raised);
  expect(value(out, "status")).toBe("incomplete");
  expect(value(out, "ridge_pull_lb")).toBeUndefined();
  expect(out.issues.some((i) => /raised tie: the tie is pushed under uplift/.test(i.message))).toBe(true);
  // Only if the raised tie can take compression, the horizontal couple
  // across 40 in balances 2,560 lb-ft. Reverse the runs and vary spacing.
  expect(value(out, "conditional_ridge_pull_per_pair_lb")).toBe(768);
  expect(value(out, "conditional_tie_compression_lb")).toBe(768);
  const grouped = runRafterTies({ ...raised, runs_ft: [16, 8], every: 2, collar_every: 3 });
  expect(value(grouped, "conditional_ridge_pull_lb")).toBe(2304);
  expect(value(grouped, "conditional_tie_compression_lb")).toBe(1536);
  expect(value(grouped, "passes")).toBe(false);
  expect(value(grouped, "collar_utilisation")).toBeUndefined();
  const unknownSpacing = runRafterTies({ ...raised, collar_every: undefined });
  expect(value(unknownSpacing, "conditional_ridge_pull_lb")).toBeUndefined();
  expect(value(unknownSpacing, "conditional_ridge_pull_per_pair_lb")).toBe(768);
  const calm = runRafterTies({ ...raised, net_uplift_psf: 0 });
  expect(value(calm, "conditional_tie_compression_lb")).toBe(0);
  expect(value(calm, "status")).toBe("passes");
  // Without uplift the raised tie is worked as before.
  const { net_uplift_psf: _u, ...down } = raised;
  expect(value(runRafterTies(down), "status")).not.toBe("incomplete");
});
it("F: a collar tie below the ridge pulls harder than a strap over it, by the heights", () => {
  // 20 psf at 16 in. = 26.667 plf. Moments about a tie at the plate: 26.667 x 12 x 12 / 2 = 1,920 lb-ft.
  // A strap at 72 in. takes 1,920 / 6 = 320 lb, and a collar tie at 48 in. 1,920 / 4 = 480 lb.
  const up = { ...RAFTER_TIES_EXAMPLE, net_uplift_psf: 20, collar_every: 1, collar_connection_capacity_lb: 350, collar_connection_source: "Sample" } as const;
  expect(value(runRafterTies({ ...up, collar_above_plate_in: 72 }), "ridge_pull_lb")).toBe(320);
  expect(value(runRafterTies({ ...up, collar_above_plate_in: 72 }), "status")).toBe("passes");
  expect(value(runRafterTies({ ...up, collar_above_plate_in: 48 }), "ridge_pull_lb")).toBe(480);
  expect(value(runRafterTies({ ...up, collar_above_plate_in: 48 }), "status")).toBe("fails");
  // With its height unsaid there is no answer, and no pull given as if there were.
  expect(value(runRafterTies(up), "status")).toBe("incomplete");
  expect(value(runRafterTies(up), "ridge_pull_lb")).toBeUndefined();
  expect(runRafterTies(up).issues.map((i) => i.message).join()).toMatch(/state collar_above_plate_in/);
  for (const collar_above_plate_in of [73, 24]) expect(value(runRafterTies({ ...up, tie_above_plate_in: 24, collar_above_plate_in }), "status")).toBe("incomplete");
});
it("does not make up a spacing or height in either the script values or the detailed readback", () => {
  const up = { ...RAFTER_TIES_EXAMPLE, net_uplift_psf: 20 };
  for (const data of [{}, { collar_above_plate_in: 48 }, { collar_every: 2 }]) {
    const out = runRafterTies({ ...up, ...data });
    expect(value(out, "status")).toBe("incomplete");
    expect(value(out, "ridge_pull_lb")).toBeUndefined();
    expect(out.detail?.ridgePullLb).toBeNull();
  }
  const raised = runRafterTies({ ...up, tie_above_plate_in: 12, collar_every: 1 });
  expect(raised.detail?.raisedUpliftPairLb).toBeNull();
  expect(value(raised, "conditional_ridge_pull_lb")).toBeUndefined();
  expect(value(raised, "conditional_tie_compression_lb")).toBeUndefined();
  expect(raised.issues.map((i) => i.message).join()).toMatch(/384 lb per pair/);
  expect(value(runRafterTies({ ...up, net_uplift_psf: 0 }), "status")).toBe("passes");
});
it("D: uplift pulls at the ridge, by each collar tie", () => {
  expect(forces({ ...A, net_uplift_psf: 12, collar_every: 3, collar_above_plate_in: 72 }).ridgePullLb).toBeCloseTo(576, 3);
});
it("passes, fails, or stays incomplete with the reason, and never gives a utilisation it hasn't got", () => {
  expect(value(runRafterTies(RAFTER_TIES_EXAMPLE), "status")).toBe("passes");
  expect(value(runRafterTies(RAFTER_TIES_EXAMPLE), "max_utilisation")).toBeCloseTo(512 / 600, 3);
  expect(value(runRafterTies({ ...RAFTER_TIES_EXAMPLE, heel_connection_capacity_lb: 512 }), "status")).toBe("passes");
  expect(value(runRafterTies({ ...RAFTER_TIES_EXAMPLE, heel_connection_capacity_lb: 511 }), "status")).toBe("fails");
  const { heel_connection_capacity_lb: _c, heel_connection_source: _s, ...open } = RAFTER_TIES_EXAMPLE;
  const o = runRafterTies(open);
  expect(value(o, "status")).toBe("incomplete");
  expect(value(o, "tie_force_lb")).toBe(512);
  expect(value(o, "max_utilisation")).toBeUndefined();
  expect(o.issues.some((i) => /heel_connection_capacity_lb/.test(i.message))).toBe(true);
  const up = runRafterTies({ ...RAFTER_TIES_EXAMPLE, net_uplift_psf: 12 });
  expect(value(up, "status")).toBe("incomplete");
  expect(up.issues.some((i) => /collar_every/.test(i.message))).toBe(true);
  expect(value(runRafterTies({ ...RAFTER_TIES_EXAMPLE, tie_above_plate_in: 72 }), "status")).toBe("incomplete");
  expect(value(runRafterTies({ ...RAFTER_TIES_EXAMPLE, tie_capacity_source: undefined }), "status")).toBe("incomplete");
  expect(RAFTER_TIES_CALC.info.id).toBe("struct.rafter_ties");
});
