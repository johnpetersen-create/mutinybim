// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * One 199 MBH gas heater in a 12 × 10 ft room with a 9 ft ceiling: 1,080 cu ft. The ratios are made up. At 5 cu ft for
 * each MBH the heater needs 995 cu ft, and at 6 it needs 1,194. At 1 sq in for each MBH each opening needs 199 sq in.
 */
import { asElementId, builtinPartType, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measure, measureIn } from "@permitzip/bim-units";
import { COMBUSTION_AIR_TEMPLATE, combustionAirSpec, reviewCombustionAir, type CombustionAirReview } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
const IN = 25.4;
const per = measure("flow_gas_energy", 1, "MBH");
const byRoom = (ft3: number) => ({ roomVolume: { volume: measure("volume", ft3, "ft3"), per } });
const in2 = (v: number) => measure("area", v, "in2");
const byOpening = (more: object = {}) => ({ opening: { area: in2(1), per, ...more } });
const rect = (x0: number, x1: number) => [{ x: x0 * FT, y: 0 }, { x: x1 * FT, y: 0 }, { x: x1 * FT, y: 10 * FT }, { x: x0 * FT, y: 10 * FT }];

class Plant {
  head: ModelState = { modelId: "air", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  constructor() {
    this.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_space", spaces: [
      { spaceId: "mech", levelId: "L1", number: "1", name: "MECH", ceilingHeightMm: 9 * FT, outline: rect(0, 12) },
      { spaceId: "hall", levelId: "L1", number: "2", name: "HALL", ceilingHeightMm: 9 * FT, outline: rect(12, 24) },
      { spaceId: "loft", levelId: "L1", number: "3", name: "LOFT", outline: rect(24, 36) },
    ] });
    this.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 12 * FT, y: 0 }, end: { x: 12 * FT, y: 10 * FT } }, size: { heightMm: 9 * FT, thicknessMm: 6 * IN } });
    for (const [id, s] of [["low", 3], ["high", 7]] as const) this.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "opening", mark: id.toUpperCase(), hostId: "wall", s: s * FT, side: 1, size: { widthMm: 16 * IN, heightMm: 24 * IN } });
    this.place("WH-1", "builtin:plumbing-water-heater-tank@1", 5);
  }
  place(partId: string, typeId: string, x: number): this {
    const def = builtinPartType(typeId)!.definition;
    return this.ok({ type: "place_part", partId, typeId, partType: def, levelId: "L1", position: { x: x * FT, y: 5 * FT }, offsetMm: partId === "WH-1" ? 0 : 4 * FT, mark: partId });
  }
  ok(command: object): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `k-${this.head.revision}`, baseRevision: this.head.revision, actor: { id: "a", name: "A", kind: "human" }, command: command as Command }, () => "2026-12-27T00:00:00.000Z", []));
    if (!d.ok) throw new Error(d.error.message);
    this.head = d.model;
    return this;
  }
}
function review(p: Plant, rule: object, more: object = {}): CombustionAirReview {
  const out = reviewCombustionAir(p.head, { space: "mech", rule: { source: "Example rule", ...rule }, ...more });
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const both = (low = 200, high = 200) => ({ openings: [{ id: "low", freeArea: in2(low) }, { id: "high", freeArea: in2(high) }] });

describe("plumbing.review_combustion_air", () => {
  it("holds the room's volume to the ratio, and counts rooms open to it", () => {
    const ok = review(new Plant(), byRoom(5));
    expect(ok).toMatchObject({ name: "1 MECH", status: "enough", byVolume: "enough", byOpenings: "not_used", problems: [], appliances: [{ mark: "WH-1", air: "room" }] });
    expect(measureIn(ok.totalInput!, "MBH")).toBeCloseTo(199, 6);
    expect(measureIn(ok.roomVolume!, "ft3")).toBeCloseTo(1080, 1);
    expect(measureIn(ok.neededVolume!, "ft3")).toBeCloseTo(995, 1);
    // 1,080 / 199 = 5.427 is the most the room can meet.
    expect(review(new Plant(), byRoom(5.42)).status).toBe("enough");
    expect(review(new Plant(), byRoom(5.43)).status).toBe("short");
    expect(review(new Plant(), byRoom(6)).problems).toEqual([{ problem: "room_too_small", elementIds: ["mech"], message: "WH-1 burns 199 MBH. Example rule asks for 1,194 cu ft of room, and there is 1,080 cu ft." }]);
    expect(review(new Plant(), byRoom(6), { openTo: ["hall"] })).toMatchObject({ status: "enough", name: "1 MECH + 2 HALL" });
  });

  it("does not count overlapping floors twice in the review or the sheet", () => {
    // The rooms together cover 13 × 10 ft, or 1,170 cu ft at 9 ft high. Adding both
    // rectangles would give 2,160 cu ft and incorrectly meet the 1,194 cu ft rule.
    const p = new Plant().ok({ type: "create_space", spaces: [
      { spaceId: "overlap", levelId: "L1", number: "4", name: "Other", ceilingHeightMm: 9 * FT, outline: rect(1, 13) },
    ] });
    const openTo = ["overlap"];
    expect(review(p, byRoom(6), { openTo })).toMatchObject({
      status: "not_known", byVolume: "not_known", roomVolume: null,
      problems: [{ problem: "floor_area_unknown", message: expect.stringContaining("cover the same floor") }],
    });
    expect(review(p, { ...byRoom(6), ...byOpening({ count: 2 }) }, { openTo, ...both() })).toMatchObject({
      byVolume: "not_known", byOpenings: "enough", status: "enough",
    });
    const sheet = combustionAirSpec(p.head, { subjectId: asElementId("mech"), options: { source: "Example rule", roomFt3PerMbh: 6, openTo: "overlap" } });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.sections?.[1]?.rows[0]).toEqual(["Room volume", "1,194 cu ft", "not known", "Not known"]);
    expect(sheet.reads).toEqual(expect.arrayContaining(["mech", "overlap", "WH-1"]));
  });

  it("keeps nested ceilings unresolved but counts stacked floors separately", () => {
    const p = new Plant().ok({ type: "create_space", spaces: [
      { spaceId: "child", levelId: "L1", number: "4", name: "Child", ceilingHeightMm: 8 * FT, outline: rect(0, 6) },
    ] });
    const child = p.head.elements.child;
    if (child?.kind !== "space") throw new Error("missing child");
    p.head = { ...p.head, elements: { ...p.head.elements, child: { ...child, parentId: asElementId("mech") } } };
    expect(review(p, byRoom(6), { openTo: ["child"] })).toMatchObject({
      byVolume: "not_known", roomVolume: null, problems: [{ problem: "floor_area_unknown", message: expect.stringContaining("inside") }],
    });

    const stacked = new Plant().ok({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 10 * FT })
      .ok({ type: "create_space", spaces: [
        { spaceId: "upper", levelId: "L2", number: "5", name: "Upper", ceilingHeightMm: 8 * FT, outline: rect(0, 6) },
      ] });
    expect(measureIn(review(stacked, byRoom(6), { openTo: ["upper"] }).roomVolume!, "ft3")).toBeCloseTo(1560, 1);
  });

  it("requires the selected level for sliced reads", () => {
    const { head } = new Plant();
    const elements = { ...head.elements };
    delete elements.L1;
    expect(reviewCombustionAir({ ...head, elements }, { space: "mech", rule: { source: "x", ...byRoom(6) } }, { holdsAll: () => true } as never))
      .toMatchObject({ refused: expect.stringContaining("level") });
  });

  it.each([0, 4, 8.999, 9])("compares occupied height at %i ft, independently of opening capacity", (feet) => {
    const p = new Plant().ok({ type: "create_level", levelId: "L2", name: "Other", elevationMm: feet * FT })
      .ok({ type: "create_space", spaces: [
        { spaceId: "upper", levelId: "L2", number: "5", name: "Other", ceilingHeightMm: 8 * FT, outline: rect(0, 6) },
      ] });
    const result = review(p, { ...byRoom(6), ...byOpening({ count: 2 }) }, { ...both(), openTo: ["upper"] });
    expect(result.byOpenings).toBe("enough");
    if (feet < 9) {
      expect(result).toMatchObject({ roomVolume: null, byVolume: "not_known" });
      expect(result.problems.some(problem => problem.problem === "floor_area_unknown")).toBe(true);
    } else expect(measureIn(result.roomVolume!, "ft3")).toBeCloseTo(1560, 1);
  });

  it("refuses repeated openings, unrelated records and overflowing ratios", () => {
    const p = new Plant();
    const inlet = { id: "low", freeArea: in2(200) };
    expect(() => review(p, byOpening({ count: 2 }), { openings: [inlet, inlet] })).toThrow(/only once/);
    expect(() => review(p, byOpening(), { openings: [{ ...inlet, id: "wall" }] })).toThrow(/wall opening/);
    expect(() => review(p, byOpening(), { openings: [{ ...inlet, id: "WH-1" }] })).toThrow(/louver/);
    expect(() => review(p, byOpening({ area: { kind: "area", value: Number.MAX_VALUE } }), both())).toThrow(/range/);
  });

  it("holds each opening to its ratio and the least size, and takes either way", () => {
    expect(review(new Plant(), byOpening({ count: 2 }), both())).toMatchObject({ status: "enough", byVolume: "not_used" });
    expect(review(new Plant(), byOpening({ count: 2 }), both(198)).problems.map((p) => [p.problem, p.elementIds])).toEqual([["opening_too_small", ["low"]]]);
    expect(review(new Plant(), byOpening({ count: 1 }), both(198)).status).toBe("enough");
    expect(review(new Plant(), byOpening({ least: in2(210) }), both()).status).toBe("short");
    expect(review(new Plant(), byOpening({ count: 2 }), { openings: both().openings.slice(0, 1) }).problems.map((p) => p.problem)).toEqual(["too_few_openings"]);
    expect(review(new Plant(), { ...byRoom(6), ...byOpening({ count: 2 }) }, both())).toMatchObject({ status: "enough", byVolume: "short", byOpenings: "enough", problems: [] });
    // Each hole is 16 × 24 in., 384 sq in.
    expect(review(new Plant(), byOpening(), { openings: [{ id: "low", freeArea: in2(400) }] })).toMatchObject({ status: "not_known", problems: [{ problem: "free_area_too_big" }] });
  });

  it("leaves out an appliance piped to its own air, and says when that pipe is missing", () => {
    const p = new Plant().place("WH-2", "builtin:plumbing-water-heater-gas-tankless@1", 9);
    const open = review(p, byRoom(5));
    expect(measureIn(open.totalInput!, "MBH")).toBeCloseTo(398, 6);
    expect(open.problems.map((x) => x.problem)).toEqual(["air_pipe_open", "room_too_small"]);
    p.ok({ type: "route_run", idPrefix: "air", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 3 * IN }, elevationMm: 8 * FT, system: { id: "sys-air", kind: "outside_air", name: "Air" }, from: { kind: "part", partId: "WH-2", connectorId: "intake" }, points: [{ x: 9 * FT + 85, y: 5 * FT, elevationMm: 8 * FT }, { x: 9 * FT + 85, y: 9 * FT, elevationMm: 8 * FT }] });
    expect(review(p, byRoom(5))).toMatchObject({ status: "enough", problems: [], appliances: [{ mark: "WH-1", air: "room" }, { mark: "WH-2", air: "own_pipe" }] });
    expect(review(p, byRoom(5), { leaveOut: [{ id: "WH-1", reason: "Being removed" }] })).toMatchObject({ status: "nothing_to_check", problems: [] });
    const elements = { ...p.head.elements };
    delete elements[asElementId("air-s1")];
    p.head = { ...p.head, elements };
    const broken = review(p, byRoom(5));
    expect(measureIn(broken.totalInput!, "MBH")).toBeCloseTo(398, 6);
    expect(broken.problems.map((problem) => problem.problem)).toContain("air_pipe_open");
  });

  it("doesn't count a trap on the gas pipe as an appliance", () => {
    const p = new Plant().place("ST-1", "builtin:plumbing-sediment-trap@1", 9);
    expect(review(p, byRoom(5))).toMatchObject({ status: "enough", problems: [], appliances: [{ mark: "WH-1" }] });
    expect(() => review(p, byOpening(), { openings: [{ id: "ST-1", freeArea: in2(200) }] })).toThrow(/louver/);
  });

  it("refuses an outdoor-air fan as a second opening in the review and on the sheet", () => {
    const p = new Plant().place("FAN", "builtin:inline-fan-oa-10@1", 9);
    const openings = [{ id: "low", freeArea: in2(200) }, { id: "FAN", freeArea: in2(200) }];
    expect(() => review(p, byOpening({ count: 2 }), { openings })).toThrow(/louver/);
    const options = { source: "Example rule", openingIn2PerMbh: 1, openingCount: 2, openings: "low:200, FAN:200" };
    expect(combustionAirSpec(p.head, { subjectId: asElementId("mech"), options })).toHaveProperty("refused");
  });

  it("counts a live outdoor-air louver and follows its instance choice", () => {
    const typeId = "builtin:makeup-air-unit-480@2";
    const p = new Plant().place("MAU", typeId, 18);
    const openings = [{ id: "low", freeArea: in2(200) }, { id: "MAU", freeArea: in2(200) }];
    const check = () => review(p, byOpening({ count: 2 }), { openings });
    const choose = (kind: "louver" | "none" | "screen") => p.ok({ type: "set_parameters", id: "MAU", scope: "instance", intakes: { outdoor_air: kind } });
    choose("louver");
    expect(check()).toMatchObject({ status: "enough", byOpenings: "enough" });
    const options = { source: "Example rule", openingIn2PerMbh: 1, openingCount: 2, openings: "low:200, MAU:200" };
    const block = (model = p.head) => combustionAirSpec(model, { subjectId: asElementId("mech"), options });
    const spec = block();
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.reads).toEqual(expect.arrayContaining(["low", "MAU", typeId]));
    expect(spec.sections?.[1]?.rows.at(-1)?.at(-1)).toBe("Enough");
    for (const id of ["low", "MAU", typeId]) {
      const element = p.head.elements[id];
      if (!element) throw new Error(id);
      const removed = { ...element, deleted: true };
      expect(block({ ...p.head, elements: { ...p.head.elements, [id]: removed } })).toHaveProperty("refused");
    }
    choose("none");
    expect(check).toThrow(/louver/);
    choose("screen");
    expect(block()).toHaveProperty("refused");
  });

  it("never says enough when something is missing", () => {
    expect(review(new Plant(), byRoom(5), { openTo: ["loft"] })).toMatchObject({ status: "not_known", roomVolume: null, problems: [{ problem: "height_missing", elementIds: ["loft"] }] });
    expect(review(new Plant(), {})).toMatchObject({ status: "not_known", problems: [{ problem: "rule_missing" }] });
    expect(review(new Plant(), byOpening()).problems.map((p) => p.problem)).toEqual(["too_few_openings"]);
  });

  it("prints as a block, in either unit system, and refuses what it can't read", () => {
    const { head } = new Plant();
    const block = (options: Record<string, string | number | boolean>, m = head) => combustionAirSpec(m, { subjectId: asElementId("mech"), options });
    const options = { source: "Example rule", roomFt3PerMbh: 6, openingIn2PerMbh: 1, openingCount: 2, openings: "low:200, high:200" };
    const spec = block(options);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.map((s) => s.title)).toEqual(["Gas appliances in 1 MECH", "Air"]);
    expect(spec.sections?.[1]?.rows.map((r) => r.at(-1))).toEqual(["Short", "Enough", "Enough", "Enough"]);
    expect(spec.reads).toEqual(expect.arrayContaining(["mech", "WH-1", "low", "high"]));
    expect(JSON.stringify(block(options, { ...head, settings: { ...head.settings, unitSystem: "metric" } as ModelState["settings"] }))).toContain("58.3 kW");
    const second = new Plant().place("WH-2", "builtin:plumbing-water-heater-gas-tankless@1", 9).head.elements["WH-2"];
    expect(second && COMBUSTION_AIR_TEMPLATE.additionalReads?.(head, { subjectId: asElementId("mech") })(second)).toBe(true);
    expect(block({ roomFt3PerMbh: 6 })).toMatchObject({ refused: expect.stringContaining("source") });
    expect(block({ ...options, openings: "low" })).toMatchObject({ refused: expect.stringContaining("louver-1:240") });
    expect(reviewCombustionAir(head, { space: "WH-1", rule: { source: "x" } })).toEqual({ refused: "WH-1 is not a space in this read." });
    expect(reviewCombustionAir(head, { space: "mech", rule: { source: "x" }, leaveOut: [{ id: "low", reason: "x" }] })).toMatchObject({ refused: expect.stringContaining("not a gas appliance") });
    expect(reviewCombustionAir(head, { space: "mech", rule: { source: "x" } }, { holdsAll: () => false } as never)).toMatchObject({ refused: expect.stringContaining("reads.kinds") });
  });
});
