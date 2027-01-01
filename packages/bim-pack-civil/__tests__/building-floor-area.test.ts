/**
 * @jest-environment node
 *
 * Gross floor area, the floor area ratio and the site plan's building label
 * count the floors people use: not the roof deck over them, and not the pads at
 * the doors. The model is synthetic: a 10 m x 5 m building on a 20 m x 20 m lot.
 */
import { discoverBuildingGeometry } from "../src/site-zoning";
import { DEFAULT_SETTINGS, executeCommand, planPrintedText, withUpgradePolicy, type Command, type ElementId, type ModelState, type Primitive, type Revision, type ViewElement, type ViewGraphicsContext } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK, CIVIL_SITE_GRAPHICS_ROW, SITE_LAYOUT_CLASS, evaluateSiteStatistics, evaluateSweptPath } from "../src";
import { buildingSlabs } from "../src/building-floors";

const SQFT_PER_M2 = 1e6 / (304.8 * 304.8);
const SET = PackSet.create([CIVIL_PACK]);

type Pt = readonly [number, number];
const box = ([x0, y0]: Pt, [x1, y1]: Pt) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const slab = (elementId: string, min: Pt, max: Pt, more: { readonly offsetMm?: number; readonly levelId?: string; readonly discipline?: string } = {}): Command =>
  ({
    type: "create_element",
    elementId,
    levelId: more.levelId ?? "L1",
    kind: "slab",
    ...(more.discipline ? { discipline: more.discipline } : {}),
    placement: { kind: "area", outline: box(min, max) },
    ...(more.offsetMm ? { baseOffsetMm: more.offsetMm } : {}),
    size: { thicknessMm: 150 },
  }) as Command;
const walls = (prefix: string, [x0, y0]: Pt, [x1, y1]: Pt, height: number, levelId = "L1", offsetMm = 0): Command[] => {
  const c = box([x0, y0], [x1, y1]);
  return c.map((start, i) => ({
    type: "create_element", elementId: `${prefix}-${i}`, levelId, kind: "wall",
    placement: { kind: "line", start, end: c[(i + 1) % 4]! },
    size: { heightMm: height, thicknessMm: 200 },
    ...(offsetMm ? { baseOffsetMm: offsetMm } : {}),
  }) as Command);
};
const space = (spaceId: string, levelId: string, min: Pt, max: Pt): Command =>
  ({ type: "create_space", spaces: [{ spaceId, number: spaceId, name: "Open floor", levelId, outline: box(min, max) }] }) as Command;

function build(...cmds: Command[]): ModelState {
  let m: ModelState = { modelId: "floor-area", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const lot: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_zone", zoneId: "lot", name: "Lot", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "L1", outline: box([-5000, -10000], [15000, 10000]) } },
  ];
  withPackSet(SET, () => withUpgradePolicy(() => true, () => {
    for (const cmd of [...lot, ...cmds]) {
      const res = executeCommand(m, cmd);
      if (!res.ok) throw new Error(`${cmd.type}: ${res.error.code} ${res.error.message}`);
      m = res.model;
    }
  }));
  return m;
}

const areas = (m: ModelState) => withPackSet(SET, () => {
  const s = evaluateSiteStatistics(m);
  const m2 = (sf: number): number => Math.round((sf / SQFT_PER_M2) * 10) / 10;
  return { floor: m2(s.totalGfaSqFt), footprint: m2(s.buildingFootprintSqFt), walks: m2(s.imperviousBreakdown.sidewalkSqFt), impervious: m2(s.imperviousBreakdown.totalImperviousSqFt), far: Math.round(s.providedFar * 1000) / 1000 };
});

