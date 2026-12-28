/**
 * @jest-environment node
 *
 * Shear walls with openings, by hand: SDPWS-2021 Table 4.3.5.6 for the perforated wall's factor, and APA form T555's
 * worked example for force transfer around openings.
 */
import { cantileverDeflection, diaphragmDeflection, type SdpwsDiaphragm } from "../src/lateral/sdpws";
import { collectorAlong, ftaoGoverning, ftaoWall, openingFactor, perforatedWall, segmentOverturning } from "../src/lateral";

describe("the perforated wall (SDPWS 4.3.5.6)", () => {
  // Table 4.3.5.6: percent full-height sheathing, percent openings, Co.
  it.each([[10, 90, 0.36], [20, 40, 0.71], [30, 60, 0.48], [40, 60, 0.45], [50, 30, 0.71], [60, 20, 0.83], [80, 20, 0.71], [90, 10, 0.83], [100, 0, 1], [10, 30, 1]])("%i%% full height, %i%% openings: %f", (full, open, co) => {
    expect(openingFactor(100, open, full)).toBeCloseTo(co, 2);
  });
  it("a 20 ft wall 8 ft high with a 4 x 4 window: Co, the lengths and the effective length by hand", () => {
    const w = perforatedWall(20, 8, [{ u0: 8, u1: 12, sill: 3, head: 7 }], true);
    if (!w.ok) throw new Error(w.why);
    // Awall 160, Ao 16, Afhs 128: 160 / (48 + 128).
    expect(w.co).toBeCloseTo(160 / 176, 9);
    expect(w.sumB).toBe(16);
    expect(w.effectiveFt).toBeCloseTo((160 / 176) * 16, 9);
  });
  it("a segment over 2:1 counts 2b/h of its length, and one over 3.5:1 nothing but its area stays in Co", () => {
    const w = perforatedWall(20, 8, [{ u0: 3, u1: 6, sill: 0, head: 7 }, { u0: 8, u1: 12, sill: 3, head: 7 }], true);
    if (!w.ok) throw new Error(w.why);
    expect(w.pieces.map((p) => p.counts)).toEqual([3 * (6 / 8), 0, 8]);
    expect(w.co).toBeCloseTo(160 / (3 * (21 + 16) + 13 * 8), 9);
  });
  it("is refused over 20 ft, with no segment at an end, and with no opening", () => {
    const o = [{ u0: 8, u1: 12, sill: 3, head: 7 }];
    expect(perforatedWall(20, 20.5, o, true)).toMatchObject({ ok: false, why: expect.stringContaining("at most 20 ft") });
    expect(perforatedWall(20, 8, [{ u0: 0, u1: 4, sill: 3, head: 7 }], true)).toMatchObject({ ok: false, why: expect.stringContaining("at each end") });
    expect(perforatedWall(20, 8, [{ u0: 2, u1: 6, sill: 3, head: 7 }], true).ok).toBe(false); // 4:1 at the start
    expect(perforatedWall(20, 8, [{ u0: 3, u1: 6, sill: 3, head: 7 }], false).ok).toBe(false); // 2.67:1 unblocked
    expect(perforatedWall(20, 8, [], true).ok).toBe(false);
  });
  it("its end chords take V h / (Co Σb), Eq. 4.3-8", () => {
    const r = segmentOverturning({ shear: 4000, heightMm: 2438.4, lengthMm: 6096, offsetMm: 0, dead: { force: 0, moment: 0 }, deadFactor: 0, coupleArmMm: 4433.4545 });
    expect(r.ok && r.couple).toBeCloseTo((4000 * 2438.4) / 4433.4545, 6);
  });
});

