// SPDX-License-Identifier: Apache-2.0
/**
 * The floor framing engine against floors worked out by hand. Every expected
 * number below is derived in the comment beside it from the stated sizes
 * (2x10 dressed 1.5 x 9.25 in., 16 in. on centre), not read back from the code.
 */
import { describe, expect, it } from "@jest/globals";
import { floorCutList, floorSchedule, frameFloor, memberCorners, type FloorFramingInput, type FloorStock } from "../src/wood-floor/floor-framing-members";

const IN = 25.4;
const FT = 304.8;
const x2x10: FloorStock = { label: "2x10", widthMm: 1.5 * IN, depthMm: 9.25 * IN, plies: 1, kind: "sawn" };
const g3x2x10: FloorStock = { label: "3-2x10", widthMm: 1.5 * IN, depthMm: 9.25 * IN, plies: 3, kind: "sawn" };
const post4x4: FloorStock = { label: "4x4", widthMm: 3.5 * IN, depthMm: 3.5 * IN, plies: 1, kind: "sawn" };
const rect = (u: number, v: number) => [{ x: 0, y: 0 }, { x: u, y: 0 }, { x: u, y: v }, { x: 0, y: v }];
const wall = (id: string, u0: number, u1: number, v0: number, v1: number) => ({ id, bears: true, footprint: [{ x: u0, y: v0 }, { x: u1, y: v0 }, { x: u1, y: v1 }, { x: u0, y: v1 }] });

const base = (over: Partial<FloorFramingInput> = {}): FloorFramingInput => ({
  outline: rect(16 * FT, 12 * FT),
  joist: x2x10, rim: x2x10, spacingMm: 16 * IN, layoutFrom: "min",
  // 2x6 bearing walls (5.5 in.) under both joist ends.
  supports: [wall("wW", 0, 5.5 * IN, 0, 12 * FT), wall("wE", 16 * FT - 5.5 * IN, 16 * FT, 0, 12 * FT)],
  girders: [], openings: [], blockingAtSupports: false, blockingRows: [], bridgingRows: [], overrides: {},
  ...over,
});
const r1 = (v: number) => Math.round(v * 10) / 10;
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.11);

describe("a plain 16 x 12 ft floor", () => {
  const r = frameFloor(base());

  it("frames rims across the joist ends and bands between them", () => {
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    const rims = r.members.filter((m) => m.role === "rim_joist");
    const bands = r.members.filter((m) => m.role === "band_joist");
    // Rims run through the full 12 ft = 3657.6 mm; bands butt between them: 16 ft - 2 x 1.5 in. = 4800.6 mm.
    expect(rims.map((m) => m.lengthMm)).toEqual([3657.6, 3657.6]);
    expect(bands.map((m) => m.lengthMm)).toEqual([4800.6, 4800.6]);
  });

  it("lays 8 joists at 16 in. from the low edge, each bearing on both walls", () => {
    const joists = r.members.filter((m) => m.role === "joist");
    // 12 ft / 16 in. = 9 spaces: lines at 16, 32 ... 128 in. (the 9th falls on the far edge, where the band is).
    expect(joists).toHaveLength(8);
    near((joists[0]?.v0 ?? 0) + 0.75 * IN, 16 * IN);
    // Cut between the rims: 4800.6 mm. Bearing centres at the middle of each 5.5 in. wall's top, the near one
    // starting under the rim: (0 + 139.7) / 2 = 69.85 and 4876.8 - 69.85 = 4806.95, so the span is 4737.1 mm.
    for (const j of joists) {
      expect(j.lengthMm).toBe(4800.6);
      expect(j.bearsOn).toEqual(["wW", "wE"]);
      near(j.spanMm ?? 0, 4737.1);
      expect(j.z0).toBeCloseTo(-9.25 * IN, 6);
      expect(j.z1).toBe(0);
    }
    expect(joists.map((j) => j.key)).toEqual(["J1:wW>wE", "J2:wW>wE", "J3:wW>wE", "J4:wW>wE", "J5:wW>wE", "J6:wW>wE", "J7:wW>wE", "J8:wW>wE"]);
  });

  it("looks past supports under the rims alone to find a seat under either end", () => {
    const end = 16 * FT;
    const rims = [wall("near", 0, 1.5 * IN, 0, 12 * FT), wall("far", end - 1.5 * IN, end, 0, 12 * FT)];
    const seats = [wall("left", 1.5 * IN, 3 * IN, 0, 12 * FT), wall("right", end - 3 * IN, end - 1.5 * IN, 0, 12 * FT)];
    const joist = (supports: FloorFramingInput["supports"]) => frameFloor(base({ supports })).members.find((m) => m.role === "joist");
    expect(joist(rims)).toMatchObject({ ends: ["none", "none"], bearingMm: [0, 0] });
    expect(joist([...rims, ...seats])).toMatchObject({ bearsOn: ["left", "right"], ends: ["seat", "seat"], bearingMm: [38.1, 38.1] });
  });

  it("lays from the high edge when asked, with the same count", () => {
    const hi = frameFloor(base({ layoutFrom: "max" })).members.filter((m) => m.role === "joist");
    expect(hi).toHaveLength(8);
    // The first line is 16 in. down from 12 ft: 128 in.
    near((hi[0]?.v0 ?? 0) + 0.75 * IN, 128 * IN);
  });

  it("schedules and cuts by size, role and length", () => {
    const schedule = floorSchedule(r.members);
    expect(schedule.map((s) => `${s.role} ${s.size} x${s.count}`)).toEqual(["joist 2x10 x8", "rim_joist 2x10 x2", "band_joist 2x10 x2"]);
    // 8 x 4800.6 = 38404.8 mm of joists.
    expect(schedule[0]?.totalLengthMm).toBe(38404.8);
    expect(floorCutList(r.members).find((c) => c.role === "joist")).toEqual({ size: "2x10", role: "joist", lengthMm: 4801, count: 8 });
  });
});