function sitePlan(m: ModelState): { readonly texts: string[]; readonly masks: number } {
  const hints = { mode: "site_plan" as const, showLegend: false, showMetesAndBounds: false };
  const view: ViewElement = {
    id: "v" as ElementId, version: 1, authoredRev: {}, kind: "view", name: "Site", viewType: "floor_plan",
    cropMin: { x: -5000, y: -10000 }, cropMax: { x: 15000, y: 10000 },
    props: { level: "L1", discipline: "civil", civilSite: hints },
  };
  const prims: Primitive[] = [];
  const ctx: ViewGraphicsContext = { model: m, view, shown: new Map(), toPaper: (p) => ({ x: 200 + p.x / 100, y: 150 - p.y / 100 }), scale: 100, window: { min: { x: 0, y: 0 }, max: { x: 400, y: 300 } }, prims };
  withPackSet(SET, () => CIVIL_SITE_GRAPHICS_ROW.draw(ctx, hints));
  return {
    texts: prims.flatMap((p) => (p.kind === "text" ? [p.text] : [])),
    masks: prims.filter((p) => p.kind === "fill" && p.color === "#f8fafc").length,
  };
}

const FLOOR = slab("floor", [0, 0], [10000, 5000]);
const DECK = slab("deck", [0, 0], [10000, 5000], { offsetMm: 4000, discipline: "structure" });
const PAD = slab("pad", [4000, -1100], [5000, -100]);
const SHELL = walls("w", [0, 0], [10000, 5000], 3500);

