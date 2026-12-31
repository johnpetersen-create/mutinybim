// SPDX-License-Identifier: Apache-2.0
import { findUnderlayVectorMarks, findVectorMarks, MAX_ATTACHED_COMPONENT_SEGMENTS, MAX_VECTOR_MARK_COPIES, type ModelState, type UnderlayVectorSegment } from "../src";

type Pt = readonly [number, number];
const chain = (pts: readonly Pt[], layer = 0): UnderlayVectorSegment[] =>
  pts.slice(1).map((b, i) => [pts[i]![0], pts[i]![1], b[0], b[1], layer] as const);
/** An L with a slanted tail, so no turn or mirror maps it onto itself. */
const MARK: readonly Pt[] = [[0, 0], [20, 0], [20, 12], [30, 21]];
const at = (dx: number, dy: number, f: (p: Pt) => Pt = (p) => p) => MARK.map((p) => { const q = f(p); return [q[0] + dx, q[1] + dy] as const; });

// Three segments a mark. 0-2 exemplar.
const PAGE: UnderlayVectorSegment[] = [
  ...chain(MARK), // 0-2 exemplar
  ...chain(at(100, 0)), // 3-5 moved
  ...chain(at(200, 0, ([x, y]) => [-y, x])), // 6-8 turned 90°
  ...chain(at(300, 0, ([x, y]) => [-x, y])), // 9-11 mirrored
  ...chain([[0, 100], [20, 100], [20, 113], [30, 121]]), // 12-14 outline changed
  ...chain(at(100, 100)), [130, 121, 150, 140, 0], // 15-17 moved, 18 a leader drawn onto it
  ...chain(at(200, 100), 1), // 19-21 moved, but on another layer
  ...chain(at(300, 100)), // 22-24 moved
];
const page = { layers: [{ name: "SYMBOL" }, { name: "OTHER" }], segments: PAGE, bounds: { minX: 0, minY: 0, maxX: 400, maxY: 200 } };
const find = (spec: Partial<Parameters<typeof findVectorMarks>[1]> = {}) => findVectorMarks(page, { exemplar: [0, 1, 2], ...spec });
const searched = (spec: Partial<Parameters<typeof findVectorMarks>[1]> = {}) => {
  const r = find(spec);
  if (r.status !== "searched") throw new Error(r.reason);
  return r;
};

