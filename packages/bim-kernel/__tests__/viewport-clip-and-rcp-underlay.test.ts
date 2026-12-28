/**
 * @jest-environment node
 *
 * Verifies:
 * 1. Part symbol fills within 10 ft outside a rectangular viewport crop box are clipped away (no stray black dots).
 * 2. Cropped viewports emit SheetScene.clipRegions and SVG <clipPath> groups.
 * 3. planBackgroundTopAboveLevelMm resolves Auto, level_above, associated_level, and unlimited consistently.
 * 4. Ceiling-plan showFloorUnderlay validates cleanly and renders below-cut native openings/parts in screened tone.
 */
import {
  DEFAULT_SETTINGS,
  VIEW_FLOOR_UNDERLAY_FEATURE,
  buildSheetSceneFor,
  sheetsShowingElements,
  coordinationRecordsForSheet,
  buildViewScene,
  commandSchema,
  executeCommand,
  planBackgroundTopAboveLevelMm,
  planCommit,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type CommandRequest,
  type Level,
  type ModelState,
  type ViewElement,
} from "../src";

const FT = 304.8;

let seq = 0;
function commit(head: ModelState, command: Command): ModelState {
  seq += 1;
  const req: CommandRequest = { idempotencyKey: `vp-clip-${seq}-key`, baseRevision: head.revision, actor: { id: "a", name: "Agent", kind: "agent" }, command };
  const d = planCommit(head, [], req, () => "2026-12-09T00:00:00.000Z");
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
  return d.model;
}

