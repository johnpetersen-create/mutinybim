/**
 * @jest-environment node
 *
 * The wood member at a connection (NDS 11.1.2, Appendix E, 3.4.3.3), against
 * the worked examples of Appendix E and hand arithmetic.
 */
import { runWoodConnectedMember, WOOD_CONNECTED_MEMBER_EXAMPLE, type WoodConnectedMemberInput } from "../src";

const nds = { edition: "2018", source_reference: "test record" };
const source = { document: "test", edition: "t", table: "t" };
const sawn = (fv: number, size: string): WoodConnectedMemberInput["values"] => ({
  family: "sawn_lumber", id: "t", species: "test", grade: "test", fb_psi: 875, fv_psi: fv, fc_psi: 1000, fc_perp_psi: 405, e_psi: 1_300_000, emin_psi: 470_000, size_factors: { [size]: { fb: 1, fc: 1 } }, source,
});
const load = (lb: number, fastener_lb?: number, load_factor = 1) => [{ name: "T", lb, load_factor, source: "test load", ...(fastener_lb === undefined ? {} : { fastener_lb }) }];
const bolts = { what: "bolts", source: "test" };
const pull = (o: Partial<NonNullable<WoodConnectedMemberInput["tension"]>>): NonNullable<WoodConnectedMemberInput["tension"]> => ({ ft_psi: 675, ft_source: "test", hole_in: 1.0625, rows: [1], end_distance_in: 7, goes_through: true, off_center: "none", ...o });
/** Appendix E.6: one 1 in. bolt through a 2x4, Ft' 675 and Fv' 135 psi, 7 in. from the end; the bolt's Z' is 1,530 lb. */
const one: WoodConnectedMemberInput = { nds, method: "ASD", values: sawn(135, "2x4"), nominal: "2x4", tension: pull({}), demands: load(1_000, 1_530), fastener: bolts, across_grain: "none" };
const run = (i: unknown) => {
  const out = runWoodConnectedMember(i);
  return { out, status: out.values.find((v) => v.key === "status")?.value, r: out.detail, value: (k: string) => out.values.find((v) => v.key === k)?.value };
};
const capacity = (i: WoodConnectedMemberInput, key: string) => { const u = run(i).r?.checks.find((c) => c.key === key)?.utilisation ?? NaN; return (i.demands[0]?.lb ?? NaN) / u; };

describe("a pull along the grain, Appendix E", () => {
  it("E.6: one bolt in a 2x4", () => {
    // 675 x 1.5 x (3.5 - 1.0625) = 2,468; 135 x 1.5 x 7 = 1,417.5.
    expect(capacity(one, "net_section")).toBeCloseTo(2467.97, 1);
    expect(capacity(one, "row_tear_out")).toBeCloseTo(1417.5, 1);
    const { r, value, status } = run(one);
    // The wood governs, not the bolt: 1,000/1,417.5 against 1,000/1,530.
    expect(r).toMatchObject({ governs: "member", member: { capacityLb: 1417.5 }, fastener: { capacityLb: 1530 } });
    expect([status, value("member_capacity"), value("fastener_capacity"), value("max_utilisation")]).toEqual(["passes", 1418, 1530, 0.705]);
  });
  it("E.7: rows of 3, 2 and 3 in a glulam, with Cvr", () => {
    const glulam: WoodConnectedMemberInput = {
      ...one, nominal: undefined, thickness_in: 3.125, depth_in: 12,
      values: { family: "glulam", id: "g", combination: "t", species: "t", fbx_pos_psi: 2400, fvx_psi: 265, fc_perp_x_psi: 650, ex_psi: 1_800_000, ex_min_psi: 950_000, southern_pine: false, source } as WoodConnectedMemberInput["values"],
      tension: pull({ ft_psi: 1250, rows: [3, 2, 3], spacing_in_row_in: 4, row_spacing_in: 2.5, end_distance_in: 7 }), demands: load(10_000, 35_040),
    };
    // 1,250 x 3.125 x (12 - 3 x 1.0625) = 34,424.
    expect(capacity(glulam, "net_section")).toBeCloseTo(34423.8, 0);
    // Fv' = 265 x 0.72 = 190.8: rows of 3 x 190.8 x 3.125 x 4 = 7,155 and 2 x ... = 4,770.
    expect(capacity(glulam, "row_tear_out")).toBeCloseTo(7155 * 2 + 4770, 0);
    // Half of each outer row, and 1,250 x 3.125 x 2 x (2.5 - 1.0625) = 11,230 between them.
    expect(capacity(glulam, "group_tear_out")).toBeCloseTo(7155 + 11230.5, 0);
  });
  it("E.8: closely spaced bolts tear a row out well under the net section", () => {
    const row: WoodConnectedMemberInput = { ...one, values: sawn(150, "2x4"), tension: pull({ ft_psi: 788, hole_in: 0.5625, rows: [3], spacing_in_row_in: 2, end_distance_in: 7 }), demands: load(1_350, 1_800) };
    // 3 x 150 x 1.5 x 2 = 1,350: at the limit, and it passes; one pound more doesn't.
    expect(capacity(row, "row_tear_out")).toBeCloseTo(1350, 3);
    expect(run(row).status).toBe("passes");
    expect(run({ ...row, demands: load(1_352, 1_800) }).status).toBe("fails");
  });
  it("takes the load duration factor and the LRFD factors", () => {
    expect(capacity({ ...one, demands: load(1_000, 2_448, 1.6) }, "row_tear_out")).toBeCloseTo(1417.5 * 1.6, 1);
    // LRFD: KF 2.88 x phi 0.75 on Fv, 2.70 x 0.80 on Ft, time effect 1.0.
    const lrfd: WoodConnectedMemberInput = { ...one, method: "LRFD", demands: load(1_000, 3_000) };
    expect(capacity(lrfd, "row_tear_out")).toBeCloseTo(1417.5 * 2.16, 1);
    expect(capacity(lrfd, "net_section")).toBeCloseTo(2467.97 * 2.16, 0);
    expect(run({ ...lrfd, demands: load(1_000, 3_000, 1.6) }).out.detail).toBeNull();
  });
});

