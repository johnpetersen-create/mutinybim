/**
 * @jest-environment node
 *
 * A cut wall draws the joints between its material layers: thin lines in a fine-detail plan or section at 1:50 or
 * larger, the first layer on the face `material.exterior_side` names, stopping at openings and at joined ends.
 *
 * Before this, no drawing read a wall's layer set: every view below printed the same linework with and without one.
 */
import { buildSheetBaseScene, buildViewScene, paperToModel, type ModelState, type Vec2 } from "../src";
import { withModelStatePacks } from "../src/packs";
import { twoLevels, type Log } from "./a13a-fixtures";

const THICKNESS = 300;
const MATERIAL = { type: "material", category: "masonry", color: "#999999" } as const;
/** 100 brick, 50 cavity, 150 block: joints 100 and 150 in from the exterior face. */
const CAVITY = [100, 50, 150] as const;

function saveSet(m: Log, id: string, thicknesses: readonly number[]): void {
  const materials = ["project.brick", "project.cavity", "project.block"];
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id, name: id, layers: thicknesses.map((thicknessMm, i) => ({ materialId: materials[i % 3], thicknessMm })) } });
}

/** A chain of walls through `points` on Level 1, drawn 3 m high. */
function walls(points: readonly Vec2[], values: Readonly<Record<string, string>> = {}): Log {
  const m = twoLevels("wall-layer-joints");
  for (const word of ["brick", "cavity", "block"]) m.ok({ type: "save_catalog_entry", entry: { ...MATERIAL, id: `project.${word}`, name: word } });
  saveSet(m, "project.cavity_wall", CAVITY);
  saveSet(m, "project.partition", [100, 100, 100]);
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points, closed: false, size: { thicknessMm: THICKNESS, heightMm: 3000 } });
  if (Object.keys(values).length > 0) m.ok({ type: "set_element_values", elementIds: points.slice(1).map((_, i) => `w-${i + 1}`), values });
  return m;
}

const STRAIGHT = [{ x: 0, y: 0 }, { x: 6000, y: 0 }];
const LEFT = { "material.layer_set": "project.cavity_wall", "material.exterior_side": "left" };
const RIGHT = { "material.layer_set": "project.cavity_wall", "material.exterior_side": "right" };

type Line = readonly [number, number, number, number];
const round = (v: number) => Math.round(v * 10) / 10 + 0;

/** Every thin line a view prints, in model mm (a section's: along the cut, elevation), each low end first. */
function thinLines(m: ModelState, viewId: string): Line[] {
  return withModelStatePacks(m, () => {
    const { scene, frame } = buildViewScene(m, viewId);
    return scene.primitives.flatMap((p): Line[] => {
      if (p.kind !== "line" || p.pen !== "thin" || p.dash) return [];
      const [a, b] = [paperToModel(frame, p.a), paperToModel(frame, p.b)].sort((q, r) => q.x - r.x || q.y - r.y) as [Vec2, Vec2];
      return [[round(a.x), round(a.y), round(b.x), round(b.y)]];
    }).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  });
}

function plan(m: Log, props: Readonly<Record<string, unknown>> = {}): Line[] {
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -1000, y: -5000 }, max: { x: 8000, y: 2000 } }, props: { level: "Level 1", scale: 20, detailLevel: "fine", ...props } });
  return thinLines(m.head, "plan");
}

/** A section across the wall at `x`, looking along it; along the cut, the wall's centre line is at 1000 and its left face at 1150. */
function section(m: Log, x: number, props: Readonly<Record<string, unknown>> = {}): Line[] {
  m.ok({ type: "create_view", viewId: "cut", name: "Cut", viewType: "section", crop: { min: { x: 0, y: -500 }, max: { x: 2000, y: 3500 } }, props: { scale: 20, detailLevel: "fine", section: { start: { x, y: -1000 }, end: { x, y: 1000 }, direction: 1, depthMm: 100 }, ...props } });
  // Inside the wall: its level lines and faces beyond are not joints.
  return thinLines(m.head, "cut").filter((l) => l[0] === l[2] && l[0] > 850 && l[0] < 1150);
}

