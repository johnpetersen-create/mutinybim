/**
 * @jest-environment node
 *
 * What closes the space under a stair in, and what covers it (IRC 2021 R302.7), on one run worked by hand; how a
 * gypsum board is put up (R702.3.5); a listing's own limits, edits and last day (R302.4); and a fireplace's
 * clearance (R1001.11). Inches in the arithmetic, mm in the code.
 */
import type { Vec2 } from "@permitzip/bim-kernel";
import { fireplaceClearance, GAP_MM, gapText, listingDigest, assemblyProblems, assemblyStale, headroomUnder, readAttachment, stampComparisons, stripOutside, underStairCovers, underStairFaces, underStairRegions, type FaceWall, type ListedAssembly, type StairShape, type StatedUnderStair, type UnderStairRegion } from "../src";

const IN = 25.4;
// 10 treads of 11 in., risers of 7 in., 36 in. wide, 2x12 stringers. The underside over the floor, s in. up the run:
// 7 + 7s/11 - 1 - 11.25 x sqrt(11² + 7²)/11 = 0.63636 s - 7.335.
const flight = { start: { x: 0, y: 0 }, u: { x: 1, y: 0 }, n: { x: 0, y: 1 }, widthMm: 36 * IN, runMm: 110 * IN, treadMm: 11 * IN, riserMm: 7 * IN, z0: 0, z1: 77 * IN, drawnDropMm: 215 };
const shape: StairShape = { flights: [flight], landings: [], baseMm: 0 };
const under = (s: number) => (7 / 11) * s + 6 - 11.25 * Math.hypot(11, 7) / 11;
type W = FaceWall;
const wall = (id: string, a: [number, number], b: [number, number], height = 100, over: Partial<W> = {}): W => ({ id, start: { x: a[0] * IN, y: a[1] * IN }, end: { x: b[0] * IN, y: b[1] * IN }, thicknessMm: 4.5 * IN, heightMm: height * IN, openings: [], ...over });
const hole = (type: string, center: number, width: number, height: number, sill = 0): W["openings"][number] => ({ id: `${type}-1`, type, centerMm: center * IN, widthMm: width * IN, sillMm: sill * IN, heightMm: height * IN });
/** The closet from 66 in. to 110 in.: a wall on each side, one across its low end and one across its high end. */
const closet = (over: { south?: W | null; north?: W; east?: W; west?: W } = {}): W[] => [
  over.north ?? wall("north", [61.5, 20.25], [114.5, 20.25]),
  ...(over.south === null ? [] : [over.south ?? wall("south", [61.5, -20.25], [114.5, -20.25], 100, { openings: [hole("door", 34, 30, 40)] })]),
  over.east ?? wall("east", [112.25, -18], [112.25, 18]),
  over.west ?? wall("west", [63.75, -18], [63.75, 18], under(61.5)),
];
const inch2 = (mm2: number | null) => (mm2 ?? NaN) / 645.16;
const space = (walls: readonly W[]): UnderStairRegion => { const r = underStairRegions(shape, walls, "2x12").filter((x) => x.outlines.some((o) => o.some((p) => p.x > 109 * IN))); expect(r).toHaveLength(1); return r[0]!; };
const kinds = (r: UnderStairRegion) => r.gaps.map((g) => [g.kind, g.side]);

