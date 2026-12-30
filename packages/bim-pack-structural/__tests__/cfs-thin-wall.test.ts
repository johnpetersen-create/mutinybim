/**
 * @jest-environment node
 *
 * Properties of any section bent from one sheet, against closed forms worked
 * by hand here and two outside programs. Their answers are in
 * docs/review/cfs-verification/section-shapes.json, so this test needs neither.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CFS_SECTION_CALC, cfsGenericSections, cfsGross, cfsSectionProperties, cfsSectionSchema, cfsSectionSheet, parseCfsDesignation, type CfsSectionInput, type CfsSectionResult } from "@permitzip/bim-pack-structural";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { backToBack } from "../src/cfs/cfs-built-up";

type Eight = Record<"area" | "ix" | "iy" | "ixy" | "xo" | "yo" | "j" | "cw", number>;
const FILE = JSON.parse(readFileSync(join(__dirname, "../../../docs/review/cfs-verification/section-shapes.json"), "utf8")) as { cases: Record<string, { input: CfsSectionInput; solid: Eight; lines: Eight | null }> };

const S = { thicknessIn: 0.06, radiusIn: 0, source: "synthetic" };
const T = S.thicknessIn;
function work(input: CfsSectionInput, corners?: "bends" | "square"): CfsSectionResult {
  const r = cfsSectionProperties(cfsSectionSchema.parse(input), corners);
  if ("refused" in r) throw new Error(r.refused);
  return r;
}
const refused = (input: CfsSectionInput) => { const r = cfsSectionProperties(cfsSectionSchema.parse(input)); return "refused" in r ? r.refused : "worked out"; };
const eight = (r: CfsSectionResult): Eight => ({ area: r.properties.areaIn2, ix: r.properties.ixIn4, iy: r.properties.iyIn4, ixy: r.properties.ixyIn4, xo: r.properties.shearCenterIn.x, yo: r.properties.shearCenterIn.y, j: r.properties.jIn4, cw: r.properties.cwIn6 ?? NaN });
const near = (a: number, b: number, share: number, floor = 1e-6) => Math.abs(a - b) <= Math.max(share * Math.abs(b), floor);

describe("against two outside programs", () => {
  const cases = Object.entries(FILE.cases);
  it("covers every shape", () => { expect(cases).toHaveLength(10); });

  it.each(cases.filter(([, c]) => c.lines))("%s: CUTWP, the same lines at mid-thickness, within 0.1%", (name, c) => {
    const mine = eight(work(c.input));
    for (const key of Object.keys(mine) as (keyof Eight)[]) {
      // Two flats meeting in a small bend: hardly any warping, so an absolute limit.
      if (name === "angle, unequal legs" && key === "cw") { expect(Math.abs(mine.cw - c.lines!.cw)).toBeLessThan(1e-7); continue; }
      expect([key, mine[key], c.lines![key], near(mine[key], c.lines![key], 1e-3)]).toEqual([key, mine[key], c.lines![key], true]);
    }
  });

  // The solid has a real thickness, so a stocky shape's J and Cw differ by a little more.
  it.each(cases)("%s: sectionproperties, the steel itself, within 0.2%, J 1.1%, Cw 1.6%", (name, c) => {
    const mine = eight(work(c.input));
    for (const key of Object.keys(mine) as (keyof Eight)[]) {
      // Only its own thickness warps an angle, and a line has none: under 1e-3 in6 either way.
      if (name === "angle, unequal legs" && key === "cw") { expect(c.solid.cw).toBeLessThan(1e-3); continue; }
      const [share, floor] = key === "j" ? [0.011, 1e-9] : key === "cw" ? [0.016, 1e-9] : key === "xo" || key === "yo" ? [0.002, 2e-4] : [0.002, 1e-6];
      expect([key, mine[key], c.solid[key], near(mine[key], c.solid[key], share, floor)]).toEqual([key, mine[key], c.solid[key], true]);
    }
  });
});

describe("against closed forms, square corners", () => {
  it("a plain channel", () => {
    // Line sizes: web 6, flanges 2.
    const [h, b] = [6, 2];
    const p = work({ kind: "c", webIn: h + T, flangeIn: b + T / 2, ...S }, "square").properties;
    const ix = T * h ** 3 / 12 + 2 * b * T * (h / 2) ** 2 + 2 * (b * T ** 3) / 12;
    const e = 3 * b * b / (h + 6 * b);
    const x = b * b / (h + 2 * b);
    expect(p.areaIn2).toBeCloseTo(T * (h + 2 * b), 12);
    expect(p.ixIn4).toBeCloseTo(ix, 10);
    expect(p.shearCenterIn.x).toBeCloseTo(-(e + x), 10);
    expect(p.shearCenterIn.y).toBe(0);
    expect(p.cwIn6).toBeCloseTo((T * b ** 3 * h * h * (3 * b + 2 * h)) / (12 * (6 * b + h)), 10);
    expect(p.jIn4).toBeCloseTo((h + 2 * b) * T ** 3 / 3, 14);
  });
  it("a plain Z, whose shear center is its centroid", () => {
    const [h, b] = [6, 2];
    const r = work({ kind: "z", webIn: h + T, flangeIn: b + T / 2, ...S }, "square");
    expect(r.symmetry).toBe("point");
    expect(r.properties.shearCenterIn).toEqual({ x: 0, y: 0 });
    expect(r.properties.ixyIn4).toBeCloseTo(-T * b * b * h / 2, 10);
    expect(r.properties.cwIn6).toBeCloseTo((T * b ** 3 * h * h * (b + 2 * h)) / (12 * (2 * b + h)), 10);
  });
  it("an equal angle: shear center at the corner, no warping, one axis at 45 degrees", () => {
    const a = 3;
    const r = work({ kind: "angle", legsIn: [a + T / 2, a + T / 2], ...S }, "square");
    expect(r.symmetry).toBe("one");
    expect(Math.abs(r.properties.axisDeg)).toBeCloseTo(45, 9);
    expect(r.properties.shearCenterIn.x).toBeCloseTo(-a / 4, 10);
    expect(r.properties.shearCenterIn.y).toBeCloseTo(-a / 4, 10);
    expect(r.properties.cwIn6).toBeCloseTo(0, 12);
  });
  it("a flat strip, whichever way it lies", () => {
    for (const turn of [0, 30, 90]) {
      const q = (turn * Math.PI) / 180;
      const p = work({ kind: "path", points: [{ x: 0, y: 0 }, { x: 4 * Math.cos(q), y: 4 * Math.sin(q) }], ...S }, "square").properties;
      expect([p.i1In4, p.i2In4]).toEqual([expect.closeTo(T * 64 / 12, 10), expect.closeTo(4 * T ** 3 / 12, 12)]);
      expect([p.cwIn6, p.shearCenterIn]).toEqual([0, { x: 0, y: 0 }]);
      expect(p.axisDeg).toBeCloseTo(turn === 0 ? 90 : turn - 90, 6);
    }
  });
  it("a square tube: J is 4A^2 over the walk around, and no warping", () => {
    const p = work({ kind: "path", closed: true, points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }], ...S }, "square").properties;
    expect(p.jIn4).toBeCloseTo((4 * 16 ** 2) / (16 / T) + (16 * T ** 3) / 3, 10);
    expect(p.cwIn6).toBeCloseTo(0, 12);
  });
});

describe("beside the section properties the checks use", () => {
  it("gives the same area, inertia, J, Cw and shear center for every section in the trade list", () => {
    const rows = cfsGenericSections();
    expect(rows.length).toBeGreaterThan(50);
    for (const { shape, gross } of rows) {
      const input = { kind: "designation", designation: shape.designation } as const;
      const bends = work(input).properties;
      const square = work(input, "square").properties;
      const share = (a: number, b: number) => Math.abs(a / b - 1);
      expect(share(bends.areaIn2, gross.areaIn2)).toBeLessThan(2e-4);
      expect(share(bends.ixIn4, gross.ixIn4)).toBeLessThan(2e-4);
      expect(share(bends.iyIn4, gross.iyIn4)).toBeLessThan(0.011);
      expect(share(bends.jIn4, gross.jIn4)).toBeLessThan(2e-4);
      expect(share(square.cwIn6!, gross.cwIn6)).toBeLessThan(1e-9);
      // Square corners never give less warping than the true bends.
      const over = gross.cwIn6 / bends.cwIn6! - 1;
      expect(over).toBeGreaterThan(0);
      expect(over).toBeLessThan(0.14);
    }
  });
  // The ledger's CFS-SEC-05. Behind a web the shear center is m from mid-thickness, so the faces that touch are m less half a thickness away.
  it("gives a pair back to back the built-up column check's own properties", () => {
    const of = { kind: "designation", designation: "600S162-54" } as const;
    const pair = work({ kind: "pair", of, arrangement: "back_to_back" }, "square").properties;
    const parsed = parseCfsDesignation("600S162-54");
    if (!parsed.ok) throw new Error(parsed.reason);
    const theirs = backToBack(parsed.shape);
    const g = cfsGross(parsed.shape);
    expect(theirs.cwIn6).toBeCloseTo(2 * (g.cwIn6 + g.ixIn4 * (g.mIn - parsed.shape.thicknessIn / 2) ** 2), 12);
    // The rest is the member checks' own Ix, which has round corners.
    expect(Math.abs(theirs.cwIn6 / pair.cwIn6! - 1)).toBeLessThan(0.02);
    for (const k of ["jIn4", "areaIn2", "ixIn4", "iyIn4", "roIn"] as const) expect(Math.abs(work({ kind: "pair", of, arrangement: "back_to_back" }).properties[k] / theirs[k] - 1)).toBeLessThan(0.005);
    const single = work(of, "square").properties;
    expect(pair.cwIn6!).toBeGreaterThan(2 * single.cwIn6!);
    expect(pair.jIn4).toBeCloseTo(2 * single.jIn4, 12);
  });
});

describe("whichever way the section is given", () => {
  const L = { x: 0, y: 0 };
  const path = [{ x: 2, y: 0.7 }, { x: 2, y: 0 }, L, { x: 0, y: 6 }, { x: 3, y: 6 }];
  it("doesn't change with a turn, a shift, a flip or the order of the points", () => {
    const base = work({ kind: "path", points: path, ...S, radiusIn: 0.1 }).properties;
    const q = 0.7;
    const moved = path.map((p) => ({ x: 3 + p.x * Math.cos(q) - p.y * Math.sin(q), y: -2 + p.x * Math.sin(q) + p.y * Math.cos(q) }));
    for (const points of [moved, [...path].reverse(), path.map((p) => ({ x: -p.x, y: p.y }))]) {
      const p = work({ kind: "path", points, ...S, radiusIn: 0.1 }).properties;
      for (const k of ["areaIn2", "i1In4", "i2In4", "jIn4", "cwIn6", "roIn"] as const) expect(p[k]! / base[k]!).toBeCloseTo(1, 9);
    }
  });
  it.each<[string, CfsSectionInput]>([
    ["square inside bends", { kind: "c", webIn: 6, flangeIn: 2, lipIn: 0.5, ...S }],
    ["a folded path with 24 corners", { kind: "path", points: Array.from({ length: 24 }, (_, x) => ({ x, y: (x % 2) * 3 })), ...S, radiusIn: 0.1 }],
  ])("the kernel can draw a beam with %s", (_, input) => {
    const m = twoLevels("section-outlines");
    const r = work(input);
    const sectionOutline = r.outline!.map(p => ({ x: p.x * 25.4, y: p.y * 25.4 }));
    m.ok({ type: "create_element", elementId: "beam", levelId: "L1", kind: "beam", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, sectionOutline });
    expect(m.head.elements.beam).toMatchObject({ kind: "beam", sectionOutline: expect.any(Array) });
  });

  it("draws an outline with the area the numbers give, inside the stated box", () => {
    for (const input of [{ kind: "z", webIn: 8, flangeIn: 2.5, lipIn: 0.9, lipAngleDeg: 50, ...S, radiusIn: 0.1 }, { kind: "hat", depthIn: 1.5, topIn: 2, brimIn: 0.75, webAngleDeg: 70, ...S, radiusIn: 0.1 }, { kind: "designation", designation: "600S162-54" }] as const) {
      const r = work(input);
      const o = r.outline!;
      const area = Math.abs(o.reduce((v, p, i) => { const n = o[(i + 1) % o.length]!; return v + p.x * n.y - n.x * p.y; }, 0)) / 2;
      expect(area / r.properties.areaIn2).toBeCloseTo(1, 2);
      expect([Math.min(...o.map((p) => p.x)), Math.min(...o.map((p) => p.y))]).toEqual([0, 0]);
      expect(Math.max(...o.map((p) => p.y))).toBeCloseTo(input.kind === "hat" ? 1.5 : input.kind === "z" ? 8 : 6, 9);
      expect(o.length).toBeLessThanOrEqual(64);
    }
  });
});

describe("what it refuses", () => {
  const p = (points: readonly (readonly [number, number])[], more = {}) => ({ kind: "path" as const, points: points.map(([x, y]) => ({ x, y })), ...S, ...more });
  it.each<[string, CfsSectionInput, RegExp]>([
    ["a flange its bends don't fit in", { kind: "c", webIn: 6, flangeIn: 0.3, lipIn: 0.2, ...S, radiusIn: 0.2 }, /no width left/],
    ["lips that meet", { kind: "c", webIn: 2, flangeIn: 2, lipIn: 1.2, ...S }, /runs into itself/],
    ["a path that crosses itself", p([[0, 0], [4, 0], [4, 4], [2, 4], [2, -3]]), /runs into itself/],
    ["a fold back on itself", p([[0, 0], [4, 0], [0.1, 0.2]]), /back on itself/],
    ["two corners in one place", p([[0, 0], [0, 0], [3, 0]]), /same place/],
    ["a closed path of two points", p([[0, 0], [3, 0]], { closed: true }), /three corners/],
    ["a bar, not a sheet", { kind: "angle", legsIn: [1, 1], ...S, thicknessIn: 0.25 }, /too stocky/],
    ["furring, whose name leaves out its brims", { kind: "designation", designation: "150F125-33" }, /State it as a hat/],
    ["a name that isn't one", { kind: "designation", designation: "nothing" }, /./],
    ["a pair of straps", { kind: "pair", arrangement: "back_to_back", of: { kind: "designation", designation: "600L200-54" } }, /./],
    ["a pair with one flange wider", { kind: "pair", arrangement: "toe_to_toe", of: { kind: "c", webIn: 6, flangeIn: 2, topFlangeIn: 1.5, ...S } }, /equal flanges/],
  ])("%s", (_name, input, why) => { expect(refused(input)).toMatch(why); expect(refused(input)).not.toBe("worked out"); });

  it.each<[string, unknown]>([
    ["no source", { kind: "strip", widthIn: 4, thicknessIn: 0.06, radiusIn: 0 }],
    ["not a number", { kind: "strip", widthIn: Number.NaN, ...S }],
    ["a size below nothing", { kind: "z", webIn: -6, flangeIn: 2, ...S }],
    ["a size past any sheet", { kind: "z", webIn: 600, flangeIn: 2, ...S }],
    ["a lip turned past square", { kind: "z", webIn: 8, flangeIn: 2, lipIn: 1, lipAngleDeg: 120, ...S }],
    ["an unknown field", { kind: "strip", widthIn: 4, ...S, fyKsi: 50 }],
    ["a pair of Zs", { kind: "pair", arrangement: "back_to_back", of: { kind: "z", webIn: 8, flangeIn: 2, ...S } }],
  ])("the schema: %s", (_name, input) => { expect(cfsSectionSchema.safeParse(input).success).toBe(false); });
});

describe("what it says", () => {
  it("offers no warping constant or tube torsion for two sections toe to toe", () => {
    const of = { kind: "designation", designation: "600S162-54" } as const;
    const box = work({ kind: "pair", of, arrangement: "toe_to_toe" });
    expect(box.properties.cwIn6).toBeNull();
    expect(box.properties.jIn4).toBeCloseTo(2 * work(of).properties.jIn4, 12);
    expect(box.notes.join(" ")).toMatch(/don't make a tube/);
  });
  it("says no strength check takes a Z, a hat or an angle", () => {
    for (const input of [{ kind: "z", webIn: 8, flangeIn: 2.5, ...S }, { kind: "hat", depthIn: 1.5, topIn: 2, brimIn: 0.75, ...S }, { kind: "angle", legsIn: [2, 2], ...S }] satisfies CfsSectionInput[]) expect(work(input).checks).toMatch(/^None/);
    expect(work({ kind: "designation", designation: "600S162-54" }).checks).toMatch(/struct.cfs_member/);
  });
  it("prints the same numbers as a calculation and on a sheet", () => {
    const sample = { kind: "z", webIn: 8, flangeIn: 2.5, lipIn: 0.9, lipAngleDeg: 50, thicknessIn: 0.0713, radiusIn: 0.107, source: "synthetic" };
    const out = CFS_SECTION_CALC.execute(sample as never, {} as never);
    if (!out.ok) throw new Error(out.reason);
    expect(out.output.values.find((v) => v.key === "cw")?.value).toBeCloseTo((out.output.detail as CfsSectionResult).properties.cwIn6!, 3);
    const sheet = cfsSectionSheet({} as never, { options: sample } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.sections?.[0]?.rows.find((x) => x[0] === "Cw")?.[1]).toBe("18.45");
    expect(cfsSectionSheet({} as never, { options: { kind: "z" } } as never)).toEqual({ refused: expect.stringMatching(/need: /) });
  });
});
