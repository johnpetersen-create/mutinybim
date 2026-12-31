// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * structural.steelWallOptions, corrected (CFS-P5-09). It used to try a wider spacing with the load each stud had at the
 * old one, drop the wall's uplift and header details, and call an option a fit with things nobody had settled. Each of
 * those is shown here beside what it says now. Sources, loads and strengths are synthetic.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { structural, type SteelFramingSearch, type SteelWallSpec } from "@permitzip/bim-script";
import { cfsWallOf, cfsWallTrial, type CfsWallOptionInput as SteelWallOptionInput, type CfsWallSettingsInput } from "../src";
import { ask, CARRIES, compare, HOLDS, S, steelWall } from "./fixtures/steel-choices";
import { edit, IN } from "./fixtures/steel-deck";

type More = Partial<SteelWallSpec>;
const MM = (inches: number) => inches * IN;
const SCREWS = { size: "No. 10-16", diameterIn: 0.19, count: 2, nominalShearLb: 300, edgeIn: 0.6, source: S };
const lifted = (studLb: number): More => ({ systems: { uplift: { combination: S, source: S, studLb, headerPlf: 60, offAnchorIn: 4, screws: SCREWS, opening: { headerTieLb: 900, holdDownLb: 1500, kingNetAreaIn2: 0.3, source: S } }, anchors: { spacingMm: MM(32), shearLb: 900, tensionLb: 3000, bearingLb: 6000, source: S } } }) as More;
const options = (m: ModelState, list: SteelWallOptionInput[], limits?: { verifiedOnly?: boolean }) => ask(m, (ctx) => structural.steelWallOptions(ctx, "SW", list, limits));
const one = async (m: ModelState, o: Omit<SteelWallOptionInput, "name">) => (await options(m, [{ name: "it", ...o }]))[0]!;
const settings = (m: ModelState) => cfsWallOf(m.elements, m.elements.SW!)!.settings;
/** The wall as the function tried it before: the new layout, with the loads as stated and none of the wall's systems. */
function before(m: ModelState, layout: object) {
  const s = settings(m);
  const r = cfsWallTrial(m.elements, m.elements.SW!, { wallId: s.wallId, products: s.products, design: s.design, layout: { ...s.layout, ...layout } } as CfsWallSettingsInput);
  if ("refused" in r) throw new Error(r.refused);
  return { over: r.design.filter((x) => x.status === "over").length, unchecked: r.design.filter((x) => x.status === "not_checked").length, worst: Math.max(...r.design.flatMap((x) => x.checks.map((c) => c.ratio ?? 0))), targets: [...r.design, ...r.assembled].map((x) => x.target) };
}
/** The same framing stated outright. */
const drawn = async (...x: Parameters<typeof steelWall>) => (await compare(await steelWall(...x), "SW", { studs: ["600S162-54"], carries: CARRIES })).current;

describe("the load on each stud, at another spacing", () => {
  it("goes up at a wider one, where the old way called studs that are over a fit", async () => {
    const m = await steelWall({}, { studAxialLb: 3500 });
    const old = before(m, { spacingMm: MM(24) });
    expect([old.over, old.unchecked, old.worst < 1]).toEqual([0, 0, true]);
    const is = await one(m, { spacingMm: MM(24) });
    expect([is.verdict, is.governs!.ratio > 1]).toEqual(["rejected", true]);
    // 3500 lb at 16 in is 5250 at 24.
    expect(is.governs!.ratio).toBeCloseTo((await drawn({ spacingMm: MM(24) }, { studAxialLb: 5250 })).governs!.ratio, 6);
  });

  it("goes down at a closer one, and either way stays open though it passes", async () => {
    const m = await steelWall({}, { studAxialLb: 900 });
    for (const [inches, lb] of [[12, 675], [24, 1350]] as const) {
      const is = await one(m, { spacingMm: MM(inches) });
      expect([is.verdict, is.reasons.join(" ")]).toEqual(["open", expect.stringMatching(/stated on each stud/)]);
      expect(is.governs!.ratio).toBeCloseTo((await drawn({ spacingMm: MM(inches) }, { studAxialLb: lb })).governs!.ratio, 6);
    }
    // The spacing it has now changes nothing.
    expect(await one(m, { spacingMm: MM(16) })).toMatchObject({ verdict: "fits", reasons: [] });
  });
});

describe("what else the wall states", () => {
  it("keeps its uplift, where the old way never looked at it", async () => {
    const m = await steelWall({}, { studAxialLb: 100 }, lifted(150));
    // Its two screws hold 150 lb of uplift, and not the 225 that a stud has at 24 in.
    expect((await one(m, {})).verdict).toBe("fits");
    const old = before(m, { spacingMm: MM(24) });
    expect([old.over, old.targets.filter((x) => /uplift/i.test(x))]).toEqual([0, []]);
    const is = await one(m, { spacingMm: MM(24) });
    expect([is.verdict, is.reasons.join(" ")]).toEqual(["rejected", expect.stringMatching(/uplift/i)]);
    const want = await drawn({ spacingMm: MM(24) }, { studAxialLb: 150 }, lifted(225));
    expect(is.governs).toMatchObject({ target: want.governs!.target, check: want.governs!.check, ratio: expect.closeTo(want.governs!.ratio, 6) });
  });

  it("keeps the header loads, and how the header is put together", async () => {
    const box = { systems: { header: { assembly: "box", detail: S, topTrackFlanges: "down_over_header", ends: { availableLb: 1600, source: S } } } } as More;
    const m = await steelWall({}, { studAxialLb: 100 }, box);
    const now = await one(m, {});
    expect(now.governs!.target).toBe("Header at D1, as assembled");
    expect(before(m, {}).targets).not.toContain("Header at D1, as assembled");
    const cur = (await compare(m, "SW", { studs: ["600S162-54"] })).current;
    expect([now.governs!.target, now.governs!.check, now.governs!.ratio]).toEqual([cur.governs!.target, cur.governs!.check, cur.governs!.ratio]);
    // What is stated along the header stays on it, whatever size is tried.
    const [light, heavy] = [await one(await steelWall({}, { headerPlf: { "*": 200 } }), { header: "600S162-54" }), await one(await steelWall({}, { headerPlf: { "*": 2000 } }), { header: "600S162-54" })];
    expect([light.verdict, heavy.verdict]).toEqual(["open", "rejected"]);
  });
});

