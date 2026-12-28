/**
 * @jest-environment node
 *
 * A sole plate's detailing against bending across its grain, and its bearing
 * both ways, against the arithmetic in the comments.
 */
import { perpBearingLb, plateBearing, plateRouteSchema, plateWasherFault, solePlateDetailing, washerOpeningIn2, type PlateWasher, type SolePlateBolt } from "../src/wood-design/sole-plate";

const WASHER: PlateWasher = { widthIn: 3, lengthIn: 3, thicknessIn: 0.229, holeIn: 0.6875 };
// A 2x4 plate: the bolt is 1.75 in from each edge, so a 3 in washer stops 0.25 in short.
const BOLT: SolePlateBolt = { diameterIn: 0.625, washer: WASHER, toEdgesIn: [1.75, 1.75], spacingIn: 48, plateEndIn: Infinity, upliftLb: 500 };
const wall = (nominalPlf: number[], from: object = { upliftFrom: "shear" }) => plateRouteSchema.parse({ by: "shear_wall", nominalPlf, source: "synthetic", ...from });
const bend = (b: Partial<SolePlateBolt>, route?: ReturnType<typeof wall>) => solePlateDetailing({ ...BOLT, ...b }, route).find((i) => i.key === "plate_bending");

describe("plate bending across its grain", () => {
  it("is never resolved without a stated detail, and claims no strength with one", () => {
    expect(bend({})).toMatchObject({ status: "not_checked", capacity: null, ratio: null });
    expect(bend({ upliftLb: 0 })).toBeUndefined();
    expect(bend({}, wall([730]))).toMatchObject({ status: "met", capacity: null, ratio: null });
    expect(bend({}, wall([730]))?.why).toContain("No strength is claimed");
  });
  it("holds the washer within 1/2 in of the sheathed edge above 400 lb/ft", () => {
    // 2x6 plate: 2.75 - 1.5 = 1.25 in short. A 4-1/2 in washer: 2.75 - 2.25 = 0.5 in, just met.
    const wide = { toEdgesIn: [2.75, 2.75] as const };
    expect(bend(wide, wall([730]))?.status).toBe("over");
    expect(bend({ ...wide, washer: { ...WASHER, widthIn: 4.5 } }, wall([730]))?.status).toBe("met");
    expect(bend({ ...wide, washer: { ...WASHER, widthIn: 4.49 } }, wall([730]))?.status).toBe("over");
    expect(bend(wide, wall([400]))?.status).toBe("met");
    // Sheathing on both faces: the far edge counts too.
    expect(bend({ toEdgesIn: [1.75, 3.75] }, wall([730]))?.status).toBe("met");
    expect(bend({ toEdgesIn: [1.75, 3.75] }, wall([730, 730]))?.status).toBe("over");
  });
  it("takes plate washers for the wall's own uplift, never for wind on the roof", () => {
    expect(bend({}, wall([730], {}))).toMatchObject({ status: "not_checked", why: expect.stringContaining("upliftFrom") });
    expect(bend({}, wall([730], { upliftFrom: "roof_wind" }))).toMatchObject({ status: "not_checked", clause: "SDPWS 2021 4.4.1" });
    // Nothing lifts the plate: there is nothing to say.
    expect(bend({ upliftLb: 0 }, wall([730], {}))?.status).toBe("met");
    // A bad washer still fails first.
    expect(bend({ washer: undefined }, wall([730], { upliftFrom: "roof_wind" }))?.status).toBe("over");
  });
  it("asks for the standard's washer", () => {
    expect(plateWasherFault(WASHER, 0.625)).toBeNull();
    expect(plateWasherFault(undefined, 0.625)).toContain("no plate washer");
    expect(plateWasherFault({ ...WASHER, thicknessIn: 0.2 }, 0.625)).toContain("smaller");
    expect(plateWasherFault({ ...WASHER, holeIn: 0.82 }, 0.625)).toContain("3/16");
    expect(plateWasherFault({ ...WASHER, slotIn: 1.75 }, 0.625)).toContain("cut washer");
    expect(plateWasherFault({ ...WASHER, slotIn: 1.75, cutWasher: true }, 0.625)).toBeNull();
    expect(plateWasherFault({ ...WASHER, slotIn: 1.8, cutWasher: true }, 0.625)).toContain("1-3/4");
    for (const washer of [undefined, { ...WASHER, thicknessIn: 0.2 }]) expect(bend({ washer }, wall([300]))?.status).toBe("over");
  });
  it("lets cut washers in only where the whole exception holds", () => {
    const cut = (x: object, b: Partial<SolePlateBolt> = {}, plf = [730]) => bend({ upliftLb: 0, ...b }, plateRouteSchema.parse({ by: "shear_wall", nominalPlf: plf, source: "synthetic", cutWashers: { endsAnchoredWithoutDeadLoad: true, segmented: true, heightToWidth: 2, source: "synthetic", ...x } }) as ReturnType<typeof wall>)?.status;
    expect(cut({})).toBe("met");
    expect(cut({}, { upliftLb: 1 })).toBe("over");
    expect(cut({ endsAnchoredWithoutDeadLoad: false })).toBe("over");
    expect(cut({ segmented: false })).toBe("over");
    expect(cut({ heightToWidth: 2.01 })).toBe("over");
    expect(cut({}, {}, [685, 685])).toBe("met");
    expect(cut({}, {}, [686, 685])).toBe("over");
  });
  it("takes uplift through the sheathing for wind alone, at the spacing read from the standard", () => {
    const up = (x: object, b: Partial<SolePlateBolt> = {}) => bend(b, plateRouteSchema.parse({ by: "sheathing_uplift", boltSpacingIn: 24, panelIn: 0.4375, windOnly: true, source: "synthetic", ...x }) as unknown as ReturnType<typeof wall>)?.status;
    const near = { spacingIn: 24, plateEndIn: 8 };
    expect(up({}, near)).toBe("met");
    expect(up({ windOnly: false }, near)).toBe("over");
    expect(up({ panelIn: 0.375 }, near)).toBe("over");
    expect(up({}, { ...near, spacingIn: 25 })).toBe("over");
    // 7 x 5/8 = 4.375 in to half of 24 in.
    expect(up({}, { ...near, plateEndIn: 4.3 })).toBe("over");
    expect(up({}, { ...near, plateEndIn: 12.1 })).toBe("over");
    expect(up({}, { ...near, toEdgesIn: [2.75, 2.75] })).toBe("over");
  });
});

