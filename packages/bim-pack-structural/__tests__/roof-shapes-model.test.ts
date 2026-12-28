/**
 * @jest-environment node
 *
 * Roofs of several pitches, drawn with building.roof({ shape }) and framed: a gambrel, a mansard, a Dutch hip, a hip
 * with its own pitch on each edge, an arched roof in facets and a flat roof. Heights and spans are worked by hand.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, playCopy, KINDS_ADDON_OWNED_FEATURE, kindRowOf, signedPolygonArea, surfaceFaceRow, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type FrameRoofSpec, type RoofShapeSpec, type ScriptContext } from "@permitzip/bim-script";
import { roofFramingOf } from "../src";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes"];
const { ft, in: inch } = units;
const IN = 25.4;
const FT = 304.8;

async function run(body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const model: ModelState = { modelId: "roof-shapes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:roof-shapes" }));
  if (output.kind !== "edits") throw new Error(output.kind);
  let cur = model;
  withUpgradePolicy(() => true, () => { for (const cmd of output.batches as readonly Command[]) { const r = executeCommand(cur, cmd); if (!r.ok) throw new Error(r.error.message); cur = { ...r.model, revision: (cur.revision + 1) as Revision }; } });
  return cur;
}

/** The plumb depth of a 2x8 at this rise, in inches. */
const dv = (rise: number) => 7.25 * Math.sqrt(1 + rise * rise);
interface House { readonly shape?: RoofShapeSpec; readonly w?: number; readonly d?: number; readonly baseIn: number; readonly framing: Partial<FrameRoofSpec>; readonly points?: readonly (readonly [number, number])[]; readonly walls?: (ctx: ScriptContext) => void; readonly supports?: readonly string[] }
/** Four 2x6 walls, 8 ft tall, flush with a 40 ft by 24 ft roof's edges, and its framing. */
const house = (h: House) => run((ctx) => {
  const [w, d] = [h.w ?? 40, h.d ?? 24];
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const t = inch(2.75);
  const e = (v: number) => inch(v * 12 - 2.75);
  const wall = (id: string, from: { x: ReturnType<typeof ft>; y: ReturnType<typeof ft> }, to: typeof from) => building.wall(ctx, { id, level: "L1", from, to, thickness: inch(5.5), height: ft(8) });
  if (!h.points) {
    wall("S", { x: t, y: t }, { x: e(w), y: t }); wall("N", { x: t, y: e(d) }, { x: e(w), y: e(d) });
    wall("W", { x: t, y: t }, { x: t, y: e(d) }); wall("E", { x: e(w), y: t }, { x: e(w), y: e(d) });
  }
  h.walls?.(ctx);
  const points = (h.points ?? [[0, 0], [w, 0], [w, d], [0, d]]).map(([x, y]) => ({ x: ft(x), y: ft(y) }));
  building.roof(ctx, { id: "RF", level: "L1", points, thickness: inch(6), baseOffset: inch(h.baseIn), ...(h.shape ? { shape: h.shape } : {}) });
  structural.frameRoof(ctx, { roof: "RF", id: "RFF", rafterSize: "2x8", spacing: inch(16), supports: h.supports ?? ["S-1", "N-1", "W-1", "E-1"], ...h.framing });
});
const read = (m: ModelState) => { const r = roofFramingOf(m.elements, m.elements.RFF!); if (!r) throw new Error("no framing"); return r; };
const errors = (m: ModelState) => read(m).findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message);
const under = (m: ModelState, x: number, y: number) => (surfaceFaceRow("architecture.roof")!.faceAt(m.elements.RF!, m.elements, { x: x * FT, y: y * FT })!.underside) / IN;
const area = (m: ModelState) => surfaceFaceRow("architecture.roof")!.planarFacets!(m.elements.RF!, m.elements)!.reduce((s, r) => s + Math.abs(signedPolygonArea(r)), 0) / FT / FT;

