/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  HOLLOW_METAL_DEFAULT as DEFAULT, hollowMetalDetail, hollowMetalForLeaf, hollowMetalKeySide, hollowMetalLatch, hollowMetalOpeningSchema,
  type HollowMetalDetail, type HollowMetalOpening, type HollowMetalPrep, type MemberId, type Pt,
} from "../src/hollow-metal";

type Loose = { [K in keyof HollowMetalOpening]?: HollowMetalOpening[K] extends readonly unknown[] ? HollowMetalOpening[K] : HollowMetalOpening[K] extends object | null ? Partial<HollowMetalOpening[K]> | HollowMetalOpening[K] : HollowMetalOpening[K] };
/** The default with some inputs changed, one level deep. */
const change = (patch: Loose): unknown => {
  const next: Record<string, unknown> = { ...DEFAULT };
  for (const [key, value] of Object.entries(patch)) {
    const before = next[key];
    const merge = value && before && typeof value === "object" && typeof before === "object" && !Array.isArray(value) && key !== "jamb";
    next[key] = merge ? { ...before, ...value } : value;
  }
  return next;
};
const worked = (patch: Loose = {}): HollowMetalDetail => {
  const result = hollowMetalDetail(change(patch));
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return result.detail;
};
const refused = (patch: Loose): readonly string[] => {
  const result = hollowMetalDetail(change(patch));
  return result.ok ? [] : result.problems;
};

/** The same numbers every run. */
function dice(seed: number): (low: number, high: number) => number {
  let state = seed;
  return (low, high) => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return low + (state / 4_294_967_296) * (high - low);
  };
}
/** Openings a shop might really be asked for. */
function openings(count: number): readonly HollowMetalDetail[] {
  const roll = dice(458);
  const out: HollowMetalDetail[] = [];
  for (let tries = 0; out.length < count; tries++) {
    if (tries > count * 4) throw new Error(`only ${out.length} of ${tries} were accepted`);
    const thick = roll(1.0, 2.4);
    const leaf = roll(40, 50);
    const high = roll(2030, 2700);
    const result = hollowMetalDetail(change({
      hand: (["LH", "RH", "LHR", "RHR"] as const)[Math.floor(roll(0, 4))]!,
      leaf: { widthMm: roll(700, 1220), heightMm: high, thicknessMm: leaf, undercutMm: roll(3, 20), lockBevel: roll(0.04, 0.08) },
      gapMm: roll(2, 4), wall: { thicknessMm: roll(95, 300) },
      steel: { thicknessMm: thick, insideRadiusMm: roll(0.8, 1.2) * thick, kFactor: roll(0.33, 0.5) },
      profile: { returnMm: roll(12, 20), faceMm: roll(45, 100), rabbetMm: leaf + 2, stopMm: roll(16, 22), rabbet2Mm: roll(30, 50), wallGapMm: roll(0, 3), engageMm: roll(5, 15) },
      hinges: { centresMm: [250, 1075, high - 230], seatMm: leaf - roll(6, 9), pinProudMm: roll(6.5, 19) },
      silencersMm: [250, 1250, high - 230], closer: null,
    }));
    if (result.ok) out.push(result.detail);
  }
  return out;
}
const MANY = openings(150);

// ---- A second way to fold a blank, from the flat numbers alone. It walks the visible side like a turtle.
type Spot = { readonly at: Pt; readonly into: Pt; readonly along: Pt };
function foldedAt(detail: HollowMetalDetail, u: number): Spot {
  const { thicknessMm: t, insideRadiusMm: r } = detail.opening.steel;
  let [q, y] = [detail.opening.profile.faceMm, detail.opening.profile.returnMm];
  let turned = 0; // degrees from the start, + away from what you see
  const facing = (): { along: Pt; into: Pt } => {
    const a = (turned * Math.PI) / 180;
    // The pull-side return runs toward the pull face with the wall's hollow on the far side of the steel.
    return { along: [-Math.sin(a), -Math.cos(a)], into: [-Math.cos(a), Math.sin(a)] };
  };
  for (const [i, face] of detail.profile.faces.entries()) {
    const straight = Math.min(u, face.u[1]) - face.u[0];
    const d = facing();
    q += d.along[0] * straight;
    y += d.along[1] * straight;
    const bend = detail.profile.bends[i];
    if (u <= face.u[1] || !bend) return { at: [q, y], ...d };
    const part = Math.min(1, (u - bend.u[0]) / (bend.u[1] - bend.u[0]));
    const sign = bend.kind === "convex" ? 1 : -1;
    const radius = bend.kind === "convex" ? r + t : r;
    const center: Pt = [q + d.into[0] * radius * sign, y + d.into[1] * radius * sign];
    turned += sign * 90 * part;
    const e = facing();
    [q, y] = [center[0] - e.into[0] * radius * sign, center[1] - e.into[1] * radius * sign];
    if (u < bend.u[1]) return { at: [q, y], ...e };
  }
  return { at: [q, y], ...facing() };
}
/** Where a place on the blank goes in the opening, canonical, `into` the steel. */
function inOpening(detail: HollowMetalDetail, id: MemberId, u: number, s: number, into = 0): readonly [number, number, number] {
  const spot = foldedAt(detail, u);
  const [q, y] = [spot.at[0] + spot.into[0] * into, spot.at[1] + spot.into[1] * into];
  const { halfRabbet: J, rabbetHeight: H, frameWidth } = detail.size;
  return id === "HJ" ? [-(J + q), y, s] : id === "SJ" ? [J + q, y, s] : [s - frameWidth / 2, y, H + q];
}
const holds = (prep: HollowMetalPrep, [x, y, z]: readonly [number, number, number], slack: number): boolean => {
  const { cut } = prep;
  const inside = (value: number, [a, b]: Pt): boolean => value > a - slack && value < b + slack;
  return cut.kind === "box"
    ? inside(x, cut.x) && inside(y, cut.y) && inside(z, cut.z)
    : inside(y, cut.y) && Math.hypot(x - cut.x, z - cut.z) < cut.r + slack;
};

