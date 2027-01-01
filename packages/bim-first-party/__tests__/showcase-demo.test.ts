/**
 * @jest-environment node
 *
 * Verifies the default MutinyBIM flagship showcase model (`createShowcaseDemoModel`)
 * used by `npm run demo` (`BIM_DEV_MODEL=showcase`) and `apps/mutinybim-web`:
 * - Builds cleanly with zero validation issues across Architecture + Mechanical + Electrical + Plumbing
 * - Uses smooth non-ribbed PBR materials on cut-sheet commercial equipment, sinks, luminaires & millwork
 * - Has zero 3D ceiling coordination clashes (lights vs diffusers/grilles, lights vs columns, ducts vs ceiling/deck)
 * - Uses `connect_into` flex duct runs on four supply diffusers, with rigid ducts at five more outlets and all four returns
 * - Circuits all mechanical/plumbing loads (`RTU-1`, `WH-1`, `EF-1`) and interior + exterior luminaires
 * - Populates all 6 live diagrams (Air Schematic, One-Line, Lighting Controls, Water Riser, Sanitary/Vent Riser, Isometric)
 * - Renders all 12 Arch D construction sheets cleanly via `buildSheetSceneFor`
 * - Leaves the legacy `createDemoModel("f-a-demo")` mechanical fixture untouched
 */
import { showcaseOpeningsAtEndsRows } from "../src/seed/showcase-openings-at-ends";
import { VEHICLE_STEER_SHOWCASE } from "../src/seed/showcase-vehicle-steer";
import { ROUND_CLEARANCE_BEAM } from "../src/seed/showcase-round-clearance";
import { FEEDBACK_LOG_COLUMNS } from "../src/seed/showcase-finding-trace";
import { MEMBER_COPY_IDS, MEMBER_MOVE_IDS } from "../src/seed/showcase-member-move-copy";
import { SHOW_ONLY_VIEWS } from "../src/seed/showcase-show-only";
import { IFC_MESH_PART_IDS } from "../src/seed/showcase-ifc-mesh";
import { TAG_AUDIT } from "../src/seed/showcase-tag-audit";
import { CAD_REVISION_PAIR_SHOWCASE_SHEET, showcaseCadRevisionPairRows } from "../src/seed/showcase-cad-revision-pair";
import { SET_PROOF } from "../src/seed/showcase-set-proof";
import { SCHEDULE_REVIEW } from "../src/seed/showcase-schedule-review";
import { LINKED_ADVICE_SHOWCASE_SHEET, LINKED_ADVICE_SHOWCASE_TABLE, showcaseLinkedAdviceRows } from "../src/seed/showcase-linked-properties-advice";
import { IFC_CHOSEN_SHOWCASE_PLAN, IFC_CHOSEN_SHOWCASE_SHEET, IFC_CHOSEN_SHOWCASE_TABLE, showcaseIfcChosenRows } from "../src/seed/showcase-ifc-chosen";
import { STEEL_DECKS } from "../src/seed/showcase-steel-decks";
import { BEAM_END_STRETCH_IDS } from "../src/seed/showcase-beam-end-stretch";
import { RECORDED_IFC_RECORD_EVIDENCE } from "../src/seed/showcase-ifc-record-evidence.recorded";
import { ANCHORAGE_PLATE_IDS, ANCHORAGE_SUPPORT_IDS } from "../src/seed/showcase-anchorage";
import { COLUMN_RESECTION_IDS } from "../src/seed/showcase-column-resection";
import { OWN_SECTION_IDS } from "../src/seed/showcase-own-sections";
import { SHEAR_PLATE_IDS } from "../src/seed/showcase-shear-plate-fabrication";
import { SHELL_CROSSINGS_IDS } from "../src/seed/showcase-shell-crossings";
import { STUD_SPACE_IDS } from "../src/seed/showcase-stud-space";
import { HUNG_PANELS_IDS } from "../src/seed/showcase-hung-panels";
import { areaText, fittingBody, elementInkIn, type ViewElement, drawingCaps, activeClassRegistry, crossCheckUnderlayPair, openingReviewSchedule, resolveLatestUnderlay, spaceRoleOf, openingBottomOffsetMm, classSolidsOf, asElementId, buildSheetSceneFor, builtinFormTemplate, evaluateFormSchedule, hostedPipeLayout, hostedSlidePlan, straightPiece, openEndsOf, projectIssueVariant, sheetIndexCheck, sheetProof, setProof, buildViewScene, planReferenceViews, calloutHead, ceilingGridCellCenter, checkDetailView, clipSegment, columnVerticalSpan, documentIndex, elementsAabb, insideBox, executeCommand, withUpgradePolicy, viewPlacement, elementValues, frameForViewport, openingCutOf, openingKeepOutZones, hostVoidsOf, evaluateDiagram, orphanedFittingReason, paperTextWidth, planAutoPartMarks, pointInPolygon, resolveElementMaterial, resolveGeometry, resolveSymbol, planSymbolResize, resolveViewProps, sceneToSvg, scheduleV2Paper, sheetPaper, sheetViewports, sliceModel, tagLines, TILE_2FT_MM, TILE_4FT_MM, unitSystemOf, validateModel, visiblePlanParts, visibleViewLevelElements } from "@permitzip/bim-kernel";
import { asRailing, asStair, railingCompliance, railingSpec, stairGeometry, stairLayout } from "@permitzip/bim-pack-architecture";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { decodeFeatureLineRecord, discoverBuildingGeometry, readSurfacePonding } from "@permitzip/bim-pack-civil";
import { circuitHomeRunsOnPaper, circuitJoinsOnPaper, collectPlacedLuminaires, ELECTRICAL_SCRIPT_READS, evaluateEgressPhotometrics, evaluateNormalPhotometrics, modelCodeOutsideNec, outageFrom, standbyReport, circuitServing, circuitTextMismatch } from "@permitzip/bim-pack-electrical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { explainPlanVisibility } from "@permitzip/bim-kernel";
import { pipeSystemReport, plumbingDiagramGraph } from "@permitzip/bim-pack-plumbing";
import { BEAM_SCHEDULE, COLUMN_SCHEDULE, beamStrips, footingUnsupportedAll, frameOf, structuralLoadPath } from "@permitzip/bim-pack-structural";
import { SHOWCASE_LOAD_PATH_WARNINGS } from "./showcase-precast-weights";
import { createShowcaseDemoModel, G025_DRAWING_INDEX, showcaseInUnits } from "../src/seed";
import { showcaseIssueVariantSelections } from "../src/seed/showcase-issue-variants";
import { showcaseDataHall } from "../src/seed/showcase-data-hall";
import { SHOWCASE_PRECAST_BAY_IDS } from "../src/seed/showcase-precast-bearing";
import { SHOWCASE_STEEL_BAY_IDS } from "../src/seed/showcase-steel-connectivity";
import { FOOTING_BODY_IDS, FOOTING_BODIES_SCHEDULE_VIEW, PEDESTAL_IDS, PEDESTAL_PAD_IDS } from "../src/seed/showcase-footing-bodies";
import { FLOOR_OPENINGS_GROUP, FLOOR_OPENINGS_IDS } from "../src/seed/showcase-floor-openings";
import { FOUNDATION_TYPES_ELEMENTS } from "../src/seed/showcase-foundation-types";
import { FOUNDATION_ANCHORS_IDS } from "../src/seed/showcase-foundation-anchors";
import { STEEL_BUILDING, STEEL_BUILDING_GROUP } from "../src/seed/showcase-steel-building";
import { STEM_WALLS_FOOTINGS, STEM_WALLS_GROUP } from "../src/seed/showcase-stem-walls";
import { GRAVITY_TRANSFER_IDS } from "../src/seed/showcase-gravity-transfer";
import { LATERAL_SHOWCASE_IDS } from "../src/seed/showcase-lateral";
import { PORTAL_FRAMES_IDS } from "../src/seed/showcase-portal-frames";
import { SLOPED_FOOTINGS } from "../src/seed/showcase-complex-framing";
import { RESIDENTIAL_DESIGN_IDS } from "../src/seed/showcase-residential-design";
import { HOUSE_IDS } from "../src/seed/showcase-residential-house";
import { FOUNDATION_LAYOUT_IDS } from "../src/seed/showcase-foundation-layout";
import { LOAD_PATH_IDS } from "../src/seed/showcase-load-path";
import { MASONRY_IDS } from "../src/seed/showcase-masonry";
import { MASONRY_SUPPORTS_IDS } from "../src/seed/showcase-masonry-supports";
import { PAD_DESIGN_COLUMN, PAD_DESIGN_FOOTING, PAD_DESIGN_GROUP, PAD_HSS_COLUMN, PAD_HSS_FOOTING, PAD_HSS_GROUP } from "../src/seed/showcase-pad-footing";
import { FOOTING_STEP_GROUP, FOOTING_STEP_IDS } from "../src/seed/showcase-footing-step";
import { ROUTE_PROPOSALS } from "../src/seed/showcase-route-proposals";
import { DOOR_CLEARANCE_IDS } from "../src/seed/showcase-door-clearance";
import { RING_GRID_GROUP, RING_GRID_IDS } from "../src/seed/showcase-ring-grid";
import { DEFAULT_CROP_GRIDS } from "../src/seed/showcase-default-crops";
import { SECTION_OUTLINE_IDS } from "../src/seed/showcase-section-outlines";
import { HSS_TUBE_IDS } from "../src/seed/showcase-hss-tubes";
import { DOUBLE_TEE_TROUGH_IDS } from "../src/seed/showcase-double-tee-trough";
import { POST_ON_BEAM_IDS } from "../src/seed/showcase-post-on-beam";
import { ROOF_FRAMING_IDS } from "../src/seed/showcase-roof-framing";
import { RAFTER_PLATES_IDS } from "../src/seed/showcase-rafter-plates";
import { STRUCTURAL_ANNOTATION_COLUMNS, STRUCTURAL_ANNOTATION_FOOTINGS } from "../src/seed/showcase-structural-annotation";
import { IFC_ROOM_IDS } from "../src/seed/showcase-ifc-rooms";
import { RISK_REPORT_ROOMS } from "../src/seed/showcase-risk-report";
import { TYPICAL_FLOOR_DIFFUSERS } from "../src/seed/showcase-typical-floors";
import { REJOIN_DIFFUSER } from "../src/seed/showcase-typical-floor-rejoin";
import { CHANGE_HEIGHT_REGISTERS } from "../src/seed/showcase-change-height";
import { AIR_SCHEMATIC_FIT_DIFFUSERS } from "../src/seed/showcase-air-schematic-fit";
import { REGISTER_DETAIL_IDS } from "../src/seed/showcase-duct-registers";
import { DUCT_PRESSURE_DIFFUSER, DUCT_PRESSURE_DIFFUSER_OPEN } from "../src/seed/showcase-duct-pressure-parts";
import { SEQUENCE_PART_IDS } from "../src/seed/showcase-sequence";
import { FABRIC_DUCT_PART } from "../src/seed/showcase-fabric-duct";
import { LINED_RETURN_GRILLES } from "../src/seed/showcase-lined-return-sound";
import { PART_LEVEL_GRILLES } from "../src/seed/showcase-part-level";
import { POWERED_ROOM } from "../src/seed/showcase-powered-room";
import { DRYER_EXHAUST_PART_IDS } from "../src/seed/showcase-dryer-exhaust";
import { SMALL_AIR_TERMINALS_PART_IDS } from "../src/seed/showcase-small-air-terminals";
import { AIRFLOW_GRILLES, AIRFLOW_SYSTEM } from "../src/seed/showcase-air-terminal-airflow";
import { NECK_SWAP_GRILLES } from "../src/seed/showcase-terminal-neck-swap";
import { codeOfRecordCalcBasis, supportedCodeOfRecordEditionOf } from "@permitzip/bim-calc";
import { avatarOf, codesOfRecord, driveOf, effectLinksOf, EffectRun, partDrawnSkins, PartPlay, partTypeDefinitionSchema, playInteractions, projectJurisdiction, commandSchema, highestRoofTopAt, simulateWalkGame, technicalRoomFitSchedule, underlayVectorsOf, view3dShownElements } from "@permitzip/bim-kernel";
import { SHOWCASE_TECHNICAL_ROOM_FIT } from "../src/seed/showcase-technical-room";

/** The sheet as SVG with non-breaking spaces made plain and wrapped lines joined by one space, so a phrase is found where it wraps. */
const joined = (svg: string) => svg.replace(/\u00a0/g, " ").replace(/ ?<\/text><text[^>]*> ?/g, " ");
/** The words of a printed sheet, with tags dropped and wrapped lines joined. */
const flat = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/\s+/g, " ");

describe("createShowcaseDemoModel", () => {
  const model = createShowcaseDemoModel("showcase-test");
  const active = elementValues(model.elements).filter((el) => !("deleted" in el && el.deleted));

  it("starts the D101 walkthrough on the floor facing a door in reach", () => {
    const view = model.elements["view-3d-walkthrough-door"];
    const slab = model.elements["slab-l1-main"];
    const door = model.elements["d-101"];
    const camera = view?.kind === "view" && view.props?.camera3d;
    if (!camera || slab?.kind !== "slab" || door?.kind !== "opening") throw new Error("Missing D101 walkthrough");
    const { eye, target } = camera;
    expect(pointInPolygon(eye, slab.outline)).toBe(true);
    expect(Math.hypot(eye.x - door.position.x, eye.y - door.position.y, eye.z - door.height / 2)).toBeLessThan(2400);
    expect(Math.hypot(target.x - door.position.x, target.y - door.position.y)).toBeLessThan(1);
  });

  it("holds only part types that a script or a command could save", () => {
    const refused = active.flatMap((el) => {
      if (el.kind !== "part_type") return [];
      const saved = partTypeDefinitionSchema.safeParse(el.definition);
      return saved.success ? [] : [`${el.id}: ${saved.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`];
    });
    expect(refused).toEqual([]);
  });

  it("lists the recorded electrical, plumbing and fuel gas editions and resolves their tables at the project location", () => {
    const place = projectJurisdiction(model.elements);
    expect(place).toMatchObject({ country: "US", subdivision: "US-VA" });
    const codes = codesOfRecord(model.elements);
    const expected = [
      ["electrical", "NFPA 70 (NEC) 2023", "nec", "2023"],
      ["plumbing", "IPC 2021", "ipc", "2021"],
      ["fuel_gas", "IFGC 2021", "ifgc", "2021"],
    ] as const;
    for (const [discipline, label, family, edition] of expected) {
      const code = codes.find((c) => c.discipline === discipline);
      expect(code).toBeDefined();
      if (!code) continue;
      expect(supportedCodeOfRecordEditionOf(code)?.label).toBe(label);
      expect(codeOfRecordCalcBasis(code, place)).toMatchObject({ runs: true, family, edition });
    }
  });

  it("uses valid placement and rating commands for the data hall lights", () => {
    const isLight = (id: string) => id.startsWith("lt-dc-") || id.startsWith("lt-dh-ext-");
    const placed = new Set<string>();
    const rated = new Set<string>();
    for (const command of showcaseDataHall()) {
      if (command.type === "place_part" && isLight(command.partId)) {
        commandSchema.parse(command);
        placed.add(command.partId);
      }
      if (command.type === "set_element_values" && command.elementIds.some(isLight)) {
        commandSchema.parse(command);
        if (command.values?.["electrical.emergency_lumens"] === undefined) continue;
        for (const id of command.elementIds) {
          expect(placed.has(id)).toBe(true);
          rated.add(id);
        }
      }
    }
    expect(placed).toContain("lt-dc-dh1-0-0");
    expect(placed).toContain("lt-dh-ext-4");
    expect(rated).toEqual(placed);
    for (const id of placed) {
      expect(model.elements[id]).toMatchObject({
        kind: "part",
        values: {
          emergency: true,
          emergency_mode: "unswitched",
          "electrical.emergency_mode": "battery_pack",
          "electrical.emergency_runtime_min": 90,
          "electrical.emergency_end_factor": 0.6,
          "electrical.emergency_lumens": id.startsWith("lt-dh-ext-") ? 1200 : 1400,
        },
      });
    }
  });

  it("keeps EX-1 as a sign and credits only EX-2’s rated emergency heads", () => {
    const lights = collectPlacedLuminaires(model);
    const sign = lights.find((light) => light.id === "exit-1");
    const combo = lights.find((light) => light.id === "exit-2");
    expect(model.elements["exit-1"]).toMatchObject({ values: { "electrical.emergency_role": "exit_sign" } });
    expect(model.elements["exit-2"]).toMatchObject({ values: { "electrical.emergency_role": "emergency_heads" } });
    expect(sign?.photo).toMatchObject({ isExitSignOnly: true, emergencyScale: 0 });
    expect(combo?.photo).toMatchObject({
      isEmergencyOnly: true,
      hasExitLegend: true,
      emergencyRating: { source: "declared", output: "lumens", runtimeMin: 90, endFactor: 0.6 },
    });
    expect(combo && combo.photo.normalLumens * combo.photo.emergencyScale).toBeCloseTo(450);
  });

  it("keeps E-203 readings clear of contour labels, grid references and fixture marks", () => {
    const scene = buildSheetSceneFor(model, "sheet-e203", { projectName: "Showcase" });
    // Check the actual lettering writer as well as the raw legend primitives.
    const legend = sceneToSvg(scene).replace(/\u00a0/g, " ");
    for (const level of [10, 20, 30, 50]) expect(legend).toContain(`${level}+ fc`);
    for (const color of ["#334155", "#0369a1"]) {
      expect(scene.primitives.some((item) => item.kind === "text" && item.color === color && /^\d/.test(item.text))).toBe(true);
    }
    const note = scene.textBlocks?.find((block) => block.itemId === "note-e203-designated-exits");
    const printed = note?.layout.lines.map((line) => line.pieces.map((piece) => piece.text).join("").trim()).join(" ");
    const selected = evaluateEgressPhotometrics(model, { gridSpacingFt: 2, workplaneHeightIn: 0, exitDoorIds: ["d-101"] });
    const pad = selected.paths.find((path) => path.kind === "exit_discharge");
    expect(selected.coverage.exitDoors.sampled).toEqual(["d-101"]);
    expect(pad?.gridPoints).toHaveLength(9);
    expect(printed).toContain("projecting exit over a buried slab");
    expect(printed).toContain("5 exterior door pads. Selecting D101 alone samples 1.");
    expect(printed).toContain(`${pad?.minFc} fc initially and ${pad?.minFc90Min} fc after 90 minutes.`);
    const proof = sheetProof(model, "sheet-e203", { labelsOnly: true });
    expect(proof.findings).toEqual([]);
  });

  it("keeps both G-905 demonstration moves inside the plotted slab", () => {
    const outline = (frame: number, row: number) => {
      const item = model.elements[`sheet-design-option-brief-outline-${frame}-${row}`];
      if (item?.kind !== "drawing_item" || item.shape !== "polyline" || !item.closed) throw new Error("Missing G-905 outline");
      return item.points;
    };
    for (const frame of [0, 1]) {
      const slab = outline(frame, 0);
      for (const row of [1, 2]) {
        expect(outline(frame, row).every((p) => pointInPolygon(p, slab))).toBe(true);
      }
    }
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-design-option-brief", { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("STUDIO 300 mm LEFT");
    expect(svg).toContain("RETAINED ROOM 300 mm RIGHT");
    expect(svg).toContain("LOCK CHANGED");
  });

  it("prints a live sheet list schedule on G-025 within ANSI B in both unit systems, checked cleanly by sheetIndexCheck", () => {
    const view = model.elements[G025_DRAWING_INDEX.viewId];
    expect(view).toMatchObject({ kind: "view", viewType: "schedule", name: G025_DRAWING_INDEX.name, props: { discipline: "general" } });
    const indexedSheetIds = Object.values(model.elements)
      .filter((e) => e.kind === "sheet" && !e.deleted && (G025_DRAWING_INDEX.sheets as readonly string[]).includes(e.number))
      .map((e) => e.id);
    expect(indexedSheetIds).toHaveLength(G025_DRAWING_INDEX.sheets.length);

    for (const sheet of [model, showcaseInUnits(model, "metric")]) {
      const options = { projectName: "Showcase" };
      const svg = sceneToSvg(buildSheetSceneFor(sheet, G025_DRAWING_INDEX.sheetId, options));
      for (const text of ["DRAWING INDEX", "G-025", "G-035", "G-036", "A-101", "M-101", "E-101", "P-101"]) expect(svg).toContain(text);
      const proof = sheetProof(sheet, G025_DRAWING_INDEX.sheetId, options);
      expect(proof.findings.filter((f) => !(f.kind === "unit_leak" && f.source === "typed"))).toEqual([]);
      if (unitSystemOf(sheet) === "imperial") expect(proof.findings).toEqual([]);
      const checked = sheetIndexCheck(sheet, { scheduleIds: [G025_DRAWING_INDEX.viewId], sheetIds: indexedSheetIds });
      expect(checked.source).toBe("schedule");
      expect(checked.schedules).toEqual([{ scheduleId: G025_DRAWING_INDEX.viewId, name: G025_DRAWING_INDEX.name, placedOn: ["G-025"] }]);
      expect(checked.entries).toBe(G025_DRAWING_INDEX.sheets.length);
      expect(checked.findings).toEqual([]);
      expect(checked.counts).toEqual({ not_in_set: 0, not_in_index: 0, title_differs: 0, revision_differs: 0, number_format: 0 });
    }
    const defaultIndex = sheetIndexCheck(model);
    expect(defaultIndex.schedules).toContainEqual({ scheduleId: G025_DRAWING_INDEX.viewId, name: G025_DRAWING_INDEX.name, placedOn: ["G-025"] });
  });

  it("prints the G-035 plan, schedule and audit within ANSI B in both unit systems", () => {
    for (const sheet of [model, showcaseInUnits(model, "metric")]) {
      const options = { projectName: "Showcase" };
      const svg = sceneToSvg(buildSheetSceneFor(sheet, TAG_AUDIT.sheetId, options));
      for (const text of ["TA-1", "TA-2", "TA-9", "2 of 3", "g035-door-ta2b"]) expect(svg).toContain(drawingCaps(text));
      expect(sheetProof(sheet, TAG_AUDIT.sheetId, options).findings).toEqual([]);
    }
  });

  it("prints the G-036 callouts and the set proof and index check within ANSI B in both unit systems", () => {
    for (const sheet of [model, showcaseInUnits(model, "metric")]) {
      const options = { projectName: "Showcase" };
      const svg = sceneToSvg(buildSheetSceneFor(sheet, SET_PROOF.sheetId, options));
      for (const text of ["SET PROOF STAIR PLAN (NOT ON A SHEET)", "VIEW REMOVED", "G36 FOR G-036", "G-037"]) expect(svg).toContain(text);
      expect(sheetProof(sheet, SET_PROOF.sheetId, options).findings).toEqual([]);
      const set = setProof(sheet, { sheetIds: [SET_PROOF.sheetId], projectName: "Showcase" });
      expect(set.findings.map((f) => [f.kind, f.ids[0]])).toEqual([["callout_unresolved", "co-g036-stair"], ["callout_unresolved", "co-g036-removed"]]);
    }
  });

  it("prints the G-038 schedule review within ANSI B in both unit systems", () => {
    for (const sheet of [model, showcaseInUnits(model, "metric")]) {
      const options = { projectName: "Showcase" };
      const svg = sceneToSvg(buildSheetSceneFor(sheet, SCHEDULE_REVIEW.sheetId, options));
      for (const text of ["10 OF 11 CHECKED CELLS AGREE", ">NOT ITS TYPE'S<", ">NOT PRINTED<", ">NOTHING STORED<", ">1.5-HOUR<", ">45-MINUTE<"]) expect(svg).toContain(text);
      expect(sheetProof(sheet, SCHEDULE_REVIEW.sheetId, options).findings).toEqual([]);
    }
  });

  it("puts G-926 in the sheet list once, with the three IFC samples' table on it", () => {
    expect(model.elements[IFC_CHOSEN_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-926", title: "IFC OF CHOSEN PIECES" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-926")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === IFC_CHOSEN_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed.sort()).toEqual([IFC_CHOSEN_SHOWCASE_TABLE, IFC_CHOSEN_SHOWCASE_PLAN].sort());
    const svg = sceneToSvg(buildSheetSceneFor(model, IFC_CHOSEN_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("CHOSEN IDS");
    const { findings } = sheetProof(model, IFC_CHOSEN_SHOWCASE_SHEET, { projectName: "Showcase" });
    expect(findings.filter((f) => f.kind === "collision" || f.kind === "tight")).toEqual([]);
    expect(svg).toContain("CAMPUS-IFC");
    expect(svg).toContain("STUDIO-FIT-OUT");
    // Every id the table names is a piece of this Showcase that an IFC selection takes.
    for (const row of showcaseIfcChosenRows()) {
      for (const id of (row.chosen ?? "").split(", ")) expect(["slab", "run_segment", "wall", "opening", "part", "run_fitting"]).toContain(model.elements[id]?.kind);
    }
  });

  it("puts G-923 in the sheet list once, with its table on it", () => {
    expect(model.elements[LINKED_ADVICE_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-923", title: "LINKED PROPERTIES ADVICE" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-923")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === LINKED_ADVICE_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([LINKED_ADVICE_SHOWCASE_TABLE]);
    const scene = buildSheetSceneFor(model, LINKED_ADVICE_SHOWCASE_SHEET, { projectName: "Showcase" });
    expect(scene.primitives.length).toBeGreaterThan(50);
    expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("WHAT THE PANEL SAYS");
  });

  it("names the program each file states, and Revit only for Revit's files", () => {
    const rows = Reflect.get(Reflect.get(Reflect.get(Reflect.get(model.elements[LINKED_ADVICE_SHOWCASE_TABLE] ?? {}, "props") ?? {}, "scheduleV2") ?? {}, "source") ?? {}, "rows") as Record<string, string>[];
    expect(rows).toEqual(showcaseLinkedAdviceRows());
    expect(rows.map((r) => r.program)).toEqual(["Revit", "Revit", "Not stated", "Archicad", "Tekla Structures", "Synthetic", "Not stated", "Not stated", "Not stated"]);
    // A file named for Revit but written by another program never gets Revit's wording.
    expect(rows.find((r) => r.file?.startsWith("revit-coordination"))?.advice).toContain("from the program that made it,");
    // A program the list doesn't know is quoted as the file's own name, outside the instruction.
    expect(rows.find((r) => r.program === "Synthetic")?.advice).toContain("(the file names it “Synthetic”)");
    for (const row of rows) {
      if (row.program === "Revit") expect(row.advice).toContain("Export it again from Revit");
      else expect(`${row.title} ${row.advice}`).not.toMatch(/revit/i);
    }
    expect(rows.find((r) => r.program === "Archicad")?.advice).toContain("Export it again from Archicad");
    expect(rows.filter((r) => r.program === "Not stated").every((r) => r.advice?.includes("from the program that made it"))).toBe(true);
  });

  it("keeps both M-303 schedules visible below the design-day evidence note", () => {
    const scene = buildSheetSceneFor(model, "sheet-m303", { projectName: "Showcase" });
    expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DESIGN-DAY EVIDENCE");
    const envelope = scene.itemBounds?.["blk-m303-envelope"];
    const loads = scene.itemBounds?.["blk-m303-assumptions"];
    if (!envelope || !loads) throw new Error("Missing M-303 schedule bounds");
    // Above it, or beside it where the capitals leave the room.
    expect(Math.min(envelope.y + envelope.h - loads.y, envelope.x + envelope.w - loads.x)).toBeLessThan(0);
    expect(loads.y + loads.h).toBeLessThan(scene.paper.y);
  });

  it("routes the skew C-101 storm branch directly between its C-301 inverts", () => {
    const run = model.elements["st-102-s1"];
    if (run?.kind !== "run_segment") throw new Error("Missing storm branch");
    expect(run.start.x).not.toBe(run.end.x);
    // The seed rounds plan coordinates to the nearest millimetre.
    expect(run.start.x).toBe(Math.round((-14 - 52 * Math.sin(7 * Math.PI / 180)) * 304.8));
    expect(run.start.y).toBe(Math.round((-14 + 52 * Math.cos(7 * Math.PI / 180)) * 304.8));
    expect(run.start.z - 381 / 2).toBe(Math.round(-4.45 * 304.8));
    expect(run.end.z - 381 / 2).toBe(Math.round(-4.75 * 304.8));
    const engine = new LintEngine(activeLintRules().filter(rule => rule.id === "clash-self"));
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).filter(f => f.elementIds.includes("st-102-s1") && f.elementIds.includes("st-103-s1"))).toEqual([]);
    // The C-103 inlet protection moves with the inlet it protects.
    const inlet = model.elements["ci-2"];
    const protection = model.elements["esc-ip-2"];
    if (inlet?.kind !== "part" || protection?.kind !== "part") throw new Error("Missing CI-2 or IP-2");
    expect(protection.position).toEqual(inlet.position);
  });

  it("prints the same grade for each storm pipe on the C-101 schedule and the C-301 profile", () => {
    const view = model.elements["view-sched-civil-pipes"];
    const schedule = view?.kind === "view" ? view.props?.scheduleV2 : undefined;
    if (!schedule) throw new Error("Missing C-101 storm pipe schedule");
    const paper = scheduleV2Paper(model, schedule);
    if (paper.kind !== "list") throw new Error("Expected a list of storm pipes");
    const { headings, rows, elementIds } = paper.table.evaluated;
    const slopeColumn = headings.indexOf("SLOPE (%)");
    const scheduleSlope = (pipeId: string) => rows[elementIds.findIndex((ids) => ids.includes(`${pipeId}-s1`))]?.[slopeColumn];
    const profileSlopes = new Map<string, string | undefined>();
    for (const viewId of ["view-civil-profile-main", "view-civil-profile-branch"]) {
      const profileView = model.elements[viewId];
      const profile = profileView?.kind === "view" ? profileView.props?.profile : undefined;
      if (!profile) throw new Error(`Missing C-301 profile ${viewId}`);
      for (const run of profile.runs ?? []) profileSlopes.set(run.id, run.slopeLabel);
    }
    for (const pipeId of ["st-101", "st-102", "st-103"]) {
      expect(scheduleSlope(pipeId)).toBeDefined();
      expect(profileSlopes.get(pipeId)).toBe(scheduleSlope(pipeId));
    }
    // 91 mm of fall over 5,487 mm: the modelled whole-millimetre inverts, not the 0.30 ft design drop.
    expect(profileSlopes.get("st-103")).toBe("1.66%");
  });

  it("checks ground contact and the specified finish grade on the south face of the north lawn wall on C-101", () => {
    const sheet = buildSheetSceneFor(model, "sheet-c101", { projectName: "Showcase" });
    const svg = sceneToSvg(sheet).replace(/\u00a0/g, " ");
    expect(svg).toContain("ALONG THE MIDDLE 8 ft OF ITS SOUTH FACE");

    const wall = model.elements["w-north-lawn"];
    // Its label is its mark, which the plan's tag prints.
    expect(svg).toContain(">NORTH LAWN WALL<");
    const design = model.elements["fl-north-curb"];
    if (wall?.kind !== "wall" || wall.placement?.kind !== "line" || !design) throw new Error("Missing north lawn wall or grade");
    const decoded = decodeFeatureLineRecord(design);
    if (!decoded.ok) throw new Error(decoded.reason);
    const contact = "civil.terrain_wall_contact";
    const grade = "civil.terrain_wall_grade";
    const rules = activeLintRules().filter(rule => rule.id === contact || rule.id === grade);
    expect(rules).toHaveLength(2);
    const engine = new LintEngine(rules);
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);

    // Raising the wall leaves air between the ground and the wall body.
    const raisedWall = { ...wall, placement: { ...wall.placement, startOffsetMm: 0, endOffsetMm: 0 } };
    engine.build({ ...model, elements: { ...model.elements, [wall.id]: raisedWall } });
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).map(finding => finding.rule)).toEqual([contact]);

    // The original wall still touches the ground when only the design elevation changes.
    const raisedGrade = { ...design, vertices: decoded.featureLine.vertices.map(vertex => ({
      ...vertex, elevationMm: vertex.elevationMm! + 150,
    })) };
    engine.build({ ...model, elements: { ...model.elements, [design.id]: raisedGrade } });
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).map(finding => finding.rule)).toEqual([grade]);
  });

  it("preflights the two synthetic Showcase drawing variants from the same model", () => {
    const [owner, submission] = showcaseIssueVariantSelections().map((selection) => projectIssueVariant(model, selection).plan);
    expect(owner?.sheets.map((sheet) => [sheet.number, sheet.wallCount, sheet.noteCount])).toEqual([["G-903", 2, 2], ["G-904", 0, 1]]);
    expect(submission?.sheets.map((sheet) => [sheet.number, sheet.wallCount, sheet.noteCount])).toEqual([["G-903", 1, 1]]);
  });

  it("links A-101 as a hidden DWG + PDF revision pair whose reissued sheet is missing the new partition", () => {
    const ids = ["cad-arch-plan-l1-pdf", "cad-arch-plan-l1-rev-b", "cad-arch-plan-l1-rev-b-pdf"];
    expect(ids.map((id) => { const u = model.elements[id]; return u?.kind === "drawing_underlay" ? u.hidden : undefined; })).toEqual([true, true, true]);
    const pair = crossCheckUnderlayPair(model, {
      before: { cad: "cad-arch-plan-l1", sheet: "cad-arch-plan-l1-pdf" },
      after: { cad: "cad-arch-plan-l1-rev-b", sheet: "cad-arch-plan-l1-rev-b-pdf" },
    }, 1, 50);
    // Grid C moves in both files; the partition is only in the DWG.
    expect([pair.cad.addedCount, pair.cad.removedCount, pair.sheet.addedCount, pair.sheet.removedCount]).toEqual([2, 1, 1, 1]);
    expect(pair).toMatchObject({ agreedCount: 2, cadOnlyCount: 1, sheetOnlyCount: 0 });
    expect(pair.cadOnly[0]).toMatchObject({ change: "added", layer: "A-WALL" });
    expect(pair.cadOnly[0]?.startMm.x).toBe(Math.round(25 * 304.8));
    // Latest-revision query resolves A-101 Rev B separately for DWG and PDF, and reports ambiguity without format.
    expect(resolveLatestUnderlay(model, { drawing: "A-101", format: "dwg" }).latest?.id).toBe("cad-arch-plan-l1-rev-b");
    expect(resolveLatestUnderlay(model, { drawing: "A-101", format: "pdf" }).latest?.id).toBe("cad-arch-plan-l1-rev-b-pdf");
    expect(resolveLatestUnderlay(model, { drawing: "A-101" }).status).toBe("ambiguous");
    // G-948 prints that answer: the two grid C rows shown on the PDF, the partition not.
    const rows = showcaseCadRevisionPairRows(model);
    expect(rows.map((row) => [row.change, row.file, row.layer, row.other])).toEqual([
      ["removed", "DWG", "A-GRID", "PDF shows it"],
      ["added", "DWG", "A-GRID", "PDF shows it"],
      ["added", "DWG", "A-WALL", "NOT ON THE PDF"],
    ]);
    const sheet = model.elements[CAD_REVISION_PAIR_SHOWCASE_SHEET];
    expect(sheet?.kind === "sheet" ? sheet.number : undefined).toBe("G-948");
    for (const drawing of [model, showcaseInUnits(model, "metric")]) {
      const scene = buildSheetSceneFor(drawing, CAD_REVISION_PAIR_SHOWCASE_SHEET, { projectName: "Showcase" });
      expect(scene.textBlocks?.some((block) => block.itemId === "note-g948-cad-revision-pair")).toBe(true);
      expect(sheetProof(drawing, CAD_REVISION_PAIR_SHOWCASE_SHEET).findings).toEqual([]);
    }
  });

  it("prints the atan2 formula markers from their stored part geometry and parameter tags", () => {
    const markerType = model.elements["inverse-trig-angle-marker"];
    const first = model.elements["inverse-trig-atan2-q1"];
    const second = model.elements["inverse-trig-atan2-q2"];
    expect(markerType?.kind).toBe("part_type");
    expect(first?.kind).toBe("part");
    expect(second?.kind).toBe("part");
    expect(model.elements["sheet-g439-inverse-trig"]?.kind).toBe("sheet");
    expect(model.elements["vp-g439-inverse-trig"]?.kind).toBe("viewport");
    if (markerType?.kind !== "part_type" || first?.kind !== "part" || second?.kind !== "part") return;

    const bearing = markerType.definition.instanceParams.find((p) => p.name === "atan2_angle");
    expect(bearing?.formula).toBe("atan2(atan2_y, atan2_x)");
    const radial = (values: typeof first.values) => resolveSymbol(markerType.definition, values).filter((symbol) => symbol.kind === "line")[1];
    const firstRadial = radial(first.values);
    const secondRadial = radial(second.values);
    expect(firstRadial?.kind).toBe("line");
    expect(secondRadial?.kind).toBe("line");
    if (firstRadial?.kind !== "line" || secondRadial?.kind !== "line") throw new Error("the Showcase marker has no radial symbol line");
    expect(firstRadial.to.x).toBeCloseTo(Math.SQRT1_2 * 70);
    expect(firstRadial.to.y).toBeCloseTo(Math.SQRT1_2 * 70);
    expect(secondRadial.to.x).toBeCloseTo(-Math.SQRT1_2 * 70);
    expect(secondRadial.to.y).toBeCloseTo(Math.SQRT1_2 * 70);

    const view = buildViewScene(model, "view-g439-inverse-trig").scene;
    const text = view.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
    expect(text).toContain("atan2(1, 1) = 45°");
    expect(text).toContain("atan2(1, -1) = 135°");
    expect(view.primitives.filter((p) => p.kind === "line").length).toBeGreaterThanOrEqual(4);
    expect(view.primitives.filter((p) => p.kind === "circle").length).toBe(2);

    const sheet = buildSheetSceneFor(model, "sheet-g439-inverse-trig", { projectName: "MutinyBIM Showcase" });
    const svg = sceneToSvg(sheet);
    expect(svg).toContain("ATAN2(1, 1) = 45°");
    expect(svg).toContain("ATAN2(1, -1) = 135°");
    const existingSheetSvg = sceneToSvg(buildSheetSceneFor(model, "sheet-a101", { projectName: "MutinyBIM Showcase" }));
    expect(existingSheetSvg).not.toContain("ATAN2(1, 1)");
    expect(existingSheetSvg).not.toContain("ATAN2(1, -1)");
  });

  it("shows the M-101 VAV dogleg with 400 mm clear to the supply trunk", () => {
    const viewport = model.elements["vp-vav-detail"];
    expect(viewport?.kind === "viewport" && viewport.sheetId).toBe("sheet-m101");
    const path = [1, 2, 3].map((n) => model.elements[`detail-path-1-s${n}`]);
    expect(path.map((s) => s?.kind === "run_segment" && s.end)).toEqual([
      { x: -22050, y: -29197.6, z: 3200 },
      { x: -22450, y: -29597.6, z: 3200 },
      { x: -22450, y: -29847.6, z: 3200 },
    ]);
    for (const n of [1, 2, 3]) {
      const fitting = model.elements[`detail-path-1-f${n}`];
      expect(fitting?.kind).toBe("run_fitting");
      expect(fitting).not.toHaveProperty("insulation");
    }
    const tap = model.elements["detail-path-1-f3"];
    expect(tap?.kind === "run_fitting" && tap.host?.segmentId).toBe("detail-trunk-s1");
  });

  it("compares two independent study valves with an ordinary water service on P-001", () => {
    const viewport = model.elements["vp-p001-study-valves"];
    expect(viewport).toMatchObject({ kind: "viewport", sheetId: "sheet-p001", viewId: "view-p001-study-valves" });
    const riser = model.elements["view-plumb-riser-water"];
    const plan = buildViewScene(model, "view-p001-study-valves").scene;
    for (const sheet of [model, showcaseInUnits(model, "metric")]) {
      const proof = sheetProof(sheet, "sheet-p001", { projectName: "MutinyBIM Showcase" });
      expect(proof.counts).toMatchObject({ collision: 0, note_overhang: 0, viewport_overhang: 0, viewport_overlap: 0 });
    }
    for (const id of ["ordinary", "open", "closed"]) {
      const system = `sys-p001-valve-${id}`;
      expect(riser?.kind === "view" && riser.props?.diagram?.hints?.hidden).toContain(system);
      expect(plan.tags.map((t) => t.elementId)).toContain(`p001-valve-${id}-s1`);
      const report = pipeSystemReport(model, system);
      if (id === "ordinary") {
        expect(report).toMatchObject({ kind: "water", totalFixtureUnits: 100, peakGpm: 16.6 });
      } else {
        expect(model.elements[`p001-valve-${id}-valve`]).toMatchObject({ params: { valve_state: id } });
        expect(report).toMatchObject({ kind: "not_calculated", reason: expect.stringContaining("study valve position") });
      }
    }
  });

  it("shows on P-001 a short branch continued into its main with one shortest piece and a tee", () => {
    const branch = model.elements["p001-takeoff-branch-s1"];
    const piece = model.elements["p001-takeoff-join-s1"];
    const tee = model.elements["p001-takeoff-join-f1"];
    if (branch?.kind !== "run_segment" || piece?.kind !== "run_segment" || tee?.kind !== "run_fitting") throw new Error("the P-001 short takeoff was not seeded");
    // The branch stopped 30 mm short: it was pulled back, and one piece of the shortest length runs on into the tee.
    expect(branch.links.end).toEqual({ elementId: piece.id, port: "start" });
    expect(Math.hypot(piece.end.x - piece.start.x, piece.end.y - piece.start.y)).toBeCloseTo(model.settings.minStraightMm, 3);
    expect(tee.fittingType).toBe("tee");
    expect(tee.host?.segmentId).toBe("p001-takeoff-main-s1");
    expect(piece.end).toEqual(tee.position);

    const viewport = model.elements["vp-p001-short-takeoff"];
    expect(viewport?.kind === "viewport" && viewport.sheetId).toBe("sheet-p001");
    const view = buildViewScene(model, "view-p001-short-takeoff").scene;
    expect(view.tags.map((t) => t.elementId).sort()).toEqual(["p001-takeoff-branch-s1", "p001-takeoff-main-s1"]);
    const proof = sheetProof(model, "sheet-p001", { projectName: "MutinyBIM Showcase" });
    expect(proof.findings.filter((f) => f.kind === "collision")).toEqual([]);
    // The P-101 riser selects systems by service, independent of plan group visibility.
    const riser = model.elements["view-plumb-riser-water"];
    expect(riser?.kind === "view" && riser.props?.diagram?.hints?.hidden).toContain(branch.systemId);
    // Kept to that one view: every piece is in a group hidden everywhere else.
    const group = model.elements["group-p001-short-takeoff"];
    expect(group?.kind === "organization" && group.entry.type === "group" && group.entry.defaultVisibility).toBe("hide");
    for (const el of [branch, piece, tee, model.elements["p001-takeoff-main-s1"]]) expect(el && "groupId" in el && el.groupId).toBe("group-p001-short-takeoff");
  });

  it("prints the active-phase fixture check with its synthetic table on P-001", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-p001", { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("SYNTHETIC FIXTURE TABLE A");
    expect(svg).toMatch(/2 required, [0-9]+ modelled/i);
    expect(svg).toMatch(/1 required, [0-9]+ modelled/i);
  });

  it("shows on P-001 a 45° wye, a short stub and a drain resized with its branch fitting slid clear (#1116)", () => {
    const trunk = model.elements["p001-dwv-trunk-s1"];
    const arm = model.elements["p001-dwv-short-stub-s1"];
    if (trunk?.kind !== "run_segment" || arm?.kind !== "run_segment") throw new Error("the P-001 sanitary fitting rules were not seeded");
    const hosted = trunk.branches.map((id) => model.elements[id]).filter((f) => f?.kind === "run_fitting");
    // The 45° wye, placed with angleDeg: 45 on the sloped drain.
    const wye = hosted.find((f) => f.id.startsWith("p001-dwv-wye-"));
    expect(wye?.family).toBe("dwv.wye");
    expect(wye?.host?.angleDeg).toBe(45);
    // The short stub: 90 mm of 1-1/2" pipe, under the model's shortest straight piece, with its elbow fitting.
    const armLength = Math.hypot(arm.end.x - arm.start.x, arm.end.y - arm.start.y);
    expect(armLength).toBeCloseTo(90, 0);
    expect(armLength).toBeLessThan(model.settings.minStraightMm);
    expect(straightPiece(model.elements, arm).lengthMm).toBeGreaterThan(0);
    const outlet = model.elements["p001-dwv-foot-s1"];
    if (outlet?.kind !== "run_segment") throw new Error("Missing outlet from the drop");
    expect(outlet.start.z).toBe(100);
    expect(outlet.end.z).toBe(80);
    const foot = model.elements[outlet.links.start?.elementId ?? ""];
    expect(foot?.kind === "run_fitting" && foot.ports.some((p) => p.link?.elementId === "p001-dwv-short-stub-s2")).toBe(true);
    // The drain is 6" now, and the square branch slid from where it was drawn (2550 mm) to just clear of the elbow.
    expect(trunk.size).toEqual({ shape: "pipe", nominalMm: 6 * 25.4, material: "pvc" });
    const layout = hostedPipeLayout(model.elements, trunk);
    const branch = layout.spans.find((s) => s.id.startsWith("p001-dwv-branch-"));
    if (!branch) throw new Error("the P-001 branch fitting is not on the drain");
    expect(branch.s).toBeLessThan(2550);
    expect(branch.s + branch.half).toBeCloseTo(layout.hi, 1);
    expect(hostedSlidePlan(layout)).toEqual({ ok: true, slides: [] });

    // The 8" drain falls 1/16" per ft (4.427 mm over 850 mm), which is accepted.
    const large = model.elements["p001-dwv-large-s1"];
    if (large?.kind !== "run_segment") throw new Error("Missing the P-001 8 in. drain");
    expect(large.start.z - large.end.z).toBeCloseTo(4.427, 2);
    expect(validateModel(model).filter((i) => i.elementIds.includes(large.id))).toEqual([]);

    const viewport = model.elements["vp-p001-dwv-rules"];
    expect(viewport?.kind === "viewport" && viewport.sheetId).toBe("sheet-p001");
    const proof = sheetProof(model, "sheet-p001", { projectName: "MutinyBIM Showcase" });
    expect(proof.findings.filter((f) => f.kind === "collision")).toEqual([]);
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-p001", { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("SHOWCASE: SANITARY FITTING RULES");
    expect(svg).toContain("OPEN ON PURPOSE");
    expect(proof.findings.filter(f => f.kind === "note_overhang")).toEqual([]);
    expect(svg).toContain("DROP 62.5 mm OVER 3000 mm HORIZONTAL");
    expect(svg).toContain("MODEL AGAINST DESIGN");
    expect(svg).toContain("EXERCISE CRITERION B");
    // The sanitary riser and isometric on P-102 select systems by service: this one is hidden from both.
    for (const id of ["view-plumb-riser-dwv", "view-plumb-iso"]) {
      const diagram = model.elements[id];
      expect(diagram?.kind === "view" && diagram.props?.diagram?.hints?.hidden).toContain(trunk.systemId);
    }
    // Kept to that one view: every piece is in a group hidden everywhere else.
    const group = model.elements["group-p001-dwv-rules"];
    expect(group?.kind === "organization" && group.entry.type === "group" && group.entry.defaultVisibility).toBe("hide");
    for (const el of [trunk, arm, wye]) expect(el && "groupId" in el && el.groupId).toBe("group-p001-dwv-rules");
  });

  it("shows on P-001 an air admittance valve joined to the sanitary trap arm it vents (#1112)", () => {
    const arm = model.elements["p001-aav-arm-s2"];
    const takeoff = model.elements["p001-aav-vent-f1"];
    const riserPipe = model.elements["p001-aav-vent-s1"];
    const valve = model.elements["p001-aav-valve"];
    if (arm?.kind !== "run_segment" || takeoff?.kind !== "run_fitting" || riserPipe?.kind !== "run_segment" || valve?.kind !== "part") throw new Error("the P-001 air admittance valve detail was not seeded");
    // A vent takeoff hosted on the top of the sanitary trap arm; the riser above it ends on the valve's inlet.
    expect(arm.systemId).toBe("sys-p001-aav-sanitary");
    expect(arm.branches).toEqual([takeoff.id]);
    expect(takeoff).toMatchObject({ systemId: "sys-p001-aav-vent", host: { segmentId: arm.id, face: "top" } });
    expect(riserPipe).toMatchObject({ systemId: "sys-p001-aav-vent", links: { start: { elementId: takeoff.id, port: "branch" }, end: { elementId: valve.id, port: "vent_in" } } });
    expect(valve.links?.vent_in).toEqual({ elementId: riserPipe.id, port: "end" });
    expect(openEndsOf(model.elements, { ids: [valve.id] })).toEqual([]);

    for (const [viewportId, viewId] of [["vp-p001-aav", "view-p001-aav"], ["vp-p001-aav-riser", "view-p001-aav-riser"]] as const) {
      const viewport = model.elements[viewportId];
      expect(viewport?.kind === "viewport" && viewport.sheetId).toBe("sheet-p001");
      expect(viewport?.kind === "viewport" && viewport.viewId).toBe(viewId);
    }
    // The vent riser starts at the valve and ends on the drain; it no longer reads as a vent with no source.
    // Beside it, the stack vent goes from the top of the drainage stack through the roof (IPC 918.7).
    const words = (buildViewScene(model, "view-p001-aav-riser").scene.textBlocks ?? []).map((b) => b.layout.lines.map((l) => l.pieces.map((piece) => piece.text).join("").trim()).join(" "));
    expect(words).toEqual(expect.arrayContaining(["AAV-1 VENT (AAV)", "VENT (AAV) THRU ROOF", "TO DRAIN"]));
    // The local stack stops at Level 2. The main building roof is outside this detail.
    expect(words).not.toContain("ROOF");
    expect(words.filter((w) => w === "TO DRAIN")).toHaveLength(2);
    expect(words.join(" ")).not.toMatch(/NO SOURCE CONNECTED|OPEN END/);
    // Leave the sanitary fittings detail (#1116) clear: every printed riser label, level datums included, sits outside that view's box.
    const sheet = buildSheetSceneFor(model, "sheet-p001", { projectName: "MutinyBIM Showcase" });
    const riserLabels = (sheet.textBlocks ?? []).filter((block) => block.itemId.startsWith("view-p001-aav-riser~"));
    expect(riserLabels.length).toBeGreaterThan(0);
    const fittings = model.elements["vp-p001-dwv-rules"];
    if (fittings?.kind !== "viewport") throw new Error("the P-001 sanitary fittings detail was not seeded");
    const [left, right] = [fittings.center.x - fittings.size.x / 2, fittings.center.x + fittings.size.x / 2];
    for (const block of riserLabels) expect(block.origin.x + block.layout.width <= left || block.origin.x >= right).toBe(true);
    const proof = sheetProof(model, "sheet-p001", { projectName: "MutinyBIM Showcase" });
    expect(proof.findings.filter((f) => f.kind === "collision")).toEqual([]);
    expect(validateModel(model).filter((i) => i.elementIds.some((id) => id.startsWith("p001-aav-")))).toEqual([]);
    // Kept to P-001: the demo systems are hidden on the building's own DWV riser and isometric, and every piece is in a group hidden elsewhere.
    for (const id of ["view-plumb-riser-dwv", "view-plumb-iso"]) {
      const view = model.elements[id];
      expect(view?.kind === "view" && view.props?.diagram?.hints?.hidden).toEqual(expect.arrayContaining(["sys-p001-aav-sanitary", "sys-p001-aav-vent"]));
    }
    const group = model.elements["group-p001-aav"];
    expect(group?.kind === "organization" && group.entry.type === "group" && group.entry.defaultVisibility).toBe("hide");
    for (const el of [arm, takeoff, riserPipe, valve, model.elements["p001-aav-sink"]]) expect(el && "groupId" in el && el.groupId).toBe("group-p001-aav");
    // The vent to the open air: the arm drains to a stack whose upright top continues on the vent system, up through a roof.
    const stackTop = model.elements["p001-aav-stack-s2"];
    const stackVent = model.elements["p001-aav-stack-vent-s1"];
    const roof = model.elements["p001-aav-roof"];
    if (stackTop?.kind !== "run_segment" || stackVent?.kind !== "run_segment" || roof === undefined) throw new Error("the P-001 stack vent was not seeded");
    expect(stackVent).toMatchObject({ systemId: "sys-p001-aav-vent", links: { start: { elementId: stackTop.id, port: "end" } } });
    const ventPipes = Object.values(model.elements).filter((el) => el.kind === "run_segment" && el.id.startsWith("p001-aav-stack-vent-s"));
    const ventTop = Math.max(...ventPipes.flatMap((el) => (el.kind === "run_segment" ? [el.start.z, el.end.z] : [])));
    const roofTop = highestRoofTopAt(model, { x: stackVent.start.x, y: stackVent.start.y });
    expect(roofTop).not.toBeNull();
    expect(ventTop).toBeGreaterThan(roofTop as number);
    for (const el of [stackTop, stackVent, roof, model.elements["p001-aav-co"]]) expect(el && "groupId" in el && el.groupId).toBe("group-p001-aav");
  });

  it("shows on P-001 an air admittance valve straight on the open top of a lavatory riser, through a reducer", () => {
    const branch = model.elements["p001-aav-lav-s1"];
    const riser = model.elements["p001-aav-lav-s2"];
    const reducer = model.elements["p001-aav-top-vent-f1"];
    const vent = model.elements["p001-aav-top-vent-s1"];
    const valve = model.elements["p001-aav-valve-top"];
    if (riser?.kind !== "run_segment" || reducer?.kind !== "run_fitting" || vent?.kind !== "run_segment" || valve?.kind !== "part") throw new Error("the P-001 riser-top valve was not seeded");
    if (branch?.kind !== "run_segment" || !branch.links.start || !branch.links.end) throw new Error("missing lavatory drain branch");
    expect(branch.systemId).toBe("sys-p001-aav-sanitary");
    expect(model.elements[branch.links.start.elementId]).toMatchObject({ host: { segmentId: "p001-aav-stack-s2" } });
    expect(branch.end.z - branch.start.z).toBeCloseTo(10, 3);
    expect(riser).toMatchObject({ systemId: branch.systemId, links: { start: { elementId: branch.links.end.elementId } }, size: { nominalMm: 2 * 25.4 } });
    expect(riser.start).toEqual(branch.end);
    // One plumb piece of 1½" vent from the riser's top to the valve, 4" above it; the reducer sits on the riser's top.
    expect(vent).toMatchObject({ systemId: "sys-p001-aav-top-vent", size: { nominalMm: 1.5 * 25.4 }, links: { start: { elementId: reducer.id, port: "b" }, end: { elementId: valve.id, port: "vent_in" } } });
    expect([vent.start.x - riser.end.x, vent.start.y - riser.end.y, vent.start.z - riser.end.z, vent.end.x - vent.start.x, vent.end.y - vent.start.y]).toEqual([0, 0, 0, 0, 0]);
    expect(vent.end.z - vent.start.z).toBeCloseTo(4 * 25.4, 3);
    expect(reducer).toMatchObject({ fittingType: "transition", ports: [{ link: { elementId: riser.id, port: "end" } }, { link: { elementId: vent.id, port: "start" } }] });
    expect(openEndsOf(model.elements, { ids: [valve.id] })).toEqual([]);
    for (const el of [branch, riser, reducer, vent, valve]) expect("groupId" in el && el.groupId).toBe("group-p001-aav");
    // Drawn on the P-001 plan of the detail, inside its crop; kept off the trap arm's vent riser diagram (its own vent system).
    const plan = model.elements["view-p001-aav"];
    if (plan?.kind !== "view") throw new Error("the P-001 AAV plan was not seeded");
    expect(vent.start.x > plan.cropMin.x && vent.start.x < plan.cropMax.x && vent.start.y > plan.cropMin.y && vent.start.y < plan.cropMax.y).toBe(true);
    const riserView = model.elements["view-p001-aav-riser"];
    expect(riserView?.kind === "view" && riserView.props?.diagram?.hints?.hidden).toEqual(expect.arrayContaining(["sys-p001-aav-top-vent"]));
  });

  it("shows on P-001 a lavatory's trap arm off the stack's side routed with no height: the waste's height, falling to the tee (#1243)", () => {
    const lav = model.elements["p001-aav-side-lav"];
    if (lav?.kind !== "part") throw new Error("the P-001 side lavatory was not seeded");
    const arm = Object.values(model.elements).filter((el): el is Extract<typeof el, { kind: "run_segment" }> => el.kind === "run_segment" && el.id.startsWith("p001-aav-side-arm-"));
    expect(arm).toHaveLength(1);
    const [pipe] = arm;
    if (!pipe) throw new Error("missing trap arm");
    expect(pipe).toMatchObject({ systemId: "sys-p001-aav-sanitary", size: { nominalMm: 1.25 * 25.4 }, links: { end: { elementId: lav.id, port: "waste" } } });
    const tee = pipe.links.start ? model.elements[pipe.links.start.elementId] : undefined;
    expect(tee).toMatchObject({ kind: "run_fitting", host: { segmentId: "p001-aav-stack-s2" } });
    // Falls from the waste to the stack at 1/4" per ft.
    const plan = Math.hypot(pipe.end.x - pipe.start.x, pipe.end.y - pipe.start.y);
    expect((pipe.end.z - pipe.start.z) / (plan / 304.8)).toBeCloseTo(0.25 * 25.4, 1);
    expect(lav.links?.waste?.elementId).toBe(pipe.id);
    expect("groupId" in lav && lav.groupId).toBe("group-p001-aav");
    const view = model.elements["view-p001-aav"];
    if (view?.kind !== "view") throw new Error("the P-001 AAV plan was not seeded");
    expect(lav.position.x > view.cropMin.x && lav.position.x < view.cropMax.x).toBe(true);
    const labels = buildViewScene(model, view.id).scene.primitives.filter((p) => p.kind === "text").map((p) => p.text);
    expect(labels.filter((label) => label === lav.mark)).toHaveLength(1);
    // The drain below the floor shares the same plan line. Only the stack's UP/DN mark belongs here.
    expect(labels.some((text) => /^3"\s*PVC$/.test(text))).toBe(false);
  });

  it("shows on P-001 an air admittance valve over a riser's top elbow, made a sanitary tee", () => {
    const branch = model.elements["p001-aav-lav2-s1"];
    const riser = model.elements["p001-aav-lav2-s2"];
    const valve = model.elements["p001-aav-valve-tee"];
    const vent = model.elements["p001-aav-tee-vent-s1"];
    if (riser?.kind !== "run_segment" || valve?.kind !== "part" || vent?.kind !== "run_segment") throw new Error("the P-001 riser-elbow valve was not seeded");
    if (branch?.kind !== "run_segment" || !branch.links.start || !branch.links.end) throw new Error("missing second drain branch");
    expect(model.elements[branch.links.start.elementId]).toMatchObject({ host: { segmentId: "p001-aav-stack-s2" } });
    expect(branch.end.z - branch.start.z).toBeCloseTo(10, 3);
    expect(riser.links.start?.elementId).toBe(branch.links.end.elementId);
    expect(riser.start).toEqual(branch.end);
    const arm = model.elements["p001-aav-lav2-s3"];
    const plan = model.elements["view-p001-aav"];
    if (arm?.kind !== "run_segment" || plan?.kind !== "view") throw new Error("missing trap arm or its plan");
    expect(arm.end.x).toBeGreaterThan(plan.cropMin.x);
    expect(arm.end.x).toBeLessThan(plan.cropMax.x);
    expect(arm.end.y).toBeGreaterThan(plan.cropMin.y);
    expect(arm.end.y).toBeLessThan(plan.cropMax.y);
    expect(model.elements["p001-aav-lav2-f2"]).toBeUndefined();
    const tee = Object.values(model.elements).find((el) => el.kind === "run_fitting" && el.host?.segmentId === riser.id);
    expect(tee).toMatchObject({ family: "dwv.sanitary_tee", systemId: "sys-p001-aav-sanitary", position: { z: 2 * 304.8 } });
    expect(vent.end.z - 2 * 304.8).toBeCloseTo(10 * 25.4, 3);
    // The riser runs on 100 mm plus four inches past the arm, then 1½" vent straight up into the valve.
    expect(riser.end.z - 2 * 304.8).toBeCloseTo(100 + 4 * 25.4, 3);
    expect(vent.end.z - vent.start.z).toBeCloseTo(6 * 25.4 - 100, 3);
    // Clearance is between the actual hubs on the shared vertical axis.
    const reducer = riser.links.end && model.elements[riser.links.end.elementId];
    if (tee?.kind !== "run_fitting" || reducer?.kind !== "run_fitting") throw new Error("Missing tee or reducer");
    expect(reducer).toMatchObject({ fittingType: "transition", id: vent.links.start?.elementId });
    const top = fittingBody(model.elements, tee).tubes.flatMap((t) => t.rings.map((r) => r.center.z + Math.hypot(r.a.z, r.b.z)));
    const bottom = fittingBody(model.elements, reducer).tubes.flatMap((t) => t.rings.map((r) => r.center.z - Math.hypot(r.a.z, r.b.z)));
    expect(top.length).toBeGreaterThan(0);
    expect(bottom.length).toBeGreaterThan(0);
    expect(Math.min(...bottom) - Math.max(...top)).toBeGreaterThanOrEqual(25.4);
    expect(vent).toMatchObject({ systemId: "sys-p001-aav-top-vent", links: { end: { elementId: valve.id, port: "vent_in" } } });
    expect([vent.start.x - riser.end.x, vent.start.y - riser.end.y, vent.start.z - riser.end.z, vent.end.x - vent.start.x, vent.end.y - vent.start.y]).toEqual([0, 0, 0, 0, 0]);
    expect(openEndsOf(model.elements, { ids: [valve.id] })).toEqual([]);
    for (const el of [branch, riser, vent, valve, tee]) expect(el && "groupId" in el && el.groupId).toBe("group-p001-aav");
  });

  it("keeps the P-001 tee valve's live mark clear of the drain in plan and on the sheet", () => {
    const valve = model.elements["p001-aav-valve-tee"];
    if (valve?.kind !== "part") throw new Error("missing tee valve");
    const viewId = "view-p001-aav";
    for (const { primitives } of [buildViewScene(model, viewId).scene, buildSheetSceneFor(model, "sheet-p001", { projectName: "Showcase" })]) {
      const marks = primitives.filter((p) => p.kind === "text").filter((p) => p.text === valve.mark);
      expect(marks).toHaveLength(1);
      const label = marks[0]!;
      expect(label.anchor).toBe("middle");
      const halfWidth = paperTextWidth(label.text, label.size, label.bold) / 2;
      const min = { x: label.at.x - halfWidth, y: label.at.y - label.size };
      const max = { x: label.at.x + halfWidth, y: label.at.y };
      expect(primitives.filter((p) => p.kind === "line" && clipSegment(p.a, p.b, min, max))).toEqual([]);
    }
    const renamed = { ...model, elements: { ...model.elements, [valve.id]: { ...valve, mark: "AAV-X" } } };
    const marks = buildViewScene(renamed, viewId).scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
    expect(marks).toContain("AAV-X");
    expect(marks).not.toContain(valve.mark);
  });

  it("prints the A-105 overview labels clear of nearby marks and section cuts", () => {
    const { primitives } = buildSheetSceneFor(model, "sheet-a105", { projectName: "Showcase" });
    const labels = primitives.filter((p) => p.kind === "text");
    const labelBounds = (text: string) => {
      const matches = labels.filter((p) => p.text === text);
      expect(matches).toHaveLength(1);
      const label = matches[0]!;
      expect(label.anchor).toBe("middle");
      const halfWidth = paperTextWidth(text, label.size, label.bold) / 2;
      return {
        min: { x: label.at.x - halfWidth, y: label.at.y - label.size },
        max: { x: label.at.x + halfWidth, y: label.at.y },
      };
    };
    for (const [first, second] of [["W101", "WC-1"], ["KS-1", "RECEPTION & BREAK"]] as const) {
      const a = labelBounds(first);
      const b = labelBounds(second);
      const gapX = Math.max(a.min.x, b.min.x) - Math.min(a.max.x, b.max.x);
      const gapY = Math.max(a.min.y, b.min.y) - Math.min(a.max.y, b.max.y);
      expect(Math.max(gapX, gapY)).toBeGreaterThan(0);
    }
    const cuts = primitives.filter((p) => p.kind === "line").filter((line) => line.dash && line.pen === "medium" && !line.tone);
    expect(cuts.length).toBeGreaterThan(0);
    const room = labelBounds("MEP / ELECTRICAL");
    expect(cuts.filter((line) => clipSegment(line.a, line.b, room.min, room.max))).toEqual([]);
  });

  it("hides tags on the overall water plan and keeps the enlarged-plan callout", () => {
    const overall = model.elements["view-plumb-water-l1"];
    const enlarged = model.elements["view-plumb-water-enlarged"];
    expect(overall?.kind === "view" ? overall.props?.hiddenDraftingCategories : undefined).toEqual(["tags"]);
    expect(enlarged?.kind === "view" ? enlarged.props?.hiddenDraftingCategories : undefined).toBeUndefined();
    const texts = (id: string) => buildViewScene(model, id).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts("view-plumb-water-l1")).not.toContain("WH-1");
    expect(texts("view-plumb-water-enlarged")).toContain("WH-1");
    expect(calloutHead(model, { viewId: "view-plumb-water-enlarged" })).toMatchObject({ bottom: "P-101", resolved: true });
    expect(texts("view-plumb-water-l1")).toContain("P-101");
  });

  it("draws the floor slabs in a partial section whose cut line starts and ends inside the floor plate", () => {
    const view = model.elements["view-sec-partial-west"];
    const cut = view?.kind === "view" ? view.props?.section : undefined;
    const scale = view?.kind === "view" ? view.props?.scale : undefined;
    if (!cut || !scale) throw new Error("the Showcase has no partial section");
    const marked = ["view-plan-l1", "view-plan-l2"].map(id => {
      const plan = model.elements[id];
      if (plan?.kind !== "view") throw new Error("Missing floor plan");
      return planReferenceViews(model, plan).some(v => v.id === "view-sec-partial-west");
    });
    expect(marked).toEqual([true, false]);
    const cutOnPaper = Math.hypot(cut.end.x - cut.start.x, cut.end.y - cut.start.y) / scale;
    // The Level 1 slab and the west roof deck lie under the whole cut line. The cut ends inside the Level 2 stair
    // opening, so the Level 2 slab is cut from the start of the line to the opening's edge and no floor is drawn across the hole.
    const l2 = model.elements["slab-l2-main"];
    const stairHole = l2?.kind === "slab" && l2.placement?.kind === "area" ? l2.placement.holes?.find((h) => h.some((q) => q.x > cut.start.x && q.x < cut.end.x) && Math.min(...h.map((q) => q.y)) < cut.start.y && Math.max(...h.map((q) => q.y)) > cut.start.y && h.length === 4) : undefined;
    if (!stairHole) throw new Error("the Showcase's Level 2 stair opening no longer crosses the partial section");
    const toOpeningOnPaper = (Math.min(...stairHole.map((q) => q.x)) - cut.start.x) / scale;
    const widths = buildViewScene(model, "view-sec-partial-west").scene.primitives.flatMap((p) => {
      if (p.kind !== "fill" || p.grey <= 0 || p.grey >= 1) return [];
      const xs = p.points.map((q) => q.x);
      return [Math.max(...xs) - Math.min(...xs)];
    });
    expect(widths.filter((w) => Math.abs(w - cutOnPaper) < 0.5).length).toBeGreaterThanOrEqual(2);
    expect(widths.filter((w) => Math.abs(w - toOpeningOnPaper) < 0.5).length).toBeGreaterThanOrEqual(1);
    expect(widths.filter((w) => Math.abs(w - cutOnPaper) < 0.5 || Math.abs(w - toOpeningOnPaper) < 0.5).length).toBeGreaterThanOrEqual(3);
    expect(viewPlacement(documentIndex(model), "view-sec-partial-west")?.sheetId).toBe("sheet-a201");
  });

  it("labels the architect's rooms Stair 1 on A-101 and Roof Mechanical on the A-106 roof plan (#61 IFC room bodies)", () => {
    const svgOf = (sheetId: string) => sceneToSvg(buildSheetSceneFor(model, sheetId, { projectName: "Showcase" })).replace(/ /g, " ");
    expect(svgOf("sheet-a101")).toContain("STAIR 1");
    expect(svgOf("sheet-a106")).toContain("ROOF MECHANICAL");
    expect(viewPlacement(documentIndex(model), "view-plan-roof")?.sheetId).toBe("sheet-a106");
  });

  it("keeps A-103’s room schedule clear of the Print Room 105 note", () => {
    const sheet = model.elements["sheet-a103"];
    const note = model.elements["a103-passage-widths"];
    if (sheet?.kind !== "sheet" || note?.kind !== "drawing_item") throw new Error("Missing A-103 or its width note");
    const rooms = sheetViewports(model, sheet).find(({ viewport }) => viewport.id === "vp-sched-rooms");
    if (!rooms) throw new Error("Missing room schedule");
    const { center, size } = frameForViewport(model, rooms.viewport, rooms.view);
    expect(center.y + size.y / 2 + 6).toBeLessThanOrEqual(note.points[0]!.y);
  });

  it("fits the structural overview and its viewport title on S-002", () => {
    expect(viewPlacement(documentIndex(model), "view-struct-only-3d")?.sheetId).toBe("sheet-s002");
    const view = model.elements["view-struct-only-3d"];
    const box = view?.kind === "view" ? view.props?.cropBox3d : undefined;
    const terrace = elementsAabb(model, ["ftg-2s", "ftg-3s"], { solidOnly: true });
    if (!box || !terrace) throw new Error("Missing the structural crop or south terrace footings");
    expect(insideBox(box, terrace.min) && insideBox(box, terrace.max)).toBe(true);
    expect(sheetProof(model, "sheet-s002").findings).toEqual([]);
  });

  it("prints the open D104 width conflict and the provisional plan choice on A-103", () => {
    expect(model.elements["d-104"]).toMatchObject({ kind: "opening", mark: "D104", width: Math.round(42 * 25.4) });
    const q = model.elements["q-a103-d104-width"];
    if (q?.kind !== "question") throw new Error("Missing door width question");
    expect(q).toMatchObject({ number: "RFI-104", anchor: { elementIds: ["d-104"] }, status: "open", askOf: "Architect" });
    expect(Object.fromEntries(q.externalRefs!.map(r => [r.provider, r.ref]))).toEqual({
      "conflict.about": "D104 width", "conflict.a": "A-101 plan", "conflict.a.says": "42 in",
      "conflict.b": "Sample hardware schedule", "conflict.b.says": "36 in", "conflict.follows": "a",
    });
    const scene = buildSheetSceneFor(model, "sheet-a103", { projectName: "Showcase" });
    const cells = scene.primitives.filter(p => p.kind === "text").map(p => p.text.replace(/\u00a0/g, " "));
    expect(cells).toEqual(expect.arrayContaining([
      q.number, "D104 width", "A-101 plan — 42 in", "Sample hardware schedule — 36 in", "MODEL FOLLOWS", "A-101 plan", q.askOf, q.status,
    ]));
    expect(sheetProof(model, "sheet-a103").findings).toEqual([]);
  });

  it("prints the same C2S offset on A-103 as the linked drawing check", () => {
    const engine = new LintEngine();
    engine.build(model);
    const findings = engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["off-linked-drawing"] });
    const sample = findings.find(f => f.elementIds.includes("cad-arch-plan-l1") && f.elementIds.includes("col-l1-2s"));
    expect(sample?.message).toContain('17.642" off A-101_Arch_Floor_Plan.dwg (A-GRID)');
    const scene = buildSheetSceneFor(model, "sheet-a103", { projectName: "Showcase" });
    const note = scene.textBlocks?.find(block => block.itemId === "note-a103-drawing-offsets");
    const text = note?.layout.lines.map(line => line.pieces.map(piece => piece.text).join("")).join(" ");
    expect(text).toContain('Column C2S is 17.642" off the nearest line on A-GRID.');
  });

  it("shows a partition retyped to the 8 in CMU on sheet A-103, drawn at the CMU's 7 5/8 in", () => {
    const thick = (id: string) => {
      const w = model.elements[id];
      return w?.kind === "wall" ? [w.typeId, w.thickness, w.wallType] : null;
    };
    expect(thick("type-swap-partition")).toEqual(["architecture.type.interior_partition", 124, 'Interior partition 4 7/8"']);
    expect(thick("type-swap-cmu")).toEqual(["architecture.type.exterior_cmu_8", 194, 'Exterior 8" CMU']);
    expect(viewPlacement(documentIndex(model), "view-type-swap")?.sheetId).toBe("sheet-a103");
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-a103", { projectName: "Showcase" })).replace(/ /g, " ");
    expect(svg).toContain("TYPE SWAP: PARTITION TO 8&quot; CMU");
  });

  it("prints the duration reader's results for explicit and unitless ratings on A-103", () => {
    const scene = buildSheetSceneFor(model, "sheet-a103", { projectName: "Showcase" });
    const note = scene.textBlocks?.find(block => block.itemId === "note-a103-rating-durations");
    const lines = note?.layout.lines.map(line => line.pieces.map(piece => piece.text).join("").trim());
    expect(lines).toEqual(expect.arrayContaining(["60 min = 60 minutes", "1 h = 60 minutes", "1-hour = 60 minutes", "90 = no unit"]));
  });

  it("shows the saved sub-rooms and read-only example on A-103", () => {
    expect(model.elements["w-dh-office-stem"]).toMatchObject({ kind: "wall", height: 450, placement: { startOffsetMm: -600 } });
    const office = model.elements["sp-219"];
    if (office?.kind !== "space" || office.bounds.kind !== "bounded") throw Error("Expected a wall-bounded office");
    expect(office.bounds.boundary.map(b => b.elementId)).not.toContain("w-dh-office-stem");
    expect(Math.max(...office.bounds.outline.map(p => p.x))).toBeGreaterThan(225 * 304.8);
    for (const id of ["sp-219", "sp-219a", "sp-219b", "sp-219-line", "dc-zone-219-lights"]) {
      expect(model.elements[id]).toMatchObject({ groupId: "grp-demolition", phaseCreated: "phase-2-data-center" });
    }
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-a103", { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain(">219A</text>");
    expect(svg).toContain(">219B</text>");
    expect(svg).toContain("ROOM-REJOIN-REVIEW");
    expect(svg).toContain("SHOWCASE=TRUE");
  });

  it("preserves the specified southwest corner of Print / Plotter 105 on sheet A-101", () => {
    const sheet = buildSheetSceneFor(model, "sheet-a101", { projectName: "Showcase" });
    expect(sceneToSvg(sheet).replace(/\u00a0/g, " ")).toContain("AT THE SOUTHWEST CORNER");
    expect(model.elements["w-l1-print-w"]).toMatchObject({
      kind: "wall", endAttachments: { start: { wallId: "w-l1-print-s", part: "start" } },
    });
    const rules = activeLintRules().filter(rule => rule.id === "wall-end-junction");
    expect(rules).toHaveLength(1);
    const engine = new LintEngine(rules);
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);
  });

  it("prints the pitch of each plane falling to the RTU-1 sump on the East Studio roof on A-102", () => {
    const sheet = buildSheetSceneFor(model, "sheet-a102", { projectName: "Showcase" });
    const svg = sceneToSvg(sheet);
    const pitches = [...svg.matchAll(/>(\d+(?:\.\d+)?)%<\/text>/g)].map((m) => m[1]).sort();
    expect(pitches).toEqual(["2", "2.19", "2.19", "3.07"]);
  });

  it("draws the East Studio roof at its roof type's thickness with an opening through two of its slopes", () => {
    expect(model.elements["roof-east-flat"]).toMatchObject({ typeId: "type-roof-flat-concrete", thicknessMm: Math.round(8 * 25.4), holes: [expect.any(Array)] });
    expect(model.elements["roof-east-flat"]).not.toHaveProperty("size");
  });

  it("binds the U-stair at the south edge of the Level 2 opening on A-102", () => {
    const sheet = buildSheetSceneFor(model, "sheet-a102", { projectName: "Showcase" });
    expect(flat(sceneToSvg(sheet))).toContain("SOUTH EDGE OF THE OPENING");
    expect(asStair(model.elements["stair-main"]!)?.arrivalSlabId).toBe("slab-l2-main");
    const rules = activeLintRules().filter(rule => rule.id === "architecture.stair_arrival");
    expect(rules).toHaveLength(1);
    const engine = new LintEngine(rules);
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);
  });

  it("brings the Level 2 wall heads to the west shed roof shown on sheet A-201", () => {
    const sheet = buildSheetSceneFor(model, "sheet-a201", { projectName: "Showcase" });
    expect(sceneToSvg(sheet).replace(/\u00a0/g, " ")).toContain("UNDERSIDE OF THE SHED ROOF");

    const attached = active.filter(el => el.kind === "wall" && el.placement?.kind === "line" && el.placement.topSurface?.elementId === "roof-west-shed");
    expect(attached.map(wall => wall.id)).toContain("w-l2-core");
    const rules = activeLintRules().filter(rule => rule.id === "wall-junction-clearance");
    expect(rules).toHaveLength(1);
    const engine = new LintEngine(rules);
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);
  });

  it("checks the Level 1 core wall's base against the ground-floor slab shown on sheet A-201", () => {
    const sheet = buildSheetSceneFor(model, "sheet-a201", { projectName: "Showcase" });
    expect(sceneToSvg(sheet).replace(/\u00a0/g, " ")).toContain("ON THE MAIN GROUND-FLOOR SLAB");

    const wall = model.elements["w-l1-core"];
    if (wall?.kind !== "wall" || wall.placement?.kind !== "line" || !wall.placement.baseSurface) {
      throw new Error("The Showcase core wall has no base binding");
    }
    const binding = wall.placement.baseSurface;
    expect(binding).toMatchObject({ to: "floor", elementId: "slab-l1-main" });
    expect(binding.offsetMm ?? 0).toBe(0);

    const ruleId = "wall-floor-junction-clearance";
    const rules = activeLintRules().filter(rule => rule.id === ruleId);
    expect(rules).toHaveLength(1);
    const engine = new LintEngine(rules);
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);

    // Mimic an imported wall whose stored base has yet to follow its intended offset.
    const staleWall = { ...wall, placement: { ...wall.placement, baseSurface: { ...binding, offsetMm: 150 } } };
    engine.build({
      ...model,
      elements: { ...model.elements, [wall.id]: staleWall },
      settings: { ...model.settings, unitSystem: "metric" },
    });
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([
      expect.objectContaining({
        rule: ruleId,
        elementIds: ["slab-l1-main", wall.id],
        message: expect.stringMatching(/0 mm from the slab top.+planned 150 mm above/),
        at: expect.objectContaining({ z_ft: 0 }),
      }),
    ]);
  });

  it("finds the curb on C-111 path A and nothing else on a vehicle path", () => {
    const engine = new LintEngine(activeLintRules().filter(r => r.id === "civil.swept_path_conflict"));
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).map(f => f.elementIds)).toEqual([["fl-c111-a", "sweep-c111-a"]]);
  });

  it("shows the core wall meeting the Level 2 slab on A-201 and flags a shortened wall", () => {
    const sheet = buildSheetSceneFor(model, "sheet-a201", { projectName: "Showcase" });
    expect(flat(sceneToSvg(sheet))).toContain("AT GRID 2, ITS HEAD MEETS THE UNDERSIDE OF THE LEVEL 2 SLAB.");

    const wall = model.elements["w-l1-core"];
    const slab = model.elements["slab-l2-main"];
    const level = model.elements["L2"];
    if (wall?.kind !== "wall" || wall.placement?.kind !== "line" || slab?.kind !== "slab" || level?.kind !== "level") {
      throw new Error("Missing Showcase core wall or Level 2 slab");
    }
    expect(wall.placement.topSurface).toEqual({ to: "structure", elementId: slab.id });
    expect(wall.height).toBe(level.elevationMm - slab.thickness);

    const rule = "wall-top-slab-clearance";
    const engine = new LintEngine(activeLintRules().filter(r => r.id === rule));
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);

    const shortWall = { ...wall, height: wall.height - 50 };
    engine.build({
      ...model,
      elements: { ...model.elements, [wall.id]: shortWall },
      settings: { ...model.settings, unitSystem: "metric" },
    });
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([
      expect.objectContaining({
        rule, elementIds: [slab.id, wall.id],
        message: expect.stringContaining("50 mm below the slab underside"),
        at: expect.objectContaining({ z_ft: expect.closeTo(shortWall.height / 304.8, 4) }),
      }),
    ]);
  });

  it("checks a visible run against the stored return link when the imported type is on another floor", () => {
    const floor = sliceModel(model, { areas: [{ level: "Level 1" }] });
    const part = Object.values(floor.elements).find(el => el.kind === "part" && Object.values(el.links ?? {}).some(link => floor.elements[link.elementId]?.kind === "run_segment"));
    if (part?.kind !== "part") throw new Error("Missing routed part");
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") throw new Error("Missing connector type");
    const typeId = asElementId("imported-upstairs");
    const imported = { ...part, typeId, provenance: { source: "import" } } as const;
    const complete = { ...model, elements: { ...model.elements, [part.id]: imported,
      [typeId]: { ...type, id: typeId, partition: { level: "Level 2", zone: "West", discipline: "architecture" } as const } } };
    expect(validateModel(complete)).toEqual([]);
    const slice = sliceModel(complete, { areas: [{ level: "Level 1" }] });
    expect(slice.elements[typeId]).toBeUndefined();
    expect(validateModel(slice, "visible-slice")).toEqual([]);
    expect(validateModel(slice)).toContainEqual(expect.objectContaining({ code: "element_not_found", elementIds: [part.id] }));
    const broken = { ...slice, elements: { ...slice.elements, [part.id]: { ...imported, links: {} } } };
    expect(validateModel(broken, "visible-slice")).toContainEqual(expect.objectContaining({ code: "disconnected" }));
  });

  it.each(["Level 1", "Level 2"])("checks %s without losing links to equipment on the other floor", (level) => {
    const slice = sliceModel(model, { areas: [{ level }] });
    // Both floors see the circuit. Only one has the equipment at the other end of the supply duct.
    expect(slice.elements["ckt-hp-rtu"]).toBeDefined();
    expect(slice.elements["rtu-1"] !== undefined).toBe(level === "Level 2");
    expect(slice.elements["sa-main-s1"] !== undefined).toBe(level === "Level 1");
    expect(validateModel(slice, "visible-slice")).toEqual([]);
  });

  it("resizes the selected plan symbol without changing its solid, shared definition or other placements", () => {
    const part = model.elements["showcase-hinge-stop"];
    const plan = model.elements["view-hinge-stop"];
    if (part?.kind !== "part" || plan?.kind !== "view") throw new Error("Missing plan fixture");
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") throw new Error("Missing part definition");
    const def = type.definition;
    const axes = planSymbolResize(model, plan, part, 12);
    expect(axes).toMatchObject({ width: { name: "symbol_width", mm: 600 }, depth: { name: "symbol_depth", mm: 300 } });
    const plot = (state: typeof model) => sceneToSvg(buildViewScene(state, plan.id).scene);
    const before = plot(model);
    expect(before).toContain(drawingCaps("HD-1 Stop"));
    const siblings = ["other-a", "other-b", "other-c", "other-d"].map(id => ({ ...part, id: asElementId(id), mark: id }));
    const elements = { ...model.elements };
    for (const sibling of siblings) elements[sibling.id] = sibling;
    const changed = withUpgradePolicy(() => true, () => executeCommand({ ...model, elements }, {
      type: "set_parameters", scope: "instance", id: part.id, values: { symbol_width: 400, symbol_depth: 200 },
    }));
    if (!changed.ok) throw new Error(changed.error.message);
    const updated = changed.model.elements[part.id];
    if (updated?.kind !== "part") throw new Error("Missing edited part");
    expect(resolveSymbol(def, updated.values)[0]).toMatchObject({ size: { x: 400, y: 200 } });
    expect(resolveGeometry(def, updated.values)).toEqual(resolveGeometry(def, part.values));
    expect(plot(changed.model)).not.toBe(plot({ ...model, elements }));
    expect(updated.position).toEqual(part.position);
    expect(changed.model.elements[type.id]).toEqual(type);
    for (const sibling of siblings) expect(changed.model.elements[sibling.id]).toEqual(sibling);

    const eligible = (definition: typeof def) =>
      planSymbolResize({ ...model, elements: { ...model.elements, [type.id]: { ...type, definition } } }, plan, part, 12);
    expect(eligible({ ...def, instanceParams: [] })).toBeNull();
    expect(eligible({ ...def, instanceParams: def.instanceParams.map(p => ({ ...p, formula: "200" })) })).toBeNull();
    expect(eligible({ ...def, geometry: [{ kind: "box", center: [0, 0, 0], size: [{ param: "symbol_width" }, 300, 600] }] })).toBeNull();
    expect(eligible({
      ...def, instanceParams: [...def.instanceParams, { name: "body", label: "Body", kind: "length", formula: "symbol_depth * 2" }],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [200, { param: "body" }, 600] }],
    })).toBeNull();
  });

  it("passes model validation cleanly with coordinated architecture and MEP elements", () => {
    expect(model.modelId).toBe("showcase-test");
    expect(validateModel(model)).toEqual([]);

    const count = (kind: string) => active.filter((el) => el.kind === kind).length;
    expect(count("level")).toBe(4);
    expect(count("wall")).toBeGreaterThanOrEqual(25);
    expect(count("opening")).toBeGreaterThanOrEqual(17);
    expect(count("space")).toBe(22); // 19 parent spaces, the two sub-rooms in 219, and M-309's return plenum.
    // Keep the original 30 axes (17 building, five S-520 and eight S-530)
    // and verify the six actual datum lines added for G-057 (two mid stations step its floor).
    const hallAxes = ["x-x0", "x-xm", "x-x1", "y-y0", "y-ym", "y-y1"];
    for (const axis of hallAxes) {
      expect(model.elements[`propagation-hall-axis-${axis}`]).toMatchObject({ kind: "grid", label: `H-${axis.slice(2).toUpperCase()}` });
    }
    expect(count("grid")).toBe(30 + hallAxes.length + DEFAULT_CROP_GRIDS.length + RING_GRID_IDS.rings.length + RING_GRID_IDS.radials.length + 8); // Warehouse axes on A-1120.
    // Three building roofs plus the P-001 vent detail, M-212 wing, A-202 partition,
    // A-501 cool roof, A-1097 gable roof, A-1110 clay barrel tile gable, the M-307 stand-in roof, A-203's five bays, the one A-204's
    // sloped wall follows, A-205's three, the A-1109 gable roof with openings and the lean-to beside it,
    // S-610's framed gable, S-611's two-story house, S-612's, S-613's, S-615's and S-624's, S-625's four, six on S-646 to S-648, three steel roofs on S-637 and S-638, and P-119's two flat roofs.
    // S-656 adds two crossed roofs, S-640, S-634 and S-661 one each, and G-057 a shed roof and a two-plane gable from its asset basis.
    expect(count("architecture.roof")).toBe(49);
    // The building's own, S-623's framed bay and A-1118's measured stair.
    expect(count("architecture.stair")).toBe(3);
    expect(count("part")).toBeGreaterThanOrEqual(70);
    expect(count("run_segment")).toBeGreaterThanOrEqual(45);
    expect(count("service_link")).toBeGreaterThanOrEqual(12);

    // Cut-sheet commercial equipment, fixtures & millwork resolve smooth non-ribbed PBR materials (solid, stone, or metallic sheet metal)
    for (const id of ["rtu-1", "ef-1", "gv-1", "wh-1", "wc-101", "lav-101", "ks-101", "sd-1", "lt-4", "wp-1", "vanity-l1", "cafe-island-l1"]) {
      const el = model.elements[id];
      expect(el).toBeDefined();
      const mat = el ? resolveElementMaterial(model, el) : null;
      expect(mat?.id).toBeTruthy();
      expect(["solid", "stone", "metal"]).toContain(mat?.pattern);
    }

    // Real-scale 2'×4' ACT ceiling tile grid on Studio 104 cloud: troffers (2'×4') & diffusers (2'×2') seat squarely inside tiles
    const studioCloud = model.elements["clg-l1-studio"];
    expect(studioCloud?.kind).toBe("ceiling");
    if (studioCloud?.kind === "ceiling") {
      expect(studioCloud.grid).toEqual({
        spacingXMm: TILE_4FT_MM,
        spacingYMm: TILE_2FT_MM,
        origin: { x: Math.round(36 * 304.8), y: Math.round(2 * 304.8) },
        rotationDeg: 0,
      });
      for (const trofferId of ["lt-4", "lt-5", "lt-6", "lt-7"]) {
        const p = model.elements[trofferId];
        expect(p?.kind).toBe("part");
        if (p?.kind === "part" && studioCloud.grid) {
          const snapped = ceilingGridCellCenter(studioCloud.grid, p.position);
          expect(Math.hypot(snapped.x - p.position.x, snapped.y - p.position.y)).toBeLessThanOrEqual(2);
        }
      }
      for (const airId of ["sd-1", "sd-2", "rg-1"]) {
        const p = model.elements[airId];
        expect(p?.kind).toBe("part");
        if (p?.kind === "part" && studioCloud.grid) {
          const snapped = ceilingGridCellCenter(studioCloud.grid, p.position, { deviceWidthMm: TILE_2FT_MM, deviceDepthMm: TILE_2FT_MM });
          expect(Math.hypot(snapped.x - p.position.x, snapped.y - p.position.y)).toBeLessThanOrEqual(2);
        }
      }
    }
  });

  it("keeps supply and return ducts clear and the four supply flex connections intact", () => {
    const parts = active.filter((el): el is Extract<typeof el, { kind: "part" }> => el.kind === "part");
    const cols = active.filter((el): el is Extract<typeof el, { kind: "column" }> => el.kind === "column");
    const partCategory = (p: Extract<(typeof active)[number], { kind: "part" }>) => {
      const pt = model.elements[p.typeId];
      return pt?.kind === "part_type" ? pt.definition.category : undefined;
    };

    const l1CeilingLights = parts.filter((p) => partCategory(p) === "lighting_fixture" && p.levelId === "L1" && !p.host);
    // The M-401 grilles, M-402 grilles, M-205/M-207 diffusers, M-208 registers, M-215 grilles, M-216 registers, M-217 diffusers, M-403 terminals, M-404 diffusers, M-405 grilles, M-406 fabric duct and M-409 dryer cap are standalone examples outside the campus.
    const detail = new Set<string>([...AIRFLOW_GRILLES, ...NECK_SWAP_GRILLES, ...TYPICAL_FLOOR_DIFFUSERS, REJOIN_DIFFUSER, ...CHANGE_HEIGHT_REGISTERS, ...SMALL_AIR_TERMINALS_PART_IDS, ...DRYER_EXHAUST_PART_IDS, ...PART_LEVEL_GRILLES, ...REGISTER_DETAIL_IDS, ...AIR_SCHEMATIC_FIT_DIFFUSERS, DUCT_PRESSURE_DIFFUSER, DUCT_PRESSURE_DIFFUSER_OPEN, ...LINED_RETURN_GRILLES, FABRIC_DUCT_PART, ...SEQUENCE_PART_IDS]);
    const l1AirTerminals = parts.filter((p) => partCategory(p) === "air_terminal" && p.levelId === "L1" && !detail.has(p.id));
    expect(l1CeilingLights.length).toBeGreaterThanOrEqual(10);
    expect(l1AirTerminals.length).toBe(9);

    // Minimum clearance: lights vs air terminals >= 950 mm, lights vs columns >= 750 mm
    for (const l of l1CeilingLights) {
      for (const a of l1AirTerminals) {
        expect(Math.hypot(l.position.x - a.position.x, l.position.y - a.position.y)).toBeGreaterThanOrEqual(950);
      }
      for (const c of cols) {
        expect(Math.hypot(l.position.x - c.position.x, l.position.y - c.position.y)).toBeGreaterThanOrEqual(750);
      }
    }

    // All horizontal L1 plenum ducts sit cleanly above 9'-6" ceiling (2896 mm), below 11'-4" deck underside (3454 mm),
    // and completely outside the L1→L2 stairwell shaft (26.7'..33.5', 15.2'..27.4')
    const ducts = active.filter((el): el is Extract<typeof el, { kind: "run_segment" }> => el.kind === "run_segment" && el.domain === "duct" && el.systemId !== AIRFLOW_SYSTEM);
    const swMinX = Math.round(26.7 * 304.8);
    const swMaxX = Math.round(33.5 * 304.8);
    const swMinY = Math.round(15.2 * 304.8);
    const swMaxY = Math.round(27.4 * 304.8);
    // The campus building's plenum: synthetic demos far outside the lot (-48'..264' x -40'..108'), such as M-204's riser, keep their own heights.
    const onCampus = (d: { start: { x: number; y: number } }) => d.start.x > -48 * 304.8 && d.start.x < 264 * 304.8 && d.start.y > -40 * 304.8 && d.start.y < 108 * 304.8;
    for (const d of ducts) {
      if (d.id === "showcase-ohdoor-duct-s1") continue;
      const isHoriz = Math.abs(d.start.z - d.end.z) < 20;
      if (d.levelId === "L1" && isHoriz && d.start.z < 3658 && onCampus(d)) {
        const halfH = d.size.shape === "rect" ? d.size.height / 2 : d.size.shape === "round" ? d.size.diameter / 2 : 0;
        expect(d.start.z - halfH).toBeGreaterThanOrEqual(2896);
        expect(d.start.z + halfH).toBeLessThanOrEqual(3454);
        const segMinX = Math.min(d.start.x, d.end.x);
        const segMaxX = Math.max(d.start.x, d.end.x);
        const segMinY = Math.min(d.start.y, d.end.y);
        const segMaxY = Math.max(d.start.y, d.end.y);
        const overlapsShaft = segMaxX > swMinX && segMinX < swMaxX && segMaxY > swMinY && segMinY < swMaxY;
        expect(overlapsShaft).toBe(false);
      }
    }

    // Real `connect_into` flex connectors for SD-1..SD-4. The four return runs are rigid.
    const flexSegments = ducts.filter((d) => onCampus(d) && d.id.includes("-flex"));
    expect(flexSegments).toHaveLength(8);
    expect(flexSegments.every(d => d.systemId === "sys-sa")).toBe(true);

    // Zero 3D clashes between Supply Air and Return Air duct segments (including insulation wrap!)
    const ductAabb = (d: (typeof ducts)[number]) => {
      const ins = d.insulation?.thicknessMm ?? 0;
      const halfW = (d.size.shape === "rect" ? d.size.width / 2 : d.size.shape === "round" ? d.size.diameter / 2 : 0) + ins;
      const halfH = (d.size.shape === "rect" ? d.size.height / 2 : d.size.shape === "round" ? d.size.diameter / 2 : 0) + ins;
      const dx = Math.abs(d.end.x - d.start.x);
      const dy = Math.abs(d.end.y - d.start.y);
      const dz = Math.abs(d.end.z - d.start.z);
      const isVert = dz > 20 && dx < 20 && dy < 20;
      const isEW = dx >= dy && !isVert;
      const padX = isVert ? halfW : isEW ? 0 : halfW;
      const padY = isVert ? halfH : isEW ? halfW : 0;
      const padZ = isVert ? 0 : halfH;
      // Segment elevations are local to each level. Compare their occupied volumes in a common frame.
      const level = model.elements[d.levelId];
      if (level?.kind !== "level") throw new Error(`Unknown level for ${d.id}`);
      return {
        minX: Math.min(d.start.x, d.end.x) - padX,
        maxX: Math.max(d.start.x, d.end.x) + padX,
        minY: Math.min(d.start.y, d.end.y) - padY,
        maxY: Math.max(d.start.y, d.end.y) + padY,
        minZ: level.elevationMm + Math.min(d.start.z, d.end.z) - padZ,
        maxZ: level.elevationMm + Math.max(d.start.z, d.end.z) + padZ,
      };
    };
    const saDucts = ducts.filter((d) => d.systemId === "sys-sa");
    const raDucts = ducts.filter((d) => d.systemId === "sys-ra");
    const clashes: string[] = [];
    for (const s of saDucts) {
      const sb = ductAabb(s);
      for (const r of raDucts) {
        const rb = ductAabb(r);
        if (sb.maxX > rb.minX && sb.minX < rb.maxX && sb.maxY > rb.minY && sb.minY < rb.maxY && sb.maxZ > rb.minZ && sb.minZ < rb.maxZ) {
          clashes.push(`${s.id} x ${r.id}`);
        }
      }
    }
    expect(clashes).toEqual([]);
  });

  it("replays The Garage against A-109 and distinguishes lifting the duct from losing it", async () => {
    const { defineScript, runScript, sliceModel, units, workcells } = await import("@permitzip/bim-script");
    const { default: script } = await import("../../bim-script/examples/the-garage");
    const read = async (input: typeof model) => {
      const output = await runScript(script, { slice: sliceModel(input, { all: true }), values: {}, scriptHash: "sha256:garage" });
      return output.report?.[0]?.value;
    };
    const duct = model.elements["showcase-ohdoor-duct-s1"];
    if (duct?.kind !== "run_segment") throw new Error("Missing A-109 duct");
    expect(await read(model)).toMatchObject({ state: "blocked", phasesTotal: 14,
      search: "quick", evidence: "point", phasesChecked: 5, unresolvedPhases: [1, 2, 3, 4, 5],
      reason: expect.stringContaining("Earlier motion remains unresolved"),
      contact: { phase: 5, panel: "S6 panel", travelBand: [expect.closeTo(0.39616, 4), expect.closeTo(0.39616, 4)] } });
    const raised = { ...duct, start: { ...duct.start, z: duct.start.z + 300 }, end: { ...duct.end, z: duct.end.z + 300 } };
    expect(await read({ ...model, elements: { ...model.elements, [duct.id]: raised } })).toMatchObject({
      state: "separated", evidence: "height_bound", phasesChecked: 14, unresolvedPhases: [], contact: null,
      envelope: { continuous: true, panelTopBoundMm: 3314, ductBottomMm: 3400, verticalGapLowerBoundMm: 86 } });
    const twelveInch = { ...raised, size: { ...raised.size, height: 304.8 } };
    expect(await read({ ...model, elements: { ...model.elements, [duct.id]: twelveInch } })).toMatchObject({
      state: "separated", evidence: "height_bound", envelope: { verticalGapLowerBoundMm: expect.closeTo(133.6, 5) } });
    const touching = { ...duct, start: { ...duct.start, z: 3514 }, end: { ...duct.end, z: 3514 } };
    expect(await read({ ...model, elements: { ...model.elements, [duct.id]: touching } })).toMatchObject({
      state: "not_proven", envelope: { verticalGapLowerBoundMm: 0 } });
    const gone = { ...duct, phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    expect(await read({ ...model, elements: { ...model.elements, [duct.id]: gone } })).toMatchObject({
      state: "not_proven", phasesChecked: 0, reason: expect.stringContaining("construction phase"),
    });
    // A single panel initially inside a duct lets detailed search demonstrate
    // a verified interval without spending the full six-panel search budget.
    const door = model.elements["showcase-ohdoor-door"];
    if (door?.kind !== "opening") throw new Error("Missing A-109 door");
    // A different receipt series tests exact hypothetical rises without editing the saved model.
    const revision = model.revision, original = JSON.stringify(duct);
    const hypothetical = async (input: typeof model, rise: number) => {
      const script = defineScript({
        kind: "report", reads: { all: true }, parameters: {},
        async run(ctx) {
          const answer = await workcells.checkSectionalDuct(ctx, door.id, duct.id, units.mm(rise));
          ctx.report("Hypothetical rise", { ...answer });
        },
      });
      const output = await runScript(script, { slice: sliceModel(input, { all: true }), values: {}, scriptHash: "sha256:garage-hypothetical" });
      expect(output).toMatchObject({ kind: "edits", steps: 0, batches: [] });
      return output.report?.[0]?.value;
    };
    expect(await hypothetical(model, 214)).toMatchObject({
      state: "not_proven", hypotheticalRaiseMm: 214, evidence: "height_bound", revision,
      envelope: { continuous: true, ductBottomMm: 3314, panelTopBoundMm: 3314, verticalGapLowerBoundMm: 0 },
    });
    expect(await hypothetical(model, 215)).toMatchObject({
      state: "separated", hypotheticalRaiseMm: 215, evidence: "height_bound", revision,
      unresolvedPhases: [], phasesChecked: 14,
      envelope: { continuous: true, ductBottomMm: 3315, panelTopBoundMm: 3314, verticalGapLowerBoundMm: 1 },
    });
    const insulated = { ...duct, insulation: { kind: "wrap" as const, thicknessMm: 25 } };
    const diagonal = { ...duct, end: { ...duct.end, y: duct.end.y + 10 } };
    for (const altered of [insulated, diagonal]) {
      expect(await hypothetical({ ...model, elements: { ...model.elements, [duct.id]: altered } }, 300)).toMatchObject({
        state: "not_proven", evidence: "none", envelope: null, phasesChecked: 0, revision,
      });
    }
    const standard = { ...door, values: { ...door.values, "architecture.sectional_lift_type": "standard" } };
    expect(await hypothetical({ ...model, elements: { ...model.elements, [door.id]: standard } }, 300)).toMatchObject({
      state: "not_proven", evidence: "none", phasesChecked: 0, envelope: null,
    });
    expect(model.revision).toBe(revision);
    expect(JSON.stringify(model.elements[duct.id])).toBe(original);
    const one = { ...door, values: { ...door.values, "architecture.sectional_section_count": 1 } };
    const low = { ...duct, start: { ...duct.start, y: 50085, z: 1200 }, end: { ...duct.end, y: 50085, z: 1200 } };
    const trial = { ...model, elements: { ...model.elements, [duct.id]: low, [door.id]: one } };
    // A short modeled rail cannot support the assumed full travel, even
    // when the duct height alone would be enough to rule out contact.
    const short = { ...one, values: { ...one.values, "architecture.keep_out_backroom_mm": 2818 } };
    expect(await read({ ...trial, elements: { ...trial.elements, [door.id]: short, [duct.id]: raised } })).toMatchObject({
      state: "not_proven", evidence: "none", reason: expect.stringContaining("backroom"),
    });
    // Move the fill and the duct together on both sides of the wall. The
    // closed panel centre is 100 + 37.5 - 25 - 25.5 = 87 from the fill axis.
    for (const side of [-1, 1]) {
      const shifted = { ...one, values: { ...one.values, "host.side": side, "opening.fill_offset_mm": -400 * side } };
      const y = 50000 + side * (87 - 400);
      const narrow = { ...low, size: { ...low.size, width: 20 }, start: { ...low.start, y }, end: { ...low.end, y } };
      expect(await read({ ...trial, elements: { ...trial.elements, [duct.id]: narrow, [door.id]: shifted } })).toMatchObject({
        state: "blocked", contact: { phase: 1, panel: "S1 panel" },
      });
    }
    const report = defineScript({
      kind: "report", reads: { all: true }, parameters: {},
      async run(ctx) {
        const result = await workcells.checkSectionalDuct(ctx, one.id, low.id, undefined, "detailed");
        ctx.report("Detailed", { ...result });
      },
    });
    const detailed = await runScript(report, { slice: sliceModel(trial, { all: true }), values: {}, scriptHash: "sha256:garage-detail" });
    expect(detailed.report?.[0]?.value).toMatchObject({
      state: "blocked", search: "detailed", evidence: "interval", contact: { phase: 1, panel: "S1 panel" },
    });
    const elements = { ...model.elements };
    delete elements[duct.id];
    expect(await read({ ...model, elements })).toMatchObject({ state: "not_proven", phasesChecked: 0, contact: null });
  }, 60000);

  it("A-109 checks the selected straight duct after the native mitred elbow cutback, not its authored axis", async () => {
    const { defineScript, runScript, sliceModel, units, workcells } = await import("@permitzip/bim-script");
    const routed = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "route_run", idPrefix: "garage-cutback", levelId: "L1", domain: "duct",
      size: { shape: "rect", width: 600, height: 400 }, elevationMm: 3300, insulation: null,
      system: { id: "garage-cutback-air", kind: "supply_air", name: "Garage cutback trial" },
      fittings: { elbow_rect: { family: "duct.elbow.mitred" } },
      points: [{ x: 107300, y: 53000 }, { x: 107300, y: 51000 }, { x: 110300, y: 51000 }],
    }));
    if (!routed.ok) throw new Error(routed.error.message);
    const selected = routed.model.elements["garage-cutback-s2"];
    if (selected?.kind !== "run_segment") throw new Error("Missing second duct leg");
    const elbow = routed.model.elements[selected.links.start?.elementId ?? ""];
    if (elbow?.kind !== "run_fitting") throw new Error("Missing mitred elbow");
    expect(elbow.family).toBe("duct.elbow.mitred");
    const routedRevision = routed.model.revision, saved = JSON.stringify(selected);
    expect(selected.start.x).toBe(107300); // Authored axis overlaps the panels by 200 mm.
    expect(straightPiece(routed.model.elements, selected)).toMatchObject({
      cutStart: 300, cutEnd: 0, lengthMm: 2700,
      start: { x: 107600, y: 51000, z: 3300 }, end: { x: 110300, y: 51000, z: 3300 },
    });
    const report = async (input: typeof model, ductId = selected.id, raise = 0) => {
      const script = defineScript({
        kind: "report", reads: { all: true }, parameters: {},
        async run(ctx) {
          const answer = await workcells.checkSectionalDuct(ctx, "showcase-ohdoor-door", ductId, units.mm(raise));
          ctx.report("Selected straight duct", { ...answer });
        },
      });
      const output = await runScript(script, { slice: sliceModel(input, { all: true }), values: {}, scriptHash: "sha256:garage-cutback" });
      expect(output).toMatchObject({ kind: "edits", steps: 0, batches: [] });
      return output.report?.[0]?.value;
    };
    // Panel edge x=107500; the straight duct begins at x=107600, 100 mm beyond.
    expect(await report(routed.model)).toMatchObject({
      state: "separated", evidence: "axial_bound", axialGapLowerBoundMm: 100,
      envelope: { verticalGapLowerBoundMm: -214 }, contact: null, phasesChecked: 14, phasesTotal: 14, unresolvedPhases: [],
      reason: expect.stringContaining("Fitting bodies are not checked"),
    });
    // The segment spans both phases, but the elbow was removed before the door was built.
    const demolished = {
      ...routed.model.elements,
      [selected.id]: { ...selected, phaseCreated: "phase-existing" },
      [elbow.id]: { ...elbow, phaseCreated: "phase-existing", phaseDemolished: "phase-new" },
    };
    expect(await report({ ...routed.model, elements: demolished })).toMatchObject({
      state: "not_proven", evidence: "none", phasesChecked: 0, reason: expect.stringContaining("construction phase"),
    });
    // An actual untrimmed route at the same authored endpoints still witnesses contact.
    const bare = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "route_run", idPrefix: "garage-bare", levelId: "L1", domain: "duct",
      size: { shape: "rect", width: 600, height: 400 }, elevationMm: 3300, insulation: null,
      system: { id: "garage-bare-air", kind: "supply_air", name: "Bare control" },
      points: [{ x: 107300, y: 51000 }, { x: 110300, y: 51000 }],
    }));
    if (!bare.ok) throw new Error(bare.error.message);
    expect(await report(bare.model, asElementId("garage-bare-s1"))).toMatchObject({
      state: "blocked", evidence: "point", contact: { phase: 5, panel: "S6 panel" }, unresolvedPhases: [1, 2, 3, 4, 5],
    });
    // A physical cut ending precisely at the panel edge cannot prove a strict gap.
    const edge = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "route_run", idPrefix: "garage-edge", levelId: "L1", domain: "duct",
      size: { shape: "rect", width: 600, height: 400 }, elevationMm: 3300, insulation: null,
      system: { id: "garage-edge-air", kind: "supply_air", name: "Axial edge control" },
      fittings: { elbow_rect: { family: "duct.elbow.mitred" } },
      points: [{ x: 107200, y: 53000 }, { x: 107200, y: 51000 }, { x: 110300, y: 51000 }],
    }));
    if (!edge.ok) throw new Error(edge.error.message);
    expect(await report(edge.model, asElementId("garage-edge-s2"))).toMatchObject({
      state: "not_proven", evidence: "axial_bound", axialGapLowerBoundMm: 0, contact: null, phasesChecked: 14,
    });
    // A missing or unsupported linked fitting cannot silently default to an authored-axis box.
    const broken = { ...routed.model.elements, [elbow.id]: { ...elbow, family: "unresolved-test-family" } };
    expect(await report({ ...routed.model, elements: broken }, selected.id, 300)).toMatchObject({
      state: "not_proven", evidence: "none", envelope: null, phasesChecked: 0, contact: null,
    });
    const missing = { ...routed.model.elements };
    delete missing[elbow.id];
    expect(await report({ ...routed.model, elements: missing }, selected.id, 300)).toMatchObject({
      state: "not_proven", evidence: "none", envelope: null, phasesChecked: 0, contact: null,
    });
    expect(await report(routed.model, elbow.id, 300)).toMatchObject({ state: "not_proven", evidence: "none", contact: null });
    expect(routed.model.revision).toBe(routedRevision);
    expect(JSON.stringify(routed.model.elements[selected.id])).toBe(saved);
  }, 60000);

  it("seeds the A-109 duct 70 mm inside each specified track and 200 mm into the headroom zone", () => {
    const door = model.elements["showcase-ohdoor-door"];
    const duct = model.elements["showcase-ohdoor-duct-s1"];
    const doorType = model.elements["showcase-ohdoor-high-lift"];
    if (door?.kind !== "opening" || duct?.kind !== "run_segment" || duct.size.shape !== "rect" || doorType?.kind !== "element_type") {
      throw new Error("A-109 door, supply duct, or type is missing");
    }
    // The type changed from four to six panels after both doors were placed.
    expect(door.typeId).toBe(doorType.id);
    expect(doorType.values?.["architecture.sectional_section_count"]).toBe(6);
    expect(door.values?.["architecture.sectional_section_count"]).toBeUndefined();
    const control = model.elements["showcase-ohdoor-control"];
    if (control?.kind !== "opening") throw new Error("A-109 needs the unlined OH-2 control");
    expect(control).toMatchObject({ typeId: door.typeId, width: door.width, height: door.height });
    expect(openingCutOf(control, model.elements)).toEqual({ start: 0, end: 0, below: 0, above: 0 });
    expect(openingCutOf(door, model.elements)).toEqual({ start: 40, end: 75, below: 0, above: 90 });
    expect(control.values?.["architecture.sectional_section_count"]).toBeUndefined();
    const manual = model.elements["showcase-ohdoor-manual"];
    if (manual?.kind !== "opening") throw new Error("A-109 needs the OH-3 manual door");
    const parts = classSolidsOf(manual, { elements: model.elements, floorMm: 0 }, activeClassRegistry());
    expect(parts?.filter(p => p.openMotion)).toHaveLength(5);
    expect(parts?.filter(p => p.shape.form === "prism" && p.shape.z1 === 4505)).toHaveLength(2);
    expect(openingKeepOutZones(model, manual).map(z => z.id)).toEqual(["headroom", "sideroom-left", "sideroom-right"]);
    // The A-109 trial duct is isolated from the building's air systems.
    for (const id of ["view-diag-air", "view-diag-hvac-system"]) {
      const view = model.elements[id];
      if (view?.kind !== "view") throw new Error("Missing building air schematic");
      expect(view.props?.diagram?.hints?.hidden).toContain(duct.systemId);
    }
    const zones = openingKeepOutZones(model, door);
    const headroom = zones.find((zone) => zone.id === "headroom");
    if (!headroom) throw new Error("A-109 sectional door has no headroom zone");
    const level = model.elements[duct.levelId];
    if (level?.kind !== "level") throw new Error("A-109 duct level is missing");
    const ductBottomMm = level.elevationMm + duct.start.z - duct.size.height / 2;
    expect(level.id).toBe("L1");
    const body = classSolidsOf(door, { elements: model.elements, floorMm: level.elevationMm }, activeClassRegistry());
    const rails = body?.flatMap(({ shape }) => shape.form === "prism" && shape.z1 === 3275.5
      ? [shape.outline.map(p => p.x)] : []);
    expect(rails).toHaveLength(2);
    const railEnds = body?.flatMap(({ shape }) => shape.form === "prism" && shape.z1 === 3275.5
      ? [Math.max(...shape.outline.map(p => p.y))] : []);
    expect(railEnds).toEqual([52919, 52919]); // Full-open roller reaches 50,100 + 37.5 + 381 + 2,400.
    expect(duct.start.x - Math.max(...(rails?.[0] ?? []))).toBe(70);
    expect(Math.min(...(rails?.[1] ?? [])) - duct.end.x).toBe(70);
    expect(ductBottomMm).toBe(3100);
    expect(headroom.topMm - ductBottomMm).toBe(200);

    // The architectural plan template hides ducts. Prove the two long edges
    // in plan and the two cross-section diagonals are actually on paper.
    const edges = (viewId: string, scale: number, width: number, height: number) =>
      buildViewScene(model, viewId).scene.primitives.filter(p => p.kind === "line"
        && Math.abs(Math.abs(p.a.x - p.b.x) * scale - width) < 0.1
        && Math.abs(Math.abs(p.a.y - p.b.y) * scale - height) < 0.1);
    expect(edges("view-ohdoor-high-lift", 32, 2860, 0)).toHaveLength(2);
    // Both pairs of plan guides run to the same depth as the 3D tracks, regardless of the hole.
    expect(edges("view-ohdoor-high-lift", 32, 0, 2819)).toHaveLength(4);
    expect(edges("view-ohdoor-track-section", 12, duct.size.width, duct.size.height)).toHaveLength(2);
  });

  it("circuits RTU-1, WH-1, EF-1, and interior + exterior luminaires and populates all 6 live diagrams", () => {
    const links = active.filter((el): el is Extract<typeof el, { kind: "service_link" }> => el.kind === "service_link");
    const hasMember = (sourceId: string, elementId: string) =>
      links.some((l) => l.source.elementId === sourceId && l.members.some((m) => m.elementId === elementId));

    expect(hasMember("hp-1", "disc-rtu-1")).toBe(true);
    expect(hasMember("disc-rtu-1", "rtu-1")).toBe(true);
    expect(hasMember("hp-1", "wh-1")).toBe(true);
    expect(hasMember("hp-1", "wp-1")).toBe(true);
    expect(hasMember("lp-1", "disc-ef-1")).toBe(true);
    expect(hasMember("disc-ef-1", "ef-1")).toBe(true);
    expect(model.elements["ckt-lp-ef1"]).toMatchObject({ role: "feeder", source: { positions: [7] } });
    expect(circuitServing(model.elements, "ef-1")?.id).toBe("ckt-disc-ef1");
    expect(circuitTextMismatch(model.elements, "ef-1")).toBeNull();

    const views = active.filter((el): el is Extract<typeof el, { kind: "view" }> => el.kind === "view");
    const view3d = views.find((v) => v.id === "view-3d-hero");
    expect(view3d?.viewType).toBe("three_d");
    expect(view3d?.props?.projection).toBe("perspective");
    expect(view3d?.props?.camera3d?.fovDeg).toBe(40);

    // All 6 live diagrams evaluate richly from the model graph
    for (const vid of ["view-diag-air", "view-oneline", "view-controls", "view-plumb-riser-water", "view-plumb-riser-dwv", "view-plumb-iso"]) {
      const v = views.find((el) => el.id === vid);
      expect(v).toBeDefined();
      const ev = v ? evaluateDiagram(model.elements, v, "imperial") : null;
      expect(ev?.items.length ?? 0).toBeGreaterThan(20);
    }

    // The final model includes separate data center equipment added after placing this viewport.
    const e201 = model.elements["vp-oneline"];
    const oneLine = model.elements["view-oneline"];
    if (e201?.kind !== "viewport" || oneLine?.kind !== "view") throw new Error("Missing E-201 one-line");
    const diagram = evaluateDiagram(model.elements, oneLine, "imperial")!;
    expect(diagram.equipment).toEqual(expect.arrayContaining(["mdp", "hp-1", "t-1", "lp-1", "rtu-1", "rec-tl", "sd-1e", "sd-2d"]));
    const labels = diagram.items.flatMap((item) => item.shape === "text"
      ? (item.note?.paragraphs ?? []).map((p) => p.runs.map((r) => r.text).join(""))
      : []);
    expect(labels).toContain("100A MCB");
    expect(labels).toContain("100A, 80A FUSES");
    expect(diagram.extent.max.x - diagram.extent.min.x).toBeLessThanOrEqual(e201.size.x);
    expect(diagram.extent.max.y - diagram.extent.min.y).toBeLessThanOrEqual(e201.size.y);

    // Discipline & system filters use canonical category and service:<id> keys (resolved through bound View Templates)
    const archL1 = views.find((v) => v.id === "view-plan-l1");
    const archL1Props = archL1 ? resolveViewProps(model.elements, archL1).props : undefined;
    expect(archL1Props?.categoryOverrides?.duct?.visible).toBe(false);
    expect(archL1Props?.categoryOverrides?.lighting_fixtures?.visible).toBe(false);

    const powerL1 = views.find((v) => v.id === "view-elec-power");
    const powerL1Props = powerL1 ? resolveViewProps(model.elements, powerL1).props : undefined;
    expect(powerL1Props?.categoryOverrides?.["electrical.lighting_control"]?.visible).toBe(false);

    const lightingL1 = views.find((v) => v.id === "view-elec-ltg");
    const lightingL1Props = lightingL1 ? resolveViewProps(model.elements, lightingL1).props : undefined;
    expect(lightingL1Props?.categoryOverrides?.["electrical.receptacle"]?.visible).toBe(false);

    const waterL1 = views.find((v) => v.id === "view-plumb-water-l1");
    const waterL1Props = waterL1 ? resolveViewProps(model.elements, waterL1).props : undefined;
    expect(waterL1Props?.categoryOverrides?.["service:sanitary"]?.visible).toBe(false);
    expect(waterL1Props?.categoryOverrides?.["service:vent"]?.visible).toBe(false);

    const dwvL1 = views.find((v) => v.id === "view-plumb-dwv-l1");
    const dwvL1Props = dwvL1 ? resolveViewProps(model.elements, dwvL1).props : undefined;
    expect(dwvL1Props?.categoryOverrides?.["service:domestic_cold_water"]?.visible).toBe(false);
    expect(dwvL1Props?.categoryOverrides?.["service:domestic_hot_water"]?.visible).toBe(false);

    // Exterior water meter (MTR-1) and sanitary manhole (MH-1) keep >= 5'-0" IPC 603.2 separation; FCO-1 extends via parametric riser_height
    const mtr = model.elements["mtr-1"];
    const mh = model.elements["mh-1"];
    const fco = model.elements["fco-1"];
    expect(mtr?.kind).toBe("part");
    expect(mh?.kind).toBe("part");
    expect(fco?.kind).toBe("part");
    if (mtr?.kind === "part" && mh?.kind === "part") {
      expect(Math.hypot(mtr.position.x - mh.position.x, mtr.position.y - mh.position.y)).toBeGreaterThanOrEqual(1524);
    }
    if (fco?.kind === "part") {
      expect(Number(fco.values?.riser_height ?? 0)).toBeGreaterThanOrEqual(450);
    }
  });

  it("E-201 prints live outage and emergency supply results from the electrical reads", () => {
    const check = (m: typeof model) => {
      const link = m.elements["fdr-hp1"];
      if (link?.kind !== "service_link") throw new Error("Missing HP-1 feeder");
      const outage = outageFrom(m.elements, { linkId: link.id });
      if (!outage) throw new Error("No outage result");
      const { lifeSafety } = standbyReport(m.elements, null);
      const text = buildSheetSceneFor(m, "sheet-e201", { projectName: "Showcase" }).primitives
        .flatMap((p) => p.kind === "text" ? [p.text] : []).join(" ").replace(/\u00a0/g, " ");
      expect(text).toContain(`${outage.lost.length} loads lost, ${outage.rooms.length} rooms affected, ${outage.held.length} held`);
      expect(text).toContain(" / 1 declared / ");
      expect(text).toContain("3 generators, 4 UPS");
      expect(text).toContain(`${lifeSafety.traced} traced, ${lifeSafety.onOwnBattery} on battery, ${lifeSafety.findings.length} untraced`);
      return { outage, lifeSafety };
    };
    const before = check(model);
    const fixture = before.outage.lost.find((p) => p.category === "lighting_fixture");
    const lamp = fixture && model.elements[fixture.id];
    if (lamp?.kind !== "part") throw new Error("No ordinary fixture on HP-1");
    const after = check({ ...model, elements: { ...model.elements, [lamp.id]: { ...lamp, values: { ...lamp.values, "electrical.emergency_mode": "battery_pack" } } } });
    expect(after.outage.lost).toHaveLength(before.outage.lost.length - 1);
    expect(after.lifeSafety.onOwnBattery).toBe(before.lifeSafety.onOwnBattery + 1);
  });

  it("E-102 names the LP-1 branch carrying both 50 VA gallery heads", () => {
    const loads = ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(model, { panel: "LP-1", nec_edition: "2023" }) as { links: { linkId: string }[] };
    const track = loads.links.find((link) => link.linkId === "ckt-lp-track");
    expect(track).toMatchObject({ positions: [23], inventory: { va: 100 } });
    expect(track).not.toHaveProperty("incomplete");
    const scene = buildSheetSceneFor(model, "sheet-e102", { projectName: "MutinyBIM Showcase" });
    const note = scene.textBlocks?.find((block) => block.itemId === "gallery-note");
    const printed = note?.layout.lines.map((line) => line.pieces.map((piece) => piece.text).join("").trim()).join(" ");
    expect(printed).toContain("LP-1 circuit 23 feeds TR-1");
  });

  it("E-204 shows panel HP-1 under two registered demand rule sets: same connected load, different demand (#1098)", () => {
    const rulesOf = (viewId: string) => {
      const view = model.elements[viewId];
      return view?.kind === "view" ? (view.props as { formSchedule?: { elementId?: string; rules?: string } }).formSchedule : undefined;
    };
    expect(rulesOf("view-sched-hp1-demand-standard")).toMatchObject({ elementId: "hp-1", rules: "nec-2023" });
    expect(rulesOf("view-sched-hp1-demand-hospital")).toMatchObject({ elementId: "hp-1", rules: "nec-2023-hospital" });
    const loads = (occupancy?: string) =>
      ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(model, { panel: "HP-1", nec_edition: "2023", ...(occupancy ? { occupancy } : {}) }) as { rules: { id: string }; demand: { connectedVa: number; demandVa: number } };
    const standard = loads();
    const hospital = loads("hospital");
    expect(standard.rules.id).toBe("nec-2023");
    expect(hospital.rules.id).toBe("nec-2023-hospital");
    expect(hospital.demand.connectedVa).toBe(standard.demand.connectedVa);
    expect(hospital.demand.demandVa).toBeLessThan(standard.demand.demandVa);
    // The third schedule names a profile saved in the project; its override and reason travel with the model.
    expect(rulesOf("view-sched-hp1-demand-project")).toMatchObject({ elementId: "hp-1", rules: "showcase.hp1-lighting-controls" });
    const project = ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(model, { panel: "HP-1", profile: "showcase.hp1-lighting-controls" }) as typeof standard & { demand: { lines: { key: string; cite: string[] }[] } };
    expect(project.rules.id).toBe("showcase.hp1-lighting-controls");
    expect(project.demand.connectedVa).toBe(standard.demand.connectedVa);
    expect(project.demand.demandVa).toBeLessThan(standard.demand.demandVa);
    expect(project.demand.demandVa).toBeGreaterThan(hospital.demand.demandVa);
    expect(project.demand.lines.find((l) => l.key === "lighting")!.cite.join(" ")).toContain("not a code value");
    const printed = evaluateFormSchedule(model, { kind: "panel", elementId: "hp-1", template: builtinFormTemplate("panel"), rules: "showcase.hp1-lighting-controls" });
    expect(printed.footer).toBe("Demand: Showcase project profile: lighting controls");
    // LP-1 names its own profile with a reason: its E-101 schedule (which stores nec-2023) prints both, and the figures are unchanged.
    const lp1 = evaluateFormSchedule(model, { kind: "panel", elementId: "lp-1", template: builtinFormTemplate("panel"), rules: "nec-2023" });
    expect(lp1.footer).toBe("Demand: Showcase project profile: receptacles at 100%. Set on LP-1: Showcase example: studio bench receptacles run together");
    const lp1Loads = ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(model, { panel: "LP-1", nec_edition: "2023" }) as typeof standard;
    const lp1Standard = ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(model, { panel: "LP-1", nec_edition: "2023", method: "standard" }) as typeof standard;
    expect(lp1Loads.rules.id).toBe("showcase.lp1-receptacles");
    expect(lp1Standard.rules.id).toBe("nec-2023");
    expect(lp1Loads.demand.demandVa).toBeCloseTo(lp1Standard.demand.demandVa, 6);
    const scene = buildSheetSceneFor(model, "sheet-e204", { projectName: "MutinyBIM Showcase" });
    expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(1);
    // What a person reads on the printed sheets: each schedule's Demand line and the inventory-only comparison.
    const printedDemandLines = (sheetScene: typeof scene) =>
      sheetScene.primitives.flatMap((p) => (p.kind === "text" && p.text.startsWith("Demand:") ? [p] : []));
    const e204Lines = printedDemandLines(scene);
    expect(e204Lines.map((p) => p.text).sort()).toEqual(["Demand: NEC 2023 Article 220", "Demand: NEC 2023 Article 220 (hospital lighting)", "Demand: Showcase project profile: lighting controls"]);
    const e101Lines = printedDemandLines(buildSheetSceneFor(model, "sheet-e101", { projectName: "MutinyBIM Showcase" }));
    expect(e101Lines.map((p) => p.text)).toContain(lp1.footer);
    for (const line of [...e204Lines, ...e101Lines]) {
      expect(line.size).toBeGreaterThanOrEqual(1.5);
      expect(line.at.x).toBeGreaterThan(0);
      expect(line.at.x).toBeLessThan(scene.paper.x);
      expect(line.at.y).toBeGreaterThan(0);
      expect(line.at.y).toBeLessThan(scene.paper.y);
    }
    // The shared rule's words for a recorded code that isn't the NEC (#1512), while the Showcase itself stays on the NEC.
    expect(JSON.stringify(model.elements["note-e204-recorded-code"])).toContain("This project's electrical code is I.S. 10101 2020. MutinyBIM has no tables for it.");
    expect(modelCodeOutsideNec(model)).toBeNull();
    const note = model.elements["note-e204-demand-profiles"];
    const noteText = JSON.stringify(note);
    expect(noteText).toContain("All four schedules read panel HP-1");
    expect(noteText).toContain("A misspelled option or profile field is refused by name.");
    expect(scene.primitives.some((p) => p.kind === "text" && p.text.includes("Inventory only"))).toBe(true);
    expect(scene.primitives.some((p) => p.kind === "text" && p.text.includes("INVENTORY SUBTOTAL"))).toBe(true);
    expect(noteText).not.toContain("Both schedules");

    // Sheet E-210 compares a schedule following the model's recorded NEC 2023 with one pinned to NEC 2020 (#1098).
    expect(rulesOf("view-sched-hp1-following")).toMatchObject({ elementId: "hp-1" });
    expect(rulesOf("view-sched-hp1-following")?.rules).toBeUndefined();
    expect(rulesOf("view-sched-hp1-pinned-2020")).toMatchObject({ elementId: "hp-1", rules: "nec-2020" });
    const following = evaluateFormSchedule(model, { kind: "panel", elementId: "hp-1", template: builtinFormTemplate("panel") });
    const pinned2020 = evaluateFormSchedule(model, { kind: "panel", elementId: "hp-1", template: builtinFormTemplate("panel"), rules: "nec-2020" });
    expect(following.footer).toBe("Demand: NEC 2023 Article 220");
    expect(pinned2020.footer).toBe("Demand: NEC 2020 Article 220. Run under NEC 2020. The project is NEC 2023.");
    const e210Scene = buildSheetSceneFor(model, "sheet-e210-demand-code-follow", { projectName: "MutinyBIM Showcase" });
    const e210DemandLines = printedDemandLines(e210Scene);
    expect(e210DemandLines.map((p) => p.text).sort()).toEqual([
      "Demand: NEC 2020 Article 220. Run under NEC 2020. The project is NEC 2023.",
      "Demand: NEC 2023 Article 220",
    ]);
    for (const line of e210DemandLines) {
      expect(line.at.x).toBeGreaterThan(0);
      expect(line.at.x).toBeLessThan(e210Scene.paper.x);
      expect(line.at.y).toBeGreaterThan(0);
      expect(line.at.y).toBeLessThan(e210Scene.paper.y);
    }
  });

  it("places A-1263's wall opening from the DXF line on A-OPENING, records its review with interface request and owners, and refuses the wall face and the arc", () => {
    const opening = model.elements["a1263-opening"];
    if (opening?.kind !== "opening") throw new Error("Missing A-1263 opening");
    // 1100 mm wide and centred 2950 mm along: the A-OPENING line from 2400 to 3500 mm, not a typed size.
    expect(opening).toMatchObject({ openingType: "opening", hostId: "a1263-wall", mark: "OP-1", offset: 2950, width: 1100, height: 1100 });
    expect(opening.values).toMatchObject({ "opening.cad_underlay": "a1263-arch-dxf", "opening.cad_layer": "A-OPENING",
      "opening.cad_line": "2400,0 3500,0" });
    expect(model.elements["a1263-not-placed"]).toBeUndefined();
    const reviewSchedule = openingReviewSchedule(model, ["a1263-arch-dxf"]);
    expect(reviewSchedule.accepted).toContainEqual(expect.objectContaining({
      reviewId: "a1263-opening-review",
      openingId: "a1263-opening",
      owner: "Architecture",
      sleeveOwner: "Mechanical contractor",
      firestopOwner: "Firestop subcontractor",
      interfaceRequest: expect.objectContaining({
        equipmentId: "a1263-ahu",
        widthMm: 1100,
        heightMm: 1100,
        diameterMm: null,
        toleranceMm: 25,
      }),
    }));
    const sheet = active.find((el) => el.kind === "sheet" && el.number === "A-1263");
    if (!sheet) throw new Error("Missing A-1263");
    const svg = sceneToSvg(buildSheetSceneFor(model, sheet.id, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain(drawingCaps("Placed: OP-1, 1100 mm wide"));
    expect(svg).toContain(drawingCaps("which is not one of the named opening layers"));
    // Long lines and table cells wrap across SVG text runs when the drawing prints in capitals.
    const printed = flat(svg);
    expect(printed).toContain(drawingCaps("Mechanical contractor"));
    expect(printed).toContain(drawingCaps("Firestop subcontractor"));
    expect(printed).toContain(drawingCaps("Reviewed openings — interface & ownership"));
    expect(printed).toContain(drawingCaps("as an arc or polyline does"));
    expect(printed).toContain(drawingCaps("Not placed, one chord of the arc on A-OPENING: The line continues into another line on an opening layer, as an arc or polyline does. Only a single straight line places an opening."));
    expect(sheetProof(model, sheet.id, { projectName: "Showcase" }).findings).toHaveLength(0);
  });

  it("renders all expected sheets cleanly with resolved callouts and passing normal + egress photometrics", () => {
    const sheets = active.filter((el): el is Extract<typeof el, { kind: "sheet" }> => el.kind === "sheet");
    const sweepPrecisionSheet = "A-1187";
    const doorHoleSheet = "A-1098";
    const storefrontSheet = "A-1111";
    const mullionSheet = "A-1112";
    const glassSheet = "A-1113";
    const storefrontInWallSheet = "A-1114";
    const wetAreaSheet = "A-1183";
    const wallOpeningSheet = "M-211";
    const pathReviewSheet = "C-149";
    const regionSheet = "G-907";
    const firestopSheet = "A-1179";
    const connectorSheet = "M-210";
    const hostReviewSheet = "A-1175";
    expect(sheets.map((s) => s.number).sort()).toEqual([
      "A-101",
      "A-102",
      "A-103",
      "A-104",
      "A-105",
      "A-106",
      "A-107",
      "A-1076",
      "A-1077",
      "A-1080",
      "A-1081",
      "A-1082",
      "A-109",
      "A-1090",
      "A-1093",
      "A-1095",
      "A-1096",
      "A-1097",
      "A-1099",
      "A-1100",
      "A-1101",
      "A-1102",
      "A-1103",
      "A-1104",
      "A-1105",
      "A-1106",
      "A-1108",
      "A-1109",
      "A-1110",
      "A-1115",
      "A-1154",
      "A-1116",
      "A-1131",
      "A-1132",
      "A-1134",
      "A-1150",
      "A-1156",
      "A-1147",
      "A-1135",
      "A-1136",
      "A-1137",
      "A-1141",
      "A-1143",
      "A-1152",
      "A-1158",
      "A-1160",
      "A-1162",
      "A-1159",
      "A-1165",
      "A-1170",
      "A-1171",
      "A-1172",
      "A-1173",
      "A-1191",
      "A-1176",
      "A-1177",
      "A-1181",
      "A-1185",
      "A-1190",
      "A-1260",
      "A-1263",
      "A-151",
      "A-201",
      "A-202",
      "A-203",
      "A-204",
      "A-205",
      "A-206",
      "A-207",
      "A-208",
      "A-301",
      "A-302",
      "A-501",
      "A-601",
      "A-602",
      "BA-101",
      "BA-102",
      "BA-103",
      "BA-104",
      "BA-105",
      "BA-201",
      "BA-202",
      "BA-203",
      "BA-204",
      "BA-205",
      "BA-206",
      "C-001",
      "C-100",
      "C-101",
      "C-102",
      "C-103",
      "C-104",
      "C-105",
      "C-106",
      "C-107",
      "C-108",
      "C-109",
      "C-110",
      "C-111",
      "C-112",
      "C-114",
      "C-116",
      "C-118",
      "C-117",
      "C-120",
      "C-124",
      "C-121",
      "C-123",
      "C-126",
      "C-128",
      "C-129",
      "C-131",
      "C-133",
      "C-134",
      "C-135",
      "C-136",
      "C-138",
      "C-140",
      "C-141",
      "C-142",
      "C-143",
      pathReviewSheet,
      "C-301",
      "C-302",
      "C-303",
      "E-001",
      "E-101",
      "E-102",
      "E-104",
      "E-105",
      "E-106",
      "E-152",
      "E-153",
      "E-154",
      "E-155",
      "E-162",
      "E-170",
      "E-201",
      "E-202",
      "E-203",
      "E-204",
      "E-205",
      "E-206",
      "E-207",
      "E-208",
      "E-209",
      "E-210",
      "E-943",
      "FP-601",
      "FP-602",
      "FP-604",
      "FP-606",
      "FP-607",
      "FP-609",
      "FP-611",
      "FP-612",
      "FP-613",
      "FP-614",
      "FP-615",
      "G-011",
      "G-012",
      "G-019",
      "G-023",
      "G-024",
      "G-025",
      "G-026",
      "G-027",
      "G-028",
      "G-029",
      "G-030",
      "G-031",
      "G-032",
      "G-033",
      "G-034",
      "G-035",
      "G-036",
      "G-038",
      "G-057",
      "G-058",
      "G-059",
      "G-061",
      "G-063",
      "G-075",
      "G-112",
      "G-439",
      "G-440",
      "G-441",
      "G-442",
      "G-443",
      "G-444",
      "G-445",
      "G-446",
      "G-447",
      "G-448",
      "G-449",
      "G-450",
      "G-451",
      "G-452",
      "G-453",
      "G-454",
      "G-455",
      "G-456",
      "G-457",
      "G-458",
      "G-459",
      "G-460",
      "G-461",
      "G-462",
      "G-463",
      "G-464",
      "G-465",
      "G-466",
      "G-467",
      "G-468",
      "G-469",
      "G-470",
      "G-471",
      "G-472",
      "G-473",
      "G-474",
      "G-475",
      "G-476",
      "G-477",
      "G-478",
      "G-479",
      "G-499",
      "G-700",
      "G-704",
      "G-705",
      "G-706",
      "G-707",
      "G-708",
      "G-709",
      "G-710",
      "G-711",
      "G-712",
      "G-713",
      "G-721",
      "G-731",
      "G-901",
      "G-902",
      "G-903",
      "G-904",
      "G-905",
      "G-906",
      "G-908",
      "G-909",
      "G-910",
      "G-911",
      "G-912",
      "G-913",
      "G-914",
      "G-916",
      "G-917",
      "G-918",
      "G-919",
      "G-920",
      "G-921",
      "G-922",
      "G-923",
      "G-924",
      "G-925",
      "G-926",
      "G-927",
      "G-928",
      "G-929",
      "G-930",
      "G-931",
      "G-932",
      "G-933",
      "G-934",
      "G-935",
      "G-937",
      "G-938",
      "G-939",
      "G-940",
      "G-941",
      "G-942",
      "G-943",
      "G-944",
      "G-945",
      "G-946",
      "G-947",
      "G-948",
      "G-949",
      "G-950",
      "G-951",
      "G-952",
      "G-953",
      "G-954",
      "G-955",
      "G-956",
      "G-957",
      "G-958",
      "G-959",
      "G-960",
      "G-962",
      "G-963",
      "G-964",
      "G-965",
      "G-967",
      "G-968",
      "G-972",
      "G-970",
      "G-971",
      "G-975",
      "G-977",
      "G-978",
      "G-979",
      "G-980",
      "G-982",
      "G-984",
      "G-985",
      "G-986",
      "G-987",
      "G-988",
      "G-990",
      "G-995",
      "G-997",
      "M-101",
      "M-152",
      "M-153",
      "M-154",
      "M-155",
      "M-156",
      "M-157",
      "M-201",
      "M-202",
      "M-203",
      "M-204",
      "M-205",
      "M-206",
      "M-207",
      "M-208",
      "M-209",
      "M-212",
      "M-213",
      "M-214",
      "M-215",
      "M-216",
      "M-217",
      "M-218",
      "M-219",
      "M-220",
      "M-221",
      "M-223",
      "M-224",
      "M-301",
      "M-302",
      "M-303",
      "M-304",
      "M-305",
      "M-306",
      "M-307",
      "M-308",
      "M-309",
      "M-310",
      "M-311",
      "M-312",
      "M-313",
      "M-314",
      "M-315",
      "M-316",
      "M-317",
      "M-318",
      "M-319",
      "M-320",
      "M-321",
      "M-322",
      "M-330",
      "M-401",
      "M-402",
      "M-403",
      "M-404",
      "M-405",
      "M-406",
      "M-407",
      "M-407R",
      "M-408",
      "M-409",
      "M-410",
      "M-501",
      "M-620",
      "M-621",
      "M-622",
      "M-701",
      "M-710",
      "M-713",
      "M-715",
      "M-720",
      "M-730",
      "M-794",
      "P-001",
      "P-101",
      "P-102",
      "P-103",
      "P-104",
      "P-105",
      "P-106",
      "P-107",
      "P-108",
      "P-109",
      "P-110",
      "P-111",
      "P-112",
      "P-113",
      "P-114",
      "P-115",
      "P-116",
      "P-117",
      "P-118",
      "P-119",
      "P-120",
      "P-131",
      "P-132",
      "P-133",
      "P-134",
      "P-135",
      "P-140",
      "P-146",
      "P-147",
      "P-148",
      "P-149",
      "P-150",
      "P-151",
      "P-152",
      "P-153",
      "P-155",
      "P-156",
      "P-157",
      "P-158",
      "P-159",
      "P-160",
      "P-161",
      "P-162",
      "P-163",
      "P-164",
      "P-165",
      "P-167",
      "P-171",
      "P-501",
      "Q-001",
      "Q-005",
      "Q-211",
      "S-002",
      "S-101",
      "S-102",
      "S-103",
      "S-110",
      "S-151",
      "S-201",
      "S-202",
      "S-301",
      "S-501",
      "S-502",
      "S-503",
      "S-504",
      "S-505",
      "S-506",
      "S-507",
      "S-508",
      "S-509",
      "S-510",
      "S-514",
      "S-520",
      "S-521",
      "S-522",
      "S-523",
      "S-524",
      "S-525",
      "S-526",
      "S-527",
      "S-528",
      "S-529",
      "S-530",
      "S-531",
      "S-532",
      "S-533",
      "S-534",
      "S-535",
      "S-536",
      "S-537",
      "S-538",
      "S-539",
      "S-540",
      "S-541",
      "S-542",
      "S-543",
      "S-544",
      "S-545",
      "S-601",
      "S-602",
      "S-603",
      "S-604",
      "S-605",
      "S-606",
      "S-607",
      "S-608",
      "S-609",
      "S-610",
      "S-611",
      "S-612",
      "S-613",
      "S-614",
      "S-615",
      "S-616",
      "S-617",
      "S-618",
      "S-622",
      "S-623",
      "S-624",
      "S-625",
      "S-620",
      "S-621",
      "S-626",
      "S-627",
      "S-628",
      "S-631",
      "S-632",
      "S-633",
      "S-629",
      "S-630",
      "S-634",
      "S-635",
      "S-636",
      "S-637",
      "S-638",
      "S-639",
      "S-640",
      "S-641",
      "S-642",
      "S-643",
      "S-644",
      "S-645",
      "S-646",
      "S-647",
      "S-648",
      "S-649",
      "S-650",
      "S-651",
      "S-652",
      "S-653",
      "S-654",
      "S-655",
      "S-656",
      "S-657",
      "S-658",
      "S-659",
      "S-660",
      "S-661",
      "S-701",
      "S-702",
      "S-703",
      "S-704",
      "S-705",
      sweepPrecisionSheet,
      "A-1195",
      doorHoleSheet,
      storefrontSheet,
      mullionSheet,
      glassSheet,
      storefrontInWallSheet,
      "A-1117",
      "A-1118",
      "A-1120",
      "A-1125",
      "A-1130",
      "A-1140",
      "S-552",
      wetAreaSheet,
      wallOpeningSheet,
      regionSheet,
      connectorSheet,
      hostReviewSheet,
      firestopSheet,
    ].sort());

    // The building's lit rooms and spaces: G-916's imported rooms and G-940's risk-report rooms stand apart, off the site, with no fixtures.
    const imported = new Set<string>([...Object.values(IFC_ROOM_IDS), ...Object.values(RISK_REPORT_ROOMS)]);
    // A return plenum has no workplane. Request only lit spaces so a missing grid still fails this check.
    const lit = Object.values(model.elements).filter((e) =>
      (e.kind === "room" || (e.kind === "space" && spaceRoleOf(e) !== "plenum")) && !imported.has(e.id),
    ).map((e) => e.id);
    const normal = evaluateNormalPhotometrics(model, { gridSpacingFt: 2, interReflectance: true, spaceIds: lit });
    expect(normal.spaces.length).toBe(23); // 21 spaces + architect rooms Stair 1 and Roof Mechanical; the M-309 plenum is no room to light
    expect(normal.failingSpaces).toBe(0);
    expect(normal.pass).toBe(true);

    const egress = evaluateEgressPhotometrics(model, { gridSpacingFt: 2, workplaneHeightIn: 0 });
    expect(egress.paths.length).toBeGreaterThanOrEqual(4);
    expect(egress.paths.find(p => p.pathId === "egress_stair:a1118-existing-stair")).toMatchObject({ passInitial: true, pass90Min: true });
    expect(egress.passInitial).toBe(true);
    expect(egress.pass90Min).toBe(true);
    expect(egress.pass).toBe(true);

    for (const sh of sheets) {
      const scene = buildSheetSceneFor(model, sh.id, { projectName: "MutinyBIM Showcase" });
      if (sh.number === "FP-601") {
        const labels = scene.primitives.flatMap(p => p.kind === "text" ? [p.text] : []);
        expect(labels).toEqual(expect.arrayContaining(["FP601-1", "14.82", "Unrated", "N/A"]));
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-602") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["FP602-A", "14.82", "FP602-B", "17.71", "35.418 gpm at 14.356 psi", "Tee losses omitted", "No supply or compliance assessment"])
          expect(plan).toContain(drawingCaps(label));
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-606") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["T606-A", "T606-B", "t606-valve", "t606-size-f1", "t606-size-f2", "t606-arm-f1", "Synthetic S1"])
          expect(plan).toContain(drawingCaps(label));
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-615") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["AS MODELED", "T606-A-type", "T606-B-type", "ex-fp606", "raises one type by 1 psi", "Study only"])
          expect(plan).toContain(drawingCaps(label));
        expect(plan).not.toContain(drawingCaps("Unknown"));
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-607") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["FP607-A", "FP607-B", "fp607-valve", "fp607-size-f1", "fp607-size-f2", "Tee losses omitted", "No supply or compliance assessment"])
          expect(plan).toContain(drawingCaps(label));
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-609") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["FP609-A", "FP609-B", "35.632 gpm at 14.761 psi", "37.381 psi available", "22.620 psi margin", "No extrapolation"])
          expect(plan).toContain(drawingCaps(label));
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-611") {
        const labels = scene.primitives.flatMap(p => p.kind === "text" ? [p.text] : []);
        for (const mark of ["SP-1", "SP-2", "SP-3", "SP-4"]) expect(labels).toContain(mark);
      } else if (sh.number === "FP-613") {
        const ink = (viewId: string, id: string) => elementInkIn(model, model.elements[viewId] as ViewElement, model.elements[id]!);
        expect(["fp613-evac", "fp613-co"].map((id) => ink("view-fp613-grey", id).rule)).toEqual(["discipline", "discipline"]);
        expect(["fp613-evac", "fp613-co"].map((id) => ink("view-fp613-ink", id).rule)).toEqual(["full_ink", "discipline"]);
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-612") {
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
        const metric = { ...model, settings: { ...model.settings, unitSystem: "metric" as const } };
        const svg = sceneToSvg(buildSheetSceneFor(metric, sh.id, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
        for (const label of ["DN40", "DN50"]) expect(svg).toContain(label);
        expect(sheetProof(metric, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-614") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["PRESSURE MARGIN (PASS)", "PRESSURE MARGIN (FAIL)", "H3 (16.61 OF 18.00 gpm)"]) expect(plan).toContain(label);
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
        const metric = { ...model, settings: { ...model.settings, unitSystem: "metric" as const } };
        const svg = sceneToSvg(buildSheetSceneFor(metric, sh.id, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
        for (const label of ["DN25", "H3 (62.87 OF 68.14 L/min)", "PRESSURE MARGIN (PASS)", "PRESSURE MARGIN (FAIL)"]) expect(svg).toContain(label);
        expect(sheetProof(metric, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "FP-604") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["FP604-A", "FP604-B", "35.632 gpm at 14.761 psi", "MAIN", "BRANCH", "K = 0.35", "K = 1.25", "No supply or compliance assessment"])
          expect(plan).toContain(drawingCaps(label));
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "G-059") {
        const plan = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const mark of ["LOAD-01", "D-01", "B-01", "G-01"]) expect(plan).toContain(mark);
        expect(plan).toContain("INSPECT DECISION");
      } else if (sh.number === "S-605") {
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("SECONDARY BEAMS FRAME INTO G1");
        expect(scene.primitives.length).toBeGreaterThan(20);
      } else if (sh.number === "G-058") {
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThan(0);
      } else if (sh.number === "G-030") {
        const view = model.elements["view-g030-generic-import"];
        if (view?.kind !== "view") throw new Error("Missing generic import view");
        const visible = new Set(visibleViewLevelElements(model, view).map((el) => el.id as string));
        expect(visible.has("g030-generic-proxy")).toBe(true);
        expect(visible.has("g030-explicit-rtu")).toBe(false);
        const other = model.elements["view-g030-equipment"];
        if (other?.kind !== "view") throw new Error("Missing equipment comparison view");
        const equipment = visibleViewLevelElements(model, other).map((el) => el.id);
        expect(equipment).toContain("g030-explicit-rtu");
        expect(equipment).not.toContain("g030-generic-proxy");
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("GENERIC IMPORTS STAY OUT OF THE EQUIPMENT CATEGORY");
      } else if (sh.number === "G-057") {
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(1);
        const elevation = model.elements["view-g057-hall"];
        if (elevation?.kind !== "view") throw new Error("Missing regenerated hall elevation");
        expect(sh.viewIds).toContain(elevation.id);
        expect(model.elements["asset-candidate:propagation-hall-member-axis"]).toMatchObject({ kind: "part", offsetMm: 3000 });
        expect(model.elements["asset-candidate:propagation-hall-member-leg"]).toMatchObject({ kind: "part", offsetMm: 0 });
        // The basis's notched floor and shed roof are native, from grid stations, not drawn lines.
        const floor = model.elements["propagation-hall-envelope-floor"], roof = model.elements["propagation-hall-envelope-cover"];
        expect(floor).toMatchObject({ kind: "slab", thickness: 150 });
        expect(floor?.kind === "slab" ? floor.outline : []).toHaveLength(6);
        expect(roof).toMatchObject({ kind: "architecture.roof", values: expect.objectContaining({ "architecture.roof_form": "shed", "architecture.slope_rise": 0.05, "architecture.base_offset_mm": 3400 }) });
        // The east bay's gable is two native shed planes from one declared cover, rising from opposite eaves to YM.
        for (const [plane, direction] of [["south", 90], ["north", 270]] as const) {
          expect(model.elements[`propagation-hall-envelope-east-gable-plane-${plane}`]).toMatchObject({ kind: "architecture.roof",
            values: expect.objectContaining({ "architecture.roof_form": "shed", "architecture.slope_rise": 0.15, "architecture.slope_direction_deg": direction, "architecture.base_offset_mm": 3400 }) });
        }
        expect(model.elements["propagation-hall-envelope-east-gable"]).toBeUndefined();
        // Perimeter envelope walls follow the west shed slope and east gable eave natively.
        const westSloped = model.elements["propagation-hall-wall-west-shell-edge-0"];
        expect(westSloped).toMatchObject({ kind: "wall", thickness: 200 });
        if (westSloped?.kind === "wall") expect(westSloped.bodyProfile).toEqual([{ atMm: 0, baseMm: 100, topMm: 3400 }, { atMm: 6000, baseMm: 100, topMm: 3700 }]);
        expect(model.elements["propagation-hall-wall-west-eave-edge-5"]).toMatchObject({ kind: "wall", thickness: 200, height: 3300 });
        expect(model.elements["propagation-hall-wall-east-shell-edge-0"]).toMatchObject({ kind: "wall", thickness: 200, height: 3300 });
        // The revised line rises 50 mm over 12 m, or 2 mm over 480 mm on paper.
        // A bounds box, the original descending grade or a text-only sheet all fail.
        expect(scene.primitives.some((p) => p.kind === "line" && Math.abs(Math.abs(p.b.x - p.a.x) - 480) < 0.01 &&
          Math.abs((p.b.y - p.a.y) * Math.sign(p.b.x - p.a.x) + 2) < 0.01)).toBe(true);
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
      } else if (sh.number === "E-001") {
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(2);
      } else if (sh.number === "M-152" || sh.number === "A-151" || sh.number === "S-151" || sh.number === "E-152" || sh.number === "G-905") {
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(1);
      } else if (sh.number === "G-023" || sh.number === "G-024" || sh.number === "G-025" || sh.number === "G-027" || sh.number === "G-034" || sh.number === "G-700" || sh.number === "G-903" || sh.number === "G-904" || sh.number === "G-908" || sh.number === "Q-001" || sh.number === "Q-005") {
        // Drawing-control and review notes sheets: text, title block and selected viewports only.
        expect((scene.textBlocks?.length ?? 0) + scene.primitives.length).toBeGreaterThanOrEqual(1);
      } else if (sh.number === "G-704") {
        expect(scene.textBlocks).toHaveLength(1);
      } else if (sh.number === "G-026" || sh.number === "G-721" || sh.number === "G-901" || sh.number === "G-902") {
        // Expanded into bordered CAD table primitives (plus live graphical plan viewports on G-721 and G-901)
        expect(scene.primitives.length).toBeGreaterThan(60);
      } else if (sh.number === "G-705" || sh.number === "G-706" || sh.number === "G-707" || sh.number === "G-708" || sh.number === "G-709" || sh.number === "G-710" || sh.number === "G-711" || sh.number === "G-712" || sh.number === "G-713" || sh.number === "G-731") {
        expect(scene.textBlocks).toHaveLength(1);
        if (sh.number === "G-711") {
          const guide = sceneToSvg(scene).replace(/\u00a0/g, " ");
          expect(guide).toContain("TARGET REQUIRES PASSING CHECKS");
          expect(guide).not.toContain("NEVER BLOCK THE MERGE");
        }
      } else if (sh.number === regionSheet) {
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(1);
      } else if (sh.number === "G-439") {
        expect(scene.primitives.length).toBeGreaterThanOrEqual(10);
        const svg = sceneToSvg(scene);
        expect(svg).toContain("ATAN2(1, 1) = 45°");
        expect(svg).toContain("ATAN2(1, -1) = 135°");
      } else if (sh.number === "G-440") {
        // Saved slider proof: one small plan of the rail, shuttle and post.
        expect(scene.primitives.length).toBeGreaterThanOrEqual(40);
        const svg = sceneToSvg(scene);
        for (const mark of ["RAIL-1", "SHUTTLE-1", "POST-1"]) expect(svg).toContain(mark);
      } else if (sh.number === "G-441") {
        // The play yard, in 3D and in plan. Each part can be used while walking.
        const svg = sceneToSvg(scene);
        for (const mark of ["PLAY-1", "PLAY-2", "PLAY-3", "PLAY-4", "PLAY-5"]) expect(svg).toContain(mark);
        for (const id of ["trampoline", "panel", "button", "gate"]) {
          const type = model.elements[`showcase-play-${id}-type`];
          expect(type?.kind === "part_type" ? playInteractions(type.definition).length : 0).toBeGreaterThan(0);
        }
      } else if (sh.number === "G-442") {
        // The built-in avatars, walking, standing, climbing and flying. Each can be worn while walking.
        const svg = sceneToSvg(scene);
        for (const mark of ["AVATAR-1", "AVATAR-2", "AVATAR-3", "AVATAR-4", "AVATAR-5"]) expect(svg).toContain(mark);
        for (const id of ["worker", "robot", "dragon"]) {
          const part = model.elements[`showcase-avatar-${id}`];
          const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
          expect(type?.kind === "part_type" ? avatarOf(type.definition)?.motions?.map((m) => m.when) : []).toEqual(["still", "walk", "crouch", "air", "climb", ...(id === "dragon" ? [] : ["use"])]);
        }
      } else if (sh.number === "G-449") {
        // One part down and raised: its hoses follow both of its bodies.
        const svg = sceneToSvg(scene);
        for (const mark of ["ARM-1", "ARM-2", "FOX-1"]) expect(svg).toContain(mark);
        // The print renderer deliberately substitutes NBSP for note spaces.
        // Match text within this exact note, not unrelated SVG attributes or geometry.
        const note = svg.match(/<g\s[^>]*data-note-id="note-g449-blind-shade"[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? "";
        const printed = Array.from(note.matchAll(/<text\s[^>]*>([\s\S]*?)<\/text>/g), m => (m[1] ?? "").replace(/\u00a0/g, " ")).join("\n");
        for (const text of [
          "RECORDED 2D BLIND AND SHADE CHECKS", "SPACE MEETS: MET (CERTIFIED).",
          "40 mm INTERIOR: SHORT (HEIGHT-VIOLATION).", "40 mm END ONLY: MET (CERTIFIED).",
          "OUTER ENVELOPE ONLY: NOT PROVEN (OUTER-OVERLAP).", "PLEATED SHADE MEETS: MET (CERTIFIED).",
          "CROSSED RAILS: SHORT (RAIL-ORDER).",
        ]) expect(printed).toContain(text);
        const proof = sheetProof(model, sh.id, { projectName: "MutinyBIM Showcase" });
        expect(proof.findings).toEqual([]);
        expect(proof.counts).toEqual({
          collision: 0, tight: 0, label_off_host: 0, value_mismatch: 0, part_mark_omitted: 0, unit_leak: 0,
          title_block_overflow: 0, viewport_overhang: 0, viewport_overlap: 0, schedule_overflow: 0, note_overhang: 0, faces_unordered: 0, moved_label_off_view: 0,
        });
        const arm = model.elements["showcase-skins-arm-up"];
        const type = arm?.kind === "part" ? model.elements[arm.typeId] : undefined;
        const [hoses] = type?.kind === "part_type" ? partDrawnSkins(type.definition) : [];
        expect(hoses?.bodies).toEqual(expect.arrayContaining(["ground", "arm"]));
      } else if (sh.number === "G-443") {
        // The dinner service: everything it names is in the model, NPCs get dinner out on time, and its rules work.
        const svg = sceneToSvg(scene);
        for (const mark of ["RANGE-1", "PASS-1", "TABLE-2"]) expect(svg).toContain(mark);
        const view = model.elements["view-g443-walk-game"];
        const game = view?.kind === "view" ? view.props?.walkGame : undefined;
        if (!game || view?.kind !== "view") throw new Error("G-443 should hold a game");
        // The restaurant is far from the building, so the view needs its own crop to print anything: a floor, a wall with its door, and ten parts.
        expect(view3dShownElements(model, view)).toHaveLength(13);
        const played = simulateWalkGame(game, model.elements);
        expect(played).toMatchObject({ phase: "complete", missing: [], objectives: (game.objectives ?? []).map(({ id }) => ({ id, state: "done", late: false })), penalties: [{ times: 0 }, { times: 0 }] });
        expect(played.log.filter((e) => e.type === "say").map((e) => e.text)).toEqual(expect.arrayContaining(["Welcome in", "Order up!"]));
        // The cabinet and the ordinary back door open only for whoever carries the key.
        const open = (["wine", "back-door"] as const).map((part) => ({ kind: "use", part, interaction: "door", state: "Open" }) as const);
        const tries = [open, [{ kind: "pick", part: "key" } as const, ...open]].map((server) => simulateWalkGame(game, model.elements, { maxSeconds: 60, people: { server } }));
        expect(tries.map((t) => [t.counters[0]?.value, t.log.some((e) => e.type === "say" && e.text === "The bread is here")])).toEqual([[0, false], [1, true]]);
      } else if (sh.number === "G-448") {
        // The game with a chase. showcase-chase-game.test.ts plays it.
        const svg = sceneToSvg(scene);
        for (const mark of ["MAIN-1", "WARDROBE-1", "TIRED-1"]) expect(svg).toContain(mark);
        const view = model.elements["view-g448-chase-game"];
        const game = view?.kind === "view" ? view.props?.walkGame : undefined;
        if (!game || view?.kind !== "view") throw new Error("G-448 should hold a game");
        // A floor, two walls and three parts.
        expect(view3dShownElements(model, view)).toHaveLength(6);
        expect(game.roles.some((r) => r.chases)).toBe(true);
      } else if (sh.number === "G-444") {
        // The warehouse, in 3D and in plan. The forklift can be driven while walking, and works its forks and mast. The ladder, the wall and the pole can be climbed.
        const svg = sceneToSvg(scene);
        for (const mark of ["TRUCK-1", "RACK-1", "RACK-6", "LOAD-1", "DECK-1", "LADDER-1", "WALL-1", "POLE-1"]) expect(svg).toContain(mark);
        const type = model.elements["showcase-drive-truck-type"];
        expect(type?.kind === "part_type" ? driveOf(type.definition) : null).toMatchObject({ controls: [{ param: "lift" }, { param: "tilt" }], steered: "steer", grips: { left: { body: "steering" }, right: { body: "steering" } } });
      } else if (sh.number === "G-446") {
        // The yard, in 3D and in plan. The lift's driver stands on its deck and holds its controls, and its wheels turn and steer.
        const svg = sceneToSvg(scene);
        for (const mark of ["LIFT-1", "LIFT-2", "MEZZ-1", "CALL-1", "DOCK-1"]) expect(svg).toContain(mark);
        const type = model.elements["showcase-vehicle-lift-type"];
        const drive = type?.kind === "part_type" ? driveOf(type.definition) : null;
        expect(drive?.controls?.map((c) => c.param)).toEqual(["raise", "extend"]);
        expect(drive).toMatchObject({ rolled: "rolled", steered: "steer", seatBody: "deck", standing: true, grips: { left: { kind: "bar" }, right: { kind: "bar" } } });
      } else if (sh.number === "G-478") {
        const svg = sceneToSvg(scene);
        for (const text of ["Both seats", "MET", "Lip limit", "SHORT", "Cam ends", "NOT PROVEN", "lip seat load N"]) expect(svg).toContain(drawingCaps(text));
      } else if (sh.number === "G-447") {
        // A room that works as it is wired: its switch, its breakers and its thermostat, read from the model's own links.
        const svg = sceneToSvg(scene);
        for (const mark of ["PWR-P1", "PWR-S1", "PWR-D1", "PWR-F1", "PWR-I1"]) expect(svg).toContain(mark);
        const { uses, graph } = effectLinksOf(model.elements);
        const run = new EffectRun(graph);
        const play = new PartPlay((id) => {
          const el = model.elements[id];
          const type = el?.kind === "part" ? model.elements[el.typeId] : undefined;
          return el?.kind === "part" && type?.kind === "part_type" ? { definition: type.definition, values: el.values, uses: uses.usesOf(id) } : null;
        }, () => uses.ids());
        play.connect(run);
        const { panel, wallSwitch, thermostat, door, flag, fan, lights, nightLight } = POWERED_ROOM;
        const lit = () => [lights[0], nightLight].map((id) => run.isRunning(id));
        play.use(wallSwitch, "toggle");
        expect(lit()).toEqual([false, true]);
        play.use(wallSwitch, "toggle");
        play.use(thermostat, "thermostat");
        expect(run.isRunning(fan)).toBe(true);
        // The flag follows the door, which moves only with its circuit on.
        play.use(panel, "ckt_3");
        expect([play.use(door, "slide"), run.without(door), run.isRunning(fan), run.isRunning(flag)]).toEqual([false, "No power", true, false]);
        play.use(panel, "ckt_3");
        play.use(door, "slide");
        expect(run.isRunning(flag)).toBe(true);
        play.use(panel, "main");
        expect([...lit(), run.isRunning(fan)]).toEqual([false, false, false]);
      } else if (sh.number === "G-457") {
        // Two boards in their boxes, one turned around. bim-script's equipment-interface-registration test runs the check.
        const svg = sceneToSvg(scene);
        for (const said of ["BOARD-A", "BOARD-B", "BOX-A", "BOX-B", "NETWORK", "72.1", "FRONT OF BOX-A", "FRONT OF BOX-B"]) expect(svg).toContain(said);
      } else if (sh.number === "G-450") {
        // One spot with two looks. Each is on its view, and the sheet says what it is set to.
        const lookOf = (id: string) => { const view = model.elements[id]; return view?.kind === "view" ? view.props?.atmosphere : undefined; };
        expect(lookOf("view-g450-walk-day")).toMatchObject({ lightingPreset: "afternoon", localTimeHours: 15.5 });
        expect(lookOf("view-g450-walk-after-hours")).toMatchObject({ darkness: 0.9, emitterColorTempK: 2700, fog: { visibilityMm: 9000 }, flashlight: { on: true } });
        const labels = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(labels).toContain("FOG: SEE 9 m");
        // W only moves the camera. The flashlight needs the first-person Walk control.
        expect(labels).toContain("CHOOSE WALK");
      } else if (sh.number === "G-455") {
        // The door and its lock, with what each lever does worked from the part's own formulas. showcase-door-hardware.test.ts checks how it moves.
        const svg = sceneToSvg(scene);
        for (const mark of ["DOOR-1", "LOCK-1", "Stays shut", "Opens, 90°", "Surface closer"]) expect(joined(svg)).toContain(drawingCaps(mark));
      } else if (sh.number === "G-451") {
        // Three bays, each drawn before its move and where it stops. bim-script's showcase-moves test checks the distances.
        const svg = sceneToSvg(scene);
        for (const mark of ["FORKLIFT-A", "RAIL-A", "DOOR-A", "COLUMN-A", "TRUCK-A", "PALLET-A1", "6,000 mm", "50.194", "1,930.482"]) expect(joined(svg)).toContain(drawingCaps(mark));
      } else if (sh.number === "G-452") {
        // The yard, from above and in plan, with the two stops bim-script's showcase-yard test asks Moves for. Its race is in the view people walk in.
        const svg = sceneToSvg(scene);
        for (const mark of ["FORKLIFT-1", "DUMPER-2", "LOWBEAM-1", "BARRIER-2", "Gate 1, east", "Gate 4, south", "16,155 mm", "9,350 mm"]) expect(joined(svg)).toContain(drawingCaps(mark));
        const view = model.elements["view-g452-yard"];
        const race = view?.kind === "view" ? view.props?.walkGame : undefined;
        if (!race) throw new Error("G-452 should hold a race");
        // Nobody plays, so the runner does its three laps.
        expect(simulateWalkGame(race, model.elements)).toMatchObject({ phase: "complete", missing: [], score: 300 });
      } else if (sh.number === "G-456") {
        // The same truck through the same gate, empty and loaded. bim-script's showcase-carry test asks Moves for the stop, and bim-viewer-3d's walk-load drives one.
        const svg = sceneToSvg(scene);
        for (const mark of ["FORKLIFT-3", "LOWBEAM-2", "CRATE-1", "CRATE-4", "DROP-1", "13,000 mm", "7,170 mm"]) expect(joined(svg)).toContain(drawingCaps(mark));
      } else if (sh.number === "G-453") {
        // The keys and the stops come from the digger itself. bim-script's showcase-digger test asks Moves for the stops.
        const svg = sceneToSvg(scene);
        for (const said of ["DIGGER-1", "BARRIER-1", "I, K", "-135 to -40", "4,313 mm", "6,358 mm", "4,004"]) expect(joined(svg)).toContain(drawingCaps(said));
        // The arm's own test works these out by hand: the boom and the stick far out, and the lift rams' push.
        for (const said of ["NOT A RATING", "Not a rating.", "355 MPa", "76", "79", "678", "-244"]) expect(joined(svg)).toContain(drawingCaps(said));
      } else if (sh.number === "G-454") {
        // Four machines to work in a walk, each with one number read off it. showcase-big-movers.test.ts works those out by hand.
        const svg = sceneToSvg(scene);
        for (const mark of ["HANGAR DOOR-1", "BRIDGE-1", "GANTRY-1", "JIB CRANE-1", "12,602", "6,828", "6,180"]) expect(svg).toContain(mark);
      } else if (sh.number === "G-459") {
        // Two of one unit behind a screen. bim-script's showcase-service test asks for each line on it.
        const svg = sceneToSvg(scene);
        for (const mark of ["RTU-21", "RTU-22", "SCREEN-1", "There is room.", "There is 14 in. to SCREEN-1."]) expect(joined(svg)).toContain(drawingCaps(mark));
      } else if (sh.number === "G-460") {
        // One opening from its inputs to the flat steel. showcase-hollow-metal.test.ts holds the drawings to the numbers.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["THROAT 128", "BLANK 295.75", "CUT LIST, ONE HM-1 FRAME", "Hinge jamb", "10 mm deeper"]) expect(svg).toContain(drawingCaps(text));
      } else if (sh.number === "G-474") {
        // bim-script's steer-slew-check test replays these answers.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["CLEAR", "BLOCKED", "NOT PROVEN", "The whole way", "21.3° on turn 1", "PLATE PAST THE BUMPER"]) expect(svg).toContain(drawingCaps(text));
      } else if (sh.number === "G-463") {
        const walk = model.elements["view-g463-winter-walk"];
        expect(walk).toMatchObject({ kind: "view", props: { atmosphere: { fog: { visibilityMm: 270_000, sky: true } } } });
        const labels = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(labels).toContain("WINTER AFTERNOON");
        expect(labels).toContain("WINTER SITE, WALK");
      } else if (sh.number === "G-466") {
        // A grouped schedule row with one locked marker. showcase-grouped-row-locks.test.ts edits the row and undoes it.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["GROUPED ROW EDIT WITH A LOCKED ITEM", "ZONE MARKERS (ONE ROW)", "ZONE MARKERS (EACH ITEM)", "ZM-2"]) expect(svg).toContain(text);
      } else if (sh.number === "G-471") {
        // The script replay reads the two saved starts on this actual sheet.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["CHECK THE TWO SAVED STARTS", "CLOCK-A", "CLOCK-B", "check-timed-vehicle-pair", "MIXED UNITS AT THE CROSSING", "76.201", "0.001"]) expect(printed).toContain(drawingCaps(text));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-473") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["DECLARED PLANAR START POSES", "Left: remote bollard", "check-articulated-yard"]) expect(printed).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g473-articulated-yard")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-467") {
        // A supplier's CSV pasted into a schedule. showcase-csv-fill.test.ts checks what each line wrote.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["CSV SCHEDULE EDITS", "SCHEDULE CELLS FROM A PASTED CSV", "CSV-1", "NO ROW WITH THIS MARK"]) expect(svg).toContain(text);
      } else if (sh.number === "G-470") {
        // A dry run of a follow-up CSV on the G-467 markers. showcase-csv-dry-run.test.ts checks each line and that nothing was written.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["CSV DRY RUN", "A CSV DRY RUN BEFORE CHOOSING LINES", "READY TO APPLY", "NO ROW WITH THIS MARK"]) expect(svg).toContain(text);
      } else if (sh.number === "G-476") {
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
        expect(sheetProof(showcaseInUnits(model, "metric"), sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
        // The acoustic rating reviewed on the Group assignment review walls and Level 1; instance-field-review.test.ts covers each status.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
        for (const text of ["BULK FIELD REVIEW", "1 OF 4 WOULD CHANGE", "ALREADY SET", "LOCKED", "NO SUCH FIELD", "NOT APPLIED."]) expect(svg.toUpperCase()).toContain(text);
      } else if (sh.number === "G-475") {
        // The G-467 schedule written as CSV and read back by mark. showcase-csv-export.test.ts checks the file.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["CSV EXPORT OF A SCHEDULE", "THE SCHEDULE AS A CSV FILE", "READ BACK BY MARK", "MARK,RUN LENGTH (ft),NOTE"]) expect(svg).toContain(text);
      } else if (sh.number === "G-469") {
        expect(sheetProof(model, sh.id, { projectName: "Showcase" }).findings).toHaveLength(0);
        // Built in and Demolished in reviewed on the Group assignment review walls and Level 1; phase-field-review.test.ts covers each status.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
        for (const text of ["BULK PHASE REVIEW", "1 OF 4 WOULD CHANGE", "ALREADY SET", "LOCKED", "PHASE ORDER", "NO PHASE", "applied."]) expect(svg).toContain(drawingCaps(text));
      } else if (sh.number === "G-477") {
        // bim-script's trailer-hitch-check test replays these answers.
        const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["WITHIN", "OUTSIDE", "NOT PROVEN", "25.34°", "DECLARED LIMIT 0.3 RAD"]) expect(svg).toContain(text);
      } else if (sh.number === "G-479") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["DECLARED START POSES", "Remote post: Clear", "Diagonal post: Blocked", "check-vehicle-steer"]) expect(printed).toContain(drawingCaps(text));
        const printedEnd = Number(/clear through ([0-9.]+) s/i.exec(printed)?.[1]);
        const proofEnd = VEHICLE_STEER_SHOWCASE.cases[1].clearRange[1];
        expect(printedEnd).toBeLessThanOrEqual(proofEnd);
        expect(printedEnd).toBeGreaterThan(proofEnd - 0.001);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-499") {
        const printed = joined(sceneToSvg(scene)).replace(/\u00a0/g, " ");
        for (const text of ["SERVICE BAY", "1,200 mm", "900 mm", "No lifting capacity is implied"]) expect(printed).toContain(drawingCaps(text));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-461") {
        // What each wall gives whoever looks into it. bim-script's look-inside test asks the same walls.
        const svg = sceneToSvg(scene);
        for (const mark of ["W-1", "W-2", "W-3", "No framing modeled", "aren't in the model"]) expect(joined(svg).replace(/&#39;|&apos;/g, "'")).toContain(drawingCaps(mark));
      } else if (sh.number === "A-1162") {
        // The wall's base is 600 mm below Level 1: 900 mm from the level, and 900 mm from the base.
        const bottoms = ["showcase-low-from-level", "showcase-low-from-base"].map((id) => {
          const el = model.elements[id];
          return el?.kind === "opening" ? openingBottomOffsetMm(el, model.elements) : null;
        });
        expect(bottoms).toEqual([900, 300]);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1076") {
        const voids = hostVoidsOf(model.elements, "showcase-sill-wall");
        const verticalExtents = (id: string) => {
          const ys = voids.find((v) => v.elementId === id)?.profile.map((p) => p.y) ?? [];
          return [Math.min(...ys), Math.max(...ys)];
        };
        expect(verticalExtents("showcase-sill-default")).toEqual([900, 2600]);
        expect(verticalExtents("showcase-sill-inherited")).toEqual([1100, 2600]);
        // Its own sill under opening.sill_mm, over its type's 1100 mm (bug 76).
        expect(verticalExtents("showcase-sill-own")).toEqual([1500, 2500]);
        expect(scene.primitives.length).toBeGreaterThan(10);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("NO INSTANCE SILL OVERRIDE");
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("OWN SILL");
      } else if (sh.number === "M-214") {
        const drawing = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(drawing).toContain("ROOF EXHAUST FANS OVER SHAFT OPENINGS");
        for (const mark of ["M214-1", "M214-2", "M214-3"]) expect(drawing).toContain(mark);
      } else if (sh.number === "M-213") {
        // Two small typical-floor HVAC schematics placed at the size they print, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("A SCHEMATIC PRINTS AT ITS OWN SIZE");
      } else if (sh.number === "A-1077") {
        // Partitions drawn 10 in under Level 2 under an 8 in slab: the left one as drawn (a 2 in slot), the middle
        // one raised to 8 in under Level 2 and the right one run to the structure above (building.setWallTop).
        const slab = model.elements["showcase-heads-slab-l2"];
        const level2 = model.elements["L2"];
        if (slab?.kind !== "slab" || level2?.kind !== "level") throw new Error("A-1077 needs its slab and Level 2");
        const underside = level2.elevationMm - slab.thickness;
        const height = (id: string) => { const w = model.elements[id]; return w?.kind === "wall" ? w.height : NaN; };
        expect(underside - height("showcase-heads-as-drawn")).toBe(51);
        expect(height("showcase-heads-to-level")).toBe(underside);
        expect(height("showcase-heads-to-slab")).toBe(underside);
        expect(scene.primitives.length).toBeGreaterThan(10);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("RAISE EXISTING PARTITIONS TO THE SLAB ABOVE");
      } else if (sh.number === "A-1090") {
        // Two sightline sections, two eye-level views and the verdict table of the line-of-sight study.
        expect(scene.primitives.length).toBeGreaterThan(100);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("LINE-OF-SIGHT STUDY");
        expect(text).toContain("PARTLY VISIBLE");
      } else if (sh.number === firestopSheet) {
        const printed = flat(sceneToSvg(scene));
        expect(printed).toContain("EXAMPLE NOTE 1 INSIDE THE LIMITS TYPED");
        expect(printed).toContain("EXAMPLE NOTE 2 OUTSIDE: TOO FEW HOURS");
        expect(printed).toContain("THESE LIMITS ARE MADE UP AND STAND FOR NO PRODUCT.");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1099") {
        // Level 1 with each room's route to D101, D105 or D107 drawn on it, and the note of lengths, pinches and doorways.
        expect(scene.primitives.length).toBeGreaterThan(100);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("PATH OF TRAVEL: LEVEL 1 ROOMS TO D101, D105 AND D107");
        expect(text).toContain("IN DOORWAY D102");
      } else if (sh.number === wetAreaSheet) {
        // Two small showers in plan. Only the second has a bare wall and a window cutting the membrane.
        const printed = flat(sceneToSvg(scene));
        expect(printed).toContain("WET AREAS (LIVE)");
        expect(printed).toContain("WALL A1183-2-NORTH UNCOVERED 32 sq ft ITS LAYERS HOLD NO MEMBRANE.");
        expect(printed).toContain("WALL A1183-2-WEST UNCOVERED 3 sq ft AN OPENING");
        expect(printed).toContain("RESULT: WITH A MEASURED GAP = 1");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1100") {
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("WALK PROFILE");
        expect(model.elements["vp-a1100"]).toMatchObject({ viewId: "view-3d-walkthrough-low-body", sheetId: sh.id });
        expect(model.elements["view-3d-walkthrough-low-body"]).toMatchObject({
          props: {
            walkProfile: { eyeHeightMm: 1200, bandsMm: [50, 250, 450, 740, 1100], maxStepMm: 13, walkMmPerSec: 1500, sprintMmPerSec: 3000, startBehind: true, abilities: { jump: false, climb: false, fly: false } },
            walkCourse: { version: 1, guide: { name: "Scout", avatar: "builtin:avatar-robot@1" }, checkpoints: [{ label: "Approach" }, { label: "First riser" }] },
          },
        });
      } else if (sh.number === "A-1097") {
        // Two 3D views of one small pavilion, its floors, roof and ceiling printed as solids, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("PRINTED 3D VIEWS DRAW FLOORS, ROOFS AND CEILINGS");
      } else if (sh.number === "A-1195") {
        // Both walls keep no wall outside either opening, and lose just the two holes.
        expect(showcaseOpeningsAtEndsRows(model)).toEqual([{ start: 0, end: 0, area: 15 }, { start: 0, end: 0, area: 15 }]);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === sweepPrecisionSheet) {
        // At 1:1 each of the two trims must draw two ends exactly 6.35 mm wide on paper.
        const ends = scene.primitives.filter((p) => p.kind === "line" && p.a.x === p.b.x && Math.round(Math.abs(p.a.y - p.b.y) * 1000) === 6350);
        expect(ends).toHaveLength(4);
        const printed = flat(sceneToSvg(scene));
        expect(printed).toContain("THOUSANDTHS OF A MILLIMETRE LEFT OF ITS PATH 0 RIGHT OF ITS PATH 0");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === doorHoleSheet) {
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const mark of ["D-HOLE-A", "D-HOLE-B", "D-HOLE-C"]) expect(text).toContain(mark);
        expect(text).toContain("1045 X 2190");
        expect(text).toContain("1130 X 2100");
      } else if (sh.number === "A-1105") {
        // One wall in elevation, ceiling plan and floor plan, plus the note: a sparse sheet.
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("THE WALL OVER AN OPENING, SEEN FROM BELOW");
      } else if (sh.number === storefrontSheet) {
        // One plan of a storefront with a door and a window, with its note: a sparse sheet.
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("A STOREFRONT FRAMES ITS OWN OPENINGS");
        expect(text).toContain("SF-1");
      } else if (sh.number === "A-1103") {
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const mark of ["D-RENO-A", "D-RENO-B", "D-RENO-C"]) expect(text).toContain(mark);
        expect(text).toContain("WALLS JOIN BY WHAT STANDS");
        // New walls and the wall coming out at their own rates; the door coming out has none, and what stays is only counted.
        for (const words of ["PRICED BY PHASE", "$8,268", "$574", "No rate", "Not work", "$11,242", "TAKE OUT THE PARTITION AND DOOR", "+16 ft of walls to demolish", "+1 door to demolish"]) expect(joined(text)).toContain(drawingCaps(words));
      } else if (sh.number === "A-1096") {
        // A 3D view of a sunken basin and its sump pit beside a section through them, with the note: a sparse sheet.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("3D VIEWS REACH WHAT IS SET BELOW THE LEVEL");
      } else if (sh.number === "P-109") {
        // One plan of two short walls, two doors and the demo pipes and sinks, with its note: a sparse sheet.
        expect(scene.primitives.length).toBeGreaterThan(100);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("PIPES AND FIXTURES IN FRONT OF DOORS");
        expect(text).toContain("P109-1");
      } else if (sh.number === "A-1118") {
        // One small stair in plan with its dimensions, beside the note that states its flights: a sparse sheet.
        expect(scene.primitives.length).toBeGreaterThan(60);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const size of ["6'-8\"", "11'-8\"", "4'-0\"", "8'-4\""]) expect(text.replace(/&quot;/g, "\"")).toContain(size);
      } else if (sh.number === "A-1080") {
        // One small parking deck in plan beside the printed building-code results.
        expect(scene.primitives.length).toBeGreaterThan(20);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("IBC 2021 GEOMETRY CHECK");
      } else if (sh.number === "A-1081") {
        // The Level 2 plan with its unguarded runs tagged, beside the printed fall-hazard review and 4D stage exposure.
        expect(scene.primitives.length).toBeGreaterThan(100);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("FALL-HAZARD DESIGN REVIEW");
        expect(text).toContain("FH-1");
        // The terrace guard goes up in a later stage, so its edges are open only during construction.
        expect(text).toContain("CONSTRUCTION ONLY");
        expect(text).toContain("4D STAGE EXPOSURE");
        expect(text).toContain("NOT A CODE COMPLIANCE CHECK");
      } else if (sh.number === "A-1082") {
        // Per-level fall-hazard plan for the upper Roof level.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("FALL-HAZARD DESIGN REVIEW: UPPER ROOF LEVEL");
        expect(text).toContain("FH-1");
        expect(text).toContain("NOT A CODE COMPLIANCE CHECK");
      } else if (sh.number === "A-501") {
        // A small sample pavilion in plan and in a realistic 3D view beside the assemblies' printed R and U.
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("PROJECT MATERIALS AND ENVELOPE ASSEMBLIES");
      } else if (sh.number === connectorSheet) {
        // This small plan must print both units and both downturned drains.
        const labels = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
        expect(labels).toEqual(expect.arrayContaining(["FCU-A", "FCU-B"]));
        expect(labels.filter((label) => /PVC\s+DN$/.test(label))).toHaveLength(2);
      } else if (sh.number === "M-203") {
        // One small riser plan (#1247): the riser, three takeoffs and their caps, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("OPPOSED TAKEOFFS ON A SHAFT RISER");
      } else if (sh.number === "P-113") {
        // One table: the utility demand summary, marked preliminary.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("UTILITY DEMAND SUMMARY");
        expect(text).toContain("PRELIMINARY, FOR COORDINATION ONLY");
      } else if (sh.number === "M-212") {
        // One small roof plan: the wing roof, a shaft cap and two condensers, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("ROOFTOP EQUIPMENT AND THE MODELED FOOTPRINT");
      } else if (sh.number === "A-1093") {
        // One small deck plan (two closed railings) beside two short schedules and the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("NET SLAB AREA AND CLOSED RAILING LOOPS");
      } else if (sh.number === "M-215") {
        // One small elevation of two wings' roof equipment and a three-column schedule, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("ROOF EQUIPMENT | A ORIGINAL (LEFT) AND B LOWERED (RIGHT)");
      } else if (sh.number === "M-216") {
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DIRECT MOUNTS ON EXPOSED DUCT");
      } else if (sh.number === "M-218") {
        // One small plan of three units over their boxes and a section through the drops, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("RECTANGULAR DROP OUT OF A UNIT");
      } else if (sh.number === "M-219") {
        // One small locked isometric of RTU-1 with its own dimensions, note and tags, plus the sheet's explanation.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("NOTES, TAGS AND DIMENSIONS ON A 3D VIEW");
      } else if (sh.number === "M-220") {
        // An elevation and a plan of three short stepped trunks, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("REDUCERS FLAT ON ONE SIDE CARRY THE RUN");
      } else if (sh.number === "G-075") {
        // A cover sheet of two pictures, a black band, three shade swatches and its notes: no views, so few primitives.
        expect(scene.primitives.length).toBeGreaterThan(20);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("PICTURES AND SOLID FILLS ON A SHEET");
        expect(text.match(/<image\b/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
      } else if (sh.number === "G-029") {
        // Two pictures (stills a script had the server path trace: in sun, and at dusk by glowing lights) and their notes: no views, so few primitives.
        expect(scene.primitives.length).toBeGreaterThan(10);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("PRESENTATION RENDER  •  MADE BY A SCRIPT");
        expect(text).toContain("AMENITY DECK AT DUSK");
        expect(text.match(/<image\b/g)?.length ?? 0).toBe(2);
      } else if (sh.number === "G-912") {
        // One table of what an imported wall kept from its IFC file, plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/ /g, " ")).toContain("VALUE AS THE FILE GIVES IT");
      } else if (sh.number === "G-921") {
        // Three small imported meshes in a plan and a section, their table and the note: a sparse sheet.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("MESH FILE");
      } else if (sh.number === "G-019") {
        // One small table of every place one decision cites (documents.recordEvidence), plus the note. The two schedule cells disagree.
        expect(scene.primitives.length).toBeGreaterThanOrEqual(40);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const words of ["SUPPORTS", "OPEN PDF", "schedule.clearance = 900 mm", "schedule.clearance = 925 mm", "Clearances!B3", "g19-synthetic-clearance-schedule.csv"]) expect(text).toContain(drawingCaps(words));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g019-record-evidence")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-112") {
        expect(sh.title).toBe("VALUE SOURCES");
        expect(scene.titleBlockFits ?? []).toEqual([]);
        // One small table of where each input of two results came from (building.valueBasisResult), plus the note.
        // The stair's width is measured but the stair is a placeholder, so its row and the summary say so.
        expect(scene.primitives.length).toBeGreaterThanOrEqual(40);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const words of ["READ FROM", "Rule of thumb", "old_drawings: 1962 section A, scaled", "Measured", "Depends on a placeholder: stair stair-main", "Weakest: Rule of thumb."]) expect(text).toContain(words.toUpperCase());
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g112-value-basis")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-930") {
        // One small table of what a recorded IFC export reported for four chosen records, with the wall's GlobalId, plus the note.
        expect(scene.primitives.length).toBeGreaterThanOrEqual(40);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("RECORD_EVIDENCE STATE");
        const wall = RECORDED_IFC_RECORD_EVIDENCE.rows[0];
        expect(wall?.state === "checked" && text.includes(drawingCaps(wall.globalId))).toBe(true);
        expect(text).toContain(drawingCaps(`at revision ${RECORDED_IFC_RECORD_EVIDENCE.revision}, project ${RECORDED_IFC_RECORD_EVIDENCE.project.id}`));
      } else if (sh.number === "G-932") {
        // One table of IFC export coverage by class, recorded from ifc.exportReport, plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("HAS A QUANTITY SET OF ITS OWN");
        expect(text).toContain(drawingCaps("IfcWall"));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g932-ifc-export-coverage")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-931") {
        // One table of the partitions' face area, waste and boards, plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("REQUIRED AFTER WASTE");
      } else if (sh.number === "G-964") {
        // One table of whose work a linked file's objects are, plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("WHOSE WORK");
        expect(text).toContain("EVERY DISCIPLINE");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-972") {
        // The same plan three times, one discipline's work in the second and third; the plumbing alone in 3D.
        const drawn = (view: string) => buildViewScene(model, view).scene.primitives.length;
        expect(drawn(SHOW_ONLY_VIEWS.plumbing)).toBeGreaterThan(200);
        expect(drawn(SHOW_ONLY_VIEWS.mechanical)).toBeGreaterThan(200);
        expect(drawn(SHOW_ONLY_VIEWS.everything)).toBeGreaterThan(drawn(SHOW_ONLY_VIEWS.plumbing) + drawn(SHOW_ONLY_VIEWS.mechanical));
        // Two planters and a boulder have no clear discipline; the roof plate beside them shows in both.
        const shows = (view: string) => IFC_MESH_PART_IDS.filter((id) => explainPlanVisibility(model, view)?.elements.find((el) => el.id === id)?.reason === "drawn").length;
        expect([shows(SHOW_ONLY_VIEWS.unclear), shows(SHOW_ONLY_VIEWS.unclearHidden)]).toEqual([4, 1]);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-922") {
        // Two tables of a linked file's objects as a script on the local demo reads them (the second, roofs), plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("NAME IN THE FILE");
        expect(text).toContain("FLOOR:CONCRETE 200:9000");
        expect(text).toContain("HALL ROOF SOUTH SLOPE");
      } else if (sh.number === "G-924") {
        // Our stair passes at two of the three stages; the linked one is not checked at two of them, never passed.
        expect(scene.primitives.length).toBeGreaterThan(30);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text.match(/PASS: Stair landing 1/gi)).toHaveLength(2);
        expect(text.match(/UNVERIFIED: 2 linked stair/gi)).toHaveLength(2);
        // A printed 3D view draws the linked stair until it is ours, then ours alone.
        expect(text.match(/THE LINKED STAIR/g)).toHaveLength(1);
        expect(text.match(/OUR STAIR ONLY/g)).toHaveLength(2);
      } else if (sh.number === "G-925") {
        // A frame and one note quoting what a shared-only script reads: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(5);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DRAFT FROM THE SHARED VIEW ONLY");
      } else if (sh.number === "G-928") {
        // Two tables read from the linked scan (its wall candidates, then their deviation), plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("SCAN");
      } else if (sh.number === "G-923") {
        // One table of what the advice for a linked element with no properties says, file by file, plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("WHAT THE PANEL SAYS");
      } else if (sh.number === "G-940") {
        // A plan of three rooms shaded by finding density, and the note listing the counts: a sparse sheet.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("WHERE THE DESIGN IS WEAKEST");
        expect(text).toContain("7.5 PER 1,000 sf");
      } else if (sh.number === "G-913") {
        // Two tables read from a linked file's index (its rooms, then its walls, windows and doors), plus the note: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("AREA OF ITS OUTLINE (M2)");
        expect(text).toContain("CLASSROOM");
        expect(text).toContain("WALL FROM");
      } else if (sh.number === "M-715") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(printed).toContain(drawingCaps("Velocity at 0 s"));
        expect(printed).toContain(drawingCaps("71 of 71 visible"));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "M-720") {
        // A plan and an elevation of the imported duct and its flex, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("FLEX DUCTS BACK FROM IFC AS EDITABLE FLEX RUNS (mm)");
      } else if (sh.number === "G-914") {
        // One small wall elevation and a plan of the wall and a slab, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("OPENINGS NOTHING FILLS, FROM AN IFC FILE (mm)");
      } else if (sh.number === "G-939") {
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("INSULATION ON A CONICAL TAP IN THE IFC FILE");
      } else if (sh.number === "A-1177") {
        const text = sceneToSvg(scene).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
        expect(text).toContain("PLACES TRIED");
        expect(text).toContain("FILE CABINET");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1165") {
        // The Level 1 plan and the note of what the two reads find.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DO THE LEVEL 1 ROOMS MEET THE BRIEF?");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1159") {
        // The office floor plan and the live FF&E schedule, with a note counting the blanks.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("FF&amp;E SCHEDULE FROM FURNITURE TYPES");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === hostReviewSheet) {
        // The mount still on its wall and the three that the edits left behind.
        const printed = flat(sceneToSvg(scene)).toLowerCase();
        for (const words of ["still on the wall", "a door was cut where it hangs", "short of where it was mounted", "the pad was cut back from under it"]) expect(printed).toContain(words);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1158") {
        // Six pieces of furniture and the live list, with a note.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain(drawingCaps("The list has 4 of C-1"));
      } else if (sh.number === "A-1190") {
        // The same marks on both plans, but the window's prints on the first only and the doors' step down on the second.
        const at = (mark: string) => scene.primitives.flatMap((p) => (p.kind === "text" && p.text === mark ? [p.at.y] : [])).sort((x, y) => x - y);
        const [one, two, three] = ["STORE-101", "STORE-102", "STORE-103"].map(at);
        expect([one, two, three].map((ys) => ys?.length)).toEqual([2, 2, 2]);
        expect(two?.[0]).toBeCloseTo(one?.[0] ?? 0, 6);
        expect((two?.[1] ?? 0) - (one?.[1] ?? 0)).toBeCloseTo(4, 6);
        expect((three?.[1] ?? 0) - (one?.[1] ?? 0)).toBeCloseTo(8, 6);
        expect(at("WINDOW-A")).toHaveLength(1);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1191") {
        const printed = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
        const count = (word: string) => printed.filter((t) => t === word).length;
        expect(["CONFERENCE", "201", "CONFERENCE 201", "RESTROOM", "202", "RESTROOM 202"].map(count)).toEqual([2, 2, 1, 2, 2, 1]);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1160") {
        // One room, three marked points and the live count, with a note.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain(drawingCaps("south of the room"));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-941") {
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("A DATA TRAY AND A BUSWAY ENVELOPE");
      } else if (sh.number === "G-937") {
        // A plan of the imported ducts and an elevation of the supply trunk, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DUCT FITTINGS FROM AN IFC FILE THAT LEAVES THEIR KIND UNSAID (mm)");
      } else if (sh.number === "G-960") {
        expect(model.elements["vp-g960-ifc4-tray-busway"]).toMatchObject({ kind: "viewport", sheetId: sh.id });
        expect(sheetProof(model, sh.id).findings).toEqual([]);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("IFC4 HANDOFF   |   CABLE TRAY AND BUSWAY WITH THEIR BENDS");
      } else if (sh.number === "G-943") {
        // A text sheet: the IFC4 equipment witness read from its own small model, no views.
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("IFC4 HANDOFF   |   EQUIPMENT ON A SUPPLY DUCT");
      } else if (sh.number === "G-938") {
        // A plan and an elevation of the imported manhole, reducer and drain, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("A REDUCER PITCHED INTO A MANHOLE'S LEVEL INLET, BACK FROM IFC (mm)");
      } else if (sh.number === "G-916") {
        // One table of imported rooms' heights and floor offsets, plus the note with the import's notes: no drawn views.
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("HEIGHT, FROM ITS BODY");
      } else if (sh.number === "M-305") {
        // A text sheet: the energy export's HVAC systems (object, zones, terminals, control zone, sizing source), no views.
        expect(scene.primitives.length).toBeGreaterThan(10);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("HVAC SYSTEMS IN THE ENERGY MODEL");
      } else if (sh.number === "M-308") {
        // A text sheet: a rooftop unit checked against its published capacity at three humidity setpoints, no views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("SUBCOOLING AND HOT GAS REHEAT BY HUMIDITY SETPOINT");
      } else if (sh.number === "M-309") {
        // A text sheet: the return path and sides of a ceiling return plenum in the energy export, no views.
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("WHAT A NATIVE RUN REPORTS");
      } else if (sh.number === "M-314") {
        // Printed tables: the zones, the contaminants, the balance and the two indoor air quality tests, no views.
        expect(scene.primitives.length).toBeGreaterThan(200);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("TEST 1: EQUIVALENCE TO THE 403.3 RATE");
      } else if (sh.number === "M-313") {
        // Three printed tables: unit types checked against IECC 2021 C403, the open items, and the values for COMcheck.
        expect(scene.primitives.length).toBeGreaterThan(200);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("HVAC VALUES TO TYPE INTO COMCHECK");
      } else if (sh.number === SCHEDULE_REVIEW.number) {
        // A four-row schedule, its review and a note, no plans.
        expect(scene.primitives.length).toBeGreaterThan(70);
      } else if (sh.number === "M-306") {
        // A text sheet: the ventilation engine's table for three school rooms and its recirculation check, no views.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("OUTDOOR AIR AND EXHAUST BY ROOM");
      } else if (sh.number === "M-311") {
        // A text sheet: a rooftop unit's plenum return and coil load, no views.
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("COIL LOAD AT THE UNIT'S PEAK HOUR");
      } else if (sh.number === "A-1101") {
        // One small facade in elevation and plan: two windows, their surrounds and install kits, plus the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("WINDOW TRIM ON WALL FACES");
      } else if (sh.number === "G-918") {
        // Two 3D views of the linked rooms (drawn where the host has the linked file), the table of what each prints, and the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("IFC GLOBALID");
        expect(text).toContain("HIDDEN BY GLOBALID");
      } else if (sh.number === "G-958") {
        expect(sh.title).toBe("PDF SYMBOL MATCHES");
        expect(scene.titleBlockFits?.some((fit) => fit.field === "sheet_title")).toBeFalsy();
        // One small plan of the linked marks page beside the table of what the read says about each mark, and the note.
        expect(scene.primitives.length).toBeGreaterThan(40);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("IS EACH MARK A COPY OF MARK A?");
        expect(text).toContain("NEEDS OPT IN");
      } else if (sh.number === "G-959") {
        expect(sh.title).toBe("PDF SYMBOL COUNT");
        expect(scene.titleBlockFits?.some((fit) => fit.field === "sheet_title")).toBeFalsy();
        // One small plan of the linked layout page, the search summary, the list of copies, and the note.
        expect(scene.primitives.length).toBeGreaterThan(60);
        const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(text).toContain("COPIES OF MARK A FOUND");
        expect(text).toContain("EACH COPY ON THE PAGE");
        expect(text).toContain("ROOM 102 ONLY");
      } else if (sh.number === "P-115") {
        // One small plan of the linked staff-room sheet beside the table of what the read returns, and the note.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("FIXTURE AND LOCKER SYMBOLS READ FROM THE LINKED A-102");
      } else if (sh.number === "P-114") {
        // One small plan of the two linked PDFs beside the table of what the reads return, and the note.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("FIXTURE TAGS READ FROM THE LINKED P-101 AND P-601");
        const labels = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
        // Each tag prints on the linked plan and in the table.
        for (const mark of ["WC-1", "WC-2", "LAV-1", "SK-1"]) expect(labels.filter((label) => label === mark)).toHaveLength(2);
      } else if (sh.number === "G-917") {
        // One small plan (three walls and a slab) beside the layers read from the model and the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("LAYERS KEPT FROM THE IFC FILE");
      } else if (sh.number === "G-919") {
        // One small plan (five pipes and an elbow) beside each pipe's choice read from the model and the note.
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("WHAT EACH PIPE CAME IN AS");
      } else if (sh.number === "A-106") {
        // Roof plan: roof, deck and framing plus Roof Mechanical R1, a sparser sheet than the floor plans.
        expect(scene.primitives.length).toBeGreaterThan(100);
      } else if (sh.number === "A-109") {
        expect(scene.primitives.length).toBeGreaterThan(20);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-ohdoor-high-lift")).toBe(true);
      } else if (sh.number === "S-520") {
        // One small plan of four columns, three footings and four dimensions, beside its note.
        expect(scene.primitives.length).toBeGreaterThan(100);
      } else if (sh.number === "S-602") {
        // One small steel bay: four columns, their pads and four beams, beside its note.
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s602-checks")).toBe(true);
      } else if (sh.number === "S-522") {
        // Three lines and a schedule. Each mark must print on both the plan and the table.
        const labels = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
        for (const mark of ["EN-G1", "EN-J1", "EN-J2"]) expect(labels.filter((label) => label === mark)).toHaveLength(2);
        expect(labels.filter((label) => label === `20'-0"`)).toHaveLength(2);
        expect(labels).toEqual(expect.arrayContaining([`24'-0"`, "GRAND TOTAL", `64'-0"`]));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s522-basis")).toBe(true);
      } else if (sh.number.startsWith("BA-")) {
        // Native diagrams draw their lettering as separate text blocks.
        const expected: Record<string, string[]> = {
          "BA-101": ["CONTROL FLOW DIAGRAM", "Ducted return, 1,700 CFM at the grilles.", "104 DESIGN STUDIO", "Measured outdoor air", "Trim to 400 CFM", "OAD-C", "PRESSURE SWITCH", "15 of 15 terminals assigned", "DESIGN INTENT ONLY"],
          "BA-102": ["OPERATING MODES", "GAS HEAT", "hold 400 CFM of outdoor air in 2,000 CFM of supply air (OAD-C)", "Exhaust: EF-1 300 CFM."],
          "BA-103": ["Occupied outdoor air below 400 CFM", "WITNESSED RESULTS", "SIMULATED PASS", "SF-P ALARM"],
          "BA-104": ["DDC-1 / BAS-01 / DEVICE 1001", "SF-P", "Supply fan proof", "OAD-C", "analog-input", "Alarm: 1,200 ppm for 2 min", "Mon to Fri, 7 am to 6 pm"],
          "BA-105": ["STATE POINTS AND ENERGYPLUS PARTS", "Mixed air"],
          // A second unit: electric heat, hot gas reheat, a ceiling plenum return and its own controller.
          // Its zone also has break room 219B, which has an exhaust grille and no supply outlet to confirm.
          "BA-201": ["Ceiling plenum return, 1,300 CFM at the grilles.", "218 NOC / OPERATIONS CENTER", "2 served spaces.", "Position for 500 CFM", "HGR", "SMK", "DMP-C", "CO2", "19 of 19 terminals assigned", "Confirm connected supply outlets for each served space."],
          "BA-202": ["ELECTRIC HEAT", "HOT GAS REHEAT", "BAROMETRIC RELIEF", "SMOKE SHUTDOWN", "hold 500 CFM of outdoor air in 1,600 CFM of supply air", "Exhaust: EF-81 300 CFM."],
          "BA-203": ["Duct smoke detector in alarm", "1,300 ppm for 10 min", "NOT SIMULATED", "it covers gas heat, and this unit has electric heat"],
          "BA-204": ["DEVICE 1081", "RTU-81 Electric heat", "HT1", "DMP-P", "RH-C"],
          "BA-205": ["STATE POINTS AND ENERGYPLUS PARTS", "HOT GAS REHEAT, ", "Room humidity control"],
          "BA-206": ["Hot gas reheat, stage 2", "Supply CFM 1,100 1,100 1,600", "ASSUMED", "Compressor minimum off", "60% RH", "65 °F", "67% RH", "40 °F"],
        };
        // One space between lines, so a phrase is found where it wraps.
        const text = sceneToSvg(scene).replace(/<[^>]*>/g, " ").replace(/[\s\u00a0]+/g, " ");
        for (const token of expected[sh.number]!) expect({ sheet: sh.number, text }).toMatchObject({ text: expect.stringContaining(drawingCaps(token)) });
        if (sh.number.startsWith("BA-2")) expect(text).not.toMatch(/gas heat stage|DDC-1/i);
        expect(scene.textBlocks?.length).toBeGreaterThan(100);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "S-526") {
        // The original and the placed copy must both print the footing callout.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(printed.match(/#5 BARS EACH WAY, BOTTOM/g)).toHaveLength(2);
        expect(printed).toContain("SAVING A DETAIL FOR REUSE");
      } else if (sh.number === "S-532") {
        // A two-bay plan and its girder schedule. Each girder appears in both.
        const labels = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
        for (const mark of ["MV-G1", "MV-G2"]) expect(labels.filter((label) => label === mark)).toHaveLength(2);
        expect(labels.filter((label) => label === `20'-0"`)).toHaveLength(2);
        expect(labels).toEqual(expect.arrayContaining(["MV-C1", "MV-C2", "MV-C3", "MV-C4", "GRAND TOTAL", `40'-0"`]));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s532-basis")).toBe(true);
      } else if (sh.number === "P-117") {
        // One short sanitary branch, its tags and the preview note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p117-pipe-grade")).toBe(true);
        expect(scene.primitives.length).toBeGreaterThan(50);
      } else if (sh.number === "P-146") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["ONE RING", "100 psig", "20 SCFM", "35 SCFM", drawingCaps("idle"), drawingCaps("p146-air")]) expect(printed).toContain(text);
        expect(JSON.stringify(model.elements["note-p146"])).toContain("plumbing.compressedAirLoop on system p146-air");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p146")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "S-544") {
        // Five synthetic parts and one note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s544")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-147") {
        // A few runs, the parts on them and one note: a sparse sheet on purpose.
        const labels = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
        expect(labels).toEqual(expect.arrayContaining(["CW", "HW", "HWR", "BFP-9", "PB-9", "OS-1", "DN-1"]));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-149") {
        expect(sceneToSvg(scene)).toMatch(/Runs into the column/i);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-165") {
        // Four short pipes on two plans, and one note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p165-labels")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-151") {
        // Four short synthetic drains and one note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p151-angles")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-152") {
        // Three short synthetic drains and one note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p152-line-codes")).toBe(true);
      } else if (sh.number === "P-161") {
        // One small section and its note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p161-equipment-connectors")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
        expect(sheetProof(showcaseInUnits(model, "metric"), sh.id).findings).toEqual([]);
      } else if (sh.number === "P-163") {
        // Two tanks, their drains and a note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p163-drain-direction")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-160") {
        // One small section and its note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p160-upward-outlets")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-162") {
        // Two small plans and a note: a sparse sheet on purpose. The right one alone shows the sump under the slab.
        const printed = sceneToSvg(scene);
        expect(printed.match(/>SP-162A</g)).toHaveLength(2);
        expect(printed.match(/>SP-162B</g)).toHaveLength(1);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-153") {
        // One short synthetic drain, one branch and one note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p153-unequal")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-158") {
        // One small plan and its note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p158-horizontal-branches")).toBe(true);
      } else if (sh.number === "P-159") {
        // One small section and its note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p159-stack-tie-ins")).toBe(true);
      } else if (sh.number === "P-157") {
        // Two plans of one room and their note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p157-hide-categories")).toBe(true);
      } else if (sh.number === "P-164") {
        // Three drains, a section and a note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p164-cross-level")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-140") {
        // Native synthetic off-grid spokes: the plan labels are measured from saved segments.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["10 DEG", "15 DEG", "21.3 DEG"]) expect(printed).toContain(label);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-120") {
        // Two short runs, their tags, one angular dimension and the measurement note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p120-run-ends")).toBe(true);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("45°");
      } else if (sh.number === "P-118") {
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("CW-118");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-150") {
        // Two collectors in section and their note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p150-keep-stacks")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-167") {
        // One short wall, two leaders and the table that reads their ports.
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DN-3");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-155") {
        // Two short plans and their note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p155-keep-tags")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-171") {
        // Three pairs of stacks in section and their note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p171-reconnect-branch")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-156") {
        // Pumped condensate drain, riser and storm outfall terminal with explanatory note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p156-drain-outfall")).toBe(true);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("TO STORM");
      } else if (sh.number === "P-116") {
        // Three short mains and their note: a sparse sheet on purpose.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p116-open-ends")).toBe(true);
        expect(scene.primitives.length).toBeGreaterThan(50);
      } else if (sh.number === "A-1108") {
        // Two walls and their labels: a sparse plan. The note quotes the wall type thickness finding.
        const printed = sceneToSvg(scene).replace(/<[^>]*>/g, " ").replace(/[\s\u00a0]+/g, " ").replace(/&quot;/g, "\"");
        expect(printed).toContain("WALL: WARNING");
        expect(printed).toContain("WALL: MATCHES");
        expect(printed).toContain("(1.5\" THINNER)");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-204") {
        // Four walls in plan, what stands in them, and what the check says.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const mark of ["W-1", "W-2", "W-3", "W-4", "BUP-1", "HDR-1", "CD-1", "CD-2", "CD-3", "CD-4", "CD-5", "BX-1", "BX-2", "BX-3", "BX-4"]) expect(printed).toContain(mark);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-a204-studs")).toBe(true);
      } else if (sh.number === "M-316") {
        // Four ducts in one section, the ceilings over them, and what the check says.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const mark of ["SA-1", "SA-2", "SA-3", "SA-4"]) expect(printed).toContain(mark);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m316-ceilings")).toBe(true);
      } else if (sh.number === "M-317") {
        // One live drawing: six capacity tables, and what in them isn't the maker's own.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("STAGE 2  /  HOT GAS REHEAT");
      } else if (sh.number === "G-920") {
        // Two shaded 3D views of three mats and crossed braces on one floor.
        expect(scene.primitives.filter((p) => p.kind === "fill").length).toBeGreaterThan(30);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("MATS AND BRACES FROM THE NORTH-EAST");
      } else if (sh.number === "G-927") {
        // One rack in its own colors, in gray and as lines.
        const fills = scene.primitives.flatMap((p) => (p.kind === "fill" ? [p] : []));
        expect(new Set(fills.map((p) => p.color)).size).toBeGreaterThan(5);
        expect(fills.some((p) => p.color === undefined)).toBe(true);
      } else if (sh.number === "M-410") {
        const printed = flat(sceneToSvg(scene)).toLowerCase();
        for (const words of ["duct insulation takeoff", "180 sq ft against the duct", "1 insulated elbow", "no insulation"]) expect(printed).toContain(words);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "M-409") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(printed).toContain("WITHIN THE LIMIT");
        expect(printed).toContain("OVER THE LIMIT");
      } else if (sh.number === "M-407") {
        // One live drawing: each blank with its cut and bend lines, and the list.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("SA7-T1-A");
      } else if (sh.number === "M-407R") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const words of ["RS-R1", "RS-R2", "NEUTRAL DIAMETER", "SEPARATE SLEEVE"]) expect(printed).toContain(words);
      } else if (sh.number === "M-318") {
        // Two panels in a section and a plan, and what the check says.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const mark of ["CP-1", "CP-2"]) expect(printed).toContain(mark);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m318-panels")).toBe(true);
      } else if (sh.number === "M-319") {
        // Three charts of a recorded run and its results in tables, with a trial of the unit on night setpoints.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const words of ["RTU-81: MINUTES IN EACH MODE", "RTU-81: ROOM HUMIDITY", "Hot gas reheat, stage 2", "Stage 2, shortest run", "Hours above 60% RH, whole day", "Hours above 60% RH, occupied hours", "TRIAL ONLY: ROOM EMPTY"]) expect(joined(printed)).toContain(drawingCaps(words));
        expect(printed).not.toContain("OUT OF DATE");
      } else if (sh.number === "M-406") {
        // A fan, a fabric duct with every outlet drawn, and its schedule. The duct appears in both.
        const labels = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text.replace(/\u00a0/g, " ")] : []);
        expect(labels.filter((label) => label === "FD-1")).toHaveLength(2);
        expect(labels).toEqual(expect.arrayContaining(["SF-6", "40 x 2 in. orifices at 4, 6 and 8 o'clock", "0.48 in. w.c.", "10 assumed, not confirmed", "GRAND TOTAL"]));
        expect(scene.primitives.filter((p) => p.kind === "circle").length).toBeGreaterThanOrEqual(40);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m406-fabric-duct")).toBe(true);
      } else if (sh.number === "S-538") {
        // Four small details kept sparse so the composed notes read; the notes are what matter.
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s538-arch-manual")).toBe(true);
      } else if (sh.number === "S-537") {
        // Three small details kept sparse so each leader's route reads: the notes, routed and placed, are what matter.
        expect(scene.primitives.length).toBeGreaterThan(100);
        for (const id of ["note-s537-straight", "note-s537-around", "note-s537-manual", "note-s537-duct", "note-s537-pipe", "note-s537-unresolved"]) {
          expect(scene.textBlocks?.some((block) => block.itemId === id)).toBe(true);
        }
      } else if (sh.number === "E-105") {
        // A small cropped ceiling plan: RS-1's two holes ringed live and listed in a live block (no hand-drawn rings).
        expect(scene.primitives.filter((p) => p.kind === "text" && /^A[12]$/.test(p.text))).toHaveLength(2);
        expect(scene.textBlocks?.some((block) => block.itemId === "block-e105-anchor-points")).toBe(true);
      } else if (sh.number === "G-953") {
        // A note and one block: a pasted rate table's import report and the codes it priced, no amounts.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g953-rate-table")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-906") {
        // A note and one table: a synthetic estimate's arithmetic findings by source row, no amounts.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g906-estimate-arithmetic")).toBe(true);
        // The quote belongs in table cells. A result before its section makes the entire row a footnote.
        expect(scene.primitives.some(p => p.kind === "text" && drawingCaps(p.text) === "QUOTE!A7:F7")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-935") {
        // A note and one table: the quantity change between two issues, quantities only.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(printed).toContain("QUANTITY CHANGE SUMMARY");
        expect(joined(printed)).toContain("REINFORCED CONCRETE PIPE");
        expect(printed).not.toContain("PIPE PIPE");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "M-155") {
        // A busway drawn past a wall, and the table of four choices it was ranked first among (showcase-route-compare-m155.test.ts).
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["BUSWAY PAST A WALL", "Blocked: runs into the wall", "Too close: 100 mm from the wall", "Clear, ranked 1, drawn here", "11.00"]) expect(printed).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m155-basis")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "E-207") {
        // A conduit drawn round a column, and the table of routes it was picked from.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["1\" EMT", "North of the column", "22.1", "Runs into the column"]) expect(joined(printed).replace(/&quot;/g, '"')).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-e207-basis")).toBe(true);
      } else if (sh.number === "M-408") {
        // One table of worked airflows and what they leave out.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["2A, two bedrooms", "52.7", "Not calculated", "Not supported"]) expect(joined(printed)).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m408-basis")).toBe(true);
      } else if (sh.number === "G-951") {
        // One note: which chiller supply milestones have their documents and an accepted review (showcase-contract-milestones-g951.test.ts).
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DOCUMENTS MISSING");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g951-contract-milestones")).toBe(true);
      } else if (sh.number === "M-157") {
        // One note: SUB-26-01's two revisions compared line by line (showcase-submittal-revisions-m157.test.ts).
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("NOT YET VALID");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m157-submittal-revisions")).toBe(true);
      } else if (sh.number === "M-156") {
        // One note: SUB-26-01's lines against the selection and ratings (showcase-submittal-lines-m156.test.ts).
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("OUTSIDE TESTED RANGE");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m156-submittal-lines")).toBe(true);
      } else if (sh.number === "M-154") {
        // One note: the coverage read for the data hall's mechanical equipment (showcase-submittal-coverage-m154.test.ts).
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain(drawingCaps("1 not submitted"));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-m154-submittal-coverage")).toBe(true);
      } else if (sh.number === "E-153") {
        // One live schedule: the bill of materials, with two long-lead rows (showcase-bill-of-materials.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-e153-bill-of-materials")).toBe(true);
      } else if (sh.number === "E-154") {
        // One live schedule: the long-lead timeline, two dated rows (showcase-long-lead-timeline.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-e154-long-lead-timeline")).toBe(true);
      } else if (sh.number === "E-155") {
        // One live schedule: busway and tray by length, two long-lead busways (showcase-run-bill-of-materials.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-e155-run-bill-of-materials")).toBe(true);
      } else if (sh.number === "E-170") {
        // One live block: LP-1's declared load scenarios, totals worked out as it draws (showcase-load-scenarios.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(flat(sceneToSvg(scene))).toContain(drawingCaps("Receptacles with EF-1 starting"));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-e170-load-scenarios")).toBe(true);
      } else if (sh.number === "A-1176") {
        // One terrace plan and the purchase quantities from the wall and terrace recipes.
        const printed = flat(sceneToSvg(scene));
        for (const words of ["TERRACE FINISH RECIPE PLAN", "6 SHEETS WITH WASTE", "NOBODY HAS SAID WHAT A PACKAGE COVERS", "TERRACE TILE, REVISION B", "86 BOXES WITH WASTE"]) expect(printed).toContain(words);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1181") {
        const svg = flat(sceneToSvg(scene));
        expect(svg).toContain(drawingCaps("The building alone"));
        expect(svg).toContain(drawingCaps("With its surroundings"));
      } else if (sh.number === "A-1185") {
        expect(scene.textBlocks?.some((block) => block.itemId === "note-a1185-records-basis")).toBe(true);
        expect(flat(sceneToSvg(scene))).toContain(drawingCaps("Hot water port lost"));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-1130") {
        // The design studio's plan and its live room-constraints table (showcase-room-constraints.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-a1130-room-constraints")).toBe(true);
      } else if (sh.number === "G-965") {
        // One live schedule: 219A and the five rooms most like it (showcase-similar-spaces.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g965-similar-spaces")).toBe(true);
      } else if (sh.number === "G-946") {
        // A guide and a bar chart with a printed count for every discipline.
        const ids = new Set(scene.textBlocks?.map(block => block.itemId));
        for (const id of ["heading", "legend", "graph", "basis", "try", "switch", "keep", "find", "reveal", "return", "unchanged", "script"]) {
          expect(ids.has("g946-" + id)).toBe(true);
        }
        const labels = [...ids].filter(id => id?.startsWith("g946-label-"));
        expect(labels.length).toBeGreaterThan(1);
        for (const id of labels) expect(ids.has(id?.replace("-label-", "-count-"))).toBe(true);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["Architecture", "Unclassified", "More tabs", "checks.disciplinesInUse(ctx)"]) expect(joined(printed)).toContain(drawingCaps(text));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-970") {
        // One live schedule: room 101's asset register (showcase-asset-register.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g970-asset-register")).toBe(true);
      } else if (sh.number === "G-997") {
        // One five-row schedule. Check the actual metric labels, missing value and digest.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g997-metrics-package")).toBe(true);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["Starter metrics, 4 of 5 computed", "Slab plan area", "Open questions", "NOT AVAILABLE", "Values digest sha512:"]) {
          expect(printed).toContain(drawingCaps(text));
        }
      } else if (sh.number === "G-987") {
        // One live block: the installed-status filter's key (showcase-install-progress.test.ts).
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("KEY");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-988") {
        // One live block: installed progress against the 4D plan (showcase-install-progress.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("BY STAGE");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "M-620" || sh.number === "M-621" || sh.number === "M-622") {
        // One live block each: the return header's spool schedule, or one spool's cut list (showcase-spool-sheets.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(10);
        expect(scene.textBlocks?.some((block) => block.itemId?.startsWith("block-m6"))).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-978") {
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("DESIGN OPTIONS AGAINST THEIR BASE");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-995") {
        // One live block: the construction stage of four E&SC elements, read from the model as it stands (showcase-stage-membership.test.ts).
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("CONSTRUCTION STAGE (LIVE FROM THE MODEL)");
      } else if (sh.number === "G-975") {
        // One live block: design options side by side, with every column it can't compare named (showcase-design-options.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(120);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("NOT COMPARED, AND WHY");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "M-330") {
        // Two live blocks: synthetic utility years against the model's estimate, month by month (showcase-measured-energy.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(120);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("NOT COMPARED, AND WHY");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-980") {
        // One live schedule: the questions as BCF 3.0 topics (showcase-bcf-topics.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g980-bcf-topics")).toBe(true);
      } else if (sh.number === "G-984") {
        // One live block: the hard clashes on Level 2 as BCF 3.0 topics (showcase-bcf-clash-topics.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g984-bcf-clash-topics")).toBe(true);
      } else if (sh.number === "G-012") {
        // One live schedule: the design metrics, area by use and level (showcase-design-metrics.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g012-design-metrics")).toBe(true);
      } else if (sh.number === "G-990") {
        // One live block: Building B split into bid packages, with the coverage check (showcase-bid-packages.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("LINES IN NO PACKAGE");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-971") {
        // Two HVAC bids leveled within BP-23, the G-990 package (showcase-bids-per-package.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(20);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("HVAC BIDS WITHIN BP-23");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-977") {
        // One live block: the design value report, with what it can't compare or won't show named (showcase-design-value.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(120);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("NOT COMPARED OR NOT SHOWN, AND WHY");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-982") {
        // One live schedule: the questions that came in from BCF files (showcase-bcf-import.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(30);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g982-bcf-import")).toBe(true);
      } else if (sh.number === "G-985") {
        // One live block: the as-built record set check of A-101 and A-106 (showcase-record-set.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("RECORD SET CHECK — AS-BUILT A-101 AND A-106");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-967") {
        // One live schedule: Building B's units in one stage at two grid crossings (showcase-inspection-checklist.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g967-stage-grid-checklist")).toBe(true);
      } else if (sh.number === "G-968") {
        // One live block: Building B's inspection checklist rollup by level and construction stage (showcase-inspection-checklist.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("BY CONSTRUCTION STAGE");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-986") {
        // One live schedule: Level 1's dampers with a box per check (showcase-inspection-checklist.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g986-inspection-checklist")).toBe(true);
      } else if (sh.number === "G-011") {
        // Text only: the site summary's title, scope, five blocks and footer, with no drawing behind them.
        expect(scene.textBlocks?.filter((block) => block.itemId?.startsWith("g011-"))).toHaveLength(8);
        expect(scene.textBlocks?.some((block) => block.itemId === "g011-options")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-465") {
        // A small plan of two round ducts, a beam and a supply duct, and two live readings (showcase-round-clearance.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-468") {
        // The Level 2 slab plan and the coverage read as a note (showcase-floor-coverage.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-472") {
        // The Level 2 terrace plan and the budget read as a note (showcase-floor-area-budget.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(20);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-962") {
        // A small plan of one duct and beam and three live log blocks (showcase-finding-trace.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-963") {
        // A small site office plan and the live gate comparison block (showcase-gate-compare.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "C-112") {
        const svg = sceneToSvg(scene);
        expect(svg).toContain("C-101 GRADING LINES AS 3D CURVES (LIVE FROM THE MODEL)");
        expect(flat(svg)).toContain("SOUTH DRAINAGE SWALE");
      } else if (sh.number === "C-120") {
        // One live table: the site safety zones as the GeoJSON zone file writes them (showcase-site-safety-zones.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-c120-site-safety-zones")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "C-129") {
        // One live table: the C-120 zones period by period over the 4D schedule (showcase-site-safety-series.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-c129-site-safety-series")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-063") {
        // Two live tables: the G-0 sheets, its own row among them, and the plans by discipline (showcase-drawing-index-g063.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(scene.primitives.some((p) => p.kind === "text" && p.text === "LIVE DRAWING INDEX" && p.anchor === "start")).toBe(true);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g063-drawing-index")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "E-943") {
        const svg = sceneToSvg(scene).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
        expect(svg).toContain("SMOKE AND CO DEVICES AGAINST A STATED REQUIREMENT");
        expect(svg).toContain("NO LISTING STATED");
        expect(svg).toContain("NO DEVICE FOR IT IN THE ROOM");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "E-209") {
        // One live block: the lighting sheet check, drawn from E-203 (showcase-lighting-sheet-check.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(60);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("PLANS WITH NORMAL PHOTOMETRICS");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-e209-lighting-sheet-check")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-933") {
        // One live table: the data hall's classification codes and what an IFC export writes (classification-codes-showcase.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain(drawingCaps("IfcClassificationReference"));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g933-ifc-classification")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-952") {
        // One live table: the codes two imported partitions stored and the codes the import left in the file (classification-import-showcase.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("LEFT IN THE LINKED FILE");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g952-ifc-classification-import")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-033") {
        // One bar chart, also on G-032, and a note (showcase-live-charts.test.ts compares the two).
        expect(scene.primitives.length).toBeGreaterThan(50);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("ROOM AREA BY USE");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g033-charts")).toBe(true);
      } else if (sh.number === "C-116") {
        // This sheet contains one schedule. Verify milestones ([MS]), planned/baseline/completion/segment columns, and both directions of lag.
        const cells = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
        expect(cells.filter((v) => v.endsWith(" [MS]"))).toHaveLength(2);
        for (const label of ["IFC WORK SCHEDULE", "PLANNED", "BASELINE", "DONE", "SEG", "100%", "esc-stage-1 FS +5 d", "stage-campus-b-shell FS -14 d", "stage-g908-phase-2", "224"]) {
          expect(cells).toContain(label);
        }
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "C-114") {
        // A few street lines on their own, with their names and credit (showcase-street-reference-c114.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain(drawingCaps("not surveyed"));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "C-303") {
        // One profile drawn from sampled ground stations, the gap marked, and a note (showcase-pipe-ground.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(150);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["NO GROUND", "GROUND (SAMPLED)", "INVERT"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-c303-pipe-ground")).toBe(true);
        // And a note quoting a survey revision review of the same sewer (showcase-cad-utility-revision.test.ts).
        expect(scene.textBlocks?.some((block) => block.itemId === "note-c303-cad-revision")).toBe(true);
        // And one quoting the re-grade of that sewer to revision B, previewed on a copy.
        expect(scene.textBlocks?.some((block) => block.itemId === "note-c303-cad-regrade")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-119") {
        // One elevation of five vents and three fixtures, each labeled where it ends, and what the check says (showcase-vent-open-ends.test.ts).
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["A: THROUGH ROOF", "B: OPEN IN ATTIC", "C: OPEN IN ROOM", "D: CAPPED", "E: OPEN, NO ROOF", "F: LAVATORY, VENT CAPPED", "G: BATHTUB, VENTED", "H: WET VENTED BY G"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-p119-vent-ends")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "M-224") {
        // A small piping plan and its schematic: each coil's own flow on its box, its supply and its return.
        const printed = [...sceneToSvg(scene).replace(/\u00a0/g, " ").matchAll(/(\d+ GPM)</g)].map((m) => m[1]).sort();
        expect(printed).toEqual(["15 GPM", "15 GPM", "15 GPM", "30 GPM", "30 GPM", "30 GPM", "5 GPM", "5 GPM", "5 GPM", "50 GPM"]);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-934") {
        // A table of the import receipt's object checks and a small plan of six objects (showcase-ifc-import-checks-g934.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["Preserved", "Changed", "Unread", "Not carried"]) expect(printed).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g934-ifc-import-checks")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-929") {
        // The linked floor plate page and the handoff row of its area less the shaft (showcase-reference-area.test.ts).
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(scene.primitives.length).toBeGreaterThan(60);
        for (const text of ["REFERENCE AREA FROM THE PAGE", "200.00 m²", "6.00 m²", "194.00 m²", "SHAFT"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g929-reference-area")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-956") {
        // One linked page with a plan and a detail at its own scale, each measured at its scale (showcase-reference-regions.test.ts).
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["ROOM 101", "150.00 m²", "SHAFT S1", "1.68 m²", "DETAIL 3 (1:57)"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g956-reference-regions")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-942") {
        // The linked fire basis page and the fire evidence table, read on the saved model (showcase-fire-evidence.test.ts).
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(scene.primitives.length).toBeGreaterThan(60);
        for (const text of ["FIRE EVIDENCE BY ASSEMBLY", "W-R1", "unverified"]) expect(printed).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g942-engineering-handoffs")).toBe(true);
        // The second table: the electrical load basis, read on the saved model (showcase-load-basis.test.ts in the script kit).
        for (const text of ["ELECTRICAL LOAD BASIS BY CONSUMER", "R-04", "CONNECTED SUBTOTALS"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g942-load-basis")).toBe(true);
        // The third table: the utility service boundary at MDP, read on the saved model (showcase-utility-boundary.test.ts in the script kit).
        for (const text of ["UTILITY SERVICE BOUNDARY", "SERVICE POINT", "STILL MISSING"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g942-utility-boundary")).toBe(true);
        // The fourth table compares transformer candidates for LP-1 without selecting one.
        for (const text of ["TRANSFORMERS COMPARED FOR LP-1", "FAULT AT SECONDARY", "OF 45 kVA", "OF 75 kVA", "OF 112.5 kVA"]) expect(printed).toContain(text);
        // The fifth table: rooftop equipment & roof interface on roof-east-flat and RTU-1 (showcase-handoff-roof-foundation.test.ts).
        for (const text of ["ROOF EQUIPMENT INTERFACE", "ROOF-EAST-FLAT", "RTU-1"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g942-roof-interface")).toBe(true);
        // The sixth table: foundation / pad anchor handoff for F1A, F2A and AF-1 with BP1 (showcase-handoff-roof-foundation.test.ts).
        for (const text of ["FOUNDATION / PAD ANCHOR HANDOFF", "EPSG:2283", "BP1", "RX-2A-UPLIFT"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g942-foundation-handoff")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-947") {
        // One small plan of G-940's rooms, each boxed where Issue 2 changed it and labeled with both counts (risk-report-showcase.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["3 FINDINGS", "2 CHANGED", "NO FINDINGS", "1 CHANGED"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g947-risk-changes")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-948") {
        // The A-101 DWG against its reissued PDF: a note and the live cross-check table, no plan.
        expect(scene.primitives.length).toBeGreaterThan(30);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["A-101 REVISION B: DWG AGAINST ITS PDF", "NOT ON THE PDF", "PDF shows it"]) expect(printed).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g948-cad-revision-pair")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-949") {
        // The linked programme page and the review of its bands (showcase-pdf-gantt.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(30);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["PROGRAMME BANDS BY CONFIRMED DATES", "CONFIRMED", "PENDING", "end date"]) expect(printed).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g949-pdf-gantt")).toBe(true);
      } else if (sh.number === "M-794") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const label of ["0 min after release stopped", "20 min after release stopped", "S = Sample release", "Room air speed (m/s)"]) expect(printed).toContain(drawingCaps(label));
      } else if (sh.number === "A-1263") {
        // A small plan of one wall over the linked DXF, and one note (the A-1263 test above checks the opening).
        expect(scene.primitives.length).toBeGreaterThan(40);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "S-701") {
        // One live calculation block and its note, no views: the seismic base shear table (showcase-seismic-base-shear.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["SEISMIC BASE SHEAR (SYNTHETIC CASE)", "SETS CS", "403.696", "METHOD 2, EQ. 12.8-4 SETS IT: CS =", "0.0672827"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s701-seismic-base-shear")).toBe(true);
      } else if (sh.number === "C-143") {
        // Check both surveyed beds and the uncovered area on this single-view sheet.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
        for (const label of ["BED A, ON THE LEFT", "BED B, ON THE RIGHT", areaText(8e6, unitSystemOf(model)) + " HAS NO GROUND"]) {
          expect(printed).toContain(label);
        }
        expect(scene.textBlocks?.some((block) => block.itemId === "note-c143")).toBe(true);
      } else if (sh.number === "S-702") {
        expect(scene.primitives.length).toBeGreaterThan(100);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["WIND MWFRS PRESSURES (SYNTHETIC CASE)", "23.699", "-19.04 (+GCPI)"]) expect(printed.toUpperCase()).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s702-wind-mwfrs")).toBe(true);
      } else if (sh.number === "S-703") {
        expect(scene.primitives.length).toBeGreaterThan(100);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["DIAPHRAGM SHEAR (SYNTHETIC CASE)", "SHEAR WALL UNIT SHEAR (SYNTHETIC CASE)", "0.800", "3.80"]) expect(printed.toUpperCase()).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s703-diaphragm-shear-wall")).toBe(true);
      } else if (sh.number === "S-704") {
        // A live concrete beam block with no stirrups, and its note (showcase-rc-beam.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["CONCRETE BEAM CHECK (SYNTHETIC CASE)", "NOT PROVEN"]) expect(printed.toUpperCase()).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s704-concrete-beam")).toBe(true);
      } else if (sh.number === "S-705") {
        // A live concrete beam torsion block with a thin flange, and its note (showcase-rc-beam-torsion.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["CONCRETE BEAM TORSION (SYNTHETIC CASE)", "LEFT OUT"]) expect(printed.toUpperCase()).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "note-s705-torsion-flange")).toBe(true);
      } else if (sh.number === "C-142") {
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
        for (const label of ["PLANTS AT A SET SPACING", "LEFT EMPTY WHERE THE BEND", "1.33 cu yd"]) {
          expect(printed).toContain(label);
        }
        expect(sh.id).toBe("sheet-c142");
        expect(scene.textBlocks?.some((block) => block.itemId === "note-c142")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === pathReviewSheet) {
        const printed = flat(sceneToSvg(scene));
        expect(printed).toContain("8% ALONG AND 0% ACROSS AT MOST. OVER A LIMIT.");
        expect(printed).toContain("HAS NO PAVING.");
        expect(printed).toContain("ACCESSIBILITY FINDING.");
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "C-134") {
        // A received control list against the saved benchmarks, worked by reviewSurveyControlList (survey-control-list.test.ts).
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["MATCHES", "DIFFERS", "NEW POINT", "NOT COMPARABLE", "BM-4"]) expect(printed).toContain(text);
        expect(scene.textBlocks?.some((block) => block.itemId === "c134-review")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "A-602") {
        // Only the rows left over from A-601's two columns, so the sheet is sparse (split-schedule.test.ts).
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        expect(printed).toContain(drawingCaps("MARK"));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-a602")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "P-148") {
        // One live block of fixture units and their sources, no views (showcase-fixture-unit-sources.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
      } else if (sh.number === "M-713") {
        // One live commissioning summary block by system, no views (showcase-commissioning.test.ts).
        expect(scene.primitives.length).toBeGreaterThan(100);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number === "G-944") {
        // This sheet is a text report. Check the three IDS outcomes and their evidence on paper.
        const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
        for (const text of ["PASS", "FAIL", "NOT CHECKED", "D-RENO-B", "RS1", "RS2", "Uniclass 2015"]) expect(printed).toContain(drawingCaps(text));
        expect(scene.textBlocks?.some((block) => block.itemId === "note-g944-ids-check")).toBe(true);
        expect(sheetProof(model, sh.id).findings).toEqual([]);
      } else if (sh.number !== "Q-211") {
        expect(scene.primitives.length).toBeGreaterThan(200);
      }
      // The demo server adds the G-708 ceiling level after this build. Its long name ran into A-1162's title block.
      if (sh.number === "A-1162") {
        const served = withUpgradePolicy(() => true, () => executeCommand(model, { type: "create_level", levelId: "lvl-g708-ceiling", name: "G-708 Ceiling grid (merged branch demo)", elevationMm: 2743.2 }));
        if (!served.ok) throw new Error(served.error.message);
        expect(sceneToSvg(buildSheetSceneFor(served.model, sh.id, { projectName: "MutinyBIM Showcase" }))).not.toContain(drawingCaps("G-708"));
      }
      const svg = sceneToSvg(scene);
      expect(svg).toContain("<svg");
      expect(svg).not.toContain("?? DIMENSION REFERENCE MISSING");
      if (sh.number === "G-034") {
        const plain = svg.replace(/\u00a0/g, " ");
        expect(plain).toContain("ISSUED AGAIN LATER");
        expect(plain).toContain("ISSUED FOR COORDINATION");
      }
      if (sh.number === "G-905") {
        const plain = svg.replace(/\u00a0/g, " ");
        expect(plain).toContain("SAME-SCALE PLAN REVIEW");
        expect(plain).toContain("MOVE THE STUDIO");
        expect(plain).toContain("LOCK CHANGED");
      }
      if (sh.number === "G-908") {
        const plain = svg.replace(/\u00a0/g, " ");
        expect(plain).toContain("PLACEHOLDER");
        expect(plain).toContain("NET OPERATING INCOME");
      }
      if (sh.number === "M-301") {
        expect(svg.replace(/\u00a0/g, " ")).toContain("481.25 CFM REQUIRED (SHORT)");
        expect(svg.replace(/\u00a0/g, " ")).toContain("WITHOUT SPLITS: INSUFFICIENT DATA");
      }
      if (sh.number === "A-105") {
        expect(sh.props?.titleBlock).toBe("iso_a3_mutinybim");
        expect(svg).toContain('viewBox="0 0 420 297"');
      }
      if (sh.number === regionSheet) {
        const plain = svg.replace(/\u00a0/g, " ");
        expect(plain).toContain("OUTSIDE PROPOSAL REFUSED");
        expect(plain).toContain("INSIDE PROPOSAL CHANGES ONLY SP-105");
      }
      if (sh.number === "G-024") {
        expect(svg.replace(/\u00a0/g, " ")).toContain("150mm OR 204mm");
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(1);
        expect(svg.replace(/\u00a0/g, " ")).toContain("AUTHOR PDF REVIEW");
        expect(svg.replace(/\u00a0/g, " ")).toContain("90 mm INTERVAL NEEDS REVIEW");
        const exitText = svg.replace(/\u00a0/g, " ");
        expect(exitText).toContain("NEEDS 560 mm, CREDITED 560 mm. MEETS THE SUPPLIED WIDTH CRITERIA.");
        expect(exitText).toContain("CREDITED WIDTH UNKNOWN");
      }
      if (sh.number === "G-023") {
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(1);
        expect(svg.replace(/\u00a0/g, " ")).toContain("SYNTHETIC SUBMISSION PREFLIGHT");
        expect(svg.replace(/\u00a0/g, " ")).toContain("WORKSHEET 3 CELL C9");
      }
      if (sh.number === "Q-001") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("D-01 RESERVED-DISABLED, D-02 EXPECTED");
        expect(plainSvg).toContain("PROJECT VALUES COPIED: 0");
      }
      if (sh.number === "G-057") {
        const plain = svg.replace(/\u00a0/g, " ");
        expect(plain).toContain("GROWING HALL");
        expect(plain).toContain("TRANSFER DEPOT");
        expect(plain).toContain("REFERENCE-ONLY");
        expect(plain).toContain(drawingCaps("FAR SECTION ELEVATION 2928 mm"));
        expect(plain).toContain(drawingCaps("FAR SECTION ELEVATION 3392.424 mm"));
        expect(plain).toContain("REGENERATE IN PLACE");
        expect(plain).toContain(drawingCaps("3050 mm"));
        expect(plain).toContain(drawingCaps("Rebuilt members: 1. Held legs: 1."));
        expect(plain).toContain(drawingCaps("FLOOR, ROOF AND WALLS FROM GRID STATIONS"));
        // 5 m at 15% lifts the gable's ridge underside from 3400 to 4150 mm.
        expect(plain).toContain(drawingCaps("the ridge underside is 4150 mm and its top 4350 mm"));
        expect(plain).toContain(drawingCaps("4 native floor and roof elements and 3 perimeter envelope walls"));
      }
      if (sh.number === "G-025") {
        expect(scene.textBlocks?.length ?? 0).toBeGreaterThanOrEqual(1);
        expect(svg).toContain("PROJECT NO.");
        expect(svg).toContain("AI-SUMMARY-CHECK");
        expect(svg).toContain("P-SYN-025");
        expect(svg).toContain("CONTRACT NO.");
        expect(svg).toContain("AG-SYN-462");
        expect(svg.replace(/\u00a0/g, " ")).toContain("WHICH ADDED ELEMENTS CHANGED A RESULT");
        const lighting = svg.replace(/\u00a0/g, " ");
        expect(lighting).toContain("11.81 fc BEFORE AND 2.94 fc WITH BOTH ADDITIONS.");
        expect(lighting).toContain("WITHOUT VAV-1 THE AVERAGE IS 11.81 fc. WITHOUT R-1 THE AVERAGE IS 2.94 fc.");
        expect(lighting).toContain("REMOVING VAV-1 RESTORES THE EARLIER READING");
        expect(lighting).toContain("NO MODELED WALLS");
        expect(lighting).toContain("WHICH-ELEMENTS-CHANGED FOR A WALLED ROOM");
        const sprinklerNotes = svg.replace(/\u00a0/g, " ");
        expect(sprinklerNotes).toContain("AREA REVIEW ASSUMPTION");
        expect(sprinklerNotes).toContain("EGRESS REVIEW ASSUMPTION");
        expect(sprinklerNotes.match(/Sprinklered \[specified\]/gi)).toHaveLength(2);
      }
      if (sh.number === "Q-005") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("SECTION DRAWING: CANDIDATE");
        expect(plainSvg).toContain("SUPPLIER REACTIONS: MISSING");
        expect(plainSvg).toContain("NO OWNER ASSIGNED");
        expect(plainSvg).toContain("EVIDENCE SUPPLIED 1, ABSENT 1");
        expect(plainSvg).toContain("SUPPLEMENT REVISIONS: 02 (1), 03 (1).");
        expect(plainSvg).toContain("SUPPLIED METADATA ONLY.");
        expect(plainSvg).toContain("UNSEEN INSTRUCTIONS WERE NOT REVIEWED.");
        expect(plainSvg).toContain("0 OF 6 READY. ASK FOR THE PAD HEIGHT. IT BLOCKS 6 OF 6 OPTIONS.");
        expect(flat(plainSvg)).toContain("4 OF 6 READY. ASK FOR THE BREAKER RATING. IT BLOCKS 2 OF 6 OPTIONS.");
        expect(plainSvg).toContain("RUN THE BLOCKING-INPUT SCRIPT.");
        // The longer intake note must end above the equipment options note.
        const [intakeNote, optionsNote] = ["note-q005-intake-brief", "note-q005-blocking-input"].map((id) => scene.textBlocks!.find((b) => b.itemId === id)!);
        expect(intakeNote!.origin.y + intakeNote!.layout.height).toBeLessThan(optionsNote!.origin.y);
      }
      if (sh.number === "G-704") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("CLIENT CORRESPONDENCE ADDRESS: MASKED");
        expect(plainSvg).toContain("CONTRACT IDENTIFIER: UNCONFIRMED");
        expect(plainSvg).toContain("SAMPLE-A17");
        expect(plainSvg).toContain("PHYSICAL SITE FOR THIS DRAFT: FICTIONAL PARCEL WEST");
        expect(plainSvg).not.toContain("INTERNAL CONTACT EXAMPLE");
      }
      if (sh.number === "G-700") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("CONSULTANT MARKUPS: 2027-01-13");
        expect(plainSvg).toContain("RECAP NOTE: 2027-01-10");
        expect(plainSvg).toContain("APPROVAL: PENDING EVENT");
        expect(plainSvg).toContain("2027-01-19 TO 2027-01-22 (ESTIMATE)");
        expect(plainSvg).not.toMatch(/2027-02-26|SHOWCASE-PRIVATE-MAIN-TERMS|INTERNAL OWNER DEADLINE(?!S WITHHELD)|MAIN-ONLY/);
      }
      if (sh.number === "A-151") {
        expect(svg.replace(/\u00a0/g, " ")).toContain("BUILDING B — TIER III ENTERPRISE DATA CENTER");
      }
      if (sh.number === "E-152") {
        expect(svg.replace(/\u00a0/g, " ")).toContain("BUILDING B — DATA HALL OVERHEAD CABLE TRAY GRID");
        const view = model.elements["view-data-hall-electrical"];
        if (view?.kind !== "view") throw new Error("Missing view-data-hall-electrical");
        const visible = visibleViewLevelElements(model, view).filter((el) => el.id.startsWith("show-hall-"));
        expect(visible.filter((el) => el.kind === "run_segment").length).toBeGreaterThanOrEqual(24);
      }
      if (sh.number === "M-152") {
        expect(svg.replace(/\u00a0/g, " ")).toContain("BUILDING B — DATA HALL ROUTING");
        const view = model.elements["view-data-hall-mechanical"];
        if (view?.kind !== "view") throw new Error("Missing view-data-hall-mechanical");
        const visible = visibleViewLevelElements(model, view).filter((el) => el.id.startsWith("show-hall-"));
        expect(visible.filter((el) => el.kind === "run_segment").length).toBeGreaterThanOrEqual(14);
        expect(buildViewScene(model, view.id).scene.primitives.length).toBeGreaterThan(40);
      }
      if (sh.number === "G-721") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("STAGE-CAMPUS-B-SHELL");
        expect(plainSvg).toContain("STAGE-CAMPUS-B-MEP");
      }
      if (sh.number === "G-901") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("OPEN DATA CABLE TRAY");
        expect(plainSvg).toContain("LIQUID COOLING SUPPLY");
        expect(plainSvg).toContain("REMOVE CHILLED-WATER HEADER");
        expect(plainSvg).toContain("-$4,800.00");
        for (const text of ["SLATTED SOFFIT", "WASTE (10%)", "20 slats", "60 m", "6 m", "66 m", "22 pieces", "16 slats", "48 m", "4.8 m", "52.8 m", "18 pieces", "54 m"]) expect(plainSvg).toContain(drawingCaps(text));
      }
      if (sh.number === "G-953") {
        const plainSvg = svg.replace(/\u00a0/g, " ").replace(/&quot;/g, '"');
        for (const text of ["PASTED UNIT RATES", "A PRICE LIST FROM A PASTED TABLE OF UNIT RATES", "9 rows read, 7 accepted, 2 rejected, 1 rate rounded to whole cents, 1 breakdown gap", "rate is blank",
          'unit "SY" isn\'t a bim-units code', "unit rate exceeds breakdown parts", "Coverage of the campus model:", "6 of 9 coded groups matched, 1 unused table row", "05 12 00", "09 91 00", "qto.volume", "23 64 26"]) expect(plainSvg).toContain(drawingCaps(text));
        expect(plainSvg).not.toMatch(/\$\d/);
      }
      if (sh.number === "G-906") {
        const plainSvg = svg.replace(/\u00a0/g, " ");
        for (const text of ["ESTIMATE ARITHMETIC CHECK", "BOQ!A12:F12", "amount_mismatch", "BOQ!A15:F15", "negative_not_deduction",
          "BOQ!A23:F23", "possible_subtotal", "equals BOQ!A21:F21 + BOQ!A22:F22", "BOQ!F16", "subtotal_mismatch", "material difference",
          // The same estimate reconciled with the budget, with checkReport: standings beside the findings on each line's rows.
          "RECONCILED WITH BUDGET-03 REV R2, WITH CHECKREPORT", "03 Concrete / slab-on-grade", "missing budget",
          "Result: budget arithmetic clean; estimate arithmetic 5 findings.",
          // A change order quote checked against the owner's own priceDelta pricing of the same lines.
          "CHANGE ORDER PCO-001-QUOTE REV A", "26 Electrical / busway", "Quote!A7:F7", "23 HVAC / chw-piping",
          "Result: owner pricing clean, its credit a marked deduction; quote 2 findings.", "(CHW header piping) (no rate)"]) expect(plainSvg).toContain(drawingCaps(text));
        expect(plainSvg).not.toMatch(/\$\d/);
      }
      if (sh.number === "G-902") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("A-151");
        expect(plainSvg).toContain("M-152");
      }
      if (sh.number === "G-026") {
        const plainSvg = joined(svg);
        for (const text of [
          "SPECIFICATION REFERENCE CENSUS",
          "087100",
          "099100",
          "section:0:code",
          "missing",
          "not_assessed",
          "R1 (stale)",
          "R2 (partial)",
          "(complete)",
        ]) {
          expect(plainSvg).toContain(drawingCaps(text));
        }
      }
      if (sh.number === "G-710") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("SURVEY: READ-ONLY");
        expect(plainSvg).toContain("STRUCTURE: AMBIGUOUS");
        expect(plainSvg).toContain("REVIEW/BASE.DXF: READY (COPY)");
        expect(plainSvg).toContain("REVIEW/NOTES.TXT: COLLISION (LINK)");
        expect(plainSvg).toContain("REVIEW/GRID.DXF: SOURCE-UNAVAILABLE (LINK)");
      }
      if (sh.number === "Q-211") {
        const plainSvg = svg.replace(/\u00a0/g, " ");
        expect(plainSvg).toContain("TWO PLAN REGIONS");
        expect(plainSvg).toContain("WAY OUT BLOCKED: PUMP SKID P-Q211");
        const fit = technicalRoomFitSchedule(model, SHOWCASE_TECHNICAL_ROOM_FIT);
        expect(fit.variants).toMatchObject([
          { regionId: "region-fit-a", footprint: {status:"inside_plan"}, clearances: [{ id:"service",status:"inside_plan" }, {id:"headroom",status:"unmeasurable"}],
            removal: { status: "clear", pathInRegion: true, reachesDoor: true, doorWideEnough: true, blockedBy: [], swingSweeps: { clearances: [], parts: [] } } },
          { regionId: "region-fit-b", footprint: {status:"inside_plan"}, clearances: [{ id:"service",status:"crosses_plan" }, {id:"headroom",status:"unmeasurable"}],
            removal: { status: "blocked", pathInRegion: true, reachesDoor: true, doorWideEnough: true, blockedBy: ["q211-skid"] } },
        ]);
      }
      if (sh.number === "G-707") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("CLOSE A FINISHED BRANCH WITHOUT DELETING IT");
        expect(flat(plainSvg)).toContain("MEP TEST BRANCH (CARRIED INTO UNIFIED SET)");
        expect(plainSvg).toContain("NOTHING IS DELETED");
        expect(plainSvg).toContain("REOPEN THE SAME BRANCH FROM MAIN");
        expect(plainSvg).toContain("BRANCH-REOPEN");
        expect(plainSvg).toContain("CRAH-1");
      }
      if (sh.number === "G-712") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("AN OLD RECORD THE REBASE NEVER CHANGES DOES NOT BLOCK IT");
        expect(plainSvg).toContain("ACCESS PANELS (STORED MATERIAL NAME)");
        expect(plainSvg).toContain("BRANCH-REBASE-WARNINGS");
      }
      if (sh.number === "G-708") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("INTEGRATE TRADES ON A SHARED BRANCH BEFORE MAIN");
        expect(plainSvg).toContain("PLUMBING (CONDENSATE INTERFACE)");
        expect(plainSvg).toContain("A MERGE INTO MAIN IS REFUSED");
        expect(plainSvg).toContain("LOCKED_ON_TARGET");
        expect(plainSvg).toContain("THE ELEMENT'S ID, KIND AND NAME AND EACH FIELD");
        expect(plainSvg).toContain("NEVER THREE COPIES");
      }
      if (sh.number === "G-709") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("A BRANCH AWAITING MERGE APPROVAL IS NEVER LOST");
        expect(plainSvg).toContain("REVIEW THE MERGE PROPOSAL UNDER IT.");
        expect(plainSvg).toContain("MERGED OR CLOSED, EACH WITH ITS STATE");
        expect(plainSvg).toContain("MERGE APPROVED PARTS LANDS THOSE AND THE BRANCH STAYS OPEN");
        expect(plainSvg).toContain("RUN THE BRANCH-PROPOSALS EXAMPLE");
        expect(plainSvg).toContain("PULLREQUESTS.CONFLICTS(CTX)");
        expect(plainSvg).toContain("NAMES THEM");
      }
      if (sh.number === "G-713") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("ASK ON YOUR BRANCH, READ ACROSS BRANCHES");
        expect(plainSvg).toContain("QUESTIONS_ON_OTHER_BRANCHES");
        expect(plainSvg).toContain("NEVER READ");
      }
      if (sh.number === "G-705") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("READ THE CONSEQUENCES, NOT THE LABEL");
        expect(plainSvg).toContain("APPLY-CONSEQUENCES EXAMPLE");
        expect(plainSvg).toContain("CTX.CONSEQUENCES()");
      }
      if (sh.number === "G-731") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("KEEP OR DROP EACH CHANGE BEFORE IT IS APPLIED");
        expect(plainSvg).toContain("STUDIO PHONE ROOM AND GLAZING PASS");
        expect(plainSvg).toContain("KEEP-SOME-CHANGES EXAMPLE");
      }
      if (sh.number === "G-706") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("THE IFC EXPORT IS EXCLUDED");
        expect(plainSvg).toContain("ORDINARY APPROVAL GATE");
      }
      if (sh.number === "G-058") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("NATIVE SUBSYSTEM REVIEW");
        expect(plainSvg).toContain("ASSEMBLY BOUNDARIES");
        expect(plainSvg).toContain("VERIFIED GEOMETRY AND RECIPROCAL JOINS ARE REPORTED SEPARATELY.");
        expect(plainSvg).toContain("FERTIGATION ROUTE IS UNRESOLVED");
        expect(plainSvg).toContain("ALIGNED REFERENCES ARE NOT CONNECTIONS");
      }
      if (sh.number === "C-100") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("PARKING BAY SUMMARY SCHEDULE");
        expect(plainSvg).toContain("SOUTH CUSTOMER PARKING BAY");
        expect(plainSvg).toContain("SITE EASEMENT SCHEDULE");
        expect(plainSvg).toContain("10' PUBLIC UTILITY EASEMENT (NORTH)");
        expect(plainSvg).toContain("SITE PLAN LEGEND");
        expect(plainSvg).toContain("SITE STATISTICS &amp; ZONING COMPLIANCE SUMMARY");
        expect(plainSvg).toContain("PARCEL-B1");
        expect(plainSvg).not.toContain("LOT-7A");
      }
      if (sh.number === "C-101") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("STORM STRUCTURE SCHEDULE");
        expect(plainSvg).toContain("STORM PIPE SCHEDULE");
        expect(plainSvg).toContain("STORM CATCHMENT SCHEDULE");
        expect(plainSvg).toContain("GRADING SURFACE SCHEDULE");
        expect(plainSvg).toContain("EARTHWORK CUT &amp; FILL SUMMARY");
        expect(plainSvg).toContain("EXISTING GRADE");
        expect(plainSvg).toContain("PROPOSED PAD");
        expect(plainSvg).toContain("SITE CONSTRAINT REVIEW: 1 MEETS SUPPLIED CRITERIA, 1 UNRESOLVED. NOT A DESIGN APPROVAL.");
        expect(plainSvg).toContain("C-1 SOUTH APRON &amp; ROOF");
        expect(plainSvg).toContain("CI-1");
        expect(plainSvg).toContain("SMH-1");
        expect(plainSvg).toContain("OF-1");
        expect(plainSvg).not.toContain("CE-1");
        // Bug #7: C-101 prints project elevations and says where project zero sits in NAVD88; no canned FFE.
        const c101Text = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
        expect(c101Text).toEqual(expect.arrayContaining(["ELEVATIONS: PROJECT", "PROJECT ZERO = 102.00' NAVD88", "PROPOSED BUILDING PAD — FFE 0.00'"]));
      }
      if (sh.number === "C-107") {
        // The grade controls are site concrete, not 32 ft² of building floor.
        const footprintIds = new Set(discoverBuildingGeometry(model).groundFootprints.map((f) => f.elementId));
        for (const id of ["slab-c107-flush", "slab-c107-raised"]) {
          expect(model.elements[id]).toMatchObject({ kind: "slab", typeId: "type-slab-civil-concrete" });
          expect(footprintIds.has(id)).toBe(false);
        }
        const plain = svg.replace(/\u00a0/g, " ");
        expect(plain).toContain("10% MAXIMUM GRADE");
        expect(plain).toContain("A  /  SU-30  /  TERRAIN PASS  /  6.0% PEAK");
        expect(plain).toContain("B  /  SU-30  /  TERRAIN CONFLICT  /  12.0% PEAK");
        // At 7.8 m the rise is 576 mm. At 8.1 m it is 612 mm, over 10% of 6096 mm.
        expect(plain).toContain("STA 0+26.57 ft  /  GRADE EXCEEDED");
      }
      if (sh.number === "C-110") {
        expect(svg.replace(/\u00a0/g, " ")).toContain("WHERE DOES THE YARD HOLD WATER?");
        const yards = readSurfacePonding(model.elements);
        const closed = yards.find(p => p.surfaceId === "gs-c110-yard")?.result;
        expect(closed?.status).toBe("ok");
        expect(closed?.pockets).toHaveLength(1);
        // Sum 120 triangular sectors, then use the pyramid volume formula.
        const area = 60 * 10_000 ** 2 * Math.sin(Math.PI / 60);
        const pocket = closed?.pockets[0];
        expect(pocket?.depthMm).toBeCloseTo(900, 5);
        expect(pocket?.areaMm2).toBeCloseTo(area, 1);
        expect(pocket?.volumeMm3).toBeCloseTo(area * 900 / 3, 0);
        expect(yards.find(p => p.surfaceId === "gs-c110-open")?.result).toMatchObject({ status: "ok", pockets: [] });
        const unknown = yards.find(p => p.surfaceId === "gs-c110-unknown")?.result;
        expect(unknown?.pockets).toHaveLength(1);
        expect(unknown?.pockets[0]).toMatchObject({ classification: "not-proven", unknownReasons: [expect.stringContaining("unknown rim")] });
        expect(svg).toContain("PONDING");
        expect(svg).toContain("NO MODELLED POCKET");
        const shared = yards.find(p => p.surfaceId === "gs-c110-shared")?.result;
        expect(shared?.pockets).toHaveLength(1);
        expect(shared?.pockets[0]).toMatchObject({
          classification: "intended-basin", basinId: "c110-basin-a", coveringBasinIds: ["c110-basin-a", "c110-basin-b"],
        });
        expect(shared?.pockets[0]?.volumeMm3).toBeCloseTo(area * 900 / 3, 0);
        expect(svg.replace(/\u00a0/g, " ")).toContain(drawingCaps("Covering basins: c110-basin-a, c110-basin-b"));
        expect(sheetProof(model, sh.id).findings).toEqual([]);
        expect(svg).toContain("NOT PROVEN");
      }
      if (sh.number === "C-108") {
        const plain = svg.replace(/\u00a0/g, " ");
        for (const issue of ["CROSS SLOPE EXCEEDED", "HIGH CENTRED", "FRONT OVERHANG STRIKE", "REAR OVERHANG STRIKE"]) {
          expect(plain).toContain(`STA 0+00.00 ft  /  ${issue}`);
        }
        expect(plain).toContain("STA 0+11.81 ft  /  GRADE EXCEEDED");
        expect(plain).toContain(drawingCaps("880 mm TRENCH"));
        // The mixed lane keeps its witnessed grade conflict despite missing ground;
        // the mild lane has no such witness and must remain unevaluated.
        expect(plain).toContain("SU-30  /  10% GRADE + GAP  /  TERRAIN CONFLICT");
        expect(plain).toContain("STA 0+00.00 ft  /  GRADE EXCEEDED");
        expect(plain).toContain("SU-30  /  2% GRADE + GAP  /  TERRAIN NOT EVALUATED");
        expect(plain).toContain("STA 0+00.00 ft  /  OFF SURFACE");
        expect(plain).toContain(drawingCaps("SU-30  /  Low first  /  TERRAIN CONFLICT"));
        expect(plain).toContain(drawingCaps("SU-30  /  High first  /  TERRAIN CONFLICT"));
        expect(plain).toContain(drawingCaps("SU-30  /  Exact step  /  TERRAIN NOT EVALUATED"));
        expect(plain).toContain(drawingCaps("SU-30  /  Equal heights  /  TERRAIN PASS"));
        expect(plain.match(/TERRAIN NOT EVALUATED/g)).toHaveLength(2);
      }
      if (sh.number === "C-109") {
        const plain = svg.replace(/\u00a0/g, " ");
        // The pad runs from 0.98 to 1.97 ft. Every lower contour is ground the bucket took.
        for (const label of ["FG 0'", "FG -1'", "FG -2'"]) expect(plain).toContain(">" + label + "<");
        const replay = scene.textBlocks?.find(block => block.itemId === "c109-replay");
        const north = scene.primitives.find(p => p.kind === "text" && p.text === "N");
        if (!replay || north?.kind !== "text") throw new Error("Missing C-109 replay note or north arrow.");
        expect(replay.origin.y + replay.layout.height).toBeLessThan(north.at.y - north.size);
        expect(plain).toContain("REBUILT FROM SIX SAVED CUTS   /   ALL 24 POINTS AND 42 TRIANGLES MATCH THE EXCAVATED PAD.");
        expect(plain).toContain(drawingCaps("FIRST PASS   /   4 BITES, 12.0 yd³ IN PLACE, 2 TRUCK LOADS   /   9.17 m³ IN PLACE"));
        expect(plain).toContain(drawingCaps("SECOND PASS   /   2 BITES, 6.0 yd³ IN PLACE, 1 TRUCK LOAD   /   4.59 m³ IN PLACE"));
      }
      if (sh.number === "C-001") {
        const text = svg.replace(/\u00a0/g, " ");
        expect(text).toContain("441 POINTS");
        expect(text).toContain("800 TRIANGLES");
        expect(text).toContain(drawingCaps("MISSED RISE   /   22 m"));
      }
      if (sh.number === "C-106") {
        // Bug #7: the same grading in NAVD88 — contours on whole datum feet, FFE from the Level 1 slab top.
        const c106Text = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
        expect(c106Text).toEqual(expect.arrayContaining(["ELEVATIONS: NAVD88", "PROJECT ZERO = 102.00' NAVD88", "PROPOSED BUILDING PAD — FFE 102.00' NAVD88"]));
        const contourFeet = c106Text.filter((t) => /^(EG|FG) -?\d+'$/.test(t)).map((t) => Number(t.slice(3, -1)));
        expect(contourFeet.length).toBeGreaterThan(0);
        expect(contourFeet.every((ft) => ft > 90 && ft < 110)).toBe(true);
      }
      if (sh.number === "C-103") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("PHASED E&amp;SC QUANTITY TAKEOFF");
        expect(plainSvg).toContain("E&amp;SC BMP LEGEND");
        expect(plainSvg).toContain("CI-1 INLET / IP-1 SILT SACK");
        expect(plainSvg).toContain("PHASE 1");
        expect(plainSvg).toContain("PHASE 2");
      }
      if (sh.number === "C-104") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("PLANT SCHEDULE");
        expect(plainSvg).toContain("LANDSCAPE &amp; BUFFER COMPLIANCE SUMMARY");
        expect(plainSvg).toContain("LANDSCAPE LEGEND");
      }
      if (sh.number === "C-105") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("EXTERIOR SITE LUMINAIRE SCHEDULE");
        expect(plainSvg).toContain("WP-4");
        expect(plainSvg).toContain("EXTERIOR SITE PHOTOMETRICS &amp; DARK-SKY SUMMARY");
        expect(plainSvg).toContain("LP-1");
        expect(plainSvg).not.toContain("TRESPASS");
        expect(plainSvg).not.toMatch(/\bCHECK\b/);
        expect(plainSvg).toContain("PASS");
      }
      if (sh.number === "C-102") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("SITE UTILITY LEGEND");
        expect(plainSvg).toContain("SITE UTILITY PIPE SCHEDULE");
        expect(plainSvg).toContain("SITE UTILITY APPURTENANCE SCHEDULE");
        expect(plainSvg).toContain("SITE UTILITIES DESIGN BASIS");
        expect(plainSvg).toContain("COVER TO PROPOSED GRADE AT BOTH ENDS");
        expect(plainSvg).toContain("/ BOTTOM");
        expect(plainSvg).toContain("FH-1");
        expect(plainSvg).toContain("PIV-1");
        expect(plainSvg).toContain("FDC-1");
        expect(plainSvg).toContain("SAN MH-1");
        // The site sewer to CO-1 falls at the 1/4 in per ft its route names, and the schedule reads that from the model.
        const sewer = model.elements["san-site-100-s1"];
        if (sewer?.kind !== "run_segment") throw new Error("C-102's sewer to CO-1 is missing");
        expect(((sewer.start.z - sewer.end.z) / (sewer.start.y - sewer.end.y)) * 12).toBeCloseTo(0.25, 3);
        expect(plainSvg).toContain("2.08%");
        expect(plainSvg).toContain("1000 GPM");
        expect(plainSvg).not.toContain("SHALLOW");
        expect(plainSvg).not.toContain("NO SURFACE");
      }
      if (sh.number === "C-301") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("STORM LINE A PROFILE");
        expect(plainSvg).toContain("STORM BRANCH B PROFILE");
        expect(plainSvg).toContain("FIRE MAIN PROFILE");
        expect(plainSvg).toContain("SCALE: 1&quot; = 10' H, 1&quot; = 2' V");
        expect(plainSvg).toContain("CI-1");
        expect(plainSvg).toContain("SMH-1");
        expect(plainSvg).toContain("OF-1");
        expect(plainSvg).toContain("PIV-1");
        expect(plainSvg).toContain("SANITARY CROSSING");
        expect(plainSvg).toContain("EPSG:2283");
        expect(plainSvg).not.toContain("INV INV");
      }
      if (sh.number === "C-302") {
        const plainSvg = joined(svg);
        expect(plainSvg).toContain("10-YR STORM PIPE CAPACITY COMPUTATIONS");
        expect(plainSvg).toContain("10-YR HEC-22 HGL / EGL COMPUTATIONS");
        expect(plainSvg).toContain("FHWA HEC-22 INLET CAPACITY CURVE");
        expect(plainSvg).toContain("STORMWATER DETENTION ROUTING");
        expect(plainSvg).toContain("VOLUME RESIDUAL");
        expect(plainSvg).toContain("NEAR-DRY CHAMBER TEST");
        expect(plainSvg).toContain("PEAK STORAGE 10.653");
        expect(plainSvg).toContain("PEAK FLOW 0.000132");
        expect(plainSvg).toContain("TEST BASIN: REFUSED AT");
        expect(plainSvg).toContain("CAPACITY EXCEEDED");
        // The 10-year storm holds the rainfall table's 5-minute, 1-, 2- and 24-hour depths, and the pond gets the last.
        expect(plainSvg).toContain("DESIGN STORM (ALTERNATING BLOCKS)");
        expect(plainSvg.split("0.51 / 1.90 / 2.30 / 4.44 in")).toHaveLength(3);
        expect(plainSvg).toContain("24-hr P = 4.44 in");
        // The storm falls over its 24 hours. Dropped in one burst, it would peak at 26.15 cfs.
        expect(plainSvg).toContain("INFLOW PEAK (STORM TIMED IN 5 MIN BLOCKS): 5.67 cfs");
        expect(plainSvg).toContain("OUTFALL RIPRAP APRON");
        // Depths given in place of the built-in table change the flow, and the sheet says both are made up.
        expect(plainSvg).toContain("10-YR FLOW AT OF-1: 0.55 cfs FROM THE BUILT-IN RAINFALL TABLE");
        expect(plainSvg).toContain("0.64 cfs FROM GIVEN DEPTHS OF 0.60 in / 5 MIN, 0.95 in / 10 MIN, 2.20 in / 60 MIN (BOTH MADE UP)");
      }
      if (sh.number === "E-201") {
        expect(svg.replace(/\u00a0/g, " ")).toContain("AFC 42 KA");
        // The live schedule points to both read-only examples for load details.
        expect(svg.replace(/\u00a0/g, " ")).toContain(drawingCaps("electrical-outage"));
        expect(svg.replace(/\u00a0/g, " ")).toContain(drawingCaps("standby-sources"));
        expect(svg.replace(/\u00a0/g, " ")).toContain(drawingCaps("electrical-supply-path"));
        expect(svg.replace(/\u00a0/g, " ")).toContain(drawingCaps("Seed MDP to RTU-1: modeled path (3 steps)."));
        expect(svg).toMatch(/\d+(?:\.\d+)?\s*kVA/i);
      }
      if (sh.number === "M-501") {
        const plain = svg.replace(/\u00a0/g, " ");
        expect(plain).toContain("TRANE YHK072 CANDIDATE");
        expect(plain).toContain("6-TON");
        expect(plain).toContain("INSULATED ROOF CURB");
        expect(plain).toContain("HOODED WALL CAP");
      }
      if (sh.number === "E-202") {
        expect(svg).toContain("LIGHTING CONTROLS");
        expect(svg).toContain("<a ");
      }
      if (sh.number === "E-203") {
        expect(svg).toContain("PHOTOMETRICS (NORMAL)");
        expect(svg).toContain("EGRESS LIGHTING (NFPA 101) — PASS PER PATH");
        expect(svg).toContain("40:1 PER MODELED PATH.");
        expect(svg).toContain("PHOTOMETRIC SUMMARY SCHEDULE");
        expect(svg).toContain("EMERGENCY / EGRESS LIGHTING COMPLIANCE SCHEDULE");
      }
      if (sh.number === "M-301") {
        // Level 2 and the grille offset are stored separately at 3 658 mm and 2 591 mm.
        const metric = sceneToSvg(buildSheetSceneFor(showcaseInUnits(model, "metric"), sh.id, { projectName: "MutinyBIM Showcase" }));
        for (const [drawing, spot, height] of [[svg, "+20'-6&quot;", "8'-6&quot;"], [metric, "+6 249 mm", "2 591 mm"]] as const) {
          const text = drawing.replace(/\u00a0/g, " ");
          expect(text).toContain("PROJECT SPOT ELEVATIONS");
          expect(text).toContain("SAMPLE DUCT MIDPOINT   EL. " + spot);
          expect(text).toContain("EXHAUST GRILLE INSERTION   EL. " + spot);
          expect(text).toContain("HEIGHT ABOVE THIS FLOOR   " + height);
          expect(text.split("EL. " + spot)).toHaveLength(3);
        }
      }
      if (sh.number === "P-103") {
        const text = svg.replace(/\u00a0/g, " ");
        expect(text).toContain("OUTLET 1 psig");
        expect(text.match(/Refused \(drop\)/gi)).toHaveLength(2);
      }
      if (sh.number === "M-101") {
        // Level 1 Mech HVAC plan uses viewTopRef: "level_above" so 10'-8" plenum trunks show cleanly,
        // and Air Device Schedule + plan display canonical Type Marks (SD-1, RG-1, EG-1).
        expect(svg).toContain("SD-1");
        expect(svg).toContain("RG-1");
        expect(svg).toContain("EG-1");
        expect(svg).toContain("20&quot;X10&quot;");
      }
      if (sh.number === "S-101") {
        expect(svg).toContain("PAD FOOTING SCHEDULE");
        expect(svg).toContain("F5.0");
        expect(svg).toContain("F6.0");
        // Columns are called out by section and base plate, never by mark.
        expect(svg).toContain(drawingCaps("W10x33"));
        expect(svg).not.toContain("C25B");
      }
      if (sh.number === "S-102") {
        expect(svg).not.toContain("PSF LL)");
        // The Showcase roof decks are typed concrete today, so they take the concrete note.
        expect(svg).toContain("CONC SLAB REINF");
        expect(svg).toContain(drawingCaps("W18x35"));
      }
      if (sh.number === "S-103") {
        // The Level 2 framing piece-mark plan (#1238): beams and columns tagged with their marks.
        expect(svg).toContain("B2-A3");
      }
      if (sh.number === "S-301") {
        expect(svg).toContain("STRUCTURAL COLUMN SCHEDULE");
        expect(svg).toContain("STRUCTURAL BEAM FRAMING SCHEDULE");
        expect(svg).toContain("W10×33");
        expect(svg).toContain("W16×26");
      }
      if (sh.number === "S-502") {
        // The live struct.prestressed_member block (#1224): the 12DT34-like tee's checks, each with its ACI 318-19 clause.
        // Keep the design assumptions clear of the Arch D title block (100 mm plus the border).
        const basis = scene.textBlocks?.find((block) => block.itemId === "note-s502-basis");
        if (!basis) throw new Error("S-502 is missing the basis of design");
        expect(basis.origin.x + basis.layout.width).toBeLessThan(scene.paper.x - 12.7 - 100);
        expect(basis.layout.overflow).toBe(false);
        expect(svg).toContain("DT-1 PRESTRESSED DOUBLE TEE CHECK (ACI 318-19)");
        expect(svg).toContain("STRENGTH: MU ≤ PHI MN");
        expect(svg).toContain("TABLE 24.5.3.1");
        expect(svg.replace(/\u00a0/g, " ")).toContain("NOT CHECKED: VCI/VCW");
      }
    }
  });

  it("keeps the full S-301 schedules inside the border and clear of the basis note", () => {
    const sheet = model.elements["sheet-s301"];
    const note = model.elements["note-s301-basis"];
    if (sheet?.kind !== "sheet" || note?.kind !== "drawing_item" || !note.note) throw new Error("Missing S-301 or basis note");
    const paper = sheetPaper(sheet);
    const origin = note.points[0]!;
    // Schedule rows grow down from the placed top left. Check the live frame after all framing is present.
    const tables = sheetViewports(model, sheet);
    expect(tables.map(({ viewport }) => viewport.id).sort()).toEqual(["vp-sched-beams", "vp-sched-column-pieces", "vp-sched-columns"]);
    for (const { viewport, view } of tables) {
      const { center, size } = frameForViewport(model, viewport, view);
      const left = center.x - size.x / 2;
      const bottom = center.y + size.y / 2;
      expect(center.y - size.y / 2).toBeGreaterThan(12);
      expect(bottom).toBeLessThan(paper.y - 12);
      if (left < origin.x + note.note.box.width) expect(bottom).toBeLessThan(origin.y);
    }
  });

  it("keeps isolated studies out of campus quantities, handoff and the linked plan", () => {
    const studies = ["group-g030-visibility", "group-g058-trial", "group-s505-footings", "group-s509-annotation", "group-s520-foundation-anchors", "group-s521-anchorage", "group-s533-own-sections", STEEL_BUILDING_GROUP, RING_GRID_GROUP, FOOTING_STEP_GROUP, "group-s602-steel-bay", "group-s605-secondary-girder", PAD_DESIGN_GROUP, PAD_HSS_GROUP, STEM_WALLS_GROUP];
    const members = new Set<string>();
    for (const group of studies) {
      const ids = Object.values(model.elements).filter(el => el.groupId === group).map(el => el.id);
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) members.add(id);
    }
    // Only Level 1 walls feed the linked CAD. Neither face of the G-058 trial wall belongs in it.
    const cad = model.elements["cad-arch-plan-l1"];
    const trial = model.elements["g058-wall"];
    const cadVectors = cad?.kind === "drawing_underlay" ? underlayVectorsOf(model.elements, cad) : null;
    if (cad?.kind !== "drawing_underlay" || !cadVectors || trial?.kind !== "wall") throw new Error("Missing CAD or wall trial");
    expect(cadVectors.cadUnit).toBe("ft");
    const walls = cadVectors.segments.filter(s => s[4] === 0);
    expect(walls.length).toBeGreaterThan(0);
    expect(walls.some(([x1, y1, x2, y2]) =>
      Math.abs((x1 + x2) * 304.8 - trial.start.x - trial.end.x) < 1 &&
      Math.abs((y1 + y2) * 304.8 - trial.start.y - trial.end.y) <= trial.thickness + 1,
    )).toBe(false);

    for (const id of ["view-sched-campus-takeoff", "view-quantity-handoff", "view-sched-rtu"]) {
      const view = model.elements[id];
      if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`Missing schedule ${id}`);
      const paper = scheduleV2Paper(model, view.props.scheduleV2);
      if (paper.kind !== "list") throw new Error(`Expected list schedule ${id}`);
      const measured = paper.table.evaluated.elementIds.flat();
      expect(measured).toContain("rtu-1");
      expect(measured.filter(member => members.has(member))).toEqual([]);
      expect(measured).not.toContain("g030-generic-proxy");
      expect(measured).not.toContain("g030-explicit-rtu");
    }
    const inventory = model.elements["view-sched-walls"];
    if (inventory?.kind !== "view" || !inventory.props?.scheduleV2) throw new Error("Missing A-103 wall schedule");
    const paper = scheduleV2Paper(model, inventory.props.scheduleV2);
    if (paper.kind !== "list") throw new Error("Expected A-103 wall rows");
    const wallIds = paper.table.evaluated.elementIds.flat();
    expect(wallIds.length).toBeGreaterThan(0);
    expect(wallIds.filter(id => members.has(id))).toEqual([]);
    // The dedicated S-505 takeoff must still list each footing, including the stepped and joined examples.
    const local = model.elements[FOOTING_BODIES_SCHEDULE_VIEW];
    if (local?.kind !== "view" || !local.props?.scheduleV2) throw new Error("Missing S-505 schedule");
    const study = scheduleV2Paper(model, local.props.scheduleV2);
    if (study.kind !== "list") throw new Error("Missing S-505 rows");
    expect(study.table.evaluated.elementIds.flat().sort()).toEqual([...FOOTING_BODY_IDS].sort());
  });

  it("distinguishes the pile cap from adjacent pads in the detailed footing schedule", () => {
    const view = model.elements["view-sched-footings"];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("Missing footing schedule");
    const paper = scheduleV2Paper(model, view.props.scheduleV2);
    if (paper.kind !== "list") throw new Error("Expected a list of footings");
    const { headings, rows, elementIds } = paper.table.evaluated;
    expect(headings.slice(0, 2)).toEqual(["MARK", "KIND"]);
    // The schedule covers all 39 campus foundations and the four S-501 pads.
    expect(rows).toHaveLength(43);
    for (const id of [...SHOWCASE_PRECAST_BAY_IDS.footings, ...SHOWCASE_STEEL_BAY_IDS.footings, ...FOOTING_BODY_IDS, ...PEDESTAL_IDS, ...PEDESTAL_PAD_IDS, ...POST_ON_BEAM_IDS.footings, ...RAFTER_PLATES_IDS.footings, ...Object.values(FLOOR_OPENINGS_IDS.footings), ROOF_FRAMING_IDS.strip, ROOF_FRAMING_IDS.ridgeStrip, ROOF_FRAMING_IDS.northStrip, ...STRUCTURAL_ANNOTATION_FOOTINGS, DOUBLE_TEE_TROUGH_IDS.footing, ...FOUNDATION_ANCHORS_IDS.footings, DOOR_CLEARANCE_IDS.footing, ...RING_GRID_IDS.footings, ...Object.values(FOOTING_STEP_IDS), ...ANCHORAGE_SUPPORT_IDS, ...Object.values(FOUNDATION_TYPES_ELEMENTS).flat(), PAD_DESIGN_FOOTING, PAD_HSS_FOOTING, ...STEM_WALLS_FOOTINGS.map((f) => f.id), ...STEEL_BUILDING.footings, ...GRAVITY_TRANSFER_IDS.footings, ...LATERAL_SHOWCASE_IDS.footings, ...RESIDENTIAL_DESIGN_IDS.footings, ...SLOPED_FOOTINGS, ...HOUSE_IDS.footings, ...MASONRY_IDS.footings, ...MASONRY_SUPPORTS_IDS.footings, ...FOUNDATION_LAYOUT_IDS.footings]) expect(elementIds.flat()).not.toContain(id);
    expect(elementIds.flat()).not.toContain(ROUTE_PROPOSALS.footingId);
    expect(rows.filter((row) => row[1] === "Pad")).toHaveLength(42);
    const entry = (id: string) => rows[elementIds.findIndex((ids) => ids.includes(id))]?.slice(0, 2);
    for (const n of [1, 2, 3, 4]) expect(entry(`s501-ftg-c${n}`)).toEqual([`F${n}`, "Pad"]);
    expect(entry("ftg-dh-D3-DC")).toEqual(["FD-D3DC", "Pile cap"]);
    expect(entry("ftg-dh-D2-DC")).toEqual(["FD-D2DC", "Pad"]);
    expect(elementIds.flat().filter((id) => id.startsWith("pile-dh-"))).toEqual([]);
  });

  it("lists pads by type on S-101 and keeps the pile cap in its own family", () => {
    const viewport = model.elements["vp-sched-footings"];
    if (viewport?.kind !== "viewport") throw new Error("Missing the S-101 schedule viewport");
    expect(viewport.viewId).toBe("view-sched-footing-types");
    const view = model.elements[viewport.viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("Missing footing schedule");
    const paper = scheduleV2Paper(model, view.props.scheduleV2);
    if (paper.kind !== "list") throw new Error("Expected a list of footing types");
    const { headings, elementIds } = paper.table.evaluated;
    expect(headings.slice(0, 2)).toEqual(["MARK", "L × B"]);
    const cap = model.elements["ftg-dh-D3-DC"];
    const pad = model.elements["ftg-dh-D2-DC"];
    if (cap?.kind !== "component" || pad?.kind !== "component") throw new Error("Missing the Data Hall cap or pad");
    // Every foundation drawn names a type, so none is left out of a schedule for lack of one.
    expect(cap.typeId).toBeDefined();
    expect(pad.typeId).toBeDefined();
    const typeOf = (id: string) => model.elements[id];
    const capType = typeOf(cap.typeId!);
    const padType = typeOf(pad.typeId!);
    if (capType?.kind !== "element_type" || padType?.kind !== "element_type") throw new Error("Missing a foundation type");
    expect(capType.values?.["struct.fnd_family"]).toBe("pile_cap");
    expect(padType.values?.["struct.fnd_family"]).toBe("pad");
    // The pad schedule carries the pad's type and not the cap's.
    expect(elementIds.flat()).toContain(padType.id);
    expect(elementIds.flat()).not.toContain(capType.id);
  });

  it("keeps the S-151 pile note consistent with the S-101 cap mark in metric", () => {
    const metric = showcaseInUnits(model, "metric");
    const scene = buildSheetSceneFor(metric, "sheet-s151", { projectName: "Showcase" });
    const text = sceneToSvg(scene).replace(/\u00a0/g, " ");
    expect(text).toContain("PILE CAP FD-D3DC");
    expect(text).toContain("406 mm DIAMETER PILES");
    expect(text).toContain("12.192 m LONG");
    expect(sheetProof(metric, "sheet-s151", { projectName: "Showcase" }).counts.unit_leak).toBe(0);
  });

  it.each([
    ["S-601", SHOWCASE_PRECAST_BAY_IDS.footings[0], "PF-1"],
    ["S-602", SHOWCASE_STEEL_BAY_IDS.footings[0], "SF-1"],
    ["S-508", POST_ON_BEAM_IDS.footings[0], "TF-1"],
    ["S-603", DOUBLE_TEE_TROUGH_IDS.footing, "F-5"],
    ["S-527", FOUNDATION_TYPES_ELEMENTS.pads[0], "F5.0"],
    ["S-532", MEMBER_COPY_IDS.footingWest, "MV-F1"],
    ["P-109", DOOR_CLEARANCE_IDS.footing, "P109-F1"],
    ["P-149", ROUTE_PROPOSALS.footingId, "P149-F1"],
  ] as const)("keeps detailed schedule membership when the pile cap and a %s pad swap marks", (_sheet, padId, padMark) => {
    const view = model.elements["view-sched-footings"];
    const cap = model.elements["ftg-dh-D3-DC"];
    const pad = model.elements[padId];
    if (view?.kind !== "view" || !view.props?.scheduleV2 || cap?.kind !== "component" || pad?.kind !== "component") {
      throw new Error("Missing foundation schedule, cap or study pad");
    }
    const swapped = { ...model, elements: {
      ...model.elements,
      [cap.id]: { ...cap, values: { ...cap.values, mark: padMark } },
      [pad.id]: { ...pad, values: { ...pad.values, mark: "FD-D3DC" } },
    } };
    const paper = scheduleV2Paper(swapped, view.props.scheduleV2);
    if (paper.kind !== "list") throw new Error("Expected a list of footings");
    const { elementIds, rows } = paper.table.evaluated;
    expect(rows).toHaveLength(43);
    expect(elementIds.flat()).not.toContain(pad.id);
    expect(rows[elementIds.findIndex(ids => ids.includes(cap.id))]?.slice(0, 2)).toEqual([padMark, "Pile cap"]);
  });

  it("checks the full column head at C2B-2 on S-301 and notices a lowered deck", () => {
    const sheet = buildSheetSceneFor(model, "sheet-s301", { projectName: "Showcase" });
    expect(sceneToSvg(sheet).replace(/\u00a0/g, " ")).toContain("COLUMN C2B-2");
    const deck = model.elements["deck-roof-west"];
    if (deck?.kind !== "slab") throw new Error("Missing roof deck");
    const engine = new LintEngine(activeLintRules().filter(rule => rule.id === "struct.column_head_contact"));
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);
    engine.build({ ...model, elements: { ...model.elements, [deck.id]: { ...deck, thickness: deck.thickness + 50 } } });
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([
      expect.objectContaining({ elementIds: ["c2b-head", "col-l2-2b", deck.id], message: expect.stringContaining("overlap") }),
    ]);
  });

  it("exercises the full @permitzip/bim-pack-structural gravity load path, column constraints, tributary zones, and footing lint", () => {
    // 1. Level-tied, continuous multi-story, and fixed-height columns preserve exact vertical spans
    const continuous = model.elements["col-l1-1"];
    const l1Grid = model.elements["col-l1-1a"];
    const balcony = model.elements["col-l1-2s"];
    expect(continuous?.kind).toBe("column");
    expect(l1Grid?.kind).toBe("column");
    expect(balcony?.kind).toBe("column");
    if (continuous?.kind === "column" && l1Grid?.kind === "column" && balcony?.kind === "column") {
      // Continuous L1 → ROOF (22'-0" - 4" = 21'-8" = 6604 mm)
      expect(columnVerticalSpan(model.elements, continuous, 0).heightMm).toBeCloseTo(22 * 304.8 - Math.round(4 * 25.4), 0);
      // Level-tied L1 → L2 (12'-0" - 4" = 11'-8" = 3556 mm)
      expect(columnVerticalSpan(model.elements, l1Grid, 0).heightMm).toBeCloseTo(12 * 304.8 - Math.round(4 * 25.4), 0);
      // Explicit fixed-height exterior balcony column (11'-4" = 3454 mm)
      expect(columnVerticalSpan(model.elements, balcony, 0).heightMm).toBeCloseTo(12 * 304.8 - Math.round(8 * 25.4), 0);
    }

    // 2. Full gravity load path: Roof & Floor decks + RTU-1 equipment weight → Beams → Columns → Footings
    const lp = structuralLoadPath(model);
    // S-202 intentionally has no modeled supports.
    // S-601's precast bay (#1226) is left out: its concrete members have no catalogue section to weigh, and its
    // girders are drawn as plain rectangular envelopes without catalogue ledges. Its seats are checked by struct.bearing_length.
    // S-602's conceptual steel bay is left out the same way: the load path follows ends to columns only, and its
    // members state no catalogue section. struct.steel_connectivity checks its connections.
    // S-505's footings (footings of every kind drawn at their thickness) stand under no column, so they carry no load,
    // and neither do its two pedestals and their pads (no column bears on them).
    // S-506's own-section members are a section demonstration, not a frame: its beams rest on nothing.
    // S-510's tubes are the same: a section demonstration whose beams rest on nothing and whose columns have no foundation.
    // S-508's timber frame (#1513) and S-535's rafters on stud walls have no catalogue section either; their own tests cover them.
    // S-520's anchored footings stand under bare columns with nothing above them: a placement demonstration, not a frame.
    // The S-528 and S-529 pads are designed from typed reactions, not the frame: its column carries nothing modelled above it.
    // S-527 is a construction-type and quantity study. Its pads and strip carry no columns.
    // S-611's, S-612's and S-613's wood houses carry their loads by walls and wood posts, not columns.
    // S-622's garage footings carry walls.
    const studySupports: string[] = [...FOUNDATION_TYPES_ELEMENTS.pads, FOUNDATION_TYPES_ELEMENTS.alternate, FOUNDATION_TYPES_ELEMENTS.strip, ...STEM_WALLS_FOOTINGS.map((f) => f.id), ...STEEL_BUILDING.footings, ...GRAVITY_TRANSFER_IDS.footings, ...LATERAL_SHOWCASE_IDS.footings, ...Object.values(PORTAL_FRAMES_IDS.footings), ...RESIDENTIAL_DESIGN_IDS.footings, ...SLOPED_FOOTINGS, ...HOUSE_IDS.footings, ...LOAD_PATH_IDS.footings, ...MASONRY_IDS.footings, ...MASONRY_SUPPORTS_IDS.footings, ...FOUNDATION_LAYOUT_IDS.footings];
    const studyFootings = lp.footings.filter((f) => studySupports.includes(f.id));
    expect(studyFootings.map((f) => f.id).sort()).toEqual(studySupports.slice().sort());
    expect(studyFootings.map((f) => f.load.total)).toEqual(studySupports.map(() => 0));
    // S-532 has four independently anchored study pads, outside the building totals.
    const movedBays = [MEMBER_MOVE_IDS, MEMBER_COPY_IDS];
    for (const ids of movedBays) {
      for (const id of [ids.west, ids.east]) expect(lp.columns.find(c => c.id === id)?.load.total).toBe(0);
      for (const id of [ids.footingWest, ids.footingEast]) expect(lp.footings.find(f => f.id === id)?.load.total).toBe(0);
      expect(lp.unsupportedBeamEnds.filter(u => u.beamId === ids.girder)).toEqual([]);
    }
    const bay = new Set<string>([...movedBays.flatMap(ids => Object.values(ids)), ...studySupports, ...FOUNDATION_LAYOUT_IDS.posts, ...FOUNDATION_LAYOUT_IDS.pedestals, ...Object.values(SHOWCASE_STEEL_BAY_IDS).flat(), ...Object.values(SHOWCASE_PRECAST_BAY_IDS).flat(), ...FOOTING_BODY_IDS, ...PEDESTAL_IDS, ...PEDESTAL_PAD_IDS, ...Object.values(SECTION_OUTLINE_IDS), ...Object.values(HSS_TUBE_IDS), ...Object.values(POST_ON_BEAM_IDS).flat(), ...Object.values(RAFTER_PLATES_IDS).flat(), ...STRUCTURAL_ANNOTATION_COLUMNS, ...STRUCTURAL_ANNOTATION_FOOTINGS, ...Object.values(FOUNDATION_ANCHORS_IDS).flat(), DOOR_CLEARANCE_IDS.footing, ...RING_GRID_IDS.footings, ...Object.values(FOOTING_STEP_IDS), ...ANCHORAGE_SUPPORT_IDS, ...ANCHORAGE_PLATE_IDS, PAD_DESIGN_COLUMN, PAD_DESIGN_FOOTING, PAD_HSS_COLUMN, PAD_HSS_FOOTING]);
    // Trace the new S-610 eave beam separately from the campus column and pad counts.
    expect(lp.unsupportedBeamEnds.filter(u => u.beamId === ROOF_FRAMING_IDS.beam)).toEqual([]);
    for (const post of ROOF_FRAMING_IDS.posts) {
      expect(lp.columns.find(c => c.id === post)?.bearsOn).toEqual({ kind: "footing", id: ROOF_FRAMING_IDS.strip });
      bay.add(post);
    }
    expect(lp.footings.find(f => f.id === ROOF_FRAMING_IDS.strip)?.columnIds.slice().sort()).toEqual([...ROOF_FRAMING_IDS.posts].sort());
    bay.add(ROOF_FRAMING_IDS.strip);
    // The ridge and north strips take roof reactions in S-610's transfer study.
    // Neither supports a column in the campus column-load model.
    for (const id of [ROOF_FRAMING_IDS.ridgeStrip, ROOF_FRAMING_IDS.northStrip]) {
      expect(lp.footings.find(f => f.id === id)?.columnIds).toEqual([]);
      bay.add(id);
    }
    // P-149 deliberately routes around a column on its own pad. Verify that
    // load path separately so it cannot hide a missing campus member.
    const { columnId, footingId } = ROUTE_PROPOSALS;
    const routeColumn = lp.columns.find((c) => c.id === columnId);
    const routePad = lp.footings.find((f) => f.id === footingId);
    expect(routeColumn?.bearsOn).toEqual({ kind: "footing", id: footingId });
    expect(routePad?.columnIds).toEqual([columnId]);
    expect(routePad?.load.total).toBeGreaterThan(0);
    expect(routePad?.load.total).toBe(routeColumn?.load.total);
    bay.add(columnId);
    bay.add(footingId);
    // Isolated S-605 checks bearing separately. Preserve the campus count below.
    const study = Object.values(model.elements).filter((el) => el.groupId === "group-s605-secondary-girder");
    // S-628 carries two bearing walls through its own gravity transfer. Neither footing supports a column.
    for (const id of Object.values(FLOOR_OPENINGS_IDS.footings)) {
      expect(model.elements[id]?.groupId).toBe(FLOOR_OPENINGS_GROUP);
      expect(lp.footings.find((f) => f.id === id)).toMatchObject({ columnIds: [], load: { total: 0 } });
      bay.add(id);
    }
    // S-625's, S-645's and S-648's footings carry wood walls, which their own gravity path loads. S-658's bay and canopy
    // carry their own steel deck; showcase-metal-deck.test.ts checks those loads.
    for (const el of Object.values(model.elements)) if (["group-s625-loads", "group-s643-wood-engineering", "group-s648-raked-wall", "group-s658-metal-deck"].includes(el.groupId ?? "")) bay.add(el.id);
    const studyIds = new Set<string>(study.map(el => el.id));
    expect(lp.columns.filter(c => studyIds.has(c.id))).toHaveLength(6);
    const studyPads = lp.footings.filter(f => studyIds.has(f.id));
    expect(studyPads).toHaveLength(6);
    for (const pad of studyPads) expect(pad.load.total).toBeGreaterThan(0);
    for (const id of studyIds) bay.add(id);
    // S-527 draws its pile cap to show the type; no column stands on it.
    bay.add(FOUNDATION_TYPES_ELEMENTS.cap);
    // A-1177's column is a furniture obstacle in an isolated sample office.
    // Keep the unsupported-column check below, and count campus members separately.
    expect(model.elements["a1177-column"]).toMatchObject({ kind: "column", groupId: "group-a1177" });
    expect(lp.columns.filter(c => c.id === "a1177-column")).toHaveLength(1);
    bay.add("a1177-column");
    // S-603's tees and A-202's tee bear on two walls each, which the load path doesn't follow yet (#1214).
    // S-522's joists touch the girder in plan, but neither end of any of its three beams
    // has a column below it. Retain each end in the load path report.
    // S-636's beam carries steel joists; its columns are not modelled, and the sheet says so.
    const unsupported = [...Object.values(BEAM_END_STRETCH_IDS), STEEL_DECKS.ell.supports[2],
      "ramp-dt-1", "ramp-dt-2", "ramp-sp-s", "ramp-sp-n", "s603-dt-a", "s603-dt-b", "a202-dt", ...STUD_SPACE_IDS.headers, ...HUNG_PANELS_IDS.purlins,
      // G-465's beam only stands over a round duct to show its clearance range; it carries nothing.
      ROUND_CLEARANCE_BEAM];
    expect(lp.unsupportedBeamEnds.filter((u) => !bay.has(u.beamId)).map((u) => `${u.beamId}:${u.end}`).sort()).toEqual(
      unsupported.flatMap((id) => [`${id}:start`, `${id}:end`]).sort(),
    );
    // S-501 precast bay (#1214): three 12DT30s bear on L42/24 and IT42/24 ledges, SP72/8 spandrels bear on PC24X24 column faces,
    // and every member's self-weight reaches the four columns and footings with zero unsupported ends.
    expect(lp.unsupportedBeamEnds.filter((u) => u.beamId.startsWith("s501-"))).toEqual([]);
    for (const dt of ["s501-dt1", "s501-dt2", "s501-dt3"]) {
      const b = lp.beams.find((x) => x.id === dt);
      expect(b?.startSupport).toMatchObject({ kind: "girder", id: "s501-lb1" });
      expect(b?.endSupport).toMatchObject({ kind: "girder", id: "s501-it1" });
    }
    expect(lp.beams.find((x) => x.id === "s501-sp1")).toMatchObject({
      startSupport: { kind: "column", id: "s501-col-c1" },
      endSupport: { kind: "column", id: "s501-col-c3" },
    });
    expect(lp.beams.find((x) => x.id === "s501-sp2")).toMatchObject({
      startSupport: { kind: "column", id: "s501-col-c2" },
      endSupport: { kind: "column", id: "s501-col-c4" },
    });
    for (const girderId of ["s501-lb1", "s501-it1"]) {
      const g = lp.beams.find((x) => x.id === girderId);
      expect(g?.pointLoads.map((p) => p.sourceMemberId).sort()).toEqual(["s501-dt1", "s501-dt2", "s501-dt3"]);
    }
    const s501FootingDead = ["c1", "c2", "c3", "c4"].reduce((sum, c) => sum + (lp.footings.find((f) => f.id === `s501-ftg-${c}`)?.load.dead ?? 0), 0);
    const s501MemberDead =
      ["s501-dt1", "s501-dt2", "s501-dt3", "s501-lb1", "s501-it1", "s501-sp1", "s501-sp2", "s501-tb1", "s501-tb2"].reduce((sum, id) => {
        const b = lp.beams.find((x) => x.id === id);
        return sum + (b ? b.uniformDead * b.span : 0);
      }, 0) +
      frameOf(model).columns.filter((c) => c.id.startsWith("s501-col-")).reduce((sum, c) => sum + ((c.section?.weight ?? 0) * (c.topZMm - c.baseZMm)) / 1000, 0);
    expect(s501FootingDead).toBeCloseTo(s501MemberDead, 3);
    const s522 = BEAM_END_STRETCH_IDS;
    const receiving = lp.beams.find((b) => b.id === s522.girder);
    expect(receiving?.pointLoads).toEqual([]);
    for (const joist of [s522.short, s522.long]) {
      expect(lp.beams.find((b) => b.id === joist)?.endSupport).toBeNull();
    }
    expect([...lp.problems].sort()).toEqual(SHOWCASE_LOAD_PATH_WARNINGS);
    expect(lp.beams.length).toBeGreaterThanOrEqual(68);
    expect(lp.columns.filter((c) => !bay.has(c.id)).length).toBe(70); // E-207's one + 48 campus columns + S-501's four PC24X24s + two on S-507 + two on S-533 + S-603's PC-6 through the tees' joint + A-203's four posts + A-204's one + A-1120's three warehouse columns + G-962's two + S-545's two
    expect(lp.footings.filter((f) => !bay.has(f.id)).length).toBe(45); // E-207's one + 38 campus pads + one pile cap + S-501's four + S-603's F-5
    // S-531's strip footings carry walls, not columns: the column load path has nothing to give them.
    for (const f of lp.footings.filter((x) => !bay.has(x.id))) {
      expect(f.load.total).toBeGreaterThan(0);
    }
    // RTU-1 (1,300 lb operating weight allowance on East Roof) transfers into East Studio footings
    expect(lp.footings.some((f) => f.load.equipment > 0)).toBe(true);
    // Continuous column C25B receives both L2 floor and Roof gravity reactions
    const c25bLoad = lp.columns.find((c) => c.id === "col-l1-1");
    expect(c25bLoad?.load.dead ?? 0).toBeGreaterThan(0);
    expect(c25bLoad?.load.live ?? 0).toBeGreaterThan(0);

    // 3. Tributary zones computed for one-way structural deck framing beams
    const frame = frameOf(model);
    const strips = frame.beams.flatMap((b) => beamStrips(frame, b));
    expect(strips.length).toBeGreaterThanOrEqual(10);

    // Campus columns bear on pads or the pile cap. The S-506, S-507, S-510, S-533, S-545, A-203, A-204 and G-962 samples and A-1120's warehouse columns have no foundation.
    // S-508's TP-9 stands on a beam, which footingUnsupportedAll does not follow.
    expect(footingUnsupportedAll(model).flatMap((f) => f.elementIds).sort()).toEqual([
      SECTION_OUTLINE_IDS.cross, SECTION_OUTLINE_IDS.h, HSS_TUBE_IDS.squareColumn, HSS_TUBE_IDS.rectColumn, COLUMN_RESECTION_IDS["RS-C1"], COLUMN_RESECTION_IDS["RS-C2"], OWN_SECTION_IDS["OS-C1"], OWN_SECTION_IDS["OS-C2"], SHEAR_PLATE_IDS.start, SHEAR_PLATE_IDS.end, POST_ON_BEAM_IDS.upperPosts[4], ...SHELL_CROSSINGS_IDS.posts, ...STUD_SPACE_IDS.posts, ...FEEDBACK_LOG_COLUMNS,
      "a1120-column-b2", "a1120-column-b3", "a1120-column-b4", "a1177-column",
    ].sort());
  });

  it("integrates vent trees onto sanitary risers only, never onto domestic water risers", () => {
    const graph = plumbingDiagramGraph(model.elements, {
      systemKinds: ["domestic_cold_water", "domestic_hot_water", "sanitary", "vent"],
    });
    const hasService = (node: (typeof graph.roots)[number], service: string): boolean =>
      node.service === service || node.children.some((c) => hasService(c, service));
    const waterRoots = graph.roots.filter((r) => r.service === "domestic_cold_water");
    const sanitaryRoots = graph.roots.filter((r) => r.service === "sanitary");
    expect(waterRoots.length).toBeGreaterThan(0);
    expect(sanitaryRoots.length).toBeGreaterThan(0);
    for (const w of waterRoots) expect(hasService(w, "vent")).toBe(false);
    expect(sanitaryRoots.some((r) => hasService(r, "vent"))).toBe(true);
  });
  it("opens as a metric model for the #659 demo (BIM_DEV_UNITS=metric) with every element unchanged", () => {
    expect(unitSystemOf(model)).toBe("imperial");
    const metric = showcaseInUnits(model, "metric");
    expect(unitSystemOf(metric)).toBe("metric");
    expect(metric.elements).toEqual(model.elements);
    expect(showcaseInUnits(metric, "metric")).toBe(metric);
  });
  it("keeps legacy createDemoModel('f-a-demo') intact for existing fixtures and E2E specs", () => {
    const legacy = createDemoModel("f-a-demo");
    const legacyEls = elementValues(legacy.elements).filter((el) => !("deleted" in el && el.deleted));
    expect(legacy.modelId).toBe("f-a-demo");
    expect(legacyEls.some((el) => el.kind === "duct_segment")).toBe(true);
    expect(legacyEls.some((el) => el.kind === "sheet")).toBe(false);
  });

  it("showcases floor-hosted floor boxes, view range, per-view hidden elements, filtered >=60A one-line, multi-line leader notes, and locked service gear", () => {
    const fb1 = model.elements["fb-studio-1"];
    const fb2 = model.elements["fb-conf-1"];
    expect(fb1?.kind).toBe("part");
    expect(fb2?.kind).toBe("part");
    if (fb1?.kind === "part" && fb2?.kind === "part") {
      expect(fb1.host).toBeUndefined();
      expect(fb2.host).toBeUndefined();
    }

    const mechL1 = model.elements["view-mech-l1"];
    expect(mechL1?.kind).toBe("view");
    if (mechL1?.kind === "view") {
      expect(mechL1.props?.hiddenElementIds).toContain("cafe-island-l1");
      expect(resolveViewProps(model.elements, mechL1).props.viewTopRef).toBe("level_above");
    }

    const distOneLine = model.elements["view-oneline-dist"];
    expect(distOneLine?.kind).toBe("view");
    if (distOneLine?.kind === "view") {
      expect(distOneLine.props?.diagram?.hints?.minLoadRatingA).toBe(60);
      expect(distOneLine.props?.diagram?.hints?.phaseScope).toBe("new");
      const ev = evaluateDiagram(model.elements, distOneLine, "imperial");
      expect(ev?.items.length ?? 0).toBeGreaterThan(10);
    }

    expect(model.elements["note-elec-fb1"]?.kind).toBe("drawing_item");
    expect(model.elements["note-elec-clearance"]?.kind).toBe("drawing_item");
    expect(model.elements["sheet-e001"]?.kind).toBe("sheet");
    expect(model.elements["note-e001-general"]?.kind).toBe("drawing_item");
    expect(model.elements["note-e001-demo"]?.kind).toBe("drawing_item");

    // Verify E-101 renders merged NEC 110.26 working-space clearances cleanly in halftone dashed lines
    const e101 = buildSheetSceneFor(model, "sheet-e101", { projectName: "MutinyBIM Showcase" });
    const e101Svg = sceneToSvg(e101);
    expect(e101Svg).toContain("110.26");
    expect(e101Svg).toContain('stroke-dasharray="2.2 1.2"');

    // Verify E-001 renders the Standard General Notes library blocks
    const e001 = buildSheetSceneFor(model, "sheet-e001", { projectName: "MutinyBIM Showcase" });
    const e001Svg = sceneToSvg(e001).replace(/\u00A0/g, " ");
    expect(e001Svg).toContain("ELECTRICAL");
    expect(e001Svg).toContain("UNDO AN EQUIPMENT TYPE CHANGE");
    expect(e001Svg).toContain("DELETE AND UNDO");
    expect(e001Svg).toContain("PREPARE-AUTHORED");
    expect(e001Svg).toContain("PREPARE-DEFAULTS");
    expect(model.elements["vp-undo-phase-review"]).toMatchObject({ kind: "viewport", sheetId: "sheet-e001", viewId: "view-undo-phase-review" });
    expect(model.elements["group-review-already"]).toMatchObject({ kind: "wall", groupId: "bulk-review-target", phaseCreated: "phase-esc-1" });

    // Verify One-Line diagram renders existing-phase SD-1(E) in halftone and demolished SD-2(D) dotted + halftone,
    // AND intelligently shrinks a panel bus bar when child loads are squished closer together via nodeOffsets.
    const fullOneLine = model.elements["view-oneline"];
    expect(fullOneLine?.kind).toBe("view");
    if (fullOneLine?.kind === "view") {
      const ev = evaluateDiagram(model.elements, fullOneLine, "imperial");
      expect(ev?.items.some((it) => it.lineStyle?.tone === "halftone" && !it.lineStyle.pattern)).toBe(true);
      expect(ev?.items.some((it) => it.lineStyle?.tone === "halftone" && it.lineStyle.pattern === "dotted")).toBe(true);

      const heavyHorizSpans = (items: readonly { shape: string; points: readonly { x: number; y: number }[]; lineStyle?: { weight?: string } }[]) =>
        items
          .filter((it) => it.shape === "line" && it.lineStyle?.weight === "heavy" && it.points.length >= 2 && Math.abs(it.points[0]!.y - it.points[1]!.y) < 0.2)
          .map((it) => Math.abs(it.points[1]!.x - it.points[0]!.x))
          .reduce((sum, w) => sum + w, 0);

      const totalBusBefore = heavyHorizSpans(ev?.items ?? []);
      expect(totalBusBefore).toBeGreaterThan(50);
      const squishedView = {
        ...fullOneLine,
        props: {
          ...fullOneLine.props,
          diagram: {
            ...fullOneLine.props?.diagram!,
            hints: {
              ...fullOneLine.props?.diagram?.hints,
              pins: {
                "hw-mep-1": { dx: 30, dy: 0 },
                "rec-tl": { dx: -30, dy: 0 },
              },
            },
          },
        },
      };
      const evAfter = evaluateDiagram(model.elements, squishedView, "imperial");
      const totalBusAfter = heavyHorizSpans(evAfter?.items ?? []);
      expect(totalBusAfter).toBeLessThan(totalBusBefore - 10);
    }

    // Verify Lighting Plan & Lighting Controls Plan both use chamfered orthogonal wire routing
    const ltg = model.elements["view-elec-ltg"];
    expect(ltg?.kind).toBe("view");
    if (ltg?.kind === "view") {
      expect((resolveViewProps(model.elements, ltg).props as { circuitGraphics?: { style?: string } }).circuitGraphics?.style).toBe("chamfered");
    }
    const ctrl = model.elements["view-elec-ctrl"];
    expect(ctrl?.kind).toBe("view");
    if (ctrl?.kind === "view") {
      expect((ctrl.props as { circuitGraphics?: { style?: string } } | undefined)?.circuitGraphics?.style).toBe("chamfered");
    }

    // Verify special-purpose NEMA 6-20R, Twist-Lock, and Hardwired devices + home-run callouts + hideDeviceMarks on E-101
    expect(model.elements["rec-240v"]?.kind).toBe("part");
    expect(model.elements["rec-tl"]?.kind).toBe("part");
    expect(model.elements["hw-mep-1"]?.kind).toBe("part");
    expect(e101Svg).toContain("240V");
    expect(e101Svg).toContain("#10 CU");
    expect(e101Svg).toContain("(BL)");
    // The opaque controls callout used to cover the new disconnect mark on the upper floor.
    const fanSwitch = e101.primitives.find((p) => p.kind === "text" && p.text === "SD-EF-1");
    const fanControl = e101.primitives.find((p) => p.kind === "text" && p.text === "DDC-1 to EF-1");
    if (fanSwitch?.kind !== "text" || fanControl?.kind !== "text") throw new Error("E-101 needs both the fan disconnect and control labels.");
    expect(fanControl.at.y - fanControl.size).toBeGreaterThan(fanSwitch.at.y);
    const powerView = model.elements["view-elec-power"];
    expect(powerView?.kind).toBe("view");
    if (powerView?.kind === "view") {
      expect(resolveViewProps(model.elements, powerView).props.hideDeviceMarks).toBe(true);
    }

    // Verify per-equipment includeEquipmentIds pins RTU-1 (25A) onto the >=60A Distribution One-Line
    const dist60 = model.elements["view-oneline-dist"];
    expect(dist60?.kind).toBe("view");
    if (dist60?.kind === "view") {
      const ev60 = evaluateDiagram(model.elements, dist60, "imperial");
      expect(ev60?.equipment).toContain("rtu-1");
    }

    // Verify PR #151 + PR #171 live-load vs total-load elastic beam deflection wired into gravity load path + Sheet S-301
    const lp = structuralLoadPath(model);
    const loadedWithDefl = lp.beams.filter((b) => b.maxDeflection !== undefined && b.maxDeflection > 0);
    const loadedWithLiveDefl = lp.beams.filter((b) => b.maxLiveDeflection !== undefined && b.maxLiveDeflection > 0);
    expect(loadedWithDefl.length).toBeGreaterThanOrEqual(12);
    expect(loadedWithLiveDefl.length).toBeGreaterThanOrEqual(12);
    // Clear-span 22' East Studio roof girder G2-B4 carries deck live load + RTU-1 equipment point load -> total > live deflection
    const g2b4 = lp.beams.find((b) => b.id === "bm-l2-b4");
    expect(g2b4?.maxLiveDeflection).toBeGreaterThan(0);
    expect(g2b4?.maxDeflection).toBeGreaterThan(g2b4!.maxLiveDeflection! * 1.15);
    // L2 office floor girder G2-B1 and L2 south balcony beam B2-S1 both carry non-zero live load deflection
    const g2b1 = lp.beams.find((b) => b.id === "bm-l2-b1");
    expect(g2b1?.maxLiveDeflection).toBeGreaterThan(0);
    expect(g2b1?.maxDeflection).toBeGreaterThan(g2b1!.maxLiveDeflection!);
    const b2s1 = lp.beams.find((b) => b.id === "bm-l2-s1");
    expect(b2s1?.maxLiveDeflection).toBeGreaterThan(0);
    expect(b2s1?.maxDeflection).toBeGreaterThan(b2s1!.maxLiveDeflection!);

    const s301 = model.elements["sheet-s301"];
    expect(s301?.kind).toBe("sheet");
    if (s301?.kind === "sheet") {
      const s301Scene = buildSheetSceneFor(model, s301.id, { projectName: "MutinyBIM Showcase" });
      const s301Svg = sceneToSvg(s301Scene);
      expect(s301Svg).toContain("LIVE DEFL.");
      expect(s301Svg).toContain("LIVE L/Δ");
      expect(s301Svg).toContain("TOTAL DEFL.");
      expect(s301Svg).toContain("TOTAL L/Δ");
      expect(s301Svg).toContain("L/1032");
      // G2-B4 takes the 1,300 lb design RTU's share of roof equipment load.
      // The 6.706 m span and about 9.05 mm total deflection round to L/741.
      expect(Math.round(g2b4!.span / g2b4!.maxDeflection!)).toBe(741);
      expect(s301Svg).toContain("L/741");
      expect(s301Svg).toContain("L/754");
      expect(s301Svg.replace(/\u00a0/g, " ")).toContain("STRUCTURAL DEFLECTION &amp; LOAD PATH BASIS");
      // The load path read (#79) is shown here: the basis note names the script that reads these numbers.
      expect(s301Svg.replace(/\u00a0/g, " ")).toContain("STRUCTURAL-LOAD-PATH");
      // Verify the two placed schedule viewports on Arch D Sheet S-301 do not overlap horizontally and fit inside the titleblock margin
      const colVp = model.elements["vp-sched-columns"];
      const bmVp = model.elements["vp-sched-beams"];
      const colPaper = scheduleV2Paper(model, COLUMN_SCHEDULE);
      const bmPaper = scheduleV2Paper(model, BEAM_SCHEDULE);
      expect(colVp?.kind).toBe("viewport");
      expect(bmVp?.kind).toBe("viewport");
      expect(colPaper.kind).toBe("list");
      expect(bmPaper.kind).toBe("list");
      if (colVp?.kind === "viewport" && bmVp?.kind === "viewport" && colPaper.kind === "list" && bmPaper.kind === "list") {
        const colW = colPaper.table.columnWidths.reduce((a, b) => a + b, 0);
        const bmW = bmPaper.table.columnWidths.reduce((a, b) => a + b, 0);
        expect(colVp.center.x + colW / 2).toBeLessThan(bmVp.center.x - bmW / 2);
        expect(bmVp.center.x + bmW / 2).toBeLessThan(815);
      }
    }

    // Verify first-class View Templates and full discipline tagging across Showcase views, schedules, and diagrams
    const docs = documentIndex(model);
    expect(docs.viewTemplates.map((t) => t.id).sort()).toEqual([
      "vt-arch-plan",
      "vt-elec-lighting",
      "vt-elec-power",
      "vt-mech-hvac",
      "vt-plumb-dwv",
      "vt-plumb-gas",
      "vt-plumb-water",
      "vt-struct-framing-3d",
    ]);
    const mechPlan = model.elements["view-mech-l1"];
    expect(mechPlan?.kind).toBe("view");
    if (mechPlan?.kind === "view") {
      const resolvedMech = resolveViewProps(model.elements, mechPlan);
      expect(resolvedMech.template?.id).toBe("vt-mech-hvac");
      expect(resolvedMech.props.viewTopRef).toBe("level_above");
      expect(resolvedMech.props.discipline).toBe("mechanical");
      // Hidden-line overhead ducts emit opaque white mask fills over walls/furniture below
      const mechBuilt = buildViewScene(model, mechPlan.id);
      const whiteMasks = mechBuilt.scene.primitives.filter((pr) => pr.kind === "fill" && pr.grey === 1);
      expect(whiteMasks.length).toBeGreaterThan(10);
      // Type-mark GRDs (SD-1, RG-3) expose draggable auto-mark hit boxes and promote cleanly into mark tags
      const mechMarks = planAutoPartMarks(model, mechPlan, mechBuilt.frame);
      expect(mechMarks.some((h) => h.text === "SD-1")).toBe(true);
      expect(mechMarks.some((h) => h.partId === "rg-2" && h.text === "RG-3")).toBe(true);
      const sdHit = mechMarks.find((h) => h.text === "SD-1")!;
      expect(tagLines(model, { elementId: sdHit.partId, template: "mark", leader: false })).toEqual(["SD-1"]);
    }
    const elecPower = model.elements["view-elec-power"];
    expect(elecPower?.kind).toBe("view");
    if (elecPower?.kind === "view") {
      const resolvedElec = resolveViewProps(model.elements, elecPower);
      expect(resolvedElec.template?.id).toBe("vt-elec-power");
      expect((resolvedElec.props as Record<string, unknown>).circuitGraphics).toEqual({
        style: "chamfered",
        hashMarksOn: "home_runs",
      });
      // Wire & home-run interactive picking resolves through the bound View Template automatically
      const shownElec = visiblePlanParts(model, elecPower);
      expect(circuitJoinsOnPaper(model, elecPower, shownElec, 96, (pt) => pt).length).toBeGreaterThan(0);
      expect(circuitHomeRunsOnPaper(model, elecPower, shownElec, 96, (pt) => pt).length).toBeGreaterThan(0);
    }
    // Roof / L2 Electrical Power Plan: SD-RTU-1 is wall-mounted on East parapet, RTU-1 connects to SD-RTU-1
    // with a branch wire, and the home run leaves SD-RTU-1 labelled HP-1-1,3,5 (never "SD-RTU-1 to RTU-1").
    const discRtu = model.elements["disc-rtu-1"];
    expect(discRtu?.kind).toBe("part");
    if (discRtu?.kind === "part") {
      expect(discRtu.host?.kind).toBe("wall_face");
      const discType = model.elements[discRtu.typeId];
      expect(discType?.kind).toBe("part_type");
      if (discType?.kind === "part_type") {
        expect(discType.definition.hosting).toBe("wall_face");
      }
    }
    const elecL2 = model.elements["view-elec-power-l2"];
    expect(elecL2?.kind).toBe("view");
    if (elecL2?.kind === "view") {
      const shownL2 = visiblePlanParts(model, elecL2);
      const joinsL2 = circuitJoinsOnPaper(model, elecL2, shownL2, 96, (pt) => pt);
      const hrsL2 = circuitHomeRunsOnPaper(model, elecL2, shownL2, 96, (pt) => pt);
      // Branch wire connects RTU-1 <-> SD-RTU-1
      const rtuToDisc = joinsL2.find(
        (j) =>
          (j.a === "rtu-1" && j.b === "disc-rtu-1") ||
          (j.a === "disc-rtu-1" && j.b === "rtu-1"),
      );
      expect(rtuToDisc).toBeDefined();
      // Home run originates at SD-RTU-1 (disc-rtu-1) and carries upstream panel circuit HP-1-1,3,5
      const rtuHr = hrsL2.find((h) => h.memberId === "disc-rtu-1");
      expect(rtuHr).toBeDefined();
      expect(rtuHr!.label).toContain("HP-1-1,3,5");
      expect(hrsL2.some((h) => h.label.includes("SD-RTU-1 to RTU-1"))).toBe(false);
    }
    const missingDisciplineViews = docs.views
      .filter((v) => v.viewType !== "three_d")
      .filter((v) => !resolveViewProps(model.elements, v).props.discipline)
      .map((v) => v.id);
    // S-617's coordination plan and the views of S-627, S-649 and S-650 have none on purpose: a view for one discipline leaves out every other trade's runs.
    // G-934's plan has none either: it is the plan an IFC import makes, which shows every trade.
    // Nor have G-972's: what they show only is what they are there to show.
    // P-152's plan has none: it shows a condensate (mechanical) and a sanitary (plumbing) pipe together.
    // G-987's Building B installed-status plan shows shell and MEP stages together across trades.
    expect(missingDisciplineViews).toEqual(["view-s617-plan-l2", "view-s627-plan", "view-s627-sec-1", "view-s627-sec-2", "view-s627-sec-3", "view-s649-plan", "view-s649-drawn", "view-s649-moved", "view-s650-joists", "view-s650-wall", "view-p152-line-codes", "view-g972-everything", "view-g972-plumbing", "view-g972-mechanical", "view-g972-unclear", "view-g972-unclear-hidden", "view-g934-ifc-import-checks-plan", "view-plan-b-install-status"]);

    // Verify new-feature showcase coverage:
    // 1. Live feeder kVA demand load tags enabled on both One-Line diagrams (#168)
    const olFull = model.elements["view-oneline"];
    const olDist = model.elements["view-oneline-dist"];
    expect(olFull?.kind === "view" && olFull.props?.diagram?.hints?.showLinkLoads).toBe(true);
    expect(olDist?.kind === "view" && olDist.props?.diagram?.hints?.showLinkLoads).toBe(true);

    // 2. Structured electrical.disconnect pack parameters populated on RTU-1 and WH-1 (#165)
    const rtu1 = model.elements["rtu-1"];
    const wh1 = model.elements["wh-1"];
    expect(rtu1?.kind === "part" && rtu1.values?.["electrical.disconnect_required"]).toBe(true);
    expect(rtu1?.kind === "part" && rtu1.values?.["electrical.local_disconnect"]).toBe("required");
    expect(wh1?.kind === "part" && wh1.values?.["electrical.disconnect_required"]).toBe(false);
    expect(wh1?.kind === "part" && wh1.values?.["electrical.local_disconnect"]).toBe("not_required");

    // 3. Drafted Mechanical Details on Sheet M-501 pass automated CAD overlap & crop QA cleanly
    const rtuQa = checkDetailView(model, "view-detail-rtu-curb");
    const fanQa = checkDetailView(model, "view-detail-ef-wall");
    expect(rtuQa.textOverlaps).toEqual([]);
    expect(rtuQa.lineCrossings).toEqual([]);
    expect(rtuQa.clippedItems).toEqual([]);
    expect(rtuQa.orphanedDimensions).toEqual([]);
    expect(rtuQa.clean).toBe(true);
    expect(fanQa.textOverlaps).toEqual([]);
    expect(fanQa.lineCrossings).toEqual([]);
    expect(fanQa.clippedItems).toEqual([]);
    expect(fanQa.orphanedDimensions).toEqual([]);
    expect(fanQa.clean).toBe(true);

    // 4. U-stair connects L1 (0) -> L2 (3658 mm), skips non-story L1_CLG datum, meets IBC riser/tread specs, and lands flush at L2 stairwell edge
    const stair = asStair(model.elements["stair-main"]!);
    expect(stair).not.toBeNull();
    const sg = stair ? stairGeometry(stair, model.elements) : null;
    expect(sg).not.toBeNull();
    expect(sg!.topLevelId).toBe("L2");
    expect(sg!.heightMm).toBe(Math.round(12 * 304.8));
    expect(sg!.riserMm).toBeLessThanOrEqual(178);
    const sl = stairLayout(stair!, sg!, 0);
    expect(sl.flights.length).toBe(2);
    expect(sl.flights[0]!.treadMm).toBeGreaterThanOrEqual(280);
    expect(sl.flights[1]!.treadMm).toBeGreaterThanOrEqual(280);
    expect(sl.flights[0]!.riserMm).toBeLessThanOrEqual(178);
    expect(sl.flights[1]!.riserMm).toBeLessThanOrEqual(178);
    expect(sl.flights[1]!.z1).toBe(Math.round(12 * 304.8));
    // Upper flight arrives heading South (-y) flush onto the south edge of the L2 stairwell hole (y = 15.2 ft = 4633 mm) opening directly into the L2 Loft
    expect(sl.flights[1]!.u.y).toBeCloseTo(-1, 3);
    expect(Math.abs(sl.flights[1]!.end.y - Math.round(15.2 * 304.8))).toBeLessThanOrEqual(5);

    // 5. First-class `architecture.railing` (IfcRailing) 42" glass guardrails protect L2 balcony & stairwell opening
    for (const rid of ["rail-l2-balcony", "rail-l2-stair-w", "rail-l2-stair-s"]) {
      const r = asRailing(model.elements[rid]!);
      expect(r).not.toBeNull();
      const spec = railingSpec(r!, model.elements);
      expect(spec.style).toBe("glass");
      expect(spec.heightMm).toBeGreaterThanOrEqual(1067);
      expect(railingCompliance(r!, model.elements).compliant).toBe(true);
    }
    expect(railingSpec(asRailing(model.elements["rail-l2-balcony"]!)!, model.elements).path).toHaveLength(4);

    // 6. L2 Architectural Plan renders the L1→L2 stair (`DN` + treads) even with non-story L1_CLG datum between L1 and L2
    const l2Svg = sceneToSvg(buildViewScene(model, "view-plan-l2").scene);
    expect(l2Svg).toContain(">DN<");

    // 7. Showcase demonstrates `general.space_occupancy` preset, pinned space uses, typed overrides, and room schedule occupancy
    const occStyle = model.elements["tst-space-occupancy"];
    expect(occStyle?.kind).toBe("organization");
    if (occStyle?.kind === "organization" && occStyle.entry.type === "tag_style") {
      expect(occStyle.entry.lines).toEqual(["{name}", "{number}", "{occupants}"]);
      expect(occStyle.entry.box).toBe("rounded");
      expect(occStyle.entry.defaultFor).toContain("space");
    }
    const studioTag = model.elements["tag-sp-104-l1"];
    const confTag = model.elements["tag-sp-201-l2"];
    const storageTag = model.elements["tag-sp-101-l1"];
    const terraceTag = model.elements["tag-sp-204-l2"];
    expect(studioTag?.kind === "drawing_item" && studioTag.tag ? tagLines(model, studioTag.tag) : []).toEqual([
      "DESIGN STUDIO",
      "104",
      "12",
    ]);
    expect(confTag?.kind === "drawing_item" && confTag.tag ? tagLines(model, confTag.tag) : []).toEqual([
      "CONFERENCE",
      "201",
      "19", // 378 ft² × 50 occ / 1000 ft² = 18.9 → ceil 19
    ]);
    expect(terraceTag?.kind === "drawing_item" && terraceTag.tag ? tagLines(model, terraceTag.tag) : []).toEqual([
      "BALCONY TERRACE",
      "204",
      "6",
    ]);
    // Storage space has no default density and no typed override → `{occupants}` line drops cleanly
    expect(storageTag?.kind === "drawing_item" && storageTag.tag ? tagLines(model, storageTag.tag) : []).toEqual([
      "MEP / ELECTRICAL",
      "101",
    ]);

    const l1Svg = sceneToSvg(buildViewScene(model, "view-plan-l1").scene);
    expect(l1Svg).toContain(">DESIGN STUDIO<");
    expect(l1Svg).toContain(">12<");
    expect(l2Svg).toContain(">CONFERENCE<");
    expect(l2Svg).toContain(">19<");

    const roomSched = model.elements["view-sched-rooms"];
    expect(roomSched?.kind).toBe("view");
    if (roomSched?.kind === "view" && roomSched.props?.scheduleV2) {
      const paper = scheduleV2Paper(model, roomSched.props.scheduleV2);
      expect(paper.kind).toBe("list");
      if (paper.kind === "list") {
        expect(paper.table.evaluated.headings).toEqual(["NO.", "ROOM NAME", "LEVEL", "USE", "AREA", "OCCUPANTS"]);
        const studioRow = paper.table.evaluated.rows.find((r) => r[0] === "104");
        const confRow = paper.table.evaluated.rows.find((r) => r[0] === "201");
        expect(studioRow?.[5]).toContain("12");
        expect(confRow?.[5]).toContain("19");
      }
    }
  });

  it("showcases Plan Reference Notes (keynotes) on placed mechanical parts and live Keynote List on sheet M-101", () => {
    for (const [id, expected] of [["ktag-m1", ["M1"]], ["ktag-m2", ["M2"]], ["ktag-m3", ["M3"]]] as const) {
      const item = model.elements[id];
      expect(item?.kind).toBe("drawing_item");
      expect(item?.kind === "drawing_item" && item.tag ? tagLines(model, item.tag) : []).toEqual(expected);
    }
    const m101Svg = sceneToSvg(buildSheetSceneFor(model, "sheet-m101", { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(m101Svg).toContain("PLAN REFERENCE NOTES (KEYNOTES)");
    expect(m101Svg).toContain("PROVIDE MANUAL BALANCING DAMPER AT BRANCH TAKEOFF");
    expect(m101Svg).toContain("CENTER RETURN GRILLE IN 2");
    expect(m101Svg).toContain("ROUTE RESTROOM EXHAUST DUCT UP THROUGH PLENUM TO EF-1");
    expect(m101Svg).not.toContain(">?<");
  });

  it("has zero orphaned run fittings and binds controlled studio receptacles & L2 dimmer into the Lighting Controls Diagram", () => {
    const orphans = active.filter((el) => el.kind === "run_fitting" && orphanedFittingReason(model.elements, el) !== null);
    expect(orphans).toEqual([]);

    const rec4 = model.elements["rec-110"];
    const rec5 = model.elements["rec-111"];
    expect(rec4?.kind === "part" ? rec4.values["electrical.switch_leg"] : undefined).toBe("b");
    expect(rec5?.kind === "part" ? rec5.values["electrical.switch_leg"] : undefined).toBe("b");
    expect(model.elements["sw-e1"]?.kind).toBe("part");

    const ctrlSvg = sceneToSvg(buildViewScene(model, "view-controls").scene).replace(/\u00a0/g, " ");
    expect(ctrlSvg).toContain("SW-E1");
    expect(ctrlSvg).toContain("HP-1-7, LP-1-3");
    expect(ctrlSvg).toContain("11 FIXTURES");
  });

  it("continues WH-2's flue from its open end with the elbow right on that end (route_run turnAtStart)", () => {
    const south = model.elements["wh2-flue-s2"];
    const elbow = model.elements["wh2-flue-out-f1"];
    const out = model.elements["wh2-flue-out-s1"];
    if (south?.kind !== "run_segment" || elbow?.kind !== "run_fitting" || out?.kind !== "run_segment") throw new Error("WH-2 flue run is missing");
    expect(elbow.fittingType).toBe("elbow");
    expect(elbow.position).toEqual(south.end);
    expect(out.start).toEqual(south.end);
    // Out through the west wall at the flue's height, where the single run used to end.
    expect(out.end).toEqual({ x: Math.round(-0.6 * 304.8), y: Math.round(16.8 * 304.8), z: 3060 });
    expect(out.links.end).toBeUndefined();
    expect(south.links.end?.elementId).toBe(elbow.id);
    expect(out.links.start?.elementId).toBe(elbow.id);
  });
});
