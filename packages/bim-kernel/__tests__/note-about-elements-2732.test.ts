/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  MAX_NOTE_ABOUT_ELEMENTS,
  NOTE_ABOUT_ELEMENTS_FEATURE,
  buildViewScene,
  builtinPartType,
  canonicalJson,
  executeCommand,
  noteContentFingerprint,
  toDocumentRecord,
  withUpgradePolicy,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
} from "../src";

function emptyModel(): ModelState {
  return { modelId: "note-about-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function runCmd(model: ModelState, command: Command, peer: (f: string) => boolean = () => true) {
  return withUpgradePolicy(peer, () => executeCommand(model, command));
}

function must(model: ModelState, command: Command, peer: (f: string) => boolean = () => true): ModelState {
  const res = runCmd(model, command, peer);
  if (!res.ok) throw new Error(`Expected ok for ${command.type}, got ${res.error.code}: ${res.error.message}`);
  return res.model;
}

function setupModelWithReceptacles(count = 3): { model: ModelState; viewId: string; sheetId: string; partIds: string[] } {
  let model = emptyModel();
  model = must(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  model = must(model, { type: "create_view", viewId: "V1", name: "Power Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  model = must(model, { type: "create_sheet", sheetId: "S1", number: "E-101", name: "Power" });
  const bt = builtinPartType("builtin:duplex-receptacle@1")!;
  const partIds: string[] = [];
  for (let i = 1; i <= count; i++) {
    const partId = `rec-${i}`;
    partIds.push(partId);
    model = must(model, {
      type: "place_part",
      partId,
      typeId: bt.id,
      partType: bt.definition,
      levelId: "L1",
      position: { x: i * 1000, y: 500 },
      offsetMm: 1118,
      mark: `R-${i}`,
    });
  }
  return { model, viewId: "V1", sheetId: "S1", partIds };
}

describe("DrawingItem.aboutElementIds (#2732)", () => {
  it("omits aboutElementIds completely when unset so notes serialize byte-for-byte as before", () => {
    const { model, viewId } = setupModelWithReceptacles(1);
    const withEmpty = must(model, {
      type: "create_text_note",
      itemId: "n1",
      ownerId: viewId,
      at: { x: 100, y: 200 },
      width: 60,
      paragraphs: [{ runs: [{ text: "PLAIN NOTE" }] }],
      aboutElementIds: [],
    });
    const withoutField = must(model, {
      type: "create_text_note",
      itemId: "n1",
      ownerId: viewId,
      at: { x: 100, y: 200 },
      width: 60,
      paragraphs: [{ runs: [{ text: "PLAIN NOTE" }] }],
    });
    const a = withEmpty.elements["n1"] as DrawingItem;
    const b = withoutField.elements["n1"] as DrawingItem;
    expect("aboutElementIds" in a).toBe(false);
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });

  it("stores deduplicated aboutElementIds, draws nothing extra, and survives move, resize, text edit, update, copy, and undo", () => {
    const { model: base, viewId, partIds } = setupModelWithReceptacles(3);
    const plain = must(base, {
      type: "create_text_note",
      itemId: "note-a",
      ownerId: viewId,
      at: { x: 1500, y: 1500 },
      width: 60,
      paragraphs: [{ runs: [{ text: "(3) DUPLEX, 44 IN. TO CENTER" }] }],
    });
    const withAbout = must(base, {
      type: "create_text_note",
      itemId: "note-a",
      ownerId: viewId,
      at: { x: 1500, y: 1500 },
      width: 60,
      paragraphs: [{ runs: [{ text: "(3) DUPLEX, 44 IN. TO CENTER" }] }],
      aboutElementIds: [partIds[0]!, partIds[1]!, partIds[0]!, partIds[2]!],
    });

    const created = withAbout.elements["note-a"] as DrawingItem;
    expect(created.aboutElementIds).toEqual(partIds);

    // Draws nothing extra: rendered primitives are identical to the plain note.
    const plainScene = buildViewScene(plain, viewId).scene;
    const aboutScene = buildViewScene(withAbout, viewId).scene;
    expect(canonicalJson(aboutScene.primitives)).toBe(canonicalJson(plainScene.primitives));

    // Survives move_text_note
    const moved = must(withAbout, { type: "move_text_note", itemId: "note-a", at: { x: 1800, y: 1600 } });
    expect((moved.elements["note-a"] as DrawingItem).aboutElementIds).toEqual(partIds);

    // Survives resize_text_note
    const resized = must(moved, { type: "resize_text_note", itemId: "note-a", width: 80 });
    expect((resized.elements["note-a"] as DrawingItem).aboutElementIds).toEqual(partIds);

    // Survives edit_text_note (text change only)
    const fp = noteContentFingerprint(resized.elements["note-a"] as DrawingItem);
    const edited = must(resized, {
      type: "edit_text_note",
      itemId: "note-a",
      expectedContent: fp,
      paragraphs: [{ runs: [{ text: "(3) DUPLEX RECEPTACLES, 44 IN. AFF" }] }],
    });
    expect((edited.elements["note-a"] as DrawingItem).aboutElementIds).toEqual(partIds);

    // Survives update_drawing_item (unrelated field)
    const pinned = must(edited, { type: "update_drawing_item", itemId: "note-a", pinned: true });
    expect((pinned.elements["note-a"] as DrawingItem).aboutElementIds).toEqual(partIds);
    const unpinned = must(pinned, { type: "update_drawing_item", itemId: "note-a", pinned: false });

    // Survives copy_drawing_items
    const copied = must(unpinned, {
      type: "copy_drawing_items",
      itemIds: ["note-a"],
      toOwnerId: viewId,
      offset: { x: 500, y: 0 },
      idPrefix: "dup",
    });
    expect((copied.elements["dup-note-a"] as DrawingItem).aboutElementIds).toEqual(partIds);

    // Survives delete + restore_document_elements (undo)
    const snap = toDocumentRecord(unpinned.elements["note-a"]!)!;
    const deleted = must(unpinned, { type: "delete_text_note", itemId: "note-a" });
    const restored = must(deleted, {
      type: "restore_document_elements",
      items: [{ elementId: "note-a", expectedVersion: deleted.elements["note-a"]!.version, before: snap }],
    });
    expect((restored.elements["note-a"] as DrawingItem).aboutElementIds).toEqual(partIds);

    // Can update or clear aboutElementIds via edit_text_note and update_drawing_item
    const fp2 = noteContentFingerprint(restored.elements["note-a"] as DrawingItem);
    const updatedAbout = must(restored, {
      type: "edit_text_note",
      itemId: "note-a",
      expectedContent: fp2,
      aboutElementIds: [partIds[0]!, partIds[2]!],
    });
    expect((updatedAbout.elements["note-a"] as DrawingItem).aboutElementIds).toEqual([partIds[0], partIds[2]]);

    const cleared = must(updatedAbout, { type: "update_drawing_item", itemId: "note-a", aboutElementIds: null });
    expect("aboutElementIds" in (cleared.elements["note-a"] as DrawingItem)).toBe(false);
  });

  it("refuses aboutElementIds on non-text shapes, >50 elements, and missing targets", () => {
    const { model, viewId, partIds } = setupModelWithReceptacles(MAX_NOTE_ABOUT_ELEMENTS + 1);

    const lineRes = runCmd(model, {
      type: "add_drawing_item",
      itemId: "line-1",
      ownerId: viewId,
      shape: "line",
      points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
      aboutElementIds: [partIds[0]!],
    });
    expect(lineRes.ok).toBe(false);
    if (!lineRes.ok) expect(lineRes.error.message).toMatch(/text note/i);

    const withLine = must(model, {
      type: "add_drawing_item",
      itemId: "line-1",
      ownerId: viewId,
      shape: "line",
      points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
    });
    const updLineRes = runCmd(withLine, {
      type: "update_drawing_item",
      itemId: "line-1",
      aboutElementIds: [partIds[0]!],
    });
    expect(updLineRes.ok).toBe(false);

    const tooManyRes = runCmd(model, {
      type: "create_text_note",
      itemId: "note-too-many",
      ownerId: viewId,
      at: { x: 100, y: 100 },
      width: 60,
      paragraphs: [{ runs: [{ text: "TOO MANY" }] }],
      aboutElementIds: partIds,
    });
    expect(tooManyRes.ok).toBe(false);

    const missingRes = runCmd(model, {
      type: "create_text_note",
      itemId: "note-missing",
      ownerId: viewId,
      at: { x: 100, y: 100 },
      width: 60,
      paragraphs: [{ runs: [{ text: "MISSING" }] }],
      aboutElementIds: ["does-not-exist"],
    });
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.error.code).toBe("element_not_found");
  });

  it("never blocks deleting an element named by a text note", () => {
    const { model: base, viewId, partIds } = setupModelWithReceptacles(3);
    const withNote = must(base, {
      type: "create_text_note",
      itemId: "note-1",
      ownerId: viewId,
      at: { x: 500, y: 500 },
      width: 60,
      paragraphs: [{ runs: [{ text: "(3) DUPLEX" }] }],
      aboutElementIds: partIds,
    });
    // Even under strict policy: "refuse", deleting an element never waits for a text note.
    const afterDelete = must(withNote, { type: "delete_elements", ids: [partIds[1]!], policy: "refuse" });
    expect(afterDelete.elements[partIds[1]!]).toBeUndefined();
    expect((afterDelete.elements["note-1"] as DrawingItem).aboutElementIds).toEqual(partIds);
  });

  it("refuses saving or copying aboutElementIds while an older peer is connected, while allowing clear and delete", () => {
    const { model: base, viewId, partIds } = setupModelWithReceptacles(2);
    const older = (f: string) => f !== NOTE_ABOUT_ELEMENTS_FEATURE;

    const refusedCreate = runCmd(base, {
      type: "create_text_note",
      itemId: "n-old",
      ownerId: viewId,
      at: { x: 100, y: 100 },
      width: 60,
      paragraphs: [{ runs: [{ text: "(2) DUPLEX" }] }],
      aboutElementIds: partIds,
    }, older);
    expect(refusedCreate.ok).toBe(false);
    if (!refusedCreate.ok) expect(refusedCreate.error.message).toMatch(/older version/i);

    const saved = must(base, {
      type: "create_text_note",
      itemId: "n-new",
      ownerId: viewId,
      at: { x: 100, y: 100 },
      width: 60,
      paragraphs: [{ runs: [{ text: "(2) DUPLEX" }] }],
      aboutElementIds: partIds,
    });

    const refusedMove = runCmd(saved, { type: "move_text_note", itemId: "n-new", at: { x: 200, y: 200 } }, older);
    expect(refusedMove.ok).toBe(false);
    if (!refusedMove.ok) expect(refusedMove.error.message).toMatch(/older version/i);

    const clearedUnderOlder = runCmd(saved, { type: "update_drawing_item", itemId: "n-new", aboutElementIds: null }, older);
    expect(clearedUnderOlder.ok).toBe(true);

    const deletedUnderOlder = runCmd(saved, { type: "delete_text_note", itemId: "n-new" }, older);
    expect(deletedUnderOlder.ok).toBe(true);
  });
});
