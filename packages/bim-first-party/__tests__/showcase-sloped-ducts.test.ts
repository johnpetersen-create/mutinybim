/**
 * @jest-environment node
 *
 * Showcase M-209, lower half: a 16x12 duct that rises 1/4 in. per foot through a square turn, and a 12 in. round duct
 * that steps up at 20 degrees. The heights below are worked by hand, not read back from the engine.
 */
import { storedViewportOverhangs, validateModel, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { GREASE_DUCT, SLOPED_DUCT_3D, SLOPED_DUCT_EXHAUST, SLOPED_DUCT_GROUP, SLOPED_DUCT_PLAN, SLOPED_DUCT_SECTION, SLOPED_DUCT_SUPPLY, SLOPED_DUCT_VIEWPORTS, SUPPLY_OFFSET } from "../src/seed/showcase-sloped-ducts";

const FT = 304.8;
const slopeDeg = (s: RunSegment) => (Math.atan2(Math.abs(s.end.z - s.start.z), Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y)) * 180) / Math.PI;

describe("Showcase M-209: ducts at any slope", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });
  const segment = (id: string): RunSegment => {
    const el = m.elements[id];
    if (el?.kind !== "run_segment") throw new Error(id);
    return el;
  };

  it("the exhaust duct rises 4 in. over 16 ft, at one slope through the turn", () => {
    const [first, second] = [segment(`${GREASE_DUCT}-s1`), segment(`${GREASE_DUCT}-s2`)];
    const elbow = m.elements[`${GREASE_DUCT}-f1`] as RunFitting;
    // 16 ft at 1/4 in. per foot is 4 in. = 101.6 mm; the turn, 10 ft along, is 2-1/2 in. = 63.5 mm up.
    const floor = first.start.z - 9 * FT;
    expect(second.end.z - first.start.z).toBeCloseTo(101.6, 1);
    expect(elbow.position.z - floor).toBeCloseTo(9 * FT + 63.5, 1);
    // atan(0.25 / 12) = 1.1935 degrees, on both legs.
    expect(slopeDeg(first)).toBeCloseTo(1.1935, 2);
    expect(slopeDeg(second)).toBeCloseTo(1.1935, 2);
  });

  it("the round duct steps up at 20 degrees", () => {
    const leaning = segment(`${SUPPLY_OFFSET}-s2`);
    expect(slopeDeg(leaning)).toBeCloseTo(20, 2);
    // 4 ft x tan 20 = 0.36397 x 1219.2 mm = 443.75 mm between the two level ends.
    expect(segment(`${SUPPLY_OFFSET}-s3`).start.z - segment(`${SUPPLY_OFFSET}-s1`).start.z).toBeCloseTo(443.75, 1);
    for (const f of [1, 2]) expect(m.elements[`${SUPPLY_OFFSET}-f${f}`]).toMatchObject({ kind: "run_fitting", fittingType: "elbow", angleDeg: 20 });
  });

  it("passes the model's own check, and its views fit the sheet and show nowhere else", () => {
    const ids = new Set(Object.values(m.elements).flatMap((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && (el.systemId === SLOPED_DUCT_EXHAUST || el.systemId === SLOPED_DUCT_SUPPLY) ? [el.id as string] : []));
    expect(ids.size).toBe(8);
    expect(validateModel(m).filter((i) => i.elementIds.some((id) => ids.has(id)))).toEqual([]);
    expect(storedViewportOverhangs(m, [...SLOPED_DUCT_VIEWPORTS])).toEqual([]);
    expect(m.elements[SLOPED_DUCT_GROUP]).toMatchObject({ entry: { defaultVisibility: "hide" } });
    for (const id of [SLOPED_DUCT_PLAN, SLOPED_DUCT_SECTION, SLOPED_DUCT_3D]) expect(m.elements[id]).toMatchObject({ kind: "view", props: { groupDisplay: { [SLOPED_DUCT_GROUP]: "show" } } });
    const air = m.elements["view-diag-air"];
    expect(air?.kind === "view" && air.props?.diagram?.hints?.hidden).toEqual(expect.arrayContaining([SLOPED_DUCT_EXHAUST, SLOPED_DUCT_SUPPLY]));
  });
});