describe("force transfer around openings: APA T555's example", () => {
  const openings = [{ u0: 4, u1: 10, sill: 4, head: 6.67 }, { u0: 14, u1: 16, sill: 4, head: 6.67 }];
  const w = ftaoWall(19.5, 8, openings, true);
  const V = 3750;
  if (!w.ok) throw new Error(w.why);
  it("hold-down 1,538 lb and 288 plf above and below", () => {
    expect(w.holdDown * V).toBeCloseTo(1538, 0);
    expect(Math.abs(w.bandShear * V - 288)).toBeLessThan(1.5);
  });
  it("straps 865, 865, 308 and 269 lb", () => {
    const got = w.straps.map((s) => s.force * V);
    [865, 865, 308, 269].forEach((f, i) => expect(Math.abs((got[i] as number) - f)).toBeLessThan(2));
  });
  it("piers 337, 388 and 244 plf, corner zones 120, 95 and 167 plf", () => {
    [337, 388, 244].forEach((f, i) => expect(Math.abs((w.piers[i]?.shear as number) * V - f)).toBeLessThan(2));
    [120, 95, 167].forEach((f, i) => expect(Math.abs((w.piers[i]?.corner as number) * V - f)).toBeLessThan(2));
    // The piers carry the whole force.
    expect(w.piers.reduce((t, p) => t + p.shear * (p.u1 - p.u0), 0)).toBeCloseTo(1, 9);
    expect(ftaoGoverning(w)).toMatchObject({ where: "pier 2" });
  });
  it("refuses what it does not describe", () => {
    const why = (o: typeof openings, L = 19.5, blocked = true) => { const r = ftaoWall(L, 8, o, blocked); return r.ok ? null : r.why; };
    expect(why([{ u0: 4, u1: 7, sill: 0, head: 6.67 }])).toMatch(/reaches the floor/);
    expect(why([{ u0: 4, u1: 7, sill: 3, head: 8 }])).toMatch(/reaches the top/);
    expect(why([openings[0]!, { ...openings[1]!, head: 6 }])).toMatch(/different head or sill/);
    expect(why([{ u0: 1.5, u1: 7, sill: 4, head: 6.67 }])).toMatch(/under 2 ft/);
    expect(why([{ u0: 0, u1: 7, sill: 4, head: 6.67 }])).toMatch(/pier at each end/);
    expect(why([{ u0: 2, u1: 7, sill: 1, head: 7 }], 19.5, false)).toMatch(/over 2:1/);
    expect(why([])).toMatch(/no opening/);
  });
});

describe("diaphragm and collector statics", () => {
  const deck: SdpwsDiaphragm = { panel: "WSP", thicknessIn: 0.47, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 24, g: { value: 0.5, source: "test" }, nominal: { x: { plf: 600, ga: 9, source: "test" } }, chord: { areaIn2: 16.5, ePsi: 1.4e6, source: "test" }, splices: [] };
  it("Eq. 4.2-2 against beam theory: a cantilever's bending is 9.6 times a simple span's for the same load", () => {
    // wL⁴/8EI against 5wL⁴/384EI; v is wL/W at the support, against wL/2W.
    const c = cantileverDeflection(deck, { dir: "x", vPlf: 200, lFt: 12, wFt: 24 });
    const s = diaphragmDeflection(deck, { dir: "x", vPlf: 100, lFt: 12, wFt: 24 });
    if (!c.ok || !s.ok) throw new Error("deflection");
    expect(c.bending / s.bending).toBeCloseTo(9.6, 9);
    expect(c.shear / s.shear).toBeCloseTo(4, 9);
    expect(c.bending).toBeCloseTo((3 * 200 * 12 ** 3) / (1.4e6 * 16.5 * 24), 12);
  });
  it("names what is missing, splices whose place from the free end is not stated included", () => {
    expect(cantileverDeflection({ ...deck, splices: [{ xFt: 4, slipIn: 0.02 }] }, { dir: "x", vPlf: 1, lFt: 1, wFt: 1 })).toMatchObject({ ok: false, missing: [expect.stringContaining("free end")] });
  });
  it("a collector across a gap: the strut carries what the pieces hand in", () => {
    // 1,000 along two 5 m pieces with a 2 m gap; the wall is the first 5 m. 500 crosses the gap.
    expect(collectorAlong(1000, [[0, 5000], [7000, 12000]], [{ t0: 0, t1: 5000, share: 1 }])).toEqual({ force: 500, at: 5000 });
    expect(collectorAlong(1000, [], [])).toBeNull();
  });
});
