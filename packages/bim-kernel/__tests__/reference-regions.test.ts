import { calibrateReferenceRegionScale, quantityHandoff, REFERENCE_REGIONS_FEATURE, referenceRegionFor, type Command, type DrawingUnderlay, type ReferenceRegion } from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const digest = `sha256:${"b".repeat(64)}`;
const underlayId = "ref-mixed";
const source = { format: "pdf", provider: "demo", ref: "plan-and-detail", page: 1, name: "Synthetic plan and detail", sourceDigest: digest } as const;
const pageSize = { x: 400, y: 300 };
// The page's plan: 10 page units = 1000 mm, so one unit is 100 mm.
const calibration = { method: "two_points", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, distanceMm: 1000 } as const;
// The detail in the upper right is drawn five times larger: 50 units = 1000 mm, one unit is 20 mm.
const detail = { rect: { min: { x: 200, y: 150 }, max: { x: 380, y: 280 } }, a: { x: 210, y: 160 }, b: { x: 260, y: 160 }, distanceMm: 1000 };

function calibrated() {
  const m = threeOffices();
  const level = Object.values(m.elements).find((e) => e.kind === "level")!;
  return commit(commit(m, { type: "place_underlay", underlayId, levelId: level.id, source }), { type: "calibrate_underlay", underlayId, calibration, expectedDigest: digest });
}

const region = (extra: Partial<Extract<Command, { type: "calibrate_reference_region" }>> = {}): Command => ({
  type: "calibrate_reference_region", underlayId, regionId: "detail-3", name: "Detail 3", expectedDigest: digest, pageSize, ...detail, ...extra,
});

const record = (extra: Partial<Extract<Command, { type: "record_reference_measurement" }>>): Command => ({
  type: "record_reference_measurement", underlayId, measurementId: "m1", label: "Sill", expectedDigest: digest, expectedMmPerUnit: 20, kind: "length", pageSize, ...extra,
});

const withDetail = () => commit(calibrated(), region());
const page = (m: ReturnType<typeof calibrated>) => m.elements[underlayId] as DrawingUnderlay;
const message = (r: ReturnType<typeof tryCommit>) => (r.ok ? "" : r.message);

