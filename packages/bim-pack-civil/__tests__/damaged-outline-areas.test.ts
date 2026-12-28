/**
 * @jest-environment node
 *
 * One outline with a corner that has no coordinates must not turn a site total into zero or NaN.
 * The sound outlines still count, and the person is told which one was left out.
 * The model is synthetic: two 10 m x 5 m buildings on a 100 m x 100 m lot.
 */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, withUpgradePolicy, type Command, type ElementId, type ModelState, type Primitive, type Revision, type Vec2, type ViewElement } from "@permitzip/bim-kernel";
import { PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK, CIVIL_SITE_GRAPHICS_ROW, CREATE_FEATURE_LINE, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, evaluateSiteStatistics, evaluateSweptPath } from "../src";

const SET = PackSet.create([CIVIL_PACK]);
const SQFT_PER_M2 = 1e6 / (304.8 * 304.8);
const box = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

const slab = (elementId: string, outline: Vec2[]): Command =>
  ({ type: "create_element", elementId, levelId: "L1", kind: "slab", placement: { kind: "area", outline }, size: { thicknessMm: 150 } }) as Command;
const zone = (zoneId: string, purpose: string, outline: Vec2[]): Command =>
  ({ type: "create_zone", zoneId, name: zoneId, purpose, outline: { levelId: "L1", outline } });
const space = (spaceId: string, outline: Vec2[]): Command =>
  ({ type: "create_space", spaces: [{ spaceId, number: spaceId, name: spaceId, levelId: "L1", outline }] }) as Command;
const room = (roomId: string, outline: Vec2[]): Command =>
  ({ type: "add_architecture", levelId: "L1", walls: [], openings: [], casework: [], rooms: [{ roomId, number: roomId, name: roomId, outline }] });

const A = box(0, 0, 10_000, 5_000);
const B = box(20_000, 0, 10_000, 5_000);

function build(...commands: Command[]): ModelState {
  const start: ModelState = { modelId: "damaged-outline", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const site: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    zone("lot", SITE_LAYOUT_CLASS.parcel, box(-10_000, -10_000, 100_000, 100_000)),
  ];
  return withPackSet(SET, () => withUpgradePolicy(() => true, () => [...site, ...commands].reduce((model, command) => {
    const next = executeCommand(model, command);
    if (!next.ok) throw new Error(`${command.type}: ${next.error.message}`);
    return next.model;
  }, start)));
}

/** The commands refuse a corner without coordinates, so damage the stored outline the way a bad file does. */
function damage(model: ModelState, id: string, corner: object | null = {}): ModelState {
  const spoil = (outline: readonly Vec2[] | undefined) => outline?.map((p, i) => (i === 2 ? corner : p));
  const el = model.elements[id];
  let spoiled: object | undefined;
  // A room's stored area would still stand, so drop it: only the outline can say how big this one is.
  if (el?.kind === "room") spoiled = { ...el, areaSqM: undefined, outline: spoil(el.outline) };
  else if (el?.kind === "slab") spoiled = { ...el, outline: spoil(el.outline) };
  else if ((el?.kind === "zone" || el?.kind === "space") && el.bounds && "outline" in el.bounds) spoiled = { ...el, bounds: { ...el.bounds, outline: spoil(el.bounds.outline) } };
  if (!spoiled) throw new Error(`${id} has no outline to damage`);
  return { ...model, elements: Object.assign({ ...model.elements }, { [id]: spoiled }) };
}

const stats = (model: ModelState) => withPackSet(SET, () => evaluateSiteStatistics(model));
function warnings(model: ModelState): readonly string[] {
  const done = runPackCalc(SET, { calc: "civil.site_statistics", inputs: {}, model });
  if (!done.ok) throw new Error("the calculation did not run");
  return done.run.issues.filter((i) => i.severity === "warning").map((i) => i.message);
}
const m2 = (sqFt: number) => Math.round((sqFt / SQFT_PER_M2) * 10) / 10;