describe("the building area of a site plan", () => {
  it("counts one plain floor slab (control)", () => {
    expect(areas(build(FLOOR))).toMatchObject({ floor: 50, footprint: 50, far: 0.125 });
  });

  // The walls around such a corner used to be searched for without end, so a regression shows as a hung run.
  it("finishes when a slab has a corner stored without coordinates, and still tells the floor from the roof deck", () => {
    const m = build(FLOOR, DECK, ...SHELL, slab("damaged", [2000, 1000], [6000, 3000]));
    const sound = m.elements["damaged"];
    if (sound?.kind !== "slab") throw new Error("no slab");
    const damaged = { ...sound, outline: JSON.parse('[{"x":2000,"y":1000},{"x":6000,"y":1000},{"x":6000,"y":3000},[1]]') };
    const { floors } = withPackSet(SET, () => buildingSlabs({ elements: { ...m.elements, damaged } }));
    expect(floors.map((s) => s.id)).toContain("floor");
    expect(floors.map((s) => s.id)).not.toContain("deck");
  });

  it("leaves out a roof deck drawn high above the same level", () => {
    expect(areas(build(FLOOR, DECK))).toMatchObject({ floor: 50, footprint: 50, far: 0.125 });
  });

  it("leaves out the deck and a door pad, keeps the pad as paving, and prints the floor's area", () => {
    const m = build(FLOOR, DECK, PAD, ...SHELL);
    expect(areas(m)).toEqual({ floor: 50, footprint: 50, walks: 1, impervious: 51, far: 0.125 });
    const { texts, masks } = sitePlan(m);
    expect(texts).toContain("PROPOSED BUILDING");
    expect(texts.filter((t) => t.includes("GFA"))).toEqual([expect.stringMatching(/^538(\.\d+)? .*GFA/)]);
    expect(masks).toBe(1);
  });

  it("distinguishes a pad with isolated walls in all four directions from an enclosed bay", () => {
    const wall = (elementId: string, [x, y]: Pt, [x1, y1]: Pt): Command => ({
      type: "create_element", elementId, levelId: "L1", kind: "wall",
      placement: { kind: "line", start: { x, y }, end: { x: x1, y: y1 } },
      size: { heightMm: 3500, thicknessMm: 200 },
    });
    const outside = build(FLOOR, DECK, PAD, ...SHELL,
      wall("west", [0, -1100], [0, -100]),
      wall("east", [10000, -1100], [10000, -100]),
      wall("south", [4000, -6000], [5000, -6000]));
    expect(areas(outside)).toEqual({ floor: 50, footprint: 50, walks: 1, impervious: 51, far: 0.125 });
    expect(sitePlan(outside).masks).toBe(1);

    const inside = build(FLOOR, DECK, PAD, ...SHELL, ...walls("bay", [3500, -1600], [5500, -100], 3500));
    expect(areas(inside)).toMatchObject({ floor: 51, footprint: 51, walks: 0, impervious: 51 });
    expect(sitePlan(inside).masks).toBe(2);
  });

  it("still counts a small slab as walled in when its middle is inside a wall", () => {
    const across = { type: "create_element", elementId: "across", levelId: "L1", kind: "wall", placement: { kind: "line", start: { x: 4500, y: -1600 }, end: { x: 4500, y: -100 } }, size: { heightMm: 3500, thicknessMm: 200 } } as Command;
    const m = build(FLOOR, slab("base", [4400, -700], [4600, -500]), ...SHELL, ...walls("bay", [3500, -1600], [5500, -100], 3500), across);
    expect(withPackSet(SET, () => buildingSlabs(m)).floors.map((s) => s.id)).toContain("base");
  });

  it("leaves out a roof deck on a level of its own, even with a parapet around it", () => {
    const deck = slab("deck", [0, 0], [10000, 5000], { levelId: "L2" });
    expect(areas(build(FLOOR, ...SHELL, deck)).floor).toBe(50);
    expect(areas(build(FLOOR, ...SHELL, deck, ...walls("p", [0, 0], [10000, 5000], 900, "L2"))).floor).toBe(50);
  });

  it("still counts upper floors in use, and one with a roof or another floor over it (control)", () => {
    const second = slab("second", [0, 0], [10000, 5000], { levelId: "L2" });
    expect(areas(build(FLOOR, ...SHELL, second, ...walls("u", [0, 0], [10000, 5000], 3500, "L2")))).toMatchObject({ floor: 100, footprint: 50, far: 0.25 });
    expect(areas(build(FLOOR, ...SHELL, second, space("open", "L2", [200, 200], [9800, 4800]))).floor).toBe(100);
    expect(areas(build(FLOOR, ...SHELL, second, slab("deck", [0, 0], [10000, 5000], { levelId: "L2", offsetMm: 4000 }))).floor).toBe(100);
  });

  it("counts a mezzanine with a room on it, and every bay of a floor poured in strips (control)", () => {
    const mezzanine = slab("mezzanine", [0, 0], [4000, 5000], { offsetMm: 2800 });
    expect(areas(build(FLOOR, ...SHELL, mezzanine, ...walls("m", [0, 0], [4000, 5000], 2400, "L1", 2800))).floor).toBe(70);
    const strips = [0, 1, 2, 3, 4].map((i) => slab(`strip-${i}`, [i * 2000, 1000], [(i + 1) * 2000, 4000]));
    expect(areas(build(...strips, ...SHELL)).floor).toBe(30);
  });

  it("counts a wing or another building drawn only as slabs beside one with walls (control)", () => {
    const wing = slab("wing", [0, 5000], [6000, 8000]);
    const other = slab("other", [12000, 0], [14000, 2000]);
    expect(areas(build(FLOOR, ...SHELL, wing, other, PAD))).toMatchObject({ floor: 72, footprint: 72, walks: 1 });
  });

  // `stored` is a slab's outline as a damaged file holds it. The commands refuse such a corner.
  function damage(m: ModelState, id: string, stored: string): ModelState {
    const sound = m.elements[id];
    if (sound?.kind !== "slab") throw new Error(`no slab ${id}`);
    return { ...m, elements: Object.assign({ ...m.elements }, { [id]: { ...sound, outline: JSON.parse(stored) } }) };
  }
  const statistics = (m: ModelState) => withPackSet(SET, () => evaluateSiteStatistics(m));

  describe.each([["without coordinates", "[1]"], ["stored as null", "null"], ["with one coordinate", '{"x":2000,"y":null}']])("a slab with a corner %s", (_, corner) => {
    const m = damage(build(FLOOR, DECK, ...SHELL, slab("damaged", [2000, 1000], [6000, 3000])), "damaged", `[{"x":2000,"y":1000},{"x":6000,"y":1000},{"x":6000,"y":3000},${corner}]`);

    it("leaves the sound floor's area as the least there is, still tells the deck from the floor, and passes nothing", () => {
      expect(withPackSet(SET, () => buildingSlabs(m)).floors.map((s) => s.id)).toEqual(["floor", "damaged"]);
      expect(areas(m)).toMatchObject({ floor: 50, footprint: 50, far: 0.125 });
      const geometry = withPackSet(SET, () => discoverBuildingGeometry(m));
      expect(geometry.groundFootprints.find((fp) => fp.elementId === "damaged")?.outline).toEqual([
        { x: 2000, y: 1000 }, { x: 6000, y: 1000 }, { x: 6000, y: 3000 },
      ]);
      const s = statistics(m);
      expect(s.unmeasured).toEqual([{ id: "damaged", name: "damaged", kind: "slab" }]);
      expect(s.scope).toMatchObject({ far: false, impervious: false });
      expect(s.overallPass).toBe(false);
    });

    it("draws the sound floor on the site plan and says the area is incomplete", () => {
      const { texts, masks } = sitePlan(m);
      expect(texts.filter((t) => t.includes("GFA"))).toEqual([expect.stringMatching(/538(\.\d+)? .*GFA \(INCOMPLETE\)/)]);
      expect(masks).toBe(1);
    });
  });

  it("still leaves out the roof deck when the floor under it is the damaged one", () => {
    const m = damage(build(FLOOR, DECK, ...SHELL), "floor", '[{"x":0,"y":0},{"x":10000,"y":0},{"x":10000,"y":5000},null]');
    expect(areas(m)).toMatchObject({ floor: 0, footprint: 0 });
    expect(statistics(m).unmeasured).toEqual([{ id: "floor", name: "floor", kind: "slab" }]);
  });

  // A deck on its own level is told from an upper floor by what the kernel finds over it, and that search indexes every slab.
  describe.each([["null", null], ["undefined", undefined], ["without coordinates", {}]])("a slab with a whole corner stored as %s, under a deck on its own level", (_, corner) => {
    const deck = slab("deck", [0, 0], [10000, 5000], { levelId: "L2" });
    const missing = (m: ModelState, id: string): ModelState => {
      const sound = m.elements[id];
      if (sound?.kind !== "slab") throw new Error(`no slab ${id}`);
      return { ...m, elements: Object.assign({ ...m.elements }, { [id]: { ...sound, outline: [...sound.outline.slice(0, 3), corner] } }) };
    };

    it("draws the site plan and still leaves out the deck", () => {
      const m = missing(build(FLOOR, deck, ...SHELL, slab("damaged", [2000, 1000], [6000, 3000])), "damaged");
      const { texts, masks } = sitePlan(m);
      expect(texts.filter((t) => t.includes("GFA"))).toEqual([expect.stringMatching(/538(\.\d+)? .*GFA \(INCOMPLETE\)/)]);
      expect(masks).toBe(1);
      expect(areas(m)).toMatchObject({ floor: 50, footprint: 50, far: 0.125 });
      expect(statistics(m).unmeasured).toEqual([{ id: "damaged", name: "damaged", kind: "slab" }]);
    });

    it("draws the site plan when the damaged slab is the floor, or paving outside the building", () => {
      const floor = missing(build(FLOOR, deck, ...SHELL), "floor");
      expect(sitePlan(floor).masks).toBe(0);
      expect(areas(floor).floor).toBe(0);
      const paving = missing(build(FLOOR, deck, ...SHELL, slab("paving", [0, -6000], [10000, -2000], { discipline: "civil" })), "paving");
      expect(sitePlan(paving).masks).toBe(1);
      expect(areas(paving).floor).toBe(50);
    });

    it("uses an intact placement to cover a deck where the three remaining corners would not", () => {
      // The deck midpoint (5000, 2500) lies outside the triangle of the first three corners.
      const cover = slab("cover", [0, 0], [15000, 3600], { levelId: "L2", offsetMm: 4000 });
      const m = missing(build(FLOOR, deck, ...SHELL, cover), "cover");
      expect(areas(m)).toMatchObject({ floor: 100, footprint: 50 });
      // Run the complete plan renderer both away from the damage and on the cover's own level.
      for (const level of ["L1", "L2"]) {
        const view: ViewElement = {
          id: "v" as ElementId, version: 1, authoredRev: {}, kind: "view", name: "Site", viewType: "floor_plan",
          cropMin: { x: -5000, y: -10000 }, cropMax: { x: 15000, y: 10000 }, props: { level, discipline: "civil", civilSite: { mode: "site_plan" } },
        };
        expect(withPackSet(SET, () => planPrintedText({ ...m, elements: { ...m.elements, v: view } }, view)).map((t) => t.text)).toContain("PROPOSED BUILDING");
      }
    });

    it("leaves the deck out when neither record describes the cover", () => {
      // Here the same midpoint lies inside the triangle. Closing it would invent a floor.
      const cover = slab("cover", [0, 0], [9000, 10000], { levelId: "L2", offsetMm: 4000 });
      const m = missing(build(FLOOR, deck, ...SHELL, cover), "cover");
      const el = m.elements["cover"];
      if (el?.kind !== "slab" || el.placement?.kind !== "area") throw new Error("Missing cover");
      const broken = { ...el, placement: { ...el.placement, outline: el.outline } };
      const both = { ...m, elements: { ...m.elements, cover: broken } };
      expect(areas(both)).toMatchObject({ floor: 50, footprint: 50 });
      expect(statistics(both).unmeasured).toEqual([{ id: "cover", name: "cover", kind: "slab" }]);
    });

    it("checks a vehicle path over damaged paving, and says it could not read all of it", () => {
      const m = missing(build(FLOOR, deck, ...SHELL, slab("site-slab-paving", [-4000, -8000], [14000, -2000])), "site-slab-paving");
      const swept = withPackSet(SET, () => evaluateSweptPath(m, { centerlineFt: [{ xFt: 0, yFt: -20 }, { xFt: 30, yFt: -20 }] }));
      expect(swept.checked?.solids).toMatchObject({ raised: 0, unread: 1 });
    });

    it("reports the stored edges of a raised damaged slab in a truck's way, and says when it could not read the rest", () => {
      const curb = ([x0, y0]: Pt, [x1, y1]: Pt) => {
        const m = missing(build(slab("site-slab-curb", [x0, y0], [x1, y1], { offsetMm: 150 })), "site-slab-curb");
        const el = m.elements["site-slab-curb"];
        if (el?.kind !== "slab" || el.placement?.kind !== "area") throw new Error("no slab");
        const both = { ...el, placement: { ...el.placement, outline: el.outline } };
        return withPackSet(SET, () => evaluateSweptPath({ ...m, elements: { ...m.elements, "site-slab-curb": both } }, { centerlineFt: [{ xFt: 0, yFt: 0 }, { xFt: 30, yFt: 0 }] }));
      };
      expect(curb([3000, 600], [4000, 1100]).conflicts.map((c) => c.obstacleId)).toEqual(["site-slab-curb"]);
      // Its other corners are clear of the truck, but the missing one may not be.
      const beside = curb([3000, 3000], [4000, 4000]);
      expect(beside.conflicts).toEqual([]);
      expect(beside.checked?.solids.unread).toBe(1);
    });
  });

  it("keeps a ramp edge's height when its low corner survives only in the placement", () => {
    const m = build(slab("site-slab-curb", [3000, 600], [3500, 1100]));
    const curb = m.elements["site-slab-curb"];
    if (curb?.kind !== "slab" || curb.placement?.kind !== "area") throw new Error("Missing curb");
    const placement = { ...curb.placement, slope: { directionDeg: 315, rise: 0.1 } };
    const damaged = curb.outline.slice();
    delete damaged[3];
    for (const outline of [curb.outline, damaged]) {
      const model = { ...m, elements: { ...m.elements, [curb.id]: { ...curb, outline, placement } } };
      const path = withPackSet(SET, () => evaluateSweptPath(model, { centerlineFt: [{ xFt: 0, yFt: 0 }, { xFt: 30, yFt: 0 }] }));
      // At (3500, 600) the step is 70.7 mm. Dropping the low corner halves it below the 50.8 mm limit.
      expect(path.conflicts).toMatchObject([{ obstacleId: curb.id, raisedMm: 70.7 }]);
    }
  });

  it("does not use a damaged higher slab to mask a measured curb in a truck path", () => {
    const curb = slab("site-slab-curb", [3000, 600], [4000, 1100], { offsetMm: 150 });
    const path = (m: ModelState) => withPackSet(SET, () => evaluateSweptPath(m, { centerlineFt: [{ xFt: 0, yFt: 0 }, { xFt: 30, yFt: 0 }] }));
    expect(path(build(curb)).conflicts.map((c) => c.obstacleId)).toEqual(["site-slab-curb"]);
    const m = build(curb, slab("site-slab-high", [-50000, -10000], [50000, 100000], { offsetMm: 300 }));
    const high = m.elements["site-slab-high"];
    if (high?.kind !== "slab" || high.placement?.kind !== "area") throw new Error("Missing high slab");
    const sparse = high.outline.slice(0, 3);
    sparse.length = 4;
    const missingSecond = high.outline.slice();
    delete missingSecond[1];
    for (const outline of [[...high.outline.slice(0, 3), null], sparse, missingSecond]) {
      const broken = { ...high, outline, placement: { ...high.placement, outline } };
      const checked = path({ ...m, elements: Object.assign({ ...m.elements }, { [high.id]: broken }) });
      expect(checked.conflicts.map((c) => c.obstacleId)).toEqual(["site-slab-curb"]);
      expect(checked.checked?.solids).toMatchObject({ raised: 1, unread: 1 });
    }
  });

  it("retains the lower pavement when a higher slab has an unreadable opening", () => {
    const m = build(
      slab("site-slab-curb", [3000, 600], [4000, 1100], { offsetMm: 250 }),
      slab("site-slab-low", [-50000, -10000], [50000, 100000], { offsetMm: 100 }),
      slab("site-slab-high", [-50000, -10000], [50000, 100000], { offsetMm: 300 }),
    );
    const high = m.elements["site-slab-high"];
    if (high?.kind !== "slab" || high.placement?.kind !== "area") throw new Error("Missing high slab");
    const hole = box([-20000, -5000], [30000, 5000]);
    delete hole[1];
    const damaged = { ...high, placement: { ...high.placement, holes: [box([1000, 8000], [2000, 9000]), hole] } };
    const model = { ...m, elements: { ...m.elements, [high.id]: damaged } };
    const path = withPackSet(SET, () => evaluateSweptPath(model, { centerlineFt: [{ xFt: 0, yFt: 0 }, { xFt: 30, yFt: 0 }] }));
    expect(path.conflicts).toMatchObject([{ obstacleId: "site-slab-curb", raisedMm: 150 }]);
    expect(path.checked?.solids).toMatchObject({ raised: 1, unread: 1, heightsFrom: ["slab"] });
  });

  it("counts every slab of a model that has only slabs so far (control)", () => {
    expect(areas(build(FLOOR, PAD, slab("wing", [12000, 0], [15000, 5000]))).floor).toBe(66);
    expect(areas(build(slab("raised", [0, 0], [10000, 5000], { offsetMm: 1300 }))).floor).toBe(50);
  });

  it("sorts a model's slabs once for every sheet and vehicle path that asks, and again after an edit", () => {
    const m = build(FLOOR, DECK, PAD, ...SHELL);
    const sort = (model: ModelState) => withPackSet(SET, () => buildingSlabs(model));
    const first = sort(m);
    expect(first.floors.map((s) => s.id)).toEqual(["floor"]);
    expect(first.pads.map((s) => s.id)).toEqual(["pad"]);
    expect(sort(m)).toBe(first); // each slab traces the walls around it, so a second sort is the cost

    const edited = withPackSet(SET, () => withUpgradePolicy(() => true, () => executeCommand(m, slab("wing", [12000, 0], [15000, 5000]))));
    if (!edited.ok) throw new Error(edited.error.message);
    expect(sort(edited.model).floors.map((s) => s.id)).toEqual(["floor", "wing"]);
    expect(sort(m)).toBe(first);
  });
});
