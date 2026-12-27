/**
 * @jest-environment node
 *
 * Wood trusses from shop drawing data: every number here is worked out by hand from the span, pitch, heel and lumber,
 * not read back from the code. A 28 ft fink at 6/12 with a 9 in. heel, 2x6 top chord (5.5 in.), 2x4 bottom chord (3.5 in.)
 * and 16 in. overhangs: the peak is 9 + 168 / 2 = 93 in. up; the slope factor is sqrt(1.25).
 */
import {
  dressedLumber, planWoodTrussRun, readWoodTruss, WOOD_TRUSS_CONFIGURATIONS, WOOD_TRUSS_DATA_PARAM, woodTrussLayout, woodTrussPartType, woodTrussShape,
  type WoodTrussConfiguration, type WoodTrussData, type WoodTrussShapeInput,
} from "../src";

const IN = 25.4;
const FT = 304.8;
const K = Math.sqrt(1.25);

function truss(input: Omit<WoodTrussShapeInput, "bottomChordDepthMm">, more: Partial<WoodTrussData> = {}, sizes = { top: 5.5, bottom: 3.5, web: 3.5 }): WoodTrussData {
  const layout = woodTrussLayout({ ...input, bottomChordDepthMm: sizes.bottom * IN });
  if ("problem" in layout) throw new Error(layout.problem);
  return {
    schema: 1, mark: "T1", configuration: input.configuration, plies: 1, plyThicknessMm: 1.5 * IN, spanMm: input.spanMm, points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, size: "chord", depthMm: (c.kind === "top" ? sizes.top : sizes.bottom) * IN })),
    webs: layout.webs.map((w) => ({ ...w, size: "web", depthMm: sizes.web * IN })),
    plates: [],
    bearings: [0, input.spanMm - 3.5 * IN].map((fromMm, i) => ({ id: `BRG${i + 1}`, fromMm, widthMm: 3.5 * IN, elevationMm: 0 })),
    ...more,
  };
}
const fink = (more: Partial<WoodTrussData> = {}) => truss({ configuration: "fink", spanMm: 28 * FT, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 16 * IN, overhangRightMm: 16 * IN }, more);

const good = (data: WoodTrussData) => {
  const shape = woodTrussShape(data);
  if (!shape.ok) throw new Error(shape.problems.join(" "));
  return shape;
};
const wrong = (data: WoodTrussData) => {
  const shape = woodTrussShape(data);
  return shape.ok ? [] : shape.problems;
};
const member = (data: WoodTrussData, id: string) => {
  const m = good(data).members.find((x) => x.id === id);
  if (!m) throw new Error(`No member ${id}`);
  return m;
};

describe("a fink truss from its span, pitch and heel", () => {
  it("cuts the top chord plumb at its tail and at the peak", () => {
    const tc = member(fink(), "TC1");
    // Along the slope: 16 + 168 in. of run, and the plumb cut's lean over the chord's depth.
    expect(tc.lengthMm / IN).toBeCloseTo(184 * K + 5.5 / 2, 1);
    const [xs, ys] = [tc.outline.map((p) => p.x / IN), tc.outline.map((p) => p.y / IN)];
    expect(tc.outline).toHaveLength(4);
    expect(Math.max(...xs)).toBeCloseTo(168, 2);
    expect(Math.min(...xs)).toBeCloseTo(-16, 2);
    expect(Math.max(...ys)).toBeCloseTo(93, 2);
    expect(Math.min(...ys)).toBeCloseTo(9 - 8 - 5.5 * K, 2);
  });

  it("cuts the bottom chord to the underside of the top chord at the heel", () => {
    const bc = member(fink(), "BC1");
    expect(bc.lengthMm / IN).toBeCloseTo(336, 1);
    // The heel's butt: 9 in. less the top chord's plumb depth. The scarf runs from there up to the chord's top edge.
    const butt = 9 - 5.5 * K;
    const scarf = (3.5 - butt) / 0.5;
    expect(bc.outline).toContainEqual({ x: 0, y: expect.closeTo(butt * IN, 1) });
    expect(bc.outline).toContainEqual({ x: expect.closeTo(scarf * IN, 1), y: expect.closeTo(3.5 * IN, 1) });
  });

  it("cuts each web to the chords and to its neighbour, so no two members share any wood", () => {
    const shape = good(fink());
    expect(shape.members.map((m) => m.id)).toEqual(["TC1", "TC2", "BC1", "W1", "W2", "W3", "W4"]);
    expect(shape.warnings).toEqual([]);
    for (const id of ["W1", "W2", "W3", "W4"]) {
      const ys = member(fink(), id).outline.map((p) => p.y / IN);
      expect(Math.min(...ys)).toBeCloseTo(3.5, 2);
    }
  });
});