describe("shear at the connection, 3.4.3.3", () => {
  const beam = (from_end_in: number, held_by: "fasteners" | "concealed_hanger" = "fasteners"): WoodConnectedMemberInput => ({
    nds, method: "ASD", values: sawn(150, "2x10"), nominal: "2x10", shear: { held_by, effective_depth_in: 6.5, from_end_in }, demands: load(400, 900), fastener: bolts, across_grain: "none",
  });
  it("is reduced again within five depths of the end, and not at five or more", () => {
    // 2/3 x 150 x 1.5 x 6.5 = 975; (6.5/9.25)^2 = 0.4938.
    expect(capacity(beam(46.24), "connection_shear")).toBeCloseTo(975 * (6.5 / 9.25) ** 2, 3);
    expect(capacity(beam(46.25), "connection_shear")).toBeCloseTo(975, 3);
    expect(capacity(beam(60, "concealed_hanger"), "connection_shear")).toBeCloseTo(975 * (6.5 / 9.25) ** 2, 3);
  });
  it("cites the clause by the project's edition", () => {
    const cites = (edition: string) => run({ ...beam(3), nds: { ...nds, edition } }).out.steps.flatMap((s) => s.cite.map((c) => c.text));
    expect(cites("2018").some((t) => t.includes("NDS 2018 3.4.3.3"))).toBe(true);
    expect(cites("2024").some((t) => t.includes("NDS 2024 3.4.4.1"))).toBe(true);
  });
});

describe("what stops a pass", () => {
  const incomplete = (i: unknown, why: RegExp) => {
    const { out, status, value } = run(i);
    expect(status).toBe("incomplete");
    expect([value("passes"), value("max_utilisation"), value("governing")]).toEqual([false, undefined, undefined]);
    expect(out.issues.filter((x) => x.severity === "error").map((x) => x.message).join(" ")).toMatch(why);
  };
  it("a side that isn't checked", () => {
    incomplete({ ...one, fastener: undefined }, /fastener side is not checked/);
    incomplete({ ...one, demands: load(1_000) }, /no capacity for T/);
    incomplete({ ...one, tension: pull({ goes_through: false }) }, /stop inside the member/);
    incomplete({ ...one, tension: pull({ off_center: "not_checked" }) }, /off the member's centre/);
    incomplete({ ...one, across_grain: "unreinforced" }, /across its grain/);
    // The member's own capacity isn't given from half of its checks.
    expect(run({ ...one, tension: pull({ goes_through: false }) }).r?.member).toBeNull();
  });
  it("a missing input, a size that isn't in the values, or an edition not implemented", () => {
    incomplete({ ...one, across_grain: undefined }, /across the grain/);
    incomplete({ ...one, tension: undefined }, /State one: tension .* or shear/);
    incomplete({ ...one, tension: pull({ rows: [2] }) }, /spacing between fasteners in a row/);
    incomplete({ ...one, nominal: "2x6" }, /size factor/);
    incomplete({ ...one, tension: pull({ rows: [1, 1, 1], row_spacing_in: 1.5 }) }, /do not fit/);
    expect(run({ ...one, nds: { ...nds, edition: "2015" } })).toMatchObject({ status: "refused", r: null });
  });
  it("fails on the bolts where they are the worse, and says which side", () => {
    expect(run({ ...one, demands: load(1_400, 1_000) })).toMatchObject({ status: "fails", r: { governs: "fastener" } });
  });
});

it("words a metric model's check in SI, and runs its own example", () => {
  const check = run(one).r?.checks.find((c) => c.key === "row_tear_out");
  expect(check?.words).toContain("1,000 lb vs 1,418 lb");
  // 1,000 lb = 4.45 kN; 7 in. = 178 mm.
  expect(check?.wordsMetric).toMatch(/4\.45 kN vs 6\.31 kN.*178 mm/);
  expect(check?.wordsMetric).not.toMatch(/ in\.| lb/);
  expect(run(WOOD_CONNECTED_MEMBER_EXAMPLE).status).toBe("passes");
});

test("the same elevated temperature adjustment applies to connection and beam tension", () => {
  const cool = capacity(one, "net_section");
  const warm = capacity({ ...one, sustained_temperature_f: 120 }, "net_section");
  expect(warm).toBeCloseTo(0.9 * cool, 5);
});
