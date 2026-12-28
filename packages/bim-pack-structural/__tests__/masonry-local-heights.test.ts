/**
 * @jest-environment node
 *
 * Checks of a wall whose base steps or whose top steps or slopes, each length
 * at its own height; a wall above that follows such a top; and three masonry
 * walls that meet at a point.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { masonryWallOf } from "../src";
import type { ModelState, Wall } from "@permitzip/bim-kernel";
import { building, structural, units, type MasonryWallSpec } from "@permitzip/bim-script";
import { at, clashesOf, codes, empty, LAYOUT, read, run, shared } from "./masonry-model-kit";

installFirstPartyAddOns();
const { in: inch } = units;
const IN = 25.4, L = 239.625;
type Layout = Partial<MasonryWallSpec["layout"]>;
type Design = NonNullable<MasonryWallSpec["design"]>;
const TMS = { type: "record_determination", determinationId: "det-tms", subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: "TMS 402-16", value: "TMS 402-16", inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "source_reference", value: "SAMPLE" }], reasoning: "SAMPLE", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2016", confidence: "high" };
const DESIGN: Design = {
  method: "strength", combination: "SAMPLE: 0.9D + 1.0W", loadSource: "SAMPLE", material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE" },
  wall: { axialPlf: 900, eccentricityIn: 1, wallPsf: 55, transversePsf: 25, ductilityAxialPlf: 1200, service: { axialPlf: 700, wallPsf: 46, transversePsf: 15 }, ends: "pinned" },
};
const segment = (name: string, fromIn: number, toIn: number) => ({ name, fromIn, toIn, axialLb: 6000, shearLb: 3000, momentLbFt: 15_000, type: "ordinary" as const, frictionMu: 0.7 });
async function wall(o: { layout?: Layout; design?: Partial<Design>; body?: NonNullable<Wall["bodyProfile"]> }) {
  let [set, id] = ["", ""];
  const { model } = await run(empty(), (ctx) => {
    ctx.edit(TMS as unknown as Parameters<typeof ctx.edit>[0]);
    const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
    id = building.wall(ctx, { level, from: at(0, 0), to: at(L, 0), thickness: inch(7.625), height: inch(120) });
    set = structural.masonryWall(ctx, { wallId: id, layout: { ...LAYOUT, lapIn: 40, ...o.layout }, design: { ...DESIGN, ...o.design } });
  });
  const shaped: ModelState = o.body ? { ...model, elements: { ...model.elements, [id]: { ...(model.elements[id] as Wall), bodyProfile: o.body } } } : model;
  return { model: shaped, set, id, r: read(shaped, set) };
}
const row = (r: ReturnType<typeof read>, name: RegExp) => r.design.find((x) => name.test(x.target))!;

describe("each length at its own height", () => {
  it("checks both sides of a stepped base, each by the calculation for that height", async () => {
    const { r, model, set } = await wall({ layout: { steps: [{ atIn: 120, riseIn: 16 }] }, design: { segments: [segment("low", 0, 112), segment("across", 90, 150)] } });
    const [tall, short] = [row(r, /^Wall, 0'-0" to 10'-0"/), row(r, /^Wall, 10'-0" to /)];
    // 25 psf over 10 ft and over 8.667 ft: wL2/8 is 312.5 and 234.7 lb-ft, before the load down adds its own.
    const m = (x: typeof tall) => x.result!.checks.find((c) => c.key === "flexure")!.demand!;
    expect(tall.result!.checks[0]!.how).toMatch(/^Governed where it is 10\.00 ft high\./);
    expect(short.result!.checks[0]!.how).toMatch(/8\.67 ft high/);
    expect(m(tall) - m(short)).toBeGreaterThan(312.5 - 234.7);
    expect([tall.status, short.status]).toEqual(["ok", "ok"]);
    // A metric project reads the same lengths in millimetres.
    const metric = withModelStatePacks(model, () => masonryWallOf(model.elements, model.elements[set]!, "metric")!);
    expect(metric.design.map((x) => x.target).filter((t) => t.includes("out of plane"))).toEqual([
      "0 mm-3 048 mm: out of plane per 304.8 mm",
      "3 048 mm-6 096 mm: out of plane per 304.8 mm",
    ]);
    expect(row(r, /Segment low/).result).not.toBeNull();
    expect(row(r, /Segment across/)).toMatchObject({ status: "not_checked", why: expect.stringMatching(/steps inside this segment/) });
  });
  it("checks a sloped top at its tallest, its lowest and between, and shows the worst", async () => {
    const at0 = await wall({ body: [{ atMm: 0, baseMm: 0, topMm: 88 * IN }, { atMm: Math.round(L * IN), baseMm: 0, topMm: 120 * IN }] });
    const x = row(at0.r, /each foot out of plane/);
    expect(x.target).toBe("Wall, each foot out of plane");
    expect(x.result!.checks[0]!.how).toMatch(/Governed where it is 10\.00 ft high, of 5 heights from 7\.33 to 10\.00 ft/);
    const level = await wall({});
    expect(x.result!.worst!).toBeCloseTo(row(level.r, /each foot out of plane/).result!.worst!, 3);
  });
  it("works out each plate's bolts at the top they stand in", async () => {
    const top = [{ atMm: 0, baseMm: 0, topMm: 80 * IN }, { atMm: Math.round(120 * IN) - 1, baseMm: 0, topMm: 80 * IN }, { atMm: Math.round(120 * IN), baseMm: 0, topMm: 120 * IN }, { atMm: Math.round(L * IN), baseMm: 0, topMm: 120 * IN }];
    const anchors: Layout = { anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, for: "plate", source: "SAMPLE" } };
    const { r } = await wall({ body: top, layout: anchors, design: { anchors: { type: "headed", fyPsi: 36_000, upliftPlf: 100, alongPlf: 50, acrossPlf: 150, source: "SAMPLE" } } });
    const x = row(r, /Anchor bolts/);
    expect(x.result).not.toBeNull();
    // The 10 ft length leans most: 25 x 5 + 900 x 1 / 120.
    expect(x.result!.checks.find((c) => c.key === "top_reaction")!.demand).toBeCloseTo(132.5, 6);
  });
  it("says where a wall above misses the top it stands on, and accepts one that follows it", async () => {
    const step = [{ atMm: 0, baseMm: 0, topMm: 80 * IN }, { atMm: Math.round(120 * IN) - 1, baseMm: 0, topMm: 80 * IN }, { atMm: Math.round(120 * IN), baseMm: 0, topMm: 120 * IN }, { atMm: Math.round(L * IN), baseMm: 0, topMm: 120 * IN }];
    const base = await wall({ body: step });
    const stack = async (body: NonNullable<Wall["bodyProfile"]>, flip = false) => {
      let up = "";
      const { model } = await run(base.model, (ctx) => {
        const level = Object.values(base.model.elements).find((e) => e.kind === "level")!.id;
        up = building.wall(ctx, { level, from: flip ? at(L, 0) : at(0, 0), to: flip ? at(0, 0) : at(L, 0), thickness: inch(5.5), height: inch(96) });
        structural.masonryWall(ctx, { wallId: base.id, layout: { ...LAYOUT, lapIn: 40, aboveId: up, anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, source: "SAMPLE" } } });
      });
      return read({ ...model, elements: { ...model.elements, [up]: { ...(model.elements[up] as Wall), bodyProfile: body } } }, base.set);
    };
    const over = (tops: readonly (readonly [number, number])[]) => tops.map(([u, z]) => ({ atMm: Math.round(u * IN), baseMm: z * IN, topMm: 200 * IN }));
    const good = await stack(over([[0, 80], [119.96, 80], [120, 120], [L, 120]]));
    expect(codes(good).filter((c) => c.startsWith("above"))).toEqual([]);
    expect(codes(await stack(over([[0, 120], [L - 120, 120], [L - 119.96, 80], [L, 80]]), true)).filter((c) => c.startsWith("above"))).toEqual([]);
    const flat = await stack(over([[0, 120], [L, 120]]));
    expect(flat.findings.find((f) => f.code === "above-gap")?.message).toMatch(/doesn't follow/);
  });
});

describe("three walls at a point", () => {
  const meet = async (joints: { pair?: number; third?: number }) => {
    const ids = ["", "", ""], sets = ["", "", ""];
    const { model } = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      for (const [i, [x, y]] of ([[-120, 0], [120, 0], [0, 120]] as const).entries()) ids[i] = building.wall(ctx, { level, from: at(0, 0), to: at(x, y), thickness: inch(7.625), height: inch(96) });
      const kept = (id: string, jointIn?: number): Layout => (jointIn === undefined ? {} : { junctions: { [id]: { how: "isolated", detail: "SAMPLE: J1", jointIn } } });
      for (const [i, more] of [kept(ids[1]!, joints.pair), {}, kept(ids[0]!, joints.third)].entries()) sets[i] = structural.masonryWall(ctx, { wallId: ids[i]!, layout: { ...LAYOUT, ...more } });
    });
    return { model, ids, sets, all: sets.map((s) => read(model, s)) };
  };
  it("lays two in line apart at a joint, a third apart from both, and counts each joint once", async () => {
    const t = await meet({ pair: 0.5, third: 0.375 });
    const joints = t.all.flatMap((r) => r.joints);
    expect(joints.map((j) => [j.kind, j.widthIn]).sort()).toEqual([["isolation", 0.375], ["isolation", 0.5]]);
    // The third stops at the face, half a wall and the joint from the point.
    expect(t.all[2]!.startMm / IN).toBeCloseTo(3.8125 + 0.375, 3);
    expect(t.all.slice(0, 2).map((r) => Math.round((r.startMm / IN) * 1000) / 1000).sort()).toEqual([0, 0.5]);
    for (const [a, b] of [[0, 1], [0, 2], [1, 2]] as const) {
      expect(shared(t.all[a]!, t.all[b]!)).toEqual([]);
      expect(await clashesOf(t.model, [t.sets[a]!, t.sets[b]!])).toEqual([]);
    }
    expect(t.all.every((r) => r.complete)).toBe(true);
  });
  it("refuses them with a joint missing, and says what to state", async () => {
    for (const joints of [{}, { pair: 0.5 }, { third: 0.375 }]) {
      const t = await meet(joints);
      expect(t.all[2]!.findings.find((f) => f.code === "end-start")?.message).toMatch(/kept apart by a joint, with jointIn/);
      expect(t.all[2]!.complete).toBe(false);
    }
  });
});
