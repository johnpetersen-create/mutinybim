/**
 * @jest-environment node
 *
 * One wall with every layout option that can go together: what a guest gets,
 * what the sheet says, and what makes an acceptance stale.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { masonrySolids } from "@permitzip/bim-pack-structural";
import { building, structural, units, type MasonryWallSpec } from "@permitzip/bim-script";
import type { ModelState } from "@permitzip/bim-kernel";
import { masonryGuestValues } from "../src/masonry/masonry-wall-settings";
import { masonryWallSheet } from "../src/masonry/masonry-wall-views";
import { at, empty, LAYOUT, read, run } from "./masonry-model-kit";

installFirstPartyAddOns();
const { in: inch } = units;
type Layout = MasonryWallSpec["layout"];
const every = (other: string): Layout => ({
  ...LAYOUT, bond: "stack", bondSource: "SECRET bond note", bondBeams: [{ at: 40, bars: { size: 5, count: 2 } }, { at: 120, bars: { size: 5, count: 2 } }], halfHigh: { at: ["top"] },
  movementJoints: { widthIn: 0.375, at: [200], source: "SECRET joint note", beamBars: "through", sleeveIn: 12, cells: 1 },
  jointReinforcement: { product: "SECRET wire", wireIn: 0.148, widthIn: 6, everyCourses: 2, lengthIn: 120, lapIn: 6, source: "SECRET wire note" },
  junctions: { [other]: { how: "tied", detail: "SECRET detail", bars: { legIn: 30 } } },
  veneer: { side: "right", unit: { thicknessIn: 3.625, highIn: 2.625, lengthIn: 7.625, weightPsf: 40, source: "SECRET brick" }, cavityIn: 2, ties: { product: "SECRET tie", acrossIn: 24, upIn: 16, attachment: "fastened", source: "SECRET tie note" }, support: "SECRET angle", overOpenings: "SECRET lintel", flashing: { detail: "SECRET flashing", weepIn: 24 } },
});
async function wall(change: (l: Layout) => Layout = (l) => l): Promise<{ model: ModelState; set: string }> {
  let set = "";
  const { model } = await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
    const box = (a: readonly [number, number], b: readonly [number, number]) => building.wall(ctx, { level, from: at(...a), to: at(...b), thickness: inch(7.625), height: inch(124) });
    const other = box([-140, 0], [140, 0]), mine = box([4, 0], [4, 300]);
    structural.masonryWall(ctx, { wallId: other, layout: { ...LAYOUT, bondBeams: [{ at: 40, bars: { size: 5, count: 2 } }, { at: 120, bars: { size: 5, count: 2 } }] } });
    building.wallOpening(ctx, { wall: mine, along: inch(100), sill: inch(48), width: inch(32.375), height: inch(40), mark: "W1" });
    set = structural.masonryWall(ctx, { wallId: mine, layout: change(every(other)) });
  });
  return { model, set };
}

describe("a masonry wall with every option", () => {
  it("lays them all, and a guest's copy lays the same with none of the words", async () => {
    const { model, set } = await wall();
    const r = read(model, set);
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.junctions[0]).toMatchObject({ laid: true, bars: 4 });
    expect([r.joints.length, r.parts.filter((p) => p.kind === "sleeve").length, r.jointReinforcement.length > 5, (r.veneer?.units.length ?? 0) > 500]).toEqual([1, 4, true, true]);
    const values = masonryGuestValues(model.elements[set]!, model.elements);
    expect(JSON.stringify(values)).not.toContain("SECRET");
    const guest = { ...model, elements: Object.fromEntries(Object.entries(model.elements).map(([id, el]) => [id, el.kind === "component" ? { ...el, values: masonryGuestValues(el, model.elements) } : el])) } as ModelState;
    expect(masonrySolids(read(guest, set))).toEqual(masonrySolids(r));
  });
  it("puts each on the sheet", async () => {
    const { model, set } = await wall();
    const sheet = JSON.stringify(masonryWallSheet(model, { subjectId: set } as Parameters<typeof masonryWallSheet>[1]));
    expect(sheet).toContain("sq ft");
    const metric = JSON.stringify(masonryWallSheet({ ...model, settings: { ...model.settings, unitSystem: "metric" } }, { subjectId: set } as Parameters<typeof masonryWallSheet>[1]));
    const veneer = read(model, set).veneer!.quantities;
    expect(metric).toContain(`${(veneer.areaFt2 * 0.3048 ** 2).toFixed(2)} m²`);
    expect(metric).toContain(`${(veneer.mortarFt3 * 0.3048 ** 3).toFixed(2)} m³`);
    expect(metric).toContain("9.525 mm");
    expect(metric).toContain("50.8 mm");
    expect(metric).not.toMatch(/cu ft|sq ft/);
    for (const words of ["stack bond", "Half-high courses", "Movement joints", "Joint reinforcement", "not counted for strength", "Junctions with other walls", "4 bent", "Veneer: not part of the wall's strength", "SECRET tie", "weeps"]) expect(sheet).toContain(words);
  });
  it("is stale when any of them changes", async () => {
    const digest = async (change?: (l: Layout) => Layout) => { const { model, set } = await wall(change); return read(model, set).digest; };
    const was = await digest();
    expect(await digest()).toBe(was);
    const changes: ((l: Layout) => Layout)[] = [
      (l) => ({ ...l, bond: "running", bondSource: undefined }), (l) => ({ ...l, halfHigh: { at: [4] } }), (l) => ({ ...l, movementJoints: { ...l.movementJoints!, at: [208] } }), (l) => ({ ...l, jointReinforcement: { ...l.jointReinforcement!, everyCourses: 3 } }),
      (l) => ({ ...l, junctions: Object.fromEntries(Object.entries(l.junctions!).map(([k, j]) => [k, { ...j, bars: { legIn: 32 } }])) }), (l) => ({ ...l, veneer: { ...l.veneer!, cavityIn: 3 } }), (l) => ({ ...l, steps: [{ atIn: 200, riseIn: 16 }] }),
    ];
    for (const change of changes) expect(await digest(change)).not.toBe(was);
  });
});
