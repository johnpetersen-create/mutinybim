/**
 * @jest-environment node
 *
 * A ceiling plan looks up, so where its cut passes through a door or window it sees the wall over the head: thin lines
 * along both faces between the jambs. Before this it left a blank gap, which reads as an opening to the wall's top.
 */
import { buildViewScene, paperToModel, planGraphicsContext, type ModelState, type Vec2 } from "../src";
import { lineJoinPlanGraphics } from "../src/joins/plan";
import { MATERIAL_POINT } from "../src/materials";
import { contribute, definePack, PackSet, withModelStatePacks, withPackSet } from "../src/packs";
import { twoLevels, type Log } from "./a13a-fixtures";

/** A 200 mm wall, 3 m high, 6 m east along y = 0, with a plain opening from 1050 to 1950 along it. */
function wallWith(opening: { readonly sillMm?: number; readonly heightMm: number }): Log {
  const m = twoLevels("ceiling-plan-headers");
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], closed: false, size: { thicknessMm: 200, heightMm: 3000 } });
  m.ok({ type: "create_hosted", elementId: "o", kind: "opening", openingType: "opening", hostId: "w-1", s: 1500, side: 1, size: { widthMm: 900, heightMm: opening.heightMm }, values: { "opening.sill_mm": opening.sillMm ?? 0 } });
  return m;
}

type Line = readonly [number, number, number, number];
const round = (v: number) => Math.round(v * 10) / 10 + 0;

/** Lines along the wall's faces, in model mm, west end first: the thin ones, or the heavy ones of the cut wall. */
function onFaces(m: ModelState, pen: "thin" | "cut"): Line[] {
  return withModelStatePacks(m, () => {
    const { scene, frame } = buildViewScene(m, "v");
    return scene.primitives.flatMap((p): Line[] => {
      if (p.kind !== "line" || (p.pen === "thin") !== (pen === "thin")) return [];
      const [a, b] = [paperToModel(frame, p.a), paperToModel(frame, p.b)].sort((q, r) => q.x - r.x) as [Vec2, Vec2];
      const line: Line = [round(a.x), round(a.y), round(b.x), round(b.y)];
      return line[1] === line[3] && Math.abs(line[1]) === 100 ? [line] : [];
    }).sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  });
}

function view(m: Log, viewType: "ceiling_plan" | "floor_plan", props: Readonly<Record<string, unknown>> = {}): Log {
  m.ok({ type: "create_view", viewId: "v", name: "View", viewType, crop: { min: { x: -500, y: -1000 }, max: { x: 6500, y: 1000 } }, props: { level: "Level 1", scale: 50, ...props } });
  return m;
}

const HEADER: readonly Line[] = [[1050, -100, 1950, -100], [1050, 100, 1950, 100]];
const BROKEN: readonly Line[] = [[0, -100, 1050, -100], [1950, -100, 6000, -100], [0, 100, 1050, 100], [1950, 100, 6000, 100]];

describe("the wall over an opening in a ceiling plan", () => {
  it("draws thin lines between the jambs on both faces, the cut faces still broken", () => {
    const m = view(wallWith({ heightMm: 2100 }), "ceiling_plan");
    expect(onFaces(m.head, "thin")).toEqual(HEADER);
    expect(onFaces(m.head, "cut")).toEqual(BROKEN);
  });

  it("does the same where the view sets its own cut below the head", () => {
    expect(onFaces(view(wallWith({ sillMm: 900, heightMm: 1500 }), "ceiling_plan", { cutHeightMm: 2200 }).head, "thin")).toEqual(HEADER);
  });

  it("leaves the gap blank where the opening reaches the wall's top", () => {
    const m = view(wallWith({ heightMm: 3000 }), "ceiling_plan");
    expect(onFaces(m.head, "thin")).toEqual([]);
    expect(onFaces(m.head, "cut")).toEqual(BROKEN);
  });

  it("draws the wall whole, with no thin lines, where the cut is over the head", () => {
    const m = view(wallWith({ heightMm: 2100 }), "ceiling_plan", { cutHeightMm: 2400 });
    expect(onFaces(m.head, "thin")).toEqual([]);
    expect(onFaces(m.head, "cut")).toEqual([[0, -100, 6000, -100], [0, 100, 6000, 100]]);
  });

  it("under a sloped top, draws only the stretch with wall over the head", () => {
    const m = view(wallWith({ heightMm: 2100 }), "ceiling_plan");
    const wall = m.head.elements["w-1"];
    if (wall?.kind !== "wall") throw new Error("not a wall");
    // The top rises 1 in 3 and passes the 2100 head at 1500, halfway along the opening.
    const sloped = { ...m.head, elements: { ...m.head.elements, "w-1": { ...wall, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 1600 }, { atMm: 6000, baseMm: 0, topMm: 3600 }] } } };
    expect(onFaces(sloped, "thin")).toEqual([[1500, -100, 1950, -100], [1500, 100, 1950, 100]]);
  });

  it("leaves floor plans, which look down, as they were", () => {
    const m = view(wallWith({ heightMm: 2100 }), "floor_plan");
    expect(onFaces(m.head, "thin")).toEqual([]);
    expect(onFaces(m.head, "cut")).toEqual(BROKEN);
  });

  it("does the same over an opening in a storefront, on the faces of its frame", () => {
    const glass = definePack({ id: "zz", name: "ZZ glass", version: "1.0.0", kernel: "^1.11.0" }, [
      contribute(MATERIAL_POINT, [{ id: "zz.glass", name: "Glass", category: "glazing", color: "#cde8f5", roughness: 0.1, metalness: 0, pattern: "glass" }]),
    ]);
    const across = (headMm: number, lookingUp: boolean) => withPackSet(PackSet.create([glass]), () => {
      const m = twoLevels("ceiling-plan-storefront");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 100, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, values: { "material.id": "zz.glass" } });
      m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3000, side: 1, size: { widthMm: 1800, heightMm: headMm } });
      const wall = m.head.elements["w"];
      if (!wall) throw new Error("no wall");
      const drawn = lineJoinPlanGraphics(wall, planGraphicsContext(m.head, { scale: 50, levelId: "L1", detail: "fine", drawing: "view", lookingUp })) ?? [];
      return drawn.flatMap((g) => (g.form === "line" && g.a.x > 2000 && g.b.x < 4000 ? [[g.pen, round(g.a.x), round(g.a.y), round(g.b.x), round(g.b.y)]] : []));
    });
    // The frame is 84 % of the wall's 100 mm.
    expect(across(2100, true)).toEqual([["thin", 2100, 42, 3900, 42], ["thin", 2100, -42, 3900, -42]]);
    expect(across(3000, true)).toEqual([]);
    expect(across(2100, false)).toEqual([]);
  });
});
