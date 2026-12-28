/**
 * @jest-environment node
 *
 * Showcase P-104 (#1115): two identical stacks on one sloped building drain,
 * one moved 1 ft along it with the kernel's own move command. The moved one's
 * wye followed the drain's fall and its lateral kept its slope; the other is
 * the control, untouched.
 */
import { buildSheetSceneFor, collectRiserElements, evaluateDiagram, tagLines, validateModel, type ElementId, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  MOVED_STACK_AS_DRAWN, MOVED_STACK_BY_MM, MOVED_STACK_DRAIN, MOVED_STACK_LEGS, MOVED_STACK_LEGS_BY_MM, MOVED_STACK_LEGS_EAST_FT, MOVED_STACK_LEGS_NORTH_FT, MOVED_STACK_LEGS_WYE_FT,
  MOVED_STACK_ISO_CEILING_VIEW, MOVED_STACK_ISO_VIEW, MOVED_STACK_MOVED, MOVED_STACK_SHEET, MOVED_STACK_SYSTEM, MOVED_STACK_VIEW, MOVED_STACK_VIEWPORT,
} from "../src/seed/showcase-moved-stack";

const FT = 304.8;
const IN = 25.4;

describe("Showcase P-104: a stack moved with its lateral on a sloped drain (#1115)", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  const seg = (id: string): RunSegment => {
    const el = m.elements[id];
    if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
    return el;
  };
  const fit = (id: string): RunFitting => {
    const el = m.elements[id];
    if (el?.kind !== "run_fitting") throw new Error(`${id} is not a fitting`);
    return el;
  };
  const slope = (s: RunSegment) => (s.end.z - s.start.z) / Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
  const drainZ = (x: number) => {
    const d = seg(`${MOVED_STACK_DRAIN}-s1`);
    return d.start.z + ((x - d.start.x) / (d.end.x - d.start.x)) * (d.end.z - d.start.z);
  };
  const wyeOf = (prefix: string) => fit(`${prefix}-lateral-f2`);

  it("both stacks are whole risers through Level 1 and Level 2 with their stubs", () => {
    for (const prefix of [MOVED_STACK_AS_DRAWN, MOVED_STACK_MOVED]) {
      const r = collectRiserElements(m.elements, `${prefix}-stub1-s1` as ElementId);
      // Lowest first. The Level 1 part is cut at the floor only: the L1 Ceiling datum it passes is not a story, so it doesn't cut it (#1251).
      expect(r.segmentIds).toEqual([`${prefix}-lateral-s2`, `${prefix}-l1-s1`, `${prefix}-l1-s2`, `${prefix}-l2-s1`, `${prefix}-vent-s1`]);
      expect([...r.stubIds].sort()).toEqual([`${prefix}-stub1-s1`, `${prefix}-stub2-s1`]);
      expect(new Set(r.segmentIds.map((id) => seg(id).levelId))).toEqual(new Set(["L1", "L2"]));
    }
  });

  it("the moved stack is 1 ft further along the drain than it was drawn, 13 ft from the control", () => {
    const a = seg(`${MOVED_STACK_AS_DRAWN}-l1-s2`);
    const b = seg(`${MOVED_STACK_MOVED}-l1-s2`);
    expect(b.start.x - a.start.x).toBeCloseTo(12 * FT + MOVED_STACK_BY_MM, 3);
    expect(b.start.y).toBe(a.start.y);
    // Every piece of the moved stack, stubs included, is on the same centreline.
    for (const id of collectRiserElements(m.elements, b.id).segmentIds) expect({ x: seg(id).start.x, y: seg(id).start.y }).toEqual({ x: b.start.x, y: b.start.y });
    for (const n of [1, 2]) expect(seg(`${MOVED_STACK_MOVED}-stub${n}-s1`).start.x).toBe(b.start.x);
  });

  it("each wye sits on the drain's centreline at its own station; the moved one is 13 ft of fall lower", () => {
    const a = wyeOf(MOVED_STACK_AS_DRAWN);
    const b = wyeOf(MOVED_STACK_MOVED);
    for (const wye of [a, b]) {
      expect(wye.label).toBe("Combination wye & 1/8 bend");
      expect(wye.host?.segmentId).toBe(`${MOVED_STACK_DRAIN}-s1`);
      expect(wye.position.z).toBeCloseTo(drainZ(wye.position.x), 2);
    }
    expect(b.position.x - a.position.x).toBeCloseTo(13 * FT, 2);
    expect(a.position.z - b.position.z).toBeCloseTo(13 * 0.25 * IN, 2);
  });

  it("both laterals rise 1/4 in. per foot, and the moved stack's foot is 1/4 in. longer than a stack drawn 12 ft downstream would have", () => {
    const a = seg(`${MOVED_STACK_AS_DRAWN}-lateral-s1`);
    const b = seg(`${MOVED_STACK_MOVED}-lateral-s1`);
    expect(slope(a)).toBeCloseTo(0.25 / 12, 5);
    expect(slope(b)).toBeCloseTo(0.25 / 12, 5);
    const foot = (prefix: string) => seg(`${prefix}-lateral-s2`);
    const length = (s: RunSegment) => s.end.z - s.start.z;
    expect(length(foot(MOVED_STACK_MOVED)) - length(foot(MOVED_STACK_AS_DRAWN))).toBeCloseTo(13 * 0.25 * IN, 2);
    // The stack itself kept its heights: both end at the same elevation above the roof.
    expect(seg(`${MOVED_STACK_MOVED}-vent-s1`).end.z).toBe(seg(`${MOVED_STACK_AS_DRAWN}-vent-s1`).end.z);
    expect(foot(MOVED_STACK_MOVED).end.z).toBe(foot(MOVED_STACK_AS_DRAWN).end.z);
  });

  it("keeps each cleanout on its own lateral near the foot, including the moved stack", () => {
    for (const prefix of [MOVED_STACK_AS_DRAWN, MOVED_STACK_MOVED]) {
      const lateral = seg(`${prefix}-lateral-s1`);
      const cleanout = fit(`${prefix}-co`);
      expect(cleanout.family).toBe("dwv.cleanout_wye");
      expect(cleanout.host?.segmentId).toBe(lateral.id);
      expect(cleanout.position.x).toBeCloseTo(lateral.end.x, 3);
      expect(lateral.end.y - cleanout.position.y).toBeCloseTo(18 * IN, 0);
      expect(cleanout.position.z).toBeCloseTo(lateral.start.z + (cleanout.position.y - lateral.start.y) * slope(lateral), 2);
    }
  });

  it("keeps a live size and slope on both legs of stack C in metric and imperial views", () => {
    for (const [direction, segment] of [["north", "s1"], ["east", "s2"]] as const) {
      const item = m.elements[`tag-p104-lateral-c-${direction}`];
      if (item?.kind !== "drawing_item" || !item.tag) throw new Error(`Missing stack C ${direction} tag`);
      expect(item.tag.elementId).toBe(`${MOVED_STACK_LEGS}-lateral-${segment}`);
      expect(tagLines(m, item.tag)?.[0]).toBe('3"');
      expect(tagLines({ elements: m.elements, settings: { unitSystem: "metric" } }, item.tag)).toEqual(["DN80", "2.08%"]);
    }
  });

  it("is on sheet P-104 in its own view and hidden everywhere else", () => {
    const sheet = m.elements[MOVED_STACK_SHEET];
    expect(sheet).toMatchObject({ kind: "sheet", number: "P-104" });
    expect(m.elements[MOVED_STACK_VIEWPORT]).toMatchObject({ kind: "viewport", sheetId: MOVED_STACK_SHEET, viewId: MOVED_STACK_VIEW });
    expect(m.elements["group-p104-moved-stack"]).toMatchObject({ kind: "organization", entry: { type: "group", name: "P-104 Moved Stack", defaultVisibility: "hide" } });
    // The riser and isometric diagrams pick systems by service, so they leave this one out by name.
    for (const id of ["view-plumb-riser-dwv", "view-plumb-iso"]) {
      const view = m.elements[id];
      expect(view?.kind === "view" && view.props?.diagram?.hints?.hidden).toContain(MOVED_STACK_SYSTEM);
    }
    const pieces = Object.values(m.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === MOVED_STACK_SYSTEM);
    // The drain, and for stacks A and B 8 pipes (5 plumb, 2 stubs, the lateral) and 5 fittings (2 takeoffs, the elbow at the foot, the wye and the cleanout).
    // Stack C: 7 pipes (4 plumb, a stub, two lateral legs) and 5 fittings (the stub's takeoff, two elbows, the wye and the cleanout).
    expect(pieces.length).toBe(1 + 2 * 13 + 12);
    for (const el of pieces) expect("groupId" in el && el.groupId).toBe("group-p104-moved-stack");
  });

  it("stack C's lateral of two legs took up a diagonal move: each leg 1 ft longer on its slope, the wye where it was drawn (#1266)", () => {
    const north = seg(`${MOVED_STACK_LEGS}-lateral-s1`);
    const east = seg(`${MOVED_STACK_LEGS}-lateral-s2`);
    const plan = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
    expect(plan(north)).toBeCloseTo(MOVED_STACK_LEGS_NORTH_FT * FT + MOVED_STACK_LEGS_BY_MM.y, 2);
    expect(plan(east)).toBeCloseTo(MOVED_STACK_LEGS_EAST_FT * FT + MOVED_STACK_LEGS_BY_MM.x, 2);
    for (const leg of [north, east]) expect(slope(leg)).toBeCloseTo(0.25 / 12, 5);
    const wye = fit(`${MOVED_STACK_LEGS}-lateral-f3`);
    expect(wye.label).toBe("Combination wye & 1/8 bend");
    expect(wye.host?.segmentId).toBe(`${MOVED_STACK_DRAIN}-s1`);
    expect(wye.position.x - seg(`${MOVED_STACK_DRAIN}-s1`).start.x).toBeCloseTo(MOVED_STACK_LEGS_WYE_FT * FT, 2);
    const stack = seg(`${MOVED_STACK_LEGS}-l1-s1`);
    expect(stack.start.x - wye.position.x).toBeCloseTo(MOVED_STACK_LEGS_EAST_FT * FT + MOVED_STACK_LEGS_BY_MM.x, 2);
    expect(stack.start.y - wye.position.y).toBeCloseTo(MOVED_STACK_LEGS_NORTH_FT * FT + MOVED_STACK_LEGS_BY_MM.y, 2);
    // The plumb piece at the foot took up the 2 ft of rise the legs gained.
    const foot = seg(`${MOVED_STACK_LEGS}-lateral-s3`);
    expect(foot.start.z).toBeCloseTo(east.end.z, 3);
    expect(foot.end.z).toBe(stack.start.z);
    // The cleanout on the east leg stayed 2 ft past the turn, on the leg's centreline and slope.
    const cleanout = fit(`${MOVED_STACK_LEGS}-co`);
    expect(cleanout.host?.segmentId).toBe(east.id);
    const along = { x: cleanout.position.x - east.start.x, y: cleanout.position.y - east.start.y, z: cleanout.position.z - east.start.z };
    expect(Math.hypot(along.x, along.y, along.z)).toBeCloseTo(2 * FT, 2);
    expect(along.y).toBeCloseTo(0, 3);
    expect(along.z / along.x).toBeCloseTo(slope(east), 5);
  });

  it("draws the three stacks alone in two isometrics, each floor marked on each stack that passes it", () => {
    const floors = (id: string) => {
      const view = m.elements[id];
      if (view?.kind !== "view") throw new Error(`${id} is not a view`);
      const drawn = evaluateDiagram(m.elements, view, "imperial");
      const systems = new Set(drawn?.boxes.flatMap((b) => { const el = b.pipe ? m.elements[b.elementId] : undefined; return el?.kind === "run_segment" ? [el.systemId] : []; }));
      expect([...systems]).toEqual([MOVED_STACK_SYSTEM]);
      const words = drawn?.items.flatMap((i) => (i.shape === "text" ? (i.note?.paragraphs ?? []).map((p) => p.runs.map((r) => r.text).join("")) : [])) ?? [];
      return words.filter((w) => /\(\d+'-/.test(w)).map((w) => w.replace(/ \(.*/, ""));
    };
    const count = (names: readonly string[], name: string) => names.filter((n) => n === name).length;
    const plain = floors(MOVED_STACK_ISO_VIEW);
    // Stacks A and B vent above the roof; every stack passes both floors.
    expect([count(plain, "LEVEL 1"), count(plain, "LEVEL 2"), count(plain, "ROOF"), count(plain, "L1 CEILING")]).toEqual([3, 3, 2, 0]);
    expect(count(floors(MOVED_STACK_ISO_CEILING_VIEW), "L1 CEILING")).toBeGreaterThan(0);
    expect(() => buildSheetSceneFor(m, MOVED_STACK_SHEET, { projectName: "Showcase" })).not.toThrow();
  });

  it("leaves no finding on its own pieces", () => {
    const ids = new Set(Object.values(m.elements).filter((el) => el.id.startsWith("p104-")).map((el) => el.id as string));
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
  });
});
