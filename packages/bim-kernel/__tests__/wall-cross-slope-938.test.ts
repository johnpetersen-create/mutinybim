/**
 * @jest-environment node
 *
 * Cross-thickness sloped wall top (`WallBodyPoint.leftTopMm` / `rightTopMm`, Issue #938):
 * verifies agreement across 3D solids, section cuts, plan cuts, volume/area QTO,
 * room finish takeoff, and opening height validation.
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  hostElevation,
  hostSolidBlocks,
  measureElement,
  OPENING_SILL_KEY,
  roomWallFinishes,
  wallProfileAt,
  wallProfileHasCrossSlope,
  withUpgradePolicy,
  type BimElement,
  type ModelState,
  type Opening,
  type Space,
  type Wall,
} from "../src";
import { elementSolid } from "../src/drawing/solids";
import { projectSolid, sectionProjector } from "../src/drawing/projection";
import { outsideWallCut, voidAboveWallTop } from "../src/hosting/voids";

const LEVEL_ID = asElementId("L1");
const WALL_ID = asElementId("w-eaves");
const DOOR_ID = asElementId("d-1");
const WIN_ID = asElementId("win-1");

/** BasicHouse-style 6000 x 540 mm eaves wall: right face 2535 mm, left face 2400 mm, centerline 2467.5 mm. */
function eavesModel(withOpenings = false): ModelState {
  const level: BimElement = {
    id: LEVEL_ID,
    version: 0,
    authoredRev: {},
    kind: "level",
    name: "Level 1",
    elevationMm: 0,
    buildingStory: true,
  };
  const wall: Wall = {
    id: WALL_ID,
    version: 0,
    authoredRev: {},
    partition: { discipline: "architecture", level: "Level 1", zone: "Z1" },
    kind: "wall",
    start: { x: 0, y: 0 },
    end: { x: 6000, y: 0 },
    thickness: 540,
    height: 2535,
    wallType: "Eaves wall",
    bodyProfile: [
      { atMm: 0, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
      { atMm: 6000, baseMm: 0, topMm: 2467.5, leftTopMm: 2400, rightTopMm: 2535 },
    ],
  };
  const elements: Record<string, BimElement> = { [LEVEL_ID]: level, [WALL_ID]: wall };
  if (withOpenings) {
    const door: Opening = {
      id: DOOR_ID,
      version: 0,
      authoredRev: {},
      partition: { discipline: "architecture", level: "Level 1", zone: "Z1" },
      kind: "opening",
      openingType: "door",
      mark: "D1",
      hostId: WALL_ID,
      offset: 1500,
      width: 900,
      height: 2100,
      position: { x: 1500, y: 0 },
    };
    const win: Opening = {
      id: WIN_ID,
      version: 0,
      authoredRev: {},
      partition: { discipline: "architecture", level: "Level 1", zone: "Z1" },
      kind: "opening",
      openingType: "window",
      mark: "W1",
      hostId: WALL_ID,
      offset: 4000,
      width: 1200,
      height: 1200,
      position: { x: 4000, y: 0 },
      values: { [OPENING_SILL_KEY]: 900 },
    };
    elements[DOOR_ID] = door;
    elements[WIN_ID] = win;
  }
  return { modelId: "wall-cross-slope-938", revision: asRevision(1), elements, connections: [], settings: DEFAULT_SETTINGS };
}

describe("cross-thickness sloped wall top (Issue #938)", () => {
  it("reports cross-slope helpers and preserves exact face top heights in 3D solids without tilting window sills", () => {
    const model = eavesModel(true);
    const wall = model.elements[WALL_ID] as Wall;
    expect(wallProfileHasCrossSlope(wall.bodyProfile)).toBe(true);
    expect(wallProfileAt(wall.bodyProfile ?? [], 3000)).toEqual({
      baseMm: 0,
      topMm: 2467.5,
      leftTopMm: 2400,
      rightTopMm: 2535,
    });
    // hostElevation defers to hostSolidBlocks so 3D renderers never flatten the beveled top.
    expect(hostElevation(model.elements, wall, wall.height, wall.bodyProfile)).toBeNull();
    const blocks = hostSolidBlocks(model.elements, wall, wall.height, wall.bodyProfile);
    expect(blocks).not.toBeNull();

    const solid = elementSolid(model, wall, 0);
    expect(solid).not.toBeNull();
    const pieces = solid?.pieces ?? [];
    expect(pieces.length).toBeGreaterThanOrEqual(4);

    // Every top-edge vertex on the right face (y = -270) is 2535 mm; on the left face (y = +270) is 2400 mm.
    const topPieces = pieces.filter((p) => p.r1.some((q) => q.z > 2200));
    expect(topPieces.length).toBeGreaterThan(0);
    for (const p of topPieces) {
      for (const q of p.r1) {
        if (Math.abs(q.y - -270) < 0.1) expect(q.z).toBeCloseTo(2535, 3);
        if (Math.abs(q.y - 270) < 0.1) expect(q.z).toBeCloseTo(2400, 3);
      }
    }
    // The piece under the window sill (x in [3400, 4600], top at 900 mm) stays flat across both faces.
    const sillPiece = pieces.find((p) => p.r1.every((q) => Math.abs(q.z - 900) < 1));
    expect(sillPiece).toBeDefined();
    for (const q of sillPiece?.r1 ?? []) expect(q.z).toBeCloseTo(900, 3);
    // The header above the window has a flat bottom at 2100 mm and sloped top (2535 right, 2400 left).
    const headerPiece = pieces.find((p) => p.r0.every((q) => Math.abs(q.z - 2100) < 1) && p.r1.some((q) => q.z > 2300));
    expect(headerPiece).toBeDefined();
    for (const q of headerPiece?.r0 ?? []) expect(q.z).toBeCloseTo(2100, 3);
    for (const q of headerPiece?.r1 ?? []) {
      if (Math.abs(q.y - -270) < 0.1) expect(q.z).toBeCloseTo(2535, 3);
      if (Math.abs(q.y - 270) < 0.1) expect(q.z).toBeCloseTo(2400, 3);
    }
  });

  it("cuts a sloped trapezoid in a transverse section view and honours plan cut height across both faces", () => {
    const model = eavesModel(false);
    const wall = model.elements[WALL_ID] as Wall;
    // Plan cut checks: below both faces (1219), between faces (2450), above both faces (2600).
    expect(outsideWallCut(wall, 1219)).toEqual([]);
    expect(outsideWallCut(wall, 2450)).toEqual([]);
    expect(outsideWallCut(wall, 2600).length).toBeGreaterThan(0);

    // Transverse section cutting across the wall at x = 3000 from y = -1000 to y = +1000.
    const solid = elementSolid(model, wall, 0);
    expect(solid).not.toBeNull();
    const proj = projectSolid(solid!, sectionProjector({ x: 3000, y: -1000 }, { x: 3000, y: 1000 }, 1, 1000));
    const cutYs = proj.cuts
      .flatMap((poly) => poly)
      .map((p) => p.v)
      .filter((y) => y > 2200);
    expect(cutYs.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...cutYs)).toBeCloseTo(2400, 1);
    expect(Math.max(...cutYs)).toBeCloseTo(2535, 1);
  });

  it("computes exact wall volume, net face area, and per-face room finish areas", () => {
    const bare = eavesModel(false);
    const bareWall = bare.elements[WALL_ID] as Wall;
    const bareQto = measureElement(bare.elements, bareWall)?.values ?? {};
    // Gross centerline area = 6.0 * (2.400 + 2.535)/2 = 14.805 m², volume = 14.805 * 0.54 = 7.9947 m³.
    expect(bareQto["qto.area_gross"]).toBeCloseTo(14.805, 4);
    expect(bareQto["qto.area_net"]).toBeCloseTo(14.805, 4);
    expect(bareQto["qto.volume"]).toBeCloseTo(7.9947, 4);

    const withOpen = eavesModel(true);
    const openQto = measureElement(withOpen.elements, withOpen.elements[WALL_ID] as Wall)?.values ?? {};
    // Less 0.9*2.1 (1.89 m²) door and 1.2*1.2 (1.44 m²) window -> net 11.475 m², volume 6.1965 m³.
    expect(openQto["qto.area_net"]).toBeCloseTo(11.475, 4);
    expect(openQto["qto.volume"]).toBeCloseTo(6.1965, 4);

    // Room finish takeoff: left face (y > 0) measures 2400 mm; right face (y < 0) measures 2535 mm.
    const leftRoom: Space = {
      id: asElementId("sp-left"),
      version: 0,
      authoredRev: {},
      kind: "space",
      number: "101",
      name: "Inside",
      origin: { kind: "drawn" },
      bounds: {
        kind: "bounded",
        levelId: LEVEL_ID,
        seed: { x: 3000, y: 2000 },
        outline: [{ x: 0, y: 270 }, { x: 6000, y: 270 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }],
        boundary: [{ elementId: WALL_ID, start: { x: 0, y: 270 }, end: { x: 6000, y: 270 } }],
      },
    };
    const rightRoom: Space = {
      id: asElementId("sp-right"),
      version: 0,
      authoredRev: {},
      kind: "space",
      number: "102",
      name: "Outside",
      origin: { kind: "drawn" },
      bounds: {
        kind: "bounded",
        levelId: LEVEL_ID,
        seed: { x: 3000, y: -2000 },
        outline: [{ x: 6000, y: -270 }, { x: 0, y: -270 }, { x: 0, y: -4000 }, { x: 6000, y: -4000 }],
        boundary: [{ elementId: WALL_ID, start: { x: 6000, y: -270 }, end: { x: 0, y: -270 } }],
      },
    };
    const fin = roomWallFinishes({ elements: { ...bare.elements, [leftRoom.id]: leftRoom, [rightRoom.id]: rightRoom } });
    const inside = fin.rooms.find((r) => r.spaceId === leftRoom.id)?.faces[0];
    const outside = fin.rooms.find((r) => r.spaceId === rightRoom.id)?.faces[0];
    expect(inside).toMatchObject({ side: "left", topMm: 2400 });
    expect(inside?.grossM2).toBeCloseTo(6 * 2.4, 4);
    expect(outside).toMatchObject({ side: "right", topMm: 2535 });
    expect(outside?.grossM2).toBeCloseTo(6 * 2.535, 4);
  });

  it("enforces opening height against the lower face of a cross-thickness sloped top", () => {
    const model = eavesModel(false);
    const wall = model.elements[WALL_ID] as Wall;

    // A void reaching 2400 mm fits; 2450 mm sticks 50 mm above the 2400 mm inner face (even though wall.height is 2535 mm).
    expect(voidAboveWallTop(wall, { elementId: WIN_ID, hostId: WALL_ID, profile: [{ x: 2000, y: 900 }, { x: 3200, y: 900 }, { x: 3200, y: 2400 }, { x: 2000, y: 2400 }], role: "fill" })).toBe(false);
    expect(voidAboveWallTop(wall, { elementId: WIN_ID, hostId: WALL_ID, profile: [{ x: 2000, y: 900 }, { x: 3200, y: 900 }, { x: 3200, y: 2450 }, { x: 2000, y: 2450 }], role: "fill" })).toBe(true);

    // Creating a window whose head is 2100 mm succeeds; 2450 mm is refused.
    const ok = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "create_hosted",
      kind: "opening",
      openingType: "window",
      elementId: "w-ok",
      hostId: WALL_ID,
      s: 3000,
      side: 1,
      mark: "W-OK",
      size: { widthMm: 1000, heightMm: 1200 },
      values: { [OPENING_SILL_KEY]: 900 },
    }));
    expect(ok).toMatchObject({ ok: true });
    const tooTall = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "create_hosted",
      kind: "opening",
      openingType: "window",
      elementId: "w-tall",
      hostId: WALL_ID,
      s: 3000,
      side: 1,
      mark: "W-TALL",
      size: { widthMm: 1000, heightMm: 1550 },
      values: { [OPENING_SILL_KEY]: 900 },
    }));
    expect(tooTall.ok).toBe(false);
    if (!tooTall.ok) expect(tooTall.error.message).toMatch(/above the top of wall/i);

    // Resizing the valid window so its head reaches 2450 mm is refused.
    if (ok.ok) {
      const resized = withUpgradePolicy(() => true, () => executeCommand(ok.model, {
        type: "set_opening_size",
        elementIds: ["w-ok"],
        heightMm: 1550,
      }));
      expect(resized.ok).toBe(false);
    }
  });
});
