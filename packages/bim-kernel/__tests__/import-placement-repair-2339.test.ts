/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS,
  IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM,
  asElementId,
  asRevision,
  buildStoreyIdsByName,
  checkImportedObject,
  executeCommand,
  importObjectCheckRows,
  landImport,
  planIfcImport,
  previewImportedPlacementRepair,
  previewSlabTopRepair,
  previewWallBaseRepair,
  verifyPlacementRepairPreview,
  withUpgradePolicy,
  type BimElement,
  type ImportExtrusion,
  type ImportProduct,
  type ImportSource,
  type Level,
  type ModelState,
  type Opening,
  type PartInstance,
  type Slab,
  type Wall,
} from "../src";

const STOREY_1 = "0rEpAiRsToReYL1dQX3x81";
const STOREY_2 = "0rEpAiRsToReYL2dQX3x82";
const WALL_GUID = "0rEpAiRwAlL0001dQX3x81";
const SLAB_GUID = "0rEpAiRsLaB0001dQX3x81";
const REF_ID = "ref-repair-2339";
const SRC_VER = "ifc-ver-2339";

const L1: Level = {
  id: asElementId("L1"),
  kind: "level",
  version: 1,
  authoredRev: {},
  partition: { level: "Level 1", zone: "Z1", discipline: "general" },
  name: "Level 1",
  elevationMm: 0,
};

const L2: Level = {
  id: asElementId("L2"),
  kind: "level",
  version: 1,
  authoredRev: {},
  partition: { level: "Level 2", zone: "Z1", discipline: "general" },
  name: "Level 2",
  elevationMm: 3600,
};

function makeModel(elements: readonly BimElement[], extra?: Partial<ModelState>): ModelState {
  return {
    modelId: "proposal~repair-2339",
    revision: asRevision(5),
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: { ...DEFAULT_SETTINGS },
    ...extra,
  };
}

function importedWall(id: string, offsetMm: number, extra: Partial<Wall> = {}): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "Z1", discipline: "general" },
    start: { x: 0, y: 0 },
    end: { x: 4000, y: 0 },
    thickness: 200,
    height: 2800,
    wallType: "Imported wall",
    provenance: { source: SRC_VER, ifcGlobalId: WALL_GUID, ifcReferenceId: REF_ID },
    placement: {
      kind: "line",
      levelId: L1.id,
      start: { x: 0, y: 0 },
      end: { x: 4000, y: 0 },
      startOffsetMm: offsetMm,
      endOffsetMm: offsetMm,
      lateral: "center",
      vertical: "bottom",
    },
    ...extra,
  };
}

function importedSlab(id: string, topOffsetMm: number, extra: Partial<Slab> = {}): Slab {
  const outline = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }];
  return {
    id: asElementId(id),
    kind: "slab",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "Z1", discipline: "general" },
    outline,
    thickness: 200,
    provenance: { source: SRC_VER, ifcGlobalId: SLAB_GUID, ifcReferenceId: REF_ID },
    placement: {
      kind: "area",
      levelId: L1.id,
      outline,
      offsetMm: topOffsetMm,
      vertical: "top",
    },
    ...extra,
  };
}

