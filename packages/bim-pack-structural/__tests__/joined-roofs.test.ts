/**
 * @jest-environment node
 *
 * Roofs framed together. A main gable 40 ft x 24 ft runs east to west, ridge at y = 144 in. A cross gable of the same
 * 24 ft width and 6/12 pitch runs south from it, x = 120 to 408 in., ridge at x = 264, eaves at the same height. By
 * symmetry its valleys run at 45 degrees in plan from (120, 0) and (408, 0) up to (264, 144), on the main ridge.
 */
import { convexLess, frameRoof, sawnStock, visibleFacets, type RoofFacetInput, type RoofFramingInput, type RoofSupportInput } from "../src";

type Vec2 = RoofFacetInput["outline"][number];
const IN = 25.4;
const P = (x: number, y: number): Vec2 => ({ x: x * IN, y: y * IN });
const stock = (s: string) => { const v = sawnStock(s); if (!v) throw new Error(s); return v; };
const area = (r: readonly Vec2[]) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]!; return s + p.x * q.y - q.x * p.y; }, 0) / 2) / (IN * IN);
const Z0 = 100 * IN;
const S: RoofFacetInput = { id: "f0", outline: [P(0, 0), P(480, 0), P(480, 144), P(0, 144)], plane: { at: P(0, 0), z: Z0, rise: { x: 0, y: 0.5 } }, deckMm: IN };
const N: RoofFacetInput = { id: "f1", outline: [P(0, 144), P(480, 144), P(480, 288), P(0, 288)], plane: { at: P(0, 288), z: Z0, rise: { x: 0, y: -0.5 } }, deckMm: IN };
/** The cross gable's two planes, from y = -120 to y = `to`; its eaves are at `z` in. */
const wing = (to = 144, z = 100, half = 144): RoofFacetInput[] => [
  { id: "r2f0", outline: [P(264 - half, -120), P(264, -120), P(264, to), P(264 - half, to)], plane: { at: P(264 - half, 0), z: z * IN, rise: { x: 0.5, y: 0 } }, deckMm: IN },
  { id: "r2f1", outline: [P(264, -120), P(264 + half, -120), P(264 + half, to), P(264, to)], plane: { at: P(264 + half, 0), z: z * IN, rise: { x: -0.5, y: 0 } }, deckMm: IN },
];
const seen = (w: RoofFacetInput[]) => visibleFacets([{ id: "main", facets: [S, N] }, { id: "wing", facets: w }])!;

describe("what shows of roofs that cross", () => {
  it("cuts a cross gable's triangle out of the main plane it runs into, and nothing else", () => {
    const v = seen(wing());
    // The triangle (120, 0), (408, 0), (264, 144): 288 x 144 / 2 = 20,736 sq in. Its tip is on the ridge, so the plane falls into two.
    expect(v[0]!.covered.reduce((s, r) => s + area(r), 0)).toBeCloseTo(20736, 0);
    expect(v[0]!.visible).toHaveLength(2);
    expect(v[0]!.visible.reduce((s, r) => s + area(r), 0)).toBeCloseTo(480 * 144 - 20736, 0);
    expect(v[1]!.visible.map(area)[0]).toBeCloseTo(480 * 144, 0);
    // Each wing plane: 144 x 120 outside, and the half triangle over the main roof.
    expect(area(v[2]!.visible[0]!)).toBeCloseTo(144 * 120 + 10368, 0);
    expect(area(v[3]!.visible[0]!)).toBeCloseTo(144 * 120 + 10368, 0);
  });
  it("leaves one plane with an inside corner where the smaller ridge meets the slope below the main ridge", () => {
    // Half as wide: its ridge is 36 in. up, meeting the main slope at y = 72.
    const v = seen(wing(144, 100, 72));
    expect(v[0]!.visible).toHaveLength(1);
    expect(area(v[0]!.visible[0]!)).toBeCloseTo(480 * 144 - 72 * 72, 0);
    expect(v[2]!.covered.length).toBeGreaterThan(0);
  });
  it("leaves nothing of a plane that is all covered, and all of one that nothing meets", () => {
    const low = { ...S, id: "low", plane: { ...S.plane, z: Z0 - 500 } };
    const v = visibleFacets([{ id: "a", facets: [S] }, { id: "b", facets: [low] }])!;
    expect(v[0]!.visible).toHaveLength(1);
    expect(v[1]!.visible).toHaveLength(0);
    expect(convexLess(S.outline, [])![0]).toHaveLength(4);
  });
  it("gives an overlap at one height to the roof listed first", () => {
    const half = { ...S, id: "half", outline: [P(240, 0), P(600, 0), P(600, 144), P(240, 144)] };
    const v = visibleFacets([{ id: "a", facets: [S] }, { id: "b", facets: [half] }])!;
    expect(area(v[0]!.visible[0]!)).toBeCloseTo(480 * 144, 0);
    expect(area(v[1]!.visible[0]!)).toBeCloseTo(120 * 144, 0);
  });
});

