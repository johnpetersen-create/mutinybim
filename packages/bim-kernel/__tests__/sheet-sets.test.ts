/**
 * @jest-environment node
 *
 * Native named, ordered sheet sets (#4237): document partition & index,
 * peer compatibility gate (`documents:sheet_sets`), duplicate/missing/non-sheet
 * rejections, source-sheet preservation on set delete, automatic cleanup of
 * deleted member sheets (zero dangling members), document restore, and
 * collaborative undo + replay + JSON save/reopen round-trip.
 */
import {
  DEFAULT_SETTINGS,
  DOCUMENTS_SHEET_SETS_FEATURE,
  DOCUMENT_ZONE,
  asElementId,
  asRevision,
  commandSchema,
  documentIndex,
  drawingSetupOf,
  elementsOfKind,
  executeCommand,
  toDocumentRecord,
  withUpgradePolicy,
  type Actor,
  type Changeset,
  type ElementId,
  type ModelState,
  type SheetSet,
} from "../src";

const allowSheetSets = (f: string) => f === DOCUMENTS_SHEET_SETS_FEATURE;
const noFeatures = () => false;

const actor: Actor = { id: "coord-1", name: "Coordinator", kind: "human" };

function emptyModel(): ModelState {
  return {
    modelId: "sheet-sets-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function run(model: ModelState, raw: unknown, policy: (f: string) => boolean = allowSheetSets) {
  const cmd = commandSchema.parse(raw);
  return withUpgradePolicy(policy, () => executeCommand(model, cmd, { actorId: actor.id, actor }));
}

function commit(
  state: { model: ModelState; history: Changeset[] },
  raw: unknown,
  policy: (f: string) => boolean = allowSheetSets,
): { model: ModelState; history: Changeset[] } {
  const cmd = commandSchema.parse(raw);
  const res = withUpgradePolicy(policy, () =>
    executeCommand(state.model, cmd, { actorId: actor.id, actor, history: state.history }),
  );
  if (!res.ok) throw new Error(`Expected ok for ${cmd.type}, got ${res.error.code}: ${res.error.message}`);
  const nextRev = asRevision(Number(state.model.revision) + 1);
  const before: Record<string, ModelState["elements"][string] | null> = {};
  const touched = [...new Set([...res.changedIds, ...res.removedIds])];
  const nextElements = { ...res.model.elements };
  for (const id of touched) {
    before[id] = state.model.elements[id] ?? null;
    const after = nextElements[id];
    if (after) {
      nextElements[id] = { ...after, version: after.version + 1 };
    }
  }
  const nextModel: ModelState = { ...res.model, revision: nextRev, elements: nextElements };
  const changedElements = res.changedIds.flatMap((id) => {
    const el = nextElements[id];
    return el ? [el] : [];
  });
  const cs: Changeset = {
    revision: nextRev,
    baseRevision: Number(state.model.revision),
    idempotencyKey: `k-${Number(nextRev)}`,
    actor,
    command: cmd,
    elements: changedElements,
    removedIds: res.removedIds,
    removedConnections: res.removedConnections,
    addedConnections: res.addedConnections,
    readSet: res.readSet,
    authored: res.authored,
    intents: res.intents,
    rebased: false,
    committedAt: "2026-12-30T13:00:00.000Z",
    before,
  };
  return { model: nextModel, history: [...state.history, cs] };
}

function seedSheets() {
  let s = { model: emptyModel(), history: [] as Changeset[] };
  s = commit(s, { type: "create_sheet", sheetId: "sh-a101", number: "A-101", name: "Floor Plan" });
  s = commit(s, { type: "create_sheet", sheetId: "sh-m101", number: "M-101", name: "HVAC Plan" });
  s = commit(s, { type: "create_sheet", sheetId: "sh-e101", number: "E-101", name: "Power Plan" });
  return s;
}

function sheetSetOf(model: ModelState, id: string): SheetSet {
  const el = model.elements[id];
  if (!el || el.kind !== "sheet_set") throw new Error(`Expected sheet_set ${id}`);
  return el;
}

describe("native sheet sets (kernel)", () => {
  it("gates create_sheet_set and update_sheet_set on documents:sheet_sets peer compatibility", () => {
    const { model } = seedSheets();
    const refusedCreate = run(model, {
      type: "create_sheet_set",
      setId: "set-1",
      name: "Permit Set",
      sheetIds: ["sh-a101"],
    }, noFeatures);
    expect(refusedCreate.ok).toBe(false);
    if (!refusedCreate.ok) expect(refusedCreate.error.message).toMatch(/older version/);

    const created = commit({ model, history: [] }, {
      type: "create_sheet_set",
      setId: "set-1",
      name: "Permit Set",
      sheetIds: ["sh-a101"],
    });
    const refusedUpdate = run(created.model, {
      type: "update_sheet_set",
      setId: "set-1",
      name: "Renamed Set",
    }, noFeatures);
    expect(refusedUpdate.ok).toBe(false);
    if (!refusedUpdate.ok) expect(refusedUpdate.error.message).toMatch(/older version/);
  });

  it("creates, indexes in document partition/kind index, renames, reorders, updates purpose, and deletes without touching source sheets", () => {
    let s = seedSheets();
    // Synthetic empty-set reproduction from #4237
    s = commit(s, {
      type: "create_sheet_set",
      setId: "synthetic-01",
      name: "Sample permit set",
      sheetIds: [],
    });
    const synthetic = sheetSetOf(s.model, "synthetic-01");
    expect(synthetic.name).toBe("Sample permit set");
    expect(synthetic.sheetIds).toEqual([]);
    expect(synthetic.partition?.zone).toBe(DOCUMENT_ZONE);

    // Ordered multi-sheet set
    s = commit(s, {
      type: "create_sheet_set",
      setId: "set-permit",
      name: "Permit Set",
      sheetIds: ["sh-e101", "sh-a101", "sh-m101"],
      purpose: "Permit",
    });
    expect(sheetSetOf(s.model, "set-permit").sheetIds).toEqual(["sh-e101", "sh-a101", "sh-m101"]);
    expect(sheetSetOf(s.model, "set-permit").purpose).toBe("Permit");
    expect(elementsOfKind(s.model.elements, "sheet_set").map((x) => x.id)).toEqual(["synthetic-01", "set-permit"]);
    expect(documentIndex(s.model).sheetSets.map((x) => x.id)).toEqual(["synthetic-01", "set-permit"]);
    expect(documentIndex(s.model).sheetSetsBySheet.get("sh-a101")?.map((x) => x.id)).toEqual(["set-permit"]);

    // Rename, reorder, and clear purpose
    s = commit(s, {
      type: "update_sheet_set",
      setId: "set-permit",
      name: "IFC Coordination Set",
      sheetIds: ["sh-m101", "sh-e101"],
      purpose: null,
    });
    const updated = sheetSetOf(s.model, "set-permit");
    expect(updated.name).toBe("IFC Coordination Set");
    expect(updated.sheetIds).toEqual(["sh-m101", "sh-e101"]);
    expect("purpose" in updated).toBe(false);
    expect(documentIndex(s.model).sheetSetsBySheet.get("sh-a101")).toBeUndefined();
    expect(documentIndex(s.model).sheetSetsBySheet.get("sh-m101")?.map((x) => x.id)).toEqual(["set-permit"]);

    // Delete set: source sheets stay live and untouched
    const beforeM101 = s.model.elements["sh-m101"];
    const beforeE101 = s.model.elements["sh-e101"];
    s = commit(s, { type: "delete_sheet_set", setId: "set-permit" });
    expect(sheetSetOf(s.model, "set-permit").deleted).toBe(true);
    expect(documentIndex(s.model).sheetSets.map((x) => x.id)).toEqual(["synthetic-01"]);
    expect(documentIndex(s.model).sheetSetsBySheet.get("sh-m101")).toBeUndefined();
    expect(s.model.elements["sh-m101"]).toEqual(beforeM101);
    expect(s.model.elements["sh-e101"]).toEqual(beforeE101);
  });

  it("rejects duplicate members, missing or deleted sheets, non-sheet IDs, and duplicate set names/IDs", () => {
    let s = seedSheets();
    s = commit(s, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    s = commit(s, {
      type: "create_sheet_set",
      setId: "set-1",
      name: "Bid Set",
      sheetIds: ["sh-a101"],
    });

    // Duplicate member rejected at schema validation
    const dup = commandSchema.safeParse({
      type: "create_sheet_set",
      setId: "set-dup",
      name: "Dup",
      sheetIds: ["sh-a101", "sh-a101"],
    });
    expect(dup.success).toBe(false);

    // Missing sheet rejected
    const missing = run(s.model, {
      type: "create_sheet_set",
      setId: "set-missing",
      name: "Missing",
      sheetIds: ["sh-a101", "sh-nope"],
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("element_not_found");

    // Non-sheet ID rejected
    const nonSheet = run(s.model, {
      type: "create_sheet_set",
      setId: "set-wrong",
      name: "Wrong Kind",
      sheetIds: ["L1"],
    });
    expect(nonSheet.ok).toBe(false);
    if (!nonSheet.ok) expect(nonSheet.error.code).toBe("wrong_kind");

    // Duplicate name (case-insensitive) rejected
    const dupName = run(s.model, {
      type: "create_sheet_set",
      setId: "set-2",
      name: "  bid set ",
      sheetIds: ["sh-m101"],
    });
    expect(dupName.ok).toBe(false);
    if (!dupName.ok) expect(dupName.error.code).toBe("already_exists");

    // Duplicate ID rejected
    const dupId = run(s.model, {
      type: "create_sheet_set",
      setId: "set-1",
      name: "Other Name",
      sheetIds: [],
    });
    expect(dupId.ok).toBe(false);
    if (!dupId.ok) expect(dupId.error.code).toBe("already_exists");
  });

  it("prevents silently dangling members when a member sheet is deleted and restores exact order on undo, replay, save, and reopen", () => {
    let s = seedSheets();
    s = commit(s, {
      type: "create_sheet_set",
      setId: "set-order",
      name: "Issue Set",
      sheetIds: ["sh-e101", "sh-a101", "sh-m101"],
      purpose: "Issue",
    });

    // Delete middle sheet A-101: set cleans up cleanly in the same commit, keeping relative order
    s = commit(s, { type: "delete_sheet", sheetId: "sh-a101" });
    expect(sheetSetOf(s.model, "set-order").sheetIds).toEqual(["sh-e101", "sh-m101"]);
    expect(documentIndex(s.model).sheetSetsBySheet.get("sh-a101")).toBeUndefined();

    // Collaborative undo of delete_sheet restores BOTH the sheet and its exact middle position!
    const deleteRev = s.model.revision;
    s = commit(s, { type: "undo", revision: Number(deleteRev) });
    const restoredSheet = s.model.elements["sh-a101"];
    expect(restoredSheet?.kind === "sheet" && !restoredSheet.deleted).toBe(true);
    expect(sheetSetOf(s.model, "set-order").sheetIds).toEqual(["sh-e101", "sh-a101", "sh-m101"]);
    expect(documentIndex(s.model).sheetSetsBySheet.get("sh-a101")?.map((x) => x.id)).toEqual(["set-order"]);

    // Replay every command from an empty model and verify identical membership after JSON save & reopen
    let replayed = { model: emptyModel(), history: [] as Changeset[] };
    for (const cs of s.history) {
      replayed = commit(replayed, cs.command);
    }
    const reopened = JSON.parse(JSON.stringify(replayed.model)) as ModelState;
    expect(sheetSetOf(reopened, "set-order").sheetIds).toEqual(["sh-e101", "sh-a101", "sh-m101"]);
    expect(documentIndex(reopened).sheetSets.map((x) => ({ id: x.id, name: x.name, sheetIds: x.sheetIds }))).toEqual([
      { id: "set-order", name: "Issue Set", sheetIds: ["sh-e101", "sh-a101", "sh-m101"] },
    ]);
  });

  it("refuses undo or document restore that would leave a sheet set with dangling members or bypass peer feature gate", () => {
    let s = seedSheets();
    const createSheetRev = s.model.revision; // created sh-e101
    s = commit(s, {
      type: "create_sheet_set",
      setId: "set-ref",
      name: "Ref Set",
      sheetIds: ["sh-a101", "sh-e101"],
    });

    // Undoing create_sheet of sh-e101 while set-ref still lists it is refused
    const refusedUndo = withUpgradePolicy(allowSheetSets, () =>
      executeCommand(s.model, commandSchema.parse({ type: "undo", revision: Number(createSheetRev) }), {
        actorId: actor.id,
        actor,
        history: s.history,
      }),
    );
    expect(refusedUndo.ok).toBe(false);
    if (!refusedUndo.ok) expect(refusedUndo.error.code).toBe("undo_refused");

    // Document restore round-trip on sheet_set
    const beforeUpdate = toDocumentRecord(sheetSetOf(s.model, "set-ref"));
    expect(beforeUpdate).not.toBeNull();
    s = commit(s, { type: "update_sheet_set", setId: "set-ref", name: "Changed", sheetIds: ["sh-a101"] });
    const currentSet = sheetSetOf(s.model, "set-ref");

    // Restoring live sheet_set when peers don't support documents:sheet_sets is refused
    const refusedPeerRestore = run(s.model, {
      type: "restore_document_elements",
      items: [{ elementId: "set-ref", before: beforeUpdate, expectedVersion: currentSet.version }],
    }, noFeatures);
    expect(refusedPeerRestore.ok).toBe(false);
    if (!refusedPeerRestore.ok) expect(refusedPeerRestore.error.message).toMatch(/older version/);

    // Delete sh-e101, then attempt to restore beforeUpdate (which lists sh-e101) -> refused (no dangling members!)
    s = commit(s, { type: "delete_sheet", sheetId: "sh-e101" });
    const refusedDanglingRestore = run(s.model, {
      type: "restore_document_elements",
      items: [{ elementId: "set-ref", before: beforeUpdate, expectedVersion: sheetSetOf(s.model, "set-ref").version }],
    });
    expect(refusedDanglingRestore.ok).toBe(false);
    if (!refusedDanglingRestore.ok) expect(refusedDanglingRestore.error.message).toMatch(/no longer exists/);

    // Drawing setup preserves live sheet sets with live sheets only
    const setup = drawingSetupOf(s.model, "new-project");
    expect(sheetSetOf(setup, "set-ref").sheetIds).toEqual([asElementId("sh-a101") as ElementId]);
  });
});
