/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asElementId,
  applyChangeset,
  canonicalJson,
  commandSchema,
  DEFAULT_SETTINGS,
  extractSpaceAnalyticalBoundaries,
  planCommit,
  SPACE_ROLE_KEY,
  withUpgradePolicy,
  type BimElement,
  type Ceiling,
  type Changeset,
  type ElementId,
  type Level,
  type ModelState,
  type Opening,
  type Room,
  type Space,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import {
  compileRoomShellFromBoundaries,
  extractRoomShell,
  modelMmToRoomLocalM,
  ROOM_SHELL_CLOSURE_FLUX_TOL_M2,
  ROOM_SHELL_COORDINATE_SYSTEM,
  roomLocalMToModelMm,
  type Point3M,
  type RoomShellSurface,
} from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const NOW = () => "2026-12-29T00:00:00.000Z";
let cmdSeq = 0;

class TestModel {
  head: ModelState;
  readonly log: Changeset[] = [];

  constructor() {
    this.head = {
      modelId: "room-shell-test",
      revision: 0 as ModelState["revision"],
      settings: DEFAULT_SETTINGS,
      elements: {},
      connections: [],
    };
  }

  ok(command: { readonly type: string } & Readonly<Record<string, unknown>>): void {
    cmdSeq += 1;
    const parsed = commandSchema.safeParse(command);
    if (!parsed.success) throw new Error(`${command.type} invalid: ${parsed.error.issues[0]?.message ?? "unknown"}`);
    const req = {
      idempotencyKey: `rs-${cmdSeq}`,
      baseRevision: this.head.revision,
      actor: { id: "agent:test", name: "Test", kind: "agent" as const },
      command: parsed.data,
    };
    const decision = withUpgradePolicy(() => true, () => planCommit(this.head, [], req, NOW, this.log));
    if (!decision.ok) throw new Error(`${command.type} refused: ${decision.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, decision.changeset))).toBe(canonicalJson(decision.model));
    this.head = decision.model;
    this.log.push(decision.changeset);
  }
}

function directModel(elements: readonly BimElement[]): ModelState {
  return {
    modelId: "room-shell-direct",
    revision: 1 as ModelState["revision"],
    settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
  };
}

function makeLevel(id: string, name: string, elevationMm: number, buildingStory = true): Level {
  return {
    id: asElementId(id),
    kind: "level",
    version: 1,
    authoredRev: {},
    name,
    elevationMm,
    ...(buildingStory ? {} : { buildingStory: false }),
  };
}

function makeRoom(id: string, number: string, name: string, outline: readonly Vec2[]): Room {
  return {
    id: asElementId(id),
    kind: "room",
    version: 1,
    authoredRev: {},
    number,
    name,
    outline,
    areaSqM: 16,
  };
}

function makeWall(
  id: string,
  levelId: ElementId,
  levelName: string,
  start: Vec2,
  end: Vec2,
  opts: { readonly height?: number; readonly thickness?: number } = {},
): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    version: 1,
    authoredRev: {},
    partition: { level: levelName, zone: "Z1", discipline: "architecture" },
    placement: { kind: "line", levelId, start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
    start,
    end,
    height: opts.height ?? 3600,
    thickness: opts.thickness ?? 200,
    wallType: "Exterior",
  };
}

function makeWindowOrOpening(
  id: string,
  host: Wall,
  openingType: "window" | "door" | "opening",
  offset: number,
  width: number,
  height: number,
  sillMm = 900,
): Opening {
  const dx = host.end.x - host.start.x;
  const dy = host.end.y - host.start.y;
  const len = Math.hypot(dx, dy) || 1;
  return {
    id: asElementId(id),
    kind: "opening",
    version: 1,
    authoredRev: {},
    hostId: host.id,
    openingType,
    mark: id.toUpperCase(),
    offset,
    width,
    height,
    position: { x: host.start.x + (dx * offset) / len, y: host.start.y + (dy * offset) / len },
    values: { "opening.sill_mm": sillMm },
  };
}

function makeCeiling(
  id: string,
  levelId: ElementId,
  outline: readonly Vec2[],
  heightMm: number,
  overrides: Partial<Ceiling> = {},
): Ceiling {
  return {
    id: asElementId(id),
    kind: "ceiling",
    version: 1,
    authoredRev: {},
    levelId,
    outline,
    form: "flat",
    heightMm,
    ...overrides,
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
    readonly slabToSlabMm?: number;
    readonly values?: Record<string, string | number | boolean>;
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
    bounds: { kind: "outline", outline },
    origin: { kind: "drawn" },
    ...(opts.ceilingHeightMm !== undefined ? { ceilingHeightMm: opts.ceilingHeightMm } : {}),
    ...(opts.slabToSlabMm !== undefined ? { slabToSlabMm: opts.slabToSlabMm } : {}),
    ...(opts.values ? { values: opts.values } : {}),
  };
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function expectPointClose(actual: Point3M, expected: readonly [number, number, number], digits = 9): void {
  expect(actual[0]).toBeCloseTo(expected[0], digits);
  expect(actual[1]).toBeCloseTo(expected[1], digits);
  expect(actual[2]).toBeCloseTo(expected[2], digits);
}

function expectVec3Close(actual: readonly [number, number, number], expected: readonly [number, number, number], digits = 6): void {
  expect(actual[0]).toBeCloseTo(expected[0], digits);
  expect(actual[1]).toBeCloseTo(expected[1], digits);
  expect(actual[2]).toBeCloseTo(expected[2], digits);
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function assertSurfaceOutwardRightHanded(s: RoomShellSurface): void {
  const v0 = s.verticesM[0]!;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 1; i + 1 < s.verticesM.length; i++) {
    const a = s.verticesM[i]!;
    const b = s.verticesM[i + 1]!;
    const c = cross3([a[0] - v0[0], a[1] - v0[1], a[2] - v0[2]], [b[0] - v0[0], b[1] - v0[1], b[2] - v0[2]]);
    sx += c[0];
    sy += c[1];
    sz += c[2];
  }
  const area = Math.hypot(sx, sy, sz) / 2;
  expect(area).toBeGreaterThan(1e-6);
  const rhr: [number, number, number] = [sx / (2 * area), sy / (2 * area), sz / (2 * area)];
  expect(dot3(rhr, s.normal)).toBeGreaterThan(0.999999);
}

function roofModel(
  holes: readonly (readonly Vec2[])[],
  opts: {
    readonly ceiling?: (m: TestModel) => void;
    readonly fill?: (m: TestModel) => void;
    readonly ceilingHeightMm?: number;
  } = {},
): ModelState {
  const m = new TestModel();
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const room = rect(0, 0, 10_000, 10_000);
  room.forEach((start, i) =>
    m.ok({
      type: "create_element",
      kind: "wall",
      elementId: `w-${i}`,
      levelId: "L1",
      placement: { kind: "line", start, end: room[(i + 1) % room.length]! },
      size: { thicknessMm: 200, heightMm: 3600 },
    }),
  );
  m.ok({
    type: "create_space",
    spaces: [
      {
        spaceId: "room",
        levelId: "L1",
        outline: room,
        number: "101",
        name: "Studio",
        ...(opts.ceilingHeightMm !== undefined ? { ceilingHeightMm: opts.ceilingHeightMm } : {}),
      },
    ],
  });
  m.ok({
    type: "create_element",
    kind: "architecture.roof",
    elementId: "roof",
    levelId: "L1",
    size: { thicknessMm: 200 },
    placement: { kind: "area", outline: room, holes: holes.map((h) => [...h]) },
    values: { "architecture.base_offset_mm": 3600, "thermal.r_value": 7 },
  });
  opts.ceiling?.(m);
  opts.fill?.(m);
  return m.head;
}

describe("extractRoomShell", () => {
  it("converts a second-floor room into right-handed Z-up room-local meters and applies level elevation once", () => {
    const l1 = makeLevel("L1", "Level 1", 0);
    const l2 = makeLevel("L2", "Level 2", 3600);
    const l3 = makeLevel("L3", "Level 3", 7200);
    const outline = rect(1000, 2000, 5000, 7000);
    const wS = makeWall("w-s", l2.id, l2.name, outline[0]!, outline[1]!);
    const wE = makeWall("w-e", l2.id, l2.name, outline[1]!, outline[2]!);
    const wN = makeWall("w-n", l2.id, l2.name, outline[2]!, outline[3]!);
    const wW = makeWall("w-w", l2.id, l2.name, outline[3]!, outline[0]!);
    const win = makeWindowOrOpening("win-1", wS, "window", 2000, 1200, 1500, 900);
    const clg = makeCeiling("clg-2", l2.id, outline, 2700);
    const sp = makeOutlineSpace("sp-201", "201", "Office", l2.id, outline);

    const model = directModel([l1, l2, l3, wS, wE, wN, wW, win, clg, sp]);
    const before = structuredClone(model);
    const res = extractRoomShell(model, sp.id);

    expect(model).toEqual(before);
    expect(res.usable).toBe(true);
    expect(res.issues).toEqual([]);

    const shell = res.shell!;
    expect(shell.coordinateSystem).toBe(ROOM_SHELL_COORDINATE_SYSTEM);
    expect(shell.watertight).toBe(true);
    expect(shell.closureFluxM2).toBeLessThan(ROOM_SHELL_CLOSURE_FLUX_TOL_M2);
    expect(to(shell.volumeM3, "m3")).toBeCloseTo(4 * 5 * 2.7, 6);
    expect(to(shell.floorAreaM2, "m2")).toBeCloseTo(20, 6);
    expect(shell.isConvex).toBe(true);
    expect(shell.reflexVertices).toEqual([]);

    // Origin stores model coordinates with L2 elevation (3.6 m) applied once.
    expect(shell.originM).toEqual([1, 2, 3.6]);
    expect(shell.verticalBounds).toMatchObject({
      baseElevationM: 3.6,
      topElevationM: 6.3,
      heightM: 2.7,
      source: "ceiling_surface",
      ceilingElementId: clg.id,
      isAmbiguousDefault: false,
    });

    // Local Z spans [0, 2.7], never [3.6, 6.3] or [7.2, 9.9].
    const allZs = shell.surfaces.flatMap((s) => s.verticesM.map((v) => v[2]));
    expect(Math.min(...allZs)).toBeCloseTo(0, 6);
    expect(Math.max(...allZs)).toBeCloseTo(2.7, 6);

    // Every surface and sub-surface obeys right-handed outward winding.
    for (const s of shell.surfaces) {
      assertSurfaceOutwardRightHanded(s);
      for (const sub of s.subSurfaces) {
        expect(sub.withinHostBounds).toBe(true);
        expect(sub.overlapsSiblingIds).toEqual([]);
        expect(sub.normal).toEqual(s.normal);
        const [a, b, c] = sub.verticesM;
        const n = cross3([b![0] - a![0], b![1] - a![1], b![2] - a![2]], [c![0] - a![0], c![1] - a![1], c![2] - a![2]]);
        const nLen = Math.hypot(n[0], n[1], n[2]);
        expect(dot3([n[0] / nLen, n[1] / nLen, n[2] / nLen], sub.normal)).toBeGreaterThan(0.999999);
      }
    }

    // Window coordinates match room-local meters on the south wall (y = 0, normal = [0, -1, 0]).
    const south = shell.surfaces.find((s) => s.sourceElementId === wS.id)!;
    expect(south.normal).toEqual([0, -1, 0]);
    const sub = south.subSurfaces[0]!;
    expect(sub.elementId).toBe(win.id);
    expect(to(sub.widthM, "m")).toBeCloseTo(1.2, 6);
    expect(to(sub.heightM, "m")).toBeCloseTo(1.5, 6);
    expect(to(sub.sillM, "m")).toBeCloseTo(0.9, 6);
    expect(to(sub.grossAreaM2, "m2")).toBeCloseTo(1.8, 6);
    expect(sub.verticesM).toHaveLength(4);
    expectPointClose(sub.verticesM[0]!, [1.4, 0, 0.9]);
    expectPointClose(sub.verticesM[1]!, [2.6, 0, 0.9]);
    expectPointClose(sub.verticesM[2]!, [2.6, 0, 2.4]);
    expectPointClose(sub.verticesM[3]!, [1.4, 0, 2.4]);

    // Round-trip back to model mm recovers exact absolute coordinates (including level elevation 3600 mm).
    expectVec3Close(roomLocalMToModelMm(shell.originM, sub.verticesM[2]!), [3600, 2000, 6000]);
    expectPointClose(modelMmToRoomLocalM(shell.originM, [3600, 2000, 6000]), [2.6, 0, 2.4]);
  });

  it("handles a concave L-shaped room and converts reflex vertices to room-local meters", () => {
    const l1 = makeLevel("L1", "Level 1", 0);
    const lShape: Vec2[] = [
      { x: 2000, y: 1000 },
      { x: 6000, y: 1000 },
      { x: 6000, y: 3000 },
      { x: 4000, y: 3000 },
      { x: 4000, y: 5000 },
      { x: 2000, y: 5000 },
    ];
    const sp = makeOutlineSpace("sp-l", "104", "L-Room", l1.id, lShape);
    const clg = makeCeiling("clg-l", l1.id, lShape, 3000);
    const res = extractRoomShell(directModel([l1, clg, sp]), sp.id);

    expect(res.usable).toBe(true);
    expect(res.issues).toEqual([]);
    expect(res.shell!.isConvex).toBe(false);
    expect(res.shell!.watertight).toBe(true);
    expect(to(res.shell!.volumeM3, "m3")).toBeCloseTo(12 * 3, 6);
    expect(res.shell!.reflexVertices).toEqual([
      { index: 3, pointM: [2, 2], interiorAngleDeg: 270 },
    ]);
  });

  it("returns structured errors for missing, inherited, deleted, non-space, geometryless, open-bounded, and bad-level inputs", () => {
    const l1 = makeLevel("L1", "Level 1", 0);
    const deletedLevel: Level & { readonly deleted: true } = {
      ...makeLevel("L-DEL", "Deleted L2", 1200),
      deleted: true,
    };
    const wall = makeWall("w1", l1.id, l1.name, { x: 0, y: 0 }, { x: 4000, y: 0 });
    const deletedSpace: Space & { readonly deleted: true } = {
      ...makeOutlineSpace("sp-del", "1", "Deleted", l1.id, rect(0, 0, 4000, 4000)),
      deleted: true,
    };
    const noGeoSpace: Space = {
      id: asElementId("sp-none"),
      kind: "space",
      version: 1,
      authoredRev: {},
      number: "2",
      name: "Unplaced",
      levelId: l1.id,
      bounds: { kind: "none" },
      origin: { kind: "drawn" },
    };
    const openBounded: Space = {
      id: asElementId("sp-open"),
      kind: "space",
      version: 1,
      authoredRev: {},
      number: "4",
      name: "Opened",
      levelId: l1.id,
      bounds: {
        kind: "bounded",
        levelId: l1.id,
        seed: { x: 2000, y: 2000 },
        outline: rect(0, 0, 4000, 4000),
        boundary: [],
        open: { near: { x: 4000, y: 2000 }, elementId: wall.id },
      },
      origin: { kind: "drawn" },
      ceilingHeightMm: 3000,
    };
    const orphanLevelSpace = makeOutlineSpace("sp-bad-lvl", "3", "Orphan", asElementId("missing-lvl"), rect(0, 0, 4000, 4000), {
      ceilingHeightMm: 3000,
    });
    const deletedLevelSpace = makeOutlineSpace("sp-del-lvl", "5", "DeletedLvl", deletedLevel.id, rect(0, 0, 4000, 4000), {
      ceilingHeightMm: 3000,
    });
    const model = directModel([l1, deletedLevel, wall, deletedSpace, noGeoSpace, openBounded, orphanLevelSpace, deletedLevelSpace]);

    expect(extractRoomShell(model, "missing")).toMatchObject({
      usable: false,
      shell: null,
      issues: [{ code: "space_not_found", severity: "error", elementIds: ["missing"] }],
    });
    expect(extractRoomShell(model, "constructor")).toMatchObject({
      usable: false,
      shell: null,
      issues: [{ code: "space_not_found", severity: "error", elementIds: ["constructor"] }],
    });
    expect(extractRoomShell(model, deletedSpace.id)).toMatchObject({
      usable: false,
      shell: null,
      issues: [{ code: "space_deleted", severity: "error", elementIds: [deletedSpace.id] }],
    });
    expect(extractRoomShell(model, wall.id)).toMatchObject({
      usable: false,
      shell: null,
      issues: [{ code: "not_a_space", severity: "error", elementIds: [wall.id] }],
    });
    expect(extractRoomShell(model, noGeoSpace.id)).toMatchObject({
      usable: false,
      shell: null,
      issues: [{ code: "no_space_geometry", severity: "error", elementIds: [noGeoSpace.id] }],
    });
    expect(extractRoomShell(model, openBounded.id)).toMatchObject({
      usable: false,
      shell: null,
      issues: [{ code: "space_boundary_open", severity: "error", elementIds: [openBounded.id, wall.id] }],
    });
    const fakeBase = extractSpaceAnalyticalBoundaries(directModel([l1, deletedLevelSpace]), deletedLevelSpace.id)!;
    expect(compileRoomShellFromBoundaries(model.elements, { ...fakeBase, spaceId: openBounded.id })).toMatchObject({
      usable: false,
      shell: null,
      issues: [{ code: "space_boundary_open", severity: "error", elementIds: [openBounded.id, wall.id] }],
    });
    expect(extractRoomShell(model, orphanLevelSpace.id)).toMatchObject({
      usable: false,
      issues: [
        expect.objectContaining({
          code: "invalid_level",
          severity: "error",
          elementIds: [orphanLevelSpace.id, "missing-lvl"],
          message: expect.stringContaining("defaulted to 0 m"),
        }),
      ],
    });
    const delLvlRes = extractRoomShell(model, deletedLevelSpace.id);
    expect(delLvlRes.usable).toBe(false);
    expect(delLvlRes.shell!.originM[2]).toBeCloseTo(1.2, 6);
    expect(delLvlRes.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid_level",
        severity: "error",
        elementIds: [deletedLevelSpace.id, deletedLevel.id],
        message: expect.stringContaining("1.2 m"),
      }),
    );
  });

  describe("vertical bounds, ceiling vs plenum", () => {
    const outline = rect(0, 0, 4000, 4000);

    it("flags default ambiguous heights as errors and fallback sources as warnings", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 3600);
      const spDefault = makeOutlineSpace("sp-def", "101", "Bare", l2.id, outline);
      const resDefault = extractRoomShell(directModel([l1, l2, spDefault]), spDefault.id);
      expect(resDefault.usable).toBe(false);
      expect(resDefault.issues).toContainEqual(
        expect.objectContaining({ code: "ambiguous_default_height", severity: "error", elementIds: [spDefault.id] }),
      );

      const spL2L = makeOutlineSpace("sp-l2l", "102", "Story", l1.id, outline);
      const resL2L = extractRoomShell(directModel([l1, l2, spL2L]), spL2L.id);
      expect(resL2L.usable).toBe(true);
      expect(resL2L.issues).toContainEqual(
        expect.objectContaining({ code: "fallback_height_source", severity: "warning", elementIds: [spL2L.id] }),
      );

      const spS2S = makeOutlineSpace("sp-s2s", "103", "Slab", l1.id, outline, { slabToSlabMm: 3500 });
      const resS2S = extractRoomShell(directModel([l1, l2, spS2S]), spS2S.id);
      expect(resS2S.usable).toBe(true);
      expect(resS2S.issues).toContainEqual(
        expect.objectContaining({ code: "fallback_height_source", severity: "warning", elementIds: [spS2S.id] }),
      );
    });

    it("excludes the plenum for a drawn ceiling under a roof and rejects overrides that include it", () => {
      const underRoof = roofModel([], {
        ceiling: (m) =>
          m.ok({
            type: "create_ceiling",
            ceilings: [{ ceilingId: "clg", levelId: "L1", outline: rect(2000, 2000, 8000, 8000), form: "flat", heightMm: 2700 }],
          }),
      });
      // Replace room with matching outline so the ceiling covers it completely.
      const l1 = makeLevel("L1", "Level 1", 0);
      const roofLvl = makeLevel("L-ROOF", "Roof", 3600, false);
      const clg = makeCeiling("clg-1", l1.id, outline, 2700);
      const spOk = makeOutlineSpace("sp-ok", "101", "Office", l1.id, outline);
      const spMatch = makeOutlineSpace("sp-match", "102", "Office", l1.id, outline, { ceilingHeightMm: 2700 });
      const spLow = makeOutlineSpace("sp-low", "103", "Office", l1.id, outline, { ceilingHeightMm: 2500 });
      const spS2S = makeOutlineSpace("sp-s2s", "104", "Office", l1.id, outline, { slabToSlabMm: 3600 });
      const spTall = makeOutlineSpace("sp-tall", "105", "Office", l1.id, outline, { ceilingHeightMm: 3500 });

      expect(extractRoomShell(directModel([l1, roofLvl, clg, spOk]), spOk.id)).toMatchObject({
        usable: true,
        issues: [],
        shell: { verticalBounds: { heightM: 2.7, source: "ceiling_surface", ceilingElementId: clg.id } },
      });
      expect(extractRoomShell(directModel([l1, roofLvl, clg, spMatch]), spMatch.id)).toMatchObject({
        usable: true,
        issues: [],
      });
      expect(extractRoomShell(directModel([l1, roofLvl, clg, spLow]), spLow.id)).toMatchObject({
        usable: true,
        issues: [
          expect.objectContaining({ code: "ceiling_height_mismatch", severity: "warning", elementIds: [spLow.id, clg.id] }),
        ],
      });
      expect(extractRoomShell(directModel([l1, roofLvl, clg, spS2S]), spS2S.id)).toMatchObject({
        usable: false,
        issues: [
          expect.objectContaining({ code: "ceiling_plenum_included", severity: "error", elementIds: [spS2S.id, clg.id] }),
        ],
      });
      expect(extractRoomShell(directModel([l1, roofLvl, clg, spTall]), spTall.id)).toMatchObject({
        usable: false,
        issues: [
          expect.objectContaining({ code: "ceiling_plenum_included", severity: "error", elementIds: [spTall.id, clg.id] }),
        ],
      });

      // Partial ceiling in roofModel (6x6 m ceiling covering centroid of 10x10 m room) warns on partial coverage.
      const partialRes = extractRoomShell(underRoof, "room");
      expect(partialRes.issues).toContainEqual(
        expect.objectContaining({ code: "partial_ceiling_coverage", severity: "warning", elementIds: ["room", "clg"] }),
      );
    });

    it("skips open_to_structure markers for bounds, guards stale precomputed bounds, and warns on cloud or holed ceilings", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 3600);
      const openClg = makeCeiling("clg-open", l1.id, outline, 2700, { form: "open_to_structure" });
      const cloudClg = makeCeiling("clg-cloud", l1.id, outline, 2700, { form: "cloud" });
      const holedClg = makeCeiling("clg-hole", l1.id, outline, 2700, { holes: [rect(1000, 1000, 2000, 2000)] });
      const sp = makeOutlineSpace("sp-1", "101", "Room", l1.id, outline);

      const withoutOpen = extractRoomShell(directModel([l1, l2, sp]), sp.id);
      const withOpen = directModel([l1, l2, openClg, sp]);
      const openRes = extractRoomShell(withOpen, sp.id);
      expect(openRes.usable).toBe(withoutOpen.usable);
      expect(openRes.shell?.verticalBounds).toEqual(withoutOpen.shell?.verticalBounds);
      expect(openRes.shell?.verticalBounds.ceilingElementId).toBeUndefined();
      expect(openRes.shell?.verticalBounds.solidCeilingIds).toBeUndefined();
      expect(openRes.issues).toEqual(withoutOpen.issues);
      expect(openRes.issues).toContainEqual(
        expect.objectContaining({ code: "fallback_height_source", severity: "warning", elementIds: [sp.id] }),
      );

      // Keep the defensive guard for precomputed bounds that still cite an open-to-structure marker.
      const baseBounds = extractSpaceAnalyticalBoundaries(withOpen, sp.id);
      if (!baseBounds) throw new Error("expected analytical boundaries");
      const staleRes = compileRoomShellFromBoundaries(withOpen.elements, {
        ...baseBounds,
        verticalBounds: {
          ...baseBounds.verticalBounds,
          source: "ceiling_surface",
          ceilingElementId: openClg.id,
          heightMm: 2700,
          topElevationMm: 2700,
        },
      });
      expect(staleRes.usable).toBe(false);
      expect(staleRes.shell?.verticalBounds.solidCeilingIds).toBeUndefined();
      expect(staleRes.issues).toContainEqual(
        expect.objectContaining({ code: "open_to_structure_ceiling", severity: "error", elementIds: [sp.id, openClg.id] }),
      );

      const cloudRes = extractRoomShell(directModel([l1, l2, cloudClg, sp]), sp.id);
      expect(cloudRes.shell?.verticalBounds.solidCeilingIds).toBeUndefined();
      expect(cloudRes.issues).toContainEqual(
        expect.objectContaining({ code: "partial_ceiling_coverage", severity: "warning", elementIds: [sp.id, cloudClg.id] }),
      );

      const holedRes = extractRoomShell(directModel([l1, l2, holedClg, sp]), sp.id);
      expect(holedRes.shell?.verticalBounds.solidCeilingIds).toEqual([holedClg.id]);
      expect(holedRes.issues).toContainEqual(
        expect.objectContaining({ code: "partial_ceiling_coverage", severity: "warning", elementIds: [sp.id, holedClg.id] }),
      );

      const flatClg = makeCeiling("clg-flat", l1.id, outline, 2700);
      const soffitClg = makeCeiling("clg-soffit", l1.id, rect(0, 0, 2000, 2000), 2500, { form: "soffit" });
      const spExplicit = makeOutlineSpace("sp-exp", "102", "Room", l1.id, outline, { ceilingHeightMm: 2700 });
      const soffitRes = extractRoomShell(directModel([l1, l2, flatClg, soffitClg, spExplicit]), spExplicit.id);
      expect(soffitRes.usable).toBe(true);
      expect(soffitRes.shell?.verticalBounds.solidCeilingIds).toEqual([flatClg.id]);
    });

    it("supports sloped ceilings without false plenum errors and catches flattened overrides", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 4000);
      const slopedClg = makeCeiling("clg-slope", l1.id, outline, 2700, {
        form: "sloped",
        reference: { x: 0, y: 0 },
        slope: { directionDeg: 0, pitch: 0.1 },
      });
      const spAuto = makeOutlineSpace("sp-auto", "101", "Vaulted", l1.id, outline);
      const spFlat = makeOutlineSpace("sp-flat", "102", "Flattened", l1.id, outline, { ceilingHeightMm: 2900 });

      expect(extractRoomShell(directModel([l1, l2, slopedClg, spAuto]), spAuto.id)).toMatchObject({
        usable: true,
        issues: [],
      });
      expect(extractRoomShell(directModel([l1, l2, slopedClg, spFlat]), spFlat.id)).toMatchObject({
        usable: false,
        issues: [
          expect.objectContaining({ code: "ceiling_plenum_included", severity: "error", elementIds: [spFlat.id, slopedClg.id] }),
        ],
      });

      // Inset sloped ceiling (no shell corner inside ceiling) still catches 190 mm plenum penetration at x = 100 mm.
      const insetSloped = makeCeiling("clg-inset", l1.id, rect(100, 100, 3900, 3900), 2700, {
        form: "sloped",
        reference: { x: 0, y: 0 },
        slope: { directionDeg: 0, pitch: 0.1 },
      });
      expect(extractRoomShell(directModel([l1, l2, insetSloped, spFlat]), spFlat.id)).toMatchObject({
        usable: false,
        issues: [
          expect.objectContaining({ code: "ceiling_plenum_included", severity: "error", elementIds: [spFlat.id, insetSloped.id] }),
        ],
      });
    });

    it("detects ceilings missed by the centroid probe (centered hole and reversed multi-outline room IDs)", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const l2 = makeLevel("L2", "Level 2", 4000);
      const outline = rect(0, 0, 4000, 4000);
      const holeAtCentroid = makeCeiling("clg-cent-hole", l1.id, outline, 2700, {
        holes: [rect(1500, 1500, 2500, 2500)],
      });
      const spTall = makeOutlineSpace("sp-tall", "101", "Atrium", l1.id, outline, { ceilingHeightMm: 3500 });
      const holeRes = extractRoomShell(directModel([l1, l2, holeAtCentroid, spTall]), spTall.id);
      expect(holeRes.usable).toBe(false);
      expect(holeRes.issues).toContainEqual(
        expect.objectContaining({ code: "ceiling_plenum_included", severity: "error", elementIds: [spTall.id, holeAtCentroid.id] }),
      );
      expect(holeRes.issues).toContainEqual(
        expect.objectContaining({ code: "partial_ceiling_coverage", severity: "warning", elementIds: [spTall.id, holeAtCentroid.id] }),
      );

      // Two-outline space built from genuine Room elements: reversing roomIds keeps geometry and results identical.
      const roomA = makeRoom("r-a", "1", "A", rect(0, 0, 4000, 4000));
      const roomB = makeRoom("r-b", "2", "B", rect(6000, 0, 10_000, 4000));
      const clgA = makeCeiling("clg-a", l1.id, rect(0, 0, 4000, 4000), 2700);
      const runSuite = (roomIds: readonly ElementId[], ceilingHeightMm?: number) => {
        const suite: Space = {
          id: asElementId("suite"),
          kind: "space",
          version: 1,
          authoredRev: {},
          number: "100",
          name: "Suite",
          levelId: l1.id,
          bounds: { kind: "rooms", roomIds },
          origin: { kind: "drawn" },
          ...(ceilingHeightMm !== undefined ? { ceilingHeightMm } : {}),
        };
        return extractRoomShell(directModel([l1, l2, roomA, roomB, suite, clgA]), suite.id);
      };
      const fwdExplicit = runSuite([roomA.id, roomB.id], 3500);
      const revExplicit = runSuite([roomB.id, roomA.id], 3500);
      for (const res of [fwdExplicit, revExplicit]) {
        expect(res.usable).toBe(false);
        expect(res.shell).not.toBeNull();
        expect(to(res.shell!.volumeM3, "m3")).toBeCloseTo(112, 5);
        expect(res.issues).toContainEqual(
          expect.objectContaining({ code: "ceiling_plenum_included", severity: "error", elementIds: [asElementId("suite"), clgA.id] }),
        );
        expect(res.issues).toContainEqual(
          expect.objectContaining({ code: "partial_ceiling_coverage", severity: "warning", elementIds: [asElementId("suite"), clgA.id] }),
        );
      }

      // Automatic multi-outline height is flagged as ambiguous regardless of roomIds order.
      const fwdAuto = runSuite([roomA.id, roomB.id]);
      const revAuto = runSuite([roomB.id, roomA.id]);
      for (const res of [fwdAuto, revAuto]) {
        expect(res.usable).toBe(false);
        expect(res.shell).not.toBeNull();
        expect(res.issues).toContainEqual(
          expect.objectContaining({ code: "ambiguous_multi_outline_height", severity: "error", elementIds: [asElementId("suite"), clgA.id] }),
        );
      }
    });

    describe("height resolution across room outlines", () => {
      const level = makeLevel("L1", "Level 1", 0);
      const upper = makeLevel("L2", "Level 2", 4000);
      const a = makeRoom("a", "1", "A", outline);
      const b = makeRoom("b", "2", "B", rect(6000, 0, 10_000, 4000));
      const ceilingA = makeCeiling("clg-a", level.id, a.outline, 2700);
      const ceilingB = makeCeiling("clg-b", level.id, b.outline, 2700);

      function bothOrders(ceilings: Ceiling[], overrides: Pick<Space, "ceilingHeightMm" | "slabToSlabMm"> = {}) {
        return [[a.id, b.id], [b.id, a.id]].map((roomIds) => {
          const suite: Space = {
            ...makeOutlineSpace("suite", "100", "Suite", level.id, outline),
            bounds: { kind: "rooms", roomIds },
            ...overrides,
          };
          const model = directModel([level, upper, a, b, suite, ...ceilings]);
          const result = extractRoomShell(model, suite.id);
          expect(result.shell).not.toBeNull();
          expect(compileRoomShellFromBoundaries(model.elements, extractSpaceAnalyticalBoundaries(model, suite.id)!)).toEqual(result);
          return result;
        });
      }

      it("rejects different automatic bounds even when both ceilings exceed 99% coverage", () => {
        const holed = { ...ceilingB, holes: [rect(7900, 1900, 8100, 2100)] };
        for (const result of bothOrders([ceilingA, holed])) {
          expect(result.usable).toBe(false);
          expect(result.issues).toContainEqual(expect.objectContaining({
            code: "ambiguous_multi_outline_height", severity: "error", elementIds: ["suite", "clg-a", "clg-b"],
          }));
        }
        for (const result of bothOrders([ceilingA, ceilingB])) {
          expect(result.usable).toBe(true);
          expect(result.issues).toEqual([]);
          expect(result.shell!.volumeM3).toBeCloseTo(86.4);
        }
      });

      it("recognizes a governing soffit in the second room in either order", () => {
        const soffit = { ...ceilingB, role: "soffit" as const, heightMm: 2400 };
        for (const result of bothOrders([ceilingA, soffit])) {
          expect(result.usable).toBe(false);
          expect(result.shell!.verticalBounds.governingCeilingIds).toEqual(["clg-a", "clg-b"]);
          expect(result.shell!.verticalBounds.solidCeilingIds).toEqual(["clg-a"]);
          expect(result.issues).toContainEqual(expect.objectContaining({
            code: "ambiguous_multi_outline_height", severity: "error", elementIds: ["suite", "clg-a", "clg-b"],
          }));
          expect(result.issues.some(i => i.code === "ceiling_plenum_included")).toBe(false);
        }
      });

      it("treats a secondary soffit consistently with explicit heights and flags divergent automatic heights", () => {
        const soffit = makeCeiling("soffit", level.id, rect(1500, 1500, 2500, 2500), 2400, { role: "soffit" });
        for (const overrides of [{ ceilingHeightMm: 3500 }, { slabToSlabMm: 3500 }]) {
          for (const result of bothOrders([soffit], overrides)) {
            expect(result.usable).toBe(true);
            expect(result.shell!.volumeM3).toBeCloseTo(112);
            expect(result.issues.every((i) => i.code === "fallback_height_source")).toBe(true);
          }
        }
        for (const result of bothOrders([soffit])) {
          expect(result.usable).toBe(false);
          expect(result.issues).toContainEqual(expect.objectContaining({ code: "ambiguous_multi_outline_height" }));
        }
      });
    });

    it("attributes invalid plenum geometry only to rooms it can overlap", () => {
      const level = makeLevel("L1", "Level 1", 0);
      const lp = makeLevel("LP", "Plenum", 2900, false);
      const room = makeOutlineSpace("room", "1", "Office", level.id, outline, { ceilingHeightMm: 2900 });
      const check = (ring: Vec2[], elevationMm: number) => {
        const plenum = makeOutlineSpace("pl", "P", "Plenum", lp.id, ring, { values: { [SPACE_ROLE_KEY]: "plenum" } });
        return extractRoomShell(directModel([level, { ...lp, elevationMm }, room, plenum]), room.id);
      };
      const damaged = (ring: Vec2[]) => ring.map((p, i) => i === 1 ? { ...p, y: NaN } : p);
      const far = rect(50_000, 50_000, 54_000, 54_000);
      expect(check(damaged(far), 2900)).toMatchObject({ usable: true, issues: [] });
      expect(check(far, NaN)).toMatchObject({ usable: true, issues: [] });
      for (const result of [check(damaged(outline), 2900), check(outline, NaN)]) {
        expect(result.usable).toBe(false);
        expect(result.issues).toContainEqual(expect.objectContaining({
          code: "non_finite_geometry", severity: "error", elementIds: ["room", "pl"],
        }));
      }
    });

    it("requires a separator below the plenum floor over the overlapping area", () => {
      const level = makeLevel("L1", "Level 1", 0);
      const lp = makeLevel("LP", "Plenum", 2900, false);
      const room = makeOutlineSpace("room", "1", "Office", level.id, outline, { ceilingHeightMm: 2900 });
      const plenum = makeOutlineSpace("pl", "P", "Plenum", lp.id, outline, { values: { [SPACE_ROLE_KEY]: "plenum" } });
      const check = (ceiling: Ceiling) => extractRoomShell(directModel([level, lp, room, plenum, ceiling]), room.id);
      const high = makeCeiling("high", level.id, outline, 3600);
      const sloped = makeCeiling("slope", level.id, outline, 2900, { form: "sloped", slope: { directionDeg: 0, pitch: 0.1 } });
      for (const ceiling of [high, sloped]) {
        expect(check(ceiling).issues).toContainEqual(expect.objectContaining({
          code: "missing_ceiling_below_plenum", severity: "warning", elementIds: ["room", "pl"],
        }));
      }
      expect(check({ ...high, heightMm: 2900 }).issues).toEqual([]);
    });

    it("detects role:cloud, combined ceiling halves, off-center plenums, small soffits, and NaN ceiling height", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const lp = makeLevel("LP", "Plenum", 2900, false);
      const l2 = makeLevel("L2", "Level 2", 4000);
      const sp = makeOutlineSpace("sp-1", "101", "Room", l1.id, outline, { ceilingHeightMm: 3500 });

      // Flat ceiling with explicit role: "cloud" behaves like a cloud (warning only, no ceiling_plenum_included).
      const roleCloud = makeCeiling("clg-role-cloud", l1.id, outline, 2700, { form: "flat", role: "cloud" });
      const roleCloudRes = extractRoomShell(directModel([l1, l2, roleCloud, sp]), sp.id);
      expect(roleCloudRes.issues).toContainEqual(
        expect.objectContaining({ code: "partial_ceiling_coverage", severity: "warning", elementIds: [sp.id, roleCloud.id] }),
      );
      expect(roleCloudRes.issues.some((i) => i.code === "ceiling_plenum_included")).toBe(false);

      // Two adjacent coplanar ceiling halves covering 100% produce zero partial_ceiling_coverage warnings.
      const spMatched = makeOutlineSpace("sp-2", "102", "Split", l1.id, outline, { ceilingHeightMm: 2700 });
      const halfW = makeCeiling("clg-w", l1.id, rect(0, 0, 2000, 4000), 2700);
      const halfE = makeCeiling("clg-e", l1.id, rect(2000, 0, 4000, 4000), 2700);
      const halvesRes = extractRoomShell(directModel([l1, l2, halfW, halfE, spMatched]), spMatched.id);
      expect(halvesRes.usable).toBe(true);
      expect(halvesRes.issues.some((i) => i.code === "partial_ceiling_coverage")).toBe(false);

      // Off-center partial plenum (x=0..1100 at 2.9 m) penetrated by a 3.5 m room triggers mismatch + missing separator.
      const partialPlenum = makeOutlineSpace("plenum-part", "101P", "Plenum", lp.id, rect(0, 0, 1100, 4000), {
        values: { [SPACE_ROLE_KEY]: "plenum" },
      });
      const offCenterRes = extractRoomShell(directModel([l1, lp, l2, sp, partialPlenum]), sp.id);
      expect(offCenterRes.usable).toBe(false);
      expect(offCenterRes.issues).toContainEqual(
        expect.objectContaining({ code: "plenum_elevation_mismatch", severity: "error", elementIds: [sp.id, partialPlenum.id] }),
      );
      expect(offCenterRes.issues).toContainEqual(
        expect.objectContaining({ code: "missing_ceiling_below_plenum", severity: "warning", elementIds: [sp.id, partialPlenum.id] }),
      );

      // Small off-center soffit below an otherwise uncovered full plenum still warns missing_ceiling_below_plenum.
      const fullPlenum = makeOutlineSpace("plenum-full", "102P", "Plenum", lp.id, outline, {
        values: { [SPACE_ROLE_KEY]: "plenum" },
      });
      const spPlenumAligned = makeOutlineSpace("sp-align", "103", "Room", l1.id, outline, { ceilingHeightMm: 2900 });
      const smallSoffit = makeCeiling("soffit-1", l1.id, rect(0, 0, 800, 800), 2900, { form: "soffit" });
      const soffitRes = extractRoomShell(directModel([l1, lp, l2, spPlenumAligned, fullPlenum, smallSoffit]), spPlenumAligned.id);
      expect(soffitRes.issues).toContainEqual(
        expect.objectContaining({ code: "missing_ceiling_below_plenum", severity: "warning", elementIds: [spPlenumAligned.id, fullPlenum.id] }),
      );

      // Overlapping ceiling with heightMm: NaN returns non_finite_geometry instead of silently passing.
      const nanCeiling = makeCeiling("clg-nan", l1.id, outline, NaN);
      const nanRes = extractRoomShell(directModel([l1, l2, nanCeiling, sp]), sp.id);
      expect(nanRes.usable).toBe(false);
      expect(nanRes.issues).toContainEqual(
        expect.objectContaining({ code: "non_finite_geometry", severity: "error", elementIds: [sp.id, nanCeiling.id] }),
      );
    });

    it("warns when a small soffit sets the height but leaves the room open to the plenum", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const lp = makeLevel("LP", "Plenum", 2900, false);
      const l2 = makeLevel("L2", "Level 2", 4000);
      const soffit = makeCeiling("soffit", l1.id, rect(1000, 1000, 3000, 3000), 2900, { role: "soffit" });
      const room = makeOutlineSpace("room", "101", "Room", l1.id, outline);
      const plenum = makeOutlineSpace("pl", "101P", "Plenum", lp.id, outline, { values: { [SPACE_ROLE_KEY]: "plenum" } });
      const result = extractRoomShell(directModel([l1, lp, l2, soffit, room, plenum]), room.id);
      expect(result.shell?.verticalBounds.ceilingElementId).toBe(soffit.id);
      expect(result.shell?.verticalBounds.solidCeilingIds).toBeUndefined();
      expect(result.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: "partial_ceiling_coverage", severity: "warning", elementIds: [room.id, soffit.id] }),
        expect.objectContaining({ code: "missing_ceiling_below_plenum", severity: "warning", elementIds: [room.id, plenum.id] }),
      ]));
    });

    it("detects sloped room overlap into a non-story plenum and missing solid ceiling with open_to_structure", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const lp = makeLevel("LP", "Plenum", 2900, false);
      const l2 = makeLevel("L2", "Level 2", 4000);
      const slopedClg = makeCeiling("clg-slope", l1.id, outline, 2700, {
        form: "sloped",
        reference: { x: 0, y: 0 },
        slope: { directionDeg: 0, pitch: 0.1 },
      });
      const spSloped = makeOutlineSpace("sp-slope", "101", "Sloped", l1.id, outline);
      const spPlenum = makeOutlineSpace("sp-plenum", "101P", "Plenum", lp.id, outline, { values: { [SPACE_ROLE_KEY]: "plenum" } });

      const slopeRes = extractRoomShell(directModel([l1, lp, l2, slopedClg, spSloped, spPlenum]), spSloped.id);
      expect(slopeRes.usable).toBe(false);
      expect(slopeRes.issues).toContainEqual(
        expect.objectContaining({ code: "plenum_elevation_mismatch", severity: "error", elementIds: [spSloped.id, spPlenum.id, slopedClg.id] }),
      );

      // An open_to_structure ceiling plus matching explicit height still warns that no solid ceiling separates room and plenum.
      const openClg = makeCeiling("clg-open", l1.id, outline, 2900, { form: "open_to_structure" });
      const spOpen = makeOutlineSpace("sp-open-plenum", "102", "Open", l1.id, outline, { ceilingHeightMm: 2900 });
      const openRes = extractRoomShell(directModel([l1, lp, l2, openClg, spOpen, spPlenum]), spOpen.id);
      expect(openRes.issues).toContainEqual(
        expect.objectContaining({ code: "missing_ceiling_below_plenum", severity: "warning", elementIds: [spOpen.id, spPlenum.id] }),
      );
    });

    it("supports rotated geometry, wall_height fallback, and roof_surface bounds", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const rot: Vec2[] = [
        { x: 1000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 7000 },
        { x: -3000, y: 3000 },
      ];
      const walls = rot.map((start, i) => makeWall(`rw-${i}`, l1.id, l1.name, start, rot[(i + 1) % rot.length]!, { height: 3300 }));
      const win = makeWindowOrOpening("rwin-1", walls[0]!, "window", 2500, 1200, 1400, 900);
      const spRot = makeOutlineSpace("sp-rot", "105", "Rotated", l1.id, rot);
      const rotRes = extractRoomShell(directModel([l1, ...walls, win, spRot]), spRot.id);
      expect(rotRes.usable).toBe(true);
      expect(rotRes.shell!.verticalBounds.source).toBe("wall_height");
      expect(rotRes.issues).toContainEqual(
        expect.objectContaining({ code: "fallback_height_source", severity: "warning", elementIds: [spRot.id] }),
      );
      expect(to(rotRes.shell!.volumeM3, "m3")).toBeCloseTo(25 * 3.3, 5);
      for (const s of rotRes.shell!.surfaces) assertSurfaceOutwardRightHanded(s);

      // Real roof_surface bound (no ceiling element, height derived from roof underside).
      const roofRes = extractRoomShell(roofModel([]), "room");
      expect(roofRes.usable).toBe(true);
      expect(roofRes.issues).toEqual([]);
      expect(roofRes.shell!.verticalBounds).toMatchObject({
        source: "roof_surface",
        hasRoofAbove: true,
        roofElementId: "roof",
        heightM: 3.6,
        isAmbiguousDefault: false,
      });
    });

    it("checks plenum spaces above rooms and warns when a plenum itself is selected", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const lp = makeLevel("LP", "Plenum", 2700);
      const l2 = makeLevel("L2", "Level 2", 3600);
      const clg = makeCeiling("clg-1", l1.id, outline, 2700);
      const spRoom = makeOutlineSpace("sp-room", "101", "Office", l1.id, outline);
      const spPlenum = makeOutlineSpace("sp-plenum", "101P", "Plenum", lp.id, outline, { values: { [SPACE_ROLE_KEY]: "plenum" } });

      // Aligned room ceiling + drawn ceiling + plenum above -> clean!
      expect(extractRoomShell(directModel([l1, lp, l2, clg, spRoom, spPlenum]), spRoom.id)).toMatchObject({
        usable: true,
        issues: [],
      });

      // Missing ceiling element below plenum -> warning naming both spaces.
      const spNoClg = makeOutlineSpace("sp-no-clg", "101", "Office", l1.id, outline, { ceilingHeightMm: 2700 });
      expect(extractRoomShell(directModel([l1, lp, l2, spNoClg, spPlenum]), spNoClg.id)).toMatchObject({
        usable: true,
        issues: [
          expect.objectContaining({ code: "missing_ceiling_below_plenum", severity: "warning", elementIds: [spNoClg.id, spPlenum.id] }),
        ],
      });

      // Room extends up into plenum -> error.
      const spOverlap = makeOutlineSpace("sp-over", "101", "Office", l1.id, outline, { ceilingHeightMm: 3600 });
      expect(extractRoomShell(directModel([l1, lp, l2, spOverlap, spPlenum]), spOverlap.id).issues).toContainEqual(
        expect.objectContaining({ code: "plenum_elevation_mismatch", severity: "error", elementIds: [spOverlap.id, spPlenum.id] }),
      );

      // Gap below plenum -> warning.
      const spLow = makeOutlineSpace("sp-low", "101", "Office", l1.id, outline, { ceilingHeightMm: 2400 });
      expect(extractRoomShell(directModel([l1, lp, l2, spLow, spPlenum]), spLow.id).issues).toContainEqual(
        expect.objectContaining({ code: "plenum_elevation_mismatch", severity: "warning", elementIds: [spLow.id, spPlenum.id] }),
      );

      // Selecting the plenum itself -> warning.
      expect(extractRoomShell(directModel([l1, lp, l2, clg, spRoom, spPlenum]), spPlenum.id).issues).toContainEqual(
        expect.objectContaining({ code: "plenum_space_selected", severity: "warning", elementIds: [spPlenum.id] }),
      );
    });
  });

  describe("sub-surfaces and openings", () => {
    it("reports out-of-bounds sub-surfaces and deduplicates overlapping sibling pairs", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const outline = rect(0, 0, 4000, 4000);
      const wS = makeWall("w-s", l1.id, l1.name, outline[0]!, outline[1]!, { height: 3000 });
      const wE = makeWall("w-e", l1.id, l1.name, outline[1]!, outline[2]!, { height: 3000 });
      const wN = makeWall("w-n", l1.id, l1.name, outline[2]!, outline[3]!, { height: 3000 });
      const wW = makeWall("w-w", l1.id, l1.name, outline[3]!, outline[0]!, { height: 3000 });
      const clg = makeCeiling("clg", l1.id, outline, 3000);
      const sp = makeOutlineSpace("sp-1", "101", "Room", l1.id, outline);

      const tallWin = makeWindowOrOpening("win-tall", wS, "window", 2000, 1000, 2600, 900);
      const oobRes = extractRoomShell(directModel([l1, wS, wE, wN, wW, clg, sp, tallWin]), sp.id);
      expect(oobRes.usable).toBe(false);
      expect(oobRes.issues).toContainEqual(
        expect.objectContaining({
          code: "sub_surface_out_of_bounds",
          severity: "error",
          elementIds: [sp.id, wS.id, tallWin.id],
        }),
      );

      const winA = makeWindowOrOpening("win-a", wS, "window", 1500, 1400, 1200, 900);
      const winB = makeWindowOrOpening("win-b", wS, "window", 2200, 1400, 1200, 900);
      const ovRes = extractRoomShell(directModel([l1, wS, wE, wN, wW, clg, sp, winA, winB]), sp.id);
      expect(ovRes.usable).toBe(false);
      const ovIssues = ovRes.issues.filter((i) => i.code === "sub_surface_sibling_overlap");
      expect(ovIssues).toHaveLength(1);
      expect(ovIssues[0]).toMatchObject({
        severity: "error",
        elementIds: [sp.id, wS.id, winA.id, winB.id],
      });
    });

    it("reports unfilled openings on exterior and interior walls without duplicating clean doors/windows", () => {
      const l1 = makeLevel("L1", "Level 1", 0);
      const left = rect(0, 0, 4000, 4000);
      const right = rect(4000, 0, 8000, 4000);
      const wS = makeWall("w-s", l1.id, l1.name, left[0]!, left[1]!, { height: 3000 });
      const wMid = makeWall("w-mid", l1.id, l1.name, left[1]!, left[2]!, { height: 3000 });
      const wN = makeWall("w-n", l1.id, l1.name, left[2]!, left[3]!, { height: 3000 });
      const wW = makeWall("w-w", l1.id, l1.name, left[3]!, left[0]!, { height: 3000 });
      const extHole = makeWindowOrOpening("op-ext", wS, "opening", 2000, 1000, 1000, 900);
      const intHole = makeWindowOrOpening("op-int", wMid, "opening", 2000, 900, 2100, 0);
      const door = makeWindowOrOpening("dr-1", wN, "door", 2000, 900, 2100, 0);
      const clg = makeCeiling("clg", l1.id, left, 3000);
      const spA = makeOutlineSpace("sp-a", "101", "A", l1.id, left);
      const spB = makeOutlineSpace("sp-b", "102", "B", l1.id, right);

      const res = extractRoomShell(directModel([l1, wS, wMid, wN, wW, extHole, intHole, door, clg, spA, spB]), spA.id);
      expect(res.usable).toBe(true);
      expect(res.issues).toEqual([
        expect.objectContaining({
          code: "unfilled_exterior_opening",
          severity: "warning",
          elementIds: [spA.id, wS.id, extHole.id],
        }),
        expect.objectContaining({
          code: "unfilled_interior_opening",
          severity: "warning",
          elementIds: [spA.id, wMid.id, intHole.id],
        }),
      ]);
    });

    it("reports a roof opening spanning the room through a smaller ceiling cut exactly once", () => {
      const model = roofModel([rect(500, 500, 9500, 9500)], {
        ceiling: m => m.ok({ type: "create_ceiling", ceilings: [{
          ceilingId: "act", levelId: "L1", outline: rect(1000, 1000, 9000, 9000),
          heightMm: 2400, holes: [rect(2000, 2000, 3000, 3000)],
        }] }),
      });
      const room = makeOutlineSpace("inner", "102", "Studio", asElementId("L1"), rect(1000, 1000, 9000, 9000));
      const result = extractRoomShell({ ...model, elements: { ...model.elements, inner: room } }, room.id);
      expect(result.issues.filter(i => i.code === "unfilled_exterior_opening")).toEqual([
        expect.objectContaining({ surfaceId: "inner:ceiling", elementIds: ["inner", "act", "roof"] }),
      ]);
      expect(result.issues.some(i => i.code === "unfilled_interior_opening")).toBe(false);
    });

    it("reports empty roof openings once, unstated roofed openings, and skips ceiling-isolated roof openings", () => {
      const hole = rect(1000, 1000, 3000, 3000);

      const emptyRes = extractRoomShell(roofModel([hole], { ceilingHeightMm: 3600 }), "room");
      expect(emptyRes.issues.filter((i) => i.code === "unfilled_exterior_opening")).toEqual([
        expect.objectContaining({ severity: "warning", elementIds: ["room", "roof"] }),
      ]);
      expect(emptyRes.issues.filter((i) => i.code === "roofed_opening")).toEqual([]);

      const unstatedRes = extractRoomShell(
        roofModel([hole], {
          ceilingHeightMm: 3600,
          fill: (m) =>
            m.ok({
              type: "place_part",
              partId: "curb",
              typeId: "type-curb",
              levelId: "L1",
              position: { x: 2000, y: 2000 },
              offsetMm: 3500,
              rotationDeg: 0,
              mark: "C-1",
              values: {},
              partType: {
                familyName: "Box",
                typeName: "Curb",
                category: "generic",
                typeParams: [],
                typeValues: {},
                instanceParams: [],
                connectors: [],
                symbol: [{ kind: "rect", center: [0, 0], size: [2100, 2100] }],
                tagFields: ["mark"],
                geometry: [{ kind: "box", center: [0, 0, 400], size: [2100, 2100, 800] }],
                source: { kind: "builtin", libraryVersion: "test" },
              },
            }),
        }),
        "room",
      );
      expect(unstatedRes.issues).toContainEqual(
        expect.objectContaining({ code: "roofed_opening", severity: "warning", elementIds: ["room", "roof", "curb"] }),
      );

      const ceilingCoveredRes = extractRoomShell(
        roofModel([hole], {
          ceiling: (m) =>
            m.ok({
              type: "create_ceiling",
              ceilings: [{ ceilingId: "clg", levelId: "L1", outline: rect(0, 0, 10_000, 10_000), form: "flat", heightMm: 2700 }],
            }),
        }),
        "room",
      );
      expect(ceilingCoveredRes.usable).toBe(true);
      expect(ceilingCoveredRes.issues).toEqual([]);
      expect(ceilingCoveredRes.shell!.verticalBounds).toMatchObject({
        source: "ceiling_surface",
        ceilingElementId: "clg",
        roofElementId: "roof",
        heightM: 2.7,
        isAmbiguousDefault: false,
      });
      const topZs = ceilingCoveredRes.shell!.surfaces.flatMap((s) => s.verticesM.map((v) => v[2]));
      expect(Math.max(...topZs)).toBeCloseTo(2.7, 6);
      const roofSurface = ceilingCoveredRes.shell!.surfaces.find((s) => s.roofedOpenings && s.roofedOpenings.length > 0)!;
      expect(roofSurface.roofedOpenings).toEqual([
        expect.objectContaining({ hostElementId: "roof", elementId: "clg", reason: "ceiling" }),
      ]);
    });
  });

  describe("shell integrity guards on corrupted boundary outputs", () => {
    function cleanBase() {
      const l1 = makeLevel("L1", "Level 1", 0);
      const outline = rect(0, 0, 4000, 4000);
      const clg = makeCeiling("clg", l1.id, outline, 3000);
      const sp = makeOutlineSpace("sp-1", "101", "Room", l1.id, outline);
      const model = directModel([l1, clg, sp]);
      const base = extractSpaceAnalyticalBoundaries(model, sp.id)!;
      return { model, sp, base };
    }

    it("detects inverted whole-shell winding", () => {
      const { model, sp, base } = cleanBase();
      const inverted = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        surfaces: base.surfaces.map((s) => ({
          ...s,
          verticesMm: [...s.verticesMm].reverse(),
          normal: [-s.normal[0], -s.normal[1], -s.normal[2]],
        })),
      });
      expect(inverted.usable).toBe(false);
      expect(inverted.shell!.watertight).toBe(false);
      expect(inverted.issues).toContainEqual(
        expect.objectContaining({ code: "winding_mismatch", severity: "error", elementIds: [sp.id] }),
      );
    });

    it("detects non-watertight flux from geometry alone and negative kernel flux", () => {
      const { model, sp, base } = cleanBase();
      const openTop = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        surfaces: base.surfaces.filter((s) => s.category !== "roof" && s.category !== "ceiling"),
      });
      expect(openTop.usable).toBe(false);
      expect(openTop.shell!.watertight).toBe(false);
      expect(openTop.issues).toContainEqual(
        expect.objectContaining({ code: "non_watertight", severity: "error", elementIds: [sp.id] }),
      );

      const negFlux = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        closureFluxM2: -0.5,
      });
      expect(negFlux.usable).toBe(false);
      expect(negFlux.shell!.watertight).toBe(false);
      expect(negFlux.issues).toContainEqual(
        expect.objectContaining({ code: "non_watertight", severity: "error", elementIds: [sp.id] }),
      );
    });

    it("detects invalid volume and kernel-vs-local volume mismatch independently", () => {
      const { model, sp, base } = cleanBase();
      const zeroVol = compileRoomShellFromBoundaries(model.elements, { ...base, volumeM3: 0 });
      expect(zeroVol.usable).toBe(false);
      expect(zeroVol.issues).toContainEqual(
        expect.objectContaining({ code: "invalid_volume", severity: "error", elementIds: [sp.id] }),
      );

      const volMismatch = compileRoomShellFromBoundaries(model.elements, { ...base, volumeM3: base.volumeM3 + 5 });
      expect(volMismatch.usable).toBe(false);
      expect(volMismatch.shell!.watertight).toBe(false);
      expect(volMismatch.issues).toContainEqual(
        expect.objectContaining({ code: "non_watertight", severity: "error", elementIds: [sp.id] }),
      );
    });

    it("detects bad normals, degenerate faces, missing level, empty surfaces, and reversed openings", () => {
      const { model, sp, base } = cleanBase();
      const badNormal = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        surfaces: base.surfaces.map((s, idx) => (idx === 0 ? { ...s, normal: [2, 0, 0] } : s)),
      });
      expect(badNormal.usable).toBe(false);
      expect(badNormal.issues).toContainEqual(
        expect.objectContaining({ code: "invalid_surface_normal", severity: "error", elementIds: [sp.id] }),
      );

      const degen = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        surfaces: base.surfaces.map((s, idx) => (idx === 0 ? { ...s, verticesMm: [[0, 0, 0], [1000, 0, 0]] } : s)),
      });
      expect(degen.usable).toBe(false);
      expect(degen.issues).toContainEqual(
        expect.objectContaining({ code: "degenerate_surface", severity: "error", elementIds: [sp.id] }),
      );

      const { levelId: _omitLevel, ...noLevelBase } = base;
      const noLevel = compileRoomShellFromBoundaries(model.elements, noLevelBase);
      expect(noLevel.issues).toContainEqual(
        expect.objectContaining({ code: "invalid_level", severity: "warning", elementIds: [sp.id] }),
      );

      const empty = compileRoomShellFromBoundaries(model.elements, { ...base, surfaces: [] });
      expect(empty).toMatchObject({
        usable: false,
        shell: null,
        issues: [{ code: "no_space_geometry", severity: "error", elementIds: [sp.id] }],
      });

      // Reversed opening (both vertices and declared normal flipped relative to host wall).
      const wallIdx = base.surfaces.findIndex((s) => s.category.endsWith("_wall"));
      const wall = base.surfaces[wallIdx]!;
      const revSub = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        surfaces: base.surfaces.map((s, idx) =>
          idx === wallIdx
            ? {
                ...s,
                subSurfaces: [
                  {
                    id: `${wall.id}:sub:rev-win`,
                    elementId: asElementId("rev-win"),
                    hostSurfaceId: wall.id,
                    openingType: "window",
                    role: "fill",
                    verticesMm: [...wall.verticesMm].reverse(),
                    normal: [-wall.normal[0], -wall.normal[1], -wall.normal[2]],
                    grossAreaM2: wall.grossAreaM2,
                    widthMm: 4000,
                    heightMm: 3000,
                    sillMm: 0,
                    alongStartMm: 0,
                    alongEndMm: 4000,
                    withinHostBounds: true,
                    overlapsSiblingIds: [],
                    uValue: { kind: "u_value", source: "missing", needsUpgrade: false },
                    shgc: { kind: "shgc", source: "missing", needsUpgrade: false },
                  },
                ],
              }
            : s,
        ),
      });
      expect(revSub.usable).toBe(false);
      expect(revSub.issues).toContainEqual(
        expect.objectContaining({ code: "winding_mismatch", severity: "error", elementIds: [sp.id, asElementId("rev-win")] }),
      );
    });

    it("returns non_finite_geometry instead of throwing on NaN or Infinity inputs", () => {
      const { model, sp, base } = cleanBase();
      const badVb = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        verticalBounds: { ...base.verticalBounds, topElevationMm: NaN },
      });
      expect(badVb).toMatchObject({
        usable: false,
        shell: null,
        issues: [{ code: "non_finite_geometry", severity: "error", elementIds: [sp.id, "clg"] }],
      });

      const wallIdx = base.surfaces.findIndex((s) => s.category.endsWith("_wall"));
      const wall = base.surfaces[wallIdx]!;
      const badSub = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        surfaces: base.surfaces.map((s, idx) =>
          idx === wallIdx
            ? {
                ...s,
                subSurfaces: [
                  {
                    id: `${wall.id}:sub:inf-win`,
                    elementId: asElementId("inf-win"),
                    hostSurfaceId: wall.id,
                    openingType: "window",
                    role: "fill",
                    verticesMm: wall.verticesMm,
                    normal: wall.normal,
                    grossAreaM2: wall.grossAreaM2,
                    widthMm: Infinity,
                    heightMm: 1000,
                    sillMm: 0,
                    alongStartMm: 0,
                    alongEndMm: 4000,
                    withinHostBounds: true,
                    overlapsSiblingIds: [],
                    uValue: { kind: "u_value", source: "missing", needsUpgrade: false },
                    shgc: { kind: "shgc", source: "missing", needsUpgrade: false },
                  },
                ],
              }
            : s,
        ),
      });
      expect(badSub).toMatchObject({
        usable: false,
        shell: null,
        issues: [{ code: "non_finite_geometry", severity: "error", elementIds: [sp.id, asElementId("inf-win")] }],
      });
    });

    it("reports partly and unresolved roofed openings and preserves filled roof sub-surfaces", () => {
      const hole = rect(1000, 1000, 3000, 3000);
      const skylightRes = extractRoomShell(
        roofModel([hole], {
          fill: (m) =>
            m.ok({
              type: "place_part",
              partId: "sky",
              typeId: "type-sky",
              levelId: "L1",
              position: { x: 2000, y: 2000 },
              offsetMm: 3500,
              rotationDeg: 0,
              mark: "SK-1",
              values: {},
              partType: {
                familyName: "Box",
                typeName: "Skylight",
                category: "generic",
                typeParams: [
                  { name: "shgc", label: "SHGC", kind: "number" },
                  { name: "u_value", label: "U", kind: "number" },
                ],
                typeValues: { shgc: 0.4, u_value: 2.5 },
                instanceParams: [],
                connectors: [],
                symbol: [{ kind: "rect", center: [0, 0], size: [2100, 2100] }],
                tagFields: ["mark"],
                geometry: [{ kind: "box", center: [0, 0, 400], size: [2100, 2100, 800] }],
                source: { kind: "builtin", libraryVersion: "test" },
              },
            }),
        }),
        "room",
      );
      expect(skylightRes.usable).toBe(true);
      expect(skylightRes.issues).toEqual([]);
      const roofSub = skylightRes.shell!.surfaces.flatMap((s) => s.subSurfaces).find((sub) => sub.elementId === "sky")!;
      expect(to(roofSub.grossAreaM2, "m2")).toBeCloseTo(4, 5);

      const { model, sp, base } = cleanBase();
      const topIdx = base.surfaces.findIndex((s) => s.category === "roof" || s.category === "ceiling");
      const roofedRes = compileRoomShellFromBoundaries(model.elements, {
        ...base,
        surfaces: base.surfaces.map((s, idx) =>
          idx === topIdx
            ? {
                ...s,
                category: "roof" as const,
                roofedOpenings: [
                  { hostElementId: asElementId("roof-1"), elementId: asElementId("sky-1"), reason: "partly" as const, areaM2: 0.8 },
                  { hostElementId: asElementId("roof-1"), elementId: asElementId("frame-1"), reason: "unresolved" as const, areaM2: 0.2 },
                ],
              }
            : s,
        ),
      });
      expect(roofedRes.issues).toContainEqual(
        expect.objectContaining({ code: "roofed_opening", severity: "warning", elementIds: [sp.id, asElementId("roof-1"), asElementId("sky-1")] }),
      );
      expect(roofedRes.issues).toContainEqual(
        expect.objectContaining({ code: "roofed_opening", severity: "warning", elementIds: [sp.id, asElementId("roof-1"), asElementId("frame-1")] }),
      );
    });
  });
});
