/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_CLEAR_VISION_READ, CIVIL_PACK, DECIDUOUS_TREE_TYPE, IMPORT_LANDXML_SURFACES, LANDSCAPE_PART_TYPE_ID, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, SITE_PLANT_TYPE_ID, landscapePartType, reviewClearVision, type ClearVisionQuery, type ClearVisionReview } from "../src";

const SET = PackSet.create([CIVIL_PACK]);
const FLAT: ClearVisionQuery = {
  corner: { xMm: 0, yMm: 0 }, ends: [{ xMm: 10000, yMm: 0 }, { xMm: 0, yMm: 10000 }],
  band: { bottomMm: 800, topMm: 2400 }, above: { elevationMm: 0 }, basis: "Test values",
};

function build(cmds: readonly Command[]): ModelState {
  const all: Command[] = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, ...cmds];
  return withPackSet(SET, () => withUpgradePolicy(() => true, () => all.reduce<ModelState>((m, cmd) => {
    const r = executeCommand(m, cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
    return r.model;
  }, { modelId: "corner", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS })));
}
function review(cmds: readonly Command[], query: Partial<ClearVisionQuery> = {}): ClearVisionReview {
  const model = build(cmds);
  const r = withPackSet(SET, () => reviewClearVision(model, { ...FLAT, ...query }));
  if ("refused" in r) throw new Error(r.refused);
  return r;
}
/** One wall, whose element id is `<id>-1`. */
const wall = (id: string, start: Vec2, end: Vec2, height: number, baseOffset = 0): Command => ({
  type: "create_elements", idPrefix: id, levelId: "L1", kind: "wall", points: [start, end], size: { thicknessMm: 200, heightMm: height }, ...(baseOffset ? { baseOffsetMm: baseOffset } : {}),
});
const p = (x: number, y: number): Vec2 => ({ x, y });
/** A standard tree symbol with whatever is stored on it. */
const tree = (id: string, position: Vec2, sizes: { height?: number; spread?: number; quantity?: number } = {}): Command[] => {
  const values = {
    ...(sizes.height !== undefined ? { [SITE_LAYOUT_PARAM.plantHeightFt]: sizes.height } : {}),
    ...(sizes.spread !== undefined ? { [SITE_LAYOUT_PARAM.plantSpreadFt]: sizes.spread } : {}),
    ...(sizes.quantity !== undefined ? { [SITE_LAYOUT_PARAM.plantQuantity]: sizes.quantity } : {}),
  };
  return [
    { type: "place_part", partId: id, typeId: SITE_PLANT_TYPE_ID.deciduousTree, partType: DECIDUOUS_TREE_TYPE, levelId: "L1", position },
    { type: "set_element_class", elementIds: [id], classId: SITE_LAYOUT_CLASS.plant },
    ...(Object.keys(values).length > 0 ? [{ type: "set_element_values", elementIds: [id], values } as Command] : []),
  ];
};
const hedge = (id: string, position: Vec2, height: number): Command => ({
  type: "place_part", partId: id, typeId: LANDSCAPE_PART_TYPE_ID.clippedHedge, partType: landscapePartType("clippedHedge"), levelId: "L1", position, values: { plant_height: height },
} as Command);
/** Ground that rises 1 in 10 to the east, from project zero at x = 0. */
const slope = (name: string, z: (x: number) => number, east = 15): Command => ({
  type: IMPORT_LANDXML_SURFACES, levelId: "L1",
  landXml: `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="${name}"><Definition surfType="TIN"><Pnts>${[[-5, -5], [-5, 15], [east, -5], [east, 15]].map(([x, y], i) => `<P id="${i + 1}">${y} ${x} ${z(x ?? 0)}</P>`).join("")}</Pnts><Faces><F>1 2 3</F><F>2 4 3</F></Faces></Definition></Surface></Surfaces></LandXML>`,
} as unknown as Command);

