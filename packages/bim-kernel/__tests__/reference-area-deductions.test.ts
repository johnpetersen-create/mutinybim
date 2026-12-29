import { measureReferenceArea, quantityHandoff, REFERENCE_AREA_DEDUCTIONS_FEATURE, type Command, type DrawingUnderlay } from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const digest = `sha256:${"a".repeat(64)}`;
const underlayId = "ref-areas";
const source = { format: "pdf", provider: "demo", ref: "floor-plan", page: 1, name: "Synthetic floor plan", sourceDigest: digest } as const;
const pageSize = { x: 400, y: 300 };
// 10 page units = 1000 mm, so one page unit is 100 mm and one square unit is 0.01 m².
const calibration = { method: "two_points", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, distanceMm: 1000 } as const;

const square = (x: number, y: number, side: number) => [{ x, y }, { x: x + side, y }, { x: x + side, y: y + side }, { x, y: y + side }];

function calibrated() {
  const m = threeOffices();
  const level = Object.values(m.elements).find((e) => e.kind === "level")!;
  return commit(commit(m, { type: "place_underlay", underlayId, levelId: level.id, source }), { type: "calibrate_underlay", underlayId, calibration, expectedDigest: digest });
}

const record = (extra: Partial<Extract<Command, { type: "record_reference_measurement" }>>): Command => ({
  type: "record_reference_measurement", underlayId, measurementId: "slab", label: "Slab less the shaft", expectedDigest: digest, expectedMmPerUnit: 100, kind: "area", pageSize, ...extra,
});

describe("reference areas with deductions", () => {
  it("adds outlines, takes out holes, and keeps the gross and the deducted area", () => {
    // Two 100 x 100 rooms (100 m² each) with a 20 x 30 shaft (6 m²) cut from the first.
    const area = measureReferenceArea([square(0, 0, 100), square(150, 0, 100)], [[{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 40 }, { x: 10, y: 40 }]], pageSize, 100);
    expect(typeof area).not.toBe("string");
    if (typeof area === "string") return;
    expect(area.gross.value).toBeCloseTo(200);
    expect(area.deducted.value).toBeCloseTo(6);
    expect(area.quantity.value).toBeCloseTo(194);
  });

  it("refuses a hole outside, across or on the edge of its outline, and overlapping pieces", () => {
    const room = square(0, 0, 100);
    expect(measureReferenceArea([room], [square(90, 10, 20)], pageSize, 100)).toMatch(/not wholly inside one outline/);
    expect(measureReferenceArea([room], [square(200, 10, 20)], pageSize, 100)).toMatch(/not wholly inside one outline/);
    expect(measureReferenceArea([room], [[{ x: 0, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 30 }, { x: 0, y: 30 }]], pageSize, 100)).toMatch(/not wholly inside one outline/);
    expect(measureReferenceArea([room, square(50, 50, 100)], [], pageSize, 100)).toMatch(/Outlines 1 and 2 overlap or touch/);
    expect(measureReferenceArea([room, square(10, 10, 20)], [], pageSize, 100)).toMatch(/Outlines 1 and 2 overlap or touch/);
    expect(measureReferenceArea([room], [square(10, 10, 30), square(30, 30, 30)], pageSize, 100)).toMatch(/Deductions 1 and 2 overlap or touch/);
    expect(measureReferenceArea([room], [square(10, 10, 20), square(12, 12, 5)], pageSize, 100)).toMatch(/Deductions 1 and 2 overlap or touch/);
    expect(measureReferenceArea([room], [[{ x: 10, y: 10 }, { x: 30, y: 30 }, { x: 30, y: 10 }, { x: 10, y: 30 }]], pageSize, 100)).toMatch(/^Deduction 1: .*crosses/);
  });

  it("stores the pieces and holes, and the quantity handoff carries the net with its gross and deduction", () => {
    const m = commit(calibrated(), record({ outlines: [square(0, 0, 100), square(150, 0, 100)], deductions: [square(10, 10, 20)] }));
    const row = (m.elements[underlayId] as DrawingUnderlay).referenceMeasurements![0]!;
    expect(row.points).toEqual(square(0, 0, 100));
    expect(row.otherOutlines).toEqual([square(150, 0, 100)]);
    expect(row.deductions).toEqual([square(10, 10, 20)]);
    expect(row.quantity.value).toBeCloseTo(196);
    expect(row.gross?.value).toBeCloseTo(200);
    expect(row.deducted?.value).toBeCloseTo(4);
    const handed = quantityHandoff(m).pdfMeasurements[0]!;
    expect(handed).toMatchObject({ kind: "area", otherOutlines: [square(150, 0, 100)], deductions: [square(10, 10, 20)] });
    expect(handed.value).toBeCloseTo(196);
    expect(handed.gross).toBeCloseTo(200);
    expect(handed.deducted).toBeCloseTo(4);
  });

  it("keeps a plain one-outline area as before, and refuses mixed or wrong-kind input", () => {
    const plain = commit(calibrated(), record({ points: square(0, 0, 100) }));
    const row = (plain.elements[underlayId] as DrawingUnderlay).referenceMeasurements![0]!;
    expect(row).not.toHaveProperty("gross");
    expect(row).not.toHaveProperty("otherOutlines");
    expect(row.quantity.value).toBeCloseTo(100);
    const both = tryCommit(calibrated(), record({ points: square(0, 0, 100), outlines: [square(0, 0, 100)] }));
    expect(both.ok ? "" : both.message).toMatch(/points or as outlines, not both/);
    const length = tryCommit(calibrated(), record({ kind: "length", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], deductions: [square(1, 1, 2)] }));
    expect(length.ok ? "" : length.message).toMatch(/Only an area/);
    const none = tryCommit(calibrated(), record({}));
    expect(none.ok ? "" : none.message).toMatch(/Pick the points/);
    const outside = tryCommit(calibrated(), record({ outlines: [square(0, 0, 100)], deductions: [square(95, 10, 20)] }));
    expect(outside.ok ? "" : outside.message).toMatch(/not wholly inside/);
  });

  it("refuses pieces and deductions on an older peer, which still takes a plain area", () => {
    const older = (feature: string) => feature !== REFERENCE_AREA_DEDUCTIONS_FEATURE;
    const r = tryCommit(calibrated(), record({ outlines: [square(0, 0, 100)], deductions: [square(10, 10, 20)] }), older);
    expect(r.ok ? "" : r.message).toMatch(/does not store areas with several outlines or deductions/);
    expect(tryCommit(calibrated(), record({ points: square(0, 0, 100) }), older).ok).toBe(true);
  });
});
