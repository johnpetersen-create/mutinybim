// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Building-envelope & convexity incremental lint rules (#304):
 *   1. `envelope-non-convex-space`
 *   2. `envelope-unclosed-space`
 *   3. `envelope-missing-space-height`
 *   4. `envelope-missing-thermal-data`
 *   5. `envelope-opening-geometry`
 *   6. `envelope-opening-past-top`
 *   7. `envelope-missing-thermal-zone`
 */
import {
  DEFAULT_SETTINGS,
  MATERIAL_ID_KEY,
  MATERIAL_LAYER_SET_KEY,
  MATERIAL_POINT,
  OPENING_SILL_KEY,
  asElementId,
  asRevision,
  type BimElement,
  type BoundaryRef,
  type ElementTypeElement,
  type Level,
  type MaterialDef,
  type ModelState,
  type Opening,
  type Slab,
  type Space,
  type SpaceUseRef,
  type Vec2,
  type Wall,
  type Zone,
} from "@permitzip/bim-kernel";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "../src";
import { detectReflexCorners, envelopeRules } from "../src/rules/packs/envelope";

const eid = (s: string) => asElementId(s);

function makeLevel(id: string, name: string, elevationMm: number, buildingStory?: boolean): Level {
  return {
    id: eid(id),
    kind: "level",
    version: 1,
    authoredRev: { elevationMm: 1 },
    name,
    elevationMm,
    ...(buildingStory !== undefined ? { buildingStory } : {}),
  };
}

function makeModel(elements: Record<string, BimElement>, revision = 1): ModelState {
  return {
    modelId: "envelope-lint-test",
    revision: asRevision(revision),
    elements: {
      "lvl-1": makeLevel("lvl-1", "Level 1", 0),
      ...elements,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function makeWall(id: string, start: Vec2, end: Vec2, over: Partial<Wall> = {}): Wall {
  return {
    id: eid(id),
    kind: "wall",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "General", discipline: "architecture" },
    start,
    end,
    thickness: 200,
    height: 3000,
    wallType: "EXT-1",
    ...over,
  };
}

function makeSlab(id: string, outline: readonly Vec2[], over: Partial<Slab> = {}): Slab {
  return {
    id: eid(id),
    kind: "slab",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "General", discipline: "architecture" },
    outline,
    thickness: 200,
    ...over,
  };
}

function makeOpening(id: string, hostId: string, offset: number, over: Partial<Opening> = {}): Opening {
  return {
    id: eid(id),
    kind: "opening",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "General", discipline: "architecture" },
    openingType: "window",
    mark: id.toUpperCase(),
    hostId: eid(hostId),
    offset,
    width: 1200,
    height: 1500,
    position: { x: offset, y: 0 },
    ...over,
  };
}