describe("a site with one damaged outline", () => {
  it.each([["missing", {}], ["null", { x: 30_000, y: null }]])("keeps the sound floor's area when another slab has a corner with %s coordinates", (_, corner) => {
    const s = stats(damage(build(slab("a", A), slab("b", B)), "b", corner));
    expect([m2(s.totalGfaSqFt), m2(s.buildingFootprintSqFt), m2(s.imperviousBreakdown.totalImperviousSqFt)]).toEqual([50, 50, 50]);
    expect(s.providedFar).toBe(0.005);
    expect(s.unmeasured).toEqual([{ id: "b", name: "b", kind: "slab" }]);
    // The floor area is known to be short, so nothing is passed on it.
    expect(s.scope).toMatchObject({ far: false, impervious: false, parking: false });
    expect(s.overallPass).toBe(false);
  });

  it("names the outline it left out in a warning, and says nothing on a sound site", () => {
    const sound = build(slab("a", A), slab("b", B));
    expect(stats(sound)).not.toHaveProperty("unmeasured");
    expect(warnings(sound).filter((w) => w.includes("leave out"))).toEqual([]);
    expect(warnings(damage(sound, "b"))).toContainEqual(expect.stringContaining('The areas may leave out slab "b", because its outline is damaged. The totals may be short.'));
  });

  it("counts the rooms on the ground when the only slab there is damaged", () => {
    const s = stats(damage(build(slab("a", A), room("shop", B)), "a"));
    expect([m2(s.totalGfaSqFt), m2(s.buildingFootprintSqFt)]).toEqual([50, 50]);
    expect(s.unmeasured).toEqual([{ id: "a", name: "a", kind: "slab" }]);
  });

  it.each([
    ["slab", slab], ["space", space], ["room", room],
  ])("still checks a damaged %s against the setback line, the easement and a truck", (_, draw) => {
    const obstacles = (m: ModelState) => ({
      setback: stats(m).setbacks.encroachments.map((e) => e.buildingId),
      easement: stats(m).easements.flatMap((e) => e.buildingConflictIds),
      truck: withPackSet(SET, () => evaluateSweptPath(m, { vehicle: "su_30", featureLineId: "drive" })).conflicts.map((c) => c.obstacleId),
    });
    const model = build(draw("a", A), draw("b", B),
      zone("setback", SITE_LAYOUT_CLASS.setback, box(-1_000, -1_000, 15_000, 10_000)),
      zone("easement", SITE_LAYOUT_CLASS.easement, box(19_000, -1_000, 3_000, 3_000)),
      commandSchema.parse({ type: CREATE_FEATURE_LINE, id: "drive", name: "Drive", role: "swept_path", closed: false, levelId: "L1", vertices: [4_000, 40_000].map((x) => ({ xMm: x + 20_000, yMm: 2_000, elevationMm: 0 })) }) as Command);
    expect(obstacles(model)).toMatchObject({ setback: ["b"], easement: ["b"], truck: ["b"] });
    expect(obstacles(damage(model, "b", { x: 30_000, y: null }))).toMatchObject({ setback: ["b"], easement: ["b"], truck: ["b"] });
  });

  it("lists the buildings outside the setback line in the order they were drawn", () => {
    const model = build(slab("a", A), slab("b", B), zone("setback", SITE_LAYOUT_CLASS.setback, box(50_000, 50_000, 5_000, 5_000)));
    expect(stats(damage(model, "a")).setbacks.encroachments.map((e) => e.buildingId)).toEqual(["a", "b"]);
  });

  it("marks the floor area on the site plan as incomplete", () => {
    const hints = { mode: "site_plan" as const, showLegend: false, showMetesAndBounds: false };
    const view: ViewElement = {
      id: "v" as ElementId, version: 1, authoredRev: {}, kind: "view", name: "Site", viewType: "floor_plan",
      cropMin: { x: -10_000, y: -10_000 }, cropMax: { x: 50_000, y: 50_000 }, props: { level: "L1", discipline: "civil", civilSite: hints },
    };
    const label = (model: ModelState) => {
      const prims: Primitive[] = [];
      withPackSet(SET, () => CIVIL_SITE_GRAPHICS_ROW.draw({ model, view, shown: new Map(), toPaper: (p) => ({ x: 100 + p.x / 200, y: 200 - p.y / 200 }), scale: 200, window: { min: { x: 0, y: 0 }, max: { x: 400, y: 300 } }, prims }, hints));
      return prims.flatMap((p) => (p.kind === "text" && p.text.includes("GFA") ? [p.text] : []))[0];
    };
    const model = build(slab("a", A), slab("b", B));
    expect(label(model)).not.toContain("INCOMPLETE");
    expect(label(damage(model, "b"))).toContain("538 SF GFA (INCOMPLETE)");
  });

  it("leaves out a damaged pad at the door, and still counts the floor", () => {
    const model = build(slab("a", A), room("shop", A), slab("pad", box(4_000, -1_100, 1_000, 1_000)));
    expect(m2(stats(model).imperviousBreakdown.sidewalkSqFt)).toBe(1);
    const s = stats(damage(model, "pad", { x: 5_000, y: null }));
    expect([m2(s.totalGfaSqFt), s.imperviousBreakdown.sidewalkSqFt]).toEqual([50, 0]);
    expect(s.unmeasured).toEqual([{ id: "pad", name: "pad", kind: "pad" }]);
  });

  it("counts the room of a damaged suite in place of the suite", () => {
    const model = build(room("office", box(1_000, 1_000, 4_000, 2_000)), space("suite", A), { type: "make_spaces_from_rooms", roomIds: ["office"], parentId: "suite" } as Command);
    const s = stats(damage(model, "suite"));
    expect(m2(s.totalGfaSqFt)).toBe(8);
    expect(s.unmeasured).toEqual([{ id: "suite", name: "suite", kind: "space" }]);
  });

  it("does not add the allowance for an enclosure when its own pad is drawn but damaged", () => {
    const pad = zone("pad", SITE_LAYOUT_CLASS.pavementArea, A);
    const role: Command = { type: "set_element_values", elementIds: ["pad"], values: { [SITE_LAYOUT_PARAM.pavementRole]: "dumpster_pad" } };
    const model = build(pad, role);
    const enclosure = { id: "bin", kind: "part", classId: SITE_LAYOUT_CLASS.dumpsterEnclosure, position: { x: 0, y: 0 }, version: 0, authoredRev: {} };
    const withBin = { ...model, elements: Object.assign({ ...model.elements }, { bin: enclosure }) };
    expect(m2(stats(withBin).imperviousBreakdown.dumpsterAndPadsSqFt)).toBe(50);
    expect(stats(damage(withBin, "pad")).imperviousBreakdown.dumpsterAndPadsSqFt).toBe(0);
  });

  it("names five outlines, then says how many more", () => {
    const ids = ["1", "2", "3", "4", "5", "6"].map((n) => `walk-${n}`);
    const sound = build(...ids.map((id) => zone(id, SITE_LAYOUT_CLASS.sidewalk, A)));
    const damaged = ids.reduce((m, id) => damage(m, id), sound);
    expect(warnings(damaged)).toContainEqual(expect.stringContaining('zone "walk-5" and 1 more, because'));
    expect(stats(damaged).unmeasured).toHaveLength(6);
  });

  it.each([["space", space], ["room", room]])("names a damaged %s and keeps the sound one", (kind, draw) => {
    const s = stats(damage(build(draw("one", A), draw("two", B)), "two"));
    expect([m2(s.totalGfaSqFt), m2(s.buildingFootprintSqFt)]).toEqual([50, 50]);
    expect(s.unmeasured).toEqual([{ id: "two", name: "two", kind }]);
    expect(s.controlBasis.floorsWithinParcel).toBe(false);
  });

  it.each([
    ["parking bay", SITE_LAYOUT_CLASS.parkingBay, (s: ReturnType<typeof stats>) => s.imperviousBreakdown.parkingAndDriveSqFt],
    ["pavement", SITE_LAYOUT_CLASS.pavementArea, (s: ReturnType<typeof stats>) => s.imperviousBreakdown.parkingAndDriveSqFt],
    ["sidewalk", SITE_LAYOUT_CLASS.sidewalk, (s: ReturnType<typeof stats>) => s.imperviousBreakdown.sidewalkSqFt],
    ["open space", SITE_LAYOUT_CLASS.openSpace, (s: ReturnType<typeof stats>) => s.openSpace.dedicatedOpenSpaceSqFt],
    ["limit of disturbance", SITE_LAYOUT_CLASS.escLod, (s: ReturnType<typeof stats>) => s.lodAreaSqFt],
  ])("keeps the sound %s when another is damaged", (_, purpose, total) => {
    const model = build(zone("one", purpose, A), zone("two", purpose, B));
    expect(m2(total(stats(model)))).toBe(100);
    for (const corner of [{}, { x: 0, y: null }, null]) {
      const s = stats(damage(model, "two", corner));
      expect(m2(total(s))).toBe(50);
      expect(s.unmeasured).toEqual([{ id: "two", name: "two", kind: "zone" }]);
    }
  });
});
