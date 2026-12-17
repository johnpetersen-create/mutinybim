/**
 * @jest-environment node
 *
 * Showcase P-110: two 2" dry-vent headers off a vent stack, each held at both
 * ends (the stack tee and a riser into the drain it vents). One is routed with
 * a slope on the vent route, the other drawn level and graded in place with
 * `set_slope`. Both use an example grade of 1/8" per ft toward the stack for gravity drainage (IPC 905.2).
 */
import { asElementId, slopeInPerFt, validateModel, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  showcaseVentHeaderSheet,
  VENT_HEADER_SLOPE_BRANCHES,
  VENT_HEADER_SLOPE_DRAIN_SYSTEM,
  VENT_HEADER_SLOPE_ELEVATION,
  VENT_HEADER_SLOPE_IN_PER_FT,
  VENT_HEADER_SLOPE_LEVEL_MM,
  VENT_HEADER_SLOPE_PLAN,
  VENT_HEADER_SLOPE_REGRADED,
  VENT_HEADER_SLOPE_ROUTED,
  VENT_HEADER_SLOPE_SHEET,
  VENT_HEADER_SLOPE_STACK,
  VENT_HEADER_SLOPE_SYSTEM,
} from "../src/seed/showcase-vent-header-slope";
import { showcaseVentHeaderSheet as stackHeaderSheet, VENT_HEADER_SYSTEM } from "../src/seed/showcase-vent-header";

describe("Showcase P-110: vent headers graded back to their stack", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  const seg = (id: string): RunSegment => {
    const el = m.elements[id];
    if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
    return el;
  };
  const stackX = () => seg(`${VENT_HEADER_SLOPE_STACK}-s1`).start.x;
  /** The header's end at the stack and its far end. */
  const ends = (s: RunSegment) => (Math.abs(s.start.x - stackX()) < Math.abs(s.end.x - stackX()) ? { near: s.start, far: s.end } : { near: s.end, far: s.start });

  it.each([VENT_HEADER_SLOPE_ROUTED, VENT_HEADER_SLOPE_REGRADED])("%s falls 1/8 in. per ft toward the stack", (prefix) => {
    const header = seg(`${prefix}-s1`);
    expect(slopeInPerFt(header)).toBeCloseTo(VENT_HEADER_SLOPE_IN_PER_FT, 3);
    const { near, far } = ends(header);
    expect(far.z).toBeGreaterThan(near.z);
  });

  it("the regraded header kept its stack end at the height it was drawn; its riser to the drain stretched", () => {
    const { near } = ends(seg(`${VENT_HEADER_SLOPE_REGRADED}-s1`));
    expect(near.z).toBeCloseTo(VENT_HEADER_SLOPE_LEVEL_MM, 3);
    const riser = Object.values(m.elements).find((el): el is RunSegment => el.kind === "run_segment" && el.id.startsWith(`${VENT_HEADER_SLOPE_REGRADED}-`) && Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) < 1);
    expect(riser).toBeDefined();
  });

  it("the double vent tee stayed on the graded header and both branch vents rose with it (#1358)", () => {
    const header = seg(`${VENT_HEADER_SLOPE_REGRADED}-s1`);
    const tee = Object.values(m.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.host?.segmentId === header.id);
    expect(tee?.family).toBe("dwv.double_vent_tee");
    if (!tee?.host) throw new Error("no tee on the regraded header");
    const t = tee.host.s / Math.hypot(header.end.x - header.start.x, header.end.y - header.start.y, header.end.z - header.start.z);
    const zOnAxis = header.start.z + (header.end.z - header.start.z) * t;
    expect(tee.position.z).toBeCloseTo(zOnAxis, 2);
    expect(tee.position.z).toBeGreaterThan(VENT_HEADER_SLOPE_LEVEL_MM + 1);
    expect(tee.ports.map((p) => p.link?.elementId).sort()).toEqual(VENT_HEADER_SLOPE_BRANCHES.map((b) => `${b}-s1`).sort());
    for (const port of tee.ports) {
      const branch = seg(port.link!.elementId);
      const end = branch[port.link!.port as "start" | "end"];
      expect(Math.hypot(end.x - port.position.x, end.y - port.position.y, end.z - port.position.z)).toBeLessThan(0.01);
      expect(branch.end.z).toBeGreaterThan(branch.start.z);
      expect(slopeInPerFt(branch)).toBeCloseTo(VENT_HEADER_SLOPE_IN_PER_FT, 3);
      expect(branch.start.z).toBeCloseTo(tee.position.z, 0);
    }
    const south = VENT_HEADER_SLOPE_BRANCHES[1];
    const turn = seg(`${south}-s2`);
    expect(turn.start.z).toBeCloseTo(seg(`${south}-s1`).end.z, 3);
    expect(turn.end.z).toBeGreaterThan(turn.start.z);
    expect(slopeInPerFt(turn)).toBeCloseTo(VENT_HEADER_SLOPE_IN_PER_FT, 3);
  });

  it("keeps the P-110 and P-111 groups independent of run ID prefixes", () => {
    const vent = seg(`${VENT_HEADER_SLOPE_REGRADED}-s1`);
    const drain = seg(`${VENT_HEADER_SLOPE_STACK}-drain-s1`);
    expect(drain.systemId).toBe(VENT_HEADER_SLOPE_DRAIN_SYSTEM);
    const other = { ...vent, id: asElementId("p110-other-s1"), systemId: asElementId(VENT_HEADER_SYSTEM) };
    const model = { ...m, elements: { ...m.elements, [other.id]: other } };
    const graded = showcaseVentHeaderSheet(model).find((c) => c.type === "assign_elements_to_group");
    const stacks = stackHeaderSheet(model, []).find((c) => c.type === "assign_elements_to_group");
    if (graded?.type !== "assign_elements_to_group" || stacks?.type !== "assign_elements_to_group") throw new Error("missing vent group assignment");
    expect(graded.ids).toEqual(expect.arrayContaining([vent.id, drain.id]));
    expect(stacks.ids).toContain(other.id);
    const stackIds = new Set(stacks.ids);
    expect(graded.ids.filter((id) => stackIds.has(id))).toEqual([]);
  });

  it("raises no issue on the demo's runs, and is drawn only on its own sheet", () => {
    const ids = new Set(Object.values(m.elements).filter((el) => el.id.startsWith("p110-")).map((el) => el.id));
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
    expect(m.elements[VENT_HEADER_SLOPE_SHEET]?.kind).toBe("sheet");
    expect(m.elements[VENT_HEADER_SLOPE_PLAN]?.kind).toBe("view");
    expect(m.elements[VENT_HEADER_SLOPE_ELEVATION]?.kind).toBe("view");
    const p102Diagrams = Object.values(m.elements).filter((el) => el.kind === "view" && JSON.stringify(el).includes("plumbing_riser") && JSON.stringify(el).includes("\"vent\""));
    for (const v of p102Diagrams) expect(JSON.stringify(v)).toContain(VENT_HEADER_SLOPE_SYSTEM);
  });
});