describe("a gambrel", () => {
  // 24 ft deep: 20 in 12 for the first 6 ft, then 6 in 12 to the ridge at 12 ft.
  const LOW = 20 / 12;
  const base = 96 + dv(LOW) - 3; // a 3 in. heel at the walls' outer face
  const shape: RoofShapeSpec = { form: "gambrel", directionDeg: 90, lowerRise: LOW, upperRise: 0.5, breakIn: ft(6) };
  const ridge = { kind: "beam" as const, size: "3-2x12", posts: [inch(2.75), ft(20), inch(480 - 2.75)], postSize: "6x6", postBase: ft(0) };
  const breaks = { size: "2-2x10", posts: [inch(2.75), ft(10), ft(20), ft(30), inch(480 - 2.75)], postSize: "4x4", postBase: ft(0) };

  it("is four planes: 120 in. up at the break and 156 in. at the ridge, drawn as four blocks", async () => {
    const m = await house({ shape, baseIn: base, framing: { ridge, breaks } });
    expect(under(m, 5, 6) - base).toBeCloseTo(120, 2);
    expect(under(m, 5, 12) - base).toBeCloseTo(156, 2);
    expect(under(m, 5, 18) - base).toBeCloseTo(120, 2);
    expect(area(m)).toBeCloseTo(960, 3);
    const solid = kindRowOf("architecture.roof")!.solid!(m.elements.RF!, { elements: m.elements, floorMm: 0 } as never);
    expect(solid?.form === "prisms" ? solid.blocks.map((b) => Math.round((b.z0 / IN - base) * 10) / 10 + 0) : []).toEqual([0, 120, 120, 0]);
  });

  it("frames both pitches onto purlin beams at the breaks, with nothing left over", async () => {
    const m = await house({ shape, baseIn: base, framing: { ridge, breaks } });
    expect(errors(m)).toEqual([]);
    const { members } = read(m);
    const rafters = members.filter((x) => x.role === "rafter");
    // 31 layouts across 40 ft, four planes.
    expect(rafters).toHaveLength(4 * 31);
    const lower = rafters.find((x) => x.key === "R5-f0")!;
    const upper = rafters.find((x) => x.key === "R5-f1")!;
    expect(lower.bearsOn).toEqual(["S-1", "BK1"]);
    expect(upper.bearsOn).toEqual(["BK1", "RB1"]);
    // Cut lengths: 72 in. of run at 20/12, and 72 less half the 4.5 in. ridge at 6/12.
    expect(lower.lengthMm / IN).toBeCloseTo(72 * Math.sqrt(1 + LOW * LOW), 1);
    expect(upper.lengthMm / IN).toBeCloseTo((72 - 2.25) * Math.sqrt(1.25), 1);
    // The beam's top is where the upper rafters' undersides are half its width past the break, so they sit on all of it.
    const beam = members.find((x) => x.key === "BK1-1p1")!;
    expect(beam.top.z / IN - base).toBeCloseTo(120 - dv(0.5) + 1.5 * 0.5, 2);
    expect(upper.bearingMm![0] / IN).toBeCloseTo(1.5, 2);
    expect(beam.role).toBe("purlin");
    expect(members.filter((x) => x.role === "post")).toHaveLength(3 + 2 * 5);
  });

  it("sits on walls at the breaks when no beam is stated, and says what is missing when there is none", async () => {
    const none = await house({ shape, baseIn: base, framing: { ridge } });
    expect(errors(none).join(" ")).toMatch(/No listed wall under/);
    const top = base + 120 - dv(0.5) + 0.5 * 2.75;
    const m = await house({ shape, baseIn: base, framing: { ridge }, supports: ["S-1", "N-1", "K1-1", "K2-1"], walls: (ctx) => {
      for (const [id, y] of [["K1", 6], ["K2", 18]] as const) building.wall(ctx, { id, level: "L1", from: { x: ft(0), y: ft(y) }, to: { x: ft(40), y: ft(y) }, thickness: inch(5.5), height: inch(top) });
    } });
    expect(errors(m)).toEqual([]);
    expect(read(m).members.find((x) => x.key === "R5-f0")!.bearsOn).toEqual(["S-1", "K1-1"]);
    expect(read(m).members.find((x) => x.key === "R5-f1")!.bearsOn).toEqual(["K1-1", "RB1"]);
  });
});