describe("bearing across the grain, NDS 2018 3.10", () => {
  const at = { fcPerpPsi: 625, cm: 1, ct: 1 };
  it("a short bearing away from the end gains (lb + 0.375) / lb", () => {
    // 3 x 3 = 9 in2 x 625 = 5,625 lb, x 3.375 / 3 = 6,328 lb.
    expect(perpBearingLb({ ...at, alongIn: 3, acrossIn: 3, toMemberEndIn: 3 }).lb).toBeCloseTo(6328.1, 1);
    expect(perpBearingLb({ ...at, alongIn: 3, acrossIn: 3, toMemberEndIn: 2.9 }).lb).toBeCloseTo(5625, 6);
    expect(perpBearingLb({ ...at, alongIn: 6, acrossIn: 3, toMemberEndIn: 9 }).cb).toBe(1);
    // A round washer: pi / 4 x 9 = 7.069 in2.
    expect(perpBearingLb({ ...at, alongIn: 3, acrossIn: 3, round: true, toMemberEndIn: 0 }).areaIn2).toBeCloseTo(7.069, 3);
  });
  it("checks each way of a load that reverses", () => {
    const base = { plateWidthIn: 3.5, plateEndIn: 12, washer: WASHER, ...at, source: "synthetic", upliftLb: 5000, post: { alongIn: 3, acrossIn: 3.5, toPlateEndIn: 0 } };
    // Up: (9 - 0.3712) x 625 x 1.125 = 6,067 lb. Down, at the plate's end: 3 x 3.5 x 625 = 6,562 lb.
    const both = new Map(plateBearing({ ...base, downLb: 7000 }).map((i) => [i.key, i]));
    expect(both.get("washer_bearing")).toMatchObject({ status: "met" });
    expect(both.get("washer_bearing")?.capacity).toBeCloseTo(6067, 0);
    expect(both.get("post_bearing")).toMatchObject({ status: "over" });
    expect(both.get("post_bearing")?.capacity).toBeCloseTo(6562.5, 6);
    expect(plateBearing({ ...base, washer: undefined })[0]?.status).toBe("not_checked");
    expect(plateBearing({ ...base, upliftLb: 0, downLb: 1, post: undefined }).map((i) => i.status)).toEqual(["not_checked"]);
    expect(plateBearing({ ...base, washer: { ...WASHER, holeIn: 5 } })[0]?.status).toBe("not_checked");
  });
  it("leaves a slot out of the bearing", () => {
    expect(washerOpeningIn2({ holeIn: 0.8125, slotIn: 1.75 })).toBeCloseTo(1.4219, 4);
    expect(washerOpeningIn2({ holeIn: 0.6875 })).toBeCloseTo(0.3712, 4);
  });
});