describe("reviewed wall-base placement repair (#2339)", () => {
  it("previews and applies restoring a raised or lowered plain imported wall base to its level", () => {
    for (const startOffset of [250, -400]) {
      const wall = importedWall("w-imp", startOffset);
      const model = makeModel([L1, wall]);
      const preview = previewWallBaseRepair(model, wall.id);
      expect(preview.status).toBe("proposed");
      if (preview.status !== "proposed") throw new Error("Expected proposed preview");
      expect(preview.currentOffsetMm).toBe(startOffset);
      expect(preview.targetOffsetMm).toBe(0);
      expect(preview.currentElevationMm).toBe(startOffset);
      expect(preview.targetElevationMm).toBe(0);
      expect(preview.deltaMm).toBe(-startOffset);
      expect(preview.maxDeltaMm).toBe(IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM);
      expect(preview.command.type).toBe("set_element_placement");
      expect(preview.command.elementId).toBe(wall.id);
      expect(verifyPlacementRepairPreview(model, preview)).toEqual({ ok: true });

      const result = withUpgradePolicy(() => true, () => executeCommand(model, preview.command));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      const updated = result.model.elements[wall.id];
      expect(updated?.kind).toBe("wall");
      if (updated?.kind === "wall" && updated.placement?.kind === "line") {
        expect(updated.placement.startOffsetMm).toBe(0);
        expect(updated.placement.endOffsetMm).toBe(0);
        expect(updated.height).toBe(2800);
        expect(updated.provenance?.ifcGlobalId).toBe(WALL_GUID);
      }
    }
  });

  it("supports an explicit targetElevationMm within the 1 m cap and preserves topLevelId", () => {
    const wall = importedWall("w-tied", 300, {
      placement: {
        kind: "line",
        levelId: L1.id,
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        startOffsetMm: 300,
        endOffsetMm: 300,
        lateral: "center",
        vertical: "bottom",
        topLevelId: L2.id,
        topOffsetMm: -200,
      },
    });
    const model = makeModel([L1, L2, wall]);
    const preview = previewImportedPlacementRepair(model, wall.id, "wall_base", { targetElevationMm: 100 });
    expect(preview.status).toBe("proposed");
    if (preview.status !== "proposed") throw new Error("Expected proposed preview");
    expect(preview.deltaMm).toBe(-200);
    expect(preview.command.placement?.kind === "line" ? preview.command.placement.topLevelId : null).toBe(L2.id);

    const applied = withUpgradePolicy(() => true, () => executeCommand(model, preview.command));
    expect(applied.ok).toBe(true);
    if (!applied.ok) throw new Error(applied.error.message);
    const updated = applied.model.elements[wall.id];
    expect(updated?.kind === "wall" ? updated.height : null).toBe(3300);
  });

  it("fails closed for hosted openings, mounted parts, cuts, sloped/profiled/bound walls, >1 m cap, unknown units, locked, and non-imported walls", () => {
    const wall = importedWall("w-imp", 200);
    const opening: Opening = {
      id: asElementId("d-1"),
      kind: "opening",
      version: 1,
      authoredRev: {},
      openingType: "door",
      mark: "D1",
      hostId: wall.id,
      offset: 1500,
      width: 900,
      height: 2100,
      position: { x: 1500, y: 0 },
    };
    const hostedPart: PartInstance = {
      id: asElementId("p-wall"),
      kind: "part",
      version: 1,
      authoredRev: {},
      typeId: asElementId("test.box"),
      levelId: L1.id,
      position: { x: 1000, y: 0 },
      offsetMm: 1200,
      rotationDeg: 0,
      mark: "P1",
      values: {},
      host: { kind: "wall_face", elementId: wall.id, stationMm: 1000, side: 1 },
    };

    expect(previewWallBaseRepair(makeModel([L1, wall, opening]), wall.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/hosts 1 opening/) });
    expect(previewWallBaseRepair(makeModel([L1, wall, hostedPart]), wall.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/hosts 1 opening/) });

    const withCuts = importedWall("w-cut", 200, { cuts: [{ id: "c1", kind: "recess", face: "left", bottomMm: 200, topMm: 1200, depthMm: 50 }] });
    expect(previewWallBaseRepair(makeModel([L1, withCuts]), withCuts.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/cut|recess/) });

    const withProfile = importedWall("w-prof", 200, { bodyProfile: [{ atMm: 0, baseMm: 200, topMm: 2800 }, { atMm: 4000, baseMm: 200, topMm: 3200 }] });
    expect(previewWallBaseRepair(makeModel([L1, withProfile]), withProfile.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/profile/) });

    const slopedBase = importedWall("w-sloped", 200, {
      placement: { kind: "line", levelId: L1.id, start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, startOffsetMm: 100, endOffsetMm: 300, lateral: "center", vertical: "bottom" },
    });
    expect(previewWallBaseRepair(makeModel([L1, slopedBase]), slopedBase.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/sloped base/) });

    const surfaceBound = importedWall("w-bound", 200, {
      placement: { kind: "line", levelId: L1.id, start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, startOffsetMm: 200, endOffsetMm: 200, lateral: "center", vertical: "bottom", baseSurface: { to: "floor" } },
    });
    expect(previewWallBaseRepair(makeModel([L1, surfaceBound]), surfaceBound.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/surface/) });

    const overCap = importedWall("w-far", 1050);
    expect(previewWallBaseRepair(makeModel([L1, overCap]), overCap.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/review cap/) });

    expect(previewWallBaseRepair(makeModel([L1, wall]), wall.id, { unitsKnown: false })).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/units are unknown/) });

    const atLevel = importedWall("w-ok", 0);
    expect(previewWallBaseRepair(makeModel([L1, atLevel]), atLevel.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/already at the target/) });

    const locked = importedWall("w-lock", 200, { locked: { state: "existing", reason: "Surveyed" } });
    expect(previewWallBaseRepair(makeModel([L1, locked]), locked.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/locked/) });

    const drawn: Wall = { ...wall, id: asElementId("w-drawn"), provenance: undefined };
    expect(previewWallBaseRepair(makeModel([L1, drawn]), drawn.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/not imported/) });
  });
});