describe("a girder on posts and a framed opening", () => {
  const girders = [{ id: "G1", atU: 8 * FT, stock: g3x2x10, postsAt: [0, 6 * FT, 12 * FT], post: post4x4, postBaseZ: -8 * FT }];
  const openings = [{ id: "O1", u0: 10 * FT, u1: 14 * FT, v0: 4 * FT, v1: 7 * FT, headerPlies: 2, trimmerPlies: 2 }];
  const r = frameFloor(base({ girders, openings }));
  const of = (role: string) => r.members.filter((m) => m.role === role);

  it("is complete", () => {
    expect(r.findings.filter((f) => f.severity === "error" || f.incomplete)).toEqual([]);
  });

  it("cuts every joist over the girder and keeps its id from its line and supports", () => {
    const j1 = of("joist").filter((m) => m.key.startsWith("J1:"));
    expect(j1.map((m) => m.key)).toEqual(["J1:wW>G1", "J1:G1>wE"]);
    // Rim inside face 38.1 to the girder centre 2438.4: 2400.3 mm; spans 2438.4 - 69.85 = 2368.55.
    expect(j1.map((m) => m.lengthMm)).toEqual([2400.3, 2400.3]);
    near(j1[0]?.spanMm ?? 0, 2368.55);
  });

  it.each([0, 1, 6 * 12, 6 * 12 + 1])("rejects a fourth post at %i inches overlapping another after placement", (at) => {
    const result = frameFloor(base({ girders: [{ ...girders[0]!, postsAt: [0, 6 * FT, 12 * FT, at * IN] }] }));
    expect(result.findings).toContainEqual(expect.objectContaining({ code: "post-overlap", incomplete: true }));
    expect(result.members.filter((m) => m.role === "post")).toHaveLength(3);
    expect(result.members.filter((m) => m.role === "girder").map((m) => m.lengthMm)).toEqual(Array(6).fill(1828.8));
  });

  it("builds the girder of three plies cut at the middle post, and posts down to their base", () => {
    const g = of("girder");
    // 3 plies x 2 pieces (cut at the 6 ft post): 6 pieces of 6 ft.
    expect(g).toHaveLength(6);
    expect(new Set(g.map((m) => m.lengthMm))).toEqual(new Set([1828.8]));
    // A full 3.5 in. end post and half the splice post carry each piece.
    for (const piece of g) near(piece.spanMm!, (72 - 1.75 - 0.875) * IN);
    expect(g.every((m) => m.assembly === "3-2x10" && m.size === "2x10")).toBe(true);
    // Dropped: under the joists, -235 to -470 mm.
    near(g[0]?.z1 ?? 0, -9.25 * IN);
    near(g[0]?.z0 ?? 0, -18.5 * IN);
    const posts = of("post");
    expect(posts.map((p) => p.key)).toEqual(["G1-post-1", "G1-post-2", "G1-post-3"]);
    // From the 8 ft base up to the girder's underside: 2438.4 - 469.9 = 1968.5 mm.
    expect(posts.every((p) => Math.abs(p.lengthMm - 1968.5) < 0.11)).toBe(true);
  });

  it("frames the opening with doubled trimmers, doubled headers and tail joists off them", () => {
    // Trimmers: 2 plies a side, each cut at the girder: 8 pieces.
    expect(of("trimmer")).toHaveLength(8);
    expect(of("trimmer").every((m) => m.openingId === "O1" && m.assembly === "2-2x10")).toBe(true);
    // Headers: 2 plies at each end, 3 ft = 914.4 mm between the trimmers.
    expect(of("header").map((m) => m.key).sort()).toEqual(["O1-header-a1", "O1-header-a2", "O1-header-b1", "O1-header-b2"]);
    expect(of("header").every((m) => m.lengthMm === 914.4)).toBe(true);
    // Joist lines at 64 in. (J4) and 80 in. (J5) cross the opening (48 to 84 in.); J3 at 48 in. sits on the
    // trimmers and gives way to them. Each cut line: girder to header (2438.4 to 10 ft - 3 in. = 2971.8: 533.4 mm)
    // and header to rim (14 ft + 3 in. = 4343.4 to 4838.7: 495.3 mm).
    const tails = of("tail_joist");
    expect(tails.map((m) => m.key).sort()).toEqual(["J4:G1>H-O1", "J4:H-O1>wE", "J5:G1>H-O1", "J5:H-O1>wE"]);
    expect(tails.filter((m) => m.key.startsWith("J4")).map((m) => m.lengthMm).sort()).toEqual([495.3, 533.4]);
    expect(r.members.some((m) => m.key.startsWith("J3:"))).toBe(false);
  });

  it("keeps the other members' ids when the opening is removed", () => {
    const without = frameFloor(base({ girders }));
    const keys = new Set(without.members.map((m) => m.key));
    for (const k of ["J1:wW>G1", "J8:G1>wE", "G1-p2-1", "G1-post-3", "rim1", "band0"]) expect(keys.has(k)).toBe(true);
    // The joists the opening cut or displaced come back whole.
    expect(keys.has("J4:G1>wE")).toBe(true);
    expect(keys.has("J3:wW>G1")).toBe(true);
  });

  it("blocks only where stated: over the girder", () => {
    const blocked = frameFloor(base({ girders, openings, blockingAtSupports: true }));
    const blocks = blocked.members.filter((m) => m.role === "blocking");
    // Over the girder every bay between neighbouring carriers gets a block; the first bay is band to J1:
    // 16 in. - 0.75 in. - 1.5 in. = 13.75 in. = 349.25 mm clear.
    expect(blocks.length).toBeGreaterThan(5);
    expect(blocks.every((b) => b.key.startsWith("BG1-") || b.key.startsWith("BwW-") || b.key.startsWith("BwE-"))).toBe(true);
    near(blocks.find((b) => b.key === "BG1-1")?.lengthMm ?? 0, 349.25);
    expect(r.members.some((m) => m.role === "blocking" || m.role === "bridging")).toBe(false);
  });
});