describe("evidence that is missing", () => {
  it("leaves an option open, and says what and where to give it", async () => {
    const m = await steelWall();
    for (const [o, what] of [
      [{ stud: "600S162-68", track: "600T125-68" }, /What the bridging holds/], [{ header: "1000S162-54" }, /header/], [{ jacks: 2 }, /jack/], [{ stud: "600S162-43", track: "600T125-43" }, /Not known to be available/],
    ] as const) {
      const is = await one(m, o);
      expect([is.verdict, is.governs!.ratio < 1, is.reasons.join(" ")]).toEqual(["open", true, expect.stringMatching(what)]);
      expect(is.reasons.at(-1)).toMatch(/structural\.optimizeSteelFraming/);
    }
  });

  it("asks when the same size comes from another product", async () => {
    const product = (fyKsi: number) => ({ designation: "600S162-54", maker: `TEST ${fyKsi}`, fyKsi, fuKsi: 65, source: "TEST sheet", status: "verified" as const, checked: { on: "2026-12-30", record: "Synthetic record", how: "document" as const }, selected: true, dimensions: {} });
    const m = await steelWall({}, {}, { products: [product(50)] } as More);
    expect(await one(m, { products: [product(50)] } as never)).toMatchObject({ verdict: "fits", reasons: [] });
    expect(await one(m, { products: [product(45)] } as never)).toMatchObject({ verdict: "open", reasons: expect.arrayContaining([expect.stringMatching(/bridging holds/)]) });
  });

  it("never calls a wall with something unsettled, or no loads, a fit", async () => {
    const { uplift: _, ...rest } = { connections: S, anchorage: S, top_track: S, opening_track: S, header_ends: S, uplift: S, lateral: S };
    expect(await one(await steelWall({}, { separately: rest }), {})).toMatchObject({ verdict: "open", reasons: expect.arrayContaining([expect.stringMatching(/uplift/i)]) });
    const m = await steelWall();
    const layout = settings(m).layout! as SteelWallSpec["layout"];
    const bare = await edit(m, (ctx) => { structural.steelWall(ctx, { wallId: "W-1", id: "SW", layout }); });
    expect(settings(bare).design).toBeNull();
    expect(await one(bare, { spacingMm: MM(24) })).toMatchObject({ verdict: "open", reasons: expect.arrayContaining(["No loads are stated"]) });
  });

  it("doesn't send anyone to the search for a check that no evidence settles", async () => {
    const p = { designation: "600S162-54", maker: "TEST", fyKsi: 57, fuKsi: 65, source: "TEST sheet", status: "verified" as const, checked: { on: "2026-12-30", record: "Synthetic record", how: "document" as const }, selected: true, dimensions: {} };
    const is = await one(await steelWall(), { products: [p] } as never);
    expect([is.verdict, is.reasons.join(" ")]).toEqual(["open", expect.stringMatching(/outside the tested range/)]);
    expect(is.reasons.join(" ")).not.toMatch(/optimizeSteelFraming/);
  });
});

describe("choosing one", () => {
  const list: SteelWallOptionInput[] = [{ name: "a", stud: "600S162-68", track: "600T125-68" }, { name: "b", spacingMm: MM(24) }, { name: "c", spacingMm: MM(12) }, { name: "d", header: "1000S162-54" }, { name: "e", kings: 2 }, { name: "f", stud: "600S162-33", track: "600T125-33" }];
  const asked = (o: SteelWallOptionInput): SteelFramingSearch => ({ ...(o.stud ? { studs: [o.stud] } : {}), ...(o.track ? { tracks: [o.track] } : {}), ...(o.header ? { headers: [o.header] } : {}), ...(o.spacingMm ? { spacingsMm: [o.spacingMm] } : {}), ...(o.kings ? { kings: [o.kings] } : {}) }) as SteelFramingSearch;

  it("reads as the search does when nobody vouches for anything", async () => {
    const m = await steelWall({}, { studAxialLb: 900 }, lifted(100));
    const rows = await options(m, list);
    const said = { feasible: "fits", incomplete: "open", failed: "rejected", unsupported: "open" } as const;
    for (const o of list) {
      const [is, c] = [rows.find((x) => x.name === o.name)!, (await compare(m, "SW", asked(o))).candidates[0]!];
      expect([o.name, is.verdict, is.weightLb, is.governs!.ratio]).toEqual([o.name, said[c.standing], c.amounts.weightLb, c.governs!.ratio]);
    }
  });

  it("is for structural.optimizeSteelFraming, which takes the evidence and puts it on", async () => {
    const m = await steelWall({}, { studAxialLb: 900 });
    expect((await one(m, { spacingMm: MM(24) })).verdict).toBe("open");
    const search = { spacingsMm: [MM(24)], carries: { studLoad: S, evidence: HOLDS } };
    const r = await compare(m, "SW", search);
    expect(r.candidates[0]!.standing).toBe("feasible");
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search }); });
    expect([settings(next).design!.studAxialLb, settings(m).design!.studAxialLb]).toEqual([1350, 900]);
  });
});
