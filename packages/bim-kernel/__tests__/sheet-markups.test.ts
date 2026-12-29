/**
 * @jest-environment node
 */
import {
  DEFAULT_MARKER_COLOR,
  DEFAULT_MARKER_WIDTH_MM,
  DEFAULT_SETTINGS,
  SHEET_MARKUPS_FEATURE,
  buildSheetSceneFor,
  commandRequestSchema,
  commandSchema,
  documentIndex,
  executeCommand,
  gatedRecordFeatures,
  hitTestMarkup,
  layoutMarkupLabels,
  MARKUP_LABEL_COLOR,
  MARKUP_LABEL_FRAME_MM,
  markupBounds,
  markupLabel,
  markupToPrimitives,
  markupViewportContext,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type MarkupLabel,
  type ModelState,
  type Revision,
} from "../src/index";
import { sharePartitionIndex } from "../src/partition";
import { draftElements, freezeElements } from "../src/store";
import { textWidth } from "../src/annotation/text-layout";

function run(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () =>
    executeCommand(model, cmd, { actorId: "reviewer", at: "2026-11-25T12:00:00.000Z" }),
  );
  if (!r.ok) throw new Error(`${cmd.type} failed: ${r.error.message}`);
  return r.model;
}

function modelWithSheet(): ModelState {
  let m: ModelState = { modelId: "markup-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "create_view", viewId: "view-plan", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m = run(m, { type: "create_sheet", sheetId: "sheet-m101", number: "M-101", name: "MECHANICAL PLAN" });
  m = run(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "sheet-m101", viewId: "view-plan", center: { x: 300, y: 250 } });
  return m;
}

