/**
 * @jest-environment node
 *
 * The pure wall framing layout (`frameWall`): one straight wall's geometry
 * and the engineer's settings in, members and findings out. No model.
 */
import { cutList, frameWall, headerOf, isComplete, lumberOf, type FramingInput, type FramingSettings } from "../src";

const IN = 25.4;
const FT = 304.8;

const SETTINGS: FramingSettings = {
  studSize: lumberOf("2x6"), studSpacingMm: 16 * IN, topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1,
  kingsPerSide: 1, sillPlies: 1, layoutFrom: "start", openings: {},
};

const wall = (over: Partial<FramingInput> = {}): FramingInput => ({
  lengthMm: 12 * FT, heightMm: 9 * FT, thicknessMm: 5.5 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], settings: SETTINGS, ...over,
});

const door = (centerFt: number, widthFt = 3, id = "D1") => ({ id, type: "door", mark: id, centerMm: centerFt * FT, widthMm: widthFt * FT, heightMm: 82 * IN, sillMm: 0, sillDefaulted: false });
const win = (centerFt: number, widthFt = 4, id = "N1") => ({ id, type: "window", mark: id, centerMm: centerFt * FT, widthMm: widthFt * FT, heightMm: 4 * FT, sillMm: 36 * IN, sillDefaulted: false });

