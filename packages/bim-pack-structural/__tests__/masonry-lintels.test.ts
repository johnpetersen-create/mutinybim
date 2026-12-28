/**
 * @jest-environment node
 *
 * A lintel is named on the drawings by the mark the engineer gives it. Its tag
 * and its schedule row say the same thing because both read it as laid.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildViewScene, tagLeaderTarget, tagLines, type DrawingItem, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, documents, structural, units, type MasonryWallSpec } from "@permitzip/bim-script";
import { masonryGuestValues } from "../src/masonry/masonry-wall-settings";
import { lintelMarkFindings, masonryLintelText, sameMarkSets } from "../src/masonry/masonry-lintels";
import { at, codes, empty, LAYOUT, read, run } from "./masonry-model-kit";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const T = 7.625 / 2;
type Openings = NonNullable<MasonryWallSpec["layout"]["openings"]>;
interface Base { model: ModelState; south: string; west: string; door: string; window: string; small: string; a: string; b: string; elevation: string; across: string; sheet: string; tags: string[]; again: string[] }

/** Two walls, an elevation of the first and a cut across its door, tagged and scheduled on S-501. */
async function walls(marks: { door?: string; window?: string; small?: string; precast?: boolean; plain?: boolean } = {}): Promise<Base> {
  const o: Omit<Base, "model"> = { south: "", west: "", door: "", window: "", small: "", a: "", b: "", elevation: "", across: "", sheet: "", tags: [], again: [] };
  const named = (id: string, lintelMark?: string): Openings => (lintelMark === undefined ? {} : { [id]: { lintelMark } });
  const { model } = await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "L1", elevation: ft(0) });
    o.south = building.wall(ctx, { level, from: at(T, T), to: at(287.625 - T, T), thickness: inch(2 * T), height: inch(120) });
    o.west = building.wall(ctx, { level, from: at(T, T), to: at(T, 191.625 - T), thickness: inch(2 * T), height: inch(120) });
    o.door = building[marks.plain ? "wallOpening" : "door"](ctx, { wall: o.south, along: inch(68), sill: inch(0), width: inch(40.375), height: inch(88), mark: "D1" });
    o.window = building.window(ctx, { wall: o.south, along: inch(188), sill: inch(40), width: inch(48.375), height: inch(48), mark: "N1" });
    o.small = building.window(ctx, { wall: o.west, along: inch(72), sill: inch(64), width: inch(24.375), height: inch(24), mark: "N2" });
    const lintel = { courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 } };
    const openings: Openings = { ...named(o.door, marks.door), ...named(o.window, marks.window) };
    o.a = structural.masonryWall(ctx, { wallId: o.south, layout: { ...LAYOUT, lintel, openings } });
    o.b = structural.masonryWall(ctx, { wallId: o.west, layout: { ...LAYOUT, lintel, openings: { ...named(o.small, marks.small), ...(marks.precast ? { [o.small]: { ...named(o.small, marks.small)[o.small], lintel: { type: "precast" as const, courses: 1, bearingIn: 7.625, product: "SECRET lintel", source: "SECRET table", capacityPlf: 1234 } } } : {}) } } });
    const view = (name: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>) => documents.elevationView(ctx, { name, from, to, direction: 1, depth: ft(2), scale: 32, discipline: "structure", crop: { from: { x: ft(-1), y: ft(-1) }, to: { x: ft(26), y: ft(11) } } });
    o.elevation = view("South", at(0, -6), at(287.625, -6));
    o.across = view("Door", at(T + 72, -6), at(T + 72, 30));
    const list = documents.schedule(ctx, { template: "struct:schedule_template:masonry_lintel_schedule", name: "LINTELS" });
    o.sheet = documents.sheet(ctx, { number: "S-501", name: "LINTELS" });
    documents.place(ctx, o.sheet, list, { x: units.mm(150), y: units.mm(100) });
    o.tags = [...structural.tagMasonryLintels(ctx, o.a, { view: o.elevation }), ...structural.tagMasonryLintels(ctx, o.a, { view: o.across })];
    o.again = structural.tagMasonryLintels(ctx, o.a, { view: o.elevation });
  });
  return { model, ...o };
}
const item = (m: ModelState, id: string) => m.elements[id] as DrawingItem;
const lines = (m: ModelState, id: string) => withModelStatePacks(m, () => tagLines(m, item(m, id).tag!));
const words = (m: ModelState, viewId: string) => withModelStatePacks(m, () => buildViewScene(m, viewId).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])));
const rows = async (w: Base) => {
  let out: unknown;
  await run(w.model, (ctx) => { out = documents.scheduleRows(ctx, Object.values(w.model.elements).find((e) => e.kind === "view" && e.viewType === "schedule")!.id); ctx.report("r", true); });
  return JSON.stringify(out);
};