describe("the worked case", () => {
  const detail = worked();
  const { size, profile, members } = detail;

  it("comes out at the sizes worked by hand", () => {
    expect(size).toEqual({ depth: 154, throat: 128, soffit: 69, halfRabbet: 460.5, rabbetHeight: 2147, rabbetWidth: 921, frameWidth: 1021, frameHeight: 2197, holeWidth: 991, holeHeight: 2182, wallY: 77 });
    expect(profile.bendAllowance).toBeCloseTo(3.5688, 4);
    expect(profile.blankWidth).toBeCloseTo(295.75, 2);
    expect(profile.outline).toHaveLength(116);
    expect(profile.faces.map((f) => [f.id, ...f.u.map((u) => +u.toFixed(2))])).toEqual([
      ["B1", 0, 9.8], ["F1", 13.37, 56.97], ["R1", 60.54, 102.74], ["S1", 106.31, 117.51], ["W", 121.08, 183.68],
      ["S2", 187.24, 198.44], ["R2", 202.01, 235.21], ["F2", 238.78, 282.38], ["B2", 285.95, 295.75],
    ]);
    expect(profile.bends.map((b) => +b.centreU.toFixed(2))).toEqual([11.58, 58.75, 104.52, 119.29, 185.46, 200.23, 237, 284.17]);
    expect(profile.bends.filter((b) => b.fold === "up").map((b) => b.id)).toEqual([3, 6]);
  });

  it("puts each prep where the shop measures it", () => {
    const at = (id: string): HollowMetalPrep => [...members.HJ.preps, ...members.SJ.preps, ...detail.leafPreps].find((prep) => prep.id === id)!;
    // One hinge, two datums. The 3 between them is the gap at the head.
    expect([at("HJ-hinge-3").centreFromTop, at("LEAF-hinge-3").centreFromTop]).toEqual([247, 244]);
    expect(at("SJ-strike")).toMatchObject({ centreFromTop: 1094.5, height: 215, fromPullFace: [0, 42] });
    const seat = at("HJ-hinge-1").hole;
    expect(seat).toMatchObject({ kind: "rect", s: [193, 307] });
    expect(seat?.kind === "rect" && seat.u.map((u) => +u.toFixed(2))).toEqual([56.97, 99.34]);
    expect(at("SJ-silencer-1").hole).toMatchObject({ kind: "circle", s: 250, r: 3, u: expect.closeTo(111.91, 2) as number });
    expect(at("LEAF-lever").cut).toMatchObject({ x: 387.5, z: 1000, r: 9 });
    expect(at("LEAF-cylinder").cut).toMatchObject({ x: 387.5, z: 1092, r: 13.2 });
    expect(at("LEAF-lock-edge").centreFromFloor).toBeCloseTo(1053, 6);
  });

  it("lists the steel to cut", () => {
    expect(detail.pieces.map((p) => [p.mark, p.name, p.qty, p.steelMm, +p.widthMm.toFixed(2), +p.lengthMm.toFixed(2), +p.massKg.toFixed(2)])).toEqual([
      ["HM-1-HJ", "Hinge jamb", 1, 1.6, 295.75, 2197, 8.16], ["HM-1-SJ", "Strike jamb", 1, 1.6, 295.75, 2197, 8.16], ["HM-1-HD", "Head", 1, 1.6, 295.75, 1021, 3.79],
      ["HM-1-P1", "Hinge plate", 3, 4.8, 38, 230, 0.33], ["HM-1-P2", "Strike plate", 1, 2.7, 38, 285, 0.23], ["HM-1-P3", "Closer plate", 1, 2.7, 56, 300, 0.36],
      ["HM-1-S1", "Hinge plate shim", 6, 1.6, 38, 58, 0.03], ["HM-1-S2", "Strike plate shim", 2, 1.6, 38, 35, 0.02],
      // By hand: legs 34 less 1.6, and 154 less 3.4 at each end. Each bend takes 3.1 off both flats and gives back 1.571 x (1.6 + 0.42 x 1.5).
      ["HM-1-A1", "Stud clip", 8, 1.5, 40, 206.61, 0.1], ["HM-1-A2", "Floor clip", 2, 2.7, 40, 60, 0.05],
    ]);
    const count = (kind: string): number => detail.fittings.filter((f) => f.kind === kind).length;
    expect([count("hinge_plate"), count("strike_plate"), count("closer_plate"), count("stud_clip"), count("floor_clip"), count("shim")]).toEqual([3, 1, 1, 8, 2, 8]);
    // Every loose piece on the list is in the frame, as many times as the list says.
    for (const { mark, qty, member } of detail.pieces) if (member === null) expect([mark, detail.fittings.filter(({ piece }) => piece === mark).length]).toEqual([mark, qty]);
  });

  it("spaces the anchors, then moves them clear of the plates", () => {
    const centers = (on: string): readonly number[] => detail.fittings.filter((f) => f.on === on && f.kind === "stud_clip").map((f) => (f.from + f.to) / 2);
    expect(centers("HJ")).toEqual([410, 805, 1342, 1740]);
    expect(centers("SJ")).toEqual([268, 805, 1342, 1879]);
  });

  it("works out the swing", () => {
    const { pin, ...m } = detail.mechanism;
    expect(pin).toEqual({ x: -459, y: -8 });
    expect([m.leastGap, m.clearAt90, m.latchEngaged, m.latchDraw, m.firstTouchDeg, m.swingRadius].map((v) => +v.toFixed(2))).toEqual([3, 850.5, 7, 7.37, 2.51, 916.53]);
    expect(worked({ leaf: { lockBevel: 0 } }).mechanism.leastGap).toBeCloseTo(1.5, 2);
  });

  it("says what is typical, and nothing else", () => {
    expect(detail.notes).toEqual([
      "Sizes, bend radius and k-factor are typical. Check them with the shop.",
      "Seat sizes are net: add the shop's clearance.",
      "The hinge and strike plates stand 1.6 mm off the back of the rabbet on shims, so the hardware ends flush. The shop may offset the plates instead.",
      "Anchors and floor clips are stand-ins: how they fix to the wall and floor isn't worked out.",
      "The corners are mitered and welded, so set the frame before the wall is closed.",
    ]);
    expect(worked({ wall: { kind: "existing" } }).notes.at(-1)).toMatch(/won't go into a finished hole/);
  });

  it("puts the key on the outside of the door", () => {
    expect((["LH", "RH", "LHR", "RHR"] as const).map(hollowMetalKeySide)).toEqual(["push", "push", "pull", "pull"]);
  });
});

it.each<[string, Loose, number, number, number]>([
  ["a 120 wall", { wall: { thicknessMm: 120 } }, 150, 65, 291.75],
  ["a 190 wall, other hand", { hand: "RHR", wall: { thicknessMm: 190 } }, 220, 135, 361.75],
  ["a typed throat", { jamb: { by: "throat", throatMm: 150 } }, 176, 91, 317.75],
  ["a typed depth", { jamb: { by: "depth", depthMm: 176 } }, 176, 91, 317.75],
  ["a wider face", { profile: { faceMm: 60 } }, 154, 69, 315.75],
  ["thinner steel", { steel: { thicknessMm: 1.2, insideRadiusMm: 1.2 } }, 154, 69, 299.81],
  ["a low k-factor", { steel: { kFactor: 0.33 } }, 154, 69, 293.94],
  ["a high k-factor", { steel: { kFactor: 0.5 } }, 154, 69, 297.36],
])("works out the blank for %s", (_, patch, depth, soffit, blank) => {
  const { size, profile } = worked(patch);
  expect([size.depth, size.soffit]).toEqual([depth, soffit]);
  expect(profile.blankWidth).toBeCloseTo(blank, 2);
});

describe("any opening", () => {
  it("folds back from its flat blank to the profile, all the way round", () => {
    for (const detail of MANY) {
      const { profile, size, opening } = detail;
      const { thicknessMm: t, insideRadiusMm: r, kFactor: k } = opening.steel;
      const half = profile.outline.length / 2;
      const seen = profile.outline.slice(0, half);
      const hidden = profile.outline.slice(half).reverse();
      const stations = [0, ...profile.bends.flatMap((b) => Array.from({ length: 7 }, (_, i) => b.u[0] + ((b.u[1] - b.u[0]) * i) / 6)), profile.blankWidth];
      expect(stations).toHaveLength(half);
      let off = 0;
      stations.forEach((u, i) => {
        const { at, into } = foldedAt(detail, u);
        off = Math.max(off, Math.hypot(at[0] - seen[i]![0], at[1] - seen[i]![1]), Math.hypot(at[0] + into[0] * t - hidden[i]![0], at[1] + into[1] * t - hidden[i]![1]));
      });
      expect(off).toBeLessThan(1e-9);
      // It ends where the push-side return should, so the section closes on the wall.
      const end = foldedAt(detail, profile.blankWidth).at;
      expect(end[0]).toBeCloseTo(opening.profile.faceMm, 9);
      expect(end[1]).toBeCloseTo(size.depth - opening.profile.returnMm, 9);
      // The same steel, flat and folded: each bend's neutral line keeps its length.
      for (const b of profile.bends) expect(b.u[1] - b.u[0]).toBeCloseTo((Math.PI / 2) * (r + k * t), 9);
    }
  });

  it("is a clean closed loop of one thickness", () => {
    for (const { profile, opening } of MANY.slice(0, 40)) {
      const loop = profile.outline;
      const { thicknessMm: t, insideRadiusMm: r } = opening.steel;
      const area = Math.abs(loop.reduce((sum, [x, y], i) => { const [a, b] = loop[(i + 1) % loop.length]!; return sum + x * b - a * y; }, 0)) / 2;
      const flats = profile.faces.reduce((sum, f) => sum + f.p[1] - f.p[0], 0);
      const corner = 3 * Math.sin(Math.PI / 12) * ((r + t) ** 2 - r ** 2); // six facets
      expect(area).toBeCloseTo(flats * t + 8 * corner, 6);
      const side = (a: Pt, b: Pt, c: Pt): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      let crossings = 0;
      for (let i = 0; i < loop.length; i++) for (let j = i + 2; j < loop.length; j++) {
        if (i === 0 && j === loop.length - 1) continue;
        const [a, b, c, d] = [loop[i]!, loop[i + 1]!, loop[j]!, loop[(j + 1) % loop.length]!];
        if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) crossings++;
      }
      expect(crossings).toBe(0);
    }
  });

  it("lands every hole in the flat on its folded place, and cuts nothing else", () => {
    let checked = 0;
    for (const detail of MANY) for (const id of ["HJ", "SJ"] as const) for (const prep of detail.members[id].preps) {
      const { hole, centreFromFloor: z } = prep;
      if (!hole) throw new Error(`${prep.id} has no hole`);
      const u: Pt = hole.kind === "rect" ? hole.u : [hole.u - hole.r, hole.u + hole.r];
      const s: Pt = hole.kind === "rect" ? hole.s : [hole.s - hole.r, hole.s + hole.r];
      const t = detail.opening.steel.thicknessMm;
      // Straight across the whole blank at the prep's middle: in the hole on the flat is in the cut when folded.
      for (let i = 0; i <= 400; i++) {
        const at = (detail.profile.blankWidth * i) / 400;
        if (Math.min(Math.abs(at - u[0]), Math.abs(at - u[1])) < 0.02) continue;
        const inHole = at > u[0] && at < u[1];
        for (const into of [0, t]) if (holds(prep, inOpening(detail, id, at, z, into), 1e-6) !== inHole) throw new Error(`${prep.id} at u ${at}, ${into} into the steel: flat ${inHole}`);
        checked++;
      }
      // And along the piece.
      const middle = (Math.max(u[0], detail.profile.faces[2]!.u[0]) + u[1]) / 2;
      const across = hole.kind === "rect" ? middle : hole.u;
      for (const [to, inside] of [[s[0] + 0.05, true], [s[1] - 0.05, true], [s[0] - 0.05, false], [s[1] + 0.05, false]] as const) {
        expect(holds(prep, inOpening(detail, id, across, to), 1e-6)).toBe(inside);
      }
    }
    expect(checked).toBeGreaterThan(100_000);
  });

  it("brings the ends of the three blanks together at both corners", () => {
    for (const detail of MANY) {
      const { faces } = detail.profile;
      const { rabbetHeight: H, frameWidth, halfRabbet: J } = detail.size;
      const flat = (id: MemberId, [X, Y]: Pt): Pt => [(id === "SJ") === (detail.h === 1) ? Y : detail.profile.blankWidth - Y, X];
      const ends = (id: MemberId, keep: (s: number) => boolean): ReadonlyMap<string, readonly number[]> => new Map(
        detail.members[id].blank.map((p) => flat(id, p)).filter(([u, s]) => keep(s) && faces.some((f) => f.u.some((edge) => Math.abs(edge - u) < 1e-9)))
          .map(([u, s]) => [u.toFixed(6), inOpening(detail, id, u, s)]),
      );
      const pairs = [[ends("HJ", (s) => s > H / 2), ends("HD", (s) => s < frameWidth / 2)], [ends("SJ", (s) => s > H / 2), ends("HD", (s) => s > frameWidth / 2)]] as const;
      for (const [jamb, head] of pairs) {
        expect(jamb.size).toBe(18);
        expect([...jamb.keys()].sort()).toEqual([...head.keys()].sort());
        let off = 0;
        for (const [key, at] of jamb) {
          off = Math.max(off, ...at.map((value, i) => Math.abs(value - head.get(key)![i]!)), Math.abs(at[2]! - H - (Math.abs(at[0]!) - J)));
        }
        expect(off).toBeLessThan(1e-9);
      }
    }
  });

  it("draws every blank with the side you see up, whatever the hand", () => {
    for (const detail of MANY.slice(0, 40)) for (const id of ["HJ", "SJ", "HD"] as const) {
      const member = detail.members[id];
      const blank = detail.profile.blankWidth;
      // From any prep-free member too: bend 1 is nearest the pull-side return.
      const line = (bend: number): number => member.bendLines.find((b) => b.bend === bend)!.from[1];
      const pullFirst = line(1) < line(8);
      const u = detail.profile.faces[2]!.u[0] + 5; // on the rabbet
      const place = (X: number, Y: number): readonly number[] => { const [x, y, z] = inOpening(detail, id, pullFirst ? Y : blank - Y, X); return [detail.h * x, y, z]; };
      const Y = pullFirst ? u : blank - u;
      const [o, a, b] = [place(500, Y), place(501, Y), place(500, Y + 1)];
      const [p, q] = [a.map((v, i) => v - o[i]!), b.map((v, i) => v - o[i]!)];
      const up = [p[1]! * q[2]! - p[2]! * q[1]!, p[2]! * q[0]! - p[0]! * q[2]!, p[0]! * q[1]! - p[1]! * q[0]!];
      // Out of the steel at the rabbet: into the opening.
      const open = id === "HD" ? [0, 0, -1] : [(id === "HJ" ? 1 : -1) * detail.h, 0, 0];
      up.forEach((value, i) => { expect(value).toBeCloseTo(open[i]!, 9); });
      expect(line(1)).toBeCloseTo(pullFirst ? detail.profile.bends[0]!.centreU : blank - detail.profile.bends[0]!.centreU, 9);
    }
  });

  it("keeps every hole and bend line inside its blank", () => {
    const inside = (loop: readonly Pt[], [x, y]: Pt): boolean => loop.reduce((odd, [x0, y0], i) => {
      const [x1, y1] = loop[(i + 1) % loop.length]!;
      return (y0 > y) !== (y1 > y) && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0 ? !odd : odd;
    }, false);
    for (const detail of MANY) for (const member of Object.values(detail.members)) {
      const area = member.blank.reduce((sum, [x, y], i) => { const [a, b] = member.blank[(i + 1) % member.blank.length]!; return sum + x * b - a * y; }, 0) / 2;
      expect(area).toBeGreaterThan(0); // counterclockwise
      for (const { hole } of member.preps) for (const point of hole?.kind === "rect" ? hole.drawn : hole ? [hole.drawn] : []) expect(inside(member.blank, point)).toBe(true);
      for (const { from, to } of member.bendLines) expect([inside(member.blank, [from[0] + 0.01, from[1]]), inside(member.blank, [to[0] - 0.01, to[1]]), inside(member.blank, [to[0] + 0.01, to[1]])]).toEqual([true, true, false]);
    }
  });

  it("keeps the frame's preps level with the leaf's", () => {
    for (const detail of MANY) {
      const all = new Map([...detail.members.HJ.preps, ...detail.members.SJ.preps, ...detail.leafPreps].map((prep) => [prep.id, prep]));
      const mated = [...all.values()].filter((prep) => prep.mate !== null);
      expect(mated).toHaveLength(6);
      for (const prep of mated) {
        const mate = all.get(prep.mate ?? "");
        expect(mate).toMatchObject({ mate: prep.id, centreFromFloor: prep.centreFromFloor, height: prep.height, fromPullFace: prep.fromPullFace });
        if (prep.on !== "LEAF") expect(prep.centreFromTop - mate!.centreFromTop).toBeCloseTo(detail.opening.gapMm, 9);
      }
      // The latch goes through the strike's first hole, and the plate behind it.
      const latch = hollowMetalLatch(detail.opening);
      for (const kind of ["strike", "strike_plate"]) {
        const hole = detail.fittings.find((f) => f.kind === kind)!.holes[0]!;
        const [y, z] = [hole.map((p) => p[0]), hole.map((p) => p[1])];
        expect(latch.y[0] > Math.min(...y) && latch.y[1] < Math.max(...y) && latch.z[0] > Math.min(...z) && latch.z[1] < Math.max(...z)).toBe(true);
      }
    }
  });

  it("rests every welded plate on the steel, or on a shim that rests on it", () => {
    for (const detail of MANY) {
      const { fittings, opening: { steel }, size: { halfRabbet: J } } = detail, back = J + steel.thicknessMm;
      const span = (points: readonly Pt[], i: 0 | 1): Pt => [Math.min(...points.map((p) => p[i])), Math.max(...points.map((p) => p[i]))];
      const near = ({ from, to }: { readonly from: number; readonly to: number }): Pt => [Math.min(Math.abs(from), Math.abs(to)), Math.max(Math.abs(from), Math.abs(to))];
      for (const plate of fittings.filter(({ kind }) => kind === "hinge_plate" || kind === "strike_plate")) {
        const [low, high] = span(plate.outline, 1);
        const under = fittings.filter((f) => f.kind === "shim" && f.on === plate.on && span(f.outline, 1)[0] >= low - 1e-9 && span(f.outline, 1)[1] <= high + 1e-9);
        expect(under).toHaveLength(2);
        for (const shim of under) {
          expect(near(shim)[0]).toBeCloseTo(back, 9);
          expect(near(shim)[1]).toBeCloseTo(near(plate)[0], 9);
          expect(span(shim.outline, 0)).toEqual(span(plate.outline, 0));
        }
        // One runs from the plate's bottom to the seat, the other from the seat to its top.
        const seat = detail.members[plate.on].preps.find(({ hole, centreFromFloor }) => hole?.kind === "rect" && centreFromFloor > low && centreFromFloor < high)?.hole;
        if (seat?.kind !== "rect") throw new Error(`${plate.id} has no seat`);
        const ends = under.flatMap((f) => span(f.outline, 1)).sort((a, b) => a - b);
        [low, seat.s[0], seat.s[1], high].forEach((z, i) => { expect(ends[i]).toBeCloseTo(z, 9); });
      }
      const closer = fittings.find(({ kind }) => kind === "closer_plate");
      if (closer) expect(closer.from).toBeCloseTo(detail.size.rabbetHeight - detail.opening.profile.stopMm + steel.thicknessMm, 9);
    }
  });

  it.each(["LHR", "RHR"] as const)("%s: puts the closer, the strike's holes and its lip where they are asked for", (hand) => {
    // A thin leaf's holes are off the middle of the plate, so a hole turned over shows.
    const detail = worked({ hand, leaf: { thicknessMm: 42 }, profile: { rabbetMm: 44 }, hinges: { seatMm: 36 } }), { fittings, pieces, size, opening } = detail;
    const find = (kind: string) => fittings.find((f) => f.kind === kind)!;
    const closer = find("closer_plate").outline.map(([x]) => x);
    expect((Math.min(...closer) + Math.max(...closer)) / 2 + size.halfRabbet).toBeCloseTo(opening.closer!.fromHingeMm, 9);
    expect(Math.min(...find("strike").outline.map(([y]) => y))).toBe(-12);
    const plate = find("strike_plate"), flat = pieces.find(({ mark }) => mark === plate.piece)!;
    const y = plate.outline.map((p) => p[0]), low = Math.min(...plate.outline.map((p) => p[1]));
    const middle = (list: readonly number[]) => (Math.min(...list) + Math.max(...list)) / 2;
    expect(Math.abs(middle(plate.holes[0]!.map((p) => p[0])) - middle(y))).toBeGreaterThan(0.4);
    // Seen from the opening with the floor to the left, the pull side is at the bottom of this plate on one hand and the top on the other.
    flat.holes.forEach((hole, i) => {
      const folded = hole.map(([along, up]): Pt => [detail.h === 1 ? Math.min(...y) + up : Math.max(...y) - up, low + along]);
      for (const axis of [0, 1] as const) for (const end of [Math.min, Math.max]) expect(end(...folded.map((p) => p[axis]))).toBeCloseTo(end(...plate.holes[i]!.map((p) => p[axis])), 9);
    });
  });

  it("puts nothing it welds in through the frame's own steel", () => {
    const inside = (loop: readonly Pt[], x: number, y: number): boolean => loop.reduce((odd, [x0, y0], i) => {
      const [x1, y1] = loop[(i + 1) % loop.length]!;
      return (y0 > y) !== (y1 > y) && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0 ? !odd : odd;
    }, false);
    for (const detail of MANY) for (const fitting of detail.fittings) {
      if (fitting.axis !== "z" || fitting.on === "HD") continue;
      // A clip lies against the steel, so its own corners are drawn in by a hair.
      const middle = [0, 1].map((k) => fitting.outline.reduce((sum, p) => sum + p[k]!, 0) / fitting.outline.length);
      const shy = fitting.outline.map(([x, y]): Pt => [x + 1e-6 * Math.sign(middle[0]! - x), y + 1e-6 * Math.sign(middle[1]! - y)]);
      const steel = detail.profile.outline.map(([q, y]): Pt => [(fitting.on === "HJ" ? -1 : 1) * (detail.size.halfRabbet + q), y]);
      const hits = shy.flatMap(([x, y], i) => {
        const [a, b] = shy[(i + 1) % shy.length]!;
        return Array.from({ length: 60 }, (_, j) => inside(steel, x + ((a - x) * j) / 60, y + ((b - y) * j) / 60)).filter(Boolean);
      });
      expect([fitting.id, hits.length]).toEqual([fitting.id, 0]);
      // Nor into the wall, which stops `engageMm` inside the face.
      const reach = Math.max(...fitting.outline.map(([x]) => Math.abs(x))) - detail.size.halfRabbet;
      expect(reach).toBeLessThan(detail.opening.profile.faceMm - detail.opening.profile.engageMm);
    }
  });

  it("swings as the formulas say, measured by turning the leaf", () => {
    for (const detail of MANY.slice(0, 40)) {
      const { mechanism: m, opening, size } = detail;
      const turn = ([x, y]: Pt, degrees: number): Pt => {
        const a = (-degrees * Math.PI) / 180;
        const [dx, dy] = [x - m.pin.x, y - m.pin.y];
        return [m.pin.x + dx * Math.cos(a) - dy * Math.sin(a), m.pin.y + dx * Math.sin(a) + dy * Math.cos(a)];
      };
      const [near, far] = [m.leafPlan[1]!, m.leafPlan[2]!];
      const edge = Array.from({ length: 41 }, (_, i): Pt => [near[0] + ((far[0] - near[0]) * i) / 40, near[1] + ((far[1] - near[1]) * i) / 40]);
      let least = Infinity;
      for (let degrees = 0; degrees <= 8; degrees += 0.01) for (const point of edge) {
        const [x, y] = turn(point, degrees);
        if (y >= 0) least = Math.min(least, size.halfRabbet - x);
      }
      expect(least).toBeGreaterThanOrEqual(m.leastGap - 1e-9);
      expect(least - m.leastGap).toBeLessThan(0.02);
      const open = m.leafPlan.map((point) => turn(point, 90));
      expect(size.halfRabbet - opening.profile.stopMm - Math.max(...open.map(([x]) => x))).toBeCloseTo(m.clearAt90, 9);
      // As it closes, the latch's slope first meets the front corner of the strike's lip.
      const latch = hollowMetalLatch(opening);
      const [x, y] = turn([size.halfRabbet, -12], -m.firstTouchDeg);
      const tip = opening.leaf.widthMm / 2 + latch.out;
      expect(x).toBeCloseTo(tip - latch.slope * (y - latch.slopeFromY), 9);
    }
  });
});