describe("frameWall", () => {
  it("reads lumber and header sizes", () => {
    const l = lumberOf("2x6")!;
    expect(l.label).toBe("2x6");
    expect(l.thicknessMm).toBeCloseTo(38.1, 6);
    expect(l.depthMm).toBeCloseTo(139.7, 6);
    expect(lumberOf("6x2")).toBeNull();
    expect(lumberOf("2x5")).toBeNull();
    expect(headerOf("2-2x10")).toMatchObject({ plies: 2, label: "2-2x10", lumber: { depthMm: 9.25 * IN } });
    expect(headerOf("4x10")).toMatchObject({ plies: 1, label: "4x10" });
    expect(headerOf("5-2x10")).toBeNull();
  });

  it("frames a plain wall: plates, two end studs and studs at 16 in. from the start", () => {
    const r = frameWall(wall());
    expect(r.complete).toBe(true);
    const studs = r.members.filter((m) => m.role === "stud").map((m) => (m.u0 + m.u1) / 2);
    expect(studs.length).toBe(8); // 16, 32, ... 128 in. on a 144 in. wall
    expect(studs[0]).toBeCloseTo(16 * IN, 0);
    expect(r.members.filter((m) => m.role === "end_stud")).toHaveLength(2);
    expect(r.members.filter((m) => m.role === "top_plate")).toHaveLength(2);
    expect(r.members.filter((m) => m.role === "bottom_plate")).toHaveLength(1);
    const stud = r.members.find((m) => m.role === "stud")!;
    expect(stud.lengthMm).toBeCloseTo(9 * FT - 3 * 1.5 * IN, 0);
    expect(r.assumptions.join(" ")).toMatch(/states nothing about strength/);
  });

  it("lays out from the end when asked", () => {
    const r = frameWall(wall({ settings: { ...SETTINGS, layoutFrom: "end" } }));
    const last = r.members.filter((m) => m.role === "stud").map((m) => (m.u0 + m.u1) / 2).sort((a, b) => b - a)[0]!;
    expect(last).toBeCloseTo(12 * FT - 16 * IN, 0);
  });

  it("a two-ply header is two members side by side, and the cut list counts both", () => {
    const r = frameWall(wall({ openings: [win(6)] }));
    const plies = r.members.filter((m) => m.role === "header");
    expect(plies.map((m) => [m.size, m.assembly, m.ply])).toEqual([["2x10", "2-2x10", 1], ["2x10", "2-2x10", 2]]);
    expect(plies[0]!.v1).toBeCloseTo(plies[1]!.v0, 5);
    const row = cutList(r.members).find((c) => c.role === "header")!;
    expect(row).toMatchObject({ size: "2x10", count: 2 });
    // Header length: clear width plus a jack each side.
    expect(row.lengthMm).toBe(Math.round(4 * FT + 2 * 1.5 * IN));
  });

  it("names every missing input and frames nothing", () => {
    const none: FramingSettings = { ...SETTINGS, studSize: null, studSpacingMm: null, topPlates: null, bearing: null, jacksPerSide: null };
    const r = frameWall(wall({ settings: none, openings: [door(6)] }));
    expect(r.members).toEqual([]);
    expect(r.complete).toBe(false);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.message).toMatch(/stud size.*stud spacing.*top plates.*bearing classification.*jack studs/);
    // Jacks are only needed with an opening.
    expect(frameWall(wall({ settings: { ...SETTINGS, jacksPerSide: null } })).complete).toBe(true);
  });

  it("an opening with no header size is framed without one and the framing is incomplete", () => {
    const r = frameWall(wall({ settings: { ...SETTINGS, headerSize: null }, openings: [win(6)] }));
    expect(r.findings.map((f) => f.code)).toContain("header-missing");
    expect(r.members.some((m) => m.role === "header")).toBe(false);
    expect(isComplete(r.findings)).toBe(false);
    const bad = frameWall(wall({ settings: { ...SETTINGS, headerSize: "LVL 1.75x11.875" }, openings: [win(6)] }));
    expect(bad.findings.map((f) => f.code)).toContain("header-unknown");
  });

  it("openings too close together are refused, and both rough openings stay clear", () => {
    const r = frameWall(wall({ lengthMm: 16 * FT, openings: [win(5, 3, "A"), win(8.1, 3, "B")] }));
    expect(r.findings.map((f) => `${f.code}:${f.openingId}`)).toContain("openings-too-close:B");
    expect(r.complete).toBe(false);
    for (const c of [5, 8.1]) {
      expect(r.members.filter((m) => m.role === "stud" && m.u1 > (c - 1.5) * FT + 1 && m.u0 < (c + 1.5) * FT - 1)).toEqual([]);
    }
  });

  it("a through corner takes two studs of the end: an opening must clear both", () => {
    const corner = { kind: "through" as const, otherId: "W2", extendMm: 2.75 * IN, lapGapMm: 5.5 * IN };
    // The corner studs stand past the corner point, in the other wall: a rough opening 1 in. from the point leaves no
    // room for its king and jack beside them; 1 ft from it does.
    const r = frameWall(wall({ start: corner, openings: [win(1 / 12 + 2, 4)] }));
    expect(r.findings.map((f) => f.code)).toContain("opening-at-end");
    const ok = frameWall(wall({ start: corner, openings: [win(1 + 2, 4)] }));
    expect(ok.findings.map((f) => f.code)).not.toContain("opening-at-end");
    expect(ok.members.filter((m) => m.role === "corner_stud")).toHaveLength(1);
  });

  it("a single top plate reports that ties across joints are not modelled", () => {
    const r = frameWall(wall({ settings: { ...SETTINGS, topPlates: 1 }, end: { kind: "butt", otherId: "W2", trimMm: 2.75 * IN, lapMm: 0, otherFramed: true } }));
    expect(r.findings.map((f) => f.code)).toContain("single-top-plate-joints");
    expect(r.members.filter((m) => m.role === "top_plate")).toHaveLength(1);
  });

  it("studs deeper than the wall and too-close spacing are reported", () => {
    expect(frameWall(wall({ thicknessMm: 3.5 * IN })).findings.map((f) => f.code)).toContain("stud-deeper-than-wall");
    const tight = frameWall(wall({ settings: { ...SETTINGS, studSpacingMm: 2 * IN } }));
    expect(tight.findings.map((f) => f.code)).toEqual(["spacing-too-small"]);
    expect(tight.members).toEqual([]);
  });

  it("keys do not depend on the order of the openings or on a door added elsewhere", () => {
    const a = frameWall(wall({ lengthMm: 20 * FT, openings: [win(14)] }));
    const b = frameWall(wall({ lengthMm: 20 * FT, openings: [door(5), win(14)] }));
    const keep = (r: typeof a) => new Map(r.members.filter((m) => m.openingId === "N1" || m.key.startsWith("top") || m.key.startsWith("end")).map((m) => [m.key, `${m.u0}:${m.z0}`]));
    expect(keep(b)).toEqual(keep(a));
    // The bottom plate after the door is keyed by the door, the one before it by the wall's start.
    expect(b.members.filter((m) => m.role === "bottom_plate").map((m) => m.key)).toEqual(["bottom-start", "bottom-after-D1"]);
    const keys = b.members.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("a defaulted window sill is a warning; an angled tee is incomplete framing", () => {
    const r = frameWall(wall({ openings: [{ ...win(6), sillDefaulted: true }], tees: [{ otherId: "W9", atMm: 2 * FT, otherDepthMm: 3.5 * IN, otherFramed: true, unsupported: "at an angle other than 90°" }] }));
    const codes = r.findings.map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(["sill-defaulted", "tee-unsupported"]));
    expect(r.complete).toBe(false);
    expect(r.members.some((m) => m.role === "tee_backing")).toBe(false);
  });

  it("prints lengths in the model's units", () => {
    const short = wall({ heightMm: 100 });
    expect(frameWall({ ...short, unitSystem: "metric" }).findings[0]!.message).toMatch(/the wall is 100 mm tall/);
    expect(frameWall({ ...short, unitSystem: "imperial" }).findings[0]!.message).toContain(`the wall is 0'-3 15/16" tall`);
    expect(frameWall({ ...short, unitSystem: "imperial" }).findings[0]!.message).not.toMatch(/mm/);
  });
});
