/**
 * @jest-environment node
 *
 * Issue #2539 sync-layer verification:
 * - Sequencer writes `underlay_vectors` + `vectorsDigest` when every peer advertises `underlays:vector_records`.
 * - When an older peer without `underlays:vector_records` connects, edits and undos on a
 *   record-backed underlay are refused in words and never lose its lines.
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  UNDERLAY_VECTORS_KIND,
  UNDERLAYS_CAD_3D_FEATURE,
  UNDERLAYS_VECTOR_RECORDS_FEATURE,
  underlayVectorsOf,
  type DrawingUnderlay,
  type ModelState,
} from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, clientProtocol, serverProtocol } from "../src";

const ACTOR = { id: "u1", name: "Engineer", kind: "human" as const };

function makeModel(): ModelState {
  return {
    modelId: "sync-2539",
    revision: asRevision(0),
    elements: {
      [asElementId("L1")]: {
        id: asElementId("L1"),
        kind: "level",
        version: 1,
        authoredRev: {},
        name: "Level 1",
        elevationMm: 0,
      },
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("Issue #2539: bim-sync protocol & peer gating for underlay_vectors", () => {
  it("advertises underlays:vector_records in both clientProtocol and serverProtocol", () => {
    expect(clientProtocol().features).toContain(UNDERLAYS_VECTOR_RECORDS_FEATURE);
    expect(serverProtocol().features).toContain(UNDERLAYS_VECTOR_RECORDS_FEATURE);
  });

  it("refuses older peers before touching or undoing a record-backed underlay, preserving lines", async () => {
    const store = new InMemoryCommitStore(makeModel());
    const lease = await store.acquireLease();
    const seq = new Sequencer(store, lease);
    const fullFeatures = new Set(serverProtocol().features);
    seq.setUpgradePolicy((f) => fullFeatures.has(f));

    const vectors = {
      layers: [{ name: "A-WALL" }],
      segments: [[0, 0, 5000, 0, 0] as const],
      bounds: { minX: 0, minY: 0, maxX: 5000, maxY: 100 },
      cadUnit: "mm" as const,
    };

    const placed = await seq.submit({
      idempotencyKey: "r1",
      baseRevision: asRevision(0),
      actor: ACTOR,
      command: {
        type: "place_underlay",
        underlayId: "plan-1",
        levelId: "L1",
        source: { format: "dxf", provider: "local.cad", ref: "a.dxf", name: "A.dxf" },
        calibration: { method: "cad_units", unit: "mm" },
        vectors,
      },
    });
    expect(placed.status).toBe("committed");
    if (placed.status !== "committed") return;
    const head1 = await seq.head();
    expect(Object.values(head1.elements).some((el) => el.kind === UNDERLAY_VECTORS_KIND)).toBe(true);
    const u = head1.elements["plan-1"] as DrawingUnderlay;
    expect(u.vectorsDigest).toMatch(/^sha384:/);
    expect(u.vectors).toBeUndefined();

    const edited = await seq.submit({
      idempotencyKey: "r2",
      baseRevision: head1.revision,
      actor: ACTOR,
      command: { type: "edit_underlay", underlayId: "plan-1", opacityPct: 40 },
    });
    expect(edited.status).toBe("committed");
    if (edited.status !== "committed") return;
    const head2 = await seq.head();

    // Now simulate an older client joining without `underlays:vector_records`
    seq.setUpgradePolicy((f) => f === UNDERLAYS_CAD_3D_FEATURE);

    const refusedEdit = await seq.submit({
      idempotencyKey: "r3",
      baseRevision: head2.revision,
      actor: ACTOR,
      command: { type: "edit_underlay", underlayId: "plan-1", opacityPct: 25 },
    });
    expect(refusedEdit.status).toBe("rejected");
    if (refusedEdit.status === "rejected") expect(refusedEdit.error.message).toMatch(/separate vector record/i);

    const refusedUndo = await seq.submit({
      idempotencyKey: "r4",
      baseRevision: head2.revision,
      actor: ACTOR,
      command: { type: "undo", revision: asRevision(edited.revision) },
    });
    expect(refusedUndo.status).toBe("rejected");
    if (refusedUndo.status === "rejected") expect(refusedUndo.error.code).toBe("undo_refused");

    // Lines remain completely intact in the model
    const currentHead = await seq.head();
    expect(underlayVectorsOf(currentHead.elements, currentHead.elements["plan-1"] as DrawingUnderlay)).toEqual(vectors);
  });
});