describe("the enclosure under a stair", () => {
  it("is closed by four walls that reach the stair, with a door into it", () => {
    const r = space(closet());
    expect(r).toMatchObject({ enclosed: true, gaps: [], walls: ["east", "north", "south", "west"], doors: ["door-1"] });
  });
  it("is told apart from the open space at the stair's foot by the wall between them", () => {
    const all = underStairRegions(shape, closet(), "2x12");
    expect(all.map((r) => r.enclosed)).toEqual([false, true]);
    // 61.5 in. of each side is open there, from where the stair leaves the floor at 11.527 in. (50 mm of headroom: 14.62 in.).
    const foot = all[0]!.gaps;
    expect(foot.map((g) => [g.kind, g.side]).sort()).toEqual([["no_wall", "north"], ["no_wall", "south"]]);
    for (const g of foot) expect(Math.abs(g.lengthMm / IN - (61.5 - 14.62))).toBeLessThan(1);
  });
  it("isn't opened into the next space by a sliver beside the wall between them, and is by more than the tolerance", () => {
    const west = (short: number) => closet({ west: wall("west", [63.75, -18 + short], [63.75, 18], under(61.5)) });
    for (const sliver of [0.004, 0.5]) expect([sliver, underStairRegions(shape, west(sliver), "2x12").map((r) => r.enclosed)]).toEqual([sliver, [false, true]]);
    expect(underStairRegions(shape, west(0.6), "2x12").map((r) => r.enclosed)).toEqual([false]);
  });
  it("with a wall left out, names the side, 44 in. of it, and 2141 sq in.", () => {
    const [g, ...more] = space(closet({ south: null })).gaps;
    expect(more).toEqual([]);
    expect(g).toMatchObject({ kind: "no_wall", side: "south" });
    expect(g!.lengthMm / IN).toBeCloseTo(44, 3);
    // From 34.665 in. high at 66 in. to 62.665 in. at 110 in.: 48.665 x 44.
    expect(inch2(g!.areaMm2)).toBeCloseTo(48.665 * 44, -1);
    expect(gapText(g!, (a) => `${Math.round(inch2(a))} sq in`)).toMatch(/^no wall for 3'-8" on the south side, 214\d sq in$/);
  });
  it("with a wall 48 in. high, names the wedge over it: 14.665 in. high, 23.05 in. long, 169 sq in.", () => {
    const [g, ...more] = space(closet({ south: wall("south", [61.5, -20.25], [114.5, -20.25], 48) })).gaps;
    expect(more).toEqual([]);
    expect(g).toMatchObject({ kind: "short", side: "south", ids: ["south"] });
    expect(g!.missingMm / IN).toBeCloseTo(14.665, 0);
    expect(Math.abs(g!.lengthMm / IN - 23.05)).toBeLessThan(1.5);
    expect(Math.abs(inch2(g!.areaMm2) - (14.665 * 23.045) / 2)).toBeLessThan(4);
  });
  it("holds its own tolerance, 1/2 in., at every kind of gap: that much passes, and a tenth of an inch more doesn't", () => {
    expect(GAP_MM).toBe(12.7);
    const pairs: [string, (v: number) => W[]][] = [
      ["no_wall", (v) => closet({ south: wall("south", [61.5, -20.25], [110 - v, -20.25]), east: wall("east", [112.25, -18], [112.25, 18]) })],
      ["short", (v) => closet({ west: wall("west", [63.75, -18], [63.75, 18], under(61.5) - v) })],
      ["raised", (v) => closet({ east: wall("east", [112.25, -18], [112.25, 18], 100, { spanAt: () => ({ baseMm: v * IN, topMm: 100 * IN }) }) })],
      ["slot", (v) => closet({ north: wall("north", [61.5, 20.25 + v], [114.5, 20.25 + v]) })],
    ];
    for (const [kind, build] of pairs) {
      expect([kind, space(build(0.5)).gaps.map((g) => g.kind)]).toEqual([kind, []]);
      expect(space(build(0.6)).gaps.map((g) => g.kind)).toContain(kind);
    }
  });
  it("finds two walls whose ends don't meet at a corner", () => {
    // Both stand 3 in. off the stair and stop level with its corner: 3 in. x 3 in. apart, 4.243 in.
    const r = space(closet({ south: wall("south", [61.5, -23.25], [110, -23.25]), east: wall("east", [115.25, -18], [115.25, 20]) }));
    const g = r.gaps.find((x) => x.kind === "ends_apart")!;
    expect(g.ids).toEqual(["south", "east"]);
    expect(g.lengthMm / IN).toBeCloseTo(Math.SQRT2 * 3, 3);
  });
  it("takes a cased opening or a window as a gap, never as a door", () => {
    const south = (type: string) => wall("south", [61.5, -20.25], [114.5, -20.25], 100, { openings: [hole(type, 34, 20, 40, type === "window" ? 10 : 0)] });
    const cased = space(closet({ south: south("cased_opening") }));
    expect(kinds(cased)).toEqual([["opening", "south"]]);
    expect(cased.doors).toEqual([]);
    // From 85.5 in. to 105.5 in., where the stair is over 47 in. up: 20 x 40.
    expect(inch2(cased.gaps[0]!.areaMm2)).toBeCloseTo(800, 0);
    expect(kinds(space(closet({ south: south("window") })))).toEqual([["window", "south"]]);
  });
  it("reads the same whichever way the stair is turned", () => {
    const turn = (deg: number) => { const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]; return (p: Vec2): Vec2 => ({ x: p.x * c - p.y * s + 5000, y: p.x * s + p.y * c - 900 }); };
    const walls = closet({ south: wall("south", [61.5, -20.25], [100, -20.25], 48) });
    const at = (deg: number) => {
      const t = turn(deg);
      const d = (v: Vec2): Vec2 => { const [a, b] = [t(v), t({ x: 0, y: 0 })]; return { x: a.x - b.x, y: a.y - b.y }; };
      return underStairRegions({ ...shape, flights: [{ ...flight, start: t(flight.start), u: d(flight.u), n: d(flight.n) }] }, walls.map((w) => ({ ...w, start: t(w.start), end: t(w.end) })), "2x12").flatMap((r) => r.gaps).map((g) => [g.kind, Math.round(g.lengthMm), Math.round((g.areaMm2 ?? 0) / 1000)]).sort();
    };
    for (const deg of [30, 90, 217]) expect(at(deg)).toEqual(at(0));
  });
  it("agrees with a count of points: for each spot on the edge, is there wall outside it at that height", () => {
    const walls = closet({ south: wall("south", [61.5, -20.25], [95, -20.25], 45) });
    const boxes = walls.map((w) => { const h = w.thicknessMm / 2, [dx, dy] = Math.abs(w.end.x - w.start.x) > 1 ? [0, h] : [h, 0]; return { x0: Math.min(w.start.x, w.end.x) - dx, x1: Math.max(w.start.x, w.end.x) + dx, y0: Math.min(w.start.y, w.end.y) - dy, y1: Math.max(w.start.y, w.end.y) + dy, z: w.heightMm }; });
    let open = 0;
    const [ds, dz] = [0.5 * IN, 0.25 * IN];
    for (let x = 66 * IN + ds / 2; x < 110 * IN; x += ds) for (let z = dz / 2; z < headroomUnder(shape, { x, y: 0 }, "2x12")!; z += dz) for (const side of [1, -1]) if (!boxes.some((b) => x > b.x0 && x < b.x1 && side * 19 * IN > b.y0 && side * 19 * IN < b.y1 && z < b.z)) open += ds * dz;
    const mine = space(walls).gaps.reduce((t, g) => t + (g.areaMm2 ?? 0), 0);
    expect(mine / open).toBeCloseTo(1, 1);
    expect(Math.abs(mine - open) / 645.16).toBeLessThan(15);
  });
});

