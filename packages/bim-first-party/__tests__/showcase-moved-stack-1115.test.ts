/**
 * @jest-environment node
 *
 * Showcase P-104 (#1115): two identical stacks on one sloped building drain,
 * one moved 1 ft along it with the kernel's own move command. The moved one's
 * wye followed the drain's fall and its lateral kept its slope; the other is
 * the control, untouched.
 */
import { collectRiserElements, validateModel, type ElementId, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { MOVED_STACK_AS_DRAWN, MOVED_STACK_BY_MM, MOVED_STACK_DRAIN, MOVED_STACK_MOVED, MOVED_STACK_SHEET, MOVED_STACK_SYSTEM, MOVED_STACK_VIEW, MOVED_STACK_VIEWPORT } from "../src/seed/showcase-moved-stack";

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
      // Lowest first. The Level 1 part is cut at the floor and at the L1 ceiling level it passes.
      expect(r.segmentIds).toEqual([`${prefix}-lateral-s2`, `${prefix}-l1-s1`, `${prefix}-l1-s2`, `${prefix}-l1-s3`, `${prefix}-l2-s1`, `${prefix}-vent-s1`]);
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
    // The drain, and for each stack 9 pipes (6 plumb, 2 stubs, the lateral) and 5 fittings (2 takeoffs, the elbow at the foot, the wye and the cleanout).
    expect(pieces.length).toBe(1 + 2 * 14);
    for (const el of pieces) expect("groupId" in el && el.groupId).toBe("group-p104-moved-stack");
  });

  it("leaves no finding on its own pieces", () => {
    const ids = new Set(Object.values(m.elements).filter((el) => el.id.startsWith("p104-")).map((el) => el.id as string));
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
  });
});