describe("changing one input", () => {
  const base = worked();
  it("moves nothing that meets the leaf when the wall changes", () => {
    for (const thicknessMm of [100, 120, 190, 300]) {
      const next = worked({ wall: { thicknessMm }, closer: null });
      const holes = (d: HollowMetalDetail) => [d.members.HJ, d.members.SJ].flatMap((m) => m.preps.map(({ cut, hole }) => ({ cut, u: hole?.u, s: hole?.s })));
      expect(holes(next)).toEqual(holes(base));
      expect([next.leafPreps, next.mechanism]).toEqual([base.leafPreps, base.mechanism]);
      expect(next.size.throat).toBe(thicknessMm + 4);
      expect(next.profile.blankWidth - base.profile.blankWidth).toBeCloseTo(thicknessMm - 124, 9);
    }
  });

  it("makes left and right hands mirror images", () => {
    const { opening: _, ...left } = worked({ hand: "LHR" });
    const { opening: _same, ...sameFrame } = worked({ hand: "RH" });
    expect(sameFrame).toEqual(left);
    const right = worked({ hand: "RHR" });
    const { opening: _other, ...lh } = worked({ hand: "LH" });
    const { opening: _right, ...rhr } = right;
    expect(lh).toEqual(rhr);
    expect([left.h, right.h, left.mechanism.turnSign, right.mechanism.turnSign]).toEqual([1, -1, -1, 1]);
    // Folded numbers are canonical, so they match. The blanks turn over.
    expect([right.fittings, right.leafPreps, right.profile]).toEqual([left.fittings, left.leafPreps, left.profile]);
    const W = left.profile.blankWidth;
    const key = (points: readonly Pt[], over: boolean): readonly string[] => points.map(([x, y]) => `${x.toFixed(6)},${Math.abs(over ? W - y : y).toFixed(6)}`).sort();
    for (const id of ["HJ", "SJ", "HD"] as const) {
      const [l, r] = [left.members[id], right.members[id]];
      expect(key(r.blank, true)).toEqual(key(l.blank, false));
      r.preps.forEach((prep, i) => {
        const [a, b] = [prep.hole, l.preps[i]!.hole];
        if (a?.kind === "rect" && b?.kind === "rect") expect(key(a.drawn, true)).toEqual(key(b.drawn, false));
        else if (a?.kind === "circle" && b?.kind === "circle") expect(key([a.drawn], true)).toEqual(key([b.drawn], false));
        else throw new Error("the hole changed kind");
        expect(prep.cut).toEqual(l.preps[i]!.cut);
      });
    }
  });

  it("sorts the hinges, so number 1 is always the lowest", () => {
    expect(worked({ hinges: { centresMm: [1900, 250, 1075] } }).members).toEqual(base.members);
  });

  it("gives other walls the same places with their own anchor names", () => {
    const block = worked({ wall: { kind: "masonry" } });
    expect(block.pieces.map((p) => p.name)).toContain("Masonry anchor");
    expect(block.fittings).toEqual(base.fittings);
    expect(worked({ wall: { kind: "existing" } }).notes.join()).toMatch(/holes they need are not worked out yet/);
  });
});

