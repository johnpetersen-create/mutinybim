/**
 * @jest-environment node
 *
 * Showcase P-106: a VTR riser whose header tee vents a drain, drawn with a
 * capped dead leg below the tee and trimmed back to it along its own axis:
 * the tee becomes an elbow and the venting check (IPC 905.2) finds nothing.
 * The second riser's header is a size smaller: its tee becomes a 3 in. elbow
 * with a 3x2 reducer on the header, still one edit, and still nothing found.
 */
import { levelElevationOf, validateModel, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { analyzeVentLayout } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel } from "../src/seed";
import {
  VENT_DEAD_LEG_ELEVATION,
  VENT_DEAD_LEG_PLAN,
  VENT_DEAD_LEG_REDUCED,
  VENT_DEAD_LEG_SHEET,
  VENT_DEAD_LEG_SYSTEM,
  VENT_DEAD_LEG_TEE_MM,
  VENT_DEAD_LEG_TRIMMED,
} from "../src/seed/showcase-vent-dead-leg";

describe("Showcase P-106: a vent dead leg trimmed back to its tee", () => {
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
  const riser = (prefix: string) => seg(`${prefix}-riser-s1`);

  it("the trimmed riser ends at its old tee, now a 90° elbow into the header, with no cap left", () => {
    const r = riser(VENT_DEAD_LEG_TRIMMED);
    expect(levelElevationOf(m.elements, r.levelId) + r.start.z).toBeCloseTo(levelElevationOf(m.elements, "ROOF") + 304.8, 3);
    expect(r.end.z).toBeCloseTo(VENT_DEAD_LEG_TEE_MM, 3);
    expect(r.branches).toEqual([]);
    const elbow = fit(r.links.end!.elementId);
    expect(elbow.fittingType).toBe("elbow");
    expect(elbow.angleDeg).toBe(90);
    expect(elbow.ports.map((p) => p.link?.elementId)).toEqual([r.id, `${VENT_DEAD_LEG_TRIMMED}-header-s3`]);
    const caps = Object.values(m.elements).filter((el) => el.kind === "run_fitting" && el.fittingType === "cap" && el.id.startsWith(VENT_DEAD_LEG_TRIMMED));
    expect(caps).toEqual([]);
  });

  it("the riser under a 2 in. header ends on a 3 in. elbow with a 3x2 reducer on the header just past it, with no cap left", () => {
    const r = riser(VENT_DEAD_LEG_REDUCED);
    const IN = 25.4;
    expect(r.end.z).toBeCloseTo(VENT_DEAD_LEG_TEE_MM, 3);
    expect(r.branches).toEqual([]);
    const elbow = fit(r.links.end!.elementId);
    expect(elbow.fittingType).toBe("elbow");
    expect(elbow.angleDeg).toBe(90);
    expect(elbow.ports.map((p) => p.size.shape === "pipe" && p.size.nominalMm)).toEqual([3 * IN, 3 * IN]);
    const stub = seg(elbow.ports.find((p) => p.link?.elementId !== r.id)!.link!.elementId);
    expect(stub.size.shape === "pipe" && stub.size.nominalMm).toBe(3 * IN);
    const reducerId = (stub.links.start?.elementId === elbow.id ? stub.links.end : stub.links.start)!.elementId;
    const reducer = fit(reducerId);
    expect(reducer.fittingType).toBe("transition");
    const header = seg(`${VENT_DEAD_LEG_REDUCED}-header-s3`);
    expect(header.size.shape === "pipe" && header.size.nominalMm).toBe(2 * IN);
    expect(reducer.ports.map((p) => p.link?.elementId).sort()).toEqual([header.id, stub.id].sort());
    const caps = Object.values(m.elements).filter((el) => el.kind === "run_fitting" && el.fittingType === "cap" && el.id.startsWith(VENT_DEAD_LEG_REDUCED));
    expect(caps).toEqual([]);
  });

  it("the venting check finds nothing on the trimmed riser (IPC 905.2)", () => {
    const ours = analyzeVentLayout(m).findings.filter((f) => f.systemId === VENT_DEAD_LEG_SYSTEM);
    expect(ours).toEqual([]);
  });

  it("raises no issue on the demo's runs, and is drawn only on its own sheet", () => {
    const ids = new Set(Object.values(m.elements).filter((el) => el.id.startsWith("p106-")).map((el) => el.id));
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
    expect(m.elements[VENT_DEAD_LEG_SHEET]?.kind).toBe("sheet");
    expect(m.elements[VENT_DEAD_LEG_PLAN]?.kind).toBe("view");
    expect(m.elements[VENT_DEAD_LEG_ELEVATION]?.kind).toBe("view");
    const p102Diagrams = Object.values(m.elements).filter((el) => el.kind === "view" && JSON.stringify(el).includes("plumbing_riser") && JSON.stringify(el).includes("\"vent\""));
    for (const v of p102Diagrams) expect(JSON.stringify(v)).toContain(VENT_DEAD_LEG_SYSTEM);
  });
});
