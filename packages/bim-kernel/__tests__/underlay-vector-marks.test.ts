// SPDX-License-Identifier: Apache-2.0
import { reviewUnderlayVectorMarks, type ModelState, type UnderlayVectorSegment } from "../src";

type Pt = readonly [number, number];
/** An open chain through the points, or a closed loop when `close` is set, on layer 0. */
const chain = (pts: readonly Pt[], close = false): UnderlayVectorSegment[] => {
  const ends = close ? [...pts, pts[0]!] : pts;
  return ends.slice(1).map((b, i) => [ends[i]![0], ends[i]![1], b[0], b[1], 0] as const);
};
/** The exemplar: an L with a slanted tail, so no turn or mirror maps it onto itself. */
const MARK: readonly Pt[] = [[0, 0], [20, 0], [20, 12], [30, 21]];
const at = (dx: number, dy: number, f: (p: Pt) => Pt = (p) => p) => MARK.map((p) => { const q = f(p); return [q[0] + dx, q[1] + dy] as const; });

function model(segments: readonly UnderlayVectorSegment[], format: "pdf" | "image" | "dxf" = "pdf"): Pick<ModelState, "elements"> {
  const underlay = {
    id: "u", kind: "drawing_underlay", levelId: "L1",
    source: { format, provider: "test", ref: "marks.pdf", page: 1, name: "marks.pdf" },
    ...(segments.length ? { vectors: { layers: [{ name: "PDF" }], segments, bounds: { minX: 0, minY: 0, maxX: 500, maxY: 500 } } } : {}),
  };
  return { elements: { u: underlay } } as unknown as Pick<ModelState, "elements">;
}

// 0-2 exemplar, then one candidate per block of three.
const PAGE = [
  ...chain(MARK),
  ...chain(at(100, 0)), // 3-5 moved
  ...chain(at(200, 0, ([x, y]) => [-y, x])), // 6-8 turned 90°
  ...chain(at(300, 0, ([x, y]) => [x * 1.5, y * 1.5])), // 9-11 scaled 1.5×
  ...chain(at(400, 0, ([x, y]) => [-x, y])), // 12-14 mirrored
  ...chain([[0, 100], [20, 100], [20, 113], [30, 121]]), // 15-17 outline changed
  ...chain(at(100, 100, ([x, y]) => [x * 3, y * 3])), // 18-20 three times the size
  ...chain([[200, 100], [220, 100], [220, 112]]), // 21-22 one corner fewer
  ...chain(at(300, 100, ([x, y]) => [y * 0.5, x * 0.5])), // 23-25 mirrored across 45° and halved
];
const m = model(PAGE);
const review = (candidate: number[], allow?: ("quarter_turn" | "uniform_scale" | "mirror")[]) =>
  reviewUnderlayVectorMarks(m, { underlayId: "u", exemplar: [0, 1, 2], candidate, ...(allow ? { allow } : {}) });