describe("a mansard", () => {
  const base = 96 + dv(2) - 4;
  it("has two pitches off every edge, hips in two pieces, and one post under each corner of its beams", async () => {
    const m = await house({
      shape: { form: "mansard", lowerRise: 2, upperRise: 0.25, breakIn: ft(4) }, baseIn: base,
      framing: { hipSize: "2-2x10", ridge: { kind: "beam", size: "3-2x12", posts: [inch(3), inch(16 * 12 - 3)], postSize: "6x6", postBase: ft(0) }, breaks: { size: "2-2x10", postsByBreak: { BK1: [ft(0), ft(8), ft(16)], BK2: [ft(0), ft(16), ft(32)], BK3: [ft(0), ft(16), ft(32)], BK4: [ft(0), ft(8), ft(16)] }, postSize: "4x4", postBase: ft(0) } },
    });
    expect(under(m, 20, 4) - base).toBeCloseTo(96, 2);
    expect(under(m, 20, 12) - base).toBeCloseTo(96 + 96 * 0.25, 2);
    expect(area(m)).toBeCloseTo(960, 3);
    expect(errors(m)).toEqual([]);
    const { members } = read(m);
    const hips = members.filter((x) => x.role === "hip_rafter");
    expect(hips).toHaveLength(8);
    expect(hips.filter((x) => x.bearsOn![1].startsWith("BK"))).toHaveLength(4);
    expect(hips.filter((x) => x.bearsOn![0].startsWith("BK") && x.bearsOn![1] === "RB1")).toHaveLength(4);
    // Four corners and four middles, not twelve.
    expect(members.filter((x) => x.role === "post" && x.key.startsWith("BK"))).toHaveLength(8);
  });
  it("frames a flat top as joists the way the engineer states, and asks when it isn't stated", async () => {
    const shape: RoofShapeSpec = { form: "mansard", lowerRise: 2, upperRise: 0, breakIn: ft(4) };
    const breaks = { size: "2-2x10", postsByBreak: { BK1: [ft(0), ft(8), ft(16)], BK2: [ft(0), ft(16), ft(32)], BK3: [ft(0), ft(16), ft(32)], BK4: [ft(0), ft(8), ft(16)] }, postSize: "4x4", postBase: ft(0) };
    const asked = await house({ shape, baseIn: base, framing: { hipSize: "2-2x10", breaks } });
    expect(errors(asked).join(" ")).toMatch(/is flat: state which way its joists run/);
    const m = await house({ shape, baseIn: base, framing: { hipSize: "2-2x10", breaks, flatDirectionDeg: 90 } });
    expect(read(playCopy(m).model).members).toEqual(read(m).members);
    expect(errors(m)).toEqual([]);
    const flat = read(m).members.filter((x) => x.role === "rafter" && x.slope === 0);
    expect(flat.length).toBeGreaterThan(20);
    expect(flat.every((x) => x.bearsOn!.every((b) => b.startsWith("BK")))).toBe(true);
    // 16 ft between the beams' centres, less the half of each half-bearing: 1.5 in. seats centred 0.75 in. in.
    expect(flat[5]!.spanMm! / IN).toBeCloseTo(192 - 1.5, 1);
  });
});

describe("a Dutch hip", () => {
  const base = 96 + dv(0.5) - 2;
  const shape: RoofShapeSpec = { form: "dutch_hip", directionDeg: 90, rise: 0.5, gabletIn: ft(6) };
  it("keeps the ridge out to a gablet over each end plane, with a rafter at the gablet's edge", async () => {
    const m = await house({
      shape, baseIn: base,
      framing: { hipSize: "2x10", ridge: { kind: "beam", size: "3-2x12", posts: [inch(3), ft(14), inch(28 * 12 - 3)], postSize: "6x6", postBase: ft(0) }, breaks: { size: "2-2x10", posts: [ft(0), ft(6), ft(12)], postSize: "4x4", postBase: ft(0) } },
    });
    expect(under(m, 3, 12) - base).toBeCloseTo(18, 2);
    expect(under(m, 5.99, 12) - base).toBeCloseTo(36, 0);
    expect(under(m, 6.01, 12) - base).toBeCloseTo(72, 2);
    expect(area(m)).toBeCloseTo(960, 3);
    expect(errors(m)).toEqual([]);
    const { members } = read(m);
    const ends = members.filter((x) => x.facetId === "f2" && x.role === "rafter");
    expect(ends.length).toBeGreaterThan(5);
    expect(ends.every((x) => x.bearsOn![1].startsWith("BK"))).toBe(true);
    expect(members.filter((x) => /^RE\d-f0$/.test(x.key)).map((x) => Math.round(x.a.x / IN * 100) / 100)).toEqual([72.75, 407.25]);
    expect(members.filter((x) => x.role === "hip_rafter").every((x) => x.bearsOn![1].startsWith("BK"))).toBe(true);
  });
});

