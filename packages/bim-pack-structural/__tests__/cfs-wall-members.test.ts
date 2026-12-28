/**
 * @jest-environment node
 *
 * The cold-formed steel wall layout: what is framed, where, and that no two
 * pieces of steel are ever in the same place.
 */
import { cfsCutList, frameCfsWall, type CfsWallInput, type CfsWallLayout, type CfsWallMember } from "../src";

const IN = 25.4;
const LAYOUT: CfsWallLayout = {
  stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, layoutFrom: "start", bearing: "bearing", slipGapMm: 0, header: "800S162-54", jacks: 1, kings: 1, openings: {},
  punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 48 * IN },
};
const input = (o: Partial<CfsWallInput> = {}): CfsWallInput => ({
  lengthMm: 240 * IN, heightMm: 120 * IN, thicknessMm: 6.5 * IN, start: { kind: "free" }, end: { kind: "free" }, tees: [], layout: LAYOUT,
  openings: [{ id: "D1", type: "door", mark: "D1", centerMm: 60 * IN, widthMm: 36 * IN, heightMm: 84 * IN, sillMm: 0, sillDefaulted: false }, { id: "N1", type: "window", mark: "N1", centerMm: 160 * IN, widthMm: 48 * IN, heightMm: 48 * IN, sillMm: 36 * IN, sillDefaulted: false }] as CfsWallInput["openings"],
  ...o,
});
const roles = (ms: readonly CfsWallMember[], role: string) => ms.filter((m) => m.role === role);

/** Every pair of pieces with steel in the same place, by more than a tenth of a millimetre each way. */
function overlaps(ms: readonly CfsWallMember[]): string[] {
  const out: string[] = [];
  const over = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 0.1;
  ms.forEach((a, i) => ms.slice(i + 1).forEach((b) => {
    if (a.boxes.some((p) => b.boxes.some((q) => over(p.u0, p.u1, q.u0, q.u1) && over(p.v0, p.v1, q.v0, q.v1) && over(p.z0, p.z1, q.z0, q.z1)))) out.push(`${a.key} x ${b.key}`);
  }));
  return out;
}

describe("a wall with a door and a window", () => {
  const r = frameCfsWall(input());
  it("frames both openings, with nothing left open", () => {
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.complete).toBe(true);
    expect(roles(r.members, "jack_stud")).toHaveLength(4);
    expect(roles(r.members, "king_stud")).toHaveLength(4);
    expect(roles(r.members, "header")).toHaveLength(4);
    expect(roles(r.members, "sill_track").map((m) => m.openingId)).toEqual(["N1"]);
    expect(roles(r.members, "bottom_track")).toHaveLength(2);
    expect(roles(r.members, "top_track")).toHaveLength(1);
  });
  it("puts no steel through steel, and no stud in an opening", () => {
    expect(overlaps(r.members)).toEqual([]);
    for (const m of roles(r.members, "stud")) for (const o of input().openings) expect(m.u1 <= o.centerMm - o.widthMm / 2 || m.u0 >= o.centerMm + o.widthMm / 2).toBe(true);
  });
  it("spaces studs centre to centre from the start", () => {
    for (const m of roles(r.members, "stud")) {
      const n = (m.u0 + m.u1) / 2 / (16 * IN);
      expect(n).toBeCloseTo(Math.round(n), 3);
    }
  });
  it("cuts studs to stand between the tracks' webs", () => {
    // 120 in less two 0.0566 in webs.
    expect(roles(r.members, "stud")[0]!.lengthMm).toBeCloseTo((120 - 2 * 0.0566) * IN, 1);
  });
  it("has ids that don't depend on what else is in the wall", () => {
    const keys = new Set(r.members.map((m) => m.key));
    expect(keys.size).toBe(r.members.length);
    const without = frameCfsWall(input({ openings: input().openings.slice(0, 1) }));
    for (const m of without.members.filter((x) => x.openingId === "D1")) expect(keys.has(m.key)).toBe(true);
    expect(frameCfsWall(input())).toEqual(r);
  });
  it("counts every piece once in the cut list", () => {
    expect(cfsCutList(r.members).reduce((n, c) => n + c.count, 0)).toBe(r.members.length);
  });
});

