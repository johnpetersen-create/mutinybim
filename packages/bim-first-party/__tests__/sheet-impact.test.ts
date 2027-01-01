/** @jest-environment node */
import { createShowcaseDemoModel } from "../src/seed/showcase";
import {
  asRevision,
  buildSheetBaseScene,
  buildSheetDiffScenes,
  buildSheetSceneFor,
  compareModels,
  diffSheetScenes,
  executeCommand,
  findImpactedSheets,
  noteContentFingerprint,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";

describe("findImpactedSheets & diffSheetScenes — universal E2E coverage", () => {
  const base = createShowcaseDemoModel("impact-test");

  it("identifies the exact data-center sheets impacted by CRAH-1 / CRAH-1S edits without civil/roof false positives", () => {
    const edits: readonly Command[] = [
      { type: "set_parameters", id: "dc-crah-1", scope: "instance", values: { serves: "Data Hall 01 (2N study)" } } as Command,
      {
        type: "place_part",
        partId: "dc-crah-2n-opt",
        typeId: "showcase:dc-crah-unit@1",
        levelId: "L1",
        discipline: "mechanical",
        position: { x: Math.round(146 * 304.8), y: Math.round(69 * 304.8) },
        offsetMm: 0,
        rotationDeg: 0,
        mark: "CRAH-1S",
        values: { serves: "Data Hall 01 (2N redundant study)", chw_loop: "Secondary CHW" },
      } as Command,
    ];
    const after = withUpgradePolicy(() => true, () => {
      let cur = base;
      for (const cmd of edits) {
        const res = executeCommand(cur, cmd);
        if (!res.ok) throw new Error(res.error.message);
        cur = res.model;
      }
      return cur;
    });

    const impacted = findImpactedSheets(base, after);
    const numbers = impacted.map((s) => s.number);
    expect(numbers).toContain("M-152");
    expect(numbers).toContain("A-151");
    expect(numbers).not.toContain("C-100");
    expect(numbers).not.toContain("S-151");

    const m152 = impacted.find((s) => s.number === "M-152");
    expect(m152).toBeDefined();
    expect(m152?.highlights.length).toBeGreaterThanOrEqual(2);
    expect(m152?.highlights.map((h) => h.status)).toEqual(expect.arrayContaining(["modified", "added"]));

    // Reusable kernel diffSheetScenes primitive confirms M-152 changed and C-100 did not
    expect(diffSheetScenes(base, after, m152!.sheetId).changed).toBe(true);
    const c100 = Object.values(base.elements).find((e) => e.kind === "sheet" && e.number === "C-100");
    if (c100) expect(diffSheetScenes(base, after, c100.id).changed).toBe(false);
  });

  it("detects schedule changes (v1, v2, and form schedules) via drawScheduleView", () => {
    const rtu = base.elements["rtu-1"] as unknown as Record<string, unknown>;
    const after = {
      ...base,
      elements: {
        ...base.elements,
        "rtu-1": { ...rtu, mark: "RTU-1A" } as never,
      },
    };
    const impacted = findImpactedSheets(base, after);
    const m101 = impacted.find((s) => s.number === "M-101");
    const p103 = impacted.find((s) => s.number === "P-103");
    expect(m101?.reasons.some((r) => /Rooftop Unit Schedule/i.test(r))).toBe(true);
    expect(p103?.reasons.some((r) => /Gas Equipment Schedule/i.test(r))).toBe(true);
  });

  it("detects sheet text note edits with exact note highlight boxes", () => {
    const note = base.elements["note-g706-action-review"] as unknown as Record<string, unknown>;
    const after = {
      ...base,
      elements: {
        ...base.elements,
        "note-g706-action-review": {
          ...note,
          note: { ...(note.note as Record<string, unknown>), paragraphs: [{ runs: [{ text: "REVISED SPEC NOTE" }] }] },
        } as never,
      },
    };
    const impacted = findImpactedSheets(base, after);
    expect(impacted.map((s) => s.number)).toEqual(["G-706"]);
    expect(impacted[0]?.reasons).toEqual(["Sheet note modified"]);
    expect(impacted[0]?.highlights.length).toBeGreaterThanOrEqual(1);
    // FP-606 prints the receipt of the whole snapshot. It moves with any edit,
    // stays current on paper, and is the only thing on that sheet that does.
    const printed = (model: typeof base) => buildSheetSceneFor(model, "sheet-fp606", { projectName: "Test" })
      .primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
    const beforeText = printed(base);
    const afterText = printed(after);
    expect(afterText).toHaveLength(beforeText.length);
    const changed = afterText.filter((text, i) => text !== beforeText[i]);
    expect(changed.length).toBeGreaterThan(0);
    for (const text of changed) expect(text).toMatch(/sha(384|512):/i);
  });

  it("a hydraulic sheet changes with its sprinklers, not with the receipt of an edit elsewhere", () => {
    const edited = (id: string, change: (el: BimElement) => object) => {
      const el = base.elements[id];
      if (!el) throw new Error(`Missing ${id}`);
      return { ...base, revision: asRevision(base.revision + 1), elements: { ...base.elements, [id]: { ...el, ...change(el) } } } as ModelState;
    };
    const words = (model: ModelState) => buildSheetBaseScene(model, "sheet-fp606", { projectName: "Test" }).primitives.map((p) => (p.kind === "text" ? p.text : ""));

    const elsewhere = edited("rtu-1", () => ({ mark: "RTU-1A" }));
    expect(words(elsewhere)).not.toEqual(words(base)); // the printed receipt still moves
    expect(diffSheetScenes(base, elsewhere, "sheet-fp606").changed).toBe(false);
    expect(findImpactedSheets(base, elsewhere).map((s) => s.number)).not.toContain("FP-606");
    // The comparison's panes each show their own receipt, not the other one's.
    const shown = (scene: { primitives: readonly { kind: string }[] } | null) => (scene?.primitives ?? []).flatMap((p) => ("text" in p && /sha512:/i.test(String(p.text)) ? [p.text] : []));
    const panes = buildSheetDiffScenes(base, elsewhere, "sheet-fp606");
    expect(shown(panes.rawAfterScene)).not.toEqual(shown(panes.rawBeforeScene));
    expect(shown(panes.beforeHighlightScene)).toEqual(shown(panes.rawBeforeScene));
    expect(shown(panes.afterHighlightScene)).toEqual(shown(panes.rawAfterScene));
    expect(shown(panes.overlayScene)).toEqual(shown(panes.rawAfterScene));

    const sprinkler = edited("t606-valve", () => ({ coefficientOverride: { c: 4, by: "Synthetic", at: "2026-01-01T00:00:00Z", role: "body" } }));
    expect(diffSheetScenes(base, sprinkler, "sheet-fp606").changed).toBe(true);
    expect(findImpactedSheets(base, sprinkler).map((s) => s.number)).toContain("FP-606");
  });

  it("the pressure cases on FP-615 change with a hydraulic result, not with a note elsewhere", () => {
    const edited = (command: unknown) => {
      const res = executeCommand(base, command as Command);
      if (!res.ok) throw new Error(res.error.message);
      return res.model;
    };
    const receipt = (model: ModelState) => buildSheetBaseScene(model, "sheet-fp615", { projectName: "Test" }).primitives
      .flatMap((p) => (p.kind === "text" && /sha512:/i.test(p.text) ? [p.text] : []));
    const note = base.elements["note-g706-action-review"];
    if (note?.kind !== "drawing_item") throw new Error("Missing note");

    const elsewhere = edited({ type: "edit_text_note", itemId: note.id, expectedContent: noteContentFingerprint(note), paragraphs: [{ runs: [{ text: "REVISED SPEC NOTE" }] }] });
    expect(receipt(base)).toHaveLength(1);
    expect(receipt(elsewhere)).not.toEqual(receipt(base)); // the printed receipt still moves
    expect(diffSheetScenes(base, elsewhere, "sheet-fp615").changed).toBe(false);
    expect(findImpactedSheets(base, elsewhere).map((s) => s.number)).toEqual(["G-706"]);

    const hydraulic = edited({ type: "set_fitting_coefficient", fittingId: "t606-valve", role: "body", c: 4, by: "Synthetic", at: "2026-01-01T00:00:00Z" });
    expect(diffSheetScenes(base, hydraulic, "sheet-fp615").changed).toBe(true);
    expect(findImpactedSheets(base, hydraulic).map((s) => s.number)).toContain("FP-615");
  });

  it("detects detail view item edits on detail sheets", () => {
    const detailItem = Object.values(base.elements).find(
      (e) => e.kind === "drawing_item" && (e as { ownerId?: string }).ownerId === "view-detail-wh-assembly",
    ) as unknown as Record<string, unknown>;
    expect(detailItem).toBeDefined();
    const after = {
      ...base,
      elements: {
        ...base.elements,
        [detailItem.id as string]: { ...detailItem, text: "UPDATED DETAIL CALLOUT" } as never,
      },
    };
    const impacted = findImpactedSheets(base, after);
    expect(impacted.map((s) => s.number)).toContain("P-501");
    expect(impacted.find((s) => s.number === "P-501")?.highlights.length).toBeGreaterThanOrEqual(1);
  });

  it("propagates governance/spec determination edits to sheets showing the referenced element", () => {
    const det = base.elements["det-rpz-selection"] as unknown as Record<string, unknown>;
    const inner = det.determination as Record<string, unknown>;
    const after = {
      ...base,
      elements: {
        ...base.elements,
        "det-rpz-selection": {
          ...det,
          determination: { ...inner, value: "ASSE 1013 RPZ (Revised Spec)" },
        } as never,
      },
    };
    const impacted = findImpactedSheets(base, after);
    expect(impacted.map((s) => s.number)).toContain("P-101");
  });

  it("detects connection and settings changes in compareModels", () => {
    const withSettings = {
      ...base,
      settings: { ...base.settings, unitSystem: base.settings.unitSystem === "metric" ? ("imperial" as const) : ("metric" as const) },
    };
    expect(compareModels(base, withSettings).settingsChanged).toBe(true);

    const withConn = {
      ...base,
      connections: [...base.connections, { from: { elementId: "dc-crah-1", port: "a" }, to: { elementId: "rtu-1", port: "b" } } as never],
    };
    const connDiff = compareModels(base, withConn);
    expect(connDiff.connectionsChanged).toBe(true);
    expect(connDiff.connectionEndpointIds).toEqual(["dc-crah-1", "rtu-1"]);
  });

  test("kernel buildSheetDiffScenes diffs single-word spec note edits at token granularity with exact textBlockFor bounds", () => {
    const base = createShowcaseDemoModel();
    const targetSheet = Object.values(base.elements).find((el) => el.kind === "sheet" && el.number === "G-706");
    if (!targetSheet || targetSheet.kind !== "sheet") throw new Error("missing sheet G-706");

    // Create a brand-new arbitrary synthetic note (independent of Showcase seed IDs) and edit a single word.
    const addedRes = executeCommand(base, {
      type: "create_text_note",
      itemId: "synth-spec-note",
      ownerId: targetSheet.id,
      at: { x: 25, y: 180 },
      width: 240,
      textSize: 3.0,
      paragraphs: [{ runs: [{ text: "All chilled water piping shall be Schedule 40 carbon steel." }] }],
    });
    expect(addedRes.ok).toBe(true);
    if (!addedRes.ok) return;
    const beforeModel = addedRes.model;
    const createdItem = beforeModel.elements["synth-spec-note"];
    expect(createdItem?.kind).toBe("drawing_item");
    if (!createdItem || createdItem.kind !== "drawing_item") return;

    const editedRes = executeCommand(beforeModel, {
      type: "edit_text_note",
      itemId: "synth-spec-note",
      expectedContent: noteContentFingerprint(createdItem),
      paragraphs: [{ runs: [{ text: "All chilled water piping shall be Schedule 80 carbon steel." }] }],
    });
    expect(editedRes.ok).toBe(true);
    if (!editedRes.ok) return;
    const afterModel = editedRes.model;

    const scenes = buildSheetDiffScenes(beforeModel, afterModel, targetSheet.id);
    expect(scenes.changed).toBe(true);

    const beforeBlock = scenes.beforeHighlightScene?.textBlocks?.find((b) => b.itemId === "synth-spec-note");
    const afterBlock = scenes.afterHighlightScene?.textBlocks?.find((b) => b.itemId === "synth-spec-note");
    const overlayBlock = scenes.overlayScene?.textBlocks?.find((b) => b.itemId === "synth-spec-note");
    expect(beforeBlock).toBeDefined();
    expect(afterBlock).toBeDefined();
    expect(overlayBlock).toBeDefined();

    // Only the changed token ("40" -> "80") gets crimson/emerald; unchanged words stay halftone gray (#9ca3af)!
    const beforePieces = beforeBlock!.layout.lines.flatMap((l) => l.pieces);
    const afterPieces = afterBlock!.layout.lines.flatMap((l) => l.pieces);
    expect(beforePieces.filter((p) => p.color === "#dc2626").map((p) => p.text.trim())).toEqual(["40"]);
    expect(afterPieces.filter((p) => p.color === "#15803d").map((p) => p.text.trim())).toEqual(["80"]);
    expect(afterPieces.some((p) => p.color === "#9ca3af" && p.text.includes("All chilled water piping"))).toBe(true);

    // Overlay ("Both") mode shows inline redline: crimson struck-through "40" directly before emerald "80" with zero overlap!
    const overlayPieces = overlayBlock!.layout.lines.flatMap((l) => l.pieces);
    const overlayStrikes = overlayBlock!.layout.lines.flatMap((l) => l.underlines);
    const delPiece = overlayPieces.find((p) => p.color === "#dc2626" && p.text.trim() === "40");
    const addPiece = overlayPieces.find((p) => p.color === "#15803d" && p.text.trim() === "80");
    expect(delPiece).toBeDefined();
    expect(addPiece).toBeDefined();
    expect(addPiece!.x).toBeGreaterThan(delPiece!.x + delPiece!.width);
    expect(overlayStrikes.some((s) => s.color === "#dc2626")).toBe(true);

    // Highlight box matches the full note layout width (240mm), never truncated to an 80mm stub!
    const impacted = findImpactedSheets(beforeModel, afterModel, compareModels(beforeModel, afterModel));
    const g706 = impacted.find((s) => s.sheetId === targetSheet.id);
    const hi = g706?.highlights.find((h) => h.elementId === "synth-spec-note");
    expect(hi).toBeDefined();
    expect((hi!.max.x - hi!.min.x)).toBeGreaterThan(200);
  });

  test("buildSheetDiffScenes stacks crimson strikethrough above emerald text for modified schedule/tag/label text primitives without collision", () => {
    const beforeModel = createShowcaseDemoModel("showcase-text-prim-diff");
    const res = executeCommand(beforeModel, {
      type: "set_parameters",
      id: "ef-1",
      scope: "type",
      values: { exhaust_cfm: 425, mca: 2.8 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const afterModel = res.model;

    const m101 = Object.values(afterModel.elements).find((e) => e.kind === "sheet" && e.number === "M-101");
    expect(m101).toBeDefined();
    const scenes = buildSheetDiffScenes(beforeModel, afterModel, m101!.id);
    const prims = scenes.overlayScene?.primitives ?? [];
    const oldCfm = prims.find((p) => p.kind === "text" && p.color === "#dc2626" && p.text.includes("300"));
    const newCfm = prims.find((p) => p.kind === "text" && p.color === "#15803d" && p.text.includes("425"));
    expect(oldCfm).toBeDefined();
    expect(newCfm).toBeDefined();
    if (oldCfm?.kind === "text" && newCfm?.kind === "text") {
      expect(newCfm.at.y).toBeGreaterThan(oldCfm.at.y + 1.0);
    }
    const strikeLines = prims.filter((p) => p.kind === "line" && p.color === "#dc2626");
    expect(strikeLines.length).toBeGreaterThan(0);
  });
});
