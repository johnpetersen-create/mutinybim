/**
 * @jest-environment node
 *
 * Verifies Batch 1 kernel invariants:
 * 1. Browser + PDF parity for structured calc/tabular field blocks inside `buildSheetSceneFor`
 *    (clean empty-delimiter parsing, bordered/filled table primitives, obstacle & title-block clamping,
 *    and `scene.itemBounds` + `noteId` preservation for interactive selection/drag).
 * 2. Browser + PDF parity for 2D plan crossing line breaks in BOTH `buildViewScene` and `buildSheetSceneFor`
 *    (solid + dashed single-line runs, 2.2 mm paper gap, tee/junction preservation).
 * 3. TRUE live model-driven `LegendTableSpec` rendered as crisp two-column vector primitives
 *    (live active system line graphics + actual 2D `PartTypeDefinition.symbol` geometry), updating
 *    immediately when all instances of a part type are deleted and restored.
 */
import {
  asElementId,
  asRevision,
  buildSheetSceneFor,
  buildViewScene,
  DEFAULT_PLAN_CROSSING_GAP_MM,
  DEFAULT_SETTINGS,
  executeCommand,
  parseStructuredBlockTable,
  renderFieldBlock,
  sceneToSvg,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";

function makeEmptyModel(modelId: string): ModelState {
  return { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function run(model: ModelState, ...cmds: Command[]): ModelState {
  let cur = model;
  for (const cmd of cmds) {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${JSON.stringify(res)}`);
    cur = res.model;
  }
  return cur;
}

function makePartTypeDef(overrides: Partial<PartTypeDefinition> & { familyName: string; typeName: string }): PartTypeDefinition {
  return {
    category: "generic",
    typeParams: [{ name: "type_mark", label: "Type Mark", kind: "text" }],
    instanceParams: [],
    typeValues: {},
    tagFields: [],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
    geometry: [{ kind: "box", center: [0, 0, 400], size: [600, 600, 800] }],
    symbol: [
      { kind: "rect", center: [0, 0], size: [600, 600], pen: "medium", fill: "mask" },
      { kind: "line", from: [-300, -300], to: [300, 300], pen: "thin" },
    ],
    connectors: [],
    ...overrides,
  };
}

describe("Batch 1: Browser+PDF parity for calc tables, plan crossing breaks, and live dynamic Legend", () => {
  it("keeps pipe-separated values and uneven note rows literal beside a titled table", () => {
    const notes = {
      values: ["A1: 200 A | 208 V", "B1: 100 A | 240 V", "C1: 60 A | 208 V"],
      uneven: ["Item | Length", "A | 10", "B | 20 | Verify on site"],
      table: ["Item | Length", "A | 10", "B | 20"],
    };
    let m = run(makeEmptyModel("note-columns"), { type: "create_sheet", sheetId: "s-1", number: "A-101", name: "Notes" });
    for (const [i, [itemId, lines]] of Object.entries(notes).entries()) {
      m = run(m, {
        type: "create_text_note", itemId, ownerId: "s-1", at: { x: 60, y: 60 + 100 * i }, width: 150,
        paragraphs: [{ runs: [{ text: "SUMMARY", bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
      });
    }
    const scene = buildSheetSceneFor(m, "s-1", { projectName: "Notes" });
    expect(scene.textBlocks?.map((b) => b.itemId).sort()).toEqual(["uneven", "values"]);
    expect(scene.primitives.some((p) => p.kind === "rect" && p.noteId === "table")).toBe(true);
  });

  it("parses empty pipe delimiters cleanly and expands structured calc tables in buildSheetSceneFor with itemBounds", () => {
    const rawWithEmptyUnits = [
      "Line | Value | Unit | How",
      "Supply pressure | 65 | psi | from the model",
      "Friction factor | 0.021 |  | typed",
      "Roughness ratio | 0.0015 | | typed",
      "Residual pressure | 41.2 | psi | supply - fixed",
      "Result: Residual pressure (psi) = 41.2",
      "PASS: Velocity within design limit",
      "Reference: Appendix E, remote branch calculation.",
    ].join("\n");

    const parsed = parseStructuredBlockTable(rawWithEmptyUnits, "PRESSURE LOSS CALCULATION");
    expect(parsed).not.toBeNull();
    expect(parsed!.headers).toEqual(["Line", "Value", "Unit", "How"]);
    expect(parsed!.rows).toHaveLength(4);
    expect(parsed!.rows[1]).toEqual(["Friction factor", "0.021", "", "typed"]);
    expect(parsed!.rows[2]).toEqual(["Roughness ratio", "0.0015", "", "typed"]);
    // Zero stray pipe delimiters in any cell!
    for (const row of parsed!.rows) {
      for (const cell of row) expect(cell).not.toContain("|");
    }

    let model = makeEmptyModel("m-calc-parity");
    model = run(
      model,
      { type: "create_sheet", sheetId: "sheet-1", number: "P-101", name: "WATER PLANS & CALCS" },
      {
        type: "add_field_block",
        itemId: "blk-calc-1",
        sheetId: "sheet-1",
        at: { x: 265, y: 315 },
        textSize: 1.85,
        block: {
          title: "WATER PRESSURE LOSS CALCULATION",
          template: rawWithEmptyUnits,
        },
      },
    );

    const scene = buildSheetSceneFor(model, "sheet-1", { projectName: "Parity Test" });
    // Expanded directly inside buildSheetSceneFor — no raw pipe-delimited text block remains!
    expect(scene.textBlocks ?? []).toHaveLength(0);
    const tableTexts = scene.primitives.filter((p) => p.kind === "text" && p.noteId === "blk-calc-1");
    expect(tableTexts.length).toBeGreaterThan(10);
    expect(tableTexts.some((p) => p.kind === "text" && p.text.includes("|"))).toBe(false);
    expect(tableTexts.some((p) => p.kind === "text" && p.text === "WATER PRESSURE LOSS CALCULATION")).toBe(true);
    expect(tableTexts.some((p) => p.kind === "text" && p.text === "PASS: Velocity within design limit")).toBe(true);

    // Border rectangle and shaded fills emitted with owning noteId
    const tableRects = scene.primitives.filter((p) => p.kind === "rect" && p.noteId === "blk-calc-1");
    expect(tableRects).toHaveLength(1);
    const tableFills = scene.primitives.filter((p) => p.kind === "fill" && p.noteId === "blk-calc-1");
    expect(tableFills.length).toBeGreaterThanOrEqual(3);

    // Hit-test bounds preserved for interactive click & drag in DrawingCanvas
    const box = scene.itemBounds?.["blk-calc-1"];
    expect(box).toBeDefined();
    expect(box!.x).toBe(265);
    expect(box!.y).toBe(315);
    expect(box!.w).toBeGreaterThanOrEqual(135);
    expect(box!.h).toBeGreaterThan(30);
    // Clamped clear of Arch D title block (914.4 - 118)
    expect(box!.x + box!.w).toBeLessThanOrEqual(914.4 - 118 + 0.1);

    // Browser SVG output matches — zero raw "Line | Value" text!
    const svg = sceneToSvg(scene);
    expect(svg).toContain("WATER PRESSURE LOSS CALCULATION");
    expect(svg).not.toContain("Line | Value");
    expect(svg).not.toContain("| |");
  });

  it("applies 2D plan crossing line breaks in BOTH buildViewScene and buildSheetSceneFor while preserving real tees", () => {
    let model = makeEmptyModel("m-crossings");
    model = run(
      model,
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      // Two crossing single-line runs at the SAME elevation (520 mm) on different systems (solid vs dashed)
      {
        type: "route_run",
        idPrefix: "sysA",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 32, material: "copper" },
        elevationMm: 520,
        system: { id: "sys-a", kind: "domestic_cold_water", name: "Cold Water" },
        points: [
          { x: 0, y: 3000 },
          { x: 6000, y: 3000 },
        ],
      },
      {
        type: "route_run",
        idPrefix: "sysB",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
        elevationMm: 520,
        system: { id: "sys-b", kind: "domestic_hot_water", name: "Hot Water" },
        points: [
          { x: 3000, y: 0 },
          { x: 3000, y: 6000 },
        ],
      },
      // Set sys-b dashed so we exercise both solid and dashed single-line runs
      { type: "set_system_graphics", systemId: "sys-b", pattern: "dashed" },
      { type: "set_system_graphics", systemId: "sys-a", pattern: "solid" },
      // Add a real branch tee off sys-a at x = 1500, y = 3000 so we verify real tees stay joined
      {
        type: "route_run",
        idPrefix: "sysA-br",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 19.05, material: "copper" },
        elevationMm: 520,
        system: { id: "sys-a", kind: "domestic_cold_water", name: "Cold Water" },
        from: { kind: "run_branch", segmentId: "sysA-s1" },
        points: [
          { x: 1500, y: 3000 },
          { x: 1500, y: 1200 },
        ],
      },
      {
        type: "create_view",
        viewId: "v-plan",
        name: "Enlarged L1 — Water Core",
        viewType: "floor_plan",
        crop: { min: { x: -500, y: -500 }, max: { x: 6500, y: 6500 } },
        props: { level: "Level 1", scale: 48, detailLevel: "medium" },
      },
      { type: "create_sheet", sheetId: "sheet-p", number: "P-101", name: "WATER PLAN" },
      { type: "place_viewport", viewportId: "vp-1", sheetId: "sheet-p", viewId: "v-plan", center: { x: 250, y: 250 } },
    );

    const verifyCrossingGapAt = (scene: ReturnType<typeof buildSheetSceneFor>, crossY: number) => {
      const sysBLines = scene.primitives.filter((p) => p.kind === "line" && p.runGroup === "sys-b");
      expect(sysBLines.length).toBeGreaterThanOrEqual(2);
      // No piece of sys-b crosses uninterrupted through sys-a's centerline y = crossY
      for (const p of sysBLines) {
        if (p.kind !== "line") continue;
        const lo = Math.min(p.a.y, p.b.y);
        const hi = Math.max(p.a.y, p.b.y);
        expect(lo < crossY - 0.5 && hi > crossY + 0.5).toBe(false);
      }
      // Measure the exact paper-mm gap straddling crossY
      const aboveEnd = Math.max(...sysBLines.map((p) => (p.kind === "line" ? Math.max(p.a.y, p.b.y) : -Infinity)).filter((y) => y < crossY));
      const belowStart = Math.min(...sysBLines.map((p) => (p.kind === "line" ? Math.min(p.a.y, p.b.y) : Infinity)).filter((y) => y > crossY));
      expect(belowStart - aboveEnd).toBeCloseTo(DEFAULT_PLAN_CROSSING_GAP_MM, 1);
    };

    const viewOut = buildViewScene(model, "v-plan");
    expect(viewOut.scene.crossingsBroken).toBe(true);
    const viewSysAHoriz = viewOut.scene.primitives.find(
      (p) => p.kind === "line" && p.runGroup === "sys-a" && Math.abs(p.a.y - p.b.y) < 0.1,
    );
    expect(viewSysAHoriz && viewSysAHoriz.kind === "line").toBe(true);
    const viewCrossY = viewSysAHoriz && viewSysAHoriz.kind === "line" ? viewSysAHoriz.a.y : 0;
    verifyCrossingGapAt(viewOut.scene, viewCrossY);

    // Sheet scene produces the exact same 2.2 mm crossing break (browser + PDF parity)
    const sheetScene = buildSheetSceneFor(model, "sheet-p", { projectName: "Crossing Test" });
    expect(sheetScene.crossingsBroken).toBe(true);
    const sheetSysAHoriz = sheetScene.primitives.find(
      (p) => p.kind === "line" && p.runGroup === "sys-a" && Math.abs(p.a.y - p.b.y) < 0.1,
    );
    expect(sheetSysAHoriz && sheetSysAHoriz.kind === "line").toBe(true);
    const sheetCrossY = sheetSysAHoriz && sheetSysAHoriz.kind === "line" ? sheetSysAHoriz.a.y : 0;
    verifyCrossingGapAt(sheetScene, sheetCrossY);

    // Real tee junction on sys-a stays intact: vertical branch reaches right up to sys-a's centerline y = sheetCrossY
    const sheetSysAVert = sheetScene.primitives.filter(
      (p) => p.kind === "line" && p.runGroup === "sys-a" && Math.abs(p.a.x - p.b.x) < 0.1,
    );
    expect(sheetSysAVert.length).toBeGreaterThanOrEqual(1);
    const branchTopY = Math.min(...sheetSysAVert.map((p) => (p.kind === "line" ? Math.min(p.a.y, p.b.y) : Infinity)));
    expect(Math.abs(branchTopY - sheetCrossY)).toBeLessThan(0.5);
  });

  it("renders a true live model-driven two-column Legend that dynamically updates when parts are deleted and restored", () => {
    const whDef = makePartTypeDef({
      typeName: "Storage Water Heater",
      familyName: "Water Heaters",
      typeValues: { type_mark: "WH" },
      symbol: [
        { kind: "circle", center: [0, 0], radius: 320, pen: "medium", fill: "mask" },
        { kind: "text", at: [0, 0], text: "WH", units: "paper", heightMm: 2.0, anchor: "middle" },
      ],
    });
    const pumpDef = makePartTypeDef({
      typeName: "Inline Recirculation Pump",
      familyName: "Pumps",
      typeValues: { type_mark: "RP" },
      symbol: [
        { kind: "circle", center: [0, 0], radius: 180, pen: "medium", fill: "mask" },
        {
          kind: "polyline",
          points: [
            [-120, -100],
            [140, 0],
            [-120, 100],
          ],
          closed: true,
          pen: "thin",
        },
      ],
    });

    let model = makeEmptyModel("m-live-legend");
    model = run(
      model,
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      {
        type: "save_part_types",
        types: [
          { typeId: "pt-wh", definition: whDef },
          { typeId: "pt-rp", definition: pumpDef },
        ],
      },
      { type: "place_part", partId: "wh-1", typeId: "pt-wh", levelId: "L1", position: { x: 1000, y: 1000 }, mark: "WH-1" },
      { type: "place_part", partId: "wh-2", typeId: "pt-wh", levelId: "L1", position: { x: 2000, y: 1000 }, mark: "WH-2" },
      { type: "place_part", partId: "rp-1", typeId: "pt-rp", levelId: "L1", position: { x: 3000, y: 1000 }, mark: "RP-1" },
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 32, material: "copper" },
        elevationMm: 500,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "Domestic Cold Water" },
        points: [
          { x: 0, y: 1000 },
          { x: 3000, y: 1000 },
        ],
      },
      { type: "set_system_graphics", systemId: "sys-cw", colour: "#1d4ed8", pattern: "dash_dot", weight: "wide" },
      { type: "create_sheet", sheetId: "sheet-p001", number: "P-001", name: "NOTES & LEGEND" },
      {
        type: "add_field_block",
        itemId: "blk-legend-p001",
        sheetId: "sheet-p001",
        at: { x: 40, y: 40 },
        block: {
          template: "Live Plumbing Systems & Symbols Legend",
          title: "PLUMBING LEGEND",
          table: { kind: "legend", discipline: "plumbing", showQuantities: true },
        },
      },
    );
    // Tag placed parts as plumbing discipline so the discipline-filtered legend includes them
    for (const pid of ["wh-1", "wh-2", "rp-1"]) {
      const el = model.elements[asElementId(pid)];
      if (el) {
        model = {
          ...model,
          elements: {
            ...model.elements,
            [pid]: { ...el, partition: { discipline: "plumbing", level: "Level 1", zone: "Z1" } },
          },
        };
      }
    }

    // 1. Initial live legend contains active system line graphics + both part types with actual symbols & live counts
    const scene1 = buildSheetSceneFor(model, "sheet-p001", { projectName: "Legend Test" });
    const legendPrims1 = scene1.primitives.filter((p) => p.noteId === "blk-legend-p001");
    const legendTexts1 = legendPrims1.filter((p) => p.kind === "text").map((p) => (p.kind === "text" ? p.text : ""));
    expect(legendTexts1).toContain("PLUMBING LEGEND");
    expect(legendTexts1).toContain("SYSTEM LINE LEGEND");
    expect(legendTexts1).toContain("SYMBOL LEGEND");
    expect(legendTexts1).toContain("CW");
    expect(legendTexts1).toContain("Domestic Cold Water");
    expect(legendTexts1.some((t) => t.includes("Storage Water Heater"))).toBe(true);
    expect(legendTexts1.some((t) => t.includes("Inline Recirculation Pump"))).toBe(true);
    // Live quantity 2 for WH (2 instances) and 1 for RP (1 instance)
    expect(legendTexts1).toContain("2");
    expect(legendTexts1).toContain("1");

    // Exact live system line sample: colour #1d4ed8, pen wide, dash_dot pattern!
    const sysSampleLines = legendPrims1.filter((p) => p.kind === "line" && p.color === "#1d4ed8" && p.pen === "wide" && Array.isArray(p.dash) && p.dash.length === 4);
    expect(sysSampleLines.length).toBeGreaterThanOrEqual(1);

    // Actual 2D part symbols rendered (circle primitives from whDef & pumpDef + embedded "WH" glyph)
    const symCircles = legendPrims1.filter((p) => p.kind === "circle");
    expect(symCircles.length).toBeGreaterThanOrEqual(2);
    expect(legendTexts1).toContain("WH");

    // Zero fake "Existing Grade" line styles!
    expect(legendTexts1.some((t) => /existing grade/i.test(t))).toBe(false);

    // Hit-test bounds recorded so legend is selectable & draggable on the sheet
    expect(scene1.itemBounds?.["blk-legend-p001"]).toBeDefined();
    expect(scene1.itemBounds!["blk-legend-p001"]!.w).toBeGreaterThanOrEqual(200);

    // Text summary for hashing/freeze also includes Water Heater
    const blkSpec = (model.elements[asElementId("blk-legend-p001")] as { block: Parameters<typeof renderFieldBlock>[1] }).block;
    const summary1 = renderFieldBlock(model, blkSpec);
    expect(summary1.text).toContain("Storage Water Heater (Qty 2)");

    // An excluded study leaves no system or transition samples, even if
    // it is the only one. Another system of the same service still appears.
    const scoped = run(model, {
      type: "edit_field_block", itemId: "blk-legend-p001",
      table: { kind: "legend", discipline: "plumbing", excludeSystemIds: ["sys-cw"] },
    });
    const labels = (m: ModelState) => buildSheetSceneFor(m, "sheet-p001", { projectName: "Legend Test" }).primitives
      .flatMap((p) => p.noteId === "blk-legend-p001" && p.kind === "text" ? [p.text] : []);
    expect(labels(scoped)).not.toContain("Domestic Cold Water");
    const added = run(scoped, {
      type: "route_run", idPrefix: "new-cw", levelId: "L1", domain: "pipe",
      size: { shape: "pipe", nominalMm: 32, material: "copper" }, elevationMm: 500,
      system: { id: "sys-cw-2", kind: "domestic_cold_water", name: "New cold water" },
      points: [{ x: 0, y: 3500 }, { x: 3000, y: 3500 }],
    });
    expect(labels(added)).toContain("New cold water");
    expect(labels(added)).not.toContain("Domestic Cold Water");

    // 2. Delete BOTH water heaters -> Storage Water Heater disappears IMMEDIATELY from the rendered Legend!
    const withoutWh = run(model, { type: "delete_elements", ids: ["wh-1", "wh-2"], policy: "disconnect" });
    const scene2 = buildSheetSceneFor(withoutWh, "sheet-p001", { projectName: "Legend Test" });
    const legendTexts2 = scene2.primitives
      .filter((p) => p.noteId === "blk-legend-p001" && p.kind === "text")
      .map((p) => (p.kind === "text" ? p.text : ""));
    expect(legendTexts2.some((t) => t.includes("Storage Water Heater"))).toBe(false);
    expect(legendTexts2.some((t) => t.includes("Inline Recirculation Pump"))).toBe(true);
    const summary2 = renderFieldBlock(withoutWh, blkSpec);
    expect(summary2.text).not.toContain("Storage Water Heater");

    // 3. Restore one water heater -> immediately returns to the Legend with Qty 1!
    let restoredWh = run(withoutWh, {
      type: "place_part",
      partId: "wh-3",
      typeId: "pt-wh",
      levelId: "L1",
      position: { x: 1500, y: 1000 },
      mark: "WH-1",
    });
    const wh3 = restoredWh.elements[asElementId("wh-3")];
    if (wh3) {
      restoredWh = {
        ...restoredWh,
        elements: { ...restoredWh.elements, "wh-3": { ...wh3, partition: { discipline: "plumbing", level: "Level 1", zone: "Z1" } } },
      };
    }
    const scene3 = buildSheetSceneFor(restoredWh, "sheet-p001", { projectName: "Legend Test" });
    const legendTexts3 = scene3.primitives
      .filter((p) => p.noteId === "blk-legend-p001" && p.kind === "text")
      .map((p) => (p.kind === "text" ? p.text : ""));
    expect(legendTexts3.some((t) => t.includes("Storage Water Heater"))).toBe(true);
    const summary3 = renderFieldBlock(restoredWh, blkSpec);
    expect(summary3.text).toContain("Storage Water Heater (Qty 1)");

    // 4. Default showQuantities is false (no count numbers), and extensible filtering/grouping/sorting/monochrome options work for any trade!
    const customModel = run(model, {
      type: "add_field_block",
      itemId: "blk-legend-custom",
      sheetId: "sheet-p001",
      at: { x: 40, y: 260 },
      block: {
        template: "Filtered Monochrome Legend",
        title: "FILTERED LEGEND",
        table: {
          kind: "legend",
          discipline: "plumbing",
          excludeCategories: ["Water Heaters"],
          groupBy: "category",
          sortBy: "mark",
          showDescriptions: true,
          lineSeparator: "solid",
          columns: 2,
          monochromeLines: true,
        },
      },
    });
    const customScene = buildSheetSceneFor(customModel, "sheet-p001", { projectName: "Legend Test" });
    const customPrims = customScene.primitives.filter((p) => p.noteId === "blk-legend-custom");
    const customTexts = customPrims.filter((p) => p.kind === "text").map((p) => (p.kind === "text" ? p.text : ""));
    expect(customTexts).toContain("FILTERED LEGEND");
    // Water Heaters excluded, Inline Recirculation Pump retained, no Qty column by default
    expect(customTexts.some((t) => t.includes("Storage Water Heater"))).toBe(false);
    expect(customTexts.some((t) => t.includes("Inline Recirculation Pump"))).toBe(true);
    expect(customTexts).not.toContain("2");
    expect(customTexts).not.toContain("1");
    // Monochrome lines enforce black ink (no #1d4ed8 colour) while preserving exact dash_dot pattern!
    const monoLines = customPrims.filter((p) => p.kind === "line" && Array.isArray(p.dash) && p.dash.length === 4);
    expect(monoLines.length).toBeGreaterThanOrEqual(1);
    expect(monoLines.every((p) => p.kind === "line" && p.color === undefined)).toBe(true);

    // 5. Discipline-neutral rise/drop symbols auto-load for round and rectangular runs, and respect explicit subset / opt-out!
    const withVertAndDuct = run(
      model,
      {
        type: "route_run",
        idPrefix: "cw-rise",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 25, material: "copper" },
        elevationMm: 500,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "Domestic Cold Water" },
        points: [
          { x: 4000, y: 1000, elevationMm: 500 },
          { x: 5000, y: 1000, elevationMm: 500 },
          { x: 5000, y: 1000, elevationMm: 3200 },
          { x: 6000, y: 1000, elevationMm: 3200 },
        ],
      },
      {
        type: "route_run",
        idPrefix: "sa-rise",
        levelId: "L1",
        domain: "duct",
        size: { shape: "rect", width: 400, height: 250 },
        elevationMm: 2800,
        system: { id: "sys-sa", kind: "supply_air", name: "Supply Air" },
        points: [
          { x: 6000, y: 2000, elevationMm: 2800 },
          { x: 7500, y: 2000, elevationMm: 2800 },
          { x: 7500, y: 2000, elevationMm: 500 },
          { x: 8500, y: 2000, elevationMm: 500 },
        ],
      },
      {
        type: "add_field_block",
        itemId: "blk-legend-risedrop",
        sheetId: "sheet-p001",
        at: { x: 40, y: 40 },
        block: {
          template: "All MEP Legend",
          title: "MEP LEGEND",
          table: {
            kind: "legend",
            includeRiseDrop: ["elbow_up", "elbow_down", "tee_up", "tee_down", "up_and_down"],
            riseDropDetail: "auto",
            columns: 2,
          },
        },
      },
    );
    // Verify auto-detection without explicit includeRiseDrop list finds the real pipe elbow_up AND rectangular duct elbow_down!
    const autoRdModel = run(withVertAndDuct, {
      type: "add_field_block",
      itemId: "blk-legend-auto-rd",
      sheetId: "sheet-p001",
      at: { x: 40, y: 260 },
      block: {
        template: "Auto Rise/Drop Legend",
        title: "AUTO RISE/DROP",
        table: { kind: "legend", columns: 2 },
      },
    });
    const autoRdTexts = buildSheetSceneFor(autoRdModel, "sheet-p001", { projectName: "Auto RD" })
      .primitives.filter((p) => p.noteId === "blk-legend-auto-rd" && p.kind === "text")
      .map((p) => (p.kind === "text" ? p.text : ""));
    expect(autoRdTexts).toContain("RISE / DROP SYMBOLS");
    expect(autoRdTexts.some((t) => t.includes("Turn Up / Rise (Round)"))).toBe(true);
    expect(autoRdTexts.some((t) => t.includes("Turn Down / Drop (Rectangular)"))).toBe(true);

    const rdScene = buildSheetSceneFor(withVertAndDuct, "sheet-p001", { projectName: "Legend Rise/Drop" });
    const rdPrims = rdScene.primitives.filter((p) => p.noteId === "blk-legend-risedrop");
    const rdTexts = rdPrims.filter((p) => p.kind === "text").map((p) => (p.kind === "text" ? p.text : ""));
    expect(rdTexts).toContain("RISE / DROP SYMBOLS");
    expect(rdTexts.some((t) => t.includes("Turn Up / Rise (Round)"))).toBe(true);
    expect(rdTexts.some((t) => t.includes("Tee / Branch Down (Round)"))).toBe(true);
    expect(rdTexts.some((t) => t.includes("Turn Up / Rise (Rectangular)"))).toBe(true);
    expect(rdTexts.some((t) => t.includes("Through Riser (Up & Down) (Rectangular)"))).toBe(true);
    // Opt-out via includeRiseDrop: false hides the rise/drop section cleanly
    const hiddenRd = run(withVertAndDuct, {
      type: "edit_field_block",
      itemId: "blk-legend-risedrop",
      table: { kind: "legend", includeRiseDrop: false, columns: 2 },
    });
    const hiddenScene = buildSheetSceneFor(hiddenRd, "sheet-p001", { projectName: "Legend No Rise/Drop" });
    const hiddenTexts = hiddenScene.primitives
      .filter((p) => p.noteId === "blk-legend-risedrop" && p.kind === "text")
      .map((p) => (p.kind === "text" ? p.text : ""));
    expect(hiddenTexts).not.toContain("RISE / DROP SYMBOLS");
  });
});
