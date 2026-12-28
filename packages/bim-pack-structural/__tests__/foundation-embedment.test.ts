/**
 * @jest-environment node
 *
 * Footing depth and sill bolt arithmetic, against numbers worked by hand.
 * Nothing missing is ever read as zero or as met.
 */
import { clearSpans, depthCheck, foundationDepthValues, placeSillBolts, type AnchorCriteria } from "@permitzip/bim-pack-structural";

const IN = 25.4;
/** The IRC 2021 R403.1.6 numbers for a 1/2 in bolt: 6 ft apart, 3.5 to 12 in from each end, two in a piece. */
const rule: AnchorCriteria = { diameterIn: 0.5, embedIn: 7, spacingIn: 72, endMinIn: 3.5, endMaxIn: 12, perPiece: 2, source: "test" };
const bolts = (lengthIn: number, blocked: readonly (readonly [number, number])[] = [], c = rule) => {
  const r = placeSillBolts(0, lengthIn * IN, blocked.map(([a, b]) => [a * IN, b * IN] as const), c);
  return "why" in r ? r.why : r.at.map((x) => Math.round((x / IN) * 100) / 100);
};

describe("depth check", () => {
  it("meets, falls short, and never passes on a missing number", () => {
    expect(depthCheck(24 * IN, "", 24 * IN, "", "source")).toMatchObject({ status: "met", requiredMm: 24 * IN, why: "source" });
    expect(depthCheck(23.9 * IN, "", 24 * IN, "", "source").status).toBe("short");
    expect(depthCheck(null, "no ground", 24 * IN, "", "source")).toMatchObject({ status: "not_checked", why: "no ground" });
    expect(depthCheck(999, "", null, "no frost depth", "source")).toMatchObject({ status: "not_checked", why: "no frost depth" });
    expect(depthCheck(Infinity, "invalid", 0, "", "source").status).toBe("not_checked");
    expect(depthCheck(0, "", -1, "invalid", "source").status).toBe("not_checked");
    // A confirmed depth of zero is a stated number, not a missing one.
    expect(depthCheck(0, "", 0, "", "source").status).toBe("met");
    expect(depthCheck(-1, "", 0, "", "source").status).toBe("short");
  });
});

describe("sill bolts", () => {
  it("moves end bolts to leave four diameters and fit the requested count", () => {
    expect(bolts(25)).toEqual([12, 14]);
    expect(bolts(25, [[0, 10], [15, 25]])).toEqual([12, 14]);
    expect(typeof bolts(25, [[0, 11.75], [13.25, 25]])).toBe("string");
    expect(bolts(30, [], { ...rule, perPiece: 5 })).toEqual([12, 14, 16, 18, 20]);
  });
  it("spaces bolts evenly between the two end bolts", () => {
    // 168 in: ends at 12 and 156, 144 between, two gaps of 72.
    expect(bolts(168)).toEqual([12, 84, 156]);
    // An inch longer needs a third gap: 145 / 3 = 48.33.
    expect(bolts(169)).toEqual([12, 60.33, 108.67, 157]);
    expect(bolts(96)).toEqual([12, 84]);
  });
  it("puts two bolts in a short piece as far apart as its ends allow", () => {
    expect(bolts(20)).toEqual([3.5, 16.5]);
    // 7 in of end distance leaves under four diameters between them.
    expect(bolts(8.5)).toContain("closer than four bolt diameters");
    expect(bolts(6)).toContain("too short");
  });
  it("moves a bolt off a stud and keeps every gap within the spacing", () => {
    // A stud and washer room across the middle of the 168 in plate: only one place fits both gaps.
    expect(bolts(168, [[80, 83.9]])).toEqual([12, 84, 156]);
    // Block the middle outright: 84 can't be used, so it takes one more bolt.
    const at = bolts(168, [[82, 86]]) as number[];
    expect(at).toHaveLength(4);
    expect(Math.max(...at.slice(1).map((p, i) => p - at[i]!))).toBeLessThanOrEqual(72);
    expect(at.some((p) => p > 82 && p < 86)).toBe(false);
  });
  it("uses the fewest bolts even when the even spots are blocked", () => {
    // 230 in: ends 12 and 218, 206 between, three gaps of 68.67. The even spots 80.67 and 149.33 are on studs.
    const at = bolts(230, [[78, 83], [147, 151]]) as number[];
    expect(at).toHaveLength(4);
    expect(at).toEqual([12, 83, 151, 218]);
  });
  it("says why when a stud covers an end zone, instead of leaving the end bolt out", () => {
    expect(bolts(168, [[0, 13]])).toContain("end bolt");
  });
  it("holds a stated rule with more bolts in a piece", () => {
    expect(bolts(100, [], { ...rule, perPiece: 4 })).toHaveLength(4);
    expect(bolts(10, [], { ...rule, perPiece: 1 })).toHaveLength(2);
  });
  it("finds clear stretches through overlapping studs", () => {
    expect(clearSpans(0, 100, [[10, 20], [15, 30], [90, 120]])).toEqual([[0, 10], [30, 90]]);
    // A bolt may touch the edge of the room a stud keeps.
    expect(clearSpans(0, 100, [[0, 100]])).toEqual([[0, 0], [100, 100]]);
    expect(clearSpans(0, 100, [[-5, 105]])).toEqual([]);
  });
});

describe("what a review may state", () => {
  const ok = { footings: [{ id: "f1", place: "exterior" as const }] };
  it("takes a review with nothing but footings, and refuses unsourced or doubled input", () => {
    expect("values" in foundationDepthValues(ok)).toBe(true);
    expect(foundationDepthValues({ footings: [...ok.footings, ...ok.footings] })).toMatchObject({ refused: expect.stringContaining("twice") });
    expect(foundationDepthValues({ ...ok, frost: { depthIn: 30, status: "confirmed", source: "" } })).toMatchObject({ refused: expect.stringContaining("frost.source") });
    expect(foundationDepthValues({ ...ok, frost: { depthIn: -1, status: "confirmed", source: "letter" } })).toHaveProperty("refused");
    expect(foundationDepthValues({ footings: [{ id: "f1", place: "exterior", exception: { kind: "heated_space", source: "" } }] })).toHaveProperty("refused");
  });
});