describe("reference page regions at their own scale", () => {
  it("names a region with its scale and measures wholly inside it at that scale", () => {
    const m = commit(withDetail(), record({ points: [{ x: 210, y: 200 }, { x: 310, y: 200 }] }));
    const u = page(m);
    expect(u.referenceRegions).toEqual([{ id: "detail-3", name: "Detail 3", ...detail, mmPerUnit: 20 }]);
    const row = u.referenceMeasurements![0]!;
    // 100 units at 20 mm, not at the page's 100 mm.
    expect(row.quantity.value).toBeCloseTo(2); // metres
    expect(row.region).toEqual({ id: "detail-3", name: "Detail 3", rect: detail.rect, mmPerUnit: 20 });
    expect(row.calibration.mmPerUnit).toBe(100);
    const handed = quantityHandoff(m).pdfMeasurements[0]!;
    expect(handed.region).toEqual({ id: "detail-3", name: "Detail 3", rect: detail.rect, mmPerUnit: 20 });
    expect(handed.status).toBe("pending");
  });

  it("keeps the page's scale outside every region, as before", () => {
    const m = commit(withDetail(), record({ expectedMmPerUnit: 100, points: [{ x: 10, y: 10 }, { x: 110, y: 10 }] }));
    const row = page(m).referenceMeasurements![0]!;
    expect(row.quantity.value).toBeCloseTo(10);
    expect(row).not.toHaveProperty("region");
  });

  it("refuses a measurement that crosses a region's edge, including an area whose hole is in the region", () => {
    const across = tryCommit(withDetail(), record({ expectedMmPerUnit: 100, points: [{ x: 150, y: 200 }, { x: 250, y: 200 }] }));
    expect(message(across)).toMatch(/crosses the edge of Detail 3/);
    const holed = tryCommit(withDetail(), record({
      kind: "area", expectedMmPerUnit: 100,
      outlines: [[{ x: 190, y: 140 }, { x: 395, y: 140 }, { x: 395, y: 295 }, { x: 190, y: 295 }]],
      deductions: [[{ x: 220, y: 170 }, { x: 240, y: 170 }, { x: 240, y: 190 }, { x: 220, y: 190 }]],
    }));
    expect(message(holed)).toMatch(/crosses the edge of Detail 3/);
  });

  it("refuses a measurement inside a region drawn at the page's scale", () => {
    const r = tryCommit(withDetail(), record({ expectedMmPerUnit: 100, points: [{ x: 210, y: 200 }, { x: 310, y: 200 }] }));
    expect(message(r)).toMatch(/inside Detail 3, drawn at 1:57\. Check that scale/);
  });

  it("refuses a scale no drawing uses, points outside the region, a region off the page and overlapping regions", () => {
    // 50 units = 1 mm would be a drawing at about 1:0.06.
    expect(message(tryCommit(calibrated(), region({ distanceMm: 1 })))).toMatch(/drawn at 1:0\.1, which no drawing uses/);
    // 50 units = 10 km is about 1:567 000.
    expect(message(tryCommit(calibrated(), region({ distanceMm: 10_000_000 })))).toMatch(/which no drawing uses/);
    expect(message(tryCommit(calibrated(), region({ b: { x: 390, y: 160 } })))).toMatch(/both points of Detail 3's known distance inside it/);
    expect(message(tryCommit(calibrated(), region({ rect: { min: { x: 200, y: 150 }, max: { x: 420, y: 280 } } })))).toMatch(/must lie on the page/);
    expect(message(tryCommit(calibrated(), region({ rect: { min: { x: 200, y: 150 }, max: { x: 200, y: 280 } } })))).toMatch(/some width and height/);
    const second = region({ regionId: "detail-4", name: "Detail 4", rect: { min: { x: 100, y: 100 }, max: { x: 200, y: 200 } }, a: { x: 110, y: 110 }, b: { x: 160, y: 110 } });
    expect(message(tryCommit(withDetail(), second))).toMatch(/Detail 4 overlaps or touches Detail 3/);
    expect(message(tryCommit(withDetail(), region({ regionId: "detail-4" })))).toMatch(/already has a region called Detail 3/);
    expect(message(tryCommit(withDetail(), region()))).toMatch(/hasn't changed/);
  });

  it("refuses a region on another version of the page or before the page has a scale", () => {
    expect(message(tryCommit(calibrated(), region({ expectedDigest: `sha256:${"c".repeat(64)}` })))).toMatch(/same version of a PDF page/);
    const m = threeOffices();
    const level = Object.values(m.elements).find((e) => e.kind === "level")!;
    const placed = commit(m, { type: "place_underlay", underlayId, levelId: level.id, source });
    expect(message(tryCommit(placed, region()))).toMatch(/Set the page's own scale/);
  });

  it("marks a region's measurements stale when it is recalibrated, and leaves the page's own alone", () => {
    let m = commit(withDetail(), record({ points: [{ x: 210, y: 200 }, { x: 310, y: 200 }] }));
    m = commit(m, record({ measurementId: "m2", label: "Corridor", expectedMmPerUnit: 100, points: [{ x: 10, y: 10 }, { x: 110, y: 10 }] }));
    m = commit(m, region({ distanceMm: 1250 }));
    expect(page(m).referenceRegions?.[0]?.mmPerUnit).toBe(25);
    expect(quantityHandoff(m).pdfMeasurements.map((r) => [r.id, r.status])).toEqual([["m1", "stale"], ["m2", "pending"]]);
    // Measured again at the new scale, it is current.
    m = commit(m, record({ measurementId: "m3", expectedMmPerUnit: 25, points: [{ x: 210, y: 200 }, { x: 310, y: 200 }] }));
    expect(page(m).referenceMeasurements?.[2]?.quantity.value).toBeCloseTo(2.5);
    expect(quantityHandoff(m).pdfMeasurements.find((r) => r.id === "m3")?.status).toBe("pending");
  });

  it("drops regions with the old page when the PDF is replaced", () => {
    const m = commit(withDetail(), { type: "replace_reference_pdf", underlayId, source: { ...source, ref: "plan-and-detail-rev-b", sourceDigest: `sha256:${"d".repeat(64)}` } });
    expect(page(m)).not.toHaveProperty("referenceRegions");
  });

  it("refuses regions on an older peer", () => {
    const older = (feature: string) => feature !== REFERENCE_REGIONS_FEATURE;
    expect(message(tryCommit(calibrated(), region(), older))).toMatch(/does not store page regions/);
  });

  it("picks the region holding every point, none, or reports the split", () => {
    const regions: ReferenceRegion[] = [{ id: "d", name: "D", ...detail, mmPerUnit: 20 }];
    expect(referenceRegionFor(regions, [{ x: 200, y: 150 }, { x: 380, y: 280 }])).toBe(regions[0]);
    expect(referenceRegionFor(regions, [{ x: 10, y: 10 }])).toBeNull();
    expect(referenceRegionFor(regions, [{ x: 10, y: 10 }, { x: 210, y: 160 }])).toMatch(/crosses the edge of D/);
    expect(calibrateReferenceRegionScale({ id: "e", name: "E", rect: { min: { x: 10, y: 10 }, max: { x: 100, y: 100 } }, a: { x: 20, y: 20 }, b: { x: 20, y: 20 }, distanceMm: 10 }, pageSize, regions)).toMatch(/two different points/);
  });
});

describe("mixed scale geometry and review", () => {
  const across = [{ x: 150, y: 200 }, { x: 395, y: 200 }];
  const outside = [{ x: 190, y: 140 }, { x: 395, y: 140 }, { x: 395, y: 295 }, { x: 190, y: 295 }];
  const inside = [{ x: 210, y: 200 }, { x: 310, y: 200 }];
  const accept: Command = { type: "review_reference_measurement", underlayId, measurementId: "m1", review: "accepted", observedDigest: digest, note: "Checked" };

  it("checks the path between length picks but leaves counts and disconnected areas independent", () => {
    const m = withDetail();
    const input = { expectedMmPerUnit: 100, points: across };
    expect(message(tryCommit(m, record(input)))).toMatch(/crosses the edge of Detail 3/);
    expect(page(commit(m, record({ ...input, kind: "count" }))).referenceMeasurements?.[0]?.quantity.value).toBe(2);
    const separate = commit(m, record({
      kind: "area", expectedMmPerUnit: 100,
      outlines: [[{ x: 120, y: 160 }, { x: 130, y: 160 }, { x: 130, y: 170 }], [{ x: 385, y: 160 }, { x: 395, y: 160 }, { x: 395, y: 170 }]],
    }));
    expect(page(separate).referenceMeasurements?.[0]?.quantity.value).toBeCloseTo(1);
  });

  it("checks enclosed details and closing edges, while allowing an entire detail inside a deduction", () => {
    const m = withDetail();
    const input = { expectedMmPerUnit: 100, kind: "area" as const };
    expect(message(tryCommit(m, record({ ...input, points: outside })))).toMatch(/Detail 3/);
    expect(message(tryCommit(m, record({ ...input, points: [across[0]!, { x: 150, y: 100 }, { x: 395, y: 100 }, across[1]!] })))).toMatch(/Detail 3/);
    const excluded = [{ x: 195, y: 145 }, { x: 390, y: 145 }, { x: 390, y: 290 }, { x: 195, y: 290 }];
    const ok = commit(m, record({ ...input, points: outside, deductions: [excluded] }));
    expect(page(ok).referenceMeasurements?.[0]?.quantity.value).toBeCloseTo((205 * 155 - 195 * 145) / 100);
  });

  it("invalidates an accepted page reading newly covered by a detail without rewriting its quantity", () => {
    const accepted = commit(commit(calibrated(), record({ expectedMmPerUnit: 100, points: inside })), accept);
    const now = commit(accepted, region());
    const row = quantityHandoff(now, { observedDigests: new Map([[underlayId, digest]]) }).pdfMeasurements[0];
    expect(row).toMatchObject({ status: "stale", value: 10 });
    expect(message(tryCommit(now, { ...accept, note: "Rechecked" }))).toMatch(/Measure again/);
  });

  it("keeps a page's region local across a second page of the same PDF and detects a removed region", () => {
    let m = commit(withDetail(), record({ points: inside }));
    const level = Object.values(m.elements).find((e) => e.kind === "level")!;
    const second = "ref-page-2";
    m = commit(m, { type: "place_underlay", underlayId: second, levelId: level.id, source: { ...source, page: 2 } });
    m = commit(m, { type: "calibrate_underlay", underlayId: second, calibration, expectedDigest: digest });
    m = commit(m, region({ underlayId: second, distanceMm: 1250 }));
    m = commit(m, record({ underlayId: second, measurementId: "m2", points: inside, expectedMmPerUnit: 25 }));
    const gone = { ...m, elements: { ...m.elements, [underlayId]: { ...page(m), referenceRegions: [] } } };
    const rows = quantityHandoff(gone).pdfMeasurements;
    expect(rows.find((r) => r.id === "m1")).toMatchObject({ status: "stale", value: 2, region: { mmPerUnit: 20 } });
    expect(rows.find((r) => r.id === "m2")).toMatchObject({ status: "pending", value: 2.5, region: { mmPerUnit: 25 } });
  });

  it("does not record a new regional measurement if a connected peer cannot read its calibration", () => {
    const older = (feature: string) => feature !== REFERENCE_REGIONS_FEATURE;
    expect(message(tryCommit(withDetail(), record({ points: inside }), older))).toMatch(/does not store page regions/);
  });
});