describe("a hip with its own pitch on each edge", () => {
  it("covers a five-sided outline and frames hips that aren't at 45 degrees", async () => {
    const points = [[0, 0], [30, 0], [36, 12], [30, 24], [0, 24]] as const;
    const base = 96 + dv(0.5) - 2;
    const rises = [0.5, 0.5, 0.5, 0.5, null];
    const m = await house({
      shape: { form: "hip", rises }, points, baseIn: base, supports: ["P1-1", "P2-1", "P3-1", "P4-1", "P5-1"],
      framing: { hipSize: "2-2x12", ridge: { kind: "beam", size: "3-2x12", posts: [inch(3), ft(10), ft(20)], postSize: "6x6", postBase: ft(0) } },
      walls: (ctx) => points.forEach((p, i) => { const q = points[(i + 1) % 5]!; const l = Math.hypot(q[0] - p[0], q[1] - p[1]); const n = [-(q[1] - p[1]) / l, (q[0] - p[0]) / l] as const; const o = 2.75; building.wall(ctx, { id: `P${i + 1}`, level: "L1", from: { x: inch(p[0] * 12 + n[0] * o), y: inch(p[1] * 12 + n[1] * o) }, to: { x: inch(q[0] * 12 + n[0] * o), y: inch(q[1] * 12 + n[1] * o) }, thickness: inch(5.5), height: ft(8) }); }),
    });
    expect(area(m)).toBeCloseTo(30 * 24 + 0.5 * 24 * 6, 2);
    // Every point is under the lowest of the planes up from its edges.
    expect(under(m, 10, 12) - base).toBeCloseTo(72, 2);
    expect(under(m, 0, 6) - base).toBeCloseTo(36, 2);
    expect(read(m).findings.map((f) => f.code)).not.toContain("unsupported-geometry");
    expect(errors(m)).toEqual([]);
  });
  it("refuses an outline with an inside corner, and a list of rises that doesn't match its edges", async () => {
    const at = (points: readonly (readonly [number, number])[], shape: RoofShapeSpec) => run((ctx) => { building.level(ctx, { id: "L1", name: "1", elevation: ft(0) }); building.roof(ctx, { level: "L1", points: points.map(([x, y]) => ({ x: ft(x), y: ft(y) })), shape }); });
    await expect(at([[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]], { form: "hip", rises: [1, 1, 1, 1, 1, 1] })).rejects.toThrow(/no inside corner/);
    await expect(at([[0, 0], [20, 0], [20, 10], [0, 10]], { form: "hip", rises: [1, 1] })).rejects.toThrow(/one rise for each of the outline's 4 edges/);
    await expect(at([[0, 0], [20, 0], [20, 10], [0, 10]], { form: "gambrel", directionDeg: 90, lowerRise: 0.2, upperRise: 0.5, breakIn: ft(2) })).rejects.toThrow(/lower rise is above/);
    await expect(at([[0, 0], [20, 0], [20, 10], [0, 10]], { form: "gambrel", directionDeg: 90, lowerRise: 2, upperRise: 0.5, breakIn: ft(6) })).rejects.toThrow(/less than 5'-0" from the eave/);
  });
});

describe("an arched roof", () => {
  it("follows the circle at every joint and frames each facet between purlin beams", async () => {
    // 24 ft span, 6 ft rise: R = (12² + 6²) / 12 = 15 ft. Seven facets of equal angle.
    const half = Math.asin(12 / 15);
    const first = Math.tan(half - half / 7);
    const base = 96 + dv(first) - 3;
    const m = await house({
      shape: { form: "arched", directionDeg: 90, height: ft(6), segments: 7 }, baseIn: base,
      framing: { flatDirectionDeg: 90, breaks: { size: "2-2x10", posts: [inch(3), ft(10), ft(20), ft(30), inch(477)], postSize: "4x4", postBase: ft(0) } },
    });
    const rise = (y: number) => (Math.sqrt(225 - (y - 12) ** 2) - 9) * 12;
    for (let i = 0; i <= 7; i++) { const y = 12 + 15 * Math.sin(-half + (2 * half * i) / 7); expect(under(m, 5, Math.min(24, Math.max(0, y))) - base).toBeCloseTo(rise(y), 1); }
    expect(errors(m)).toEqual([]);
    expect(read(m).members.filter((x) => x.role === "rafter")).toHaveLength(7 * 31);
    expect(new Set(read(m).members.filter((x) => x.role === "purlin").map((x) => x.key.split("-")[0])).size).toBe(6);
  });
});

describe("a flat roof", () => {
  it("frames joists from wall to wall the stated way", async () => {
    const m = await house({ baseIn: 96 + 7.25, framing: { flatDirectionDeg: 90 } });
    expect(errors(m)).toEqual([]);
    const joists = read(m).members.filter((x) => x.role === "rafter");
    expect(joists).toHaveLength(31);
    expect(joists[4]!.bearsOn).toEqual(["S-1", "N-1"]);
    expect(joists[4]!.spanMm! / IN).toBeCloseTo(288 - 5.5, 2);
    expect(joists[4]!.slope).toBe(0);
  });
});
