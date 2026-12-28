/**
 * @jest-environment node
 *
 * What holds a roof down below its joints: panels that carry uplift and shear
 * together, bottom plates, seats, engineered members bent up, tornado loads
 * said to apply or not, and footings of any outline. Each against arithmetic
 * written out here, a published example, or a second method kept in this file.
 */
import { rigidPressureLifted } from "../src/foundation-layout/footing-engine";
import { bodySections, bodySoil, footingBody, jointForces, meetingPoint, nominalFromNails, sheathingUplift, solePlateIssues, tornadoLoads, upActions, upBearing, upBending, upJoist, type SheathingUplift, type SolePlate } from "../src/roof-uplift";

const src = "Test value";
const washer = { thicknessIn: 0.229, widthIn: 3, lengthIn: 3, edgeIn: 0.5 };
const plate: SolePlate = { walls: ["W"], load: "through_plate", washer, bolt: { diaIn: 0.625, spacingIn: 16, upLb: 2000, basis: "asd", source: src }, source: src };
const wall: SheathingUplift = {
  walls: ["W"], panel: "osb", thicknessIn: 7 / 16, g: { value: 0.55, source: src }, nominal: { plf: 1080, source: src }, rows: 2, rowSpacingIn: 3, edgeIn: 0.5, joints: "none",
  top: { upperPlate: true, sameSide: true }, base: { to: "foundation", maxSpacingIn: 16, endMinIn: 6, endMaxIn: 8, source: src }, source: src,
};

describe("panels that carry uplift with shear, SDPWS 2021 4.4.1", () => {
  it("gives the published design example's allowable uplift", () => {
    // APA System Report SR-101C, its worked example: 7/16 in. panels, two rows of 8d at 3 in., southern pine (G 0.55):
    // 540 plf allowable, x 1.08 for the framing = 583, against 570 plf of uplift. 540 allowable is 1080 nominal.
    const r = sheathingUplift(wall, "asd", plate);
    expect(r.unmet).toEqual([]);
    expect(r.plf).toBeCloseTo(540 * 1.08, 9);
    expect(570 / (r.plf ?? 0)).toBeCloseTo(0.977, 3);
  });
  it("gives the Commentary's nominal uplift from the nails", () => {
    // 2015 SDPWS Commentary, Example C4.4.1-1: Z = 82 lb, CD = 1.6, 4 nails a foot at the plate less 2 for the shear: 524 plf nominal (it rounds 131.2 to 131).
    expect(nominalFromNails({ plateFt: 4, shearFt: 2, zLb: 82, cd: 1.6 })).toBeCloseTo(131.2 * 2 * 2, 9);
    expect(Math.abs(nominalFromNails({ plateFt: 4, shearFt: 2, zLb: 82, cd: 1.6 }) - 524)).toBeLessThan(1);
    const { nominal: _, ...bare } = wall, made = sheathingUplift({ ...bare, rows: 1, rowSpacingIn: 3, edgeIn: 0.75, nails: { plateFt: 4, shearFt: 2, zLb: 82, cd: 1.6, source: src } }, "asd", plate);
    // Z is for the wall's own framing: no 1.08 on top of it.
    expect(made).toMatchObject({ unmet: [], plf: expect.closeTo(262.4, 9) });
    // All the nails taken by the shear leave none.
    expect(sheathingUplift({ ...bare, nails: { plateFt: 8, shearFt: 8, zLb: 82, cd: 1.6, source: src } }, "asd", plate).plf).toBeNull();
  });
  it("uses 2.0 for ASD and 0.65 for LRFD, and the least of a blocked joint", () => {
    const plain = { ...wall, g: { value: 0.42, source: src } };
    expect(sheathingUplift(plain, "asd", plate).plf).toBe(540);
    expect(sheathingUplift(plain, "strength", plate).plf).toBeCloseTo(702, 9);
    expect(sheathingUplift({ ...plain, joints: { blockedPlf: 800, source: src } }, "asd", plate).plf).toBe(400);
    expect(sheathingUplift({ ...plain, panel: "plywood", otherSpecies: true }, "asd", plate).plf).toBeCloseTo(486, 9);
  });
  const base = (over: object) => ({ base: { to: "foundation" as const, maxSpacingIn: 16, endMinIn: 6, endMaxIn: 8, source: src, ...over } });
  it.each<[string, Partial<SheathingUplift>, Partial<SolePlate>, RegExp]>([
    ["thin panels", { thicknessIn: 0.375 }, {}, /under 7\/16/],
    ["nails under 3 in. apart in a row", { rowSpacingIn: 2.5 }, {}, /closer than 3/],
    ["one row too near the edge", { rows: 1, edgeIn: 0.5 }, {}, /3\/4 for one row/],
    ["light framing", { g: { value: 0.41, source: src } }, {}, /under the 0.42/],
    ["the lower top plate only", { top: { upperPlate: false, sameSide: true } }, {}, /upper top plate/],
    ["ties on the other side", { top: { upperPlate: true, sameSide: false } }, {}, /twist/],
    ["bolts too far apart", {}, { bolt: { ...plate.bolt!, spacingIn: 17 } }, /over the 16 stated/],
    ["thin bolts", {}, { bolt: { ...plate.bolt!, diaIn: 0.375 } }, /under 1\/2/],
    ["a bolt within 7 diameters of the end", base({ endMinIn: 4 }), {}, /7 diameters/],
    ["the last bolt too far in", base({ endMaxIn: 9 }), {}, /over 8/],
    ["no bolts", {}, { bolt: undefined }, /bolts are not stated/],
    ["straps in place of bolts", {}, { load: "past_plate" }, /bolts are not stated/],
    ["small washers", {}, { washer: { ...washer, widthIn: 2.5 } }, /under 3 x 3/],
    ["one row under 3 in. at the member both stories meet on", { base: { to: "common_member", rows: 1, spacingIn: 2.5 } }, {}, /4.4.1.7/],
    ["two rows under 6 in. there", { base: { to: "common_member", rows: 2, spacingIn: 4 } }, {}, /6 for two/],
  ])("is not met with %s", (_, over, sole, words) => { expect(sheathingUplift({ ...wall, ...over } as SheathingUplift, "asd", { ...plate, ...sole } as SolePlate).unmet.join("; ")).toMatch(words); });
});