describe("what covers it, face by face", () => {
  const board = (over: object = {}) => ({ covers: ["walls", "underside"] as ("walls" | "underside" | "soffits")[], material: "gypsum_board" as const, thicknessIn: 0.5, side: "enclosed" as const, source: "test", ...over });
  const inside = [{ x: 66 * IN, y: -18 * IN }, { x: 110 * IN, y: -18 * IN }, { x: 110 * IN, y: 18 * IN }, { x: 66 * IN, y: 18 * IN }];
  const cover = (linings: ReturnType<typeof board>[], walls = closet(), soffits: { id: string; areaMm2: number }[] = []) => {
    const said: StatedUnderStair = { kind: "under_stair", stair: "s", space: "accessed", linings, source: "test" };
    return underStairCovers(said, shape, underStairFaces(shape, walls, "2x12", inside), "2x12", inside, soffits).covers;
  };
  it("passes board on every face, and names the one face left bare with its area", () => {
    expect(cover([board()]).map((c) => c.problem)).toEqual([null, null]);
    const [w] = cover([board({ walls: ["south", "east", "west"] }), board({ covers: ["underside"] })]);
    expect(w!.by).toBeNull();
    expect(w!.bare.map((b) => b.what)).toEqual(["the south face of north"]);
    expect(Math.abs(inch2(w!.bare[0]!.areaMm2) - 48.665 * 44)).toBeLessThan(80);
    expect(w!.problem).toMatch(/bare: the south face of north, 14\.\d sq ft/);
  });
  it("names a face with no lining at all, one lined on its outer side, and a wall that isn't there", () => {
    expect(cover([board({ side: "outer" })])[0]!.problem).toMatch(/outer side/);
    expect(cover([board({ walls: ["south"] }), board({ walls: ["north", "east", "west"], side: "outer" })])[0]!.bare.map((b) => b.what)).toEqual(expect.arrayContaining(["the south face of north", "the west face of east", "the east face of west"]));
    expect(cover([board(), board({ walls: ["gone"] })])[0]!.problem).toMatch(/stated on gone, which has no face in the space/);
  });
  it("measures what a board that stops at 48 in. leaves bare: 169 sq in. on each side, and the high end's 14.665 in.", () => {
    const [w] = cover([board({ topMm: 48 * IN })]);
    const by = new Map(w!.bare.map((b) => [b.what, inch2(b.areaMm2)]));
    expect(Math.abs(by.get("the south face of north over the board's top")! - 169)).toBeLessThan(12);
    expect(Math.abs(by.get("the west face of east over the board's top")! - 14.665 * 36)).toBeLessThan(25);
    expect(by.has("the east face of west over the board's top")).toBe(false);
  });
  it("says how a board is put up wrong even where the board is too thin as well", () => {
    const [w] = cover([{ ...board({ thicknessIn: 0.375 }), attachment: { fastener: "screw", spacingIn: 16, source: "test" }, specification: { text: "Specification 09 29 00", fastener: "screw", maxSpacingIn: 12, source: "test" } } as ReturnType<typeof board>]);
    expect(w!.problem).toMatch(/3\/8" .* thick, under the 1\/2"/);
    expect(w!.problem).toMatch(/16" .* apart, over the 12"/);
  });
  it("counts a hole left in the lining, and not one that is made good", () => {
    const grille = { at: "walls" as const, what: "return grille", widthMm: 14 * IN, heightMm: 20 * IN };
    const [w] = cover([board({ holes: [grille] })]);
    expect(w!.problem).toMatch(/a hole in it, return grille, 1\.9 sq ft/);
    expect(cover([board({ holes: [{ ...grille, closed: "1/2 in. board patch on framing" }] })])[0]!.problem).toBeNull();
    // In the walls: the underside beside it is whole.
    expect(cover([board({ holes: [grille] })])[1]!.problem).toBeNull();
  });
  it("believes the model's own layers over the statement, on the face that looks in", () => {
    const layered = (left: object | undefined, right?: object) => closet({ north: { ...wall("north", [61.5, 20.25], [114.5, 20.25]), drawn: { ...(left ? { left } : {}), ...(right ? { right } : {}) } as NonNullable<W["drawn"]> } });
    const [board12, ply] = [{ gypsum: true, thicknessMm: 12.5, name: "Gypsum" }, { gypsum: false, thicknessMm: 12.7, name: "Plywood" }];
    // North's line runs east, so the closet is on its right.
    expect(cover([board()], layered(ply, board12))[0]!.problem).toBeNull();
    expect(cover([board()], layered(board12, ply))[0]!.problem).toMatch(/the model's own layers put 0\.5" \(12\.7 mm\) of Plywood on the south face of north/);
    expect(cover([board()], layered(undefined, { ...board12, thicknessMm: 9.5 }))[0]!.problem).toMatch(/9\.5 mm/);
  });
  it("asks about a soffit the model hangs in the space, though nobody stated one", () => {
    const c = cover([board()], closet(), [{ id: "c1", areaMm2: 144 * 645.16 }]);
    expect(c.map((x) => x.surface)).toEqual(["walls", "underside", "soffits"]);
    expect(c[2]).toMatchObject({ problem: "nothing is stated to cover it", bare: [{ what: "the soffits", areaMm2: 144 * 645.16 }] });
  });
});

describe("how a board is put up (R702.3.5)", () => {
  const spec = { text: "Specification 09 29 00", fastener: "screw" as const, maxSpacingIn: 12, maxFramingIn: 24, source: "test" };
  const built = { fastener: "screw" as const, spacingIn: 12, framingIn: 16, penetrationIn: 0.625, joints: "untaped" as const, source: "test" };
  it("passes at the specification's own limits, and names each one it is past", () => {
    expect(readAttachment(built, spec).problems).toEqual([]);
    expect(readAttachment({ ...built, spacingIn: 12.5 }, spec).problems).toEqual([expect.stringMatching(/12\.5" \(317\.5 mm\) apart, over the 12"/)]);
    expect(readAttachment({ ...built, framingIn: 25 }, spec).problems).toEqual([expect.stringMatching(/framing is 25"/)]);
    expect(readAttachment({ ...built, fastener: "nail" }, spec).problems).toEqual([expect.stringMatching(/put up with nails and .* asks for screws/)]);
    expect(readAttachment({ ...built, penetrationIn: 0.6 }, undefined).problems).toEqual([expect.stringMatching(/R702\.3\.5\.1/)]);
    expect(readAttachment({ ...built, edgesOnFraming: false }, spec).problems).toEqual([expect.stringMatching(/edges off the framing \(R702\.3\.5\)/)]);
  });
  it("asks for taped joints only where the specification does, and keeps what is not stated in sight", () => {
    expect(readAttachment(built, { ...spec, joints: "taped" }).problems).toEqual([expect.stringMatching(/asks for taped joints and they are untaped/)]);
    expect(readAttachment(undefined, undefined)).toEqual({ text: "fastening not stated (R702.3.5)", problems: [] });
    expect(readAttachment(undefined, spec).problems).toEqual([expect.stringMatching(/its fastening is not stated/)]);
    const { framingIn: _, ...noFraming } = built;
    expect(readAttachment(noFraming, spec).problems).toEqual([expect.stringMatching(/the framing is not stated/)]);
    expect(readAttachment(built, undefined).text).toMatch(/no specification stated to compare it with/);
  });
});

describe("a listing's own limits", () => {
  const [base] = stampComparisons([{
    id: "F1", kind: "penetration", covers: ["pipe"], design: "TEST 001", document: "test listing", standard: "UL 1479", hours: 1, tHours: 0.25, limits: "test limits", builtAnnularIn: 0.25, source: "test",
    permits: { host: "wall", constructions: ["2x4 studs"], hostThicknessMinIn: 4.5, penetrant: { what: "pipe", minIn: 0.5, maxIn: 2, materials: ["copper", "steel"] }, annularIn: { min: 0.125, max: 0.5 }, insulationIn: { min: 0, max: 0.5 }, sleeve: "not_permitted" },
    built: { construction: "2x4 studs", sleeve: false }, matched: { text: "compared", source: "test", on: "2026-06-01" }, expires: "2026-12-31",
  }]) as [ListedAssembly];
  const need = { kind: "penetration", host: "wall", rating: "1 HR", sizeIn: 1.125, material: "copper", insulationIn: 0, hostThicknessIn: 4.5 } as const;
  const permits = (over: object): ListedAssembly => { const a = { ...base, permits: { ...base.permits, ...over } } as ListedAssembly; return { ...a, matched: { ...a.matched!, of: listingDigest(a) } }; };
  it("match only when every one is stated and met", () => {
    expect(assemblyProblems(base, need)).toEqual([]);
    for (const [k, words] of [["constructions", /construction it is listed in is not stated/], ["penetrant", /largest penetrant is not stated/], ["annularIn", /gap round the penetrant is not stated/], ["insulationIn", /insulation it is listed with is not stated/], ["sleeve", /listed with a sleeve is not stated/]] as const) expect([k, assemblyProblems(permits({ [k]: undefined }), need)]).toEqual([k, [expect.stringMatching(words)]]);
    expect(assemblyProblems(permits({ penetrant: { what: "pipe", maxIn: 2 } }), need)).toEqual([expect.stringMatching(/materials it is listed for are not stated/)]);
  });
  it("name the one that doesn't fit", () => {
    const bad = (over: object) => assemblyProblems(base, { ...need, ...over });
    expect(bad({ material: "pvc" })).toEqual(["it is listed for copper or steel, not pvc"]);
    expect(bad({ sizeIn: 0.25 })).toEqual([expect.stringMatching(/takes nothing under 0\.5"/)]);
    expect(bad({ insulationIn: 1 })).toEqual([expect.stringMatching(/insulation of 0" .* and 1"/)]);
    expect(bad({ hostThicknessIn: 3.5 })).toEqual([expect.stringMatching(/takes a wall of 4\.5"/)]);
    expect(bad({ sizeIn: null })).toEqual([expect.stringMatching(/can't be read from the model and is not stated/)]);
    expect(assemblyProblems({ ...base, built: { construction: "concrete block", sleeve: true } }, need)).toEqual(["it is listed in 2x4 studs, not concrete block", "it is listed without a sleeve and one is built"]);
    expect(assemblyProblems({ ...base, built: { ...base.built, sizeIn: 1, material: "steel" } }, need)).toEqual([expect.stringMatching(/1" .* is stated and 1\.125"/), "steel is stated and the model has copper"]);
  });
  it("go out of date when the listing is edited or its last day passes, and not a day sooner", () => {
    expect(assemblyStale({ ...base, hours: 2 })).toEqual([expect.stringMatching(/changed after it was compared/)]);
    expect(assemblyStale(base, "2026-12-31")).toEqual([]);
    expect(assemblyStale(base, "2027-01-01")).toEqual(["its listing ran out on 2026-12-31, before 2027-01-01"]);
    const { on: _, ...undated } = base.matched!;
    expect(assemblyStale({ ...base, matched: undated })).toEqual([expect.stringMatching(/no day is stated/)]);
    // Stored again with the listing changed and the same comparison, it stays out of date; compared again, it doesn't.
    const { of: __, ...said } = base.matched!;
    const [kept] = stampComparisons([{ ...base, hours: 2, matched: said }], [base]);
    expect(assemblyStale(kept!)).toHaveLength(1);
    const [anew] = stampComparisons([{ ...base, hours: 2, matched: { ...said, text: "compared again" } }], [base]);
    expect(assemblyStale(anew!)).toEqual([]);
  });
});

describe("a fireplace's clearance (R1001.11)", () => {
  const outline: [number, number][] = [[0, 0], [1500, 0], [1500, 800], [0, 800]];
  it("is 4 in. at its back and 2 in. at its front and sides, a listing's all round, and none for one with no listing", () => {
    expect(fireplaceClearance({ build: "masonry", outline, back: [700, 900] })).toEqual({ byEdgeMm: [50.8, 50.8, 101.6, 50.8], section: "R1001.11" });
    expect(fireplaceClearance({ build: "factory_built", outline, back: [700, 900] })).toBeNull();
    expect(fireplaceClearance({ build: "factory_built", outline, back: [700, 900], listing: { text: "a listed one", clearanceIn: 1, source: "test" } })).toEqual({ byEdgeMm: [25.4, 25.4, 25.4, 25.4], section: "R1004.1" });
  });
  it("is a strip outside the edge, whichever way the outline runs", () => {
    const ring = outline.map(([x, y]) => ({ x, y }));
    expect(stripOutside(ring, 2, 100).map((p) => Math.round(p.y))).toEqual([800, 800, 900, 900]);
    expect(Math.max(...stripOutside([...ring].reverse(), 0, 100).map((p) => p.y))).toBe(900);
  });
});
