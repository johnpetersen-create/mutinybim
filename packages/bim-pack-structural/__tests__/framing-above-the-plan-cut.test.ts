/**
 * @jest-environment node
 *
 * A floor plan is cut at its cut plane and looks down from it, so beams, posts and trusses wholly above that plane are
 * left off a power, mechanical or architectural plan. A structural plan keeps them: its framing is what it documents.
 * So does a plan with no discipline, and one that lists structure in `showReferenceDisciplines`. The height is the
 * lowest point of the real solid, never the insertion point or the level.
 *
 * Fails before the change: every roof beam and truss printed across a Level 1 power plan cut at 4 ft.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  buildViewPickIndex, buildViewScene, DEFAULT_SETTINGS, DISCIPLINE_POINT, explainPlanVisibility, pickAt, planReferenceViews, visibleViewLevelElements,
  type ModelState, type PartTypeDefinition, type Primitive, type ViewElement,
} from "@permitzip/bim-kernel";
import { contribute, installedFirstPartyPacks, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

const FT = 304.8;
type Raw = Parameters<Log["ok"]>[0];

function run(commands: readonly Raw[], start?: ModelState): ModelState {
  const log = new Log(start ?? { modelId: "framing-cut", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  for (const c of commands) log.ok(c);
  return log.head;
}

const level = (levelId: string, name: string, ft: number): Raw => ({ type: "create_level", levelId, name, elevationMm: ft * FT });
const LEVELS = [level("L1", "Level 1", 0), level("L2", "Level 2", 14), level("RF", "Roof", 28)];
const A = { x: 0, y: 3000 };
const B = { x: 9000, y: 3000 };
const MID = { x: 4500, y: 3000 };

/** A steel beam, the underside of each end this high above its level. */
const beam = (fromFt: number, toFt = fromFt, levelId = "L1", id = "m"): Raw[] => [
  { type: "create_element", elementId: id, levelId, kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start: A, end: B }, size: { widthMm: 200, depthMm: 400 }, values: { mark: "B1" } },
  { type: "set_element_placement", elementId: id, placement: { kind: "line", levelId, start: A, end: B, startOffsetMm: fromFt * FT, endOffsetMm: toFt * FT, lateral: "center", vertical: "bottom" } },
];
const post = (baseFt: number, heightFt = 8, levelId = "L1"): Raw[] => [
  { type: "create_element", elementId: "m", levelId, kind: "column", classId: "struct.column_steel", placement: { kind: "point", position: MID }, baseOffsetMm: baseFt * FT, size: { widthMm: 250, depthMm: 250, heightMm: heightFt * FT }, values: { mark: "C1" } },
];
/** A truss part whose solid spans `[lowFt, highFt]` from the part's own insertion point, with a plan symbol. */
function trussType(lowFt: number, highFt: number): PartTypeDefinition {
  return {
    familyName: "Test truss", typeName: `${lowFt} to ${highFt}`, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [0, 0, ((lowFt + highFt) / 2) * FT], size: [9000, 40, (highFt - lowFt) * FT] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [9000, 80] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}
const truss = (insertFt: number, lowFt = 0, highFt = 3, levelId = "L1", classId: string | null = "struct.framing_part"): Raw[] => [
  { type: "place_part", partId: "m", typeId: `t-${lowFt}-${highFt}`, partType: trussType(lowFt, highFt), levelId, position: MID, offsetMm: insertFt * FT, mark: "T1" },
  ...(classId ? [{ type: "set_element_class", elementIds: ["m"], classId }] : []),
];
/** What stands under the framing: a floor, a duct along it and a unit, whose lines must stay whole. */
const UNDER: Raw[] = [
  { type: "create_element", elementId: "floor", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [{ x: -500, y: 0 }, { x: 9500, y: 0 }, { x: 9500, y: 6000 }, { x: -500, y: 6000 }] }, size: { thicknessMm: 150 } },
  { type: "create_element", elementId: "wall", levelId: "L1", kind: "wall", placement: { kind: "line", start: { x: 7000, y: 0 }, end: { x: 7000, y: 6000 } }, size: { thicknessMm: 150, heightMm: 3000 } },
  { type: "route_run", idPrefix: "sa", levelId: "L1", domain: "duct", size: { shape: "rect", width: 500, height: 300 }, elevationMm: 8 * FT, system: { id: "sys", kind: "supply_air", name: "Supply" }, points: [{ x: 1000, y: 3000 }, { x: 6000, y: 3000 }] },
  { type: "place_part", partId: "unit", typeId: "t-unit", levelId: "L1", position: { x: 2500, y: 3100 }, offsetMm: 0, partType: { ...trussType(0, 3), familyName: "Unit", typeName: "Unit", geometry: [{ kind: "box", center: [0, 0, 450], size: [900, 900, 900] }], symbol: [{ kind: "rect", center: [0, 0], size: [900, 900] }] } },
];