describe("a bottom plate across its grain", () => {
  it("passes only the standard's own detail, never a stress", () => {
    expect(solePlateIssues(plate)).toEqual([]);
    expect(solePlateIssues({ load: "past_plate" })).toEqual([]);
    expect(solePlateIssues({ load: "through_plate" }).join()).toMatch(/3.8.2/);
    for (const [over, words] of [[{ thicknessIn: 0.2 }, /under 0.229/], [{ lengthIn: 2 }, /3 x 3/], [{ edgeIn: 0.75 }, /more than 1\/2/], [{ slot: { overIn: 0.25, lengthIn: 1.5, cutWasher: true } }, /slots/], [{ slot: { overIn: 0.1875, lengthIn: 2, cutWasher: true } }, /slots/], [{ slot: { overIn: 0.1875, lengthIn: 1.75, cutWasher: false } }, /cut washer/]] as const) expect(solePlateIssues({ load: "through_plate", washer: { ...washer, ...over } }).join()).toMatch(words);
  });
});

describe("seats", () => {
  const seat = { lengthIn: 3, widthIn: 3, endIn: 6, seats: 1, fcPerp: 425, kind: "washer" };
  it("bears on the net area, with Cb away from the end", () => {
    // 3 x 3 less a 0.6875 in. hole = 8.629 in2; Cb = 3.375 / 3 = 1.125; 2,000 lb.
    const c = upBearing(2000, { ...seat, holeIn: 0.6875 });
    expect(c.demand).toBeCloseTo(2000 / (9 - (Math.PI * 0.6875 ** 2) / 4), 9);
    expect(c.capacity).toBeCloseTo(425 * 1.125, 9);
  });
  it("takes no Cb near an end or on a long seat, and a round washer's own area", () => {
    expect(upBearing(100, { ...seat, endIn: 2.99 }).capacity).toBe(425);
    expect(upBearing(100, { ...seat, lengthIn: 6 }).capacity).toBe(425);
    expect(upBearing(100, { ...seat, round: true }).demand).toBeCloseTo(100 / (Math.PI * 2.25), 9);
    expect(upBearing(100, { ...seat, lengthIn: 1, widthIn: 1, holeIn: 2 }).ratio).toBeNull();
  });
});