describe("every named shape", () => {
  const more: Record<WoodTrussConfiguration, Partial<WoodTrussShapeInput>> = {
    king_post: {}, fink: {}, howe: { panels: 6 }, mono: { slope: 0.25, panels: 3 }, scissor: { bottomSlope: 0.25, heelMm: 10 * IN },
    attic: { slope: 10 / 12, heelMm: 14 * IN, room: { widthMm: 12 * FT, heightMm: 7.5 * FT } }, parallel_chord: { depthMm: 16 * IN, panels: 10 },
  };
  it.each(WOOD_TRUSS_CONFIGURATIONS)("%s: members fill their space once and meet the rules for a part type", (configuration) => {
    const data = truss({ configuration, spanMm: 28 * FT, slope: 0.5, heelMm: 9 * IN, ...more[configuration] });
    expect(good(data).warnings).toEqual([]);
    expect(woodTrussPartType(data).ok).toBe(true);
  });

  it("king post: the post fills the gap between the bottom chord and the peak's underside", () => {
    const data = truss({ configuration: "king_post", spanMm: 16 * FT, slope: 0.5, heelMm: 9 * IN });
    expect(member(data, "W1").lengthMm / IN).toBeCloseTo(9 + 48 - 5.5 * K - 3.5, 1);
  });

  it("scissor: the middle web is notched over both bottom chords", () => {
    const data = truss({ configuration: "scissor", spanMm: 28 * FT, slope: 0.5, bottomSlope: 0.25, heelMm: 10 * IN });
    expect(member(data, "W3").outline).toHaveLength(6);
  });

  it("attic: the room keeps its clear width and height", () => {
    const data = truss({ configuration: "attic", spanMm: 28 * FT, slope: 10 / 12, heelMm: 14 * IN, room: { widthMm: 12 * FT, heightMm: 7.5 * FT } }, {}, { top: 9.25, bottom: 9.25, web: 3.5 });
    const xs = (id: string) => member(data, id).outline.map((p) => p.x);
    expect((Math.min(...xs("W4")) - Math.max(...xs("W1"))) / FT).toBeCloseTo(12, 3);
    expect((Math.min(...member(data, "W2").outline.map((p) => p.y)) - 9.25 * IN) / FT).toBeCloseTo(7.5, 3);
  });

  it("says what a shape still needs", () => {
    const base = { spanMm: 28 * FT, bottomChordDepthMm: 3.5 * IN };
    expect(woodTrussLayout({ ...base, configuration: "fink", slope: 0.5 })).toEqual({ problem: expect.stringContaining("`heel`") });
    expect(woodTrussLayout({ ...base, configuration: "howe", slope: 0.5, heelMm: 200, panels: 5 })).toEqual({ problem: expect.stringContaining("even number") });
    expect(woodTrussLayout({ ...base, configuration: "parallel_chord", panels: 4 })).toEqual({ problem: expect.stringContaining("`depth`") });
    expect(woodTrussLayout({ ...base, configuration: "attic", slope: 0.5, heelMm: 200, room: { widthMm: 8000, heightMm: 2400 } })).toEqual({ problem: expect.stringContaining("bigger than the truss") });
  });
});

