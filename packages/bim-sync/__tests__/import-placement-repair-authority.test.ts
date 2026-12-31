/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  previewImportedPlacementRepair,
  verifyPlacementRepairPreview,
  type Actor,
  type ImportExtrusion,
  type ImportProduct,
  type Level,
  type ModelState,
  type ReadImportSource,
} from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "../src/branches/in-memory";
import { landImportOnBranch } from "../src/branches/import-land";

const ACTOR: Actor = { id: "user-reviewer", name: "Reviewer", kind: "human" };
const STOREY_1 = "0aUtHsToReYL10dQX3x8v1";
const WALL_GUID = "0aUtHwAlL00010dQX3x8v1";
const SLAB_GUID = "0aUtHsLaB00010dQX3x8v1";
const REF_ID = "ref-auth-2339";

function box(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): ImportExtrusion {
  return {
    base: [{ x: x0, y: y0, z: z0 }, { x: x1, y: y0, z: z0 }, { x: x1, y: y1, z: z0 }, { x: x0, y: y1, z: z0 }],
    along: { x: 0, y: 0, z: z1 - z0 },
  };
}

function product(globalId: string, entity: string, name: string, body: ImportExtrusion, extra: Partial<ImportProduct> = {}): ImportProduct {
  const pts = body.base.flatMap((p) => [p, { x: p.x + body.along.x, y: p.y + body.along.y, z: p.z + body.along.z }]);
  const bounds = {
    min: { x: Math.min(...pts.map((p) => p.x)), y: Math.min(...pts.map((p) => p.y)), z: Math.min(...pts.map((p) => p.z)) },
    max: { x: Math.max(...pts.map((p) => p.x)), y: Math.max(...pts.map((p) => p.y)), z: Math.max(...pts.map((p) => p.z)) },
  };
  return {
    sourceId: globalId,
    entity,
    physical: true,
    predefinedType: entity === "IfcSlab" ? "FLOOR" : "STANDARD",
    objectType: null,
    name,
    longName: null,
    tag: name,
    storeyId: STOREY_1,
    verifiedStoreyId: STOREY_1,
    typeId: null,
    typeName: null,
    hostId: null,
    groupIds: [],
    geometry: { extrusions: [body], bounds, unread: null },
    placement: { origin: body.base[0]!, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds },
    properties: {},
    overall: { width: null, height: null },
    material: null,
    ports: [],
    ...extra,
  };
}