describe("engineered members bent up", () => {
  const a = upActions({ lengthIn: 144, pli: 5, points: [] }), sec = { thicknessIn: 3.5, depthIn: 11.875, plies: 1 };
  const made = { momentLbFt: 2000, shearLb: 900, reactionLb: 700, unbracedFt: 4, webStiffeners: "fitted" as const, source: src };
  it("compares an I-joist only with its maker's own upside-down values", () => {
    // 60 plf over 12 ft: M = 60 x 144 / 8 = 1,080 lb-ft, V = 360 lb.
    const c = upJoist(a, 360, 144, made, 48, undefined);
    expect(c.map((x) => [x.what, x.ratio])).toEqual([["bending_up", expect.closeTo(0.54, 6)], ["shear", expect.closeTo(0.4, 6)], ["reaction", expect.closeTo(360 / 700, 6)], ["brace", 1]]);
    expect(upJoist(a, 360, 144, undefined, 48, undefined)[0]).toMatchObject({ ratio: null, why: expect.stringMatching(/maker/) });
    // Its flange is free further than the maker allows, or nobody says.
    expect(upJoist(a, 360, 144, made, 60, undefined).find((x) => x.what === "brace")!.ratio).toBe(1.25);
    expect(upJoist(a, 360, 144, made, undefined, undefined).find((x) => x.what === "brace")!.ratio).toBeNull();
    expect(upJoist(a, 360, 144, made, 0, 240).find((x) => x.what === "deflection_up")!.why).toBe("state its EI");
  });
  it("takes the less of CL and CV, and both when CV is over 1", () => {
    const v = { fb: 2400, fv: 200, emin: 900_000, cd: 1.6 }, cap = (cv: number, brace: number) => upBending(a, 144, sec, { ...v, cv }, brace, undefined)[0]!.capacity!;
    expect(cap(0.9, 0)).toBeCloseTo(2400 * 1.6 * 0.9, 6);
    const free = cap(1, 144);
    expect(free).toBeLessThan(2400 * 1.6);
    expect(cap(0.999, 144)).toBeCloseTo(free, 6);
    expect(cap(1.05, 0)).toBeCloseTo(2400 * 1.6 * 1.05, 6);
  });
});

describe("whether tornado loads apply, ASCE 7-22 32.1.1 and 32.5.2", () => {
  const site = { riskCategory: "III" as const, speedMph: 120, exposure: "C" as const }, at = (speedMph?: number, prone = true) => ({ prone, ...(speedMph === undefined ? {} : { speedMph }), source: src });
  it.each([
    ["ASCE 7-16", "2016", { ...site, tornado: at(200) }, "none"], ["no site", "2022", undefined, "unknown"], ["Risk Category II", "2022", { ...site, riskCategory: "II" as const }, "not_required"],
    ["nothing said", "2022", site, "unknown"], ["outside the region", "2022", { ...site, tornado: at(undefined, false) }, "not_required"], ["no tornado speed", "2022", { ...site, tornado: at() }, "unknown"],
    ["under 60 mph", "2022", { ...site, speedMph: 95, tornado: at(59) }, "not_required"], ["under 0.6 V in C", "2022", { ...site, tornado: at(71) }, "not_required"], ["at 0.6 V in C", "2022", { ...site, tornado: at(72) }, "required"],
    ["at 0.5 V in B", "2022", { ...site, exposure: "B" as const, tornado: at(60) }, "required"], ["under 0.67 V in D", "2022", { ...site, exposure: "D" as const, tornado: at(80) }, "not_required"],
  ] as const)("%s", (_, edition, s, state) => { expect(tornadoLoads(edition, s).state).toBe(state); });
});

