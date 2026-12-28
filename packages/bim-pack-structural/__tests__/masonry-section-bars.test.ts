/**
 * @jest-environment node
 *
 * A section through cut masonry shows its bars, a lintel's stirrups with them,
 * where they are laid. The cut's one fill hid them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildViewPickIndex, buildViewScene, commandSchema, executeCommand, pickAt, withUpgradePolicy, type ModelState, type SectionGraphicsContext, type ViewElement } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, documents, structural, units, type MasonryWallSpec } from "@permitzip/bim-script";
import { masonrySectionBars } from "../src/masonry/masonry-section-bars";
import { at, empty, LAYOUT, read, run } from "./masonry-model-kit";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const T = 7.625 / 2;
const LINTEL: MasonryWallSpec["layout"]["lintel"] = { courses: 2, bearingIn: 7.625, bars: { size: 5, count: 2 }, stirrups: { size: 3, spacingIn: 8, topBars: { size: 4, count: 1 } } };
interface Made { model: ModelState; set: string; view: string }
async function cut(a: readonly [number, number], b: readonly [number, number], o: { scale?: number; lintel?: MasonryWallSpec["layout"]["lintel"] } = {}): Promise<Made> {
  const out = { set: "", view: "" };
  const { model } = await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "L1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: at(T, T), to: at(287.625 - T, T), thickness: inch(2 * T), height: inch(120) });
    building.wallOpening(ctx, { wall, along: inch(68), sill: inch(0), width: inch(40.375), height: inch(88), mark: "D1" });
    out.set = structural.masonryWall(ctx, { wallId: wall, layout: { ...LAYOUT, lintel: o.lintel ?? LINTEL! } });
    out.view = documents.sectionView(ctx, { name: "Cut", from: at(...a), to: at(...b), direction: 1, depth: ft(2), scale: o.scale ?? 12, discipline: "structure", crop: { from: { x: ft(-1), y: ft(-1) }, to: { x: ft(26), y: ft(11) } } });
  });
  return { model, ...out };
}
/** A bar's fill has a grey of its own. */
const drawn = (m: Made) => withModelStatePacks(m.model, () => {
  const { primitives } = buildViewScene(m.model, m.view).scene;
  return { bars: primitives.filter((p) => p.kind === "fill" && Math.abs(p.grey - 0x26 / 255) < 0.005).length, dashed: primitives.filter((p) => p.kind === "line" && p.dash !== undefined).length };
});
/** What the row says, in mm of the view. */
const shapes = (m: Made, a: readonly [number, number], b: readonly [number, number], detail: "coarse" | "medium" = "medium") => withModelStatePacks(m.model, () => {
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]), axis = { x: (b[0] - a[0]) / long, y: (b[1] - a[1]) / long };
  const ctx: SectionGraphicsContext = { elements: m.model.elements, scale: 12, detail, floorMm: 0, cutStart: { x: a[0] * 25.4, y: a[1] * 25.4 }, axis, look: { x: -axis.y, y: axis.x }, depthMm: 600 };
  return masonrySectionBars(ctx, m.model.elements[m.set]!).map((g) => {
    if (g.graphic.form !== "polyline") throw new Error("a bar is an outline");
    const xs = g.graphic.points.map((p) => p.x / 25.4), zs = g.graphic.points.map((p) => p.y / 25.4);
    return { dot: g.graphic.points.length > 4, hidden: g.graphic.dash === "hidden", x: [Math.min(...xs), Math.max(...xs)] as const, z: [Math.min(...zs), Math.max(...zs)] as const };
  });
});
const ACROSS = [[T + 70, -20], [T + 70, 40]] as const, ALONG = [[0, T], [287.625, T]] as const;

