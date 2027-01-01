import {
  DEFAULT_SETTINGS,
  MATERIAL_POINT,
  spatialOcclusionOf,
  spatialSurfaceIndexOf,
  asElementId,
  builtinPartType,
  executeCommand,
  hexColorToLrv,
  isGlazingMaterial,
  materialDiffuseReflectance,
  materialVisibleTransmittance,
  pointInPolygon2D,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "../src/index";
import { fitSurfacePlane } from "../src/spatial-occlusion";
import { PackSet, contribute, definePack, withPackSet } from "../src/packs";

const FT = 304.8;

function runCmds(initial: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let m = initial;
      for (const cmd of commands) {
        const res = executeCommand(m, cmd);
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
        m = res.model;
      }
      return m;
    },
  );
}

function baseModel(): ModelState {
  return runCmds(
    {
      modelId: "spatial-occlusion-test",
      revision: 0 as Revision,
      elements: {},
      connections: [],
      settings: DEFAULT_SETTINGS,
    },
    [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }],
  );
}

describe("bim-kernel spatial-occlusion primitive", () => {
  it("fits both windings at survey coordinates and never asks for elevations on a collapsed face", () => {
    const x = 4_000_000_000, y = 7_000_000_000;
    const ring = [{ x, y }, { x: x + 20, y }, { x, y: y + 20 }];
    const faceAt = jest.fn(() => ({ top: 3000, underside: 2800 }));
    expect(fitSurfacePlane(ring.map((p) => ({ ...p, y })), faceAt)).toBeNull();
    expect(faceAt).not.toHaveBeenCalled();
    for (const shape of [ring, [...ring].reverse()]) {
      expect(fitSurfacePlane(shape, faceAt)).toMatchObject({ zBottom: 2800, zTop: 3000 });
    }
  });

  it("reports a collapsed roof slab before either spatial index can use its elevation", () => {
    const outline = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }];
    const model = runCmds(baseModel(), [
      { type: "create_level", levelId: "RF", name: "Roof", elevationMm: 3000 },
      { type: "create_element", elementId: "cap", levelId: "RF", kind: "slab", placement: { kind: "area", outline } },
    ]);
    const slab = model.elements.cap;
    if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing roof slab");
    expect(spatialOcclusionOf(model).slabs).toMatchObject([{ id: "cap", isRoof: true }]);
    for (const ring of [outline.map(({ x }) => ({ x, y: 0 })), outline.slice(0, 2), [...outline, { x: 0, y: NaN }]]) {
      const cap = { ...slab, outline: ring, placement: { ...slab.placement, outline: ring } };
      const damaged = { ...model, elements: { ...model.elements, cap } };
      expect(spatialOcclusionOf(damaged)).toMatchObject({ slabs: [], unreadRoofs: ["cap"] });
      expect(spatialSurfaceIndexOf(damaged).slabs).toEqual([]);
    }
  });

  it("refreshes wall surfaces and sight lines after a project material edit but reuses them for unrelated catalog edits", () => {
    const screen = (opacity: number): Command => ({
      type: "save_catalog_entry",
      entry: { type: "material", id: "project.screen", name: "Screen", category: "finish", color: "#909090", opacity },
    });
    const original = runCmds(baseModel(), [
      screen(1),
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [{ wallId: "w", start: { x: 3000, y: 0 }, end: { x: 3000, y: 6000 }, thicknessMm: 150, heightMm: 3000 }],
        rooms: [],
        openings: [],
        casework: [],
      },
      { type: "set_element_values", elementIds: ["w"], values: { "material.id": "project.screen" } },
    ]);
    const ray = (model: ModelState) => spatialOcclusionOf(model).rayTransmittance(1500, 3000, 1200, 4500, 3000, 1200);
    expect(ray(original)).toBe(0);
    expect(spatialSurfaceIndexOf(original).walls[0]?.material?.opacity).toBe(1);
    const unchanged = runCmds(original, [{ type: "save_catalog_entry", entry: { type: "lint_settings", name: "Project", rules: {} } }]);
    expect(spatialOcclusionOf(unchanged)).toBe(spatialOcclusionOf(original));
    expect(spatialSurfaceIndexOf(unchanged)).toBe(spatialSurfaceIndexOf(original));
    const edited = runCmds(unchanged, [screen(0.2)]);
    const fresh = { ...edited, elements: { ...edited.elements } };
    expect(edited.elements.w).toBe(original.elements.w);
    expect(ray(edited)).toBeGreaterThan(0);
    expect(ray(edited)).toBe(ray(fresh));
    expect(spatialSurfaceIndexOf(edited).walls[0]?.material?.opacity).toBe(0.2);
    expect(ray(runCmds(edited, [screen(1)]))).toBe(0);
    expect(ray(original)).toBe(0);
  });

  it("carries spatialOcclusionOf and spatialSurfaceIndexOf in O(1) across non-architectural edits and invalidates on wall edits", () => {
    const troffer = builtinPartType("builtin:troffer-2x4-led@1")!;
    const m1 = runCmds(baseModel(), [
      { type: "save_part_types", types: [{ typeId: troffer.id, definition: troffer.definition }] },
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-mid", start: { x: 10 * FT, y: 0 }, end: { x: 10 * FT, y: 20 * FT }, thicknessMm: 150, heightMm: 3000 },
        ],
        rooms: [],
        openings: [],
        casework: [],
      },
      {
        type: "place_part",
        partId: "f-1",
        typeId: troffer.id,
        levelId: "L1",
        position: { x: 5 * FT, y: 10 * FT },
        offsetMm: 9 * FT,
        mark: "F-1",
      },
    ]);

    const occ1 = spatialOcclusionOf(m1);
    const surf1 = spatialSurfaceIndexOf(m1);

    // Moving a luminaire must NOT invalidate architectural occlusion or surface indexes
    const m2 = runCmds(m1, [{ type: "move_elements", ids: [asElementId("f-1")], delta: { x: 300, y: 0 } }]);
    expect(spatialOcclusionOf(m2)).toBe(occ1);
    expect(spatialSurfaceIndexOf(m2)).toBe(surf1);

    // Adding a wall MUST invalidate both indexes
    const m3 = runCmds(m2, [
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-extra", start: { x: 20 * FT, y: 0 }, end: { x: 20 * FT, y: 20 * FT }, thicknessMm: 150, heightMm: 3000 },
        ],
        rooms: [],
        openings: [],
        casework: [],
      },
    ]);
    const occ3 = spatialOcclusionOf(m3);
    const surf3 = spatialSurfaceIndexOf(m3);
    expect(occ3).not.toBe(occ1);
    expect(surf3).not.toBe(surf1);
    expect(occ3.walls.length).toBe(2);
    expect(surf3.walls.length).toBe(2);
  });

  it("isBoxOccludedFromPoint is exact: culls behind solid full-height opaque walls and never false-culls openings, glazing, stub walls, or knee walls", () => {
    // 1. Solid full-height opaque wall at x = 10 ft, y in [0, 20 ft], height = 3000 mm
    const solidModel = runCmds(baseModel(), [
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-solid", start: { x: 10 * FT, y: 0 }, end: { x: 10 * FT, y: 20 * FT }, thicknessMm: 150, heightMm: 3000 },
        ],
        rooms: [],
        openings: [],
        casework: [],
      },
    ]);
    const occSolid = spatialOcclusionOf(solidModel);
    // Box in Room A ([1 ft, 9 ft] x [2 ft, 18 ft], z = 762 mm) vs source in Room B at (15 ft, 10 ft, 2743 mm)
    expect(occSolid.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743)).toBe(true);
    // Source inside Room A cannot be occluded by wall outside the box
    expect(occSolid.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 5 * FT, 10 * FT, 2743)).toBe(false);
    // Verify every corner ray actually has transmittance === 0
    for (const cx of [1 * FT, 9 * FT]) {
      for (const cy of [2 * FT, 18 * FT]) {
        expect(occSolid.rayTransmittance(cx, cy, 762, 15 * FT, 10 * FT, 2743)).toBe(0);
      }
    }

    // 2. Same wall with a window opening punched into it -> MUST NOT cull
    const windowModel = runCmds(baseModel(), [
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-win", start: { x: 10 * FT, y: 0 }, end: { x: 10 * FT, y: 20 * FT }, thicknessMm: 150, heightMm: 3000 },
        ],
        rooms: [],
        openings: [
          { openingId: "win-1", wallId: "w-win", kind: "window", offsetMm: 10 * FT, widthMm: 1200, heightMm: 1500 },
        ],
        casework: [],
      },
    ]);
    const occWin = spatialOcclusionOf(windowModel);
    expect(occWin.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743)).toBe(false);
    expect(occWin.rayTransmittance(5 * FT, 10 * FT, 1500, 15 * FT, 10 * FT, 1500)).toBeGreaterThan(0.5);

    // 3. Glazed curtain wall -> MUST NOT cull
    const glassModel = runCmds(baseModel(), [
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          {
            wallId: "w-glass",
            start: { x: 10 * FT, y: 0 },
            end: { x: 10 * FT, y: 20 * FT },
            thicknessMm: 150,
            heightMm: 3000,
            wallType: "Exterior Curtain Wall",
          },
        ],
        rooms: [],
        openings: [],
        casework: [],
      },
    ]);
    const occGlass = spatialOcclusionOf(glassModel);
    expect(occGlass.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743)).toBe(false);
    expect(occGlass.rayTransmittance(5 * FT, 10 * FT, 762, 15 * FT, 10 * FT, 2743)).toBeGreaterThan(0.5);

    // 4. Partial-length stub wall (ends at y = 10 ft so top corner can see around it) -> MUST NOT cull
    const stubModel = runCmds(baseModel(), [
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-stub", start: { x: 10 * FT, y: 0 }, end: { x: 10 * FT, y: 10 * FT }, thicknessMm: 150, heightMm: 3000 },
        ],
        rooms: [],
        openings: [],
        casework: [],
      },
    ]);
    expect(
      spatialOcclusionOf(stubModel).isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743),
    ).toBe(false);

    // 5. Low knee wall (height = 1200 mm < source z = 2743 mm) -> MUST NOT cull
    const kneeModel = runCmds(baseModel(), [
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-knee", start: { x: 10 * FT, y: 0 }, end: { x: 10 * FT, y: 20 * FT }, thicknessMm: 150, heightMm: 1200 },
        ],
        rooms: [],
        openings: [],
        casework: [],
      },
    ]);
    expect(
      spatialOcclusionOf(kneeModel).isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743),
    ).toBe(false);
  });

  it("exposes shared optical material helpers, pointInPolygon2D, and local surface wall queries", () => {
    expect(hexColorToLrv("#ffffff")).toBe(0.92);
    expect(hexColorToLrv("#000000")).toBe(0.04);
    expect(isGlazingMaterial({ id: "m.glass", name: "Clear Glass", category: "glazing", color: "#cde8f5" })).toBe(true);
    expect(
      materialVisibleTransmittance({
        id: "m.glass",
        name: "Clear Glass",
        category: "glazing",
        color: "#cde8f5",
        visibleTransmittance: 0.78,
      }),
    ).toBe(0.78);
    expect(
      materialDiffuseReflectance({ id: "m.paint", name: "White Paint", category: "finish", color: "#ffffff", reflectance: 0.85 }, 0.5),
    ).toBe(0.85);
    const square = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ];
    expect(pointInPolygon2D(500, 500, square)).toBe(true);
    expect(pointInPolygon2D(1500, 500, square)).toBe(false);

    const m = runCmds(baseModel(), [
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-near", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 150, heightMm: 3000 },
          { wallId: "w-far", start: { x: 50_000, y: 50_000 }, end: { x: 54_000, y: 50_000 }, thicknessMm: 150, heightMm: 3000 },
        ],
        rooms: [],
        openings: [],
        casework: [],
      },
    ]);
    const surfaces = spatialSurfaceIndexOf(m);
    const near = surfaces.queryWallsInBox(-500, 4500, -500, 500);
    expect(near.map((w) => w.id)).toEqual(["w-near"]);
  });

  it("invalidates spatialOcclusionOf and spatialSurfaceIndexOf on wall type-only edits (concrete -> glazing) with warm/cold parity", () => {
    const testMaterials = definePack({ id: "testmats", name: "Test Materials", version: "1.0.0", kernel: "^1.11.0" }, [
      contribute(MATERIAL_POINT, [
        {
          id: "testmats.concrete",
          name: "Cast Concrete",
          category: "concrete",
          color: "#808080",
          reflectance: 0.25,
        },
        {
          id: "testmats.glazing",
          name: "Clear Glazing",
          category: "glazing",
          color: "#cde8f5",
          reflectance: 0.12,
          visibleTransmittance: 0.68,
        },
      ]),
    ]);

    withPackSet(PackSet.create([testMaterials]), () => {
      const m1 = runCmds(baseModel(), [
        {
          type: "create_element_type",
          typeId: "wt-partition",
          name: "Partition Type",
          forKinds: ["wall"],
          values: { "material.id": "testmats.concrete" },
        },
        {
          type: "add_architecture",
          levelId: "L1",
          walls: [
            { wallId: "w-mid", start: { x: 10 * FT, y: 0 }, end: { x: 10 * FT, y: 20 * FT }, thicknessMm: 150, heightMm: 3000 },
          ],
          rooms: [],
          openings: [],
          casework: [],
        },
        { type: "set_element_type", elementIds: ["w-mid"], typeId: "wt-partition" },
      ]);

      // Warm BOTH indexes on concrete wall type
      const occ1 = spatialOcclusionOf(m1);
      const surf1 = spatialSurfaceIndexOf(m1);
      expect(occ1.rayTransmittance(5 * FT, 10 * FT, 1200, 15 * FT, 10 * FT, 1200)).toBe(0);
      expect(occ1.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743)).toBe(true);
      expect(surf1.walls[0]!.material?.id).toBe("testmats.concrete");
      expect(surf1.walls[0]!.isGlazed).toBe(false);

      // Type-only edit: change ONLY the element_type from concrete to glazing (wall instance untouched)
      const m2 = runCmds(m1, [
        { type: "set_element_values", elementIds: ["wt-partition"], values: { "material.id": "testmats.glazing" } },
      ]);

      const warmOcc = spatialOcclusionOf(m2);
      const warmSurf = spatialSurfaceIndexOf(m2);
      expect(warmOcc).not.toBe(occ1);
      expect(warmSurf).not.toBe(surf1);

      // Cold rebuild on fresh elements reference must match warm cache identically
      const coldModel: ModelState = { ...m2, elements: { ...m2.elements } };
      const coldOcc = spatialOcclusionOf(coldModel);
      const coldSurf = spatialSurfaceIndexOf(coldModel);

      expect(warmOcc.rayTransmittance(5 * FT, 10 * FT, 1200, 15 * FT, 10 * FT, 1200)).toBeCloseTo(0.68, 4);
      expect(warmOcc.rayTransmittance(5 * FT, 10 * FT, 1200, 15 * FT, 10 * FT, 1200)).toBe(
        coldOcc.rayTransmittance(5 * FT, 10 * FT, 1200, 15 * FT, 10 * FT, 1200),
      );
      expect(warmOcc.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743)).toBe(false);
      expect(warmOcc.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743)).toBe(
        coldOcc.isBoxOccludedFromPoint(1 * FT, 9 * FT, 2 * FT, 18 * FT, 762, 762, 15 * FT, 10 * FT, 2743),
      );
      expect(warmSurf.walls[0]!.material?.id).toBe("testmats.glazing");
      expect(warmSurf.walls[0]!.material?.id).toBe(coldSurf.walls[0]!.material?.id);
      expect(warmSurf.walls[0]!.isGlazed).toBe(true);
      expect(warmSurf.walls[0]!.isGlazed).toBe(coldSurf.walls[0]!.isGlazed);
    });
  });
});
