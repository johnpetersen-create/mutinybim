/**
 * @jest-environment node
 *
 * A storefront's elevation, section, printed 3D view, still and GLB show the bars and glass its plan shows, stopped at
 * the door hosted in it. Before, each of them drew the wall's plain block with a hole in it, and a still made the whole
 * storefront one slab of glass.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, drawView, DEFAULT_SETTINGS, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { elementSolid } from "../../bim-kernel/src/drawing/solids";
import { element, twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

const [DOOR_A, DOOR_B, HEAD, TOP] = [2400, 4200, 2134, 3353];
const CURTAIN = { "architecture.wall_function": "CURTAIN", "material.id": "architecture.curtain_wall_glass" };
type Xy = readonly [number, number];

function wall(m: Log, id: string, a: Xy, b: Xy, values: Record<string, string> = CURTAIN, more: Record<string, unknown> = {}): void {
  m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: TOP }, placement: { kind: "line", start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] } }, values, ...more });
}

function storefront(door = true): Log {
  const m = twoLevels("storefront-drawings");
  wall(m, "w", [0, 0], [7200, 0]);
  if (door) m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "101", hostId: "w", s: 3300, side: 1, size: { widthMm: DOOR_B - DOOR_A, heightMm: HEAD } });
  return m;
}

const VIEWS = {
  elevation: { viewType: "elevation", section: { start: { x: -500, y: -2000 }, end: { x: 7700, y: -2000 }, direction: 1, depthMm: 4000 } },
  // Across the wall, through the glass beside the door.
  section: { viewType: "section", section: { start: { x: 700, y: -1500 }, end: { x: 700, y: 1500 }, direction: 1, depthMm: 500 } },
  // Through the door's first leaf.
  door: { viewType: "section", section: { start: { x: 2850, y: -1500 }, end: { x: 2850, y: 1500 }, direction: 1, depthMm: 500 } },
} as const;

/** The view's linework at 1:1, in the view's own coordinates (mm). */
function drawn(m: Log, kind: keyof typeof VIEWS, props: Record<string, unknown> = {}): Primitive[] {
  const head = m.head;
  const { viewType, section } = VIEWS[kind];
  m.ok({ type: "create_view", viewId: "v", name: "V", viewType, crop: { min: { x: -1000, y: -500 }, max: { x: 9000, y: 5000 } }, props: { section, scale: 1, ...props } });
  const view = element(m.head, "v");
  if (view.kind !== "view") throw new Error("not a view");
  const prims: Primitive[] = [];
  drawView(prims, [], m.head, view, { center: { x: 0, y: 0 }, size: { x: 40000, y: 40000 }, scale: 1, modelCenter: { x: 0, y: 0 } });
  m.head = head;
  return prims;
}

type Line = Extract<Primitive, { kind: "line" }>;
const linesOf = (prims: readonly Primitive[]): Line[] => prims.flatMap((p) => (p.kind === "line" ? [p] : []));
/** The longest upright line at this distance along the wall (the elevation starts 500 mm before it). */
const uprightAt = (prims: readonly Primitive[], s: number): number =>
  Math.max(0, ...linesOf(prims).flatMap((l) => (Math.abs(l.a.x - s - 500) < 1 && Math.abs(l.b.x - s - 500) < 1 ? [Math.abs(l.a.y - l.b.y)] : [])));