describe("a leaf of another size", () => {
  const forLeaf = (width: number, height: number) => {
    const result = hollowMetalDetail(hollowMetalForLeaf(DEFAULT, width, height));
    if (!result.ok) throw new Error(result.problems.join(" "));
    return result.detail;
  };
  it("is the same opening at the size it had", () => {
    expect(hollowMetalForLeaf(DEFAULT, DEFAULT.leaf.widthMm, DEFAULT.leaf.heightMm)).toEqual(DEFAULT);
    expect(hollowMetalForLeaf(DEFAULT, 1000, DEFAULT.leaf.heightMm)).toEqual({ ...DEFAULT, leaf: { ...DEFAULT.leaf, widthMm: 1000 } });
  });
  it.each([
    // The top hinge stays 234 below the leaf's top: 2134 - 1900. One hinge for each 762 up the leaf, rounded up.
    [1220, 2438, [250, 901, 1553, 2204], [250, 1250, 2204]], [760, 1981, [250, 999, 1747], [250, 1250, 1747]], [600, 1500, [250, 1266], [250, 1266]],
  ])("%d x %d", (width, height, hinges, silencers) => {
    const { opening, size } = forLeaf(width, height);
    expect([opening.hinges.centresMm, opening.silencersMm]).toEqual([hinges, silencers]);
    // 38 of hole each side of the leaf, and 48 over it, as at the usual size.
    expect([size.holeWidth, size.holeHeight]).toEqual([width + 76, height + 48]);
    expect(opening.lock).toEqual(DEFAULT.lock);
  });
  it("leaves a height nobody can make for the checks to refuse", () => {
    for (const height of [0, -1, Number.NaN, Infinity, 20_000]) expect(hollowMetalDetail(hollowMetalForLeaf(DEFAULT, 915, height)).ok).toBe(false);
  });
});

