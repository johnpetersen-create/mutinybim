/**
 * @jest-environment node
 *
 * Showcase P-105 (#1176): back-to-back branches share one double fitting. Two
 * lavatory arms on a double sanitary tee, two water closet arms on the
 * long-turn double fixture fitting, and two laterals on a double wye, each
 * pair made by routing the second branch opposite the first at the same point.
 */
import { storedViewportOverhangs, validateModel, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { analyzeVentLayout } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel } from "../src/seed";
import { DOUBLE_DRAIN, DOUBLE_FITTINGS_GROUP, DOUBLE_FITTINGS_SHEET, DOUBLE_FITTINGS_SYSTEM, DOUBLE_FITTINGS_VIEW, DOUBLE_FITTINGS_VIEWPORT, DOUBLE_LAV_STACK, DOUBLE_WC_STACK } from "../src/seed/showcase-double-fittings";

describe("Showcase P-105: back-to-back fixtures on double fittings (#1176)", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });
  const seg = (id: string): RunSegment => {
    const el = m.elements[id];
    if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
    return el;
  };
  /** The one branch fitting on a run (a stack also carries its base cleanout, an inline accessory). */
  const onlyFittingOn = (segmentId: string): RunFitting => {
    const branches = seg(segmentId).branches.map((id) => m.elements[id]).filter((el): el is RunFitting => el?.kind === "run_fitting" && el.fittingType !== "accessory");
    expect(branches).toHaveLength(1);
    return branches[0]!;
  };

  it.each([
    [DOUBLE_LAV_STACK, "dwv.double_sanitary_tee", "Double sanitary tee", ["p105-lav-e-s1", "p105-lav-w-s1"]],
    [DOUBLE_WC_STACK, "dwv.double_fixture_fitting", "Double fixture fitting", ["p105-wc-e-s1", "p105-wc-w-s1"]],
    [DOUBLE_DRAIN, "dwv.double_wye", "Double wye (45°)", ["p105-lat-n-s1", "p105-lat-s-s1"]],
  ])("%s carries one %s joined to both branches", (run, family, label, arms) => {
    const f = onlyFittingOn(`${run}-s1`);
    expect(f.family).toBe(family);
    expect(f.label).toBe(label);
    expect(f.ports.map((p) => [p.id, p.link?.elementId])).toEqual([["branch", arms[0]], ["branch_2", arms[1]]]);
    // The two openings face opposite sides of the run.
    const [a, b] = f.ports;
    expect(a!.direction.y * b!.direction.y + a!.direction.x * b!.direction.x).toBeLessThan(0.01);
  });

  it("each stack has its base cleanout below the double fitting (IPC 708.1.5)", () => {
    for (const [stack, co] of [[DOUBLE_LAV_STACK, "p105-lav-stack-co"], [DOUBLE_WC_STACK, "p105-wc-stack-co"]] as const) {
      const el = m.elements[co];
      expect(el?.kind === "run_fitting" && el.family).toBe("dwv.cleanout_tee");
      expect(el?.kind === "run_fitting" && el.host?.segmentId).toBe(`${stack}-s1`);
    }
  });

  it("keeps both views inside P-105's drawing area, clear of the title block", () => {
    const viewports = Object.values(m.elements).filter((el) => el.kind === "viewport" && el.sheetId === DOUBLE_FITTINGS_SHEET && !el.deleted);
    expect(viewports).toHaveLength(2);
    expect(storedViewportOverhangs(m, viewports.map((el) => el.id))).toEqual([]);
  });

  it("is on sheet P-105 in its own view and hidden everywhere else", () => {
    expect(m.elements[DOUBLE_FITTINGS_SHEET]).toMatchObject({ kind: "sheet", number: "P-105" });
    expect(m.elements[DOUBLE_FITTINGS_VIEWPORT]).toMatchObject({ kind: "viewport", sheetId: DOUBLE_FITTINGS_SHEET, viewId: DOUBLE_FITTINGS_VIEW });
    for (const id of ["view-plumb-riser-dwv", "view-plumb-iso"]) {
      const view = m.elements[id];
      expect(view?.kind === "view" && view.props?.diagram?.hints?.hidden).toContain(DOUBLE_FITTINGS_SYSTEM);
    }
    const pieces = Object.values(m.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === DOUBLE_FITTINGS_SYSTEM);
    expect(pieces.length).toBeGreaterThan(10);
    for (const el of pieces) expect("groupId" in el && el.groupId).toBe(DOUBLE_FITTINGS_GROUP);
  });

  it("leaves no finding on its own pieces, and no venting finding", () => {
    const ids = new Set(Object.values(m.elements).filter((el) => el.id.startsWith("p105-")).map((el) => el.id as string));
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
    expect(analyzeVentLayout(m).findings.filter((f) => f.elementIds.some((id) => ids.has(id)))).toEqual([]);
  });
});