describe("bracing and punchouts", () => {
  it("runs bridging only at punchouts, no further apart than stated", () => {
    const r = frameCfsWall(input({ openings: [] }));
    const zs = [...new Set(roles(r.members, "bridging").map((m) => m.z0))];
    expect(zs).toHaveLength(2);
    for (const z of zs) expect(r.passages.some((p) => p.zMm === z && p.use === "bridging")).toBe(true);
    expect(r.bracedMm).toBeLessThanOrEqual(48 * IN + 1);
    expect(overlaps(r.members)).toEqual([]);
  });
  it("says when no punchout is close enough, and when there are none", () => {
    const far = { ...LAYOUT, punchouts: { ...LAYOUT.punchouts!, spacingIn: 60 } };
    expect(frameCfsWall(input({ layout: far })).findings.map((f) => f.code)).toContain("bridging-too-far");
    expect(frameCfsWall(input({ layout: { ...LAYOUT, punchouts: undefined } })).findings.map((f) => f.code)).toEqual(["bridging-no-holes"]);
  });
  it("lays strap on both faces with no punchouts", () => {
    const r = frameCfsWall(input({ layout: { ...LAYOUT, punchouts: undefined, bridging: { kind: "strap", widthIn: 1.5, mils: 33, maxSpacingMm: 48 * IN } } }));
    expect(roles(r.members, "strap").length).toBeGreaterThanOrEqual(4);
    expect(overlaps(r.members)).toEqual([]);
  });
  it("takes the whole stud as unbraced with no bridging", () => {
    const r = frameCfsWall(input({ layout: { ...LAYOUT, bridging: undefined } }));
    expect(r.bracedMm).toBeCloseTo(r.studMm, 6);
  });
});

describe("corners, tees and what is refused", () => {
  const depth = (6 + 2 * 0.0566) * IN;
  it("backs a tee and a through corner without overlap", () => {
    const r = frameCfsWall(input({ openings: [], start: { kind: "through", otherId: "W2", extendMm: depth / 2, lapGapMm: 0 }, end: { kind: "butt", otherId: "W3", trimMm: depth / 2, lapMm: 0, otherFramed: true }, tees: [{ otherId: "W4", atMm: 100 * IN, otherDepthMm: depth, otherFramed: true }] }));
    expect(roles(r.members, "corner_stud")).toHaveLength(1);
    expect(roles(r.members, "tee_backing")).toHaveLength(2);
    expect(roles(r.members, "top_track")[0]).toMatchObject({ u0: expect.closeTo(-depth / 2, 1), u1: expect.closeTo(240 * IN - depth / 2, 1) });
    expect(overlaps(r.members)).toEqual([]);
  });
  it.each([
    ["track of another depth", { track: "362T125-54" }, "track-depth"],
    ["an unknown stud", { stud: "600S162-55" }, "stud-unknown"],
    ["track for a stud", { stud: "600T125-54" }, "stud-unknown"],
    ["a slip gap in a bearing wall", { slipGapMm: 12 }, "slip-in-bearing"],
    ["no header", { header: undefined }, "header-missing"],
    ["no jack count", { jacks: undefined }, "jacks-missing"],
  ])("%s", (_name, change, code) => {
    const r = frameCfsWall(input({ layout: { ...LAYOUT, ...change } as CfsWallLayout }));
    expect(r.findings.filter((f) => f.severity === "error").map((f) => f.code)).toContain(code);
    expect(r.complete).toBe(false);
  });
  it("refuses openings too close together or to the end", () => {
    const o = input().openings;
    expect(frameCfsWall(input({ openings: [o[0]!, { ...o[1]!, centerMm: 104 * IN }] })).findings.map((f) => f.code)).toContain("openings-too-close");
    expect(frameCfsWall(input({ openings: [{ ...o[0]!, centerMm: 20 * IN }] })).findings.map((f) => f.code)).toContain("opening-at-end");
  });
});