describe("material layer joints in plan", () => {
  it("draws each joint at its own depth from the face the first layer is on", () => {
    // The wall runs east, so its left face is north, at y = 150.
    expect(plan(walls(STRAIGHT, LEFT))).toEqual([[0, 0, 6000, 0], [0, 50, 6000, 50]]);
    expect(plan(walls(STRAIGHT, RIGHT))).toEqual([[0, -50, 6000, -50], [0, 0, 6000, 0]]);
  });

  it("reads the layers and the side a wall takes from its type", () => {
    const m = walls(STRAIGHT);
    m.ok({ type: "create_element_type", typeId: "t", name: "Cavity wall", forKinds: ["wall"], values: LEFT });
    m.ok({ type: "set_element_type", elementIds: ["w-1"], typeId: "t" });
    expect(plan(m)).toEqual([[0, 0, 6000, 0], [0, 50, 6000, 50]]);
  });

  it("stops at an opening's jambs", () => {
    const m = walls(STRAIGHT, LEFT);
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "opening", hostId: "w-1", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    const joints = plan(m).filter((l) => l[1] === l[3] && (l[1] === 0 || l[1] === 50));
    expect(joints.filter((l) => l[1] === 50)).toEqual([[0, 50, 1050, 50], [1950, 50, 6000, 50]]);
    expect(joints.filter((l) => l[0] < 1950 && l[2] > 1050 && l[1] === 50)).toEqual([]);
  });

  it("cuts the wall and its layer lines at the plan's actual height through a high window", () => {
    const at = (cutHeightMm: number) => {
      const m = walls(STRAIGHT, LEFT);
      m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "opening", hostId: "w-1", s: 3000, side: 1,
        size: { widthMm: 1200, heightMm: 600 }, values: { "opening.sill_mm": 1800 } });
      return plan(m, { cutHeightMm }).filter(l => l[1] === 50 && l[3] === 50);
    };
    expect(at(1700)).toEqual([[0, 50, 6000, 50]]);
    expect(at(2000)).toEqual([[0, 50, 2400, 50], [3600, 50, 6000, 50]]);
    expect(at(2500)).toEqual([[0, 50, 6000, 50]]);
  });

  it("keeps architectural openings in a default reflected ceiling plan and honors its explicit wall cut", () => {
    const m = walls(STRAIGHT, LEFT);
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "opening", hostId: "w-1", s: 1500, side: 1,
      size: { widthMm: 900, heightMm: 2100 }, values: { "opening.sill_mm": 0 } });
    m.ok({ type: "create_hosted", elementId: "high", kind: "opening", openingType: "opening", hostId: "w-1", s: 4500, side: 1,
      size: { widthMm: 1200, heightMm: 600 }, values: { "opening.sill_mm": 1800 } });
    const at = (viewId: string, cutHeightMm?: number) => {
      m.ok({ type: "create_view", viewId, name: viewId, viewType: "ceiling_plan", crop: { min: { x: -500, y: -500 }, max: { x: 6500, y: 500 } },
        props: { level: "Level 1", scale: 20, detailLevel: "fine", ...(cutHeightMm === undefined ? {} : { cutHeightMm }) } });
      return thinLines(m.head, viewId).filter(l => l[1] === 50 && l[3] === 50);
    };
    expect(at("default-rcp")).toEqual([[0, 50, 1050, 50], [1950, 50, 6000, 50]]);
    expect(at("high-rcp", 2200)).toEqual([[0, 50, 3900, 50], [5100, 50, 6000, 50]]);
    expect(at("above-rcp", 2600)).toEqual([[0, 50, 6000, 50]]);
  });

  it("does not show a cut joint where only the top of the wall is visible", () => {
    expect(plan(walls(STRAIGHT, LEFT), { cutHeightMm: 3200 })).toEqual([]);
    const m = walls(STRAIGHT, LEFT);
    plan(m);
    const wall = m.head.elements["w-1"];
    if (wall?.kind !== "wall") throw Error("missing wall");
    const bodyProfile = [{ atMm: 0, baseMm: 0, topMm: 500 }, { atMm: 6000, baseMm: 0, topMm: 2500 }];
    const withSlope = { ...m.head, elements: { ...m.head.elements, [wall.id]: { ...wall, bodyProfile } } };
    // Default 1219.2 mm cut meets the rising wall at (1219.2 - 500) * 3.
    expect(thinLines(withSlope, "plan")).toEqual([[2157.6, 0, 6000, 0], [2157.6, 50, 6000, 50]]);
  });

  it("uses only standing walls and openings to trim layer joints in plans and sections", () => {
    const m = walls([...STRAIGHT, { x: 6000, y: -4000 }], RIGHT);
    m.ok({ type: "set_element_phases", ids: ["w-1"], phaseCreated: "phase-existing" });
    m.ok({ type: "set_element_phases", ids: ["w-2"], phaseCreated: "phase-new" });
    m.ok({ type: "create_hosted", elementId: "high", kind: "opening", openingType: "opening", hostId: "w-1", s: 3000, side: 1,
      size: { widthMm: 1200, heightMm: 600 }, values: { "opening.sill_mm": 1800 } });
    m.ok({ type: "set_element_phases", ids: ["high"], phaseCreated: "phase-new" });
    const existing = { phaseId: "phase-existing", phaseFilterId: "pf-all" };
    expect(plan(m, { ...existing, cutHeightMm: 2000 })).toEqual([[0, -50, 6000, -50], [0, 0, 6000, 0]]);
    // The future miter would stop the inside joint at 5950. An existing-phase cut at 5975 still crosses it.
    expect(section(m, 5975, existing)).toContainEqual([950, 0, 950, 3000]);
  });

  it("keeps the physical layer side when both the wall and the exterior direction are reversed", () => {
    expect(plan(walls([...STRAIGHT].reverse(), RIGHT), { scale: 48 })).toEqual(plan(walls(STRAIGHT, LEFT), { scale: 48 }));
  });

  it("turns a mitred corner: both walls' joints meet on the miter", () => {
    // East, then south: left (exterior) is the outside of the corner.
    const lines = plan(walls([{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: -4000 }], LEFT));
    expect(lines).toEqual([[0, 0, 6000, 0], [0, 50, 6050, 50], [6000, -4000, 6000, 0], [6050, -4000, 6050, 50]]);
  });

  it("stops a teeing wall's joints on the face it meets, and runs the through wall's past it", () => {
    const m = walls(STRAIGHT, LEFT);
    m.ok({ type: "create_elements", idPrefix: "s", kind: "wall", levelId: "L1", points: [{ x: 3000, y: 0 }, { x: 3000, y: -4000 }], closed: false, size: { thicknessMm: THICKNESS, heightMm: 3000 } });
    m.ok({ type: "set_element_values", elementIds: ["s-1"], values: LEFT });
    expect(plan(m)).toEqual([[0, 0, 6000, 0], [0, 50, 6000, 50], [3000, -4000, 3000, -150], [3050, -4000, 3050, -150]]);
  });

  it("leaves coarse and medium views, and small scales, as they were", () => {
    for (const props of [{ detailLevel: undefined }, { detailLevel: "medium" }, { detailLevel: "coarse" }, { scale: 96 }, { scale: 100 }]) expect(plan(walls(STRAIGHT, LEFT), props)).toEqual([]);
    expect(plan(walls(STRAIGHT, LEFT), { scale: 50 })).toHaveLength(2);
  });

  it("follows the walls category's own detail level, either way", () => {
    expect(plan(walls(STRAIGHT, LEFT), { detailLevel: "medium", categoryOverrides: { walls: { detailLevel: "fine" } } })).toHaveLength(2);
    expect(plan(walls(STRAIGHT, LEFT), { categoryOverrides: { walls: { detailLevel: "medium" } } })).toEqual([]);
  });

  it("leaves out a joint that would print on top of the line before it", () => {
    const m = walls(STRAIGHT, LEFT);
    // 12 mm of board each side is 0.24 mm on paper at 1:50, and 1.2 mm at 1:10.
    saveSet(m, "project.boarded", [12, 276, 12]);
    m.ok({ type: "set_element_values", elementIds: ["w-1"], values: { "material.layer_set": "project.boarded" } });
    const at = (scale: number) => { m.ok({ type: "create_view", viewId: `p${scale}`, name: `P${scale}`, viewType: "floor_plan", crop: { min: { x: -500, y: -500 }, max: { x: 6500, y: 500 } }, props: { level: "Level 1", scale, detailLevel: "fine" } }); return thinLines(m.head, `p${scale}`).map((l) => l[1]); };
    expect(at(50)).toEqual([]);
    expect(at(10)).toEqual([-138, 138]);
  });

  it("draws no guess: none without a side (unless the layers read the same both ways), and none that don't fit the wall", () => {
    expect(plan(walls(STRAIGHT, { "material.layer_set": "project.cavity_wall" }))).toEqual([]);
    expect(plan(walls(STRAIGHT, { "material.layer_set": "project.partition" }))).toEqual([[0, -50, 6000, -50], [0, 50, 6000, 50]]);
    const thin = walls(STRAIGHT, LEFT);
    saveSet(thin, "project.short", [100, 160]);
    thin.ok({ type: "set_element_values", elementIds: ["w-1"], values: { "material.layer_set": "project.short" } });
    expect(plan(thin)).toEqual([]);
    expect(plan(walls(STRAIGHT))).toEqual([]);
  });
});

