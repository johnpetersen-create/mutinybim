// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  PARTS_WALL_END_HOST_FEATURE,
  PARTS_WALL_FACE_HOST_FEATURE,
  executeCommand,
  hostName,
  hostState,
  nearestWallFace,
  planCopyToLevels,
  reviewHosts,
  wallFaceFrame,
  wallFaceSpan,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type Revision,
  type Wall,
} from "../src";

const empty: ModelState = {
  modelId: "wall-end-and-corner-test",
  revision: 0 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const deviceType: PartTypeDefinition = {
  familyName: "Wall Device",
  typeName: "Flush Switch",
  category: "generic",
  hosting: "wall_face",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 15, 55], size: [70, 30, 110] }],
  symbol: [{ kind: "rect", center: [0, 15], size: [70, 30] }],
  source: { kind: "script" },
};

function run(model: ModelState, commands: readonly Command[], features: (f: string) => boolean = () => true): ModelState {
  return withUpgradePolicy(features, () => {
    let m = model;
    for (const cmd of commands) {
      const r = executeCommand(m, cmd);
      if (!r.ok) throw new Error(`${cmd.type} failed: ${r.error.message}`);
      m = r.model;
    }
    return m;
  });
}

function tryCmd(model: ModelState, cmd: Command, features: (f: string) => boolean = () => true) {
  return withUpgradePolicy(features, () => executeCommand(model, cmd));
}

function wallCmd(id: string, start: { x: number; y: number }, end: { x: number; y: number }, thicknessMm = 150, heightMm = 3000): Command {
  return {
    type: "create_element",
    elementId: id,
    kind: "wall",
    levelId: "L1",
    placement: { kind: "line", start, end },
    size: { thicknessMm, heightMm },
  };
}

function lCornerModel(): ModelState {
  return run(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
    wallCmd("w-east", { x: 0, y: 0 }, { x: 4000, y: 0 }, 150, 3000),
    wallCmd("w-north", { x: 0, y: 0 }, { x: 0, y: 3000 }, 200, 3000),
    { type: "save_part_types", types: [{ typeId: "test:wall-device", definition: deviceType }] },
  ]);
}

