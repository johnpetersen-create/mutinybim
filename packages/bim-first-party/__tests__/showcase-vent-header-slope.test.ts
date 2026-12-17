/**
 * @jest-environment node
 *
 * Showcase P-110: two 2" dry-vent headers off a vent stack, each held at both
 * ends (the stack tee and a riser into the drain it vents). One is routed with
 * a slope on the vent route, the other drawn level and graded in place with
 * `set_slope`. Both use an example grade of 1/8" per ft toward the stack for gravity drainage (IPC 905.2).
 */
import { slopeInPerFt, validateModel, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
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