describe("what is wrong with a drawing's data, in words", () => {
  it("a web that touches no chord", () => {
    const data = fink();
    expect(wrong({ ...data, points: { ...data.points, B1: [112 * IN, 6 * IN] } })).toEqual(expect.arrayContaining([expect.stringMatching(/^Web W1 doesn't touch a chord at panel point "B1": the nearest chord edge is 6" away/)]));
  });
  it("a member that names a point the truss doesn't have", () => {
    const data = fink();
    expect(wrong({ ...data, webs: [{ id: "W9", from: "B9", to: "PK", size: "2x4", depthMm: 3.5 * IN }] })[0]).toMatch(/^Web W9 names panel point "B9", which the truss doesn't have/);
  });
  it("a bearing outside the span, and one that touches nothing", () => {
    const at = (fromMm: number, elevationMm = 0) => wrong(fink({ bearings: [{ id: "BRG2", fromMm, widthMm: 3.5 * IN, elevationMm }] }))[0];
    expect(at(29 * FT)).toMatch(/^Bearing BRG2 .* is outside the truss's span/);
    expect(at(0, -2 * IN)).toMatch(/^Bearing BRG2 doesn't touch the truss: the nearest underside there is 2" from its top/);
  });
  it("a profile that crosses itself, and a top chord under the bottom one", () => {
    const chord = (id: string, kind: "top" | "bottom", from: string, to: string) => ({ id, kind, from, to, size: "2x4", depthMm: 3.5 * IN });
    const flat = (zl: number, zr: number): WoodTrussData => ({ ...fink(), webs: [], points: { A: [0, 0], B: [5000, 0], C: [0, zl], D: [5000, zr] }, chords: [chord("TC", "top", "C", "D"), chord("BC", "bottom", "A", "B")] });
    expect(wrong(flat(-500, 500))[0]).toMatch(/^The profile crosses itself: chord TC crosses chord BC/);
    expect(wrong(flat(-500, -500))[0]).toMatch(/^The top chord is below the bottom chord/);
  });
  it("two webs that cross away from a panel point", () => {
    const data = fink();
    expect(wrong({ ...data, webs: [{ id: "A", from: "B1", to: "T2", size: "2x4", depthMm: 88.9 }, { id: "B", from: "B2", to: "T1", size: "2x4", depthMm: 88.9 }] })[0]).toMatch(/^Webs A and B cross .* away from a panel point/);
  });
  it("a plate off the lumber is refused; one on a single member is a warning", () => {
    const plate = (xMm: number, zMm: number) => ({ xMm, zMm, lengthMm: 100, widthMm: 50, angleDeg: 0, face: "both" as const, thicknessMm: 1.5 });
    expect(wrong(fink({ plates: [plate(2000, 400)] }))[0]).toMatch(/doesn't cover any member/);
    expect(good(fink({ plates: [plate(2000, 44)] })).warnings).toEqual([expect.stringMatching(/covers only BC1, so it joins nothing/)]);
  });
});

describe("the part type", () => {
  const LBF = 4.4482216152605;
  const PSF = 47.88025898033584;
  const stated = fink({
    pitch: "6/12", slope: 0.5, heelMm: 9 * IN, plies: 2,
    bearings: [{ id: "BRG1", fromMm: 0, widthMm: 3.5 * IN, elevationMm: 0, downN: 1240 * LBF, upliftN: 310 * LBF }, { id: "BRG2", fromMm: 332.5 * IN, widthMm: 3.5 * IN, elevationMm: 0 }],
    designLoads: { topLivePa: 20 * PSF, topDeadPa: 10 * PSF, bottomDeadPa: 10 * PSF }, source: "Drawing T1",
    plates: [{ at: "B1", xMm: 112 * IN, zMm: 3 * IN, lengthMm: 7 * IN, widthMm: 5 * IN, angleDeg: 0, face: "both", thicknessMm: 1.6 }],
  });
  const made = () => {
    const t = woodTrussPartType(stated);
    if (!t.ok) throw new Error(t.problems.join(" "));
    return t.definition;
  };

  it("keeps the supplier's figures as values with units, and none it wasn't given", () => {
    const d = made();
    expect(d.typeValues).toMatchObject({
      truss_span: 28 * FT, truss_pitch: "6/12", truss_slope: 0.5, truss_heel: 9 * IN, truss_height: 93 * IN, truss_plies: 2,
      truss_reaction_1: 1240, truss_uplift_1: 310, truss_bearing_1_width: 88.9, truss_top_live: 20, truss_top_dead: 10, truss_bottom_dead: 10,
    });
    expect(Object.fromEntries(d.typeParams.map((p) => [p.name, p.unit]))).toMatchObject({ truss_reaction_1: "lbf", truss_top_live: "psf", truss_heel: "mm" });
    for (const name of ["truss_reaction_2", "truss_uplift_2", "truss_bottom_live"]) expect(d.typeValues).not.toHaveProperty(name);
  });

  it("draws every member of each ply side by side, with plates on the outer faces", () => {
    const g = made().geometry;
    expect(g).toHaveLength(2 * 7 + 2);
    const across = g.flatMap((p) => (p.kind === "oriented_extrusion" ? [[-p.z - Number(p.height), -p.z]] : []) as number[][]);
    expect(across[0]).toEqual([expect.closeTo(-1.5 * IN, 2), expect.closeTo(0, 2)]);
    expect(across[7]).toEqual([expect.closeTo(0, 2), expect.closeTo(1.5 * IN, 2)]);
    expect(across[14]?.[1]).toBeCloseTo(-1.5 * IN, 2);
    expect(across[15]?.[0]).toBeCloseTo(1.5 * IN, 2);
  });

  it("reads back whole, names a figure changed by hand, and refuses damaged data", () => {
    const d = made();
    expect(readWoodTruss(d)).toMatchObject({ ok: true, data: stated, changedByHand: [] });
    expect(readWoodTruss({ ...d, typeValues: { ...d.typeValues, truss_reaction_1: 900 } })).toMatchObject({ ok: true, changedByHand: ["Bearing 1 reaction"] });
    expect(readWoodTruss({ ...d, typeValues: { ...d.typeValues, [WOOD_TRUSS_DATA_PARAM]: "{" } })).toMatchObject({ ok: false, problem: expect.stringContaining("can't be read") });
    expect(woodTrussPartType({ ...stated, plies: 0 }).ok).toBe(false);
  });
});

describe("a run of trusses", () => {
  it("steps square to the span at its spacing, to the side asked for", () => {
    const run = (spanDeg: number, toward: "left" | "right") => planWoodTrussRun({ typeId: "t", ids: ["a", "b"], levelId: "L1", at: { x: 100, y: 200 }, spanDeg, spacingMm: 610, toward, heightMm: 2700 })
      .flatMap((c) => (c.type === "place_part" ? [[c.position.x, c.position.y, c.rotationDeg]] : []));
    expect(run(0, "left")).toEqual([[100, 200, 0], [100, 810, 0]]);
    expect(run(0, "right")).toEqual([[100, 200, 0], [100, -410, 0]]);
    expect(run(90, "left")).toEqual([[100, 200, 90], [-510, 200, 90]]);
  });
});

it("dresses nominal lumber by PS 20", () => {
  expect(dressedLumber("2x6")).toEqual({ thicknessMm: 1.5 * IN, widthMm: 5.5 * IN });
  expect(dressedLumber("2 x 10")).toEqual({ thicknessMm: 1.5 * IN, widthMm: 9.25 * IN });
  expect(dressedLumber("1-3/4 LVL")).toBeNull();
});