describe("reviewed slab-top placement repair (#2339)", () => {
  it("previews and applies restoring a sunken or raised plain horizontal imported slab top within 1 m", () => {
    for (const topOffset of [-300, 450]) {
      const slab = importedSlab("s-imp", topOffset);
      const model = makeModel([L1, slab]);
      const preview = previewSlabTopRepair(model, slab.id);
      expect(preview.status).toBe("proposed");
      if (preview.status !== "proposed") throw new Error("Expected proposed slab preview");
      expect(preview.currentOffsetMm).toBe(topOffset);
      expect(preview.targetOffsetMm).toBe(0);
      expect(preview.deltaMm).toBe(-topOffset);
      expect(preview.command.type).toBe("set_element_placement");
      expect(verifyPlacementRepairPreview(model, preview)).toEqual({ ok: true });

      const result = withUpgradePolicy(() => true, () => executeCommand(model, preview.command));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      const updated = result.model.elements[slab.id];
      expect(updated?.kind).toBe("slab");
      if (updated?.kind === "slab" && updated.placement?.kind === "area") {
        expect(updated.placement.offsetMm).toBe(0);
        expect(updated.placement.vertical).toBe("top");
        expect(updated.thickness).toBe(200);
      }
    }
  });

  it("fails closed for sloped slabs, cut openings/holes, edge thickenings, standing parts, surface-bound walls, >1 m cap, and unknown units", () => {
    const slab = importedSlab("s-imp", -300);

    const sloped = importedSlab("s-sloped", -300, {
      placement: { kind: "area", levelId: L1.id, outline: slab.outline, offsetMm: -300, vertical: "top", slope: { directionDeg: 0, rise: 0.05 } },
    });
    expect(previewSlabTopRepair(makeModel([L1, sloped]), sloped.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/sloped/) });

    const holed = importedSlab("s-hole", -300, {
      placement: {
        kind: "area",
        levelId: L1.id,
        outline: slab.outline,
        holes: [[{ x: 500, y: 500 }, { x: 500, y: 1000 }, { x: 1000, y: 1000 }, { x: 1000, y: 500 }]],
        offsetMm: -300,
        vertical: "top",
      },
    });
    expect(previewSlabTopRepair(makeModel([L1, holed]), holed.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/cut opening/) });

    const thickened = importedSlab("s-thick", -300, {
      edgeThickenings: [{ id: "et-1", run: { from: { x: 0, y: 0 }, to: { x: 4000, y: 0 }, ordinal: 0, edgeCount: 1, vertexCount: 4 }, widthMm: 300, depthMm: 200, profile: "rectangular" }],
    });
    expect(previewSlabTopRepair(makeModel([L1, thickened]), thickened.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/edge thickening/) });

    const standingPart: PartInstance = {
      id: asElementId("p-slab"),
      kind: "part",
      version: 1,
      authoredRev: {},
      typeId: asElementId("test.unit"),
      levelId: L1.id,
      position: { x: 1000, y: 1000 },
      offsetMm: -300,
      rotationDeg: 0,
      mark: "U1",
      values: {},
      host: { kind: "slab", elementId: slab.id },
    };
    expect(previewSlabTopRepair(makeModel([L1, slab, standingPart]), slab.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/hosts 1/) });

    const boundWall = importedWall("w-on-slab", 0, {
      placement: { kind: "line", levelId: L1.id, start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom", baseSurface: { to: "floor", elementId: slab.id } },
    });
    expect(previewSlabTopRepair(makeModel([L1, slab, boundWall]), slab.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/surface-bound wall/) });

    const overCap = importedSlab("s-deep", -1200);
    expect(previewSlabTopRepair(makeModel([L1, overCap]), overCap.id)).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/review cap/) });

    expect(previewSlabTopRepair(makeModel([L1, slab]), slab.id, { unitsKnown: false })).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/units are unknown/) });
    expect(previewSlabTopRepair(makeModel([L1, slab]), asElementId("w-missing"))).toMatchObject({ status: "not_offered" });
    expect(previewImportedPlacementRepair(makeModel([L1, slab]), slab.id, "wall_base")).toMatchObject({ status: "not_offered", reason: expect.stringMatching(/Only a plain wall/) });
  });
});