describe("wall-end hosting and joined outer-corner hosting (#4527)", () => {
  describe("wallFaceFrame on start and end faces", () => {
    it("computes exact outward normal, tangent, position, and rotation for horizontal, vertical, and diagonal walls", () => {
      const east: Pick<Wall, "start" | "end" | "thickness"> = { start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 150 };
      const atEnd = wallFaceFrame(east, 0, "end");
      expect(atEnd.position).toEqual({ x: 4000, y: 0 });
      expect(atEnd.normal).toEqual({ x: 1, y: 0 });
      expect(atEnd.rotationDeg).toBe(270);

      const atStart = wallFaceFrame(east, 0, "start");
      expect(atStart.position).toEqual({ x: 0, y: 0 });
      expect(atStart.normal).toEqual({ x: -1, y: 0 });
      expect(atStart.rotationDeg).toBe(90);

      // Lateral offset across end face clamps to [-thickness/2, +thickness/2], and faceOffsetMm steps outward along normal.
      const offsetEnd = wallFaceFrame(east, 30, "end", 10);
      expect(offsetEnd.position).toEqual({ x: 4010, y: -30 });
      expect(offsetEnd.clampedStationMm).toBe(30);
      expect(wallFaceFrame(east, 200, "end").clampedStationMm).toBe(75);

      const north: Pick<Wall, "start" | "end" | "thickness"> = { start: { x: 1000, y: 500 }, end: { x: 1000, y: 3500 }, thickness: 200 };
      expect(wallFaceFrame(north, 0, "end")).toMatchObject({ position: { x: 1000, y: 3500 }, normal: { x: 0, y: 1 }, rotationDeg: 0 });
      expect(wallFaceFrame(north, 0, "start")).toMatchObject({ position: { x: 1000, y: 500 }, normal: { x: 0, y: -1 }, rotationDeg: 180 });
    });

    it("follows the wall end when the wall lengthens, moves, or rotates, and copies to another level", () => {
      let m = run(lCornerModel(), [
        {
          type: "place_part",
          partId: "p-end",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: 0, y: 0 },
          offsetMm: 1200,
          mark: "SW-END",
          host: { kind: "wall_face", elementId: "w-east", stationMm: 0, side: "end" },
        },
      ]);
      const placed = m.elements["p-end"] as PartInstance;
      expect(placed.position).toEqual({ x: 4000, y: 0 });
      expect(placed.rotationDeg).toBe(270);
      expect(hostState(m, placed).status).toBe("seated");
      expect(hostName(m, placed.host!)).toBe("wall w-east end face");
      expect(reviewHosts(m, ["p-end"])).toMatchObject([{ partId: "p-end", status: "sound", reason: null }]);

      // Lengthen the wall: p-end follows from x = 4000 to x = 5500.
      m = run(m, [
        {
          type: "set_element_placement",
          elementId: "w-east",
          placement: { kind: "line", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 5500, y: 0 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
        },
      ]);
      expect((m.elements["p-end"] as PartInstance).position).toEqual({ x: 5500, y: 0 });
      expect(reviewHosts(m, ["p-end"])).toMatchObject([{ partId: "p-end", status: "sound", reason: null }]);

      // Translate and rotate the wall (90° counter-clockwise to run north from (1000, 2000) to (1000, 6000)).
      m = run(m, [
        {
          type: "set_element_placement",
          elementId: "w-east",
          placement: { kind: "line", levelId: "L1", start: { x: 1000, y: 2000 }, end: { x: 1000, y: 6000 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
        },
      ]);
      expect((m.elements["p-end"] as PartInstance).position).toEqual({ x: 1000, y: 6000 });
      expect((m.elements["p-end"] as PartInstance).rotationDeg).toBe(0);
      expect(reviewHosts(m, ["p-end"])).toMatchObject([{ partId: "p-end", status: "sound", reason: null }]);

      // Still checks wall height bounds on an end mount.
      const lowWall = run(m, [
        {
          type: "set_element_placement",
          elementId: "w-east",
          placement: { kind: "line", levelId: "L1", start: { x: 1000, y: 2000 }, end: { x: 1000, y: 6000 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
          heightMm: 900,
        },
      ]);
      expect(reviewHosts(lowWall, ["p-end"])).toMatchObject([{ status: "detached", reason: "above_wall_top", byMm: 300 }]);

      // Copy to L2 preserves the wall-end host on the copied wall.
      const plan = planCopyToLevels(m, {
        type: "copy_to_levels",
        ids: ["w-east", "p-end"],
        targets: [{ levelId: "L2", idMap: { "w-east": "w-east-l2", "p-end": "p-end-l2" } }],
      });
      expect(plan.copies[0]?.mountedParts).toEqual([
        { sourceId: "p-end", copyId: "p-end-l2", hostId: "w-east-l2", mount: "wall_face", stationMm: 0, side: "end", offsetMm: 1200 },
      ]);
    });
  });

  describe("joined outer-corner long-face hosting", () => {
    it("extends outer face span by half the joining wall's thickness while leaving free ends unchanged", () => {
      const m = lCornerModel();
      const east = m.elements["w-east"] as Wall;
      const north = m.elements["w-north"] as Wall;

      // w-north is 200 mm thick -> w-east's outer face (side -1, south) runs to -100 mm at start, free at 4000 mm end.
      expect(wallFaceSpan(m.elements, east, -1)).toEqual({ minMm: -100, maxMm: 4000 });
      // w-east's inner face (side 1, north) does not extend past 0 or 4000.
      expect(wallFaceSpan(m.elements, east, 1)).toEqual({ minMm: 0, maxMm: 4000 });
      // w-east is 150 mm thick -> w-north's outer face (side 1, west) runs to -75 mm at start, free at 3000 mm end.
      expect(wallFaceSpan(m.elements, north, 1)).toEqual({ minMm: -75, maxMm: 3000 });

      // Placing a device at station -80 mm on w-east's outer face sits at x = -80, y = -75 without being clamped to 0.
      const withCorner = run(m, [
        {
          type: "place_part",
          partId: "p-corner",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: 0, y: 0 },
          offsetMm: 1200,
          mark: "C-1",
          host: { kind: "wall_face", elementId: "w-east", stationMm: -80, side: -1 },
        },
        {
          type: "place_part",
          partId: "p-free-past",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: 0, y: 0 },
          offsetMm: 1200,
          mark: "F-1",
          host: { kind: "wall_face", elementId: "w-east", stationMm: 4060, side: -1 },
        },
        {
          type: "place_part",
          partId: "p-beyond-corner",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: 0, y: 0 },
          offsetMm: 1200,
          mark: "C-PAST",
          host: { kind: "wall_face", elementId: "w-east", stationMm: -140, side: -1 },
        },
      ]);

      expect((withCorner.elements["p-corner"] as PartInstance).position).toEqual({ x: -80, y: -75 });
      expect((withCorner.elements["p-free-past"] as PartInstance).position).toEqual({ x: 4000, y: -75 });
      expect((withCorner.elements["p-beyond-corner"] as PartInstance).position).toEqual({ x: -100, y: -75 });

      expect(reviewHosts(withCorner, ["p-corner"])).toMatchObject([{ status: "sound", reason: null }]);
      expect(reviewHosts(withCorner, ["p-free-past"])).toMatchObject([{ status: "detached", reason: "past_wall_end", byMm: 60 }]);
      expect(reviewHosts(withCorner, ["p-beyond-corner"])).toMatchObject([{ status: "detached", reason: "past_wall_end", byMm: 40 }]);

      // Deleting the joining wall retracts the outer corner: p-corner is now flagged past_wall_end by 80 mm!
      const unjoined = run(withCorner, [{ type: "delete_elements", ids: ["w-north"], policy: "disconnect" }]);
      expect(reviewHosts(unjoined, ["p-corner"])).toMatchObject([{ status: "detached", reason: "past_wall_end", byMm: 80 }]);

      // Moving both joined walls together keeps p-corner at the exact translated outer-corner spot.
      const movedBoth = run(withCorner, [{ type: "move_elements", ids: ["w-east", "w-north"], delta: { x: 0, y: 500 } }]);
      expect((movedBoth.elements["p-corner"] as PartInstance).position).toEqual({ x: -80, y: 425 });
      expect(reviewHosts(movedBoth, ["p-corner"])).toMatchObject([{ status: "sound", reason: null }]);
    });

    it("snaps nearestWallFace to free wall ends and joined outer corners, but never to a joined interior end", () => {
      const m = lCornerModel();
      // Near the free east end of w-east -> snaps to side "end" centred at (4000, 0).
      const freeEnd = nearestWallFace(m, "L1", { x: 4035, y: 10 });
      expect(freeEnd).toMatchObject({ wallId: "w-east", side: "end", stationMm: 0, position: { x: 4000, y: 0 }, rotationDeg: 270 });

      // Near the outer joined corner stretch of w-east -> snaps to long face side -1 at station -60 (NOT side "start").
      const outerCorner = nearestWallFace(m, "L1", { x: -60, y: -95 });
      expect(outerCorner).toMatchObject({ wallId: "w-east", side: -1, stationMm: -60, position: { x: -60, y: -75 }, rotationDeg: 180 });
    });
  });

  describe("protocol feature gating (parts:wall_end_host)", () => {
    const legacyOnly = (f: string) => f !== PARTS_WALL_END_HOST_FEATURE;
    const faceOnly = (f: string) => f === PARTS_WALL_FACE_HOST_FEATURE;

    it("refuses wall-end hosts and negative corner stations when peers lack parts:wall_end_host", () => {
      const m = lCornerModel();
      const endRes = tryCmd(
        m,
        {
          type: "place_part",
          partId: "p-end",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: 4000, y: 0 },
          offsetMm: 1200,
          host: { kind: "wall_face", elementId: "w-east", stationMm: 0, side: "end" },
        },
        legacyOnly,
      );
      expect(endRes.ok).toBe(false);
      if (!endRes.ok) expect(endRes.error.code).toBe("invalid_value");

      const negCornerRes = tryCmd(
        m,
        {
          type: "place_part",
          partId: "p-neg",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: -50, y: -75 },
          offsetMm: 1200,
          host: { kind: "wall_face", elementId: "w-east", stationMm: -50, side: -1 },
        },
        legacyOnly,
      );
      expect(negCornerRes.ok).toBe(false);
      if (!negCornerRes.ok) expect(negCornerRes.error.code).toBe("invalid_value");

      // Ordinary long-face placement with stationMm >= 0 still succeeds on legacy peers.
      const normalRes = tryCmd(
        m,
        {
          type: "place_part",
          partId: "p-ok",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: 1000, y: 75 },
          offsetMm: 1200,
          host: { kind: "wall_face", elementId: "w-east", stationMm: 1000, side: 1 },
        },
        faceOnly,
      );
      expect(normalRes.ok).toBe(true);

      // Dragging a hosted part near a free end on a legacy peer stays on the long face instead of emitting side: "end".
      if (normalRes.ok) {
        const dragged = tryCmd(normalRes.model, { type: "move_elements", ids: ["p-ok"], delta: { x: 3030, y: -75 } }, legacyOnly);
        expect(dragged.ok).toBe(true);
        if (dragged.ok) {
          const host = (dragged.model.elements["p-ok"] as PartInstance).host;
          expect(host?.kind === "wall_face" && (host.side === 1 || host.side === -1)).toBe(true);
        }
      }
    });

    it("preserves an existing wall-end host when an unrelated field is edited", () => {
      const m = run(lCornerModel(), [
        {
          type: "place_part",
          partId: "p-end",
          typeId: "test:wall-device",
          levelId: "L1",
          position: { x: 4000, y: 0 },
          offsetMm: 1200,
          mark: "S1",
          host: { kind: "wall_face", elementId: "w-east", stationMm: 0, side: "end" },
        },
      ]);
      const renamed = tryCmd(m, { type: "set_parameters", id: "p-end", scope: "instance", mark: "S2" }, legacyOnly);
      expect(renamed.ok).toBe(true);
    });
  });
});