describe("a sheet already drawn", () => {
  it("redraws its joints when the layer set changes", () => {
    const m = walls(STRAIGHT, LEFT);
    plan(m);
    m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "Plan", discipline: "architecture" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "plan", center: { x: 400, y: 300 } });
    const thin = () => withModelStatePacks(m.head, () => JSON.stringify(buildSheetBaseScene(m.head, "s", { projectName: "Test" }).primitives.filter((p) => p.kind === "line" && p.pen === "thin")));
    const before = thin();
    saveSet(m, "project.cavity_wall", [150, 50, 100]);
    expect(thin()).not.toBe(before);
  });
});

describe("material layer joints in section", () => {
  it("draws each joint the height of the cut wall, in the same order as the plan", () => {
    // Left of an east-running wall is north: further along this cut.
    expect(section(walls(STRAIGHT, LEFT), 3000)).toEqual([[1000, 0, 1000, 3000], [1050, 0, 1050, 3000]]);
    expect(section(walls(STRAIGHT, RIGHT), 3000)).toEqual([[950, 0, 950, 3000], [1000, 0, 1000, 3000]]);
  });

  it("leaves an opening clear, under its sill and over its head only", () => {
    const m = walls(STRAIGHT, LEFT);
    m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "opening", hostId: "w-1", s: 3000, side: 1, size: { widthMm: 1200, heightMm: 1200 }, values: { "opening.sill_mm": 900 } });
    expect(section(m, 3000).filter((l) => l[0] === 1050)).toEqual([[1050, 0, 1050, 900], [1050, 2100, 1050, 3000]]);
  });

  it("prints the joints over the cut fill, not under it", () => {
    const m = walls(STRAIGHT, LEFT);
    section(m, 3000);
    const { scene, frame } = withModelStatePacks(m.head, () => buildViewScene(m.head, "cut"));
    const lastPoche = scene.primitives.map((p) => p.kind === "fill" && p.grey > 0.5 && p.grey < 0.9).lastIndexOf(true);
    const joints = scene.primitives.flatMap((p, i) => (p.kind === "line" && p.pen === "thin" && [1000, 1050].includes(round(paperToModel(frame, p.a).x)) && p.a.x === p.b.x ? [i] : []));
    expect(lastPoche).toBeGreaterThan(-1);
    expect(joints).toHaveLength(2);
    expect(Math.min(...joints)).toBeGreaterThan(lastPoche);
  });

  it("draws none at medium detail or a small scale, or where the cut runs along the wall", () => {
    expect(section(walls(STRAIGHT, LEFT), 3000, { detailLevel: "medium" })).toEqual([]);
    expect(section(walls(STRAIGHT, LEFT), 3000, { scale: 96 })).toEqual([]);
    expect(section(walls(STRAIGHT, LEFT), 3000, { detailLevel: "medium", categoryOverrides: { walls: { detailLevel: "fine" } } })).toHaveLength(2);
    const m = walls(STRAIGHT, LEFT);
    m.ok({ type: "create_view", viewId: "along", name: "Along", viewType: "section", crop: { min: { x: -500, y: -500 }, max: { x: 6500, y: 3500 } }, props: { scale: 20, detailLevel: "fine", section: { start: { x: -1000, y: 20 }, end: { x: 7000, y: 20 }, direction: 1, depthMm: 100 } } });
    const plain = walls(STRAIGHT);
    plain.ok({ type: "create_view", viewId: "along", name: "Along", viewType: "section", crop: { min: { x: -500, y: -500 }, max: { x: 6500, y: 3500 } }, props: { scale: 20, detailLevel: "fine", section: { start: { x: -1000, y: 20 }, end: { x: 7000, y: 20 }, direction: 1, depthMm: 100 } } });
    expect(thinLines(m.head, "along")).toEqual(thinLines(plain.head, "along"));
  });
});