describe("stale preview guards (#2339)", () => {
  it("rejects apply when the branch moves, the model changes, the element changes, or a hosted opening is added", () => {
    const wall = importedWall("w-imp", 200);
    const model = makeModel([L1, wall]);
    const preview = previewWallBaseRepair(model, wall.id);
    if (preview.status !== "proposed") throw new Error("Expected proposed preview");

    expect(verifyPlacementRepairPreview({ ...model, revision: asRevision(model.revision + 1) }, preview)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/branch moved from revision 5 to 6/),
    });
    expect(verifyPlacementRepairPreview({ ...model, modelId: "proposal~other" }, preview)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/active model changed/),
    });
    const editedWall: Wall = { ...wall, thickness: 250 };
    expect(verifyPlacementRepairPreview(makeModel([L1, editedWall]), preview)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/changed since this repair was previewed/),
    });
    const movedLevel: Level = { ...L1, elevationMm: 50 };
    expect(verifyPlacementRepairPreview(makeModel([movedLevel, wall]), preview)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/changed since this repair was previewed/),
    });
    const door: Opening = {
      id: asElementId("d-new"),
      kind: "opening",
      version: 1,
      authoredRev: {},
      openingType: "door",
      mark: "D1",
      hostId: wall.id,
      offset: 1500,
      width: 900,
      height: 2100,
      position: { x: 1500, y: 0 },
    };
    expect(verifyPlacementRepairPreview(makeModel([L1, wall, door]), preview)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/changed since this repair was previewed/),
    });
  });
});