describe("what it refuses, and the words for it", () => {
  it.each<[string, Loose, string | RegExp]>([
    ["a wall too thick for the frame", { jamb: { by: "depth", depthMm: 150 }, wall: { thicknessMm: 130 } }, "The throat is 124 mm, and a 130 mm wall needs 134 mm (2 mm clear each side). Make the frame 10 mm deeper or the wall 10 mm thinner."],
    ["a frame with no throat", { jamb: { by: "depth", depthMm: 20 } }, "The frame is 20 mm deep, and its two returns take 26 mm, so there is no throat. Make it at least 154 mm deep."],
    ["a stop with no flat", { profile: { stopMm: 4 } }, "Face S1 has no flat steel left between its bends. Make it wider, or use thinner steel or a tighter bend."],
    ["silencers on a bend", { profile: { stopMm: 10 } }, "SJ-silencer-1, SJ-silencer-2 and SJ-silencer-3 land on bend 3. The hole is 6 mm across and the stop has only 5.2 mm of flat. Make the stop at least 0.8 mm deeper."],
    ["a hinge seat on a bend", { hinges: { seatMm: 45 }, profile: { rabbetMm: 46 } }, /^HJ-hinge-1, HJ-hinge-2 and HJ-hinge-3 land on bend 3\. Make the hinge seat at least 0\.6 mm narrower/],
    ["a leaf that binds", { gapMm: 1, leaf: { lockBevel: 0 } }, /^The leaf hits the strike jamb as it opens\. It needs 0\.\d mm more gap, or a bevelled edge\.$/],
    ["a pin the knuckle won't fit on", { hinges: { pinProudMm: 5 } }, "The hinge pin is 5 mm proud, and a 6.5 mm knuckle needs at least 6.5 mm."],
    ["hinge leaves sharing the same space", { hinges: { leafMm: 7 } }, /The two hinge leaves overlap/],
    ["a bevel deeper than the lock seat", { leaf: { lockBevel: 0.25 } }, /The bevel leaves no thickness for the lock faceplate/],
    ["stops that cross without a closer", { profile: { stopMm: 500 }, closer: null, silencersMm: [] }, /The two stops meet/],
    ["a hinge off the top", { hinges: { centresMm: [250, 1075, 2100] } }, "Hinge 3 runs past the top of the leaf."],
    ["a hinge off the bottom", { hinges: { centresMm: [50, 1075, 1900] } }, "Hinge 1 runs past the bottom of the leaf."],
    ["hinges on top of each other", { hinges: { centresMm: [250, 340, 1900] } }, "Hinges 1 and 2 overlap."],
    ["hinge plates on top of each other", { hinges: { centresMm: [250, 450, 1900] } }, "The plates behind hinges 1 and 2 overlap. Set the hinges at least 230 mm apart."],
    ["a closer on a narrow soffit", { wall: { thicknessMm: 101.4 } }, "The closer plate is 56 mm wide, and the soffit has only 40 mm of flat. Make the frame deeper or leave the closer out."],
    ["nowhere for an anchor", { hinges: { centresMm: [190, 440, 690, 940, 1190, 1440, 1690, 1940] } }, /^No room for anchor \d on the hinge jamb clear of the plates\.$/],
    ["a leaf thicker than the rabbet", { profile: { rabbetMm: 44 } }, "The leaf is 45 mm thick, and the rabbet is 44 mm deep. Make the rabbet at least 1 mm deeper."],
    ["a gap the latch can't cross", { gapMm: 11 }, "The latch comes out 10 mm, and the gap is 11 mm, so it never reaches the strike."],
    ["a silencer off the top", { silencersMm: [250, 2140] }, "Silencer 2 runs off the end of the strike jamb."],
    ["a lock off the top", { lock: { leverMm: 2000 } }, "The lock runs past the top of the leaf."],
    ["no room behind the face", { profile: { engageMm: 45 } }, /^The wall runs 45 mm into a 50 mm face/],
    ["a size that isn't one", { gapMm: Number.NaN }, "The gap round the leaf has to be a number."],
    ["a hand that isn't one", { hand: "left" as "LH" }, 'The hand is "left". Use LH, RH, LHR or RHR.'],
    ["a word it doesn't know", { frameColor: "red" } as Loose, 'The opening has no input called "frameColor". Take it out.'],
    ["a hinge lower than the floor", { hinges: { centresMm: [250, -5] } }, "The hinge's height, number 2, is -5 mm. Make it more than zero."],
    ["no hinges", { hinges: { centresMm: [] } }, "There has to be at least 1 hinge."],
    ["steel nobody folds", { steel: { thicknessMm: 9 } }, "The steel's thickness is 9 mm, and it can't be more than 6 mm. Make it smaller."],
    ["no mark", { mark: "" }, "The mark is empty. Give one, such as HM-1."],
  ])("%s", (_, patch, words) => {
    const problems = refused(patch);
    if (typeof words === "string") expect(problems).toContain(words);
    else expect(problems.filter((p) => words.test(p))).not.toHaveLength(0);
  });

  it("says it in the units it is asked for, and the advice still works", () => {
    const tight = { ...DEFAULT, jamb: { by: "depth", depthMm: 150 }, wall: { kind: "steel_stud", thicknessMm: 130 } } as const;
    const inches = hollowMetalDetail(tight, "imperial");
    if (inches.ok) throw new Error("A 130 mm wall should not fit.");
    expect(inches.problems.join()).not.toMatch(/ mm/);
    const deeper = Number(/frame ([\d.]+)" deeper/.exec(inches.problems.join())?.[1]);
    expect(deeper).toBeCloseTo(10 / 25.4, 2);
    expect(hollowMetalDetail({ ...tight, jamb: { by: "depth", depthMm: 150 + deeper * 25.4 } }, "imperial").ok).toBe(true);
    const thick = hollowMetalDetail({ ...DEFAULT, steel: { ...DEFAULT.steel, thicknessMm: 25.4 } }, "imperial");
    expect(thick.ok ? [] : thick.problems).toEqual([expect.stringMatching(/^The steel's thickness is 1", and it can't be more than 0\.\d+"\. Make it smaller\.$/)]);
    expect(hollowMetalDetail(DEFAULT, "imperial")).toEqual({ ok: true, detail: expect.objectContaining({ size: worked({}).size }) });
  });

  it("lists every problem it finds, not only the first", () => {
    expect(refused({ jamb: { by: "depth", depthMm: 150 }, wall: { thicknessMm: 130 }, hinges: { pinProudMm: 5, centresMm: [250, 1075, 2100] } })).toHaveLength(3);
    expect(refused({ gapMm: -1, leaf: { widthMm: 0 } })).toEqual(["The leaf's width is 0 mm, and it can't be less than 300 mm. Make it bigger.", "The gap round the leaf is -1 mm. Make it more than zero."]);
  });

  it("gives advice that works", () => {
    // The size it asks for, and no less.
    const need = Number(/needs ([\d.]+) mm more gap/.exec(refused({ gapMm: 1, leaf: { lockBevel: 0 } }).join())?.[1]);
    expect(refused({ gapMm: 1 + need, leaf: { lockBevel: 0 } }).join()).not.toMatch(/hits the strike/);
    expect(refused({ gapMm: 1 + need - 0.1, leaf: { lockBevel: 0 } }).join()).toMatch(/hits the strike/);
    expect(refused({ gapMm: 1 })).toEqual([]);
    expect(refused({ profile: { stopMm: 10.8 } })).toEqual([]);
    expect(refused({ jamb: { by: "depth", depthMm: 160 }, wall: { thicknessMm: 130 } })).toEqual([]);
  });

  it("warns without refusing", () => {
    expect(worked({ profile: { stopMm: 15 } }).notes[0]).toBe("SJ-silencer-1, SJ-silencer-2 and SJ-silencer-3 are 2.1 mm from bend 3. Holes that close can stretch when the steel is folded.");
    expect(worked({ steel: { thicknessMm: 1.2, insideRadiusMm: 1.2 } }).notes).toContain("The hinge leaf is 3.2 mm and the seat is 2.4 mm deep, so it stands 0.8 mm proud.");
    expect(worked({ profile: { returnMm: 9 }, closer: null }).notes).toContain("The return is short for some press brakes. Check it with the shop.");
    expect(worked({ jamb: { by: "throat", throatMm: 150 } }).notes[0]).toBe("The throat is 150 mm on a 124 mm wall, which leaves 13 mm each side.");
  });

  it("never throws, whatever it is given", () => {
    for (const junk of [undefined, null, 3, "door", [], {}, { schema: 2 }, { ...DEFAULT, hinges: null }]) {
      const result = hollowMetalDetail(junk);
      expect(result.ok ? [] : result.problems).not.toHaveLength(0);
    }
    // Wild sizes that still pass the schema: words or a whole answer, never a crash or a NaN.
    const roll = dice(7);
    for (let i = 0; i < 2000; i++) {
      const result = hollowMetalDetail(change({
        leaf: { widthMm: roll(300, 5000), heightMm: roll(300, 5000), thicknessMm: roll(35, 65), undercutMm: roll(0, 200), lockBevel: roll(0, 0.25) }, gapMm: roll(0.01, 40),
        jamb: roll(0, 1) > 0.5 ? { by: "wall" } : { by: "depth", depthMm: roll(1, 400) }, wall: { thicknessMm: roll(1, 500) },
        steel: { thicknessMm: roll(0.1, 6), insideRadiusMm: roll(0.1, 20), kFactor: roll(0.01, 0.5) },
        profile: { returnMm: roll(1, 60), faceMm: roll(1, 150), rabbetMm: roll(1, 100), stopMm: roll(1, 60), rabbet2Mm: roll(1, 100), wallGapMm: roll(0, 20), engageMm: roll(0, 100) },
        hinges: { centresMm: [roll(1, 5000), roll(1, 5000)], heightMm: roll(1, 400), seatMm: roll(1, 80), leafMm: roll(1, 10), pinProudMm: roll(1, 60) },
        lock: { leverMm: roll(1, 5000), backsetMm: roll(1, 400), boltUpMm: roll(1, 400) }, silencersMm: [roll(1, 5000)], closer: { fromHingeMm: roll(1, 5000), fromPullFaceMm: roll(1, 500) },
      }));
      if (result.ok) expect(JSON.stringify(result.detail)).not.toContain("null,null");
      else for (const words of result.problems) expect(words).not.toMatch(/NaN|undefined|Infinity| -\d/);
    }
  });

  it("keeps its default a valid opening, unchanged by a trip through JSON", () => {
    expect(hollowMetalOpeningSchema.parse(JSON.parse(JSON.stringify(DEFAULT)))).toEqual(DEFAULT);
  });
});