describe("findVectorMarks", () => {
  it("lists every copy on the exemplar's layer in reading order, and what it left out", () => {
    const r = searched();
    expect(r.copies.map((c) => c.segments)).toEqual([[22, 23, 24], [3, 4, 5]]);
    expect(r.copies[1]).toMatchObject({ transform: "exact", at: { x: 115, y: 10.5 }, bounds: { minX: 100, minY: 0, maxX: 130, maxY: 21 } });
    expect(r.needsOptIn.map((c) => [c.segments[0], c.transform])).toEqual([[6, "quarter_turn"], [9, "mirror"]]);
    expect(r).toMatchObject({ layer: "SYMBOL", corners: 4, closed: false, checked: 5, notCopies: 1, otherShapes: 1, crossingRegion: 0, truncated: false });
    expect(r.reason).toBe("2 copies of the exemplar on the page; 2 more count only with an opt-in.");
  });

  it("counts a transformed copy only when the script allows it", () => {
    const r = searched({ allow: ["quarter_turn", "mirror"] });
    expect(r.copies.map((c) => c.segments[0])).toEqual([22, 6, 3, 9]);
    expect(r.needsOptIn).toEqual([]);
  });

  it("searches only marks wholly inside a region, and counts those crossing its edge", () => {
    const r = searched({ region: { minX: 90, minY: -5, maxX: 210, maxY: 50 } });
    expect(r.copies.map((c) => c.segments)).toEqual([[3, 4, 5]]);
    expect(r.needsOptIn.map((c) => c.segments[0])).toEqual([6]);
    expect(r.crossingRegion).toBe(0);
    const edge = searched({ region: { minX: 110, minY: -5, maxX: 400, maxY: 50 } });
    expect(edge.copies).toEqual([]);
    expect(edge.crossingRegion).toBe(1);
    expect(edge.reason).toMatch(/^0 copies of the exemplar in the region; 2 more/);
  });

  it("refuses a bad exemplar or region rather than reporting no copies", () => {
    expect(find({ exemplar: [0] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/2 to 16/) });
    expect(find({ exemplar: [0, 19] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/more than one layer/) });
    expect(find({ region: { minX: 10, minY: 0, maxX: 5, maxY: 10 } })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/empty/) });
    expect(find({ region: { minX: Number.NaN, minY: 0, maxX: 5, maxY: 10 } })).toMatchObject({ status: "unavailable" });
  });

  it("leaves out a copy whose outline is touched part way along a segment, or that lands on another line", () => {
    const touched = findVectorMarks({ ...page, segments: [
      ...PAGE.slice(0, 3), // 0-2 exemplar
      ...chain(at(100, 0)), [110, 0, 110, -15, 0], // 3-5 moved, 6 a leader ending half way along its first edge
      ...chain(at(200, 50)), [180, 50, 260, 50, 0], // 7-9 moved, 10 a line its first corner lands on
      ...chain(at(300, 0)), [300, 60, 330, 60, 0], // 11-13 moved, 14 a line nearby that touches nothing
    ] }, { exemplar: [0, 1, 2] });
    // Other shapes: the two touched copies and the three single lines.
    expect(touched).toMatchObject({ status: "searched", checked: 1, otherShapes: 5 });
    if (touched.status === "searched") expect(touched.copies.map((c) => c.segments)).toEqual([[11, 12, 13]]);
  });

  it.each([15, 1e5])("excludes a copy crossed between endpoints by a line reaching ±%d points", (span) => {
    const r = findVectorMarks({ ...page, segments: [
      ...chain(MARK),
      ...chain(at(100, 0)), [110, -span, 110, span, 0], // crosses the first edge, even if both ends are far outside the region
      ...chain(at(200, 0)), [210, -15, 210, 15, 1], // same crossing, another layer
      ...chain(at(300, 0)), [310, 0.01, 310, 15, 0], // inside the mark's bounds but clear of its outline
    ] }, { exemplar: [0, 1, 2], region: { minX: 90, minY: -5, maxX: 340, maxY: 30 } });
    expect(r).toMatchObject({ status: "searched", checked: 2, otherShapes: 2, crossingRegion: 1 });
    if (r.status === "searched") expect(r.copies.map((c) => c.segments)).toEqual([[7, 8, 9], [11, 12, 13]]);
  });

  it("stops listing at the cap and says so", () => {
    const many = Array.from({ length: MAX_VECTOR_MARK_COPIES + 1 }, (_, i) => chain(at((i % 100) * 40, 40 + Math.floor(i / 100) * 40))).flat();
    const r = findVectorMarks({ ...page, segments: [...PAGE.slice(0, 3), ...many] }, { exemplar: [0, 1, 2] });
    expect(r).toMatchObject({ status: "searched", truncated: true });
    if (r.status === "searched") expect(r.copies).toHaveLength(MAX_VECTOR_MARK_COPIES);
  });

  describe("includeAttached sub-chain search", () => {
    const PENTAGON: readonly Pt[] = [[0, 0], [24, 0], [24, 10], [8, 18], [0, 10]];
    const loop = (pts: readonly Pt[], layer = 0): UnderlayVectorSegment[] =>
      pts.map(([x, y], i) => {
        const [bx, by] = pts[(i + 1) % pts.length]!;
        return [x, y, bx, by, layer] as const;
      });
    const shift = (pts: readonly Pt[], dx: number, dy: number, f: (p: Pt) => Pt = (p) => p) =>
      pts.map((p) => { const q = f(p); return [q[0] + dx, q[1] + dy] as const; });

    it("finds an open chain copy with an attached leader when includeAttached is true", () => {
      const r = searched({ includeAttached: true });
      // 15-17 (x=115, y=110.5) and 22-24 (x=315, y=110.5) share the top row, so left-to-right puts 15-17 first.
      expect(r.copies.map((c) => c.segments)).toEqual([[15, 16, 17], [22, 23, 24], [3, 4, 5]]);
      expect(r.copies.find((c) => c.segments[0] === 15)).toMatchObject({ transform: "exact", attached: true });
      expect(r.copies.find((c) => c.segments[0] === 3)?.attached).toBeUndefined();
      expect(r.otherShapes).toBe(0);
    });

    it("finds closed loops attached to branching leaders, mid-edge touches, and crossings", () => {
      const segments: UnderlayVectorSegment[] = [
        ...loop(PENTAGON), // 0-4 exemplar
        ...loop(shift(PENTAGON, 100, 0)), [124, 10, 150, 25, 0], // 5-9 copy + 10 branching leader at corner (degree 3)
        ...loop(shift(PENTAGON, 200, 0)), [212, 0, 212, -20, 0], // 11-15 copy + 16 leader touching mid-edge
        ...loop(shift(PENTAGON, 300, 0)), [312, -10, 312, 30, 0], // 17-21 copy + 22 line crossing through it
        ...loop(shift([[0, 0], [24, 0], [24, 10], [12, 18], [0, 10]], 400, 0)), [424, 10, 440, 20, 0], // 23-27 changed outline + 28 leader
      ];
      const vec = { layers: [{ name: "SYMBOL" }], segments, bounds: { minX: 0, minY: -20, maxX: 450, maxY: 40 } };
      const strict = findVectorMarks(vec, { exemplar: [0, 1, 2, 3, 4] });
      expect(strict).toMatchObject({ status: "searched", copies: [], otherShapes: 6 });

      const attached = findVectorMarks(vec, { exemplar: [0, 1, 2, 3, 4], includeAttached: true });
      expect(attached.status).toBe("searched");
      if (attached.status !== "searched") return;
      expect(attached.copies.map((c) => c.segments)).toEqual([[5, 6, 7, 8, 9], [11, 12, 13, 14, 15], [17, 18, 19, 20, 21]]);
      expect(attached.copies.every((c) => c.attached === true)).toBe(true);
      expect(attached.otherShapes).toBe(3); // changed-outline component + the two standalone lines
    });

    it("finds copies attached to the same shared boundary line as the exemplar, even when the line extends outside a region", () => {
      const segments: UnderlayVectorSegment[] = [
        ...loop(shift(PENTAGON, 0, 0)), // 0-4 exemplar resting on y=0
        [24, 0, 100, 0, 0], // 5 bridge along y=0 connecting exemplar to copy 1
        ...loop(shift(PENTAGON, 100, 0)), // 6-10 copy 1 resting on y=0
        [124, 0, 500, 0, 0], // 11 long line extending far outside the region
      ];
      const vec = { layers: [{ name: "SYMBOL" }], segments, bounds: { minX: 0, minY: 0, maxX: 500, maxY: 20 } };
      const r = findVectorMarks(vec, {
        exemplar: [0, 1, 2, 3, 4],
        includeAttached: true,
        region: { minX: 90, minY: -5, maxX: 140, maxY: 25 },
      });
      expect(r.status).toBe("searched");
      if (r.status !== "searched") return;
      expect(r.copies.map((c) => c.segments)).toEqual([[6, 7, 8, 9, 10]]);
      expect(r.copies[0]?.attached).toBe(true);
    });

    it("finds adjacent copies sharing a coincident edge or a vertex without double-counting, and resolves overlapping sub-chains preferring allowed matches", () => {
      // Copy 1 at (0, 0) and copy 2 at (24, 0) share a coincident boundary edge (two drawn segments: 6 and 14);
      // copy 3 at (48, 10) touches copy 2 only at vertex (48, 10). All three are disjoint in segment indices.
      const touchVerts: UnderlayVectorSegment[] = [
        ...loop(shift(PENTAGON, 0, 100)), // 0-4 exemplar
        ...loop(shift(PENTAGON, 0, 0)), // 5-9 copy 1
        ...loop(shift(PENTAGON, 24, 0)), // 10-14 copy 2 (coincident edge at x=24)
        ...loop(shift(PENTAGON, 48, 10)), // 15-19 copy 3 (shared corner at (48, 10))
      ];
      const allThree = findVectorMarks(
        { layers: [{ name: "SYMBOL" }], segments: touchVerts, bounds: { minX: 0, minY: 0, maxX: 80, maxY: 120 } },
        { exemplar: [0, 1, 2, 3, 4], includeAttached: true },
      );
      expect(allThree.status).toBe("searched");
      if (allThree.status === "searched") {
        expect(allThree.copies.map((c) => c.segments)).toEqual([[15, 16, 17, 18, 19], [5, 6, 7, 8, 9], [10, 11, 12, 13, 14]]);
      }

      // Overlapping open L-chains sharing a middle segment: one exact copy (5,6) and one turned copy (4,5).
      const L: readonly Pt[] = [[0, 0], [10, 0], [10, 10]];
      const overlapSegs: UnderlayVectorSegment[] = [
        ...chain(L), // 0-1 exemplar: right 10, up 10
        [100, 10, 100, 0, 0], // 2 vertical down
        [100, 0, 110, 0, 0], // 3 horizontal right (2+3 is turned 90° copy; 3+4 is exact copy!)
        [110, 0, 110, 10, 0], // 4 vertical up
      ];
      const overlap = findVectorMarks(
        { layers: [{ name: "SYMBOL" }], segments: overlapSegs, bounds: { minX: 0, minY: 0, maxX: 120, maxY: 20 } },
        { exemplar: [0, 1], includeAttached: true },
      );
      expect(overlap.status).toBe("searched");
      if (overlap.status === "searched") {
        // Exact match [3, 4] wins over overlapping needs_opt_in [2, 3], and segment 3 is never double-counted.
        expect(overlap.copies.map((c) => c.segments)).toEqual([[3, 4]]);
        expect(overlap.needsOptIn).toEqual([]);
      }
    });

    it("enforces strict opt-in transforms on attached copies (turn, 0.5x-2x scale, mirror)", () => {
      const segments: UnderlayVectorSegment[] = [
        ...loop(PENTAGON), // 0-4 exemplar
        ...loop(shift(PENTAGON, 100, 0, ([x, y]) => [-y, x])), [100, 0, 100, -20, 0], // 5-9 turned 90° + leader
        ...loop(shift(PENTAGON, 200, 0, ([x, y]) => [x * 1.5, y * 1.5])), [200, 0, 200, -20, 0], // 11-15 scaled 1.5x + leader
        ...loop(shift(PENTAGON, 300, 0, ([x, y]) => [-x, y])), [300, 0, 300, -20, 0], // 17-21 mirrored + leader
        ...loop(shift(PENTAGON, 400, 0, ([x, y]) => [x * 3, y * 3])), [400, 0, 400, -20, 0], // 23-27 scaled 3x (out of range) + leader
      ];
      const vec = { layers: [{ name: "SYMBOL" }], segments, bounds: { minX: 0, minY: -20, maxX: 500, maxY: 80 } };
      const none = findVectorMarks(vec, { exemplar: [0, 1, 2, 3, 4], includeAttached: true });
      expect(none.status).toBe("searched");
      if (none.status !== "searched") return;
      expect(none.copies).toEqual([]);
      expect(none.needsOptIn.map((c) => c.transform).sort()).toEqual(["mirror", "quarter_turn", "uniform_scale"]);

      const all = findVectorMarks(vec, { exemplar: [0, 1, 2, 3, 4], includeAttached: true, allow: ["quarter_turn", "uniform_scale", "mirror"] });
      expect(all.status).toBe("searched");
      if (all.status !== "searched") return;
      expect(all.copies).toHaveLength(3);
      expect(all.needsOptIn).toEqual([]);
      expect(all.otherShapes).toBe(1); // the 3x out-of-range component
    });

    it("skips overly dense connected components deterministically and reports denseSkipped", () => {
      const denseChain: UnderlayVectorSegment[] = Array.from({ length: MAX_ATTACHED_COMPONENT_SEGMENTS + 1 }, (_, i) => [
        100 + i, 0, 101 + i, 0, 0,
      ]);
      const segments: UnderlayVectorSegment[] = [
        ...chain(MARK), // 0-2 exemplar
        ...chain(at(0, 100)), [30, 121, 50, 140, 0], // 3-5 attached copy + 6 leader
        ...denseChain,
      ];
      const started = Date.now();
      const r = findVectorMarks(
        { layers: [{ name: "SYMBOL" }], segments, bounds: { minX: 0, minY: 0, maxX: 3000, maxY: 150 } },
        { exemplar: [0, 1, 2], includeAttached: true },
      );
      expect(Date.now() - started).toBeLessThan(2000);
      expect(r).toMatchObject({ status: "searched", denseSkipped: 1, otherShapes: 1 });
      if (r.status === "searched") {
        expect(r.copies.map((c) => c.segments)).toEqual([[3, 4, 5]]);
        expect(r.reason).toContain("1 dense component was skipped");
      }
    });

    it("is deterministic regardless of segment input order and rejects non-boolean includeAttached", () => {
      const base: UnderlayVectorSegment[] = [
        ...loop(PENTAGON),
        ...loop(shift(PENTAGON, 100, 0)), [124, 10, 145, 22, 0],
        ...loop(shift(PENTAGON, 200, 0)), [224, 10, 245, 22, 0],
      ];
      const rev: UnderlayVectorSegment[] = [...base.slice(0, 5), ...base.slice(5).reverse()];
      const a = findVectorMarks({ layers: [{ name: "SYMBOL" }], segments: base, bounds: { minX: 0, minY: 0, maxX: 260, maxY: 30 } }, { exemplar: [0, 1, 2, 3, 4], includeAttached: true });
      const b = findVectorMarks({ layers: [{ name: "SYMBOL" }], segments: rev, bounds: { minX: 0, minY: 0, maxX: 260, maxY: 30 } }, { exemplar: [0, 1, 2, 3, 4], includeAttached: true });
      expect(a.status === "searched" && b.status === "searched").toBe(true);
      if (a.status === "searched" && b.status === "searched") {
        expect(a.copies.map((c) => c.at)).toEqual(b.copies.map((c) => c.at));
      }
      expect(findVectorMarks(page, { exemplar: [0, 1, 2], includeAttached: "yes" as unknown as boolean })).toMatchObject({
        status: "unavailable",
        reason: expect.stringMatching(/includeAttached/),
      });
    });
  });
});

