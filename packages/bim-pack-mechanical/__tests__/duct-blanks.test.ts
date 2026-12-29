// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Rectangular duct laid flat: the blank's area is the duct's own surface plus
 * the sheet added for seams and connectors, every bend is where a corner is,
 * and whatever has no blank is named with why. Synthetic duct and shop sizes.
 */
import { asElementId, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import { flatPatternAreaMm2, flatPatternDxf } from "@permitzip/bim-kernel/formats";
import { ductBlanks, DUCT_CUT_LIST_TYPE, DUCT_BLANKS_EXPORT_TARGET, jointLengths, type DuctCutListSpec } from "../src";
import { DUCT_BLANKS_READ } from "../src/fabrication/duct-blanks";
import { sideBlank, straightBlank, transitionSides } from "../src/fabrication/unfold";

const IN = 25.4;
const FT = 304.8;
const rect = (w: number, h: number): RunSize => ({ shape: "rect", width: w * IN, height: h * IN });
const shop: Omit<DuctCutListSpec, "elements"> = {
  marks: "A",
  sheet: { gauge: "24 ga", thicknessMm: 0.7, densityKgM3: 7850 },
  jointLengthMm: 56 * IN,
  seam: { name: "Lock", pocketMm: 1 * IN, flangeMm: 0.25 * IN },
  connector: { name: "Flange", allowanceMm: 1.5 * IN, cornerNotchMm: 0.5 * IN },
};

function build(...commands: readonly Command[]): ModelState {
  let m: ModelState = { modelId: "flat", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of [{ type: "create_level", levelId: "L1", name: "One", elevationMm: 0 } as const, ...commands]) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}
const run = { type: "route_run", levelId: "L1", domain: "duct", system: { id: "sys", name: "Air", kind: "supply_air" }, insulation: null } as const;
const main = (size: RunSize, ft: number): Command => ({ ...run, idPrefix: "a", size, elevationMm: 3000, points: [{ x: 0, y: 0 }, { x: ft * FT, y: 0 }] });
const next = (size: RunSize): Command => ({ ...run, idPrefix: "b", size, from: { kind: "run_end", elementId: "a-s1", port: "end" }, points: [{ x: 20 * FT, y: 0 }, { x: 32 * FT, y: 0 }] });
const ids = (m: ModelState): string[] => Object.values(m.elements).filter((e) => e.kind === "run_segment" || e.kind === "run_fitting").map((e) => e.id);
const list = (m: ModelState, extra: Partial<DuctCutListSpec> = {}) => ductBlanks(m, { ...shop, elements: ids(m), ...extra });

describe("a straight joint laid flat", () => {
  const size = { width: 24, height: 12 };
  const allow = (n: number) => ({ seam: { name: "s", pocketMm: 1, flangeMm: 0.25 }, connector: { name: "c", allowanceMm: 1.5, cornerNotchMm: n } });

  it.each([0, 0.5])("is the duct's surface plus its allowances, with a corner notch of %s", (n) => {
    const blank = straightBlank(size, 56, allow(n));
    if (typeof blank === "string") throw new Error(blank);
    const surface = 2 * (24 + 12) * 56;
    const seam = 1.25 * 56;
    const connector = 2 * 1.5 * (2 * (24 - 2 * n) + 2 * (12 - 2 * n));
    expect(flatPatternAreaMm2(blank)).toBeCloseTo(surface + seam + connector, 6);
    // Three corners inside the wrap, slit at both ends when nothing is notched out.
    expect(blank.slits).toHaveLength(n === 0 ? 6 : 0);
  });

  it("bends at each corner, at the seam and where the connector turns", () => {
    const blank = straightBlank(size, 56, allow(0.5));
    if (typeof blank === "string") throw new Error(blank);
    const upright = blank.bends.filter(([a, b]) => a.x === b.x);
    expect(upright.map(([a]) => a.x)).toEqual([0, 24, 36, 60, 72]);
    expect(upright.every(([a, b]) => a.y === 0 && b.y === 56)).toBe(true);
    const level = blank.bends.filter(([a, b]) => a.y === b.y);
    expect(level.filter(([a]) => a.y === 0).map(([a, b]) => [a.x, b.x])).toEqual([[0.5, 23.5], [24.5, 35.5], [36.5, 59.5], [60.5, 71.5]]);
    expect(level.filter(([a]) => a.y === 56)).toHaveLength(4);
    expect(upright.length + level.length).toBe(blank.bends.length);
  });

  it("has no seam or connector bend where nothing is added, and refuses notches that meet", () => {
    const bare = straightBlank(size, 56, { seam: { name: "s", pocketMm: 0, flangeMm: 0 }, connector: { name: "c", allowanceMm: 0, cornerNotchMm: 0 } });
    if (typeof bare === "string") throw new Error(bare);
    expect(bare.outline).toHaveLength(4);
    expect(bare.bends.map(([a]) => a.x)).toEqual([24, 36, 60]);
    expect(straightBlank(size, 56, allow(6), "metric")).toContain("corner notches take up the whole of its 12 mm side");
    expect(straightBlank(size, 56, allow(6), "imperial")).toContain('0.4724" side');
  });

  it("splits into full joints and what is left", () => {
    expect(jointLengths(240, 56)).toEqual([56, 56, 56, 56, 16]);
    expect(jointLengths(112, 56)).toEqual([56, 56]);
    expect(jointLengths(30, 56)).toEqual([30]);
  });
});

describe("a transition laid flat", () => {
  /** Two level rectangles `length` apart along x, the far one moved sideways and up. */
  const body = (near: readonly [number, number], far: readonly [number, number], length: number, side = 0, up = 0) => {
    const ring = ([w, h]: readonly [number, number], x: number, y: number, z: number) => ({ shape: "rect" as const, center: { x, y, z }, a: { x: 0, y: w / 2, z: 0 }, b: { x: 0, y: 0, z: h / 2 } });
    return { tubes: [{ rings: [ring(near, 0, 0, 0), ring(far, length, side, up)] }] };
  };
  const allow = { seam: { name: "s", pocketMm: 1, flangeMm: 0.25 }, connector: { name: "c", allowanceMm: 1.5, cornerNotchMm: 0.5 } };

  it.each([
    ["on center", 0, 0],
    ["flat on top and off to one side", 5, 1],
  ])("keeps every side's true size, %s", (_name, side, up) => {
    const sides = transitionSides(body([24, 12], [16, 10], 18, side, up) as never);
    if (typeof sides === "string") throw new Error(sides);
    expect(sides.map((s) => [s.name, s.nearMm, s.farMm])).toEqual([["top", 24, 16], ["right", 12, 10], ["bottom", 24, 16], ["left", 12, 10]]);
    // Each side leans by its own face's step, so its flat height is the slant and not the 18 between the ends.
    const height = Object.fromEntries(sides.map((s) => [s.name, s.heightMm]));
    expect(height.top).toBeCloseTo(Math.hypot(18, up + 5 - 6), 9);
    expect(height.bottom).toBeCloseTo(Math.hypot(18, up - 5 + 6), 9);
    expect(height.right).toBeCloseTo(Math.hypot(18, side - 8 + 12), 9);
    expect(height.left).toBeCloseTo(Math.hypot(18, side + 8 - 12), 9);
    for (const s of sides) {
      const blank = sideBlank(s, allow);
      if (typeof blank === "string") throw new Error(blank);
      const seam = s.name === "top" || s.name === "bottom" ? 1 : 0.25;
      const edges = Math.hypot(s.shiftMm, s.heightMm) + Math.hypot(s.shiftMm + s.farMm - s.nearMm, s.heightMm);
      expect(flatPatternAreaMm2(blank)).toBeCloseTo(((s.nearMm + s.farMm) / 2) * s.heightMm + seam * edges + 1.5 * (s.nearMm - 1 + s.farMm - 1), 6);
      // Two seam bends along the true edges, two for the connectors.
      expect(blank.bends).toHaveLength(4);
      expect(blank.bends[1]).toEqual([{ x: s.nearMm, y: 0 }, { x: s.shiftMm + s.farMm, y: s.heightMm }]);
    }
  });

  it("is drawn from outside whichever way the width axis points", () => {
    const b = body([24, 12], [16, 10], 18, 5, 1);
    const turned = { tubes: b.tubes.map((tube) => ({ rings: tube.rings.map((r) => ({ ...r, a: { x: 0, y: -r.a.y, z: 0 } })) })) };
    expect(transitionSides(turned as never)).toEqual(transitionSides(b as never));
    // Flow runs along x and the far end moves to the left (+y), so on top it leans left, against the drawing's x.
    const [top] = transitionSides(b as never);
    expect(top).toMatchObject({ name: "top", shiftMm: -1 });
  });

  it("refuses a round end, a twist and no length", () => {
    const b = body([24, 12], [16, 10], 18);
    const [near, far] = b.tubes[0]?.rings ?? [];
    if (!near || !far) throw new Error("no rings");
    expect(transitionSides({ tubes: [{ rings: [near, { ...far, shape: "round" }] }] } as never)).toMatch(/isn't rectangular at both ends/);
    expect(transitionSides({ tubes: [{ rings: [near, { ...far, a: { x: 0, y: 7, z: 2 }, b: { x: 0, y: -2, z: 7 } }] }] } as never)).toMatch(/turned from each other/);
    expect(transitionSides(body([24, 12], [16, 10], 0) as never)).toMatch(/no length/);
  });
});

describe("a modeled run", () => {
  it.each([0, 1.5 * IN])("separates equal-girth joints by bends and slits with %s mm connector allowance", (allowanceMm) => {
    const straight = (idPrefix: string, size: RunSize, y: number): Command => ({
      ...run, idPrefix, size, elevationMm: 3000, points: [{ x: 0, y }, { x: 4 * FT, y }],
    });
    const model = build(straight("a", rect(24, 12), 0), straight("b", rect(20, 16), 5 * FT), straight("c", rect(24, 12), 10 * FT));
    const connector = { ...shop.connector, allowanceMm, cornerNotchMm: 0 };
    const { blanks, totals } = list(model, { connector });
    expect(totals.blanks).toBe(3);
    expect(blanks).toMatchObject([
      { mark: "A-S1", qty: 2, size: '24"x12"', elementIds: ["a-s1", "c-s1"] },
      { mark: "A-S2", qty: 1, size: '20"x16"', elementIds: ["b-s1"] },
    ]);
    // DXF origin is the sheet's lower left, one inch before the first seam.
    const positions = blanks.map(({ pattern }) => {
      const lines = flatPatternDxf(pattern, "in").split("0\r\nLINE\r\n8\r\n").slice(1).map(line => line.split("\r\n"));
      const vertical = (layer: string) => lines.filter(row => row[0] === layer && row[2] === row[8]).map(row => Number(row[2]) - 1);
      return { bends: vertical("BEND"), slits: vertical("CUT") };
    });
    expect(positions).toEqual([
      { bends: [0, 24, 36, 60, 72], slits: allowanceMm ? [24, 24, 36, 36, 60, 60] : [] },
      { bends: [0, 20, 36, 56, 72], slits: allowanceMm ? [20, 20, 36, 36, 56, 56] : [] },
    ]);
  });

  it("lays out its joints and transition, and gives the joint with a tap and the tap itself back with why", () => {
    const m = build(main(rect(24, 12), 20), next(rect(16, 12)), { ...run, idPrefix: "t", size: rect(10, 6), from: { kind: "run_branch", segmentId: "a-s1" }, points: [{ x: 7 * FT, y: 0 }, { x: 7 * FT, y: 6 * FT }] });
    const made = list(m);
    const rows = made.blanks.map((b) => [b.mark, b.piece, b.size]);
    expect(rows).toEqual(expect.arrayContaining([["A-S1", "Straight joint", '24"x12"'], ["A-T1-A", "Transition, top and bottom", '24"x12" to 16"x12"'], ["A-T1-B", "Transition, right and left", '24"x12" to 16"x12"']]));
    expect(new Set(made.blanks.map((b) => b.mark)).size).toBe(made.blanks.length);
    expect(made.notLaidOut.map((n) => n.elementId)).toEqual(expect.arrayContaining(["a-s1", "t-f1"]));
    expect(made.notLaidOut.find((n) => n.elementId === "a-s1")).toMatchObject({ what: expect.stringMatching(/joint 2 of 5/), reason: expect.stringMatching(/opening for .* isn't laid out yet/) });

    // Every joint of the 24x12 is either cut or refused: together they are the whole straight length.
    const straight = made.blanks.filter((b) => b.elementIds.includes("a-s1"));
    const length = straight.reduce((n, b) => n + b.qty * b.lengthMm, 0) + 56 * IN;
    const taper = made.blanks.find((b) => b.mark === "A-T1-A");
    expect(length).toBeGreaterThan(20 * FT - (taper?.lengthMm ?? 0) - 1);
    expect(length).toBeLessThanOrEqual(20 * FT);

    const first = made.blanks.find((b) => b.mark === "A-S1");
    const area = (2 * 36 * 56 + 1.25 * 56 + 2 * 1.5 * (2 * 23 + 2 * 11)) * IN ** 2 / 1e6;
    expect(first?.areaM2).toBeCloseTo(area, 9);
    expect(first?.weightKg).toBeCloseTo(area * 0.0007 * 7850, 9);
    expect([first?.blankWidthMm, first?.blankLengthMm]).toEqual([73.25 * IN, 59 * IN]);
    expect(made.totals.blanks).toBe(made.blanks.reduce((n, b) => n + b.qty, 0));
    expect(made.totals.weightKg).toBeCloseTo(made.blanks.reduce((n, b) => n + b.qty * b.weightKg, 0), 9);
  });

  it("names round duct, an elbow and what isn't there, and never drops one", () => {
    const round = build(main({ shape: "round", diameter: 300 }, 10));
    expect(list(round)).toMatchObject({ blanks: [], notLaidOut: [{ elementId: "a-s1", reason: expect.stringMatching(/Only rectangular duct/) }] });
    const turned = build({ ...run, idPrefix: "a", size: rect(12, 12), elevationMm: 3000, points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }] });
    const made = list(turned, { elements: [...ids(turned), "gone"] });
    expect(made.notLaidOut.map((n) => n.reason)).toEqual([expect.stringMatching(/Lay this fitting out in the shop/), "It isn't in the model any more."]);
    // Both legs are the same length, so they share marks.
    expect(made.blanks.every((b) => b.qty % 2 === 0 && b.elementIds.length === 2)).toBe(true);
    expect(list(turned, { connector: { name: "x", allowanceMm: 38, cornerNotchMm: 200 } }).blanks).toEqual([]);
  });

  it("asks for every shop size, and for the kinds a cut length depends on", () => {
    const m = build(main(rect(24, 12), 20));
    const { seam: _seam, ...partial } = { ...shop, elements: ids(m) };
    expect(DUCT_BLANKS_READ.run(m, { list: partial })).toEqual({ refused: expect.stringMatching(/seam/) });
    expect(DUCT_BLANKS_READ.run(m, { list: { ...shop, elements: ids(m) } }, { complete: false, holdsAll: (kind) => kind !== "run_fitting" })).toEqual({ refused: expect.stringMatching(/Add "run_fitting" to reads.kinds/) });
    expect(DUCT_BLANKS_READ.run(m, { saved: "Nope" })).toEqual({ refused: expect.stringMatching(/no duct cut list "Nope"/) });
  });

  it("refuses an export it can't write, in words", () => {
    const m = build(main({ shape: "round", diameter: 300 }, 10), { type: "save_catalog_entry", entry: { type: DUCT_CUT_LIST_TYPE, name: "R", ...shop, elements: ["a-s1"] } });
    const write = (ids: string[], unit: "in" | "ft" = "in") => () => DUCT_BLANKS_EXPORT_TARGET.write({ model: m, project: { id: "p", name: "P" }, timeStamp: "2026-01-01T00:00:00Z", scope: { kind: "elements", ids: ids.map(asElementId) }, options: { unit } });
    const saved = Object.values(m.elements).find((e) => e.kind === "service_catalog")?.id ?? "";
    expect(write([saved])).toThrow(/Nothing on "R" can be laid flat.*Only rectangular duct/);
    expect(write([saved], "ft")).toThrow(/"in" or "mm"/);
    expect(write(["a-s1"])).toThrow(/no duct cut list "a-s1"/);
    expect(write([])).toThrow(/Choose one saved duct cut list/);
  });
});

describe("rolled round straight joints", () => {
  const round = { seam: "longitudinal", ends: "plain", diameter: "inside", minimumJointLengthMm: 100, maxBlankWidthMm: 1200 } as const;
  const settings = {
    round, jointLengthMm: 1500, seam: { name: "Longitudinal lock", pocketMm: 20, flangeMm: 6 },
    connector: { name: "Separate sleeve", allowanceMm: 0, cornerNotchMm: 0 },
  };
  const model = build(main({ shape: "round", diameter: 300 }, 10));

  it.each([["inside", 300.7], ["neutral", 300], ["outside", 299.3]] as const)("develops the mid-thickness wrap from %s diameter", (diameter, neutral) => {
    // Two 1500 mm joints. The final 48 mm is shorter than the shop limit.
    const made = list({ ...model, settings: { ...model.settings, unitSystem: "metric" } }, { ...settings, round: { ...round, diameter } });
    expect(made.notLaidOut).toMatchObject([{ what: expect.stringContaining("joint 3 of 3"), reason: expect.stringContaining("joint limits") }]);
    expect(made.blanks).toHaveLength(1);
    const [b] = made.blanks;
    if (!b) throw new Error("Missing round blank");
    const wrap = Math.PI * neutral;
    expect(b).toMatchObject({ mark: "A-R1", qty: 2, piece: "Round joint", neutralDiameterMm: neutral, blankLengthMm: 1500 });
    expect(b.blankWidthMm).toBeCloseTo(wrap + 26, 3);
    expect(b.areaM2).toBeCloseTo((wrap + 26) * 1500 / 1e6, 10);
    expect(made.totals.weightKg).toBeCloseTo(2 * b.areaM2 * 0.0007 * 7850, 9);
    expect(b.pattern.slits).toEqual([]);
    expect(b.pattern.outline).toHaveLength(4);
    expect(b.pattern.bends).toEqual([0, wrap].map(x => [{ x, y: 0 }, { x, y: 1500 }]));
    expect(flatPatternDxf(b.pattern, "mm")).toContain("Roll Dn " + neutral + " mm");
  });

  it("keeps unsuitable material and processes off the cut list", () => {
    for (const change of [
      { seam: { ...settings.seam, name: "Spiral lock" } }, { seam: { ...settings.seam, pocketMm: 0 } },
      { connector: { ...settings.connector, cornerNotchMm: 2 } }, { connector: shop.connector },
      { round: { ...round, maxBlankWidthMm: 950 } }, { round: { ...round, minimumJointLengthMm: 1501 } },
    ]) expect(list(model, { ...settings, ...change }).blanks).toEqual([]);
    expect(list(build(main({ shape: "oval", width: 400, height: 300 }, 10)), settings).blanks).toEqual([]);
    const entry = { ...shop, ...settings, elements: ids(model) };
    expect(DUCT_BLANKS_READ.run(model, { list: { ...entry, round: { ...round, seam: "spiral" } } })).toMatchObject({ refused: expect.stringMatching(/round.seam/) });
    expect(list(build(main({ shape: "round", diameter: 20 }, 10)), {
      ...settings, sheet: { ...shop.sheet, thicknessMm: 10 }, round: { ...round, diameter: "outside" },
    }).notLaidOut[0]?.reason).toMatch(/inside diameter/);
  });

  it("withholds joints crossing a branch cut and excludes the fitting", () => {
    const tapped = build(main({ shape: "round", diameter: 300 }, 10), { ...run, idPrefix: "tap", size: { shape: "round", diameter: 150 },
      from: { kind: "run_branch", segmentId: "a-s1" }, points: [{ x: 700, y: 0 }, { x: 700, y: 1000 }] });
    const result = list(tapped, { ...settings, jointLengthMm: 1524 });
    expect(result.notLaidOut.some(n => n.elementId === "a-s1")).toBe(true);
    expect(result.notLaidOut.some(n => n.reason.includes("Lay this fitting out in the shop"))).toBe(true);
    expect(result.blanks.find(b => b.elementIds.includes("a-s1"))?.qty ?? 0).toBeLessThan(2);
  });
});