describe("viewport model clipping and RCP floor underlay", () => {
  it("clips filled part symbols outside a rectangular viewport crop box and emits SVG clipPath", () => {
    let m: ModelState = { modelId: "vp-clip", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "save_part_types",
      types: [
        {
          typeId: "pt-dot",
          definition: {
            familyName: "Wall Device",
            typeName: "Standard",
            category: "electrical_device",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            tagFields: [],
            source: { kind: "builtin", libraryVersion: "1" },
            connectors: [],
            geometry: [{ kind: "box", center: [0, 0, 1200], size: [200, 200, 200] }],
            symbol: [{ kind: "circle", center: [0, 0], radius: 300, fill: "solid" }, { kind: "circle", center: [0, 0], radius: 300 }],
          },
        },
      ],
    });
    // One device inside the crop (5 ft, 5 ft), one near the right edge whose 300 mm circle crosses x = 10 ft, and one 4 ft OUTSIDE the left crop edge (-4 ft, 5 ft — inside the 10 ft nearWindow margin).
    m = commit(m, { type: "place_part", partId: "dev-in", typeId: "pt-dot", levelId: "lvl-1", position: { x: 5 * FT, y: 5 * FT }, offsetMm: 1200, mark: "IN" });
    m = commit(m, { type: "place_part", partId: "dev-edge", typeId: "pt-dot", levelId: "lvl-1", position: { x: 9.8 * FT, y: 5 * FT }, offsetMm: 1200, mark: "EDGE" });
    m = commit(m, { type: "place_part", partId: "dev-out", typeId: "pt-dot", levelId: "lvl-1", position: { x: -4 * FT, y: 5 * FT }, offsetMm: 1200, mark: "OUT" });
    m = commit(m, {
      type: "create_view",
      viewId: "v-1",
      name: "Cropped Plan",
      viewType: "floor_plan",
      crop: { min: { x: 0, y: 0 }, max: { x: 10 * FT, y: 10 * FT } },
      props: { level: "Level 1", scale: 48 },
    });
    m = commit(m, { type: "create_sheet", sheetId: "s-1", number: "E-203", name: "LIGHTING PLAN" });
    m = commit(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "s-1", viewId: "v-1", center: { x: 300, y: 200 }, scale: 48 });

    const { scene: viewScene, frame } = buildViewScene(m, "v-1");
    // Every fill primitive from `dev-out` is clipped out of the view's crop rectangle; only `dev-in` / `dev-edge` fills remain strictly inside the frame.
    const fills = viewScene.primitives.filter((p): p is Extract<typeof p, { kind: "fill" }> => p.kind === "fill");
    expect(fills.length).toBeGreaterThan(0);
    const minX = frame.center.x - frame.size.x / 2 - 0.1;
    const maxX = frame.center.x + frame.size.x / 2 + 0.1;
    const minY = frame.center.y - frame.size.y / 2 - 0.1;
    const maxY = frame.center.y + frame.size.y / 2 + 0.1;
    for (const f of fills) {
      for (const pt of f.points) {
        expect(pt.x).toBeGreaterThanOrEqual(minX);
        expect(pt.x).toBeLessThanOrEqual(maxX);
        expect(pt.y).toBeGreaterThanOrEqual(minY);
        expect(pt.y).toBeLessThanOrEqual(maxY);
      }
    }

    // Polygonal crop regions emit `SheetScene.clipRegions` and SVG `<clipPath>` for hard SVG/PDF clipping.
    m = commit(m, {
      type: "set_view_properties",
      viewId: "v-1",
      props: {
        cropPolygon: [
          { x: 0, y: 0 },
          { x: 10 * FT, y: 0 },
          { x: 10 * FT, y: 8 * FT },
          { x: 0, y: 10 * FT },
        ],
      },
    });
    const polyScene = buildSheetSceneFor(m, "s-1", { projectName: "Test" });
    expect(polyScene.clipRegions && Object.keys(polyScene.clipRegions).length).toBeGreaterThan(0);
    const svg = sceneToSvg(polyScene);
    expect(svg).toContain("<clipPath id=\"clip-vp-1\">");
    expect(svg).toContain("clip-path=\"url(#clip-vp-1)\"");
  });

  it("resolves linked-background top height for Auto, level_above, associated_level, and unlimited", () => {
    const levels: Level[] = [
      { id: "l1" as Level["id"], kind: "level", version: 1, authoredRev: {}, name: "FIRST FLOOR", elevationMm: 0, buildingStory: true },
      { id: "l2" as Level["id"], kind: "level", version: 1, authoredRev: {}, name: "SECOND FLOOR", elevationMm: 9.6 * FT, buildingStory: true },
    ];
    const mkView = (props: ViewElement["props"]): Pick<ViewElement, "viewType" | "props"> => ({ viewType: "ceiling_plan", props: { level: "FIRST FLOOR", ...props } });
    // Auto stops at SECOND FLOOR (9.6 ft), preventing 2nd-floor windows from bleeding in.
    expect(planBackgroundTopAboveLevelMm(mkView({}), levels)).toBeCloseTo(9.6 * FT, 2);
    // level_above + 0 offset resolves to 9.6 ft (NOT 0!).
    expect(planBackgroundTopAboveLevelMm(mkView({ viewTopRef: "level_above", viewTopMm: 0 }), levels)).toBeCloseTo(9.6 * FT, 2);
    // level_above + (-1 ft) dips 1 ft below SECOND FLOOR = 8.6 ft.
    expect(planBackgroundTopAboveLevelMm(mkView({ viewTopRef: "level_above", viewTopMm: -1 * FT }), levels)).toBeCloseTo(8.6 * FT, 2);
    // associated_level uses explicit offset.
    expect(planBackgroundTopAboveLevelMm(mkView({ viewTopRef: "associated_level", viewTopMm: 12 * FT }), levels)).toBeCloseTo(12 * FT, 2);
    // unlimited omits upper clip.
    expect(planBackgroundTopAboveLevelMm(mkView({ viewTopRef: "unlimited" }), levels)).toBeUndefined();
  });

  it("accepts showFloorUnderlay on ceiling_plan (refusing floor_plan and legacy servers) and renders below-cut native doors and floor parts screened", () => {
    let m: ModelState = { modelId: "rcp-underlay-test", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "add_architecture",
      levelId: "lvl-1",
      walls: [{ wallId: "w-1", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 }, heightMm: 10 * FT, thicknessMm: 150 }],
      openings: [{ openingId: "door-1", wallId: "w-1", kind: "door", offsetMm: 10 * FT, widthMm: 914, heightMm: 2134, mark: "D-1" }],
      rooms: [],
      casework: [],
    });
    m = commit(m, {
      type: "save_part_types",
      types: [
        {
          typeId: "pt-vanity",
          definition: {
            familyName: "Vanity",
            typeName: "36in",
            category: "plumbing_fixture",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            tagFields: [],
            source: { kind: "builtin", libraryVersion: "1" },
            connectors: [],
            geometry: [{ kind: "box", center: [0, 0, 450], size: [900, 550, 900] }],
            symbol: [{ kind: "rect", center: [0, 0], size: [900, 550] }],
          },
        },
      ],
    });
    m = commit(m, { type: "place_part", partId: "vanity-1", typeId: "pt-vanity", levelId: "lvl-1", position: { x: 10 * FT, y: 10 * FT }, offsetMm: 0, mark: "LAV-1" });

    const legacy = executeCommand(m, commandSchema.parse({ type: "create_view", viewId: "legacy-rcp", name: "Legacy RCP", viewType: "ceiling_plan", crop: { min: { x: 0, y: 0 }, max: { x: 10 * FT, y: 10 * FT } }, props: { level: "Level 1", showFloorUnderlay: true } }));
    expect(legacy.ok).toBe(false);

    withUpgradePolicy((f) => f === VIEW_FLOOR_UNDERLAY_FEATURE, () => {
      const bad = executeCommand(m, commandSchema.parse({ type: "create_view", viewId: "bad-fp", name: "Bad FP", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 10 * FT, y: 10 * FT } }, props: { level: "Level 1", showFloorUnderlay: true } }));
      expect(bad.ok).toBe(false);

      // Create two RCPs on Level 1 with viewBottomMm above floor (7.5 ft): one without underlay, one with showFloorUnderlay: true.
      m = commit(m, {
        type: "create_view",
        viewId: "rcp-plain",
        name: "RCP Plain",
        viewType: "ceiling_plan",
        crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 40 * FT, y: 30 * FT } },
        props: { level: "Level 1", scale: 48, cutHeightMm: 9 * FT, viewBottomMm: 7.5 * FT },
      });
      m = commit(m, {
        type: "create_view",
        viewId: "rcp-underlay",
        name: "RCP Underlay",
        viewType: "ceiling_plan",
        crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 40 * FT, y: 30 * FT } },
        props: { level: "Level 1", scale: 48, cutHeightMm: 9 * FT, viewBottomMm: 7.5 * FT, showFloorUnderlay: true },
      });
    });

    withUpgradePolicy(() => true, () => {
      for (const [id, number] of [["rcp-plain", "A-102"], ["rcp-underlay", "A-103"]] as const) {
        m = commit(m, { type: "create_sheet", sheetId: "sheet-" + id, number, name: id });
        m = commit(m, { type: "place_viewport", viewportId: "vp-" + id, sheetId: "sheet-" + id, viewId: id, center: { x: 200, y: 140 } });
      }
      const command = commandSchema.parse({ type: "add_question", questions: [{ questionId: "q-vanity", number: "RFI-1", askOf: "Staff", text: "Position?", anchor: { elementIds: ["vanity-1"] } }] });
      const asked = planCommit(m, [], { idempotencyKey: "q-vanity", baseRevision: m.revision, actor: { id: "qa", name: "Tester", kind: "human" }, command }, () => "2026-12-27T00:00:00.000Z");
      if (!asked.ok) throw new Error(asked.error.message);
      m = asked.model;
    });
    expect(sheetsShowingElements(m, ["vanity-1"]).map(sheet => sheet.sheetNumber)).toEqual(["A-103"]);
    expect(coordinationRecordsForSheet(m, "sheet-rcp-underlay")?.questions.map(q => q.id)).toEqual(["q-vanity"]);
    expect(coordinationRecordsForSheet(m, "sheet-rcp-plain")?.questions).toEqual([]);
    const plainScene = buildViewScene(m, "rcp-plain").scene;
    const underlayScene = buildViewScene(m, "rcp-underlay").scene;
    const screenedInUnderlay = underlayScene.primitives.filter((p) => "tone" in p && p.tone === "screened").length;
    const screenedInPlain = plainScene.primitives.filter((p) => "tone" in p && p.tone === "screened").length;
    expect(screenedInUnderlay).toBeGreaterThan(screenedInPlain);

    // Regression: own-discipline devices mounted below cutHeightMm (e.g. 8 ft wall sconces on a 9 ft RCP) must stay full ink, never downgraded to screened underlay.
    m = commit(m, {
      type: "save_part_types",
      types: [
        {
          typeId: "pt-sconce",
          definition: {
            familyName: "Wall Sconce",
            typeName: "LED",
            category: "lighting_fixture",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            tagFields: [],
            source: { kind: "builtin", libraryVersion: "1" },
            connectors: [],
            geometry: [{ kind: "box", center: [0, 0, 150], size: [250, 250, 300] }],
            symbol: [{ kind: "circle", center: [0, 0], radius: 150 }],
          },
        },
      ],
    });
    m = commit(m, {
      type: "place_part",
      partId: "sconce-1",
      typeId: "pt-sconce",
      levelId: "lvl-1",
      position: { x: 15 * FT, y: 15 * FT },
      offsetMm: 8 * FT,
      mark: "WP-3",
    });
    withUpgradePolicy((f) => f === VIEW_FLOOR_UNDERLAY_FEATURE, () => {
      m = commit(m, {
        type: "create_view",
        viewId: "rcp-elec",
        name: "Electrical RCP",
        viewType: "ceiling_plan",
        crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 40 * FT, y: 30 * FT } },
        props: { level: "Level 1", scale: 48, discipline: "electrical", cutHeightMm: 9 * FT, viewBottomMm: 7.5 * FT, showFloorUnderlay: true },
      });
    });
    const elecScene = buildViewScene(m, "rcp-elec").scene;
    const sconceCircle = elecScene.primitives.find((p) => p.kind === "circle" && p.tone !== "screened" && p.tone !== "halftone");
    expect(sconceCircle).toBeDefined();
  });
});