describe("storey checks for a level tied to a storey by name (#2339)", () => {
  function box(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): ImportExtrusion {
    return {
      base: [{ x: x0, y: y0, z: z0 }, { x: x1, y: y0, z: z0 }, { x: x1, y: y1, z: z0 }, { x: x0, y: y1, z: z0 }],
      along: { x: 0, y: 0, z: z1 - z0 },
    };
  }

  function wallProduct(globalId: string, name: string, storeyId: string, verifiedStoreyId?: string): ImportProduct {
    const body = box(0, -100, 4000, 100, 0, 2800);
    return {
      sourceId: globalId,
      entity: "IfcWall",
      physical: true,
      predefinedType: "STANDARD",
      objectType: null,
      name,
      longName: null,
      tag: name,
      storeyId,
      ...(verifiedStoreyId ? { verifiedStoreyId } : {}),
      typeId: null,
      typeName: "Wall",
      hostId: null,
      groupIds: [],
      geometry: { extrusions: [body], bounds: { min: { x: 0, y: -100, z: 0 }, max: { x: 4000, y: 100, z: 2800 } }, unread: null },
      placement: { origin: { x: 0, y: -100, z: 0 }, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds: { min: { x: 0, y: -100, z: 0 }, max: { x: 4000, y: 100, z: 2800 } } },
      properties: {},
      overall: { width: null, height: null },
      material: null,
      ports: [],
    };
  }

  it("reports preserved when a level is explicitly tied by name to a unique IFC building storey", () => {
    const ground: Level = { ...L1, name: "Ground Floor", linkedStoreys: { [REF_ID]: "First Storey" } };
    const source: ImportSource = {
      id: SRC_VER,
      label: "Named storey file",
      disciplines: ["general"],
      storeys: [
        { sourceId: STOREY_1, name: "First Storey", elevationMm: 0 },
        { sourceId: STOREY_2, name: "Second Storey", elevationMm: 3600 },
      ],
      groups: [],
      products: [wallProduct(WALL_GUID, "Wall 1", STOREY_1, STOREY_1)],
      unreadable: [],
      unreadableObjects: [],
    };
    const host = makeModel([ground]);
    const plan = planIfcImport(source, { model: host, referenceId: REF_ID, sourceKey: "s1" });
    const landed = landImport(host, plan.records);
    const rows = importObjectCheckRows(plan, landed.model);
    const storeyCheck = rows[0]?.objectChecks?.find((c) => c.field === "storey");
    expect(storeyCheck).toMatchObject({
      outcome: "preserved",
      sourceValue: { kind: "global-id", value: STOREY_1 },
      branchValue: { kind: "global-id", value: STOREY_1 },
    });
  });

  it("reports changed when a level is explicitly tied by name to a different storey in the file", () => {
    const level: Level = { ...L1, name: "First Storey", linkedStoreys: { [REF_ID]: "Second Storey" } };
    const source: ImportSource = {
      id: SRC_VER,
      label: "Mismatched named storey",
      disciplines: ["general"],
      storeys: [
        { sourceId: STOREY_1, name: "First Storey", elevationMm: 0 },
        { sourceId: STOREY_2, name: "Second Storey", elevationMm: 3600 },
      ],
      groups: [],
      products: [wallProduct(WALL_GUID, "Wall 1", STOREY_1, STOREY_1)],
      unreadable: [],
      unreadableObjects: [],
    };
    const host = makeModel([level]);
    const plan = planIfcImport(source, { model: host, referenceId: REF_ID, sourceKey: "s2" });
    const landed = landImport(host, plan.records);
    // Move the landed wall onto `level` (which is tied to Second Storey) to simulate a mismatched storey tie.
    const row = plan.objectEvidence?.rows.find((r) => r.outcome === "converted");
    if (!row || row.outcome !== "converted") throw new Error("Expected converted row");
    const el = landed.model.elements[row.elementId];
    if (!el || el.kind !== "wall") throw new Error("Expected wall");
    const swapped: ModelState = {
      ...landed.model,
      elements: {
        ...landed.model.elements,
        [el.id]: { ...el, partition: { level: level.name, zone: "Z1", discipline: "general" } },
      },
    };
    const storeyCheck = importObjectCheckRows(plan, swapped)[0]?.objectChecks?.find((c) => c.field === "storey");
    expect(storeyCheck).toMatchObject({
      outcome: "changed",
      sourceValue: { kind: "global-id", value: STOREY_1 },
      branchValue: { kind: "global-id", value: STOREY_2 },
    });
  });

  it("keeps ambiguous storey names and ambiguous source containments unread, and unlinked levels not-carried", () => {
    const map = buildStoreyIdsByName([
      { sourceId: STOREY_1, name: "Dup Storey", elevationMm: 0 },
      { sourceId: STOREY_2, name: "Dup Storey", elevationMm: 3600 },
    ]);
    expect(map["Dup Storey"]).toBeNull();

    const tiedAmbiguous: Level = { ...L1, name: "Dup Storey", linkedStoreys: { [REF_ID]: "Dup Storey" } };
    const source: ImportSource = {
      id: SRC_VER,
      label: "Ambiguous storeys",
      disciplines: ["general"],
      storeys: [
        { sourceId: STOREY_1, name: "Dup Storey", elevationMm: 0 },
        { sourceId: STOREY_2, name: "Dup Storey", elevationMm: 3600 },
      ],
      groups: [],
      products: [
        wallProduct(WALL_GUID, "Wall Ambig", STOREY_1, STOREY_1),
        wallProduct("0rEpAiRwAlL0002dQX3x82", "Wall Indirect", STOREY_1, undefined),
      ],
      unreadable: [],
      unreadableObjects: [],
    };
    const host = makeModel([tiedAmbiguous]);
    const plan = planIfcImport(source, { model: host, referenceId: REF_ID, sourceKey: "s3" });
    const landed = landImport(host, plan.records);
    const rows = importObjectCheckRows(plan, landed.model);
    expect(rows.find((r) => r.name === "Wall Ambig")?.objectChecks?.find((c) => c.field === "storey")).toMatchObject({
      outcome: "unread",
      branchValue: null,
    });
    expect(rows.find((r) => r.name === "Wall Indirect")?.objectChecks?.find((c) => c.field === "storey")).toMatchObject({
      outcome: "unread",
      sourceValue: null,
    });

    // Direct checkImportedObject with storeyName on a tied level vs unlinked level.
    const wall = importedWall("w-named", 0);
    const tiedLevel: Level = { ...L1, linkedStoreys: { [REF_ID]: "Level 1" } };
    const otherTied: Level = { ...L1, linkedStoreys: { [REF_ID]: "Level 2" } };
    expect(checkImportedObject({ storeyId: STOREY_1, storeyName: "Level 1" }, wall, makeModel([tiedLevel, wall]))?.find((c) => c.field === "storey"))
      .toMatchObject({ outcome: "preserved", branchValue: { kind: "global-id", value: STOREY_1 } });
    expect(checkImportedObject({ storeyId: STOREY_1, storeyName: "Level 1" }, wall, makeModel([otherTied, wall]))?.find((c) => c.field === "storey"))
      .toMatchObject({ outcome: "changed", branchValue: { kind: "storey-name", value: "Level 2" } });
    expect(checkImportedObject({ storeyId: STOREY_1 }, wall, makeModel([tiedLevel, wall]))?.find((c) => c.field === "storey"))
      .toMatchObject({ outcome: "unread", branchValue: null });
    expect(checkImportedObject({ storeyId: STOREY_1, storeyName: "Level 1" }, wall, makeModel([L1, wall]))?.find((c) => c.field === "storey"))
      .toMatchObject({ outcome: "not-carried", branchValue: null });
  });
});