describe("sheet review markups", () => {
  it("validates the raw command, batch and envelope before a filter can be lost", () => {
    const base = { type: "clear_sheet_markups", sheetId: "sheet-m101" } as const;
    const request = { idempotencyKey: "review-clear", baseRevision: 0, actor: { kind: "agent", id: "agent:review", name: "Tester" }, cites: ["test"], clientSessionId: "reviewer" };
    const getter = jest.fn(() => ["resolved"]);
    for (const wrong of [
      { ...base, status: "open" }, { ...base, statuses: ["unsupported"] }, { ...base, statuses: [] },
      { ...base, statuses: null }, { ...base, statuses: undefined },
      Object.defineProperty({ ...base }, "status", { value: "resolved" }),
      Object.defineProperty({ ...base }, "statuses", { get: getter, enumerable: true }),
    ]) {
      expect(commandSchema.safeParse(wrong).success).toBe(false);
      expect(commandSchema.safeParse({ type: "batch_edits", commands: [wrong] }).success).toBe(false);
      expect(commandRequestSchema.safeParse({ ...request, command: wrong }).success).toBe(false);
    }
    expect(getter).not.toHaveBeenCalled();
    for (const command of [base, { ...base, statuses: ["open", "addressed"] }]) {
      expect(commandRequestSchema.parse({ ...request, command })).toEqual({ ...request, command });
    }
  });

  it("refuses malformed filters supplied to the typed execution API", () => {
    const model = run(modelWithSheet(), {
      type: "add_sheet_markup", itemId: "keep", sheetId: "sheet-m101", points: [{ x: 80, y: 20 }], markup: { status: "open" },
    });
    const base = { type: "clear_sheet_markups", sheetId: "sheet-m101" } as const;
    const both = run(model, {
      type: "add_sheet_markup", itemId: "done", sheetId: "sheet-m101", points: [{ x: 90, y: 20 }], markup: { status: "resolved" },
    });
    const getter = jest.fn(() => ["resolved"]);
    for (const invalid of [
      { ...base, status: "resolved" }, { ...base, statuses: undefined },
      Object.defineProperty({ ...base }, "status", { value: "resolved" }),
      Object.defineProperty({ ...base }, "statuses", { get: getter, enumerable: true }),
      { ...base, [Symbol("statuses")]: ["resolved"] },
    ]) {
      const result = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(both, invalid));
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_value" } });
      expect(both.elements.keep).toMatchObject({ markup: { status: "open" } });
      expect(both.elements.done).toMatchObject({ markup: { status: "resolved" } });
      for (const id of ["keep", "done"]) expect(both.elements[id]).not.toHaveProperty("deleted", true);
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it("indexes a redone stroke once after undo removes its record", () => {
    const drawn = run(modelWithSheet(), {
      type: "add_sheet_markup", itemId: "stroke", sheetId: "sheet-m101",
      points: [{ x: 10, y: 10 }, { x: 90, y: 20 }],
      markup: { tool: "marker", color: "#dc2626", widthMm: 1.8, status: "open" },
    });
    const ids = (m: ModelState) => (documentIndex(m).markupsBySheet.get("sheet-m101") ?? []).map(item => item.id);
    expect(ids(drawn)).toEqual(["stroke"]);
    const undo = draftElements(drawn.elements);
    delete undo.stroke;
    const removed = { ...drawn, elements: freezeElements(undo) };
    sharePartitionIndex(drawn.elements, removed.elements, ["stroke"]);
    expect(ids(removed)).toEqual([]);
    const redo = draftElements(removed.elements);
    redo.stroke = drawn.elements.stroke!;
    const restored = { ...removed, elements: freezeElements(redo) };
    sharePartitionIndex(removed.elements, restored.elements, ["stroke"]);
    expect(ids(restored)).toEqual(["stroke"]);
  });

  it("wraps wide PNG glyphs inside the mask and keeps edge labels off their own ink", () => {
    const paper = { x: 210, y: 297 };
    let m = modelWithSheet();
    for (const [id, note, xy] of [
      ["callout", "WWW WW WWW WW WWW WW WWW WW WWW WW WWW WW WWW", [[207, 45], [191, 45], [161, 72]]],
      ["corner", "Review at the corner", [[207, 3], [191, 3], [161, 23]]],
      ["cloud", "Route B around vent", [[180, 165], [205, 165], [205, 189], [180, 189]]],
    ] as const) {
      m = run(m, {
        type: "add_sheet_markup", itemId: id, sheetId: "sheet-m101", points: xy.map(([x, y]) => ({ x, y })),
        markup: { tool: "marker", color: "#dc2626", widthMm: 1.8, status: id === "callout" ? "addressed" : "open", note, markupKind: id === "corner" ? "callout" : id },
      });
      const item = m.elements[id];
      if (item?.kind !== "drawing_item") throw new Error(id);
      const label = markupLabel(item, paper)!;
      const bounds = markupBounds(item)!;
      expect(label.lines.join(" ")).toBe(note);
      for (const line of label.lines) {
        expect(textWidth("regular", line, label.fontSize) + 2 * label.pad).toBeLessThanOrEqual(label.width);
      }
      const right = label.at.x + label.width;
      const bottom = label.at.y + label.height;
      if (id === "callout") expect(right).toBeCloseTo(paper.x - 2);
      expect(right).toBeLessThanOrEqual(paper.x - 2);
      expect(bottom).toBeLessThanOrEqual(paper.y - 2);
      expect(right <= bounds.min.x || bottom <= bounds.min.y || label.at.x >= bounds.max.x || label.at.y >= bounds.max.y).toBe(true);
    }
  });

  it("stores felt-tip and highlighter strokes in markupsBySheet separately from CAD itemsByOwner", () => {
    let m = modelWithSheet();
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-1",
      sheetId: "sheet-m101",
      points: [{ x: 100, y: 120 }, { x: 180, y: 120 }, { x: 180, y: 170 }],
      markup: { tool: "marker", color: "#dc2626", widthMm: 2.4, note: "Move duct north" },
    });
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-2",
      sheetId: "sheet-m101",
      points: [{ x: 200, y: 200 }, { x: 260, y: 200 }],
      markup: { tool: "highlighter", color: "#eab308", widthMm: 9.0 },
    });

    const idx = documentIndex(m);
    const sheetMarkups = idx.markupsBySheet.get("sheet-m101") ?? [];
    expect(sheetMarkups.map((i) => i.id)).toEqual(["mk-1", "mk-2"]);
    // CAD drawing items on the sheet must not include review markups.
    expect(idx.itemsByOwner.get("sheet-m101") ?? []).toHaveLength(0);

    const bounds = markupBounds(sheetMarkups[0]!);
    expect(bounds).not.toBeNull();
    expect(bounds!.min.x).toBeLessThan(100);
    expect(bounds!.min.y).toBeLessThan(120);
    expect(bounds!.max.x).toBeGreaterThan(180);
    expect(bounds!.max.y).toBeGreaterThan(170);
  });

  it("supports redline -> yellow-line addressed -> resolved lifecycle and selective clearing", () => {
    let m = modelWithSheet();
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-open",
      sheetId: "sheet-m101",
      points: [{ x: 50, y: 50 }, { x: 90, y: 80 }],
    });
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-addr",
      sheetId: "sheet-m101",
      points: [{ x: 120, y: 50 }, { x: 160, y: 80 }],
    });
    m = run(m, {
      type: "update_sheet_markup",
      itemId: "mk-addr",
      status: "addressed",
      addressedNote: "Re-routed branch duct cleanly around beam.",
    });

    const addrItem = documentIndex(m).markupsBySheet.get("sheet-m101")?.find((i) => i.id === "mk-addr");
    expect(addrItem?.markup?.status).toBe("addressed");
    expect(addrItem?.markup?.addressedNote).toBe("Re-routed branch duct cleanly around beam.");
    expect(addrItem?.markup?.color).toBe(DEFAULT_MARKER_COLOR);
    expect(addrItem?.markup?.widthMm).toBe(DEFAULT_MARKER_WIDTH_MM);

    // Clear only addressed markups — open redline stays untouched.
    m = run(m, { type: "clear_sheet_markups", sheetId: "sheet-m101", statuses: ["addressed"] });
    const remaining = documentIndex(m).markupsBySheet.get("sheet-m101") ?? [];
    expect(remaining.map((i) => i.id)).toEqual(["mk-open"]);
  });

  it.each([
    { x: 200, y: 100, width: 210, side: "left" },
    { x: 10, y: 100, width: 210, side: "right" },
    // Too narrow for the note beside a pin in the middle.
    { x: 100, y: 10, width: 200, side: "below" },
    { x: 100, y: 287, width: 200, side: "above" },
  ])("keeps a wrapped comment $side of its pin and inside the sheet (#830)", ({ x, y, width, side }) => {
    const paper = { x: width, y: 297 };
    const model = run(modelWithSheet(), {
      type: "add_sheet_markup",
      itemId: "mk-pin",
      sheetId: "sheet-m101",
      points: [{ x, y: y - 4 }, { x: x + 4, y }, { x, y: y + 4 }, { x: x - 4, y }, { x, y: y - 4 }],
      markup: { markupKind: "comment", tool: "marker", color: "#2563eb", widthMm: 1.6, status: "open", note: "Verify the existing demand for both services before releasing the main panel" },
    });
    const pin = model.elements["mk-pin"];
    if (pin?.kind !== "drawing_item") throw new Error("Missing comment pin");
    const ink = markupBounds(pin);
    const label = markupLabel(pin, paper);
    if (!ink || !label) throw new Error("Missing comment ink or label");
    expect(label.lines.length).toBeGreaterThan(1);
    const right = label.at.x + label.width;
    const bottom = label.at.y + label.height;
    expect(label.at.x).toBeGreaterThanOrEqual(2);
    expect(label.at.y).toBeGreaterThanOrEqual(2);
    expect(right).toBeLessThanOrEqual(paper.x - 2);
    expect(bottom).toBeLessThanOrEqual(paper.y - 2);
    if (side === "left") expect(right).toBeLessThan(ink.min.x);
    if (side === "right") expect(label.at.x).toBeGreaterThan(ink.max.x);
    if (side === "above") expect(bottom).toBeLessThan(ink.min.y);
    if (side === "below") expect(label.at.y).toBeGreaterThan(ink.max.y);
  });

  it("hides markups on permit sheets by default and renders vivid full-colour markups over monochrome sheets when enabled", () => {
    let m = modelWithSheet();
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-red",
      sheetId: "sheet-m101",
      points: [{ x: 120, y: 120 }, { x: 220, y: 160 }],
      markup: { markupKind: "callout", note: "Review A & B <test>", tool: "marker", color: "#dc2626", widthMm: 2.4, status: "open" },
    });
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-yellow",
      sheetId: "sheet-m101",
      points: [{ x: 120, y: 190 }, { x: 220, y: 210 }],
      markup: { tool: "marker", color: "#dc2626", widthMm: 2.4, status: "addressed", note: "Cloud note", markupKind: "cloud" },
    });
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-done",
      sheetId: "sheet-m101",
      points: [{ x: 120, y: 240 }, { x: 220, y: 250 }],
      markup: { tool: "marker", color: "#9333ea", widthMm: 2.4, status: "resolved", note: "Done note", markupKind: "comment" },
    });

    // Default permit scene omits all review markups.
    const permitScene = buildSheetSceneFor(m, "sheet-m101", { projectName: "Test" });
    expect(permitScene.primitives.some((p) => p.kind === "stroke")).toBe(false);

    // Review scene includes open + addressed (with yellow-line underlay), omits resolved by default.
    const reviewScene = buildSheetSceneFor(m, "sheet-m101", { projectName: "Test", includeMarkups: true });
    const strokes = reviewScene.primitives.filter((p) => p.kind === "stroke");
    // 1 open redline + 2 strokes for addressed (yellow highlight underlay + redline on top)
    expect(strokes).toHaveLength(3);
    expect(strokes.some((s) => s.color === "#facc15")).toBe(true);
    expect(strokes.some((s) => s.color === "#9333ea")).toBe(false);

    // Monochrome sheet SVG keeps review markup ink vivid colour.
    const monoSvg = sceneToSvg(reviewScene, { monochrome: true });
    expect(monoSvg).toContain("#dc2626");
    expect(monoSvg).toContain("#facc15");
    expect(sceneToSvg(permitScene)).not.toContain("REVIEW A");
    expect(monoSvg).toContain("REVIEW A &amp; B &lt;TEST&gt;");
    expect(monoSvg.match(/CLOUD NOTE/g)).toHaveLength(1);
    expect(monoSvg).not.toContain("DONE NOTE");

    // Opting into resolved markups shows the purple stroke too.
    const allScene = buildSheetSceneFor(m, "sheet-m101", { projectName: "Test", includeMarkups: true, includeResolvedMarkups: true });
    expect(sceneToSvg(allScene)).toContain("DONE NOTE");
    expect(allScene.primitives.some((p) => p.kind === "stroke" && p.color === "#9333ea")).toBe(true);
  });

  it("refuses markups via add_drawing_item and enforces the rolling peer feature gate", () => {
    const m = modelWithSheet();
    const bad = executeCommand(m, {
      type: "add_drawing_item",
      itemId: "bad-1",
      ownerId: "sheet-m101",
      shape: "markup",
      points: [{ x: 10, y: 10 }, { x: 20, y: 20 }],
    });
    expect(bad.ok).toBe(false);

    const gated = withUpgradePolicy(() => false, () =>
      executeCommand(m, {
        type: "add_sheet_markup",
        itemId: "mk-gated",
        sheetId: "sheet-m101",
        points: [{ x: 10, y: 10 }, { x: 20, y: 20 }],
      }),
    );
    expect(gated.ok).toBe(false);
    expect(SHEET_MARKUPS_FEATURE).toBe("documents:sheet_markups");
    expect(gatedRecordFeatures()).toContain(SHEET_MARKUPS_FEATURE);
  });

  it.each([
    { widthMm: 1.6, radius: 3.25 },
    { widthMm: 2.4, radius: 3.36 },
    { widthMm: 30, radius: 18 },
  ])("bounds a $widthMm mm addressed mark by its painted highlight at a viewport edge", ({ widthMm, radius }) => {
    const m = modelWithSheet();
    const viewport = m.elements["vp-1"];
    if (viewport?.kind !== "viewport") throw new Error("Missing test viewport");
    const edge = viewport.center.x + viewport.size.x / 2;
    const drawn = run(m, {
      type: "add_sheet_markup", itemId: "pin", sheetId: "sheet-m101",
      points: [{ x: edge + radius - 0.1, y: viewport.center.y }],
      markup: { tool: "marker", color: "#dc2626", widthMm, status: "addressed", markupKind: "comment" },
    });
    const pin = documentIndex(drawn).markupsBySheet.get("sheet-m101")![0]!;
    const { x, y } = pin.points[0]!;
    expect(markupToPrimitives(pin)[0]).toMatchObject({ kind: "stroke", widthMm: radius * 2 });
    expect(markupBounds(pin)).toEqual({ min: { x: x - radius, y: y - radius }, max: { x: x + radius, y: y + radius } });
    expect(markupViewportContext(drawn, "sheet-m101", pin)).toHaveLength(1);
    const outside = { ...pin, points: [{ x: edge + radius + 0.1, y }] };
    expect(markupViewportContext(drawn, "sheet-m101", outside)).toHaveLength(0);
  });

  // A 100 x 100 mm window on paper, from (250, 200) to (350, 300).
  function squarePlan() {
    return run(modelWithSheet(), { type: "set_view_crop", viewId: "view-plan", keepViewportCenter: true,
      crop: { min: { x: 0, y: 0 }, max: { x: 4800, y: 4800 } } });
  }

  it("tests ink at the corner, including a crossing with both ends outside and a round cap", () => {
    const m = squarePlan();
    const hits = (...points: { x: number; y: number }[]) => markupViewportContext(m, "sheet-m101", { points });
    expect(hits({ x: 220, y: 210 }, { x: 260, y: 170 })).toEqual([]);
    expect(hits({ x: 249.1, y: 199.1 })).toEqual([]);
    expect(hits({ x: 249.5, y: 199.5 })).toHaveLength(1);
    expect(hits({ x: 240, y: 250 }, { x: 360, y: 250 })[0]?.modelPointsMm)
      .toEqual([{ x: -480, y: 2400 }, { x: 5280, y: 2400 }]);
  });

  it("distinguishes a rounded bend from a sharp corner and counts the closing edge", () => {
    const m = squarePlan();
    const points = [{ x: 200, y: 205 }, { x: 255, y: 205 }, { x: 255, y: 140 }];
    expect(markupViewportContext(m, "sheet-m101", { points })).toEqual([]);
    const markup = { tool: "marker", status: "open", color: "#dc2626", widthMm: 1.6, smartShape: "rect" } as const;
    expect(markupViewportContext(m, "sheet-m101", { points, markup })).toHaveLength(1);
    const around = [{ x: 240, y: 250 }, { x: 240, y: 180 }, { x: 360, y: 180 }, { x: 360, y: 250 }];
    expect(markupViewportContext(m, "sheet-m101", { points: around, markup: { ...markup, smartShape: "line" } })).toEqual([]);
    expect(markupViewportContext(m, "sheet-m101", { points: around, markup })).toHaveLength(1);
  });

  it("excludes the empty corners around a true-north plan", () => {
    const turned = run(run(squarePlan(), { type: "set_true_north", angleDeg: 45 }),
      { type: "set_view_properties", viewId: "view-plan", props: { orientation: "true_north" } });
    expect(markupViewportContext(turned, "sheet-m101", { points: [{ x: 255, y: 205 }] })).toEqual([]);
    expect(markupViewportContext(turned, "sheet-m101", { points: [{ x: 300, y: 250 }] })[0]?.modelPointsMm)
      .toEqual([{ x: 2400, y: 2400 }]);
  });

  it("excludes a notch in a polygon crop and includes its edge", () => {
    const m = run(squarePlan(), { type: "set_view_crop", viewId: "view-plan", cropPolygon: [
      { x: 0, y: 0 }, { x: 4800, y: 0 }, { x: 4800, y: 2400 },
      { x: 2400, y: 2400 }, { x: 2400, y: 4800 }, { x: 0, y: 4800 },
    ] });
    expect(markupViewportContext(m, "sheet-m101", { points: [{ x: 325, y: 225 }] })).toEqual([]);
    expect(markupViewportContext(m, "sheet-m101", { points: [{ x: 325, y: 249.5 }] })).toHaveLength(1);
  });

  it("maps sheet paper markups to overlapping viewport model coordinates", () => {
    let m = modelWithSheet();
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-vp",
      sheetId: "sheet-m101",
      points: [{ x: 295, y: 245 }, { x: 305, y: 255 }],
    });
    const item = documentIndex(m).markupsBySheet.get("sheet-m101")![0]!;
    const ctx = markupViewportContext(m, "sheet-m101", item);
    expect(ctx.length).toBeGreaterThanOrEqual(1);
    expect(ctx[0]!.viewId).toBe("view-plan");
    expect(ctx[0]!.scale).toBe(48);
  });

  it("cascades sheet markups on delete_sheet and delete_elements (cascade), and paints markup ink after text blocks", () => {
    let m = modelWithSheet();
    m = run(m, {
      type: "create_text_note",
      itemId: "note-1",
      ownerId: "sheet-m101",
      at: { x: 100, y: 100 },
      width: 60,
      textSize: 3,
      paragraphs: [{ runs: [{ text: "GENERAL NOTE" }] }],
    });
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "mk-over-note",
      sheetId: "sheet-m101",
      points: [{ x: 95, y: 95 }, { x: 135, y: 110 }],
      markup: { color: "#dc2626", widthMm: 2.4, tool: "marker", status: "open" },
    });
    const scene = buildSheetSceneFor(m, "sheet-m101", { projectName: "Test", includeMarkups: true });
    expect(scene.textBlocks?.length).toBeGreaterThan(0);
    const svg = sceneToSvg(scene);
    const noteIdx = svg.indexOf('data-note-id="note-1"');
    const markupIdx = svg.indexOf('data-markup-id="mk-over-note"');
    expect(noteIdx).toBeGreaterThan(-1);
    expect(markupIdx).toBeGreaterThan(noteIdx);

    // delete_sheet cascades markups cleanly
    const afterDeleteSheet = run(m, { type: "delete_sheet", sheetId: "sheet-m101" });
    const deletedViaSheet = afterDeleteSheet.elements["mk-over-note"];
    expect(deletedViaSheet?.kind === "drawing_item" && deletedViaSheet.deleted).toBe(true);
    expect(documentIndex(afterDeleteSheet).markupsBySheet.get("sheet-m101")).toBeUndefined();

    // delete_elements (cascade) also removes markups cleanly
    const afterCascade = run(m, { type: "delete_elements", ids: ["sheet-m101"], policy: "cascade" });
    expect(afterCascade.elements["mk-over-note"]).toBeUndefined();
    expect(documentIndex(afterCascade).markupsBySheet.get("sheet-m101")).toBeUndefined();
  });

  describe("review notes printed beside their marks", () => {
    const red = { tool: "marker", color: "#dc2626", widthMm: 2.4, status: "open" } as const;
    const box = (l: MarkupLabel) => ({ x0: l.at.x, y0: l.at.y, x1: l.at.x + l.width, y1: l.at.y + l.height });
    const touch = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    const sheetItems = (m: ModelState) => documentIndex(m).markupsBySheet.get("sheet-m101") ?? [];
    const paper = { x: 914.4, y: 609.6 };

    function pair(dy = 3) {
      let m = modelWithSheet();
      for (const [id, dx, y, note] of [
        ["first", 0, 0, "Verify demand before release"],
        ["second", 3, dy, "Check existing service"],
      ] as const) {
        m = run(m, { type: "add_sheet_markup", itemId: id, sheetId: "sheet-m101",
          points: [{ x: 60 + dx, y: 45 + y }, { x: 44 + dx, y: 45 + y }, { x: 20 + dx, y: 61 + y }],
          markup: { ...red, widthMm: 1.8, markupKind: "callout", note } });
      }
      return sheetItems(m);
    }

    it("keeps adjacent callout frames apart and ties each label to its shelf (#1154)", () => {
      const page = { x: 210, y: 100 };
      const items = pair();
      const original = JSON.stringify(items);
      const labels = layoutMarkupLabels(items, page);
      expect(labels).toHaveLength(2);
      const [a, b] = labels.map(box);
      expect(a!.y1 + MARKUP_LABEL_FRAME_MM).toBeLessThan(b!.y0);
      labels.forEach((l, i) => {
        expect(l.leader?.[0]).toEqual(items[i]!.points[0]);
        expect(l.leader?.[1].x).toEqual(l.at.x);
        expect(l.at.x + l.width).toBeLessThan(page.x);
        expect(l.at.y + l.height).toBeLessThan(page.y);
      });
      expect(JSON.stringify(items)).toBe(original);
      expect(layoutMarkupLabels(items, page)).toEqual(labels);
      // 8.4 mm-high masks separated by 0.1 mm still collide at their printed borders.
      const [top, bottom] = layoutMarkupLabels(pair(8.5), page).map(box);
      expect(top!.y1 + MARKUP_LABEL_FRAME_MM).toBeLessThan(bottom!.y0);
      const far = pair(39);
      expect(layoutMarkupLabels(far, page)).toEqual(far.flatMap((item) => layoutMarkupLabels([item], page)));
    });

    it("connects every shelf to a shared mask, even when a different stroke owns it", () => {
      const items = pair().map((item) => ({ ...item, markup: { ...item.markup!, note: "Verify" } }));
      const page = { x: 210, y: 100 };
      const labels = layoutMarkupLabels(items, page);
      expect(labels).toHaveLength(1);
      expect(labels[0]).toMatchObject({
        markupIds: ["first", "second"],
        leaders: [
          { markupId: "first", from: { x: 60, y: 45 }, to: { x: labels[0]!.at.x } },
          { markupId: "second", from: { x: 63, y: 48 }, to: { x: labels[0]!.at.x } },
        ],
      });
      const arrow = { ...items[0]!, markup: { ...items[0]!.markup, markupKind: "arrow" as const } };
      expect(layoutMarkupLabels([arrow, items[1]!], page)).toMatchObject([{
        markupIds: ["first", "second"], leaders: [{ markupId: "second", from: { x: 63, y: 48 } }],
      }]);
    });

    it("does not stack a dense cluster on the first mask when no candidate clears all labels", () => {
      const page = { x: 90, y: 20 };
      const items = pair().map((item) => ({ ...item, points: [{ x: 5, y: 9 }, { x: 3, y: 9 }] }));
      const labels = layoutMarkupLabels(items, page);
      expect(labels).toEqual(layoutMarkupLabels(items, page));
      expect(labels[0]!.at.y).not.toBe(labels[1]!.at.y);
      for (const label of labels) {
        expect(label.at.y).toBeGreaterThanOrEqual(2);
        expect(label.at.y + label.height).toBeLessThanOrEqual(page.y - 2);
      }
    });

    function twoCrosses(): ModelState {
      let m = modelWithSheet();
      // Two hand-drawn X marks 12 mm apart, each two strokes that repeat the mark's note.
      m = run(m, { type: "add_sheet_markup", itemId: "x1-a", sheetId: "sheet-m101", points: [{ x: 187, y: 248 }, { x: 204, y: 261 }], markup: { ...red, note: "Move this light west so it is centered on the door." } });
      m = run(m, { type: "add_sheet_markup", itemId: "x1-b", sheetId: "sheet-m101", points: [{ x: 201, y: 249 }, { x: 188, y: 262 }], markup: { ...red, note: "Move this light west so it is centered on the door." } });
      m = run(m, { type: "add_sheet_markup", itemId: "x2-a", sheetId: "sheet-m101", points: [{ x: 229, y: 250 }, { x: 216, y: 260 }], markup: { ...red, note: "Change this one to a standard downlight." } });
      m = run(m, { type: "add_sheet_markup", itemId: "x2-b", sheetId: "sheet-m101", points: [{ x: 218, y: 251 }, { x: 236, y: 259 }], markup: { ...red, note: "Change this one to a standard downlight." } });
      // A bare stroke with no note: still ink a label must stay off.
      m = run(m, { type: "add_sheet_markup", itemId: "bare", sheetId: "sheet-m101", points: [{ x: 240, y: 240 }, { x: 300, y: 240 }], markup: red });
      return m;
    }

    it("prints one note per hand-drawn mark, black on white, with capitals about 2.5 mm tall", () => {
      const m = twoCrosses();
      const labels = layoutMarkupLabels(sheetItems(m), paper);
      expect(labels.map((l) => l.markupIds)).toEqual([["x1-a", "x1-b"], ["x2-a", "x2-b"]]);
      expect(labels.map((l) => l.lines.join(" "))).toEqual(["Move this light west so it is centered on the door.", "Change this one to a standard downlight."]);
      // Courier capitals are 0.562 em.
      for (const l of labels) expect(l.fontSize * 0.562).toBeCloseTo(2.5, 1);
      expect(MARKUP_LABEL_COLOR).toBe("#000000");

      const scene = buildSheetSceneFor(m, "sheet-m101", { projectName: "Test", includeMarkups: true });
      const carried = scene.primitives.flatMap((p) => (p.kind === "stroke" && p.markupLabel ? [[p.markupId, p.markupLabel] as const] : []));
      // The scene carries the same layout, on the first stroke of each mark only.
      expect(carried.map(([id]) => id)).toEqual(["x1-a", "x2-a"]);
      expect(carried.map(([, l]) => l)).toEqual(labels);
      const svg = sceneToSvg(scene, { monochrome: true });
      expect(svg.match(/MOVE THIS LIGHT WEST/g)).toHaveLength(1);
      expect(svg).toContain(`font-size="${labels[0]!.fontSize}" fill="#000000"`);
      expect(svg).toContain('fill="white" stroke="#000000"');
    });

    it("puts each note in a clear spot: on the paper, off every mark's ink and off the other notes", () => {
      const m = twoCrosses();
      const items = sheetItems(m);
      const labels = layoutMarkupLabels(items, paper);
      const inks = items.map((i) => markupBounds(i)!).map((b) => ({ x0: b.min.x, y0: b.min.y, x1: b.max.x, y1: b.max.y }));
      for (const l of labels) {
        const r = box(l);
        expect(r.x0).toBeGreaterThanOrEqual(2);
        expect(r.x1).toBeLessThanOrEqual(paper.x - 2);
        for (const ink of inks) expect(touch(r, ink)).toBe(false);
      }
      expect(touch(box(labels[0]!), box(labels[1]!))).toBe(false);
      // The first note cannot sit to the right (the second X is there), so it drops below its own mark.
      expect(labels[0]!.at.y).toBeGreaterThan(262);
      // Each note stays within a few millimetres of the mark it explains.
      expect(labels[0]!.at.y).toBeLessThan(262 + 10);
      expect(labels[1]!.at.x).toBeLessThan(236 + 10);
    });

    it("keeps separate labels for the same words on marks far apart, and for a different status", () => {
      let m = modelWithSheet();
      m = run(m, { type: "add_sheet_markup", itemId: "near", sheetId: "sheet-m101", points: [{ x: 100, y: 100 }, { x: 120, y: 110 }], markup: { ...red, note: "Verify size" } });
      m = run(m, { type: "add_sheet_markup", itemId: "far", sheetId: "sheet-m101", points: [{ x: 400, y: 300 }, { x: 420, y: 310 }], markup: { ...red, note: "Verify size" } });
      m = run(m, { type: "add_sheet_markup", itemId: "done", sheetId: "sheet-m101", points: [{ x: 104, y: 100 }, { x: 124, y: 112 }], markup: { ...red, status: "resolved", note: "Verify size" } });
      expect(layoutMarkupLabels(sheetItems(m), paper).map((l) => l.markupIds)).toEqual([["near"], ["far"]]);
      expect(layoutMarkupLabels(sheetItems(m), paper, { includeResolved: true }).map((l) => l.markupIds)).toEqual([["near"], ["far"], ["done"]]);
    });

    it("groups and picks a cloud along its closing edge but keeps the same freehand path open", () => {
      for (const markupKind of ["cloud", "stroke"] as const) {
        let m = modelWithSheet();
        m = run(m, {
          type: "add_sheet_markup", itemId: "outline", sheetId: "sheet-m101",
          points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }],
          markup: { ...red, note: "Check", markupKind },
        });
        m = run(m, {
          type: "add_sheet_markup", itemId: "leader", sheetId: "sheet-m101",
          points: [{ x: 70, y: 150 }, { x: 98, y: 150 }], markup: { ...red, note: "Check" },
        });
        const items = sheetItems(m);
        expect(layoutMarkupLabels(items, paper).map(l => l.markupIds)).toEqual(
          markupKind === "cloud" ? [["outline", "leader"]] : [["outline"], ["leader"]],
        );
        expect(hitTestMarkup(items[0]!, { x: 100, y: 150 })).toBe(markupKind === "cloud");
      }
    });

    it("keeps distinct notes on two parallel strokes over 42 mm apart even when their bounds overlap", () => {
      let m = modelWithSheet();
      for (const y of [100, 160]) {
        m = run(m, { type: "add_sheet_markup", itemId: "line-" + y, sheetId: "sheet-m101", points: [{ x: 100, y }, { x: 200, y: y + 100 }], markup: { ...red, note: "Check" } });
      }
      expect(layoutMarkupLabels(sheetItems(m), paper)).toHaveLength(2);
    });

    it("keeps two different notes at the lower right clear of the ink and each other", () => {
      let m = modelWithSheet();
      m = run(m, { type: "add_sheet_markup", itemId: "down", sheetId: "sheet-m101", points: [{ x: 911, y: 606 }, { x: 912, y: 607 }], markup: { ...red, note: "Check" } });
      m = run(m, { type: "add_sheet_markup", itemId: "up", sheetId: "sheet-m101", points: [{ x: 912, y: 606 }, { x: 911, y: 607 }], markup: { ...red, note: "Shift" } });
      const labels = layoutMarkupLabels(sheetItems(m), paper).map(box);
      expect(labels).toHaveLength(2);
      expect(touch(labels[0]!, labels[1]!)).toBe(false);
      for (const label of labels) {
        expect(label.x1).toBeLessThanOrEqual(paper.x - 2);
        expect(label.y1).toBeLessThanOrEqual(paper.y - 2);
        expect(label.x1 < 909.56 || label.y1 < 604.56).toBe(true);
      }
    });

    it("pulls a note back onto the paper at the sheet edge and adds no label where there is no note", () => {
      let m = modelWithSheet();
      m = run(m, { type: "add_sheet_markup", itemId: "edge", sheetId: "sheet-m101", points: [{ x: 890, y: 590 }, { x: 910, y: 605 }], markup: { ...red, note: "Check the title block revision date against the issue log." } });
      m = run(m, { type: "add_sheet_markup", itemId: "bare", sheetId: "sheet-m101", points: [{ x: 50, y: 50 }, { x: 80, y: 60 }], markup: red });
      const labels = layoutMarkupLabels(sheetItems(m), paper);
      expect(labels).toHaveLength(1);
      const r = box(labels[0]!);
      expect(r.x0).toBeGreaterThanOrEqual(2);
      expect(r.y0).toBeGreaterThanOrEqual(2);
      expect(r.x1).toBeLessThanOrEqual(paper.x - 2);
      expect(r.y1).toBeLessThanOrEqual(paper.y - 2);
    });
  });
});