describe("clear-vision triangle", () => {
  it("is clear with low planting under the band, and finds the same hedge once it is tall", () => {
    expect(review([hedge("h", p(2500, 2500), 700)])).toMatchObject({ status: "clear", findings: [], unassessed: [], unread: [] });
    const tall = review([hedge("h", p(2500, 2500), 1200)]);
    expect(tall.status).toBe("intrusions");
    expect(tall.findings).toMatchObject([{ id: "h", status: "intrudes", from: "body", crossesEdge: false, inBandMm: { bottom: 800, top: 1200 } }]);
  });

  it("finds a tall wall, not a low one, one that only touches a leg, or one above the band", () => {
    const r = review([
      wall("tall", p(1000, 2000), p(3000, 2000), 3000), wall("low", p(1000, 1000), p(3000, 1000), 750), wall("top", p(1000, 500), p(3000, 500), 800),
      wall("beside", p(1000, -100), p(3000, -100), 3000), wall("canopy", p(1000, 3000), p(3000, 3000), 500, 2400),
    ]);
    expect(r.findings.map((f) => [f.id, f.crossesEdge, f.inBandMm])).toEqual([["tall-1", false, { bottom: 800, top: 2400 }]]);
  });

  it("finds a wall that crosses the triangle's edge, and a thin one that crosses the whole triangle", () => {
    const r = review([wall("edge", p(4000, 4000), p(12000, 4000), 1500), wall("across", p(-2000, 1000), p(14000, 1000), 1500)]);
    expect(r.findings.map((f) => [f.id, f.crossesEdge, f.inBandMm.top])).toEqual([["across-1", true, 1500], ["edge-1", true, 1500]]);
  });

  it("goes by a standard tree's stored size, never the size its symbol is drawn at", () => {
    // Drawn 5.6 m tall: a stored height under the band is still clear.
    expect(review(tree("t", p(2000, 2000), { height: 2, spread: 3 })).status).toBe("clear");
    // 1 m outside a leg with a 2.44 m radius: reaches in.
    expect(review(tree("t", p(3000, -1000), { height: 20, spread: 16 })).findings).toMatchObject([{ id: "t", status: "may_intrude", from: "plant_size", crossesEdge: true }]);
    expect(review(tree("t", p(3000, -3000), { height: 20, spread: 16 })).status).toBe("clear");
  });

  it("lists what it can't decide, and doesn't call the triangle clear", () => {
    const reason = (cmds: Command[]) => { const r = review(cmds); return [r.status, r.unassessed.map((u) => u.reason), r.outsideNoSpread]; };
    expect(reason(tree("t", p(2000, 2000)))).toEqual(["unresolved", ["no_height"], []]);
    expect(reason(tree("t", p(2000, 2000), { height: 20 }))).toEqual(["unresolved", ["no_spread"], []]);
    expect(reason(tree("t", p(2000, 2000), { height: 20, spread: 5, quantity: 6 }))).toEqual(["unresolved", ["several_plants"], []]);
    // A low mass is under the band wherever its plants stand.
    expect(reason(tree("t", p(2000, 2000), { height: 2, quantity: 6 }))).toEqual(["clear", [], []]);
    expect(reason(tree("t", p(2000, -500), { height: 20 }))).toEqual(["clear", [], ["t"]]);
  });

  it("measures heights from sloped ground: the same wall top is in the band low down and under it higher up", () => {
    const ground = slope("Slope", (x) => x / 10);
    const model = build([ground]);
    const surfaceId = Object.values(model.elements).find((el) => String(el.kind) === "civil.grading_surface")?.id ?? "";
    const cmds = [ground, wall("west", p(500, 500), p(500, 1500), 1200), wall("east", p(6000, 500), p(6000, 1500), 1200)];
    const r = review(cmds, { above: { surfaceId } });
    // Ground is 0.05 m up at x = 500 (0.04 to 0.06 over the wall's thickness) and 0.6 m up at x = 6000.
    expect(r.findings.map((f) => [f.id, f.inBandMm.bottom, f.inBandMm.top])).toEqual([["west-1", 800, 1160]]);
    // Heights from project zero: the wall by the rise is found, and so is nothing of the ground, which stays under 0.8 m until x = 8000.
    expect(review(cmds).findings.map((f) => [f.id, f.from])).toEqual([[surfaceId, "ground"], ["east-1", "body"], ["west-1", "body"]].sort((a, b) => ((a[0] ?? "") < (b[0] ?? "") ? -1 : 1)));
    expect(review([ground], { above: { surfaceId } }).status).toBe("clear");
  });

  it("reads a raised floor by its real shape: in the way where it stands, not in its L's notch", () => {
    const L = [p(500, 500), p(6000, 500), p(6000, 1000), p(1000, 1000), p(1000, 6000), p(500, 6000)];
    const floor = (outline: Vec2[]): Command => ({ type: "create_element", elementId: "deck", levelId: "L1", kind: "slab", placement: { kind: "area", outline }, baseOffsetMm: 1200, size: { thicknessMm: 150 } } as Command);
    expect(review([floor(L)]).findings).toMatchObject([{ id: "deck", status: "intrudes", inBandMm: { bottom: 1050, top: 1200 }, crossesEdge: false }]);
    const inNotch = { corner: { xMm: 2000, yMm: 2000 }, ends: [{ xMm: 4000, yMm: 2000 }, { xMm: 2000, yMm: 4000 }] } satisfies Partial<ClearVisionQuery>;
    expect(review([floor(L)], inNotch).status).toBe("clear");
  });

  it("goes by a component's own height, and doesn't trust the height one is drawn at for want of its own", () => {
    const bench = (heightMm?: number): Command => ({ type: "create_element", elementId: "b", levelId: "L1", kind: "component", category: "furniture", placement: { kind: "point", position: p(2000, 2000) }, size: { widthMm: 1500, depthMm: 500, ...(heightMm !== undefined ? { heightMm } : {}) } } as Command);
    expect(review([bench(1000)]).findings).toMatchObject([{ id: "b", status: "intrudes", inBandMm: { bottom: 800, top: 1000 } }]);
    expect(review([bench(450)]).status).toBe("clear");
    expect(review([bench()])).toMatchObject({ status: "unresolved", unassessed: [{ id: "b", reason: "no_height" }] });
  });

  it("says so when the ground doesn't reach under something", () => {
    const ground = slope("Part", () => 0);
    const surfaceId = Object.values(build([ground]).elements).find((el) => String(el.kind) === "civil.grading_surface")?.id ?? "";
    const away = { corner: { xMm: 20000, yMm: 0 }, ends: [{ xMm: 30000, yMm: 0 }, { xMm: 20000, yMm: 10000 }] } satisfies Partial<ClearVisionQuery>;
    expect(review([ground, wall("w", p(21000, 1000), p(23000, 1000), 3000)], { ...away, above: { surfaceId } })).toMatchObject({ status: "unresolved", unassessed: [{ id: "w-1", reason: "no_ground" }] });
  });

  it("reports a terrain coverage gap instead of clearing a second grading surface", () => {
    const away = { corner: { xMm: 20000, yMm: 0 }, ends: [{ xMm: 30000, yMm: 0 }, { xMm: 20000, yMm: 10000 }] } satisfies Partial<ClearVisionQuery>;
    const raised = slope("Raised", () => 2, 35);
    const check = (east: number, base: number) => {
      const ground = slope("Reference", () => base, east);
      const surfaceId = Object.values(build([ground]).elements).find((el) => String(el.kind) === "civil.grading_surface")?.id ?? "";
      return review([ground, raised], { ...away, above: { surfaceId } });
    };
    expect(check(15, 0)).toMatchObject({ status: "unresolved", findings: [], unassessed: [{ kind: "civil.grading_surface", reason: "no_ground" }] });
    expect(check(25, 2)).toMatchObject({ status: "unresolved", findings: [], unassessed: [{ reason: "no_ground" }] });
    expect(check(25, 0)).toMatchObject({ status: "intrusions", findings: [{ from: "ground" }], unassessed: [{ reason: "no_ground" }] });
    expect(check(35, 0)).toMatchObject({ status: "intrusions", findings: [{ from: "ground", inBandMm: { bottom: 800, top: 2000 } }], unassessed: [] });
    expect(check(35, 2)).toMatchObject({ status: "clear", findings: [], unassessed: [] });
  });

  it("rules out a fitting with no shape only where no usual bend of its size reaches the triangle", () => {
    // As an import lands an elbow: no library body, both openings at its centre.
    const elbow = (x: number, y: number, more: object = {}, diameter = 200): BimElement => ({
      id: "bend", version: 0, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "mechanical" }, provenance: {},
      kind: "run_fitting", domain: "duct", systemId: "s", levelId: "L1", fittingType: "elbow", angleDeg: 90, position: { x, y, z: 1500 },
      ports: [{ id: "a", direction: { x: -1, y: 0, z: 0 } }, { id: "b", direction: { x: 0, y: 1, z: 0 } }]
        .map((port) => ({ ...port, position: { x, y, z: 1500 }, size: { shape: "round", diameter } })),
      ...more,
    } as unknown as BimElement);
    const seen = (el: BimElement) => {
      const model = build([]);
      const r = withPackSet(SET, () => reviewClearVision({ ...model, elements: { ...model.elements, [el.id]: el } }, FLAT));
      if ("refused" in r) throw new Error(r.refused);
      return [r.status, r.unread];
    };
    const open = ["unresolved", ["bend"]];
    const clear = ["clear", []];
    expect(seen(elbow(60_000, 60_000))).toEqual(clear);
    expect(seen(elbow(2_000, 2_000))).toEqual(open);
    // A 200 mm duct elbow with a radius of 1.5 diameters ends 300 mm from its centre.
    expect(seen(elbow(-250, 2_000))).toEqual(open);
    // A 27 mm conduit bend with a radius of 7 diameters ends 189 mm from its centre.
    expect(seen(elbow(-180, 2_000, { domain: "conduit" }, 27))).toEqual(open);
    expect(seen(elbow(-271, 2_000, { domain: "conduit" }, 27))).toEqual(clear);
    // Ten times its opening is taken as its reach, and its insulation adds to it.
    expect(seen(elbow(-1_999, 2_000))).toEqual(open);
    expect(seen(elbow(-2_001, 2_000))).toEqual(clear);
    expect(seen(elbow(-2_001, 2_000, { insulation: { kind: "wrap", thicknessMm: 50 } }))).toEqual(open);
    // The same on the other axis, and by the larger side of a rectangular opening.
    expect(seen(elbow(2_000, -1_999))).toEqual(open);
    expect(seen(elbow(2_000, -2_001))).toEqual(clear);
    const sized = (x: number, size: unknown): BimElement => {
      const el = elbow(x, 2_000);
      return el.kind === "run_fitting" ? ({ ...el, ports: el.ports.map((port) => ({ ...port, size })) } as unknown as BimElement) : el;
    };
    expect(seen(sized(-3_999, { shape: "rect", width: 200, height: 400 }))).toEqual(open);
    expect(seen(sized(-4_001, { shape: "rect", width: 200, height: 400 }))).toEqual(clear);
    // Nothing says how far these reach.
    expect(seen(elbow(60_000, 60_000, { ports: [] }))).toEqual(open);
    expect(seen(elbow(NaN, NaN))).toEqual(open);
    expect(seen(elbow(NaN, 60_000))).toEqual(open);
    expect(seen(elbow(-60_000, Infinity))).toEqual(open);
    expect(seen(elbow(60_000, 60_000, { insulation: { kind: "wrap" } }))).toEqual(open);
    const remote = elbow(60_000, 60_000);
    if (remote.kind !== "run_fitting") throw new Error("Expected a fitting");
    expect(seen({ ...remote, ports: remote.ports.map((p) => ({ ...p, position: { ...p.position, x: NaN } })) })).toEqual(open);
    for (const size of [undefined, null, {}, { shape: "round", diameter: 0 }, { shape: "round", diameter: -200 }, { shape: "round", diameter: NaN }, { shape: "rect", width: 200 }, { shape: "rect", width: 200, height: -400 }]) {
      for (const x of [2_000, -60_000]) expect(seen(sized(x, size))).toEqual(open);
    }
    for (const thicknessMm of [-5_000, NaN]) expect(seen(elbow(2_000, 2_000, { insulation: { kind: "wrap", thicknessMm } }))).toEqual(open);
  });

  it("leaves out what the caller names, and lists it", () => {
    expect(review([wall("w", p(1000, 2000), p(3000, 2000), 3000)], { ignore: ["w-1"] })).toMatchObject({ status: "clear", ignored: ["w-1"] });
  });

  it("refuses a flat triangle, an empty band, a surface that isn't one, no basis, and a partial read", () => {
    const model = build([]);
    const all = { complete: true, holdsAll: () => true };
    const run = (change: object, scope = all) => CIVIL_CLEAR_VISION_READ.run(model, { ...FLAT, ...change }, scope);
    expect(run({})).toMatchObject({ status: "clear", basis: "Test values" });
    expect(run({ ends: [{ xMm: 5000, yMm: 0 }, { xMm: 10000, yMm: 0 }] })).toEqual({ refused: expect.stringMatching(/one line/) });
    expect(run({ band: { bottomMm: 900, topMm: 900 } })).toEqual({ refused: expect.stringMatching(/band's top/) });
    expect(run({ above: { surfaceId: "L1" } })).toEqual({ refused: expect.stringMatching(/isn't a grading surface/) });
    expect(run({ basis: " " })).toEqual({ refused: expect.stringMatching(/basis/) });
    expect(run({}, { complete: false, holdsAll: () => true })).toEqual({ refused: expect.stringMatching(/whole model/) });
  });
});
