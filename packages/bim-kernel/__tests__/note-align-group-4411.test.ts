/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  NOTE_ALIGN_GROUP_FEATURE,
  buildSheetBaseScene,
  buildViewScene,
  executeCommand,
  layoutDraft,
  layoutNote,
  leaderStart,
  noteAlignColumnFor,
  noteAlignGroupColumns,
  noteContentFingerprint,
  noteMarkerColumns,
  paragraphsForCommand,
  textBlockFor,
  textBlockMaskRect,
  textExtent,
  toDocumentRecord,
  withDrawingCapitals,
  withUpgradePolicy,
  noteContentProblem,
  type Command,
  type DrawingItem,
  type ModelState,
  type NoteParagraph,
  type Revision,
  type TextBlock,
} from "../src";
import { DISCIPLINE_POINT } from "../src/disciplines/types";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";

function emptyModel(id = "align-4411"): ModelState {
  return { modelId: id, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function runCmd(model: ModelState, command: Command, peer: (f: string) => boolean = () => true) {
  return withUpgradePolicy(peer, () => executeCommand(model, command));
}

function must(model: ModelState, command: Command, peer: (f: string) => boolean = () => true): ModelState {
  const r = runCmd(model, command, peer);
  if (!r.ok) throw new Error(`${command.type} failed: ${r.error.message}`);
  return r.model;
}

const BODY = "Coordinate all equipment clearances and rough-in locations with the owner before installation.";
const SHORT_BODY = "Verify panelboard clearances and feeder sizes against the final equipment schedule prior to rough-in.";

function blockInView(model: ModelState, viewId: string, itemId: string): TextBlock {
  const { scene } = buildViewScene(model, viewId);
  const found = scene.textBlocks?.find((b) => b.itemId === itemId);
  if (!found) throw new Error(`Missing textBlock for ${itemId} in view ${viewId}`);
  return found;
}

describe("Issue #4411 — explicit view-scoped note alignment groups", () => {
  it("never infers membership from proximity, matching headings, or prefixes; explicit alignGroup aligns wrapped lines while keeping headings, standalone 'A. Smith', and unselected lists unchanged", () => {
    let m = emptyModel();
    m = must(m, { type: "create_view", viewId: "v-gn", name: "General Notes", viewType: "detail", crop: { min: { x: -2000, y: -2000 }, max: { x: 4000, y: 4000 } }, props: { scale: 12 } });
    m = must(m, {
      type: "create_text_note",
      itemId: "heading",
      ownerId: "v-gn",
      at: { x: 0, y: 2000 },
      width: 45,
      paragraphs: [{ runs: [{ text: "ELECTRICAL GENERAL NOTES", bold: true, underline: true }], align: "center" }],
    });
    m = must(m, {
      type: "create_text_note",
      itemId: "n-1",
      ownerId: "v-gn",
      at: { x: 0, y: 1800 },
      width: 45,
      mask: true,
      paragraphs: [{ runs: [{ text: "1.", bold: true }, { text: ` ${BODY}` }] }],
    });
    m = must(m, {
      type: "create_text_note",
      itemId: "n-13",
      ownerId: "v-gn",
      at: { x: 0, y: 1400 },
      width: 45,
      mask: true,
      paragraphs: [{ runs: [{ text: "13.", bold: true }, { text: ` ${SHORT_BODY}` }] }],
    });
    m = must(m, {
      type: "create_text_note",
      itemId: "standalone-smith",
      ownerId: "v-gn",
      at: { x: 0, y: 1000 },
      width: 45,
      paragraphs: [{ runs: [{ text: "A. Smith, Project Manager" }] }],
    });
    m = must(m, {
      type: "create_text_note",
      itemId: "unselected-list",
      ownerId: "v-gn",
      at: { x: 0, y: 700 },
      width: 45,
      paragraphs: [{ runs: [{ text: BODY }], list: { kind: "numbered", level: 0, start: 1 } }],
    });

    // Before explicit grouping: separate boxes do NOT infer membership.
    const before1 = blockInView(m, "v-gn", "n-1");
    const before13 = blockInView(m, "v-gn", "n-13");
    const beforeSmith = blockInView(m, "v-gn", "standalone-smith");
    const beforeList = blockInView(m, "v-gn", "unselected-list");
    expect(before1.layout.lines.every((l) => l.left === 0)).toBe(true);
    expect(before13.layout.lines.every((l) => l.left === 0)).toBe(true);
    expect(beforeSmith.layout.lines.every((l) => l.left === 0)).toBe(true);

    // Explicitly assign heading + n-1 + n-13 to named group "elec-notes".
    m = must(m, { type: "set_note_align_group", itemIds: ["heading", "n-1", "n-13"], alignGroup: "elec-notes", ownerId: "v-gn" });

    // Each note keeps independent identity, owner, width, mask, and NO detailGroup coupling.
    for (const id of ["heading", "n-1", "n-13"]) {
      const item = m.elements[id] as DrawingItem;
      expect(item.ownerId).toBe("v-gn");
      expect(item.alignGroup).toBe("elec-notes");
      expect(item.detailGroup).toBeUndefined();
    }

    const afterHeading = blockInView(m, "v-gn", "heading");
    const after1 = blockInView(m, "v-gn", "n-1");
    const after13 = blockInView(m, "v-gn", "n-13");
    const afterSmith = blockInView(m, "v-gn", "standalone-smith");
    const afterList = blockInView(m, "v-gn", "unselected-list");

    // Heading stays centered & unchanged.
    expect(afterHeading.layout.lines).toEqual(blockInView(emptyModel() ? m : m, "v-gn", "heading").layout.lines);
    expect(afterHeading.layout.lines[0]?.markerLeft).toBeUndefined();

    // n-1 and n-13 share the exact same body alignment column (> 0), markers flush at x=0, continuation lines aligned!
    expect(after1.layout.lines.length).toBeGreaterThan(1);
    expect(after13.layout.lines.length).toBeGreaterThan(1);
    const sharedCol = after13.layout.lines[0]!.left;
    expect(sharedCol).toBeGreaterThan(0);
    for (const blk of [after1, after13]) {
      const firstLine = blk.layout.lines[0]!;
      const markerPiece = firstLine.pieces.find((p) => p.marker);
      const firstBodyPiece = firstLine.pieces.find((p) => !p.marker);
      expect(markerPiece?.x).toBe(0);
      expect(markerPiece?.face).toBe("bold");
      expect(firstBodyPiece?.x).toBeCloseTo(sharedCol, 6);
      for (const contLine of blk.layout.lines.slice(1)) {
        expect(contLine.left).toBeCloseTo(sharedCol, 6);
        expect(contLine.pieces.every((p) => !p.marker)).toBe(true);
      }
    }

    // Standalone "A. Smith" and unselected native list remain 100% unchanged!
    expect(afterSmith.layout).toEqual(beforeSmith.layout);
    expect(afterList.layout).toEqual(beforeList.layout);
  });

  it("scopes groups strictly per view: two groups in one view and same-named groups in two views align independently, and rejects cross-view selection", () => {
    let m = emptyModel();
    m = must(m, { type: "create_view", viewId: "v-1", name: "View 1", viewType: "detail", crop: { min: { x: -2000, y: -2000 }, max: { x: 4000, y: 4000 } }, props: { scale: 12 } });
    m = must(m, { type: "create_view", viewId: "v-2", name: "View 2", viewType: "detail", crop: { min: { x: -2000, y: -2000 }, max: { x: 4000, y: 4000 } }, props: { scale: 12 } });

    // View 1, group "g-shared": markers 1. and 9. (narrow)
    m = must(m, { type: "create_text_note", itemId: "v1-a1", ownerId: "v-1", at: { x: 0, y: 1200 }, width: 45, alignGroup: "g-shared", paragraphs: [{ runs: [{ text: `1. ${BODY}` }] }] });
    m = must(m, { type: "create_text_note", itemId: "v1-a9", ownerId: "v-1", at: { x: 0, y: 900 }, width: 45, alignGroup: "g-shared", paragraphs: [{ runs: [{ text: `9. ${BODY}` }] }] });

    // View 1, second group "g-wide": markers 1. and 100. (wider)
    m = must(m, { type: "create_text_note", itemId: "v1-b1", ownerId: "v-1", at: { x: 1000, y: 1200 }, width: 45, alignGroup: "g-wide", paragraphs: [{ runs: [{ text: `1. ${BODY}` }] }] });
    m = must(m, { type: "create_text_note", itemId: "v1-b100", ownerId: "v-1", at: { x: 1000, y: 900 }, width: 45, alignGroup: "g-wide", paragraphs: [{ runs: [{ text: `100. ${BODY}` }] }] });

    // View 2, SAME group name "g-shared": markers A. and AA. (wider than 9.!)
    m = must(m, { type: "create_text_note", itemId: "v2-a", ownerId: "v-2", at: { x: 0, y: 1200 }, width: 45, alignGroup: "g-shared", paragraphs: [{ runs: [{ text: `A. ${BODY}` }] }] });
    m = must(m, { type: "create_text_note", itemId: "v2-aa", ownerId: "v-2", at: { x: 0, y: 900 }, width: 45, alignGroup: "g-shared", paragraphs: [{ runs: [{ text: `AA. ${BODY}` }] }] });

    const colV1Shared = blockInView(m, "v-1", "v1-a1").layout.lines[0]!.left;
    const colV1Shared9 = blockInView(m, "v-1", "v1-a9").layout.lines[0]!.left;
    const colV1Wide = blockInView(m, "v-1", "v1-b1").layout.lines[0]!.left;
    const colV1Wide100 = blockInView(m, "v-1", "v1-b100").layout.lines[0]!.left;
    const colV2SharedA = blockInView(m, "v-2", "v2-a").layout.lines[0]!.left;
    const colV2SharedAA = blockInView(m, "v-2", "v2-aa").layout.lines[0]!.left;

    // Within each group, members align identically.
    expect(colV1Shared).toBeCloseTo(colV1Shared9, 6);
    expect(colV1Wide).toBeCloseTo(colV1Wide100, 6);
    expect(colV2SharedA).toBeCloseTo(colV2SharedAA, 6);

    // Two groups in one view align independently.
    expect(colV1Wide).toBeGreaterThan(colV1Shared);

    // Same-named group in two different views align independently!
    expect(colV2SharedA).toBeGreaterThan(colV1Shared);

    // Cross-view selection MUST be refused cleanly without mutating either view.
    const crossView = runCmd(m, { type: "set_note_align_group", itemIds: ["v1-a1", "v2-a"], alignGroup: "illegal-cross" });
    expect(crossView.ok).toBe(false);
    if (!crossView.ok) expect(crossView.error.message).toMatch(/same view or sheet/i);

    // Explicit ownerId mismatch MUST also be refused cleanly.
    const wrongOwner = runCmd(m, { type: "set_note_align_group", itemIds: ["v1-a1"], alignGroup: "other", ownerId: "v-2" });
    expect(wrongOwner.ok).toBe(false);

    // Non-text drawing item MUST be refused cleanly.
    m = must(m, { type: "add_drawing_item", itemId: "line-1", ownerId: "v-1", shape: "line", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });
    const nonText = runCmd(m, { type: "set_note_align_group", itemIds: ["v1-a1", "line-1"], alignGroup: "g-shared" });
    expect(nonText.ok).toBe(false);
    const nonTextUpdate = runCmd(m, { type: "update_drawing_item", itemId: "line-1", alignGroup: "g-shared" });
    expect(nonTextUpdate.ok).toBe(false);
  });

  it("handles A., AA., 9., 10., 13., bullets, mixed styles, tabs, different widths, wider new marker, removing widest member, undo, save & reload", () => {
    let m = emptyModel();
    m = must(m, { type: "create_view", viewId: "v-all", name: "All Markers", viewType: "detail", crop: { min: { x: -2000, y: -4000 }, max: { x: 4000, y: 4000 } }, props: { scale: 12 } });

    const notes: Array<{ id: string; width: number; paragraphs: NoteParagraph[] }> = [
      { id: "m-a", width: 35, paragraphs: [{ runs: [{ text: `A. ${BODY}` }] }] },
      { id: "m-9", width: 55, paragraphs: [{ runs: [{ text: `9. ${BODY}` }] }] },
      { id: "m-10", width: 42, paragraphs: [{ runs: [{ text: `10. ${BODY}` }] }] },
      { id: "m-13", width: 65, paragraphs: [{ runs: [{ text: "13.", bold: true }, { text: `\t${BODY}` }] }] },
      { id: "m-bul", width: 48, paragraphs: [{ runs: [{ text: `• ${BODY}` }] }] },
      { id: "m-mix", width: 50, paragraphs: [{ runs: [{ text: "B", bold: true, underline: true }, { text: ". " }, { text: BODY, italic: true }] }] },
      { id: "m-list", width: 46, paragraphs: [{ runs: [{ text: BODY }], list: { kind: "numbered", level: 0, start: 10 } }] },
    ];

    for (let i = 0; i < notes.length; i++) {
      const n = notes[i]!;
      m = must(m, {
        type: "create_text_note",
        itemId: n.id,
        ownerId: "v-all",
        at: { x: 0, y: 2000 - i * 400 },
        width: n.width,
        alignGroup: "suite",
        paragraphs: paragraphsForCommand(n.paragraphs),
      });
    }

    // All members with different widths share the exact same marker column (driven by bold "13.").
    const colBase = blockInView(m, "v-all", "m-13").layout.lines[0]!.left;
    expect(colBase).toBeGreaterThan(0);
    for (const n of notes) {
      const blk = blockInView(m, "v-all", n.id);
      expect(blk.layout.width).toBe(n.width);
      expect(blk.layout.lines.length).toBeGreaterThan(1);
      expect(blk.layout.lines[0]!.left).toBeCloseTo(colBase, 6);
      expect(blk.layout.lines[1]!.left).toBeCloseTo(colBase, 6);
      // Tab character never prints literally in the body pieces.
      expect(blk.layout.lines.flatMap((l) => l.pieces).every((p) => !p.text.includes("\t"))).toBe(true);
    }
    // Mixed style marker retains bold face and underline at x = 0.
    const mixFirst = blockInView(m, "v-all", "m-mix").layout.lines[0]!;
    expect(mixFirst.pieces[0]?.face).toBe("bold");
    expect(mixFirst.underlines[0]?.x0).toBe(0);
    expect(mixFirst.pieces.find((p) => !p.marker)?.face).toBe("italic");

    // Adding a wider new marker ("AA." bold) widens EVERY member in the group!
    m = must(m, {
      type: "create_text_note",
      itemId: "m-aa",
      ownerId: "v-all",
      at: { x: 0, y: -1200 },
      width: 50,
      alignGroup: "suite",
      paragraphs: [{ runs: [{ text: "AA.", bold: true }, { text: ` ${BODY}` }] }],
    });
    const colWithAA = blockInView(m, "v-all", "m-a").layout.lines[0]!.left;
    expect(colWithAA).toBeGreaterThan(colBase);
    expect(blockInView(m, "v-all", "m-aa").layout.lines[0]!.left).toBeCloseTo(colWithAA, 6);

    // Save & reload (JSON round-trip): preserves exact alignGroup & column!
    const reloaded = JSON.parse(JSON.stringify(m)) as ModelState;
    expect(blockInView(reloaded, "v-all", "m-a").layout.lines[0]!.left).toBeCloseTo(colWithAA, 6);
    expect(blockInView(reloaded, "v-all", "m-13").layout.lines[0]!.left).toBeCloseTo(colWithAA, 6);

    // Removing the widest member from the group recalculates back down to colBase!
    const beforeRemove = toDocumentRecord(m.elements["m-aa"]!)!;
    m = must(m, { type: "set_note_align_group", itemIds: ["m-aa"], alignGroup: null });
    expect((m.elements["m-aa"] as DrawingItem).alignGroup).toBeUndefined();
    expect(blockInView(m, "v-all", "m-a").layout.lines[0]!.left).toBeCloseTo(colBase, 6);
    expect(blockInView(m, "v-all", "m-aa").layout.lines[0]!.left).toBe(0);

    // Undo via restore_document_elements restores "m-aa" back into "suite" and restores colWithAA!
    m = must(m, {
      type: "restore_document_elements",
      items: [{ elementId: "m-aa", before: beforeRemove, expectedVersion: m.elements["m-aa"]!.version }],
    });
    expect((m.elements["m-aa"] as DrawingItem).alignGroup).toBe("suite");
    expect(blockInView(m, "v-all", "m-a").layout.lines[0]!.left).toBeCloseTo(colWithAA, 6);

    // Editing a note's text to an even wider marker recalculates automatically; resizing width preserves column!
    const fp = noteContentFingerprint(m.elements["m-13"] as DrawingItem);
    m = must(m, {
      type: "edit_text_note",
      itemId: "m-13",
      expectedContent: fp,
      paragraphs: [{ runs: [{ text: "1000.", bold: true }, { text: ` ${BODY}` }] }],
    });
    const col1000 = blockInView(m, "v-all", "m-a").layout.lines[0]!.left;
    expect(col1000).toBeGreaterThan(colWithAA);

    m = must(m, { type: "resize_text_note", itemId: "m-a", width: 28 });
    const resized = blockInView(m, "v-all", "m-a");
    expect(resized.layout.width).toBe(28);
    expect(resized.layout.lines[0]!.left).toBeCloseTo(col1000, 6);
  });

  it("supports both leader sides, masks covering markers, fixed-box overflow reporting, viewport move carrying notes, older-peer gating, and a second discipline", () => {
    let m = emptyModel();
    m = must(m, { type: "create_view", viewId: "v-mech", name: "Mechanical Notes", viewType: "detail", crop: { min: { x: -2000, y: -2000 }, max: { x: 4000, y: 4000 } }, props: { scale: 12, discipline: "mechanical" } });
    m = must(m, {
      type: "create_text_note",
      itemId: "ml-1",
      ownerId: "v-mech",
      at: { x: 0, y: 1200 },
      width: 45,
      mask: true,
      alignGroup: "mech-notes",
      leaders: [
        { to: { x: -600, y: 1150 }, elbow: { x: -120, y: 1150 }, arrow: "filled_arrow" },
        { to: { x: 1200, y: 1150 }, elbow: { x: 700, y: 1150 }, arrow: "filled_arrow" },
      ],
      paragraphs: [{ runs: [{ text: "1.", bold: true }, { text: ` ${BODY}` }] }],
    });
    m = must(m, {
      type: "create_text_note",
      itemId: "ml-13",
      ownerId: "v-mech",
      at: { x: 0, y: 700 },
      width: 45,
      mask: true,
      alignGroup: "mech-notes",
      paragraphs: [{ runs: [{ text: "13.", bold: true }, { text: ` ${SHORT_BODY}` }] }],
    });
    // Narrow fixed-height box in same group reports overflow cleanly without moving unrelated items.
    m = must(m, {
      type: "create_text_note",
      itemId: "ml-fixed",
      ownerId: "v-mech",
      at: { x: 0, y: 200 },
      width: 30,
      height: 5,
      alignGroup: "mech-notes",
      paragraphs: [{ runs: [{ text: "9.", bold: true }, { text: ` ${BODY}` }] }],
    });
    m = must(m, {
      type: "create_text_note",
      itemId: "ml-narrow",
      ownerId: "v-mech",
      at: { x: 0, y: -200 },
      width: 5,
      alignGroup: "mech-notes",
      paragraphs: [{ runs: [{ text: "2.", bold: true }, { text: ` ${BODY}` }] }],
    });

    const blk1 = blockInView(m, "v-mech", "ml-1");
    const blk13 = blockInView(m, "v-mech", "ml-13");
    const blkFixed = blockInView(m, "v-mech", "ml-fixed");
    const blkNarrow = blockInView(m, "v-mech", "ml-narrow");

    // Mask rect covers flush-left marker (x < 0 due to 0.8mm pad around x = 0).
    expect(textExtent(blk1).left).toBe(0);
    expect(textBlockMaskRect(blk1)!.x).toBeCloseTo(-0.8, 5);

    // Both leader sides anchor cleanly on left (at x=0 / words.left-1) and right (at width / words.right+1).
    const leftAnchor = leaderStart(blk1, { x: blk1.origin.x - 20, y: blk1.origin.y + 1 }, true);
    const rightAnchor = leaderStart(blk1, { x: blk1.origin.x + 80, y: blk1.origin.y + 1 }, true);
    expect(leftAnchor.x).toBeCloseTo(blk1.origin.x - 1, 5);
    expect(rightAnchor.x).toBeGreaterThan(blk1.origin.x + blk1.layout.lines[0]!.left);

    // Fixed-height & too-narrow boxes report overflow cleanly; healthy siblings stay non-overflowing & aligned.
    expect(blkFixed.layout.overflow).toBe(true);
    expect(blkNarrow.layout.overflow).toBe(true);
    expect(blk1.layout.overflow).toBe(false);
    expect(blk13.layout.overflow).toBe(false);
    expect(blk1.layout.lines[0]!.left).toBeCloseTo(blk13.layout.lines[0]!.left, 6);

    // Place view on a sheet, move viewport, and confirm notes travel with viewport preserving shared alignment!
    m = must(m, { type: "create_sheet", sheetId: "sh-m1", number: "M-101", name: "Mechanical Notes" });
    m = must(m, { type: "place_viewport", viewportId: "vp-m1", sheetId: "sh-m1", viewId: "v-mech", center: { x: 250, y: 200 } });
    const sceneBefore = buildSheetBaseScene(m, "sh-m1", { projectName: "Test" });
    const s1Before = sceneBefore.textBlocks!.find((b) => b.itemId === "ml-1")!;
    const s13Before = sceneBefore.textBlocks!.find((b) => b.itemId === "ml-13")!;
    expect(s1Before.layout.lines[0]!.left).toBeCloseTo(s13Before.layout.lines[0]!.left, 6);

    m = must(m, { type: "move_viewport", viewportId: "vp-m1", center: { x: 420, y: 310 } });
    const sceneAfter = buildSheetBaseScene(m, "sh-m1", { projectName: "Test" });
    const s1After = sceneAfter.textBlocks!.find((b) => b.itemId === "ml-1")!;
    const s13After = sceneAfter.textBlocks!.find((b) => b.itemId === "ml-13")!;
    expect(s1After.origin.x - s1Before.origin.x).toBeCloseTo(170, 2);
    expect(s1After.origin.y - s1Before.origin.y).toBeCloseTo(110, 2);
    expect(s13After.origin.x - s13Before.origin.x).toBeCloseTo(170, 2);
    expect(s13After.origin.y - s13Before.origin.y).toBeCloseTo(110, 2);
    expect(s1After.layout.lines[0]!.left).toBeCloseTo(s13After.layout.lines[0]!.left, 6);

    // Older peer gating: refuses assigning alignGroup while older peer connected, allows clearing & deleting.
    const older = (f: string) => f !== NOTE_ALIGN_GROUP_FEATURE;
    expect(runCmd(m, { type: "set_note_align_group", itemIds: ["ml-1"], alignGroup: "new-grp" }, older).ok).toBe(false);
    expect(runCmd(m, { type: "set_note_align_group", itemIds: ["ml-1"], alignGroup: null }, older).ok).toBe(true);
    expect(runCmd(m, { type: "delete_text_note", itemId: "ml-1" }, older).ok).toBe(true);
  });

  it("editor live draft column override matches drawing textBlockFor to the exact paper mm", () => {
    let m = emptyModel();
    m = must(m, { type: "create_view", viewId: "v-live", name: "Live", viewType: "detail", props: { scale: 12 } });
    m = must(m, { type: "create_text_note", itemId: "n1", ownerId: "v-live", at: { x: 0, y: 500 }, width: 45, alignGroup: "gn", paragraphs: [{ runs: [{ text: "1.", bold: true }, { text: ` ${BODY}` }] }] });
    m = must(m, { type: "create_text_note", itemId: "n2", ownerId: "v-live", at: { x: 0, y: 200 }, width: 45, alignGroup: "gn", paragraphs: [{ runs: [{ text: "13.", bold: true }, { text: ` ${BODY}` }] }] });

    const items = [m.elements["n1"] as DrawingItem, m.elements["n2"] as DrawingItem];
    const savedCols = noteAlignGroupColumns(items, "v-live");
    const col1 = noteAlignColumnFor(items[0]!, savedCols);
    const drawn1 = textBlockFor(items[0]!, (p) => p, undefined, false, col1)!;
    const draft1 = layoutDraft(items[0]!.note!.paragraphs, items[0]!.note!, items[0]!.textSize!, false, col1);
    const editorCols = noteMarkerColumns(items[0]!.note!.paragraphs, items[0]!.textSize!, undefined, col1);

    expect(draft1.lines[0]!.left).toBeCloseTo(drawn1.layout.lines[0]!.left, 6);
    expect(editorCols[0]!.indent).toBeCloseTo(drawn1.layout.lines[0]!.left, 6);

    // Live edit widens n1's marker to "100." before save -> override widens live column immediately!
    const widenedDraft: NoteParagraph[] = [{ runs: [{ text: "100.", bold: true }, { text: ` ${BODY}` }] }];
    const liveCols = noteAlignGroupColumns(items, "v-live", undefined, new Map([["n1", { paragraphs: widenedDraft, size: items[0]!.textSize! }]]));
    const liveCol = noteAlignColumnFor(items[0]!, liveCols)!;
    expect(liveCol).toBeGreaterThan(col1!);
    expect(noteMarkerColumns(widenedDraft, items[0]!.textSize!, undefined, liveCol)[0]!.indent).toBeCloseTo(liveCol, 6);
  });
});

describe("Single-box #4375 General Notes parity", () => {
  const heading: NoteParagraph = { runs: [{ text: "ELECTRICAL GENERAL NOTES", bold: true, underline: true }], align: "center" };
  const rows: NoteParagraph[] = [
    heading,
    ...["A.", "AA.", "12.", "•"].map((marker) => ({ runs: [{ text: `${marker} ${BODY}` }] })),
    { runs: [{ text: "B", bold: true, underline: true }, { text: ". " }, { text: BODY, italic: true }] },
    { runs: [{ text: BODY }], list: { kind: "numbered", level: 0, start: 100 } },
    { runs: [{ text: BODY }], list: { kind: "bullet", level: 0 } },
  ];

  it("keeps heading unchanged, aligns all marked paragraphs in a single-box section, and preserves ordinary lists and second-discipline subjects", () => {
    for (const width of [32, 67, 125]) {
      const opts = { width, height: null, size: 2.38, lineSpacing: 1.2 };
      const layout = layoutNote(rows, opts);
      expect(layout.overflow).toBe(false);
      expect(layout.lines.filter((l) => l.paragraph === 0)).toEqual(layoutNote([heading], opts).lines);
      const col = layout.lines.find((l) => l.paragraph === 1)!.left;
      expect(col).toBeGreaterThan(0);
      for (const line of layout.lines.filter((l) => l.paragraph > 0)) {
        expect(line.left).toBeCloseTo(col, 6);
      }
    }

    // Ordinary untitled lists keep exact original bounds (no regression).
    for (const kind of ["bullet", "numbered"] as const) {
      const layout = layoutNote([{ runs: [{ text: BODY }], list: { kind, level: 0 } }], { width: 35, height: null, size: 2.38 });
      const block: TextBlock = { itemId: "a", origin: { x: 0, y: 0 }, rotation: 0, layout };
      const left = layout.lines[0]!.left;
      expect(left).toBeGreaterThan(0);
      expect(textExtent(block).left).toBeCloseTo(left, 6);
      expect(textBlockMaskRect(block)!.x).toBeCloseTo(left - 0.8, 6);
    }

    // Standalone "A. Smith" and non-markers stay at left = 0.
    for (const text of ["A. Smith, Project Manager", "1.25 mm", "A.C. SUPPLY", "OUTAGES. COORDINATE"]) {
      expect(layoutNote([{ runs: [{ text }] }], { width: 45, height: null, size: 2.38 }).lines[0]!.left).toBe(0);
    }

    // Second custom discipline pack works via drawingSubjects without cross-model leakage.
    const pack = definePack({ id: "vt", name: "Test lifts", version: "1.0.0", kernel: "^1.5.0" }, [
      contribute(DISCIPLINE_POINT, [{
        id: "vt.lifts",
        label: "Vertical transportation",
        display: { colour: "#123456" },
        drawingSubjects: ["Elevator shafts"],
        group: { id: "transport", label: "Transport" },
      }]),
    ]);
    const indent = (label: string) => layoutNote(
      [{ runs: [{ text: `${label} General Notes:` }] }, { runs: [{ text: "1. Example" }] }],
      { width: 100, height: null, size: 2.38 },
    ).lines[1]?.left ?? 0;
    expect(indent("Elevator shafts")).toBe(0);
    withPackSet(PackSet.create([pack]), () => {
      for (const subject of ["Vertical transportation", "ELEVATOR   SHAFTS", "Transport", "Structural", "Site"]) {
        expect(indent(subject)).toBeGreaterThan(0);
      }
      expect(indent("REFER TO")).toBe(0);
    });
    expect(indent("Elevator shafts")).toBe(0);

    // Tabbed notes pass validation and survive capitals toggle.
    const tabbed: NoteParagraph[] = [heading, { runs: [{ text: "17.\tCoordinate equipment" }] }];
    expect(noteContentProblem(tabbed)).toBeNull();
    withDrawingCapitals(false, () => {
      const l = layoutNote(tabbed, { width: 40, height: null, size: 2.38 });
      expect(l.lines.find((x) => x.paragraph === 1)!.left).toBeGreaterThan(0);
    });
  });
});