describe("a lintel on the drawings", () => {
  it("is tagged in an elevation and a cut with its mark, size, bearing, bars and schedule", async () => {
    const w = await walls({ door: "L1", window: "l2", small: "L3" });
    expect([w.tags.length, w.again]).toEqual([3, []]);
    const door = ["L1", `1'-3 5/8" x 8"`, `4'-7 5/8" LONG`, `BEARING 7 5/8"`, "1-NO. 5 BOTTOM", "SEE SCHEDULE S-501"];
    expect(lines(w.model, w.tags[0]!)).toEqual(door);
    expect(lines(w.model, w.tags[1]!)?.[0]).toBe("L2");
    expect(lines(w.model, w.tags[2]!)).toEqual(door);
    expect(words(w.model, w.elevation)).toEqual(expect.arrayContaining([...door, "L2"]));
    expect(words(w.model, w.across)).toEqual(expect.arrayContaining(door));
    expect(words(w.model, w.across)).not.toContain("L2");
  });

  it("is scheduled in the same words, one row a lintel over every wall", async () => {
    const w = await walls({ door: "L1", window: "L2", small: "L3", precast: true });
    const text = await rows(w);
    for (const word of ["L1", "L2", "L3", "PRECAST", "BY MAKER", "1-NO. 5 BOTTOM", "N2"]) expect(text).toContain(word);
    expect(text).not.toMatch(/SECRET|1234/);
  });

  it("changes with the lintel and lands its leader on the opening's head", async () => {
    const w = await walls({ door: "L1" });
    const { model } = await run(w.model, (ctx) => {
      const lintel = { courses: 2, bearingIn: 7.625, bars: { size: 6, count: 2 }, stirrups: { size: 3, spacingIn: 8, topBars: { size: 4, count: 1 } } };
      structural.masonryWall(ctx, { wallId: w.south, layout: { ...LAYOUT, lintel, openings: { [w.door]: { lintelMark: "L1" } } } });
    });
    expect(lines(model, w.tags[0]!)?.[4]).toBe(`2-NO. 6 BOTTOM, 1-NO. 4 TOP, NO. 3 STIRRUPS AT 8"`);
    // Two courses lower, with the tag where it was.
    const lower = { ...model, elements: { ...model.elements, [w.door]: { ...model.elements[w.door], height: 72 * 25.4 } } } as ModelState;
    const tag = item(model, w.tags[0]!);
    for (const [m, up] of [[model, 88], [lower, 72]] as const) {
      const lands = withModelStatePacks(m, () => tagLeaderTarget(m, m.elements[w.elevation] as ViewElement, tag.tag!, tag.points[0]));
      expect(lands).toMatchObject({ x: expect.closeTo((T + 68) * 25.4, 0), y: expect.closeTo(up * 25.4, 0) });
    }
  });

  it("prints black in a structure view that hides the openings, once the view says so", async () => {
    const w = await walls({ door: "LA" });
    const tone = async (halftone?: false) => {
      const { model } = await run(w.model, (ctx) => documents.setView(ctx, w.elevation, { hideElements: [w.south, w.door, w.window], ...(halftone === false ? { categoryOverrides: { "arch.door": { halftone } } } : {}) }));
      return withModelStatePacks(model, () => buildViewScene(model, w.elevation).scene.primitives.flatMap((p) => (p.kind === "text" && p.text === "LA" ? [p.tone ?? "ink"] : [])));
    };
    expect([await tone(), await tone(false)]).toEqual([["halftone"], ["ink"]]);
  });

  it("says when a lintel has no mark, and never numbers it", async () => {
    const w = await walls({ door: "L1" });
    expect(codes(read(w.model, w.a)).filter((c) => c === "lintel-unmarked")).toHaveLength(1);
    expect(masonryLintelText(w.model.elements, w.window, "masonry.lintel.mark")).toBe("NO MARK");
    expect(codes(read((await walls()).model, w.a))).not.toContain("lintel-unmarked");
  });

  it("warns when one mark names two different lintels, in one wall or two, and lets alike ones share", async () => {
    const twice = async (marks: Parameters<typeof walls>[0]) => { const w = await walls(marks); return [w.a, w.b].map((id) => lintelMarkFindings(w.model.elements, id).map((f) => f.code)); };
    expect(await twice({ door: "L1", window: "L1" })).toEqual([["lintel-mark-twice", "lintel-mark-twice"], []]);
    expect(await twice({ door: "L1", small: "L1", precast: true })).toEqual([["lintel-mark-twice"], ["lintel-mark-twice"]]);
    expect(await twice({ door: "L1", window: "L2", small: "L3" })).toEqual([[], []]);
    const w = await walls({ door: "L1", small: "L1" });
    expect(sameMarkSets(w.model.elements, w.a)).toEqual([w.b]);
  });

  it("tags and schedules a lintel over a plain wall opening like any other", async () => {
    const w = await walls({ door: "L1", window: "L2", plain: true });
    expect(await rows(w)).toMatch(/L1.*D1/);
    expect(lines(w.model, w.tags[0]!)?.slice(0, 2)).toEqual(["L1", `1'-3 5/8" x 8"`]);
    expect(lintelMarkFindings(w.model.elements, w.a)).toEqual([]);
    // A schedule placed before plain openings had a class leaves it out, and that is said.
    const view = Object.values(w.model.elements).find((e): e is ViewElement => e.kind === "view" && e.viewType === "schedule")!;
    const { scheduleV2 } = view.props!;
    const old = { ...view, props: { ...view.props, scheduleV2: { ...scheduleV2!, source: { kind: "classes" as const, classes: ["arch.door", "arch.window", "arch.cased_opening"], includeSubclasses: true } } } };
    const before = { ...w.model, elements: { ...w.model.elements, [view.id]: old } } as ModelState;
    expect(lintelMarkFindings(before.elements, w.a)).toEqual([expect.objectContaining({ code: "lintel-unscheduled", severity: "warning", openingId: w.door })]);
  });

  it("takes only a short mark", async () => {
    await expect(walls({ door: "Acme Precast 8 in, 2000 plf" })).rejects.toThrow(/short mark such as L1/);
  });

  it("names a lintel without reopening what was accepted, and sends a guest no mark", async () => {
    const [plain, marked] = [await walls(), await walls({ door: "L1", small: "L3", precast: true })];
    const again = await walls({ small: "L9", precast: true });
    expect(read(marked.model, marked.a).digest).toBe(read(plain.model, plain.a).digest);
    expect(read(marked.model, marked.b).digest).toBe(read(again.model, again.b).digest);
    expect(JSON.stringify(masonryGuestValues(marked.model.elements[marked.b]!, marked.model.elements))).not.toMatch(/SECRET|1234|lintelMark|L3/);
  });
});
