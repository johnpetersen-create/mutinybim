// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for virtual air-wall / adiabatic space boundary overrides and
 * first-class multi-story open-to-below voids (permitzip/mutinybim#854).
 */
import {
  asElementId,
  DEFAULT_SETTINGS,
  type BimElement,
  type ElementId,
  type Level,
  type ModelState,
  type ParamValue,
  type Slab,
  type Space,
  type Vec2,
  type Wall,
} from "../src";
import {
  countsTowardFloorArea,
  countsTowardOccupiedFloorArea,
  edgeBoundaryValueKey,
  ELEMENT_BOUNDARY_CONDITION_KEY,
  encodeEdgeBoundaryOverrides,
  isAirVoidSpace,
  isBoundaryConditionOverride,
  isOccupiedSpace,
  isSpaceRole,
  MIN_VOID_OVERLAP_AREA_M2,
  pairVerticalVoidBoundary,
  parseEdgeBoundaryOverrides,
  resolveEdgeBoundaryOverride,
  resolveWallEdgeBoundary,
  rollupSpaceFloorAreas,
  SPACE_EDGE_BOUNDARIES_KEY,
  SPACE_ROLE_KEY,
  spaceRoleOf,
} from "../src/spaces/boundary-semantics";
import {
  extractModelAnalyticalBoundaries,
  extractSpaceAnalyticalBoundaries,
} from "../src/spaces/analytical-boundaries";

const REV0 = 0 as ModelState["revision"];

function makeModel(elementsList: readonly BimElement[], id = "voids-and-overrides-test"): ModelState {
  const elements: Record<string, BimElement> = {};
  for (const el of elementsList) elements[el.id] = el;
  return {
    modelId: id,
    revision: REV0,
    elements,
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function makeLevel(id: string, name: string, elevationMm: number): Level {
  return {
    id: asElementId(id),
    kind: "level",
    version: 1,
    authoredRev: {},
    name,
    elevationMm,
    buildingStory: true,
  };
}

function makeWall(
  id: string,
  levelId: ElementId,
  levelName: string,
  start: Vec2,
  end: Vec2,
  opts: {
    readonly height?: number;
    readonly thickness?: number;
    readonly values?: Readonly<Record<string, ParamValue>>;
  } = {},
): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    version: 1,
    authoredRev: {},
    partition: { level: levelName, zone: "Z1", discipline: "architecture" },
    start,
    end,
    thickness: opts.thickness ?? 200,
    height: opts.height ?? 3000,
    wallType: "Partition",
    placement: {
      kind: "line",
      levelId,
      start,
      end,
      startOffsetMm: 0,
      endOffsetMm: 0,
      lateral: "center",
      vertical: "bottom",
    },
    ...(opts.values ? { values: opts.values } : {}),
  };
}

function makeOutlineSpace(
  id: string,
  number: string,
  name: string,
  levelId: ElementId,
  outline: readonly Vec2[],
  opts: {
    readonly ceilingHeightMm?: number;
    readonly values?: Readonly<Record<string, ParamValue>>;
  } = {},
): Space {
  return {
    id: asElementId(id),
    kind: "space",
    version: 1,
    authoredRev: {},
    number,
    name,
    levelId,
    origin: { kind: "drawn" },
    bounds: { kind: "outline", outline },
    ...(opts.ceilingHeightMm !== undefined ? { ceilingHeightMm: opts.ceilingHeightMm } : {}),
    ...(opts.values ? { values: opts.values } : {}),
  };
}

function makeBoundedRectSpace(
  id: string,
  number: string,
  name: string,
  levelId: ElementId,
  walls: readonly [Wall, Wall, Wall, Wall],
  corners: readonly [Vec2, Vec2, Vec2, Vec2],
  opts: {
    readonly ceilingHeightMm?: number;
    readonly values?: Readonly<Record<string, ParamValue>>;
  } = {},
): Space {
  const [p0, p1, p2, p3] = corners;
  const [w0, w1, w2, w3] = walls;
  return {
    id: asElementId(id),
    kind: "space",
    version: 1,
    authoredRev: {},
    number,
    name,
    levelId,
    origin: { kind: "drawn" },
    bounds: {
      kind: "bounded",
      levelId,
      seed: { x: (p0.x + p2.x) / 2, y: (p0.y + p2.y) / 2 },
      outline: [p0, p1, p2, p3],
      boundary: [
        { elementId: w0.id, start: p0, end: p1 },
        { elementId: w1.id, start: p1, end: p2 },
        { elementId: w2.id, start: p2, end: p3 },
        { elementId: w3.id, start: p3, end: p0 },
      ],
    },
    ...(opts.ceilingHeightMm !== undefined ? { ceilingHeightMm: opts.ceilingHeightMm } : {}),
    ...(opts.values ? { values: opts.values } : {}),
  };
}

const RECT_6X4: readonly Vec2[] = [
  { x: 0, y: 0 },
  { x: 6000, y: 0 },
  { x: 6000, y: 4000 },
  { x: 0, y: 4000 },
];

describe("virtual boundary overrides & multi-story open-to-below voids (permitzip/mutinybim#854)", () => {
  describe("1. Pure boundary-semantics primitives", () => {
    it("resolves space roles with occupied default and area-counting predicates", () => {
      expect(isSpaceRole("occupied")).toBe(true);
      expect(isSpaceRole("void_open_to_below")).toBe(true);
      expect(isSpaceRole("plenum")).toBe(true);
      expect(isSpaceRole("shaft")).toBe(true);
      expect(isSpaceRole("unconditioned")).toBe(true);
      expect(isSpaceRole("unknown_role")).toBe(false);

      expect(spaceRoleOf(undefined)).toBe("occupied");
      expect(spaceRoleOf({})).toBe("occupied");
      expect(spaceRoleOf({ values: { [SPACE_ROLE_KEY]: "invalid" } })).toBe("occupied");
      expect(spaceRoleOf({ values: { [SPACE_ROLE_KEY]: "void_open_to_below" } })).toBe("void_open_to_below");

      expect(isAirVoidSpace({ values: { [SPACE_ROLE_KEY]: "void_open_to_below" } })).toBe(true);
      expect(isAirVoidSpace({ values: { [SPACE_ROLE_KEY]: "plenum" } })).toBe(false);
      expect(isOccupiedSpace({})).toBe(true);
      expect(isOccupiedSpace({ values: { [SPACE_ROLE_KEY]: "unconditioned" } })).toBe(false);

      expect(countsTowardOccupiedFloorArea("occupied")).toBe(true);
      expect(countsTowardOccupiedFloorArea("void_open_to_below")).toBe(false);
      expect(countsTowardOccupiedFloorArea("plenum")).toBe(false);
      expect(countsTowardOccupiedFloorArea("shaft")).toBe(false);
      expect(countsTowardOccupiedFloorArea("unconditioned")).toBe(false);

      expect(countsTowardFloorArea("occupied")).toBe(true);
      expect(countsTowardFloorArea("unconditioned")).toBe(true);
      expect(countsTowardFloorArea("void_open_to_below")).toBe(false);
    });

    it("encodes, parses, and resolves edge overrides with deterministic precedence", () => {
      expect(isBoundaryConditionOverride("exterior")).toBe(true);
      expect(isBoundaryConditionOverride("adiabatic")).toBe(true);
      expect(isBoundaryConditionOverride("air_boundary")).toBe(true);
      expect(isBoundaryConditionOverride("interior_virtual")).toBe(true);
      expect(isBoundaryConditionOverride("ground")).toBe(false);

      const encoded = encodeEdgeBoundaryOverrides({ "2": "adiabatic", "0": "air_boundary" });
      expect(encoded).toBe('{"0":"air_boundary","2":"adiabatic"}');

      const l1 = makeLevel("L1", "Level 1", 0);
      const wall = makeWall("w-east", l1.id, l1.name, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, {
        values: { [ELEMENT_BOUNDARY_CONDITION_KEY]: "adiabatic" },
      });

      const sp: Pick<Space, "values"> = {
        values: {
          [SPACE_EDGE_BOUNDARIES_KEY]: encoded,
          [edgeBoundaryValueKey(2)]: "interior_virtual",
          [edgeBoundaryValueKey("w-east")]: "air_boundary",
        },
      };
      const parsed = parseEdgeBoundaryOverrides(sp);
      expect(parsed.get("0")).toBe("air_boundary");
      // Flat key overrides JSON map entry for the same edge index.
      expect(parsed.get("2")).toBe("interior_virtual");
      // Segment id takes precedence over numeric edge index and host element fallback.
      expect(resolveEdgeBoundaryOverride(sp, 2, { segmentId: "w-east", host: wall })).toBe("air_boundary");
      // Numeric edge index takes precedence over host element fallback when segment id is absent.
      expect(resolveEdgeBoundaryOverride(sp, 2, { segmentId: "w-other", host: wall })).toBe("interior_virtual");
      const wallFallback = makeWall("w-south", l1.id, l1.name, { x: 0, y: 0 }, { x: 6000, y: 0 }, {
        values: { [ELEMENT_BOUNDARY_CONDITION_KEY]: "adiabatic" },
      });
      // Host element fallback applies when space has no override for that edge or host id.
      expect(resolveEdgeBoundaryOverride(sp, 3, { host: wallFallback })).toBe("adiabatic");
      // When host element id matches a space-level segment override ("w-east"), the space override wins over host fallback.
      expect(resolveEdgeBoundaryOverride(sp, 3, { host: wall })).toBe("air_boundary");
      // Unset edge with no host fallback returns undefined.
      expect(resolveEdgeBoundaryOverride(sp, 3)).toBeUndefined();

      // Malformed JSON is ignored safely without throwing.
      const broken: Pick<Space, "values"> = { values: { [SPACE_EDGE_BOUNDARIES_KEY]: "{not-json" } };
      expect(parseEdgeBoundaryOverrides(broken).size).toBe(0);
    });

    it("classifies wall edge boundaries across all overrides without degrading open ends to outdoors", () => {
      const openEnd = { kind: "outside" } as const;
      const neighbor = { kind: "surface", adjacentSpaceId: asElementId("sp-2") } as const;

      expect(resolveWallEdgeBoundary(openEnd, false, undefined)).toEqual({
        category: "exterior_wall",
        adjacency: { kind: "outside" },
        virtual: false,
      });
      expect(resolveWallEdgeBoundary(openEnd, false, "adiabatic")).toEqual({
        category: "interior_wall",
        adjacency: { kind: "adiabatic" },
        virtual: false,
        boundaryOverride: "adiabatic",
      });
      expect(resolveWallEdgeBoundary(openEnd, false, "air_boundary")).toEqual({
        category: "air_wall",
        adjacency: { kind: "air_boundary" },
        virtual: true,
        boundaryOverride: "air_boundary",
      });
      expect(resolveWallEdgeBoundary(openEnd, false, "interior_virtual")).toEqual({
        category: "air_wall",
        adjacency: { kind: "adiabatic" },
        virtual: true,
        boundaryOverride: "interior_virtual",
      });
      expect(resolveWallEdgeBoundary(neighbor, false, "air_boundary")).toEqual({
        category: "air_wall",
        adjacency: { kind: "air_boundary", adjacentSpaceId: asElementId("sp-2") },
        virtual: true,
        boundaryOverride: "air_boundary",
      });
      expect(resolveWallEdgeBoundary(neighbor, false, "interior_virtual")).toEqual({
        category: "air_wall",
        adjacency: { kind: "air_boundary", adjacentSpaceId: asElementId("sp-2") },
        virtual: true,
        boundaryOverride: "interior_virtual",
      });
      expect(resolveWallEdgeBoundary(neighbor, false, "exterior")).toEqual({
        category: "exterior_wall",
        adjacency: { kind: "outside" },
        virtual: false,
        boundaryOverride: "exterior",
      });
    });

    it("pairs valid vertical void boundaries and rejects invalid candidates", () => {
      const upperVoid = { id: asElementId("sp-void"), values: { [SPACE_ROLE_KEY]: "void_open_to_below" } };
      const lowerRoom = { id: asElementId("sp-lobby") };
      const upperOccupied = { id: asElementId("sp-office") };

      const link = pairVerticalVoidBoundary(upperVoid, lowerRoom, 24);
      expect(link).toEqual({
        upperSpaceId: upperVoid.id,
        lowerSpaceId: lowerRoom.id,
        overlapAreaM2: 24,
        upperSurfaceAdjacency: { kind: "air_boundary", adjacentSpaceId: lowerRoom.id },
        lowerSurfaceAdjacency: { kind: "air_boundary", adjacentSpaceId: upperVoid.id },
        boundaryOverride: "air_boundary",
      });

      expect(pairVerticalVoidBoundary(upperOccupied, lowerRoom, 24)).toBeNull();
      expect(pairVerticalVoidBoundary(upperVoid, upperVoid, 24)).toBeNull();
      expect(pairVerticalVoidBoundary(upperVoid, lowerRoom, MIN_VOID_OVERLAP_AREA_M2 / 2)).toBeNull();
      expect(pairVerticalVoidBoundary(undefined, lowerRoom, 24)).toBeNull();
    });

    it("rolls up physical floor area, occupied floor area, and excluded void area cleanly", () => {
      const rollup = rollupSpaceFloorAreas([
        { spaceRole: "occupied", floorAreaM2: 60, excludedVoidAreaM2: 0 },
        { spaceRole: "void_open_to_below", floorAreaM2: 0, excludedVoidAreaM2: 36 },
        { spaceRole: "unconditioned", floorAreaM2: 15, excludedVoidAreaM2: 0 },
        { spaceRole: "plenum", floorAreaM2: 20, excludedVoidAreaM2: 0 },
        { spaceRole: "shaft", floorAreaM2: 4, excludedVoidAreaM2: 0 },
      ]);
      expect(rollup).toEqual({
        floorAreaM2: 99,
        occupiedFloorAreaM2: 60,
        excludedVoidAreaM2: 36,
      });
    });
  });

  describe("2. Open-end edge overrides prevent degradation to outdoor exterior walls", () => {
    it("applies adiabatic, air_boundary, and interior_virtual overrides on open-end edges of a drawn space", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      // CCW rectangle edges: 0=south, 1=east, 2=north, 3=west
      const suite = makeOutlineSpace("sp-suite", "101", "Tenant Suite", l1.id, RECT_6X4, {
        ceilingHeightMm: 3000,
        values: {
          [SPACE_EDGE_BOUNDARIES_KEY]: encodeEdgeBoundaryOverrides({
            "1": "adiabatic",
            "2": "air_boundary",
          }),
          [edgeBoundaryValueKey(3)]: "interior_virtual",
        },
      });

      const res = extractSpaceAnalyticalBoundaries(makeModel([l1, suite]), suite.id)!;
      expect(res.watertight).toBe(true);
      expect(res.spaceRole).toBe("occupied");
      expect(res.floorAreaM2).toBeCloseTo(24, 6);
      expect(res.excludedVoidAreaM2).toBe(0);

      const wall0 = res.surfaces.find((s) => s.id === "sp-suite:wall:0")!; // south (default)
      const wall1 = res.surfaces.find((s) => s.id === "sp-suite:wall:1")!; // east (adiabatic)
      const wall2 = res.surfaces.find((s) => s.id === "sp-suite:wall:2")!; // north (air_boundary)
      const wall3 = res.surfaces.find((s) => s.id === "sp-suite:wall:3")!; // west (interior_virtual)

      expect(wall0.category).toBe("exterior_wall");
      expect(wall0.adjacency).toEqual({ kind: "outside" });
      expect(wall0.boundaryOverride).toBeUndefined();

      expect(wall1.category).toBe("interior_wall");
      expect(wall1.adjacency).toEqual({ kind: "adiabatic" });
      expect(wall1.boundaryOverride).toBe("adiabatic");

      expect(wall2.category).toBe("air_wall");
      expect(wall2.adjacency).toEqual({ kind: "air_boundary" });
      expect(wall2.boundaryOverride).toBe("air_boundary");

      expect(wall3.category).toBe("air_wall");
      expect(wall3.adjacency).toEqual({ kind: "adiabatic" });
      expect(wall3.boundaryOverride).toBe("interior_virtual");

      // Only the south wall (6m × 3m = 18 m²) counts toward exterior wall area.
      expect(res.exteriorWallGrossAreaM2).toBeCloseTo(18, 6);
      expect(res.exteriorWallNetAreaM2).toBeCloseTo(18, 6);
    });

    it("maps edge index overrides accurately when a space outline is authored clockwise", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      // CW rectangle: edge 0 = (0,0)->(0,4000) west, edge 1 = north, edge 2 = east, edge 3 = south
      const cwOutline: readonly Vec2[] = [
        { x: 0, y: 0 },
        { x: 0, y: 4000 },
        { x: 6000, y: 4000 },
        { x: 6000, y: 0 },
      ];
      const sp = makeOutlineSpace("sp-cw", "102", "CW Room", l1.id, cwOutline, {
        ceilingHeightMm: 3000,
        values: { [edgeBoundaryValueKey(0)]: "adiabatic" },
      });

      const res = extractSpaceAnalyticalBoundaries(makeModel([l1, sp]), sp.id)!;
      const westWall = res.surfaces.find((s) => s.normal[0] === -1 && s.normal[1] === 0)!;
      expect(westWall.category).toBe("interior_wall");
      expect(westWall.adjacency).toEqual({ kind: "adiabatic" });
      expect(westWall.boundaryOverride).toBe("adiabatic");

      const exteriorWalls = res.surfaces.filter((s) => s.category === "exterior_wall");
      expect(exteriorWalls).toHaveLength(3);
    });

    it("supports bounded spaces with segment-id and host-element boundary overrides", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const wS = makeWall("w-s", l1.id, l1.name, { x: 0, y: 0 }, { x: 6000, y: 0 });
      const wE = makeWall("w-e", l1.id, l1.name, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, {
        values: { [ELEMENT_BOUNDARY_CONDITION_KEY]: "adiabatic" },
      });
      const wN = makeWall("w-n", l1.id, l1.name, { x: 6000, y: 4000 }, { x: 0, y: 4000 });
      const wW = makeWall("w-w", l1.id, l1.name, { x: 0, y: 4000 }, { x: 0, y: 0 });

      const sp = makeBoundedRectSpace(
        "sp-bounded",
        "103",
        "Suite B",
        l1.id,
        [wS, wE, wN, wW],
        [
          { x: 0, y: 0 },
          { x: 6000, y: 0 },
          { x: 6000, y: 4000 },
          { x: 0, y: 4000 },
        ],
        {
          ceilingHeightMm: 3000,
          values: { [edgeBoundaryValueKey(wN.id)]: "air_boundary" },
        },
      );

      const res = extractSpaceAnalyticalBoundaries(makeModel([l1, wS, wE, wN, wW, sp]), sp.id)!;
      const east = res.surfaces.find((s) => s.sourceElementId === wE.id)!;
      const north = res.surfaces.find((s) => s.sourceElementId === wN.id)!;
      const south = res.surfaces.find((s) => s.sourceElementId === wS.id)!;

      expect(east.category).toBe("interior_wall");
      expect(east.adjacency).toEqual({ kind: "adiabatic" });
      expect(east.boundaryOverride).toBe("adiabatic");

      expect(north.category).toBe("air_wall");
      expect(north.adjacency).toEqual({ kind: "air_boundary" });
      expect(north.boundaryOverride).toBe("air_boundary");

      expect(south.category).toBe("exterior_wall");
      expect(south.adjacency).toEqual({ kind: "outside" });
      expect(south.boundaryOverride).toBeUndefined();
    });

    it("preserves adiabatic override across subdivided butt-joined wall runs", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const wLeft = makeWall("w-left", l1.id, l1.name, { x: 0, y: 0 }, { x: 3000, y: 0 });
      const wRight = makeWall("w-right", l1.id, l1.name, { x: 3000, y: 0 }, { x: 6000, y: 0 });
      const sp = makeOutlineSpace("sp-split", "104", "Demising Bay", l1.id, RECT_6X4, {
        ceilingHeightMm: 3000,
        values: { [edgeBoundaryValueKey(0)]: "adiabatic" },
      });

      const res = extractSpaceAnalyticalBoundaries(makeModel([l1, wLeft, wRight, sp]), sp.id)!;
      const southPieces = res.surfaces.filter((s) => s.normal[0] === 0 && s.normal[1] === -1);
      expect(southPieces.length).toBe(2);
      for (const piece of southPieces) {
        expect(piece.category).toBe("interior_wall");
        expect(piece.adjacency).toEqual({ kind: "adiabatic" });
        expect(piece.boundaryOverride).toBe("adiabatic");
      }
      expect(res.watertight).toBe(true);
    });

    it("links adjacent spaces with air_boundary adjacency when overridden on a shared horizontal edge", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const westRoom = makeOutlineSpace(
        "sp-west",
        "101",
        "Open Zone West",
        l1.id,
        [
          { x: 0, y: 0 },
          { x: 5000, y: 0 },
          { x: 5000, y: 4000 },
          { x: 0, y: 4000 },
        ],
        {
          ceilingHeightMm: 3000,
          values: { [edgeBoundaryValueKey(1)]: "air_boundary" },
        },
      );
      const eastRoom = makeOutlineSpace(
        "sp-east",
        "102",
        "Open Zone East",
        l1.id,
        [
          { x: 5000, y: 0 },
          { x: 10000, y: 0 },
          { x: 10000, y: 4000 },
          { x: 5000, y: 4000 },
        ],
        {
          ceilingHeightMm: 3000,
          values: { [edgeBoundaryValueKey(3)]: "air_boundary" },
        },
      );

      const all = extractModelAnalyticalBoundaries(makeModel([l1, westRoom, eastRoom]));
      const wEastFace = all.bySpaceId.get(westRoom.id)!.surfaces.find((s) => s.id === "sp-west:wall:1")!;
      const eWestFace = all.bySpaceId.get(eastRoom.id)!.surfaces.find((s) => s.id === "sp-east:wall:3")!;

      expect(wEastFace.category).toBe("air_wall");
      expect(wEastFace.adjacency).toEqual({ kind: "air_boundary", adjacentSpaceId: eastRoom.id });
      expect(wEastFace.boundaryOverride).toBe("air_boundary");

      expect(eWestFace.category).toBe("air_wall");
      expect(eWestFace.adjacency).toEqual({ kind: "air_boundary", adjacentSpaceId: westRoom.id });
      expect(eWestFace.boundaryOverride).toBe("air_boundary");
    });
  });

  describe("3. Multi-story open-to-below voids", () => {
    it("links a 2-story void_open_to_below vertically as air_boundary and excludes void area from occupied floor area", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 3500);

      const lobby = makeOutlineSpace("sp-lobby", "101", "Atrium Lobby", l1.id, RECT_6X4, {
        ceilingHeightMm: 3500,
      });
      const voidL2 = makeOutlineSpace("sp-void-l2", "201", "Atrium Upper Void", l2.id, RECT_6X4, {
        ceilingHeightMm: 3500,
        values: { [SPACE_ROLE_KEY]: "void_open_to_below" },
      });
      const mezzL2 = makeOutlineSpace(
        "sp-mezz-l2",
        "202",
        "Mezzanine Gallery",
        l2.id,
        [
          { x: 6000, y: 0 },
          { x: 10000, y: 0 },
          { x: 10000, y: 4000 },
          { x: 6000, y: 4000 },
        ],
        { ceilingHeightMm: 3500 },
      );

      // Even if a slab exists at L2 across the footprint, the void opening omits solid slab properties.
      const l2Slab: Slab = {
        id: asElementId("slab-l2"),
        kind: "slab",
        version: 1,
        authoredRev: {},
        partition: { level: "Level 2", zone: "Z1", discipline: "architecture" },
        outline: [
          { x: 0, y: 0 },
          { x: 10000, y: 0 },
          { x: 10000, y: 4000 },
          { x: 0, y: 4000 },
        ],
        thickness: 200,
      };

      const all = extractModelAnalyticalBoundaries(makeModel([l1, l2, l2Slab, lobby, voidL2, mezzL2]));
      const bLobby = all.bySpaceId.get(lobby.id)!;
      const bVoid = all.bySpaceId.get(voidL2.id)!;
      const bMezz = all.bySpaceId.get(mezzL2.id)!;

      // Upper void bottom connects vertically as air_boundary to lower lobby.
      const voidFloor = bVoid.surfaces.find((s) => s.id === "sp-void-l2:floor")!;
      expect(voidFloor.category).toBe("floor_interior");
      expect(voidFloor.adjacency).toEqual({ kind: "air_boundary", adjacentSpaceId: lobby.id });
      expect(voidFloor.boundaryOverride).toBe("air_boundary");
      expect(voidFloor.normal).toEqual([0, 0, -1]);
      expect(voidFloor.grossAreaM2).toBeCloseTo(24, 6);
      expect(voidFloor.sourceElementId).toBeUndefined();

      // Upper void top has no space above -> exterior roof.
      const voidRoof = bVoid.surfaces.find((s) => s.category === "roof")!;
      expect(voidRoof.adjacency).toEqual({ kind: "outside" });

      // Lower lobby top pairs reciprocally as air_boundary to upper void.
      const lobbyTop = bLobby.surfaces.find((s) => s.category === "ceiling")!;
      expect(lobbyTop.adjacency).toEqual({ kind: "air_boundary", adjacentSpaceId: voidL2.id });
      expect(lobbyTop.boundaryOverride).toBe("air_boundary");
      expect(lobbyTop.normal).toEqual([0, 0, 1]);
      expect(lobbyTop.sourceElementId).toBeUndefined();

      // Both spaces remain watertight with true 3D air volume.
      expect(bLobby.watertight).toBe(true);
      expect(bVoid.watertight).toBe(true);
      expect(bVoid.volumeM3).toBeCloseTo(24 * 3.5, 4);
      expect(bLobby.volumeM3).toBeCloseTo(24 * 3.5, 4);

      // Floor area rollups exclude void area (24 m²) and report it separately.
      expect(bVoid.spaceRole).toBe("void_open_to_below");
      expect(bVoid.floorAreaM2).toBe(0);
      expect(bVoid.excludedVoidAreaM2).toBeCloseTo(24, 6);
      expect(bLobby.floorAreaM2).toBeCloseTo(24, 6);
      expect(bMezz.floorAreaM2).toBeCloseTo(16, 6);

      expect(all.totals.floorAreaM2).toBeCloseTo(40, 6);
      expect(all.totals.occupiedFloorAreaM2).toBeCloseTo(40, 6);
      expect(all.totals.excludedVoidAreaM2).toBeCloseTo(24, 6);
      expect(all.totals.volumeM3).toBeCloseTo((24 + 24 + 16) * 3.5, 4);

      // Deduplicated vertical void links list.
      expect(all.verticalVoidLinks).toHaveLength(1);
      expect(all.verticalVoidLinks[0]).toEqual({
        upperSpaceId: voidL2.id,
        lowerSpaceId: lobby.id,
        overlapAreaM2: 24,
        upperSurfaceAdjacency: { kind: "air_boundary", adjacentSpaceId: lobby.id },
        lowerSurfaceAdjacency: { kind: "air_boundary", adjacentSpaceId: voidL2.id },
        boundaryOverride: "air_boundary",
      });
    });

    it("chains a 3-story open-to-below atrium across levels and separates unconditioned space area", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 3600);
      const l3 = makeLevel("L3", "Level 3", 7200);

      const spL1 = makeOutlineSpace("sp-1", "101", "Atrium Base", l1.id, RECT_6X4, { ceilingHeightMm: 3600 });
      const spL2 = makeOutlineSpace("sp-2", "201", "Atrium Mid Void", l2.id, RECT_6X4, {
        ceilingHeightMm: 3600,
        values: { [SPACE_ROLE_KEY]: "void_open_to_below" },
      });
      const spL3 = makeOutlineSpace("sp-3", "301", "Atrium Top Void", l3.id, RECT_6X4, {
        ceilingHeightMm: 3600,
        values: { [SPACE_ROLE_KEY]: "void_open_to_below" },
      });
      const storage = makeOutlineSpace(
        "sp-4",
        "102",
        "Unconditioned Storage",
        l1.id,
        [
          { x: 10000, y: 0 },
          { x: 13000, y: 0 },
          { x: 13000, y: 4000 },
          { x: 10000, y: 4000 },
        ],
        {
          ceilingHeightMm: 3600,
          values: { [SPACE_ROLE_KEY]: "unconditioned" },
        },
      );

      const all = extractModelAnalyticalBoundaries(makeModel([l1, l2, l3, spL1, spL2, spL3, storage]));
      const b1 = all.bySpaceId.get(spL1.id)!;
      const b2 = all.bySpaceId.get(spL2.id)!;
      const b3 = all.bySpaceId.get(spL3.id)!;

      expect(b1.surfaces.find((s) => s.category === "ceiling")!.adjacency).toEqual({
        kind: "air_boundary",
        adjacentSpaceId: spL2.id,
      });
      expect(b2.surfaces.find((s) => s.id === "sp-2:floor")!.adjacency).toEqual({
        kind: "air_boundary",
        adjacentSpaceId: spL1.id,
      });
      expect(b2.surfaces.find((s) => s.category === "ceiling")!.adjacency).toEqual({
        kind: "air_boundary",
        adjacentSpaceId: spL3.id,
      });
      expect(b3.surfaces.find((s) => s.id === "sp-3:floor")!.adjacency).toEqual({
        kind: "air_boundary",
        adjacentSpaceId: spL2.id,
      });
      expect(b3.surfaces.find((s) => s.category === "roof")!.adjacency).toEqual({ kind: "outside" });

      expect(all.verticalVoidLinks).toHaveLength(2);
      expect(all.verticalVoidLinks.map((l) => [l.upperSpaceId, l.lowerSpaceId])).toEqual([
        [spL2.id, spL1.id],
        [spL3.id, spL2.id],
      ]);

      // Physical floor area = L1 base (24) + unconditioned storage (12) = 36 m².
      // Occupied floor area = L1 base (24) only.
      // Excluded void area = L2 void (24) + L3 void (24) = 48 m².
      expect(all.totals.floorAreaM2).toBeCloseTo(36, 6);
      expect(all.totals.occupiedFloorAreaM2).toBeCloseTo(24, 6);
      expect(all.totals.excludedVoidAreaM2).toBeCloseTo(48, 6);
    });

    it("does not degrade an orphan void_open_to_below space without a lower space to an exterior floor", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 3600);
      const orphanVoid = makeOutlineSpace("sp-void-orphan", "201", "Upper Void", l2.id, RECT_6X4, {
        ceilingHeightMm: 3600,
        values: { [SPACE_ROLE_KEY]: "void_open_to_below" },
      });

      const res = extractSpaceAnalyticalBoundaries(makeModel([l1, l2, orphanVoid]), orphanVoid.id)!;
      const floor = res.surfaces.find((s) => s.id === "sp-void-orphan:floor")!;
      expect(floor.category).toBe("floor_interior");
      expect(floor.adjacency).toEqual({ kind: "air_boundary" });
      expect(floor.boundaryOverride).toBe("air_boundary");
      expect(res.floorAreaM2).toBe(0);
      expect(res.excludedVoidAreaM2).toBeCloseTo(24, 6);
    });
  });

  describe("4. Backwards compatibility for default spaces without overrides", () => {
    it("produces identical categories, adjacencies, and totals for stacked occupied spaces", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 3600);
      const spL1 = makeOutlineSpace("sp-l1", "101", "Room 101", l1.id, RECT_6X4, { ceilingHeightMm: 3600 });
      const spL2 = makeOutlineSpace("sp-l2", "201", "Room 201", l2.id, RECT_6X4, { ceilingHeightMm: 3000 });

      const all = extractModelAnalyticalBoundaries(makeModel([l1, l2, spL1, spL2]));
      const b1 = all.bySpaceId.get(spL1.id)!;
      const b2 = all.bySpaceId.get(spL2.id)!;

      expect(b1.spaceRole).toBe("occupied");
      expect(b2.spaceRole).toBe("occupied");
      expect(b1.excludedVoidAreaM2).toBe(0);
      expect(b2.excludedVoidAreaM2).toBe(0);
      expect(all.verticalVoidLinks).toEqual([]);
      expect(all.totals.floorAreaM2).toBeCloseTo(48, 6);
      expect(all.totals.occupiedFloorAreaM2).toBeCloseTo(48, 6);
      expect(all.totals.excludedVoidAreaM2).toBe(0);

      for (const s of [...b1.surfaces, ...b2.surfaces]) {
        expect(s.boundaryOverride).toBeUndefined();
      }
      expect(b1.surfaces.find((s) => s.id === "sp-l1:floor")!.adjacency).toEqual({ kind: "ground" });
      expect(b1.surfaces.find((s) => s.category === "ceiling")!.adjacency).toEqual({
        kind: "surface",
        adjacentSpaceId: spL2.id,
      });
      expect(b2.surfaces.find((s) => s.id === "sp-l2:floor")!.adjacency).toEqual({
        kind: "surface",
        adjacentSpaceId: spL1.id,
      });
      expect(b2.surfaces.find((s) => s.category === "roof")!.adjacency).toEqual({ kind: "outside" });
    });
  });
});