describe("reviewUnderlayVectorMarks", () => {
  it("matches a moved copy whatever order the segments are picked in", () => {
    expect(review([5, 3, 4])).toMatchObject({ status: "match", transform: "exact", transforms: [], scale: 1, corners: 4, closed: false });
  });

  it("finds each transform and counts it only when the script allows it", () => {
    expect(review([6, 7, 8])).toMatchObject({ status: "needs_opt_in", transform: "quarter_turn", turnDeg: 90 });
    expect(review([6, 7, 8], ["quarter_turn"])).toMatchObject({ status: "match", transform: "quarter_turn", turnDeg: 90 });
    expect(review([9, 10, 11])).toMatchObject({ status: "needs_opt_in", transform: "uniform_scale", scale: 1.5 });
    expect(review([9, 10, 11], ["uniform_scale"])).toMatchObject({ status: "match", transform: "uniform_scale", scale: 1.5 });
    expect(review([12, 13, 14])).toMatchObject({ status: "needs_opt_in", transform: "mirror", mirrorAxisDeg: 90 });
    expect(review([12, 13, 14], ["mirror"])).toMatchObject({ status: "match", transform: "mirror", turnDeg: 0 });
  });

  it("needs every part of a combined transform allowed", () => {
    const both = review([23, 24, 25], ["mirror"]);
    expect(both).toMatchObject({ status: "needs_opt_in", transform: "combined", transforms: ["mirror", "uniform_scale"], mirrorAxisDeg: 45, scale: 0.5 });
    expect(both.reason).toContain("allows uniform_scale");
    expect(review([23, 24, 25], ["mirror", "uniform_scale"])).toMatchObject({ status: "match", transform: "combined" });
  });

  it("rejects even a sub-nanopoint change but accepts genuine thousandths with floating-point residue", () => {
    const compare = (x: number) => reviewUnderlayVectorMarks(model([
      ...chain([[0, 0], [1.001, 0], [1.001, 2]]),
      ...chain([[0, 10], [x, 10], [x, 12]]),
    ]), { underlayId: "u", exemplar: [0, 1], candidate: [2, 3] });
    expect(compare(1.001)).toMatchObject({ status: "match", transform: "exact" });
    expect(compare(1.0010000001)).toMatchObject({ status: "unavailable", reason: expect.stringContaining("0.001 pt") });
  });

  it("does not round a changed size to 1 or an out-of-range size onto a permitted boundary", () => {
    const compare = (x: number, y: number) => reviewUnderlayVectorMarks(model([
      ...chain([[0, 0], [10, 0], [10, 10]]),
      ...chain([[100, 0], [x, 0], [x, y]]),
    ]), { underlayId: "u", exemplar: [0, 1], candidate: [2, 3] });
    expect(compare(110.001, 10.001)).toMatchObject({ status: "needs_opt_in", scale: 1.0001, reason: expect.stringContaining("1.0001×") });
    expect(compare(120, 20)).toMatchObject({ status: "needs_opt_in", scale: 2 });
    expect(compare(120.001, 20.001)).toMatchObject({ status: "no_match", reason: expect.stringContaining("2.0001×") });
    expect(compare(104.999, 4.999)).toMatchObject({ status: "no_match", reason: expect.stringContaining("0.4999×") });
  });

  it("asks only for the missing scale when a symmetric mark also fits by an allowed mirror", () => {
    const page = model([...chain([[0, 0], [10, 0], [10, 10]]), ...chain([[100, 0], [85, 0], [85, 15]])]);
    const spec = { underlayId: "u", exemplar: [0, 1], candidate: [2, 3] };
    expect(reviewUnderlayVectorMarks(page, { ...spec, allow: ["mirror"] })).toMatchObject({
      status: "needs_opt_in", transforms: ["mirror", "uniform_scale"], reason: expect.stringContaining("allows uniform_scale"),
    });
    expect(reviewUnderlayVectorMarks(page, { ...spec, allow: ["mirror", "uniform_scale"] })).toMatchObject({ status: "match", mirrorAxisDeg: 90 });
  });

  it("checks the candidate size before searching it for shared indexes", () => {
    expect(review(Array.from({ length: 17 }, (_, i) => i))).toMatchObject({ status: "unavailable", reason: expect.stringContaining("2 to 16") });
  });

  it("says why a mark is not a copy", () => {
    expect(review([15, 16, 17], ["quarter_turn", "mirror", "uniform_scale"])).toEqual({ status: "no_match", reason: expect.stringContaining("outline changed") });
    expect(review([18, 19, 20], ["uniform_scale"])).toEqual({ status: "no_match", reason: expect.stringContaining("3× the exemplar's size") });
    expect(review([21, 22])).toEqual({ status: "no_match", reason: "The candidate has 3 corners; the exemplar has 4." });
    // Two of the exemplar-shaped segments and one from another mark don't join up.
    expect(review([3, 4, 9])).toMatchObject({ status: "no_match", reason: expect.stringContaining("join") });
  });

  it("compares closed outlines from any starting corner, and never a closed one with an open one", () => {
    const tri: Pt[] = [[0, 0], [40, 0], [0, 10]];
    const page = model([...chain(tri, true), ...chain([[100, 10], [100, 0], [140, 0]], true), ...chain([[200, 0], [240, 0], [200, 10]])]);
    const r = (candidate: number[]) => reviewUnderlayVectorMarks(page, { underlayId: "u", exemplar: [0, 1, 2], candidate });
    expect(r([3, 4, 5])).toMatchObject({ status: "match", transform: "exact", closed: true, corners: 3 });
    expect(r([6, 7])).toMatchObject({ status: "no_match", reason: expect.stringContaining("closed outline") });
  });

  it("refuses to compare what it can't read exactly, instead of calling it no match", () => {
    expect(reviewUnderlayVectorMarks(model([], "image"), { underlayId: "u", exemplar: [0, 1], candidate: [2, 3] }))
      .toEqual({ status: "unavailable", reason: expect.stringContaining("image") });
    expect(reviewUnderlayVectorMarks(model([]), { underlayId: "u", exemplar: [0, 1], candidate: [2, 3] }))
      .toEqual({ status: "unavailable", reason: expect.stringContaining("no stored vector segments") });
    expect(reviewUnderlayVectorMarks(model(PAGE, "dxf"), { underlayId: "u", exemplar: [0, 1, 2], candidate: [3, 4, 5] }).status).toBe("unavailable");
    expect(reviewUnderlayVectorMarks(m, { underlayId: "nope", exemplar: [0, 1], candidate: [3, 4] }).status).toBe("unavailable");
    expect(review([3, 99, 5])).toEqual({ status: "unavailable", reason: expect.stringContaining("Segment 99 is not on this page") });
    expect(review([3])).toMatchObject({ status: "unavailable", reason: expect.stringContaining("2 to 16") });
    expect(review([2, 3, 4])).toEqual({ status: "unavailable", reason: "The exemplar and the candidate share a segment." });
    const fine = model([...chain(MARK), ...chain([[100, 0], [120.0004, 0], [120.0004, 12], [130, 21]])]);
    expect(reviewUnderlayVectorMarks(fine, { underlayId: "u", exemplar: [0, 1, 2], candidate: [3, 4, 5] }))
      .toEqual({ status: "unavailable", reason: expect.stringContaining("0.001 pt precision") });
  });
});