const plan = (props: object = {}, viewType = "floor_plan"): Raw => ({
  type: "create_view", viewId: "plan", name: "Plan", viewType, crop: { min: { x: -1000, y: -1000 }, max: { x: 10000, y: 7000 } }, props: { level: "Level 1", scale: 50, discipline: "electrical", ...props },
});
const set = (props: object): Raw => ({ type: "set_view_properties", viewId: "plan", props });
const viewOf = (m: ModelState) => m.elements.plan as ViewElement;
const prims = (m: ModelState): readonly Primitive[] => buildViewScene(m, "plan").scene.primitives;
const listed = (m: ModelState) => visibleViewLevelElements(m, viewOf(m)).some((e) => e.id === "m");

/** Printing, listing and clicking answer alike, and a member left out leaves the plan exactly as it is without the member. */
function expectMember(member: readonly Raw[], view: Raw, shows: boolean, levels: readonly Raw[] = LEVELS): void {
  const m = run([...levels, ...member, view]);
  expect(listed(m)).toBe(shows);
  expect(prims(m).length > 0).toBe(shows);
  expect(pickAt(buildViewPickIndex(m, viewOf(m)), MID, 50)).toEqual(shows ? ["m"] : []);
  const over = prims(run([...levels, ...UNDER, ...member, view]));
  const under = prims(run([...levels, ...UNDER, view]));
  if (shows) expect(over).not.toEqual(under);
  else expect(over).toEqual(under);
}

const MEMBERS: readonly (readonly [string, (ft: number) => Raw[]])[] = [["beam", beam], ["post", post], ["framing part", truss]];