/** Walls 5.5 in. thick, 12 in. in from each eave edge, tops giving a 2 in. heel. */
const DV = 7.25 * Math.sqrt(1.25);
const TOP = (100 + 6 - DV + 2) * IN;
const box = (id: string, x0: number, y0: number, x1: number, y1: number, top = TOP): RoofSupportInput => ({ id, footprint: [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)], topAt: () => top });
const walls = [box("wN", 0, 270.5, 480, 276), box("wSW", 0, 12, 137.5, 17.5), box("wSE", 390.5, 12, 480, 17.5), box("wW", 132, -120, 137.5, 17.5), box("wE", 390.5, -120, 396, 17.5)];
const joined = (over: Partial<RoofFramingInput>): RoofFramingInput => ({
  facets: [], rafter: stock("2x8"), hip: null, ridge: { kind: "beam", stock: stock("3-2x12"), postsAt: [2.75 * IN, 264 * IN, 477 * IN], postsBy: { RB2: [2.75 * IN] }, post: stock("2-2x6"), postBaseZ: 0 },
  spacingMm: 16 * IN, layoutFrom: "min", supports: walls, openings: [], blockingAtSupports: false, overrides: {}, toleranceMm: 13, ...over,
});

describe("a valley framed with valley rafters", () => {
  const v = seen(wing());
  const facets = v.flatMap((x) => x.visible.map((outline, i) => ({ ...x.facet, id: `${x.facet.id}${i ? "b" : ""}`, outline })));
  // Whole edges meet: the north plane's ridge is split where the wing's tip touches it.
  const n = facets.find((f) => f.id === "f1")!;
  const matched = facets.map((f) => (f === n ? { ...f, outline: [P(0, 144), P(264, 144), P(480, 144), P(480, 288), P(0, 288)] } : f));
  const r = frameRoof(joined({ facets: matched, valley: { kind: "rafters", stock: stock("2-2x10") } }));
  it("runs a rafter up each valley from the inside corner to the ridge", () => {
    const valleys = r.members.filter((m) => m.role === "valley_rafter");
    expect(valleys.map((m) => m.key)).toEqual(["V1", "V2"]);
    // 144 x sqrt(2) in. in plan, less half the 4.5 in. ridge along the 45 degree line; it rises 72 in. over 144 sqrt 2.
    const plan = Math.hypot(valleys[0]!.b.x - valleys[0]!.a.x, valleys[0]!.b.y - valleys[0]!.a.y) / IN;
    expect(plan).toBeCloseTo(144 * Math.SQRT2 - 2.25 * Math.SQRT2, 1);
    expect(valleys[0]!.slope).toBeCloseTo(0.5 / Math.SQRT2, 3);
    expect(valleys[0]!.bearsOn![1]).toBe("RB1");
  });
  it("hangs the jacks of both roofs on it, and hangs the smaller ridge on the main one", () => {
    const jacks = r.members.filter((m) => m.role === "jack_rafter");
    expect(new Set(jacks.map((m) => m.facetId))).toEqual(new Set(["f0", "f0b", "r2f0", "r2f1"]));
    // Out past the inside corner a valley is only a tail: the one jack that starts there stands on the wall it crosses.
    expect(jacks.filter((j) => !/^V[12]$/.test(j.bearsOn![0])).every((j) => /^w/.test(j.bearsOn![0]) && j.overhangMm! < 18 * IN)).toBe(true);
    for (const j of jacks) { expect(j.bearsOn![0]).toMatch(/^(V[12]|w[SWE]+)$/); expect(j.bearsOn![1]).toMatch(/^RB[12]$/); }
    expect(r.members.find((m) => m.role === "ridge_beam" && m.key.startsWith("RB2"))).toBeDefined();
    const ends = r.members.filter((m) => m.key.startsWith("RB") && m.role === "ridge_beam").flatMap((m) => m.bearsOn!);
    expect(ends).toContain("RB1");
  });
  it("frames the whole length: each rafter line ends on something", () => {
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
  });
  it("refuses a valley whose top meets no ridge", () => {
    const small = seen(wing(144, 100, 72));
    const all = small.flatMap((x) => x.visible.map((outline, i) => ({ ...x.facet, id: `${x.facet.id}${i ? "b" : ""}`, outline })));
    expect(frameRoof(joined({ facets: all, valley: { kind: "rafters", stock: stock("2x10") } })).findings.map((f) => f.code)).toContain("valley-top");
  });
});