describe("bars in a section through masonry", () => {
  it("prints a lintel's bars and its next stirrup in a cut across it, over the cut's own fill", async () => {
    const m = await cut(...ACROSS);
    // Two bars at the bottom of the lintel, one at its top and two in the bond beam.
    expect(drawn(m)).toMatchObject({ bars: 5 });
    expect(drawn(m).dashed).toBeGreaterThan(0);
    const all = shapes(m, ...ACROSS), laid = read(m.model, m.set).bars.filter((b) => b.role === "lintel");
    for (const b of laid) expect(all.some((s) => s.dot && !s.hidden && Math.abs((s.z[0] + s.z[1]) / 2 - (b.z0 + b.z1) / 50.8) < 0.01 && Math.abs((s.x[0] + s.x[1]) / 2 - (20 + T + (b.v0 + b.v1) / 50.8)) < 0.01)).toBe(true);
    // One stirrup, whole: its leg and both hooks.
    const stirrup = all.filter((s) => s.hidden);
    expect(stirrup.length).toBe(1 + (read(m.model, m.set).bars.find((b) => b.role === "stirrup")!.legs ?? []).length);
  });

  it("prints bars on both near-parallel inclinations through the wall", async () => {
    for (const [from, to] of [[3.75, 8.25], [8.25, 3.75]] as const) {
      const m = await cut([0, from], [287.625, to]);
      expect(drawn(m).bars).toBeGreaterThan(0);
    }
  });

  it("runs the bars along a cut along the wall, solid in the cut and dashed beside it", async () => {
    const m = await cut(...ALONG);
    const all = shapes(m, ...ALONG);
    const r = read(m.model, m.set);
    const uprights = r.bars.filter((b) => ["vertical", "jamb", "end"].includes(b.role));
    expect(all.filter((s) => !s.hidden && !s.dot && s.z[1] - s.z[0] > 12).length).toBeGreaterThanOrEqual(uprights.length);
    // The bottom bars stand each side of the middle, so the cut passes between them.
    expect(all.filter((s) => s.hidden && s.x[1] - s.x[0] > 50 && s.z[1] < 100)).toHaveLength(2);
    expect(drawn(m).bars).toBeGreaterThan(uprights.length);
  });

  it("draws none where a bar can't be read, where the cut misses the wall, or for a maker's lintel", async () => {
    expect(drawn(await cut(...ACROSS, { scale: 48 })).bars).toBe(0);
    expect(shapes(await cut(...ACROSS), ...ACROSS, "coarse")).toEqual([]);
    expect(drawn(await cut([0, -6], [287.625, -6])).bars).toBe(0);
    const askew = await cut([T + 40, -20], [T + 100, 40]);
    expect(shapes(askew, [T + 40, -20], [T + 100, 40])).toEqual([]);
    const precast = await cut(...ACROSS, { lintel: { type: "precast", courses: 2, bearingIn: 7.625, product: "Synthetic lintel", source: "Synthetic" } });
    expect(shapes(precast, ...ACROSS).filter((s) => s.z[1] < 110)).toEqual([]);
  });

  it("prints a bar once where one is also modeled, and a modeled bar of its own where none is laid", async () => {
    const m = await cut(...ACROSS);
    const laid = read(m.model, m.set).bars.find((b) => b.role === "lintel");
    if (!laid) throw new Error("no lintel bar");
    const [v, z] = [(laid.v0 + laid.v1) / 2, (laid.z0 + laid.z1) / 2];
    const withBar = (dz: number): Made => {
      const made = withUpgradePolicy(() => true, () => executeCommand(m.model, commandSchema.parse({ type: "create_element", elementId: "modeled", levelId: Object.values(m.model.elements).find((el) => el.kind === "level")?.id, kind: "component", category: "rebar", classId: "struct.rebar", placement: { kind: "point", position: { x: (T + 70) * 25.4, y: T * 25.4 + v } }, baseOffsetMm: z + dz, size: { widthMm: 600, depthMm: laid.z1 - laid.z0 } })));
      if (!made.ok) throw new Error(made.error.message);
      return { ...m, model: made.model };
    };
    const { primitives } = withModelStatePacks(m.model, () => buildViewScene(m.model, m.view).scene);
    const again = withBar(0);
    expect(withModelStatePacks(again.model, () => buildViewScene(again.model, again.view).scene.primitives)).toEqual(primitives);
    expect(drawn(withBar(3 * 25.4)).bars).toBeGreaterThan(drawn(m).bars);
    // A click there finds the wall whose own bar prints, and the modeled bar where that one prints.
    const hit = (made: Made, dz: number) => withModelStatePacks(made.model, () => {
      const view = made.model.elements[made.view] as ViewElement;
      const index = buildViewPickIndex(made.model, view);
      const { u, v: up } = index.mapping.toDrawing({ x: (T + 70) * 25.4, y: T * 25.4 + v, z: z + dz });
      return pickAt(index, { x: u, y: up }, 0)[0];
    });
    expect(hit(again, 0)).not.toBe("modeled");
    expect(hit(withBar(3 * 25.4), 3 * 25.4)).toBe("modeled");
  });
});
