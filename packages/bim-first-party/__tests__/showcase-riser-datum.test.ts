/**
 * @jest-environment node
 *
 * Showcase M-204 (#1251): a supply riser on Level 1 rises through the L1
 * Ceiling datum and Level 2. It is cut at Level 2 only, so it runs through
 * the datum as one piece, and an 8" branch is tapped 6" above the datum line.
 */
import { levelElevationOf, validateModel, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  RISER_DATUM_BRANCH,
  RISER_DATUM_ELEVATION,
  RISER_DATUM_LEVEL,
  RISER_DATUM_PLAN,
  RISER_DATUM_PREFIX,
  RISER_DATUM_SHEET,
  RISER_DATUM_SYSTEM,
  RISER_DATUM_TAP_ABOVE_MM,
} from "../src/seed/showcase-riser-datum";

describe("Showcase M-204: a supply riser through a datum level", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  const ours = () => Object.values(m.elements).filter((el): el is RunSegment => el.kind === "run_segment" && el.id.startsWith(`${RISER_DATUM_PREFIX}-`));
  const plumb = (s: RunSegment) => Math.abs(s.start.x - s.end.x) < 1 && Math.abs(s.start.y - s.end.y) < 1 && Math.abs(s.start.z - s.end.z) > 1;

  it("the riser is cut at Level 2 only: one piece through the L1 Ceiling datum, each filed under its story", () => {
    const risers = ours().filter(plumb).sort((a, b) => Math.min(a.start.z, a.end.z) - Math.min(b.start.z, b.end.z));
    expect(risers.map((s) => s.partition?.level)).toEqual(["Level 1", "Level 2"]);
    const datum = levelElevationOf(m.elements, RISER_DATUM_LEVEL);
    const [low] = risers;
    expect(Math.min(low!.start.z, low!.end.z)).toBeLessThan(datum);
    expect(Math.max(low!.start.z, low!.end.z)).toBeCloseTo(levelElevationOf(m.elements, "L2"), 0);
  });

  it("the branch is tapped 6\" above the datum, on the piece through it", () => {
    const low = m.elements[`${RISER_DATUM_PREFIX}-s2`];
    if (low?.kind !== "run_segment") throw new Error("riser piece");
    const tap = Object.values(m.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.host?.segmentId === low.id);
    expect(tap).toBeDefined();
    expect(low.start.z + tap!.host!.s).toBeCloseTo(levelElevationOf(m.elements, RISER_DATUM_LEVEL) + RISER_DATUM_TAP_ABOVE_MM, 0);
    expect(m.elements[`${RISER_DATUM_BRANCH}-s1`]?.kind).toBe("run_segment");
  });

  it("keeps the isolated riser off the two building air schematics", () => {
    for (const id of ["view-diag-air", "view-diag-hvac-system"]) {
      const view = m.elements[id];
      expect(view?.kind === "view" && view.props?.diagram?.hints?.hidden).toContain(RISER_DATUM_SYSTEM);
    }
  });

  it("raises no issue on the demo's runs, and has its sheet and views", () => {
    const ids = new Set(Object.values(m.elements).filter((el) => el.id.startsWith("m204-")).map((el) => el.id));
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
    expect(m.elements[RISER_DATUM_SHEET]?.kind).toBe("sheet");
    expect(m.elements[RISER_DATUM_PLAN]?.kind).toBe("view");
    expect(m.elements[RISER_DATUM_ELEVATION]?.kind).toBe("view");
  });
});