describe("a footing of any outline on soil that only pushes", () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const body = (...o: (readonly { x: number; y: number }[])[]) => { const b = footingBody(o.map((outline, i) => ({ id: `${i}`, outline, psf: 150 }))); if ("refused" in b) throw new Error(b.refused); return b; };
  /** A second method: thousands of springs that let go in tension, settled by Newton steps on the plate's three movements. It shares nothing with the module. */
  const springs = (inside: (x: number, y: number) => boolean, box: readonly [number, number, number, number], load: number, at: { x: number; y: number }) => {
    const n = 240, dx = (box[2] - box[0]) / n, dy = (box[3] - box[1]) / n, cells: [number, number][] = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = box[0] + (i + 0.5) * dx, y = box[1] + (j + 0.5) * dy; if (inside(x, y)) cells.push([x, y]); }
    let u = [load / (cells.length * dx * dy), 0, 0];
    const solve = (m: number[][], v: number[]) => { const a = m.map((r, i) => [...r, v[i]!]); for (let i = 0; i < 3; i++) { let p = i; for (let k = i; k < 3; k++) if (Math.abs(a[k]![i]!) > Math.abs(a[p]![i]!)) p = k; [a[i], a[p]] = [a[p]!, a[i]!]; for (let k = 0; k < 3; k++) if (k !== i) { const f = a[k]![i]! / a[i]![i]!; for (let c = i; c < 4; c++) a[k]![c]! -= f * a[i]![c]!; } } return a.map((r, i) => r[3]! / r[i]!); };
    for (let t = 0; t < 200; t++) {
      const k = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], r = [load, load * at.x, load * at.y];
      for (const [x, y] of cells) { const q = u[0]! + u[1]! * x + u[2]! * y; if (q <= 0) continue; const s = [1, x, y]; for (let a = 0; a < 3; a++) { r[a]! -= q * s[a]! * dx * dy; for (let b = 0; b < 3; b++) k[a]![b]! += s[a]! * s[b]! * dx * dy; } }
      const d = solve(k, r); u = u.map((v, i) => v + 0.5 * d[i]!);
    }
    const q = cells.map(([x, y]) => u[0]! + u[1]! * x + u[2]! * y);
    return { max: Math.max(...q), contact: q.filter((v) => v > 0).length / cells.length };
  };
  it("agrees with the footing module's rectangle, flat, lifted one way and both ways", () => {
    for (const [ex, ey] of [[0, 0], [0.3, 0.1], [1.2, 0], [1.1, 0.7], [1.6, 1.1]] as const) {
      const mine = bodySoil(body(rect(0, 0, 5, 3)), 6000, { x: 2.5 + ex, y: 1.5 + ey })!, theirs = rigidPressureLifted(6000, 6000 * ex, 6000 * ey, 5, 3)!;
      expect(mine.max).toBeCloseTo(theirs.max, 2);
      expect(mine.contact).toBeCloseTo(theirs.contact, 4);
      expect(mine.under().lb).toBeCloseTo(6000, 4);
    }
    // Lifted one way, by hand: 0.6 ft from the edge of 3 ft, so 1.8 ft pressed: 2 x 1000 / (1.8 x 1) = 1,111 psf.
    expect(bodySoil(body(rect(0, 0, 3, 1)), 1000, { x: 2.4, y: 0.5 })).toMatchObject({ max: expect.closeTo(1111.1, 1), contact: expect.closeTo(0.6, 6) });
  });
  it("agrees with a bed of springs under an L", () => {
    const L = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 6 }, { x: 0, y: 6 }], b = body(L);
    expect(b.area).toBeCloseTo(24, 9);
    // (16 x 4 + 8 x 1) / 24 = 3, (16 x 1 + 8 x 4) / 24 = 2.
    expect([b.centre.x, b.centre.y]).toEqual([expect.closeTo(3, 9), expect.closeTo(2, 9)]);
    for (const at of [{ x: 3.4, y: 1.9 }, { x: 6, y: 1.2 }]) {
      const mine = bodySoil(b, 9000, at)!, other = springs((x, y) => y < 2 || x < 2, [0, 0, 8, 6], 9000, at);
      expect(mine.contact).toBeCloseTo(other.contact, 2);
      expect(Math.abs(mine.max / other.max - 1)).toBeLessThan(0.02);
      expect([mine.under().lb, mine.under().x, mine.under().y]).toEqual([expect.closeTo(9000, 3), expect.closeTo(9000 * at.x, 2), expect.closeTo(9000 * at.y, 2)]);
    }
  });
  it("tips when the load leaves it, and says how near that is", () => {
    const b = body(rect(0, 0, 4, 2));
    expect(bodySoil(b, 1000, { x: 3, y: 1 })!.out).toBeCloseTo(0.5, 9);
    expect(bodySoil(b, 1000, { x: 4.1, y: 1 })).toMatchObject({ stands: false, contact: 0 });
    expect(bodySoil(b, 0, { x: 2, y: 1 })!.stands).toBe(false);
  });
  it("counts what two footings share once, and refuses what it can't cut", () => {
    // 8 x 2 and 2 x 6 sharing 2 x 2: 16 + 12 - 4 = 24 ft2, 3,600 lb.
    const b = body(rect(0, 0, 8, 2), rect(0, 0, 2, 6));
    expect(b.area).toBeCloseTo(24, 9);
    expect(b.weight).toBeCloseTo(3600, 6);
    expect(b.centre.x).toBeCloseTo(3, 9);
    expect(meetingPoint(rect(0, 0, 8, 2), rect(0, 0, 2, 6))).toEqual({ x: expect.closeTo(1, 9), y: expect.closeTo(1, 9) });
    expect(meetingPoint(rect(0, 0, 4, 2), rect(4, 1, 6, 5))).toEqual({ x: expect.closeTo(4, 9), y: expect.closeTo(1.5, 9) });
    expect(meetingPoint(rect(0, 0, 4, 2), rect(5, 0, 6, 2))).toBeNull();
    expect(footingBody([rect(0, 0, 4, 4), rect(1, 1, 5, 5), rect(2, 2, 6, 6)].map((outline, i) => ({ id: `${i}`, outline, psf: 1 })))).toHaveProperty("refused");
  });
  it("finds what a joint between two footings carries, one side as a free body", () => {
    // Two 4 x 2 ft footings end to end, 1,200 lb each, and 1,200 lb down 1 ft from the far end: 3,600 lb at x = (2,400 x 4 + 1,200 x 1) / 3,600 = 3.
    // One foot off the middle of 8: 450 plf x (1 + 0.1875 u) at u from the joint. Left of it: soil 450 x (4 + 0.1875 x 8) = 2,475 up; V = 2,475 - 1,200 - 1,200 = 75.
    // M = 450 x (8 + 0.1875 x 64 / 3) - 1,200 x 2 - 1,200 x 3 = 5,400 - 6,000 = 600.
    const b = body(rect(0, 0, 4, 2), rect(4, 0, 8, 2)), load = [{ part: "0", x: 1, y: 1, up: -1200 }], soil = bodySoil(b, 3600, { x: 3, y: 1 })!, here = { x: 4, y: 1 };
    const plain = jointForces(b, soil, new Set(["0"]), load, [], here, 3600, 1, 0.5);
    expect([plain.shear, plain.moment]).toEqual([expect.closeTo(75, 3), expect.closeTo(600, 3)]);
    // From the other side it is the same joint.
    const other = jointForces(b, soil, new Set(["1"]), load, [], here, 3600, 1, 0.5);
    expect([other.shear, other.moment]).toEqual([expect.closeTo(75, 3), expect.closeTo(600, 3)]);
    // 100 lb pushed each way at the base crosses it whole, at half its 1 ft depth: V = hypot(75, 100) = 125, M = 600 + 50.
    const push = [{ part: "0", x: 100, y: 0, lever: 0 }, { part: "1", x: -100, y: 0, lever: 0 }], pushed = jointForces(b, soil, new Set(["0"]), load, push, here, 3600, 1, 0.5);
    expect([pushed.shear, pushed.moment]).toEqual([expect.closeTo(125, 3), expect.closeTo(650, 3)]);
  });
  it("finds its own bending where it gathers its weight to a pull", () => {
    // 10 x 2 ft at 150 psf weighs 3,000 lb; pulled 3,000 less a hair at the middle, it hangs: M = w L² / 8 = 300 x 100 / 8 = 3,750 lb-ft, top pulled; V = 1,500.
    const b = body(rect(0, 0, 10, 2)), pull = [{ x: 5, y: 1, up: 2999.99 }], s = bodySections(b, bodySoil(b, 0.01, { x: 5, y: 1 })!, pull, { x: 1, y: 0 }, 1);
    expect(s.hog).toBeCloseTo(3750, 0);
    expect(s.sag).toBeLessThan(0.1);
    expect(s.shear).toBeCloseTo(1500, 0);
    // Pressed at both ends and not lifted at all: 1,000 lb down at each quarter. Soil 200 plf more: M under a load = 200 x 2.5² / 2 = 625, at the middle 200 x 12.5 - 1000 x 2.5 = 0.
    const down = [{ x: 2.5, y: 1, up: -1000 }, { x: 7.5, y: 1, up: -1000 }], t = bodySections(b, bodySoil(b, 5000, { x: 5, y: 1 })!, down, { x: 1, y: 0 }, 1);
    expect(t.sag).toBeCloseTo(625, 2);
    expect(t.hog).toBeLessThan(0.01);
    // A couple put on evenly is balanced at the far end.
    const c = bodySections(b, bodySoil(b, 3000, { x: 5.5, y: 1 })!, [], { x: 1, y: 0 }, 1, 1500);
    expect(Math.max(c.hog, c.sag)).toBeLessThan(400);
  });
});