describe("a storefront in elevation and section", () => {
  it("draws jambs beside the door, bars between, a bar over its head, and no wall lines in the doorway", () => {
    const g = drawn(storefront(), "elevation");
    for (const s of [DOOR_A - 55, DOOR_B + 55]) expect(uprightAt(g, s)).toBeGreaterThan(1000);
    const level = linesOf(g).filter((l) => Math.abs(l.a.y - l.b.y) < 0.5).map((l) => ({ z: Math.round(-l.a.y), a: Math.min(l.a.x, l.b.x) - 500, b: Math.max(l.a.x, l.b.x) - 500 }));
    // The bottom track runs beside the door and stops at it; the head bar crosses over it.
    expect(level.some((l) => l.z === 70 && l.b <= DOOR_A)).toBe(true);
    expect(level.some((l) => l.z === 70 && l.a < DOOR_B - 60 && l.b > DOOR_A + 60)).toBe(false);
    expect(level.some((l) => l.z === HEAD + 55 && l.a < 3000 && l.b > 3600)).toBe(true);
  });

  it("draws the door's bottom rail at its set height in both", () => {
    const m = storefront();
    const railTop = (kind: "elevation" | "door", mm: number) =>
      linesOf(drawn(m, kind)).some((l) => Math.abs(l.a.y - l.b.y) < 0.5 && Math.abs(-l.a.y - mm) < 0.5 && Math.abs(l.a.x - l.b.x) > 15);
    for (const kind of ["elevation", "door"] as const) expect([railTop(kind, 120), railTop(kind, 255)]).toEqual([true, false]);
    m.ok({ type: "set_element_values", elementIds: ["d"], values: { "architecture.door_bottom_rail_mm": 255 } });
    for (const kind of ["elevation", "door"] as const) expect([railTop(kind, 120), railTop(kind, 255)]).toEqual([false, true]);
  });

  it("stays the plain block at coarse detail", () => {
    const coarse = drawn(storefront(), "elevation", { detailLevel: "coarse" });
    expect(uprightAt(coarse, DOOR_A - 55)).toBe(0);
    expect(uprightAt(coarse, 0)).toBeGreaterThan(3000);
    // And for one category, on a view that shows everything else in full.
    const walls = drawn(storefront(), "elevation", { categoryOverrides: { walls: { detailLevel: "coarse" } } });
    expect(uprightAt(walls, DOOR_A - 55)).toBe(0);
  });

  it("frames the door only in a phase where it stands", () => {
    const phased = (door: boolean) => {
      const m = storefront(door);
      m.ok({ type: "set_element_phases", ids: ["w"], phaseCreated: "phase-existing" });
      if (door) m.ok({ type: "set_element_phases", ids: ["d"], phaseCreated: "phase-new" });
      return m;
    };
    expect(drawn(phased(true), "elevation", { phaseId: "phase-existing" })).toEqual(drawn(phased(false), "elevation", { phaseId: "phase-existing" }));
    expect(uprightAt(drawn(phased(true), "elevation", { phaseId: "phase-new" }), DOOR_A - 55)).toBeGreaterThan(1000);
  });

  it("cuts the tracks and rail at the frame's depth and the glass thin between them", () => {
    const g = linesOf(drawn(storefront(), "section"));
    const width = (z: number) => {
      const at = g.filter((l) => Math.abs(l.a.x - l.b.x) < 0.5 && Math.min(-l.a.y, -l.b.y) < z && Math.max(-l.a.y, -l.b.y) > z && Math.abs(l.a.x - 1500) < 100).map((l) => l.a.x);
      return Math.max(...at) - Math.min(...at);
    };
    expect(Math.round(width(35))).toBe(127);
    expect(Math.round(width(2400))).toBe(127);
    // Past the glass the jamb beyond shows at full depth, so read the glass's own faces.
    const glass = g.filter((l) => Math.abs(Math.abs(l.a.x - 1500) - 9) < 0.5 && Math.abs(l.a.x - l.b.x) < 0.5);
    expect(glass.length).toBeGreaterThanOrEqual(4);
  });
});

/** Highest and lowest point of an element's drawn body near a plan x. */
function heights(model: ModelState, id: string, from: number, to: number): Xy {
  const zs = (elementSolid(model, element(model, id), 0)?.pieces ?? []).flatMap((p) => [...p.r0, ...p.r1]).flatMap((q) => (q.x >= from && q.x <= to ? [q.z] : []));
  return [Math.min(...zs), Math.max(...zs)];
}