describe("a small gable built over the main roof", () => {
  const small = seen(wing(144, 100, 72)).slice(2).flatMap((x) => x.visible.map((outline) => ({ ...x.facet, outline })));
  const r = frameRoof(joined({ facets: [S, N, ...small], supports: [box("wN", 0, 270.5, 480, 276), box("wS", 0, 12, 480, 17.5), box("wW", 204, -120, 209.5, 12), box("wE", 318.5, -120, 324, 12)], valley: { kind: "overbuilt", stock: stock("2x8") }, ridge: { kind: "board", stock: stock("2x10"), postsAt: [], post: null, postBaseZ: null } }));
  const plates = r.members.filter((m) => m.role === "valley_plate");
  it("frames the main roof whole underneath", () => {
    const commons = r.members.filter((m) => m.facetId === "f0" && m.role === "rafter");
    // 480 in. at 16 in.: 31 lines, the last at the far edge.
    expect(commons).toHaveLength(31);
    expect(commons.every((m) => m.bearsOn![0] === "wS")).toBe(true);
  });
  it("lays a plate flat along each valley, on every rafter it crosses", () => {
    expect(plates).toHaveLength(2);
    expect(plates[0]!.widthMm / IN).toBeCloseTo(7.25, 2);
    expect(plates[0]!.depthMm / IN).toBeCloseTo(1.5, 2);
    // The valley covers 72 in. across the rafters: 4 or 5 lines at 16 in.
    expect(plates[0]!.supportCount).toBeGreaterThanOrEqual(3);
    for (const p of plates) for (const k of [...p.bearsOn!, ...(p.between ?? []).map((b) => b.on)]) expect(k).toMatch(/^R\d+-f0$/);
  });
  it("starts the small roof's jacks where they land on the plate", () => {
    const jacks = r.members.filter((m) => m.role === "jack_rafter");
    expect(jacks.length).toBeGreaterThan(3);
    for (const j of jacks) {
      expect(j.bearsOn![0]).toMatch(/^VP[12]$/);
      // Its top there is the deck (1 in.) and the plate (1.5 sqrt 1.25 in.) above the main rafters' plane.
      const main = Z0 + 0.5 * j.a.y;
      const top = 100 * IN + 0.5 * (72 * IN - Math.abs(j.a.x - 264 * IN));
      expect((top - main) / IN).toBeCloseTo(1 + 1.5 * Math.sqrt(1.25), 1);
    }
  });
});

describe("ties and purlins", () => {
  const plain = { facets: [S, N], supports: [box("wN", 0, 270.5, 480, 276), box("wS", 0, 12, 480, 17.5)], ridge: { kind: "board" as const, stock: stock("2x10"), postsAt: [], post: null, postBaseZ: null } };
  const tie = (atIn: number, every = 1) => ({ stock: stock("2x6"), atMm: atIn * IN, every });
  it("joins every nth rafter pair at the stated height, cut to the rafters' tops", () => {
    const r = frameRoof(joined({ ...plain, rafterTies: tie(24, 2), collarTies: { stock: stock("2x4"), atMm: 24 * IN, every: 3 } }));
    const ties = r.members.filter((m) => m.role === "rafter_tie");
    expect(ties).toHaveLength(16);
    // Its top is 24 + 5.5 in. above the plate; the rafter's top is 6.106 in. above the plate at the wall's face (y = 12) and gains 0.5 per in.
    const y0 = 12 + (29.5 - (DV - 2)) / 0.5;
    expect(ties[0]!.a.y / IN).toBeCloseTo(y0, 1);
    expect(ties[0]!.lengthMm / IN).toBeCloseTo(288 - 2 * y0, 1);
    const collars = r.members.filter((m) => m.role === "collar_tie");
    expect(collars).toHaveLength(11);
    // The peak is at the ridge board's face, 0.75 in. from the centre: 24 in. down is 48 in. out, each side.
    expect(collars[0]!.lengthMm / IN).toBeCloseTo(2 * (48 + 0.75), 1);
  });
  it("refuses a height no tie can have, and ties with no pairs", () => {
    expect(frameRoof(joined({ ...plain, collarTies: tie(200) })).findings.map((f) => f.code)).toContain("tie-height");
    expect(frameRoof(joined({ ...plain, facets: [S], supports: [box("wS", 0, 12, 480, 17.5), box("wH", 0, 138.5, 480, 144, (100 + 0.5 * 138.5 - DV + 2) * IN)], ridge: null, rafterTies: tie(0) })).findings.map((f) => f.code)).toContain("no-pairs");
  });
  it("carries the rafters on a purlin between the wall and the ridge", () => {
    const pu = { facetId: "f0", upMm: 72 * IN, stock: stock("2x8"), postsAt: [2, 96, 192, 288, 384, 478].map((x) => x * IN), post: stock("2-2x4"), postBaseZ: TOP };
    const r = frameRoof(joined({ ...plain, purlins: [pu] }));
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.members.filter((m) => m.role === "purlin")).toHaveLength(5);
    const rafter = r.members.find((m) => m.key === "R5-f0")!;
    expect(rafter.between).toEqual([{ on: "PU1", atMm: 72 * IN }]);
    expect(r.members.filter((m) => m.facetId === "f1").every((m) => !m.between)).toBe(true);
    expect(frameRoof(joined({ ...plain, purlins: [{ ...pu, facetId: "f9" }] })).findings.map((f) => f.code)).toContain("bad-purlin");
    expect(frameRoof(joined({ ...plain, purlins: [{ ...pu, postsAt: [] }] })).findings.map((f) => f.code)).toContain("purlin-unsupported");
  });
});