describe("framing above a floor plan's cut", () => {
  describe.each(MEMBERS)("a %s 10 ft up", (_name, member) => {
    it.each(["electrical", "mechanical", "plumbing", "architecture"])("is off a Level 1 %s plan cut at 4 ft, and everything under it draws whole", (discipline) => {
      expectMember(member(10), plan({ discipline }), false);
    });

    it.each(["electrical", "mechanical", "plumbing", "architecture"])("stays on a %s plan cut above it, at 15 ft", (discipline) => {
      expectMember(member(10), plan({ discipline, cutHeightMm: 15 * FT }), true);
      expectMember(member(16), plan({ discipline, cutHeightMm: 15 * FT }), false);
    });

    it("stays on a structural plan and on a plan with no discipline", () => {
      expectMember(member(10), plan({ discipline: "structure" }), true);
      expectMember(member(10), plan({ discipline: undefined }), true);
    });

    it("draws where the cut passes through it, touches it or looks down on it", () => {
      for (const ft of [4, 3.5, 0]) expectMember(member(ft), plan(), true);
    });

    it("comes back where the plan lists structure, or all, in showReferenceDisciplines", () => {
      const whole = prims(run([...LEVELS, ...UNDER, ...member(10), plan({ cutHeightMm: 4 * FT, showReferenceDisciplines: ["electrical", "structure"] })]));
      expect(whole).not.toEqual(prims(run([...LEVELS, ...UNDER, plan()])));
      expectMember(member(10), plan({ showReferenceDisciplines: ["structure"] }), true);
      expectMember(member(10), plan({ showReferenceDisciplines: ["all"] }), true);
      expectMember(member(10), plan({ showReferenceDisciplines: ["architecture"] }), false);
      expectMember(member(10), plan({ showReferenceDisciplines: [] }), false);
    });

    it("stays on a ceiling plan, and on the plan of a roof level", () => {
      expectMember(member(10), plan({}, "ceiling_plan"), true);
      const onRoof = run([...LEVELS, ...(member as typeof beam)(6), plan({ level: "Roof" })]);
      expect(listed(onRoof)).toBe(false);
    });
  });

  it("keeps the framing that stands on a roof level on that level's plan", () => {
    expectMember(beam(6, 6, "RF"), plan({ level: "Roof" }), true);
    expectMember(post(6, 4, "RF"), plan({ level: "Roof" }), true);
    expectMember(truss(6, 0, 3, "RF"), plan({ level: "Roof" }), true);
  });

  it("reads the lowest point of the real solid, not the insertion point or the level", () => {
    // Inserted 10 ft up, but hanging down to 2 ft: the 4 ft cut passes through it.
    expectMember(truss(10, -8, 1), plan(), true);
    // Inserted on the floor, its solid from 10 ft up.
    expectMember(truss(0, 10, 13), plan(), false);
    // Filed on Level 2 (14 ft) and hung 12 ft under it, down to 2 ft over Level 1.
    expectMember(truss(-12, 0, 3, "L2"), plan(), true);
  });

  it("draws a member that slopes down through the cut, and leaves off one that slopes above it", () => {
    expectMember(beam(2, 10), plan(), true);
    expectMember(beam(5, 10), plan(), false);
  });

  it("leaves off a truss that reaches in from the level above", () => {
    const reach = truss(-3, 0, 3, "L2");
    expectMember(reach, plan(), false);
    expectMember(reach, plan({ discipline: "structure" }), true);
    expectMember(reach, plan({ cutHeightMm: 11 * FT }), true);
  });

  it("keeps a column that rises from the level below through this plan's cut", () => {
    expectMember(post(0, 20), plan({ level: "Level 2" }), true);
  });

  it("covers the subclasses, a wood truss included, and nothing else structural", () => {
    for (const classId of ["struct.beam", "struct.beam_steel", "struct.beam_precast"]) {
      const [create, place] = beam(10);
      expectMember([{ ...create!, classId }, place!], plan(), false);
    }
    expectMember(truss(10, 0, 3, "L1", "struct.wood_truss"), plan(), false);
    // A part with no framing class keeps drawing: equipment and lights overhead are what a trade plan shows.
    expectMember(truss(10, 0, 3, "L1", null), plan(), true);
    const footing: Raw = { type: "create_element", elementId: "m", levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: MID }, baseOffsetMm: 10 * FT, size: { widthMm: 1500, depthMm: 1500 }, values: { mark: "F1", "struct.footing_thickness_mm": 450 } };
    expect(listed(run([...LEVELS, footing, plan()]))).toBe(true);
  });

  it("a structural sub-discipline's plan keeps it", () => {
    const steel = { id: "firm:steel_detailing", label: "Steel detailing", parent: "structure", display: { colour: "#7c3aed" } };
    const other = { id: "firm:low_voltage", label: "Low voltage", parent: "electrical", display: { colour: "#7c3aed" } };
    withPackSet(PackSet.create(installedFirstPartyPacks(), { firm: [contribute(DISCIPLINE_POINT, [steel, other])] }), () => {
      expectMember(beam(10), plan({ discipline: "firm:steel_detailing" }), true);
      expectMember(beam(10), plan({ discipline: "firm:low_voltage" }), false);
    });
  });

  it("reads the discipline, the cut and the way back from the plan's template", () => {
    const under = (locks: string[], template: object, own: object) => listed(run([
      ...LEVELS, ...beam(10), plan(own),
      { type: "create_view_template", viewTemplateId: "vt", name: "Plans", locks, props: template },
      set({ viewTemplateId: "vt" }),
    ]));
    expect(under(["discipline"], { discipline: "structure" }, { discipline: "electrical" })).toBe(true);
    expect(under(["discipline"], { discipline: "electrical" }, { discipline: "structure" })).toBe(false);
    expect(under(["discipline"], { discipline: "electrical", showReferenceDisciplines: ["structure"] }, {})).toBe(true);
    expect(under(["view_range"], { cutHeightMm: 15 * FT }, {})).toBe(true);
    expect(under(["view_range"], { cutHeightMm: 4 * FT }, { cutHeightMm: 15 * FT })).toBe(false);
  });

  it("takes the member's tag with it, keeps a dimension to it, and the report names the way back", () => {
    const m = run([
      ...LEVELS, ...UNDER, ...beam(10), plan({ cutHeightMm: 15 * FT }),
      { type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 4000, y: 5000 }], tag: { elementId: "m", template: "mark", leader: false } },
      { type: "add_drawing_item", itemId: "dim", ownerId: "plan", shape: "dimension", points: [{ x: 0, y: 3000 }, { x: 9000, y: 3000 }], dim: { kind: "aligned", refs: [{ elementId: "m", anchor: "start" }, { elementId: "m", anchor: "end" }], offsetMm: 8 } },
    ]);
    const texts = (x: ModelState) => prims(x).flatMap((p) => (p.kind === "text" ? [p.text] : []));
    const before = texts(m);
    expect(before).toContain("B1");
    const low = run([set({ cutHeightMm: 4 * FT })], m);
    expect(texts(low)).toEqual(before.filter((t) => t !== "B1"));
    expect(texts(low).some((t) => /29'/.test(t))).toBe(true);

    const report = explainPlanVisibility(low, "plan")!;
    expect(report.elements.find((e) => e.id === "m")).toMatchObject({ drawn: false, reason: "above the cut plane" });
    expect(report.tags).toMatchObject([{ hostId: "m", hostDrawn: false, drawn: false }]);
    const finding = report.findings.find((f) => f.code === "overhead_framing_left_out");
    expect(finding).toMatchObject({ severity: "setting" });
    expect(finding?.message).toMatch(/^1 framing member stands wholly above this plan's 4'-0" cut/);
    expect(finding?.fix).toContain('set showReferenceDisciplines to ["all"]');
    // Doing what it says works, the finding goes, and the plan keeps the section marks it had.
    const cut = { type: "create_view", viewId: "sec", name: "Building section", viewType: "section", props: { section: { start: { x: 0, y: 1000 }, end: { x: 9000, y: 1000 }, direction: 1, depthMm: 5000 } } } as const;
    const marks = (x: ModelState) => planReferenceViews(x, x.elements["plan"] as ViewElement).map((v) => v.id);
    const back = run([cut, set({ showReferenceDisciplines: ["all"] })], low);
    expect(listed(back)).toBe(true);
    expect(marks(back)).toEqual(marks(run([cut], low)));
    expect(marks(back)).toEqual(["sec"]);
    expect(explainPlanVisibility(back, "plan")!.findings.map((f) => f.code)).not.toContain("overhead_framing_left_out");
    // A plan with a list of its own keeps it and adds what is missing.
    const own = explainPlanVisibility(run([set({ showReferenceDisciplines: ["architecture"] })], low), "plan")!;
    expect(own.findings.find((f) => f.code === "overhead_framing_left_out")?.fix).toContain('set showReferenceDisciplines to ["architecture","structure"]');
  });

  it("counts in the report only the framing the setting would bring back", () => {
    const m = run([
      ...LEVELS, ...beam(10), ...beam(10, 10, "L1", "grouped"), ...beam(10, 10, "L1", "far"), plan(),
      { type: "create_group", groupId: "g", name: "Study", defaultVisibility: "hide" },
      { type: "assign_elements_to_group", groupId: "g", ids: ["grouped"] },
      { type: "set_element_placement", elementId: "far", placement: { kind: "line", levelId: "L1", start: { x: 90000, y: 0 }, end: { x: 99000, y: 0 }, startOffsetMm: 10 * FT, endOffsetMm: 10 * FT, lateral: "center", vertical: "bottom" } },
    ]);
    expect(explainPlanVisibility(m, "plan")!.findings.find((f) => f.code === "overhead_framing_left_out")?.message).toMatch(/^1 framing member stands /);
  });

  it("does not offer to restore framing above the plan's top by listing its discipline", () => {
    const m = run([...LEVELS, ...beam(10), plan({ cutHeightMm: 4 * FT, viewTopMm: 8 * FT })]);
    const report = explainPlanVisibility(m, "plan");
    expect(report?.elements.find((e) => e.id === "m")).toMatchObject({ drawn: false, reason: "outside the view range" });
    expect(report?.findings.map((f) => f.code)).not.toContain("overhead_framing_left_out");
    const withStructure = run([set({ showReferenceDisciplines: ["electrical", "structure"] })], m);
    expect(listed(withStructure)).toBe(false);
    expect(listed(run([set({ viewTopMm: 12 * FT })], withStructure))).toBe(true);
  });

  it("prints no automatic mark for a hidden framing part", () => {
    const marks = (m: ModelState) => prims(m).filter((p) => p.kind === "text" && p.text === "T1").length;
    expect(marks(run([...LEVELS, ...truss(10), plan({ cutHeightMm: 15 * FT })]))).toBe(1);
    expect(marks(run([...LEVELS, ...truss(10), plan()]))).toBe(0);
  });

  it("keeps a beam raised after picking was measured out of the picks", () => {
    const m = run([...LEVELS, ...beam(2), plan()]);
    const index = buildViewPickIndex(m, viewOf(m));
    expect(pickAt(index, MID, 50)).toEqual(["m"]);
    const up = run([beam(10)[1]!], m);
    expect(pickAt(buildViewPickIndex(up, viewOf(up), index), MID, 50)).toEqual([]);
  });
});