function makeSpace(id: string, over: Partial<Space> = {}): Space {
  return {
    id: eid(id),
    kind: "space",
    version: 1,
    authoredRev: {},
    number: "101",
    name: "Office",
    levelId: eid("lvl-1"),
    bounds: {
      kind: "outline",
      outline: [
        { x: 0, y: 0 },
        { x: 6000, y: 0 },
        { x: 6000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    },
    origin: { kind: "drawn" },
    ceilingHeightMm: 3000,
    ...over,
  };
}

function makeZone(id: string, spaceIds: readonly string[], over: Partial<Zone> = {}): Zone {
  const ids = spaceIds.map(eid);
  return {
    id: eid(id),
    kind: "zone",
    version: 1,
    authoredRev: {},
    name: "Thermal Zone 1",
    purpose: "thermal",
    spaceIds: ids,
    bounds: { kind: "spaces", spaceIds: ids },
    ...over,
  };
}

/** Build a 6 m × 4 m bounded space enclosed by 4 walls (w-s, w-e, w-n, w-w). */
function boundedBoxRoom(
  prefix: string,
  x0: number,
  y0: number,
  w: number,
  h: number,
  opts: {
    readonly wallOver?: Partial<Wall>;
    readonly spaceOver?: Partial<Space>;
    readonly sharedWestWall?: Wall;
  } = {},
): { readonly walls: Record<string, Wall>; readonly space: Space } {
  const p0 = { x: x0, y: y0 };
  const p1 = { x: x0 + w, y: y0 };
  const p2 = { x: x0 + w, y: y0 + h };
  const p3 = { x: x0, y: y0 + h };
  const wS = makeWall(`${prefix}-s`, p0, p1, opts.wallOver);
  const wE = makeWall(`${prefix}-e`, p1, p2, opts.wallOver);
  const wN = makeWall(`${prefix}-n`, p2, p3, opts.wallOver);
  const wW = opts.sharedWestWall ?? makeWall(`${prefix}-w`, p3, p0, opts.wallOver);
  const boundary: readonly BoundaryRef[] = [
    { elementId: wS.id, start: p0, end: p1 },
    { elementId: wE.id, start: p1, end: p2 },
    { elementId: wN.id, start: p2, end: p3 },
    { elementId: wW.id, start: p3, end: p0 },
  ];
  const space = makeSpace(`${prefix}-sp`, {
    number: prefix.toUpperCase(),
    name: `Room ${prefix}`,
    bounds: {
      kind: "bounded",
      levelId: eid("lvl-1"),
      seed: { x: x0 + w / 2, y: y0 + h / 2 },
      outline: [p0, p1, p2, p3],
      boundary,
    },
    ...opts.spaceOver,
  });
  const walls: Record<string, Wall> = { [wS.id]: wS, [wE.id]: wE, [wN.id]: wN };
  if (!opts.sharedWestWall) walls[wW.id] = wW;
  return { walls, space };
}

function checkEnvelope(model: ModelState): Finding[] {
  const engine = new LintEngine(envelopeRules);
  engine.build(model, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG });
}

function byRule(findings: readonly Finding[], ruleId: string): Finding[] {
  return findings.filter((f) => f.rule === ruleId);
}

const OFFICE_USE: SpaceUseRef = { libraryId: "ashrae-90.1", useId: "office_open", name: "Open Office" };

// ---------------------------------------------------------------------------
// Structural & performance invariants

describe("envelopeRules metadata and incremental invariants", () => {
  it("exports all 7 rules with scope === 'element', pack === 'coordination', and its version", () => {
    expect(envelopeRules).toHaveLength(7);
    const ids = envelopeRules.map((r) => r.id);
    expect(ids).toEqual([
      "envelope-non-convex-space",
      "envelope-unclosed-space",
      "envelope-missing-space-height",
      "envelope-missing-thermal-data",
      "envelope-opening-geometry",
      "envelope-opening-past-top",
      "envelope-missing-thermal-zone",
    ]);
    for (const rule of envelopeRules) {
      expect(rule.scope).toBe("element");
      expect(rule.pack).toBe("coordination");
      // Version 2 of the thermal data rule reads what is over a slab and beyond each opening.
      expect(rule.version).toBe(rule.id === "envelope-missing-thermal-data" ? 2 : 1);
      expect(rule.kinds && rule.kinds.length > 0).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 1. envelope-non-convex-space

describe("envelope-non-convex-space", () => {
  const lShapeCcw: readonly Vec2[] = [
    { x: 0, y: 0 },
    { x: 6000, y: 0 },
    { x: 6000, y: 3000 },
    { x: 3000, y: 3000 },
    { x: 3000, y: 6000 },
    { x: 0, y: 6000 },
  ];

  it("detects reflex corners regardless of CCW or CW polygon winding and ignores near-collinear jitter", () => {
    const ccw = detectReflexCorners(lShapeCcw);
    expect(ccw).toHaveLength(1);
    expect(ccw[0]?.point).toEqual({ x: 3000, y: 3000 });
    expect(ccw[0]?.interiorAngleDeg).toBeCloseTo(270, 1);

    const cw = detectReflexCorners([...lShapeCcw].reverse());
    expect(cw).toHaveLength(1);
    expect(cw[0]?.point).toEqual({ x: 3000, y: 3000 });

    // 0.2° inward jitter on a 6 m wall (interior angle = 180.2° <= 180.5°) must not count as reflex
    const nearStraight: readonly Vec2[] = [
      { x: 0, y: 0 },
      { x: 3000, y: 10 }, // ~0.19° inward kink
      { x: 6000, y: 0 },
      { x: 6000, y: 4000 },
      { x: 0, y: 4000 },
    ];
    expect(detectReflexCorners(nearStraight)).toEqual([]);
  });

  it("fires a warning at the reflex corner of an L-shaped space and mentions space_separator & FullExterior", () => {
    const sp = makeSpace("sp-l", {
      number: "102",
      name: "L-Lobby",
      bounds: { kind: "outline", outline: lShapeCcw },
    });
    const hits = byRule(checkEnvelope(makeModel({ "sp-l": sp })), "envelope-non-convex-space");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.severity).toBe("warning");
    expect(hits[0]?.elementIds).toEqual(["sp-l"]);
    expect(hits[0]?.at.level).toBe("Level 1");
    expect(hits[0]?.at.x_ft).toBeCloseTo(3000 / 304.8, 1);
    expect(hits[0]?.at.y_ft).toBeCloseTo(3000 / 304.8, 1);
    expect(hits[0]?.message).toMatch(/1 non-convex corner/i);
    expect(hits[0]?.message).toMatch(/space_separator/);
    expect(hits[0]?.message).toMatch(/FullExterior/);
  });

  it("clears cleanly on a convex rectangular space", () => {
    const sp = makeSpace("sp-rect");
    const hits = byRule(checkEnvelope(makeModel({ "sp-rect": sp })), "envelope-non-convex-space");
    expect(hits).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 2. envelope-unclosed-space

describe("envelope-unclosed-space", () => {
  it("fires a warning at bounds.open.near referencing both the space and culprit element", () => {
    const { walls, space } = boundedBoxRoom("r1", 0, 0, 6000, 4000);
    const openSpace: Space = {
      ...space,
      bounds:
        space.bounds.kind === "bounded"
          ? {
              ...space.bounds,
              open: { near: { x: 6000, y: 2000 }, elementId: eid("r1-e") },
            }
          : space.bounds,
    };
    const model = makeModel({ ...walls, [openSpace.id]: openSpace });
    const hits = byRule(checkEnvelope(model), "envelope-unclosed-space");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.severity).toBe("warning");
    expect(hits[0]?.elementIds).toEqual(["r1-e", "r1-sp"]);
    expect(hits[0]?.at.x_ft).toBeCloseTo(6000 / 304.8, 1);
    expect(hits[0]?.at.y_ft).toBeCloseTo(2000 / 304.8, 1);
    expect(hits[0]?.message).toMatch(/no longer closed/i);
  });

  it("names the wall standing on the room's point, and says to move it", () => {
    const { walls, space } = boundedBoxRoom("r1", 0, 0, 6000, 4000);
    if (space.bounds.kind !== "bounded") throw new Error("not bounded");
    const covered: Space = { ...space, bounds: { ...space.bounds, seed: { x: 6000, y: 2000 }, open: { near: { x: 6000, y: 2000 }, elementId: eid("r1-e") } } };
    const [hit] = byRule(checkEnvelope(makeModel({ ...walls, [covered.id]: covered })), "envelope-unclosed-space");
    expect(hit?.message).toMatch(/wall r1-e covers the point it was placed from\. Move the wall/);
    expect(hit?.fix?.hint).toMatch(/move the wall off the room's point/);
  });

  it("fires a warning for a space with bounds.kind === 'none'", () => {
    const sp = makeSpace("sp-none", { bounds: { kind: "none" }, origin: { kind: "typed" } });
    const hits = byRule(checkEnvelope(makeModel({ "sp-none": sp })), "envelope-unclosed-space");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.severity).toBe("warning");
    expect(hits[0]?.elementIds).toEqual(["sp-none"]);
    expect(hits[0]?.message).toMatch(/no closed boundary outline/i);
  });

  it("fires a warning for a self-intersecting outline space", () => {
    const sp = makeSpace("sp-bowtie", {
      bounds: {
        kind: "outline",
        outline: [
          { x: 0, y: 0 },
          { x: 6000, y: 4000 },
          { x: 6000, y: 0 },
          { x: 0, y: 4000 },
        ],
      },
    });
    const hits = byRule(checkEnvelope(makeModel({ "sp-bowtie": sp })), "envelope-unclosed-space");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toMatch(/crosses itself/i);
  });

  it("does NOT fire on a valid closed drawn-outline space or a closed bounded space", () => {
    const drawn = makeSpace("sp-drawn");
    const { walls, space: bounded } = boundedBoxRoom("r-ok", 0, 0, 6000, 4000);
    const model = makeModel({ ...walls, [drawn.id]: drawn, [bounded.id]: bounded });
    expect(byRule(checkEnvelope(model), "envelope-unclosed-space")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 3. envelope-missing-space-height

describe("envelope-missing-space-height", () => {
  it("fires info when ceilingHeightMm & slabToSlabMm are unset and no higher building story exists (ignoring ROOF datum)", () => {
    const sp = makeSpace("sp-noh", { ceilingHeightMm: undefined, slabToSlabMm: undefined });
    const model = makeModel({
      "lvl-roof": makeLevel("lvl-roof", "ROOF", 4000), // non-story datum by name
      "sp-noh": sp,
    });
    const hits = byRule(checkEnvelope(model), "envelope-missing-space-height");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.severity).toBe("info");
    expect(hits[0]?.elementIds).toEqual(["sp-noh"]);
    expect(hits[0]?.message).toMatch(/ceilingHeightMm|slabToSlabMm/);
  });

  it("clears when ceilingHeightMm or slabToSlabMm is set, or when a higher building-story level exists (including incremental reads: ['level'])", () => {
    const withCeiling = makeSpace("sp-c", { ceilingHeightMm: 2700, slabToSlabMm: undefined });
    const withSlab = makeSpace("sp-s", { ceilingHeightMm: undefined, slabToSlabMm: 3600 });
    expect(byRule(checkEnvelope(makeModel({ "sp-c": withCeiling, "sp-s": withSlab })), "envelope-missing-space-height")).toEqual([]);

    // Incremental check: start with no Level 2 (fires), then add Level 2 via engine.advance + run (clears)
    const sp = makeSpace("sp-inc", { ceilingHeightMm: undefined, slabToSlabMm: undefined });
    const before = makeModel({ "sp-inc": sp }, 1);
    const engine = new LintEngine(envelopeRules);
    engine.build(before, []);
    expect(byRule(engine.check({ config: DEFAULT_LINT_CONFIG }), "envelope-missing-space-height")).toHaveLength(1);

    const lvl2 = makeLevel("lvl-2", "Level 2", 3600, true);
    const after = makeModel({ "sp-inc": sp, "lvl-2": lvl2 }, 2);
    engine.advance(after, ["lvl-2"]);
    const afterFindings = engine.run({ box: null, documents: [], changed: ["lvl-2"] }, { config: DEFAULT_LINT_CONFIG, previous: before });
    expect(byRule(afterFindings, "envelope-missing-space-height")).toEqual([]);
    expect(byRule(engine.check({ config: DEFAULT_LINT_CONFIG }), "envelope-missing-space-height")).toEqual([]);
  });

  it("stays quiet on a space with no geometric footprint", () => {
    const sp = makeSpace("sp-empty", { bounds: { kind: "none" }, ceilingHeightMm: undefined, slabToSlabMm: undefined });
    expect(byRule(checkEnvelope(makeModel({ "sp-empty": sp })), "envelope-missing-space-height")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 4. envelope-missing-thermal-data

describe("envelope-missing-thermal-data", () => {
  it("reports unavailable and stays quiet on pure non-thermal models without spaces or thermal zones", () => {
    const w = makeWall("w-1", { x: 0, y: 0 }, { x: 6000, y: 0 });
    const model = makeModel({ "w-1": w });
    const engine = new LintEngine(envelopeRules);
    engine.build(model, []);
    const avail = engine.availability(DEFAULT_LINT_CONFIG).find((a) => a.rule === "envelope-missing-thermal-data");
    expect(avail?.available).toBe(false);
    expect(avail?.reason).toMatch(/No spaces or thermal zones/i);
    expect(byRule(engine.check({ config: DEFAULT_LINT_CONFIG }), "envelope-missing-thermal-data")).toEqual([]);
  });

  it("flags exterior walls missing material.layer_set, skips interior partitions, and clears when type sets material.layer_set", () => {
    const r1 = boundedBoxRoom("r1", 0, 0, 6000, 4000);
    // Adjacent room sharing r1-e as interior partition
    const sharedWall = r1.walls["r1-e"] as Wall;
    const r2 = boundedBoxRoom("r2", 6000, 0, 6000, 4000, { sharedWestWall: sharedWall });
    const model = makeModel({
      ...r1.walls,
      ...r2.walls,
      [r1.space.id]: r1.space,
      [r2.space.id]: r2.space,
    });
    const hits = byRule(checkEnvelope(model), "envelope-missing-thermal-data");
    const flaggedIds = hits.flatMap((h) => h.elementIds);
    // Exterior walls of both rooms are flagged, shared interior wall r1-e is NOT flagged!
    expect(flaggedIds).toContain("r1-s");
    expect(flaggedIds).toContain("r1-w");
    expect(flaggedIds).toContain("r2-e");
    expect(flaggedIds).not.toContain("r1-e");

    // Assign an element_type carrying material.layer_set to all exterior walls -> clears all findings
    const extWallType: ElementTypeElement = {
      id: eid("wt-ext"),
      kind: "element_type",
      version: 1,
      authoredRev: {},
      name: "Exterior Wall R-20",
      forKinds: ["wall"],
      values: { [MATERIAL_LAYER_SET_KEY]: "layers.ext_wall_r20" },
    };
    const typedWalls: Record<string, BimElement> = { "wt-ext": extWallType };
    for (const [k, w] of Object.entries({ ...r1.walls, ...r2.walls })) {
      typedWalls[k] = { ...w, typeId: eid("wt-ext") };
    }
    const cleanModel = makeModel({ ...typedWalls, [r1.space.id]: r1.space, [r2.space.id]: r2.space });
    expect(byRule(checkEnvelope(cleanModel), "envelope-missing-thermal-data")).toEqual([]);
  });

  it("flags legacy string thermal values on exterior walls (e.g. 'R-20') and checks material.id conductivity via materialOf", () => {
    const { walls, space } = boundedBoxRoom("r1", 0, 0, 6000, 4000, {
      wallOver: { values: { [MATERIAL_LAYER_SET_KEY]: "layers.ext_wall_r20" } },
    });
    const legacyWall: Wall = {
      ...(walls["r1-s"] as Wall),
      values: { r_value: "R-20" },
    };
    const model = makeModel({ ...walls, "r1-s": legacyWall, [space.id]: space });
    const hits = byRule(checkEnvelope(model), "envelope-missing-thermal-data");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.elementIds).toEqual(["r1-s"]);
    expect(hits[0]?.message).toMatch(/legacy text/i);
    expect(hits[0]?.message).toMatch(/R-20/);

    // Material pack test: registered material without thermalConductivityWPerMK fails, with conductivity passes
    const unrated: MaterialDef = { id: "envtest.unrated", name: "Unrated Cladding", color: "#cccccc" };
    const rated: MaterialDef = {
      id: "envtest.concrete",
      name: "Concrete",
      color: "#999999",
      thermalConductivityWPerMK: 1.4,
    };
    const pack = definePack(
      { id: "envtest", name: "Envelope Test Materials", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` },
      [contribute(MATERIAL_POINT, [unrated, rated])],
    );
    withPackSet(PackSet.create([pack]), () => {
      const badMatWall: Wall = { ...(walls["r1-s"] as Wall), values: { [MATERIAL_ID_KEY]: "envtest.unrated" } };
      const badHits = byRule(checkEnvelope(makeModel({ ...walls, "r1-s": badMatWall, [space.id]: space })), "envelope-missing-thermal-data");
      expect(badHits).toHaveLength(1);
      expect(badHits[0]?.elementIds).toEqual(["r1-s"]);

      const goodMatWall: Wall = { ...(walls["r1-s"] as Wall), values: { [MATERIAL_ID_KEY]: "envtest.concrete" } };
      const goodHits = byRule(checkEnvelope(makeModel({ ...walls, "r1-s": goodMatWall, [space.id]: space })), "envelope-missing-thermal-data");
      expect(goodHits).toEqual([]);
    });
  });

  it("flags ground and top/roof slabs missing thermal data while skipping intermediate interior floor slabs", () => {
    const rect: readonly Vec2[] = [
      { x: 0, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 4000 },
      { x: 0, y: 4000 },
    ];
    const lvl2 = makeLevel("lvl-2", "Level 2", 3600, true);
    const roof = makeLevel("lvl-roof", "Roof", 7200, false);
    const sp1 = makeSpace("sp-1", { levelId: eid("lvl-1"), bounds: { kind: "outline", outline: rect } });
    const sp2 = makeSpace("sp-2", { levelId: eid("lvl-2"), bounds: { kind: "outline", outline: rect } });
    const groundSlab = makeSlab("slab-ground", rect, {
      placement: { kind: "area", levelId: eid("lvl-1"), outline: rect, offsetMm: 0, vertical: "top" },
    });
    const midSlab = makeSlab("slab-mid", rect, {
      placement: { kind: "area", levelId: eid("lvl-2"), outline: rect, offsetMm: 0, vertical: "top" },
    });
    const roofSlab = makeSlab("slab-roof", rect, {
      placement: { kind: "area", levelId: eid("lvl-roof"), outline: rect, offsetMm: 0, vertical: "top" },
    });

    const model = makeModel({
      "lvl-2": lvl2,
      "lvl-roof": roof,
      "sp-1": sp1,
      "sp-2": sp2,
      "slab-ground": groundSlab,
      "slab-mid": midSlab,
      "slab-roof": roofSlab,
    });
    const hits = byRule(checkEnvelope(model), "envelope-missing-thermal-data");
    const flagged = hits.flatMap((h) => h.elementIds).sort();
    expect(flagged).toEqual(["slab-ground", "slab-roof"]);

    // Adding material.layer_set to ground and roof slabs clears all findings
    const fixed = makeModel({
      "lvl-2": lvl2,
      "lvl-roof": roof,
      "sp-1": sp1,
      "sp-2": sp2,
      "slab-ground": { ...groundSlab, values: { [MATERIAL_LAYER_SET_KEY]: "layers.slab_on_grade" } },
      "slab-mid": midSlab,
      "slab-roof": { ...roofSlab, values: { [MATERIAL_LAYER_SET_KEY]: "layers.roof_r30" } },
    });
    expect(byRule(checkEnvelope(fixed), "envelope-missing-thermal-data")).toEqual([]);
  });

  it("flags exterior windows with legacy text U-value ('U-0.28') or missing numeric U/SHGC, and clears with numeric u_value + shgc", () => {
    const { walls, space } = boundedBoxRoom("r1", 0, 0, 6000, 4000, {
      wallOver: { values: { [MATERIAL_LAYER_SET_KEY]: "layers.ext_wall_r20" } },
    });

    const legacyWin = makeOpening("win-legacy", "r1-s", 1500, {
      openingType: "window",
      mark: "W-1",
      values: { u_value: "U-0.28", shgc: 0.35 },
    });
    const missingShgcWin = makeOpening("win-noshgc", "r1-s", 3500, {
      openingType: "window",
      mark: "W-2",
      values: { "thermal.u_value": 0.28 },
    });
    const missingDoor = makeOpening("door-ext", "r1-e", 2000, {
      openingType: "door",
      mark: "D-1",
      height: 2100,
    });

    const badModel = makeModel({
      ...walls,
      [space.id]: space,
      "win-legacy": legacyWin,
      "win-noshgc": missingShgcWin,
      "door-ext": missingDoor,
    });
    const hits = byRule(checkEnvelope(badModel), "envelope-missing-thermal-data");
    expect(hits).toHaveLength(3);

    const legacyHit = hits.find((h) => h.elementIds.includes("win-legacy"));
    expect(legacyHit?.severity).toBe("warning");
    expect(legacyHit?.message).toMatch(/legacy text/i);
    expect(legacyHit?.message).toMatch(/U-0\.28/);

    const shgcHit = hits.find((h) => h.elementIds.includes("win-noshgc"));
    expect(shgcHit?.message).toMatch(/SHGC/i);

    const doorHit = hits.find((h) => h.elementIds.includes("door-ext"));
    expect(doorHit?.message).toMatch(/U-factor/i);

    // Fix all three with numeric thermal values -> 0 findings
    const cleanModel = makeModel({
      ...walls,
      [space.id]: space,
      "win-legacy": { ...legacyWin, values: { u_value: 0.28, shgc: 0.35 } },
      "win-noshgc": { ...missingShgcWin, values: { "thermal.u_value": 0.28, "thermal.shgc": 0.32 } },
      "door-ext": { ...missingDoor, values: { u_value: 0.45 } },
    });
    expect(byRule(checkEnvelope(cleanModel), "envelope-missing-thermal-data")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 5. envelope-opening-geometry

describe("envelope-opening-geometry", () => {
  it("flags openings extending past host wall ends and oversized openings extending above flat wall top", () => {
    const wall = makeWall("w-1", { x: 0, y: 0 }, { x: 4000, y: 0 }, { height: 2800 });
    const pastEnd = makeOpening("w-past", "w-1", 3600, { width: 1200, height: 1200 }); // 3000..4200 > 4000
    const tooTall = makeOpening("w-tall", "w-1", 1200, {
      width: 1000,
      height: 2100, // default window sill 900 + 2100 = 3000 > 2800
    });

    const hits = byRule(checkEnvelope(makeModel({ "w-1": wall, "w-past": pastEnd, "w-tall": tooTall })), "envelope-opening-geometry");
    expect(hits).toHaveLength(2);
    for (const h of hits) expect(h.severity).toBe("error");

    expect(hits.find((h) => h.elementIds.includes("w-past"))?.message).toMatch(/extends past/i);
    expect(hits.find((h) => h.elementIds.includes("w-tall"))?.message).toMatch(/extends above/i);

    // Fix both -> 0 findings
    const clean = makeModel({
      "w-1": wall,
      "w-past": { ...pastEnd, offset: 3200 }, // 2600..3800 <= 4000
      "w-tall": { ...tooTall, height: 1800, values: { [OPENING_SILL_KEY]: 900 } }, // 2700 <= 2800
    });
    expect(byRule(checkEnvelope(clean), "envelope-opening-geometry")).toEqual([]);
  });

  it("honors sloped wall.bodyProfile when checking opening head clearance", () => {
    const slopedWall = makeWall("w-slope", { x: 0, y: 0 }, { x: 6000, y: 0 }, {
      height: 3600,
      bodyProfile: [
        { atMm: 0, baseMm: 0, topMm: 3600 },
        { atMm: 6000, baseMm: 0, topMm: 2000 },
      ],
    });
    // At offset 5000, width 1000 -> span [4500, 5500]; wall top at 5500 is 2133.3 mm, while head is 900 + 1500 = 2400 mm
    const lowEndWin = makeOpening("win-low", "w-slope", 5000, { width: 1000, height: 1500 });
    const badHits = byRule(checkEnvelope(makeModel({ "w-slope": slopedWall, "win-low": lowEndWin })), "envelope-opening-geometry");
    expect(badHits).toHaveLength(1);
    expect(badHits[0]?.severity).toBe("error");
    expect(badHits[0]?.elementIds).toEqual(["w-slope", "win-low"]);
    expect(badHits[0]?.message).toMatch(/extends above/i);

    // Move same window to the tall end (offset 1000 -> span [500, 1500], min top = 3200 mm >= 2400 mm) -> clears!
    const tallEndWin = { ...lowEndWin, offset: 1000 };
    expect(byRule(checkEnvelope(makeModel({ "w-slope": slopedWall, "win-low": tallEndWin })), "envelope-opening-geometry")).toEqual([]);
  });

  it("flags overlapping sibling openings on the same host wall and clears when separated or vertically non-overlapping", () => {
    const wall = makeWall("w-1", { x: 0, y: 0 }, { x: 6000, y: 0 }, { height: 3200 });
    const w1 = makeOpening("win-a", "w-1", 2000, { width: 1200, height: 1200 }); // [1400, 2600] x [900, 2100]
    const w2 = makeOpening("win-b", "w-1", 2800, { width: 1200, height: 1200 }); // [2200, 3400] x [900, 2100] -> overlaps!

    const hits = byRule(checkEnvelope(makeModel({ "w-1": wall, "win-a": w1, "win-b": w2 })), "envelope-opening-geometry");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.severity).toBe("error");
    expect(hits[0]?.elementIds).toEqual(["win-a", "win-b"]);
    expect(hits[0]?.message).toMatch(/overlap/i);

    // Separate horizontally so they sit cleanly edge-to-edge ([1400, 2600] and [2600, 3800]) -> clears
    const adjacent = makeModel({
      "w-1": wall,
      "win-a": w1,
      "win-b": { ...w2, offset: 3200 },
    });
    expect(byRule(checkEnvelope(adjacent), "envelope-opening-geometry")).toEqual([]);

    // Transom window stacked vertically above a door at the same horizontal offset -> clears
    const door = makeOpening("door-1", "w-1", 2000, { openingType: "door", width: 1000, height: 2100 }); // [0, 2100]
    const transom = makeOpening("transom-1", "w-1", 2000, {
      openingType: "window",
      width: 1000,
      height: 600,
      values: { [OPENING_SILL_KEY]: 2200 }, // [2200, 2800]
    });
    expect(byRule(checkEnvelope(makeModel({ "w-1": wall, "door-1": door, "transom-1": transom })), "envelope-opening-geometry")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 6. envelope-missing-thermal-zone

describe("envelope-missing-thermal-zone", () => {
  it("stays quiet when the model has no thermal zones yet (even with spaces and non-thermal zones)", () => {
    const sp = makeSpace("sp-1");
    const ventZone = makeZone("z-vent", ["sp-1"], { name: "Vent Zone", purpose: "ventilation" });
    expect(byRule(checkEnvelope(makeModel({ "sp-1": sp, "z-vent": ventZone })), "envelope-missing-thermal-zone")).toEqual([]);
  });

  it("flags spaces outside any thermal zone AND spaces inside a thermal zone that are missing a pinned SpaceUseRef", () => {
    const spNoUse = makeSpace("sp-1", { number: "101", name: "Zone Room", use: undefined });
    const spUnzoned = makeSpace("sp-2", { number: "102", name: "Unzoned Room", use: OFFICE_USE });
    const tz = makeZone("z-th-1", ["sp-1"], { purpose: "thermal" });

    const hits = byRule(checkEnvelope(makeModel({ "sp-1": spNoUse, "sp-2": spUnzoned, "z-th-1": tz })), "envelope-missing-thermal-zone");
    expect(hits).toHaveLength(2);
    for (const h of hits) expect(h.severity).toBe("info");

    const noUseHit = hits.find((h) => h.elementIds.includes("sp-1"));
    expect(noUseHit?.message).toMatch(/SpaceUseRef|space use/i);

    const unzonedHit = hits.find((h) => h.elementIds.includes("sp-2"));
    expect(unzonedHit?.message).toMatch(/not assigned to any thermal zone/i);

    // Fix both: pin use on sp-1 and add sp-2 to thermal zone -> clears cleanly
    const cleanModel = makeModel({
      "sp-1": { ...spNoUse, use: OFFICE_USE },
      "sp-2": spUnzoned,
      "z-th-1": makeZone("z-th-1", ["sp-1", "sp-2"], { purpose: "thermal" }),
    });
    expect(byRule(checkEnvelope(cleanModel), "envelope-missing-thermal-zone")).toEqual([]);
  });
});

it("checks replacement windows for overlap only when they coexist", () => {
  const wall = makeWall("w", { x: 0, y: 0 }, { x: 6000, y: 0 }, { height: 3200 });
  const old = makeOpening("old", "w", 2000, { phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
  const replacement = makeOpening("replacement", "w", 2000, { phaseCreated: "phase-new" });
  const check = (other: Opening) => byRule(checkEnvelope(makeModel({ w: wall, old, replacement: other })), "envelope-opening-geometry");
  expect(check(replacement)).toHaveLength(0);
  expect(check({ ...replacement, phaseCreated: "phase-existing" })).toHaveLength(1);
});
