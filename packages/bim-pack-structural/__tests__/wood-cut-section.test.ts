/**
 * @jest-environment node
 *
 * A sawn member at a hole or a notch, against hand arithmetic. A 2x10 is 1.5 x 9.25 in.
 */
import { compressionNotchShear, netSectionOf, runWoodCutSection, tensionNotchShear, WOOD_CUT_SECTION_EXAMPLE, type WoodCutSectionInput } from "../src";

const run = (i: unknown) => {
  const out = runWoodCutSection(i);
  const value = (k: string) => out.values.find((v) => v.key === k)?.value;
  return { out, value, status: value("status"), errors: out.issues.filter((x) => x.severity === "error").map((x) => x.message).join(" | ") };
};
const base = WOOD_CUT_SECTION_EXAMPLE;
const only = (cut: WoodCutSectionInput["cuts"][number], o: Partial<WoodCutSectionInput> = {}): WoodCutSectionInput => ({ ...base, ...o, cuts: [cut] });
const drain = { kind: "hole", id: "H", at_in: 84, height_in: 2.5, length_in: 2.5, round: true, from_bottom_in: 3.375, prescriptive: "within" } as const;
const seat = { kind: "notch", id: "N", edge: "bottom", place: "end", at_in: 1.75, depth_in: 1.5, length_in: 3.5, past_support_in: 0 } as const;

describe("the net section", () => {
  it("a hole on the middle takes b h³/12 off the inertia", () => {
    const n = netSectionOf(1.5, 9.25, [[3.375, 5.875]]);
    // 1.5 (9.25³ - 2.5³)/12 = 98.932 - 1.953.
    expect(n?.inertiaIn4).toBeCloseTo(96.98, 2);
    expect(n?.sTop).toBeCloseTo(96.979 / 4.625, 3);
    expect(n?.neutralFromBottomIn).toBeCloseTo(4.625, 9);
  });
  it("a hole off the middle moves the neutral axis", () => {
    // Left: 0 to 2 and 4 to 9.25. Centroid (2 x 1 + 5.25 x 6.625)/7.25 = 5.0733.
    const n = netSectionOf(1.5, 9.25, [[2, 4]]);
    expect(n?.neutralFromBottomIn).toBeCloseTo(5.0733, 3);
    const I = 1.5 * (2 ** 3 / 12 + 2 * (5.0733 - 1) ** 2 + 5.25 ** 3 / 12 + 5.25 * (6.625 - 5.0733) ** 2);
    expect(n?.inertiaIn4).toBeCloseTo(I, 1);
    expect(n?.sBottom).toBeCloseTo(I / 5.0733, 1);
  });
  it("nothing is left of a member cut through", () => expect(netSectionOf(1.5, 9.25, [[0, 5], [4, 9.25]])).toBeNull());
});

describe("strength at a cut", () => {
  it("bending at a hole at midspan, dead plus live", () => {
    // 73.3 plf over 14 ft: 73.3 x 14²/8 = 1,795.85 lb-ft = 21,550 lb-in. S = 20.969: 1,027.7 psi. Fb' = 1,000 x 1.1 x 1.15 = 1,265.
    expect(run(only(drain)).value("utilisation_bending_H")).toBeCloseTo(21_550.2 / 20.969 / 1265, 3);
    expect(run(only(drain)).status).toBe("passes");
  });
  it("shear at an end notch on the tension face", () => {
    // dn 7.75: 2/3 x 150 x 1.5 x 7.75 x (7.75/9.25)² = 816.03 lb, and the reaction is 513.1 lb.
    expect(tensionNotchShear(150, 1.5, 9.25, 7.75)).toBeCloseTo(816.03, 1);
    expect(run(only(seat)).value("utilisation_shear_N")).toBeCloseTo(513.1 / 816.03, 3);
  });
  it("shear at an end notch on the compression face", () => {
    // e 2: d - (1.5/7.75) x 2 = 8.8629.
    expect(compressionNotchShear(150, 1.5, 9.25, 7.75, 2)).toBeCloseTo(150 * 8.8629, 1);
    expect(compressionNotchShear(150, 1.5, 9.25, 7.75, 10)).toBeCloseTo(150 * 7.75, 6);
  });
  it("a top notch over a support beside an overhang is on the tension face", () => {
    // 73.3 plf, 14 ft span and 2 ft overhang: M = 1,759.2 lb-in over the support, V = 513.1 + 1,759.2/168 = 523.57 lb on the span side.
    const over = run(only({ ...seat, edge: "top", at_in: 168 }, { length_in: 192 }));
    expect(over.value("utilisation_shear_N")).toBeCloseTo(523.57 / 816.03, 3);
    // A seat inset by a quarter inch has just 0.191 lb-in negative moment but still carries 513 lb of shear.
    const short = run(only({ ...seat, edge: "top", at_in: 168 }, { length_in: 168.25 }));
    expect(short.value("utilisation_shear_N")).toBeCloseTo(513.1 / 816.03, 3);
  });
  it("two cuts that overlap along the member take wood from one section", () => {
    const both = run({ ...base, cuts: [drain, { ...drain, id: "H2", at_in: 85, height_in: 1, length_in: 1, from_bottom_in: 7 }] });
    expect(both.out.detail?.rows[0]?.solidIn).toBeCloseTo(9.25 - 3.5, 9);
  });
});

describe("what the standard doesn't allow or doesn't settle", () => {
  it("an end notch over a quarter of the depth fails, whatever it carries", () => {
    const r = run(only({ ...seat, depth_in: 2.5 }));
    expect([r.status, r.errors]).toEqual(["fails", expect.stringMatching(/at most a quarter of the depth, 2.31 in/)]);
  });
  it("an interior notch: outer thirds, a sixth of the depth, and none on the tension side of thick lumber", () => {
    const mid = { kind: "notch", id: "N", edge: "top", place: "interior", at_in: 84, depth_in: 1, length_in: 2 } as const;
    expect(run(only(mid)).errors).toMatch(/middle third/);
    expect(run(only({ ...mid, at_in: 40 })).status).toBe("passes");
    expect(run(only({ ...mid, at_in: 40, depth_in: 1.6 })).errors).toMatch(/a sixth/);
    const thick = { nominal: "4x10", values: { ...base.values, size_factors: { "4x10": { fb: 1.2, fc: 1 } } } };
    expect(run(only({ ...mid, at_in: 40, edge: "bottom" }, thick)).errors).toMatch(/tension side/);
  });
  it("a hole past the prescriptive limits, never judged, or not round is never a pass", () => {
    expect(run(only({ ...drain, prescriptive: "over" }))).toMatchObject({ status: "incomplete", errors: expect.stringMatching(/no method for splitting/) });
    expect(run(only({ ...drain, prescriptive: "not_judged" })).status).toBe("incomplete");
    expect(run(only({ ...drain, round: false })).status).toBe("incomplete");
  });
  it("cites the 2024 numbers under the 2024 NDS, with the same answer", () => {
    const now = run(only(seat, { nds: { edition: "2024", source_reference: "test record" } }));
    expect(now.value("utilisation_shear_N")).toBe(run(only(seat)).value("utilisation_shear_N"));
    expect(JSON.stringify(now.out)).toContain("NDS 2024 3.4.3.1");
    expect(JSON.stringify(now.out)).not.toContain("NDS 2018 ");
  });
  it("asks for what isn't stated", () => {
    expect(run({ ...base, cut_source: undefined }).errors).toMatch(/where the cuts come from/);
    expect(run(only({ ...seat, past_support_in: undefined })).errors).toMatch(/past the support/);
  });
});
