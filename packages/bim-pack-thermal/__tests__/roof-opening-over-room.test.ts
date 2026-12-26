// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A room under a roof with an opening over the room's middle. The room is
 * still under the roof that is left, so its height, its top surface and the
 * energy export all read that roof. Only an opening as big as the room
 * unroofs it.
 *
 * Before, a few fixed points stood for the room. A 6 m opening over the middle
 * of a 10 m room held them all, and the room read as unroofed with 64 m² of
 * roof over it.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { extractModelAnalyticalBoundaries, resolveSpaceVerticalBounds, type ModelState, type Space, type Vec2 } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { compileModelToEpJson } from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const ROOM = rect(0, 0, 10_000, 10_000);
/** An L, 10 x 10 m less its 6 x 6 m north-east corner. */
const L_ROOM: Vec2[] = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 4000 }, { x: 4000, y: 4000 }, { x: 4000, y: 10_000 }, { x: 0, y: 10_000 }];
/** The roof's underside, off every level so only the roof itself can give it. */
const UNDERSIDE = 2743;

/** One drawn room, walls round it, and a roof of R-7 over it. */
function room(outline: readonly Vec2[], roof: readonly Vec2[], holes: readonly (readonly Vec2[])[], more: (m: Log) => void = () => {}): ModelState {
  const m = twoLevels("opening-over-room");
  outline.forEach((start, i) => m.ok({
    type: "create_element", kind: "wall", elementId: `w${i}`, levelId: "L1",
    placement: { kind: "line", start, end: outline[(i + 1) % outline.length]! }, size: { thicknessMm: 200, heightMm: 2500 },
  }));
  m.ok({ type: "create_space", spaces: [{ spaceId: "room", levelId: "L1", outline: [...outline], number: "101", name: "Studio" }] });
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L1", size: { thicknessMm: 200 },
    placement: { kind: "area", outline: [...roof], holes: holes.map((h) => [...h]) }, values: { "architecture.base_offset_mm": UNDERSIDE, "thermal.r_value": 7 },
  });
  more(m);
  return m.head;
}

/** What the room's height, its top surface and the energy export each say is over it. */
function over(model: ModelState) {
  const bounds = resolveSpaceVerticalBounds(model, model.elements.room as Space);
  const tops = extractModelAnalyticalBoundaries(model).spaces.flatMap((s) => s.surfaces).filter((s) => s.category === "roof" || s.category === "ceiling");
  const surfaces = Object.values(compileModelToEpJson(model).epJson["BuildingSurface:Detailed"] as Record<string, { surface_type: string; construction_name: string }>);
  return {
    height: bounds.hasRoofAbove ? bounds.heightMm : null,
    roofId: bounds.roofElementId,
    surface: [...new Set(tops.map((s) => s.sourceElementId))],
    areaM2: Math.round(tops.reduce((sum, s) => sum + s.grossAreaM2, 0) * 1000) / 1000,
    exported: [...new Set(surfaces.filter((s) => s.surface_type === "Roof").map((s) => s.construction_name))],
  };
}

describe("a roof opening over the middle of a room", () => {
  const roofed = (areaM2: number) => ({ height: UNDERSIDE, roofId: "roof", surface: ["roof"], areaM2, exported: over(room(ROOM, ROOM, [])).exported });

  it("is read from the roof itself when nothing is cut", () => {
    const uncut = over(room(ROOM, ROOM, []));
    expect(uncut).toEqual(roofed(100));
    expect(uncut.exported).toHaveLength(1);
  });

  it("leaves a square room under the 64 m² of roof around a 6 m opening", () => {
    expect(over(room(ROOM, ROOM, [rect(2000, 2000, 8000, 8000)]))).toEqual(roofed(100));
  });

  it("leaves a concave room under its roof", () => {
    // Over all but the ends of both arms, so the room's middle and points near it are open.
    expect(over(room(L_ROOM, ROOM, [rect(500, 500, 9000, 9000)]))).toEqual(roofed(64));
  });

  it("keeps the roof's own insulation when a ceiling under it sets the room's height", () => {
    const m = room(ROOM, ROOM, [rect(2000, 2000, 8000, 8000)], (log) => log.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "act", levelId: "L1", outline: ROOM, heightMm: 2400 }] }));
    expect(over(m)).toEqual({ ...roofed(100), height: 2400 });
  });

  it.each([
    ["bigger than the room", rect(-500, -500, 10_500, 10_500)],
    ["the size of the room, to a rounding", rect(0.4, 0.4, 9999.6, 9999.6)],
  ])("unroofs the room when the opening is %s", (_, hole) => {
    const open = over(room(ROOM, rect(-2000, -2000, 12_000, 12_000), [hole]));
    expect(open).toMatchObject({ height: null, surface: [undefined], areaM2: 100 });
    expect(open.roofId).toBeUndefined();
    expect(open.exported).not.toEqual(roofed(100).exported);
  });
});