describe("what is refused or reported", () => {
  it("an end with nothing under it is a missing support, and the framing is incomplete", () => {
    const r = frameFloor(base({ supports: [wall("wW", 0, 5.5 * IN, 0, 12 * FT)] }));
    const f = r.findings.find((x) => x.code === "missing-support");
    expect(f?.severity).toBe("error");
    expect(f?.message).toMatch(/16'-0" along the joists \(J1, J2, J3, J4, J5, J6, 2 more\)/);
  });

  it("a support whose top is not at the joists supports nothing", () => {
    const r = frameFloor(base({ supports: [wall("wW", 0, 5.5 * IN, 0, 12 * FT), { ...wall("wE", 16 * FT - 5.5 * IN, 16 * FT, 0, 12 * FT), bears: false, why: "its top is 1 ft low" }] }));
    expect(r.findings.some((x) => x.code === "missing-support")).toBe(true);
  });

  it("an edge nearly along the joists, or shorter than a joist space, is refused with the reason", () => {
    // tan = 1/3 off the joists: a 1.5 in. joist's cut would run 4.5 in. (114 mm) along it.
    const slim = frameFloor(base({ outline: [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }, { x: 16 * FT, y: 8 * FT }, { x: 4 * FT, y: 12 * FT }, { x: 0, y: 12 * FT }] }));
    expect(slim.members).toEqual([]);
    expect(slim.findings).toEqual([expect.objectContaining({ code: "angled-edge", severity: "error", incomplete: true, message: expect.stringMatching(/^Edge 2 of the floor is so close to the joists' direction/) })]);
    // A 5 ft radius corner in 15 degree facets, each 15.7 in.: under the 16 in. joist space.
    const arc = Array.from({ length: 7 }, (_, i) => ({ x: 11 * FT + 5 * FT * Math.cos((i * Math.PI) / 12), y: 7 * FT + 5 * FT * Math.sin((i * Math.PI) / 12) }));
    const curved = frameFloor(base({ outline: [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }, ...arc, { x: 0, y: 12 * FT }] }));
    expect(curved.members).toEqual([]);
    expect(curved.findings[0]?.message).toMatch(/6 angled edge\(s\) shorter than a joist space.*a curved edge or a small chamfer/);
  });

  it.each([
    ["at the edge", { u0: 0.3 * FT, u1: 3 * FT, v0: 4 * FT, v1: 7 * FT }, /rim or band/],
    ["outside the floor", { u0: 15 * FT, u1: 18 * FT, v0: 4 * FT, v1: 7 * FT }, /not wholly inside/],
    ["across the girder", { u0: 7 * FT, u1: 9 * FT, v0: 4 * FT, v1: 7 * FT }, /crosses girder G1/],
    ["with no size", { u0: 10 * FT, u1: 10 * FT, v0: 4 * FT, v1: 7 * FT }, /no size/],
  ])("an opening %s is refused in words", (_name, box, why) => {
    const r = frameFloor(base({ girders: [{ id: "G1", atU: 8 * FT, stock: g3x2x10, postsAt: [0, 12 * FT], post: post4x4, postBaseZ: -8 * FT }], openings: [{ id: "O9", ...box, headerPlies: 2, trimmerPlies: 2 }] }));
    const f = r.findings.find((x) => x.code === "invalid-opening");
    expect(f?.openingId).toBe("O9");
    expect(f?.message).toMatch(why);
    expect(r.members.some((m) => m.openingId === "O9")).toBe(false);
  });

  it("overlapping openings: the second is refused", () => {
    const r = frameFloor(base({ openings: [
      { id: "A", u0: 3 * FT, u1: 6 * FT, v0: 4 * FT, v1: 7 * FT, headerPlies: 2, trimmerPlies: 2 },
      { id: "B", u0: 5 * FT, u1: 9 * FT, v0: 6 * FT, v1: 9 * FT, headerPlies: 2, trimmerPlies: 2 },
    ] }));
    expect(r.findings.filter((f) => f.code === "invalid-opening").map((f) => f.openingId)).toEqual(["B"]);
  });

  it("a girder end with no post and no support is reported", () => {
    const r = frameFloor(base({ girders: [{ id: "G1", atU: 8 * FT, stock: g3x2x10, postsAt: [6 * FT], post: post4x4, postBaseZ: -8 * FT }] }));
    expect(r.findings.find((f) => f.code === "girder-unsupported")?.message).toMatch(/two ends have no post or support/);
  });

  it("seats a wood girder on girderSupports at its own underside, even with under 50 mm overlap, and marks non-post ends", () => {
    const stemS = { id: "stemS", bears: true, footprint: [{ x: 0, y: -5 * IN }, { x: 16 * FT, y: -5 * IN }, { x: 16 * FT, y: 1 * IN }, { x: 0, y: 1 * IN }] };
    const stemN = { id: "stemN", bears: true, footprint: [{ x: 0, y: 12 * FT - 8 * IN }, { x: 16 * FT, y: 12 * FT - 8 * IN }, { x: 16 * FT, y: 12 * FT }, { x: 0, y: 12 * FT }] };
    const flushBeam = { id: "flushS", bears: true, hangs: true, footprint: [{ x: 0, y: -2 * IN }, { x: 16 * FT, y: -2 * IN }, { x: 16 * FT, y: 2 * IN }, { x: 0, y: 2 * IN }] };
    const r = frameFloor(base({
      girders: [{ id: "G1", atU: 8 * FT, stock: g3x2x10, postsAt: [6 * FT], post: post4x4, postBaseZ: -8 * FT }],
      girderSupports: { G1: [flushBeam, stemS, stemN] },
    }));
    expect(r.findings.filter((f) => f.severity === "error" || f.incomplete)).toEqual([]);
    const p1 = r.members.find((m) => m.key === "G1-p1-1");
    const p2 = r.members.find((m) => m.key === "G1-p1-2");
    expect(p1).toMatchObject({ bearsOn: ["stemS", "post"], ends: ["seat", "seat"], bearingMm: [25.4, 44.4], postEnds: [false, true] });
    expect(p1).toMatchObject({ lengthMm: 1828.8, spanMm: 1793.9 });
    expect(p2).toMatchObject({ lengthMm: 1828.8, spanMm: 1705, bearsOn: ["post", "stemN"], ends: ["seat", "seat"], bearingMm: [44.4, 203.2], postEnds: [true, false] });
  });

  it("requires distinct end seats and handles girder ids inherited from Object", () => {
    const girder = { id: "constructor", atU: 8 * FT, stock: g3x2x10, postsAt: [], post: null, postBaseZ: -8 * FT };
    const continuous = wall("under", 7 * FT, 9 * FT, 0, 12 * FT);
    const cases: NonNullable<FloorFramingInput["girderSupports"]>[] = [{}, { constructor: [continuous] }];
    for (const girderSupports of cases) {
      const r = frameFloor(base({ girders: [girder], girderSupports }));
      expect(r.findings.map((f) => f.code)).toContain("girder-unsupported");
      expect(r.members.find((m) => m.role === "girder")?.ends).toEqual(["none", "none"]);
    }
  });

  it("allows a seat up to a splice post's face but never credits the same bearing twice", () => {
    const first = (depth: number) => frameFloor(base({
      girders: [{ id: "G1", atU: 8 * FT, stock: g3x2x10, postsAt: [6 * IN, 12 * FT], post: post4x4, postBaseZ: -8 * FT }],
      girderSupports: { G1: [wall("south", 7 * FT, 9 * FT, 0, depth * IN)] },
    })).members.find((m) => m.key === "G1-p1-1");
    expect(first(4.25)?.ends).toEqual(["seat", "seat"]);
    expect(first(6)?.ends).toEqual(["none", "seat"]);
  });

  it("still reads steel girder seats supplied through the original layout input", () => {
    const seat = wall("south", 7 * FT, 9 * FT, 0.5 * IN, 1.5 * IN);
    const r = frameFloor(base({
      girders: [{ id: "G1", atU: 8 * FT, stock: g3x2x10, postsAt: [12 * FT], post: post4x4, postBaseZ: -8 * FT }],
      steel: { rimWebMm: 1, rimRiseMm: 1, continuous: false, girderSupports: { G1: [seat] } },
    }));
    const m = r.members.find((x) => x.role === "girder")!;
    expect(m.bearingMm?.[0]).toBe(25.4);
    expect(m.bearAtMm?.[0]).toBe(25.4); // Seat starts half an inch in from the cut.
  });

  it("skips and doubles joists only by override, keyed by layout index", () => {
    const r = frameFloor(base({ overrides: { 2: { skip: true }, 5: { double: true } } }));
    const keys = r.members.filter((m) => m.role === "joist").map((m) => m.key);
    expect(keys).not.toContain("J2:wW>wE");
    expect(keys).toContain("J5b:wW>wE");
    expect(keys).toHaveLength(8);
  });

  it("warns about a sawn piece longer than 24 ft", () => {
    const r = frameFloor(base({ outline: rect(26 * FT, 12 * FT), supports: [wall("wW", 0, 5.5 * IN, 0, 12 * FT), wall("wE", 26 * FT - 5.5 * IN, 26 * FT, 0, 12 * FT)] }));
    expect(r.findings.some((f) => f.code === "long-piece" && f.severity === "warning")).toBe(true);
  });
});

describe("an L-shaped floor", () => {
  // 16 ft x 6 ft, plus 8 ft x 6 ft on its west half above: (0,0) (16,0) (16,6) (8,6) (8,12) (0,12).
  const outline = [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }, { x: 16 * FT, y: 6 * FT }, { x: 8 * FT, y: 6 * FT }, { x: 8 * FT, y: 12 * FT }, { x: 0, y: 12 * FT }];
  const supports = [wall("wW", 0, 5.5 * IN, 0, 12 * FT), wall("wE", 16 * FT - 5.5 * IN, 16 * FT, 0, 6 * FT), wall("wM", 8 * FT - 5.5 * IN, 8 * FT, 6 * FT, 12 * FT)];
  const r = frameFloor(base({ outline, supports }));

  it("is complete, with three rims and three bands", () => {
    expect(r.findings.filter((f) => f.severity === "error" || f.incomplete)).toEqual([]);
    expect(r.members.filter((m) => m.role === "rim_joist")).toHaveLength(3);
    expect(r.members.filter((m) => m.role === "band_joist")).toHaveLength(3);
  });

  it("frames the long stretch to the east wall and the short one to the middle wall", () => {
    const joists = r.members.filter((m) => m.role === "joist");
    // Lines at 16 ... 128 in.: J1 to J4 (16 to 64 in.) are below 72 in.; J5 (80 in.) onward are in the 8 ft wing.
    expect(joists.filter((j) => j.bearsOn?.[1] === "wE").map((j) => j.key)).toEqual(["J1:wW>wE", "J2:wW>wE", "J3:wW>wE", "J4:wW>wE"]);
    expect(joists.filter((j) => j.bearsOn?.[1] === "wM").map((j) => j.key)).toEqual(["J5:wW>wM", "J6:wW>wM", "J7:wW>wM", "J8:wW>wM"]);
    // The wing's joists stop at the rim on the 8 ft edge: 8 ft - 2 x 1.5 in. = 2362.2 mm.
    expect(joists.find((j) => j.key === "J5:wW>wM")?.lengthMm).toBe(2362.2);
  });

  it("closes the re-entrant corner without overlapping members", () => {
    const solid = r.members.filter((m) => m.role === "rim_joist" || m.role === "band_joist");
    for (let i = 0; i < solid.length; i++) for (let k = i + 1; k < solid.length; k++) {
      const p = solid[i];
      const q = solid[k];
      if (!p || !q) continue;
      const overlap = p.u0 < q.u1 - 0.5 && q.u0 < p.u1 - 0.5 && p.v0 < q.v1 - 0.5 && q.v0 < p.v1 - 0.5;
      expect(overlap ? `${p.key} overlaps ${q.key}` : "").toBe("");
    }
  });
});

describe("an edge at an angle to the joists", () => {
  // The far edge runs from 16 ft to 14 ft over the 12 ft width: 1 in. in every 6. The wall under it follows it.
  const k = Math.sqrt(1 + 1 / 36);
  const w = 5.5 * k * IN;
  const outline = [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }, { x: 14 * FT, y: 12 * FT }, { x: 0, y: 12 * FT }];
  const east = { id: "wE", bears: true, footprint: [{ x: 16 * FT - w, y: 0 }, { x: 16 * FT, y: 0 }, { x: 14 * FT, y: 12 * FT }, { x: 14 * FT - w, y: 12 * FT }] };
  const angled = (over: Partial<FloorFramingInput> = {}) => frameFloor(base({ outline, supports: [wall("wW", 0, 5.5 * IN, 0, 12 * FT), east], ...over }));
  const r = angled();
  const at = (key: string, of = r) => of.members.find((m) => m.key === key)!;

  it("lays the rim along the edge and cuts each joist to it", () => {
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    // Along the edge: sqrt(24^2 + 144^2) = 145.986 in.
    near(at("rim1").lengthMm, 145.986 * IN);
    // J1 is centred 16 in. up. The rim's inside face there is 192 - 16/6 - 1.5 k = 187.813 in.; 1/8 in. further out at the joist's low side.
    const j1 = at("J1:wW>wE");
    const far = (v: number) => (192 - v / 6 - 1.5 * k) * IN;
    near(j1.corners![1].x, far(15.25));
    near(j1.corners![2].x, far(16.75));
    near(j1.lengthMm, far(15.25) - 1.5 * IN);
    // It bears from the west wall's middle (2.75 in.) to the angled wall's: 5.5 k / 2 in from the edge.
    near(j1.spanMm!, (192 - 16 / 6 - 2.75 * k - 2.75) * IN);
    expect(j1.ends).toEqual(["seat", "seat"]);
    // J8, 112 in. further up, is 112/6 in. shorter.
    near(j1.lengthMm - at("J8:wW>wE").lengthMm, (112 / 6) * IN);
  });

  it("mitres the rims, and nothing leaves the floor or overlaps a joist", () => {
    const area = (p: readonly { x: number; y: number }[]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]!; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;
    // The rims cover the floor less the same shape 1.5 in. in from every edge: a trapezoid between v = 1.5 and 142.5 in.
    const inner = ((192 - 1.5 / 6 - 1.5 * k - 1.5 + (192 - 142.5 / 6 - 1.5 * k - 1.5)) / 2) * 141;
    const ring = r.members.filter((m) => m.role === "rim_joist" || m.role === "band_joist").reduce((s, m) => s + area(memberCorners(m)), 0);
    expect(ring / (IN * IN)).toBeCloseTo(((192 + 168) / 2) * 144 - inner, 1);
    for (const m of r.members) for (const p of memberCorners(m)) expect(p.x + p.y / 6).toBeLessThanOrEqual(16 * FT + 0.01);
  });

  it("stops a girder and blocking at the edge, and refuses an opening that reaches the angled rim", () => {
    const g = angled({ outline: [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }, { x: 16 * FT, y: 6 * FT }, { x: 6 * FT, y: 12 * FT }, { x: 0, y: 12 * FT }], supports: [wall("wW", 0, 5.5 * IN, 0, 12 * FT), wall("wE", 16 * FT - 5.5 * IN, 16 * FT, 0, 6 * FT)], joist: { ...x2x10, widthMm: 38.1 }, girders: [{ id: "G1", atU: 11 * FT, stock: g3x2x10, postsAt: [0, 8 * FT], post: post4x4, postBaseZ: -8 * FT }] });
    // The edge falls 6 ft in 10: at the girder's far side, 11 ft + 2.25 in., it is 72 + (192 - 134.25) x 0.6 = 106.65 in. up.
    const top = Math.max(...g.members.filter((m) => m.girderId === "G1" && m.role === "girder").map((m) => m.v1));
    near(top, 106.65 * IN);
    const hit = angled({ openings: [{ id: "hole1", u0: 11 * FT, u1: 14 * FT, v0: 8 * FT, v1: 10 * FT, headerPlies: 2, trimmerPlies: 2 }] });
    expect(hit.findings.find((f) => f.code === "invalid-opening")?.message).toMatch(/reaches the rim or band joists/);
    const rows = angled({ blockingRows: [14.2 * FT] });
    // 14.2 ft along, the rim is past the row only while 192 - v/6 - 1.5 k > 170.4 + 0.75: v < 116 in.
    expect(Math.max(...rows.members.filter((m) => m.role === "blocking").map((m) => m.v1))).toBeLessThan(117 * IN);
    expect(rows.members.filter((m) => m.role === "blocking").length).toBeGreaterThan(5);
  });
});

describe("joists that cantilever", () => {
  // 14 ft of floor over a wall centred at 11 ft: joists run from the west rim's face (1.5 in.) to the east one's (166.5 in.).
  const outline = rect(14 * FT, 12 * FT);
  const supports = [wall("wW", 0, 5.5 * IN, 0, 12 * FT), wall("wC", 11 * FT - 2.75 * IN, 11 * FT + 2.75 * IN, 0, 12 * FT)];
  const g1 = { id: "G1", atU: 66 * IN, stock: g3x2x10, postsAt: [0, 12 * FT], post: post4x4, postBaseZ: -8 * FT };
  const over = (backIn: number, more: Partial<FloorFramingInput> = {}) => frameFloor(base({ outline, supports, cantilevers: { wC: backIn * IN }, ...more }));

  it("is one uncut joist over its support, with its backspan, overhang and blocking", () => {
    const r = over(120);
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    const j = r.members.filter((m) => m.role === "joist");
    expect(j).toHaveLength(8);
    expect(j[0]).toMatchObject({ key: "J1:wW>wC>free", bearsOn: ["wW", "wC"], ends: ["seat", "seat"] });
    near(j[0]!.lengthMm, 165 * IN);
    // From 2.75 in. to 132 in.; then to 166.5 in.
    near(j[0]!.spanMm!, 129.25 * IN);
    near(j[0]!.overhangMm![1], 34.5 * IN);
    expect(j[0]!.overhangMm![0]).toBe(0);
    // Both sides of the support bear on it: its whole 5.5 in.
    near(j[0]!.bearingMm![1], 5.5 * IN);
    // Eight joists and two bands: nine bays, blocked over wC though blocking at supports is not asked for.
    expect(r.members.filter((m) => m.role === "blocking").map((m) => m.key)).toEqual(Array.from({ length: 9 }, (_, i) => `BwC-${i + 1}`));
  });

  it("runs over a support nearer than the stated backspan, and is cut at the first one past it", () => {
    // G1 is 66 in. behind wC: a 5 ft backspan ends there, a 10 ft one runs over it to the wall.
    const near5 = over(60, { girders: [g1] }).members.filter((m) => m.key.startsWith("J1:"));
    expect(near5.map((m) => m.key)).toEqual(["J1:wW>G1", "J1:G1>wC>free"]);
    near(near5[1]!.spanMm!, 66 * IN);
    const far = over(120, { girders: [g1] }).members.filter((m) => m.key.startsWith("J1:"));
    expect(far.map((m) => m.key)).toEqual(["J1:wW>wC>free"]);
    expect(far[0]!.between).toEqual([{ on: "G1", atMm: r1(64.5 * IN) }]);
  });

  it("refuses a backspan the floor doesn't have, and a free end nobody stated", () => {
    const short = over(144);
    expect(short.findings.find((f) => f.code === "cantilever-backspan")).toMatchObject({ severity: "error", incomplete: true, message: expect.stringMatching(/over wC can't run back the 12'-0" stated: their last support behind it is 10'-9 1\/4" back \(J1, J2/) });
    const silent = frameFloor(base({ outline, supports }));
    expect(silent.findings.find((f) => f.code === "missing-support")?.message).toMatch(/at 14'-0" along the joists.*state the support they run over and their backspan/);
  });

  it("warns when it reaches further than it runs back, and when a stated one does nothing", () => {
    const r = over(20, { supports: [wall("wW", 0, 5.5 * IN, 0, 12 * FT), wall("wC", 5 * FT, 5 * FT + 5.5 * IN, 0, 12 * FT)] });
    expect(r.findings.find((f) => f.code === "cantilever-long")?.severity).toBe("warning");
    expect(frameFloor(base({ cantilevers: { wW: 1000 } })).findings.find((f) => f.code === "cantilever-unused")?.severity).toBe("warning");
  });

  it("does not run a joist through a flush beam", () => {
    const beam = { ...wall("wC", 11 * FT - 2.75 * IN, 11 * FT + 2.75 * IN, 0, 12 * FT), hangs: true };
    expect(over(120, { supports: [supports[0]!, beam] }).findings.some((f) => f.code === "missing-support")).toBe(true);
  });
});