it("lands storey-by-name checks and applies one reviewed placement edit on the proposal branch while leaving Main untouched", async () => {
  const level: Level = {
    id: asElementId("L1"),
    kind: "level",
    version: 1,
    authoredRev: {},
    partition: { level: "Ground Floor", zone: "Z1", discipline: "general" },
    name: "Ground Floor",
    elevationMm: 0,
    linkedStoreys: { [REF_ID]: "Level 1" },
  };
  const initialMain: ModelState = {
    modelId: "main-2339",
    revision: asRevision(0),
    elements: { [level.id]: level },
    connections: [],
    settings: { ...DEFAULT_SETTINGS },
  };
  const host = await InMemoryBranchHost.start(initialMain);

  const source: ReadImportSource = {
    id: "ver-auth-2339",
    label: "Repair proposal IFC",
    disciplines: ["architecture"],
    storeys: [{ sourceId: STOREY_1, name: "Level 1", elevationMm: 0 }],
    groups: [],
    products: [
      // Wall raised +200 mm above Level 1
      product(WALL_GUID, "IfcWall", "Raised Wall", box(0, -100, 4000, 100, 200, 3000), { typeName: "Wall" }),
      // Flat slab sunk -300 mm below Level 1
      product(SLAB_GUID, "IfcSlab", "Sunken Slab", box(0, 1000, 4000, 4000, -500, -300), { measuredSlabBody: true }),
    ],
    unreadable: [],
    unreadableObjects: [],
  };

  const landed = await landImportOnBranch(
    {
      createBranch: (b) => host.registry.create({ baseModelId: initialMain.modelId, ...b }),
      closeBranch: async (id) => void (await host.registry.close(id)),
      openBranch: async (id) => {
        const opened = await host.open(id);
        if (!opened) throw new Error(`Branch ${id} failed to open`);
        return opened.sequencer;
      },
    },
    {
      main: initialMain,
      source,
      referenceId: REF_ID,
      sourceKey: "auth2339",
      branchName: "Proposal: Repair check",
      actor: ACTOR,
    },
  );

  expect(landed.status).toBe("done");
  if (landed.status !== "done") throw new Error("Expected landed import");

  // Storey check on the level explicitly tied by name reports Preserved in the landed receipt!
  const wallRow = landed.report.objectEvidence?.rows.find((r) => r.outcome === "converted" && r.sourceId === WALL_GUID);
  const slabRow = landed.report.objectEvidence?.rows.find((r) => r.outcome === "converted" && r.sourceId === SLAB_GUID);
  expect(wallRow?.outcome).toBe("converted");
  expect(slabRow?.outcome).toBe("converted");
  if (wallRow?.outcome !== "converted" || slabRow?.outcome !== "converted") throw new Error("Missing converted rows");
  expect(wallRow.objectChecks?.find((c) => c.field === "storey")).toMatchObject({
    outcome: "preserved",
    sourceValue: { kind: "global-id", value: STOREY_1 },
    branchValue: { kind: "global-id", value: STOREY_1 },
  });

  const opened = await host.open(landed.branch.modelId);
  if (!opened) throw new Error("Branch failed to reopen");
  const branchBefore = await opened.sequencer.head();
  const mainBefore = await (await host.open(initialMain.modelId))!.sequencer.head();

  // Preview wall-base repair and slab-top repair on the proposal branch.
  const wallPreview = previewImportedPlacementRepair(branchBefore, wallRow.elementId, "wall_base");
  const slabPreview = previewImportedPlacementRepair(branchBefore, slabRow.elementId, "slab_top");
  expect(wallPreview).toMatchObject({ status: "proposed", currentOffsetMm: 200, targetOffsetMm: 0, deltaMm: -200 });
  expect(slabPreview).toMatchObject({ status: "proposed", currentOffsetMm: -300, targetOffsetMm: 0, deltaMm: 300 });
  if (wallPreview.status !== "proposed" || slabPreview.status !== "proposed") throw new Error("Expected proposed previews");

  // Submit the ONE native placement edit for the wall on the proposal branch.
  const committed = await opened.sequencer.submit({
    idempotencyKey: "repair-wall-base-1",
    baseRevision: branchBefore.revision,
    actor: ACTOR,
    clientSessionId: "sess-repair-1",
    command: wallPreview.command,
  });
  expect(committed.status).toBe("committed");

  const branchAfterWall = await opened.sequencer.head();
  expect(branchAfterWall.revision).toBe(branchBefore.revision + 1);
  const repairedWall = branchAfterWall.elements[wallRow.elementId];
  expect(repairedWall?.kind === "wall" && repairedWall.placement?.kind === "line" ? repairedWall.placement.startOffsetMm : null).toBe(0);

  // Stale guard: the earlier slabPreview was taken at branchBefore.revision, so it MUST be rejected now that the branch moved!
  expect(verifyPlacementRepairPreview(branchAfterWall, slabPreview)).toMatchObject({
    ok: false,
    reason: expect.stringMatching(/branch moved/),
  });

  // Fresh preview at the new revision succeeds and commits cleanly.
  const freshSlabPreview = previewImportedPlacementRepair(branchAfterWall, slabRow.elementId, "slab_top");
  expect(freshSlabPreview.status).toBe("proposed");
  if (freshSlabPreview.status !== "proposed") throw new Error("Expected fresh slab preview");
  expect(verifyPlacementRepairPreview(branchAfterWall, freshSlabPreview)).toEqual({ ok: true });
  const slabCommitted = await opened.sequencer.submit({
    idempotencyKey: "repair-slab-top-1",
    baseRevision: branchAfterWall.revision,
    actor: ACTOR,
    clientSessionId: "sess-repair-2",
    command: freshSlabPreview.command,
  });
  expect(slabCommitted.status).toBe("committed");

  const branchAfterSlab = await opened.sequencer.head();
  const repairedSlab = branchAfterSlab.elements[slabRow.elementId];
  expect(repairedSlab?.kind === "slab" && repairedSlab.placement?.kind === "area" ? repairedSlab.placement.offsetMm : null).toBe(0);

  // Main stays completely untouched!
  const mainAfter = await (await host.open(initialMain.modelId))!.sequencer.head();
  expect(mainAfter.revision).toBe(mainBefore.revision);
  expect(mainAfter.elements[wallRow.elementId]).toBeUndefined();
  expect(mainAfter.elements[slabRow.elementId]).toBeUndefined();
});