function model(extra: Record<string, unknown> = {}, format = "pdf", withLevel = true): Pick<ModelState, "elements"> {
  const u = {
    id: "u", kind: "drawing_underlay", levelId: "L1",
    source: { format, provider: "test", ref: "marks.pdf", page: 1, name: "marks.pdf" },
    vectors: page,
    ...extra,
  };
  const level = { id: "L1", kind: "level", name: "Level 1", elevationMm: 3000 };
  return { elements: { u, ...(withLevel ? { L1: level } : {}) } } as unknown as Pick<ModelState, "elements">;
}
const cal = { calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 1000, y: 2000 }, mmPerUnit: 10, rotationDeg: 0 } };

describe("findUnderlayVectorMarks", () => {
  it("gives model positions for a calibrated drawing whose level was read", () => {
    const r = findUnderlayVectorMarks(model(cal), { underlayId: "u", exemplar: [0, 1, 2] });
    expect(r.status === "searched" && r.copies[1]?.modelAt).toEqual({ x: 2150, y: 2105, z: 3000 });
    expect(r).not.toHaveProperty("modelNote");
  });

  it("gives page positions only, and says why, when the drawing isn't calibrated or its level wasn't read", () => {
    const loose = findUnderlayVectorMarks(model(), { underlayId: "u", exemplar: [0, 1, 2] });
    expect(loose).toMatchObject({ status: "searched", modelNote: expect.stringMatching(/isn't calibrated/) });
    expect(loose.status === "searched" && loose.copies[0]?.modelAt).toBeUndefined();
    const noLevel = findUnderlayVectorMarks(model(cal, "pdf", false), { underlayId: "u", exemplar: [0, 1, 2] });
    expect(noLevel).toMatchObject({ status: "searched", modelNote: expect.stringMatching(/reads\.levels/) });
  });

  it("needs the reference plane's level for a position unless the placement gives its own base elevation", () => {
    const plane = { id: "RP", kind: "reference_plane", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 10000, y: 0 } };
    const onPlane = (base?: number, withLevel = true) => {
      const m = model({ ...cal, placement: { kind: "reference_plane", referencePlaneId: "RP", ...(base === undefined ? {} : { baseElevationMm: base }) } }, "pdf", withLevel);
      return findUnderlayVectorMarks({ elements: { ...m.elements, RP: plane } } as unknown as Pick<ModelState, "elements">, { underlayId: "u", exemplar: [0, 1, 2] });
    };
    const unread = onPlane(undefined, false);
    expect(unread).toMatchObject({ status: "searched", modelNote: expect.stringMatching(/reads\.levels/) });
    expect(unread.status === "searched" && unread.copies[0]?.modelAt).toBeUndefined();
    const read = onPlane();
    expect(read.status === "searched" && read.copies[1]?.modelAt?.z).toBeCloseTo(3000 + 2105);
    const own = onPlane(500, false);
    expect(own).not.toHaveProperty("modelNote");
    expect(own.status === "searched" && own.copies[1]?.modelAt?.z).toBeCloseTo(500 + 2105);
  });

  it("reports a raster or non-PDF drawing, or one with no vectors, as unavailable", () => {
    expect(findUnderlayVectorMarks(model({}, "image"), { underlayId: "u", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/image/) });
    expect(findUnderlayVectorMarks(model({}, "dxf"), { underlayId: "u", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/DXF/) });
    expect(findUnderlayVectorMarks(model({ vectors: undefined }), { underlayId: "u", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/no stored vector/) });
    expect(findUnderlayVectorMarks(model(), { underlayId: "nope", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable" });
  });
});