describe("a storefront's body", () => {
  it("follows a sloped top, with no bar or glass above it", () => {
    const m = storefront(false);
    const w = element(m.head, "w");
    const model: ModelState = { ...m.head, elements: { ...m.head.elements, w: { ...w, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3600 }, { atMm: 7200, baseMm: 0, topMm: 2200 }] } as typeof w } };
    const topAt = (x: number) => 3600 - (1400 * x) / 7200;
    const points = (elementSolid(model, element(model, "w"), 0)?.pieces ?? []).flatMap((p) => [...p.r0, ...p.r1]);
    expect(points.length).toBeGreaterThan(100);
    for (const q of points) {
      expect(q.z).toBeLessThanOrEqual(topAt(q.x) + 0.01);
      expect(q.z).toBeGreaterThanOrEqual(-0.01);
    }
    expect(Math.round(heights(model, "w", -1, 1)[1])).toBe(3600);
    expect(Math.round(heights(model, "w", 7199, 7201)[1])).toBe(2200);
  });

  it("meets another storefront at a corner with no gap and no overlap", () => {
    const m = storefront(false);
    wall(m, "side", [7200, 0], [7200, 5000]);
    const corner = (id: string) => (elementSolid(m.head, element(m.head, id), 0)?.pieces ?? []).flatMap((p) => p.r0).filter((q) => Math.abs(q.x - 7200) < 64 && Math.abs(q.y) < 64).map((q) => `${Math.round(q.x * 10) / 10},${Math.round(q.y * 10) / 10}`);
    const shared = new Set(corner("w").filter((q) => corner("side").includes(q)));
    // Both end uprights finish on the mitre, from the inside corner to the outside one.
    expect([...shared].sort()).toEqual(["7136.5,63.5", "7263.5,-63.5"]);
  });
});

describe("a storefront in a still or GLB", () => {
  const scene = (m: Log, ids: readonly string[]) => extractExportScene(m.head, { kind: "elements", ids: ids.map(asElementId) }, { separatePartMaterials: true, centerAtOrigin: false });
  /** Triangles of one element by the name of their material. */
  const finishes = (m: Log, id: string): { name: string; triangles: number; seeThrough: boolean }[] => {
    const s = scene(m, [id]);
    const node = s.nodes[0];
    if (!node) throw new Error(`no node for ${id}`);
    const groups = node.materialGroups ?? [{ materialIndex: node.materialIndex, indexCount: node.indices.length }];
    return groups.map((g) => ({ name: s.materials[g.materialIndex]?.name ?? "", triangles: g.indexCount / 3, seeThrough: s.materials[g.materialIndex]?.alphaMode === "BLEND" }));
  };

  it("keeps the bars in the mullion's material and the glass see-through", () => {
    const parts = finishes(storefront(), "w");
    expect(parts).toHaveLength(2);
    expect(parts.filter((p) => p.seeThrough)).toHaveLength(1);
    const bars = parts.find((p) => !p.seeThrough);
    expect(bars?.name).toMatch(/bronze/i);
    expect(bars?.triangles).toBeGreaterThan(100);
  });

  it("makes a window's pane see-through and its frame solid", () => {
    const m = storefront(false);
    m.ok({ type: "create_element_type", typeId: "t", name: "Window", forKinds: ["opening"], values: {} });
    m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", typeId: "t", hostId: "w", s: 3300, side: 1, size: { widthMm: 1200, heightMm: 1200 }, values: { "opening.sill_mm": 900 } });
    expect(finishes(m, "win").map((p) => p.seeThrough).sort()).toEqual([false, true]);
  });

  it("leaves a plain wall one block in its own material", () => {
    const m = twoLevels("plain");
    wall(m, "w", [0, 0], [7200, 0], {});
    expect(m.head.settings).toEqual(DEFAULT_SETTINGS);
    expect(finishes(m, "w")).toHaveLength(1);
  });
});
