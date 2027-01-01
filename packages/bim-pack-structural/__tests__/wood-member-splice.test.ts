/**
 * @jest-environment node
 *
 * struct.wood_member_splice: what crosses the joint, by hand statics, and each fastener against struct.wood_fastener_group.
 */
import { runWoodFastenerGroup, runWoodMemberSplice, WOOD_MEMBER_SPLICE_EXAMPLE, type WoodMemberSpliceInput } from "../src";

const run = (i: unknown) => {
  const out = runWoodMemberSplice(i);
  const value = (k: string) => out.values.find((v) => v.key === k)?.value;
  return { out, value, status: value("status"), errors: out.issues.filter((x) => x.severity === "error").map((x) => x.message).join(" | ") };
};
const EX = WOOD_MEMBER_SPLICE_EXAMPLE;
const { lap_tension: _lap, ...SHARED } = EX;
const wood = { outline: { start_in: -3, end_in: null, low_in: -5.625, high_in: 5.625 }, across_grain: "none" as const, shear: { fv_adjusted_psi: 180, source: "SAMPLE" } };
/** Four columns of two nails at 4 in., 8 in. between the rows. */
const nails = [0, 4, 8, 12].flatMap((x_in) => [{ x_in, y_in: -4 }, { x_in, y_in: 4 }]);
const PLY: WoodMemberSpliceInput = {
  ...SHARED, kind: "ply_joint", main: { ...EX.main, ...wood }, side: { ...EX.side, ...wood }, fasteners: nails,
  ply_joint: { plies: 3, moment_lbft: 300, shear_lb: 600, through: { moment_lbft: 4000, shear_lb: 2700, source: "SAMPLE" } },
};

describe("a lap in tension", () => {
  it("every fastener on one side of the joint takes an equal share of the pull", () => {
    const r = run(EX);
    expect(r.status).toBe("passes");
    // 600 / 6 = 100 lb each, all along the grain.
    expect(r.out.detail?.group.loads[0]?.fasteners.map((f) => f.lateralLb)).toEqual(Array(6).fill(expect.closeTo(100, 9)));
    const { grain_deg, ...main } = { ...EX.main, grain_deg: 0 };
    const group = runWoodFastenerGroup({ nds: EX.nds, fastener: EX.fastener, main: { ...main, grain_deg }, side: { ...EX.side, grain_deg: 0 }, shear: EX.shear, installation: EX.installation, splitting_prevented: true, service: "dry", fasteners: EX.fasteners, loads: [{ name: "Pull", kind: "other", x_lb: 600, at: { x_in: 3, y_in: 0 }, load_duration_factor: 1.15, source: "test" }] });
    expect(r.value("utilisation_lateral")).toBe(group.values.find((v) => v.key === "utilisation_lateral_1")?.value);
    expect(r.value("utilisation_piece_tension")).toBeCloseTo(0.2, 9);
  });
  it("fails on too few nails, and is open without the splice piece's strength", () => {
    expect(run({ ...EX, fasteners: EX.fasteners.slice(0, 2) }).status).toBe("fails");
    expect(run({ ...EX, lap_tension: { tension_lb: 600 } })).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/tension capacity at the net section/) });
    expect(run({ ...EX, fasteners: [] }).status).toBe("incomplete");
  });
  it("asks for what the fasteners need: larger ones have edges and ends to keep from", () => {
    const bolt = { type: "bolt", diameter_in: 0.5, length_in: 4, bending_yield_psi: 45_000, source: "SAMPLE" };
    expect(run({ ...EX, fastener: bolt })).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/state the member's outline/) });
  });
});

describe("a joint in one ply", () => {
  it("hands the cut ply its share: V/N, and M/N with the shear's own moment", () => {
    const r = run(PLY);
    // 600 / 3 = 200 lb; 300 x 12 / 3 + 200 x 6 = 2,400 lb-in.
    expect(r.value("ply_shear_lb")).toBe(200);
    expect(r.value("ply_twist_lbin")).toBe(2400);
    // J = 2 (2 x 36 + 2 x 4) + 8 x 16 = 288. An end nail: 200/8 + 2,400 x 6/288 = 75 across, 2,400 x 4/288 = 33.33 along.
    const worst = Math.max(...(r.out.detail?.group.loads.flatMap((l) => l.fasteners.map((f) => f.lateralLb)) ?? []));
    expect(worst).toBeCloseTo(Math.hypot(75, 100 / 3), 6);
    expect(r.value("utilisation_through_moment")).toBeCloseTo(300 / 4000, 3);
    expect(r.value("utilisation_through_shear")).toBeCloseTo(600 / 2700, 3);
    expect(r.status).toBe("passes");
  });
  it("the plies that run through carry the whole of it, and are never assumed to", () => {
    const { through: _t, ...bare } = PLY.ply_joint!;
    expect(run({ ...PLY, ply_joint: bare })).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/Plies that run through/) });
    expect(run({ ...PLY, ply_joint: { ...PLY.ply_joint!, moment_lbft: 4100 } }).status).toBe("fails");
  });
  it("the shear alone still crosses a joint where there is no moment, and a joint with neither is refused", () => {
    expect(run({ ...PLY, ply_joint: { ...PLY.ply_joint!, moment_lbft: 0 } }).value("ply_twist_lbin")).toBe(1200);
    expect(run({ ...PLY, ply_joint: { ...PLY.ply_joint!, moment_lbft: 0, shear_lb: 0 } }).status).toBe("incomplete");
  });
  it("the member's edges are asked about both ways the moment can turn", () => {
    const bolt = { type: "bolt" as const, diameter_in: 0.5, length_in: 4, bending_yield_psi: 45_000, source: "SAMPLE" };
    const high = { ...wood, outline: { ...wood.outline, low_in: -5.625, high_in: 3.5 } };
    const m = { e_psi: 1_500_000, gross_area_in2: 13.7 };
    const at = [0, 6].flatMap((x_in) => [{ x_in, y_in: -2.5 }, { x_in, y_in: 2.5 }]);
    // 1 in. from the top bolts to the top edge: under 4D = 2 in. whenever one of them pushes up.
    expect(run({ ...PLY, fastener: bolt, softwood: true, splitting_prevented: undefined, fasteners: at, main: { ...EX.main, ...high, ...m }, side: { ...EX.side, ...high, ...m } }).errors).toMatch(/loaded edge distance is 1\.00 in\./);
  });
});

it("names what was given for the other kind", () => {
  expect(run({ ...EX, kind: "ply_joint" }).errors).toMatch(/State ply_joint.*|Leave this out/);
  expect(run({ ...EX, nds: { edition: "2024", source_reference: "SAMPLE" } }).out.values.find((v) => v.key === "nds_edition")?.value).toBe("2024");
});
