import {
  applyTextOffsets,
  asElementId,
  asRevision,
  avoidInlineCodeT,
  detailsLinkedToElement,
  drawTag,
  elbowLeaderPath,
  elementsLinkedToDetail,
  formatSeeDetailRef,
  inlineCodeGapsOnSegment,
  modelToPaper,
  ORGANIZATION_PARTITION,
  planAutoPartMarks,
  tagLeaderTarget,
  tagLines,
  tagLinkedDetail,
  tagSituation,
  type BimElement,
  type DrawingItem,
  type ModelState,
  type OneLineItem,
  type Primitive,
  type RunSegment,
  type ViewElement,
  type ViewFrame,
  type ViewTemplateElement,
} from "../src";

function makeModel(modelId: string): { model: ModelState; elements: Record<string, BimElement> } {
  const elements: Record<string, BimElement> = {};
  const model: ModelState = {
    modelId,
    revision: asRevision(1),
    elements,
    connections: [],
    settings: {
      minStraightMm: 50,
      tapEndClearanceMm: 100,
      minTapSpacingMm: 150,
      connectorToleranceMm: 25,
    },
  };
  return { model, elements };
}

function baseModel(): {
  model: ModelState;
  planView: ViewElement;
  hwrRiser: RunSegment;
  gasRun: RunSegment;
  cwRun: RunSegment;
  detailView: ViewElement;
} {
  const { model, elements } = makeModel("m-tag-fixes");
  const levelId = asElementId("lvl-1");
  const hwrSysId = asElementId("sys-hwr");
  const gasSysId = asElementId("sys-gas");
  const cwSysId = asElementId("sys-cw");
  const hwrRiserId = asElementId("seg-hwr-riser");
  const gasRunId = asElementId("seg-gas-main");
  const cwRunId = asElementId("seg-cw-main");
  const planViewId = asElementId("view-plumbing-plan");
  const detailViewId = asElementId("view-wh-detail");
  const sheetId = asElementId("sheet-p501");

  const rev: Readonly<Record<string, number>> = {};
  elements[levelId] = {
    id: levelId,
    kind: "level",
    name: "Level 1",
    elevationMm: 0,
    version: 1,
    authoredRev: rev,
  };
  elements[hwrSysId] = {
    id: hwrSysId,
    kind: "mep_system",
    domain: "pipe",
    name: "Domestic Hot Water Return",
    systemKind: "domestic_hot_water_return",
    graphics: { lineCode: "HWR" },
    version: 1,
    authoredRev: rev,
  };
  elements[gasSysId] = {
    id: gasSysId,
    kind: "mep_system",
    domain: "pipe",
    name: "Natural Gas",
    systemKind: "natural_gas",
    graphics: { lineCode: "G" },
    version: 1,
    authoredRev: rev,
  };
  elements[cwSysId] = {
    id: cwSysId,
    kind: "mep_system",
    domain: "pipe",
    name: "Domestic Cold Water",
    systemKind: "domestic_cold_water",
    graphics: { lineCode: "CW" },
    version: 1,
    authoredRev: rev,
  };

  const pPart = { discipline: "plumbing" as const, level: "Level 1", zone: "default" };
  // Vertical HWR riser going DOWN (3200 -> 0 mm)
  const hwrRiser: RunSegment = {
    id: hwrRiserId,
    kind: "run_segment",
    partition: pPart,
    domain: "pipe",
    systemId: hwrSysId,
    levelId,
    start: { x: 2000, y: 2000, z: 3200 },
    end: { x: 2000, y: 2000, z: 0 },
    size: { shape: "pipe", nominalMm: 19.05, material: "copper" },
    flow: 0,
    links: {},
    branches: [],
    version: 1,
    authoredRev: rev,
  };
  elements[hwrRiserId] = hwrRiser;

  // Horizontal fuel gas pipe (1¼" black steel, ~11 ft)
  const gasRun: RunSegment = {
    id: gasRunId,
    kind: "run_segment",
    partition: pPart,
    domain: "pipe",
    systemId: gasSysId,
    levelId,
    start: { x: 0, y: 1000, z: 2600 },
    end: { x: 3353, y: 1000, z: 2600 },
    size: { shape: "pipe", nominalMm: 31.75, material: "black_steel" },
    flow: 0,
    links: {},
    branches: [],
    version: 1,
    authoredRev: rev,
  };
  elements[gasRunId] = gasRun;

  // Long horizontal CW pipe (so inline "CW" text gap sits directly at t = 0.5)
  const cwRun: RunSegment = {
    id: cwRunId,
    kind: "run_segment",
    partition: pPart,
    domain: "pipe",
    systemId: cwSysId,
    levelId,
    start: { x: 0, y: 4000, z: 2600 },
    end: { x: 2400, y: 4000, z: 2600 },
    size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
    flow: 0,
    links: {},
    branches: [],
    version: 1,
    authoredRev: rev,
  };
  elements[cwRunId] = cwRun;

  const planView: ViewElement = {
    id: planViewId,
    kind: "view",
    name: "L1 Plumbing Plan",
    viewType: "floor_plan",
    cropMin: { x: -1000, y: -1000 },
    cropMax: { x: 6000, y: 6000 },
    props: { level: "Level 1", scale: 48, showLineCodes: true, discipline: "plumbing", viewTopMm: 3500 },
    version: 1,
    authoredRev: rev,
  };
  elements[planViewId] = planView;

  const detailView: ViewElement = {
    id: detailViewId,
    kind: "view",
    name: "Water Heater & Recirc Piping Detail",
    viewType: "detail",
    cropMin: { x: 0, y: 0 },
    cropMax: { x: 4000, y: 4000 },
    props: {
      scale: 12,
      linkedElementIds: [hwrRiserId],
      linkedSystemIds: [cwSysId],
    },
    version: 1,
    authoredRev: rev,
  };
  elements[detailViewId] = detailView;

  const vpId = asElementId("vp-det-1");
  elements[sheetId] = {
    id: sheetId,
    kind: "sheet",
    number: "P-501",
    title: "Plumbing Details",
    viewIds: [detailViewId],
    version: 1,
    authoredRev: rev,
  };
  elements[vpId] = {
    id: vpId,
    kind: "viewport",
    sheetId,
    viewId: detailViewId,
    center: { x: 120, y: 120 },
    size: { x: 150, y: 120 },
    scale: 12,
    version: 1,
    authoredRev: rev,
  };

  return { model, planView, hwrRiser, gasRun, cwRun, detailView };
}

describe("Tag drag format/UP-DN preservation, leader gap avoidance, and detail links", () => {
  test("pipe_size tags preserve material, system code, and UP/DN suffix on vertical risers", () => {
    const { model, hwrRiser, gasRun } = baseModel();

    const riserLines = tagLines(model, { elementId: hwrRiser.id, template: "pipe_size", leader: true });
    expect(riserLines).toEqual(['¾" copper HWR DN']);

    const gasLines = tagLines(model, { elementId: gasRun.id, template: "pipe_size", leader: true });
    expect(gasLines).toEqual(['1¼" black steel']);
    expect(gasLines?.[0]).not.toContain("LF");
  });

  test("custom TagStyle supports pipe material, system_code, and direction tokens", () => {
    const { model, hwrRiser, gasRun } = baseModel();
    const withOrg: ModelState = {
      ...model,
      elements: {
        ...model.elements,
        "org-pipe-dir": {
          id: asElementId("org-pipe-dir"),
          partition: ORGANIZATION_PARTITION,
          kind: "organization",
          entry: {
            type: "tag_style",
            name: "Pipe size & dir",
            lines: ["{pipe.size}[ {system_code}][ {direction}]"],
            textSizeMm: 2.5,
            box: "none",
            defaultFor: [],
            leader: true,
            order: 10,
          },
          version: 1,
          authoredRev: {},
        },
        "org-pipe-mat": {
          id: asElementId("org-pipe-mat"),
          partition: ORGANIZATION_PARTITION,
          kind: "organization",
          entry: {
            type: "tag_style",
            name: "Pipe size & material",
            lines: ["{pipe.size} {material}[ {direction}]"],
            textSizeMm: 2.5,
            box: "none",
            defaultFor: [],
            leader: true,
            order: 11,
          },
          version: 1,
          authoredRev: {},
        },
      },
    };

    expect(tagLines(withOrg, { elementId: hwrRiser.id, template: "auto", styleId: "org-pipe-dir", leader: true })).toEqual(['¾" HWR DN']);
    expect(tagLines(withOrg, { elementId: hwrRiser.id, template: "auto", styleId: "org-pipe-mat", leader: true })).toEqual(['¾" Copper DN']);
    expect(tagLines(withOrg, { elementId: gasRun.id, template: "auto", styleId: "org-pipe-mat", leader: true })).toEqual(['1¼" Black steel']);
  });

  test("planAutoPartMarks aligns hover hit-box above text baseline and uses pipe_size template for pipes", () => {
    const { model, planView, gasRun } = baseModel();
    const frame: ViewFrame = { center: { x: 150, y: 100 }, size: { x: 300, y: 200 }, scale: 48, modelCenter: { x: 1500, y: 2000 } };
    const hits = planAutoPartMarks(model, planView, frame);
    const gasHit = hits.find((h) => h.partId === gasRun.id);
    expect(gasHit).toBeDefined();
    expect(gasHit!.template).toBe("pipe_size");
    // Baseline-anchored SVG text sits mostly above `at.y` (top well above baseline, bottom slightly below baseline).
    const above = gasHit!.at.y - gasHit!.box.min.y;
    const below = gasHit!.box.max.y - gasHit!.at.y;
    expect(above).toBeGreaterThan(below * 2);
  });

  test("a free end overrides both run and riser snaps without changing the tag's host or words", () => {
    const { model, planView, cwRun, hwrRiser } = baseModel();
    const freeEnd = { x: 985.5, y: 3010 };
    const head = { x: 2000, y: 4800 };
    for (const run of [cwRun, hwrRiser]) {
      const attached = { elementId: run.id, template: "pipe_size" as const, leader: true, anchorT: 0.25 };
      const free = { ...attached, freeEnd };
      const offset = { x: 25, y: 120 };
      expect(tagLeaderTarget(model, planView, free, head, offset)).toEqual(freeEnd);
      expect(tagLeaderTarget(model, planView, attached, head, offset)).not.toEqual(freeEnd);
      expect(tagLines(model, free)).toEqual(tagLines(model, attached));
      expect(tagLeaderTarget(model, planView, { ...free, elementId: "missing" }, head)).toBeNull();
    }
  });

  test("inlineCodeGapsOnSegment & tagLeaderTarget avoid inline 'CW' text and honor explicit anchorT", () => {
    const { model, planView, cwRun } = baseModel();
    const gaps = inlineCodeGapsOnSegment(model, planView, cwRun);
    expect(gaps.length).toBe(1);
    const [g0, g1] = gaps[0]!;
    expect(g0).toBeLessThan(0.5);
    expect(g1).toBeGreaterThan(0.5);

    // Avoid helper pushes midpoint t=0.5 cleanly outside the CW code gap
    const shiftedT = avoidInlineCodeT(0.5, gaps);
    expect(shiftedT <= g0 || shiftedT >= g1).toBe(true);

    // Default tagLeaderTarget toward segment midpoint (x=1200) shifts clear of the inline "CW" text
    const autoTarget = tagLeaderTarget(model, planView, { elementId: cwRun.id, template: "pipe_size", leader: true }, { x: 1200, y: 4600 });
    expect(autoTarget).not.toBeNull();
    const autoT = (autoTarget!.x - cwRun.start.x) / (cwRun.end.x - cwRun.start.x);
    expect(autoT <= g0 + 1e-3 || autoT >= g1 - 1e-3).toBe(true);

    // Explicit draggable attachment dot `anchorT` stays pinned to the user's chosen segment fraction
    const customTarget = tagLeaderTarget(
      model,
      planView,
      { elementId: cwRun.id, template: "pipe_size", leader: true, anchorT: 0.25 },
      { x: 1800, y: 4600 },
    );
    expect(customTarget).toEqual({ x: 600, y: 4000 });

    // Vertical riser pipe leader snaps to the outer rim of the riser symbol (never dead center)
    const { hwrRiser } = baseModel();
    const riserTarget = tagLeaderTarget(
      model,
      planView,
      { elementId: hwrRiser.id, template: "pipe_size", leader: true },
      { x: 3000, y: 2000 },
    );
    expect(riserTarget).not.toBeNull();
    const expectedR = 1.5 * (planView.props?.scale ?? 48); // 72 mm at 1/4" = 1'-0"
    expect(riserTarget!.x).toBeCloseTo(2000 + expectedR, 2);
    expect(riserTarget!.y).toBeCloseTo(2000, 2);
  });

  test("elbowLeaderPath orthogonal mode produces strictly 90-degree horizontal/vertical leader legs", () => {
    const box = { id: "t1", min: { x: 10, y: 10 }, max: { x: 30, y: 16 } };
    const path = elbowLeaderPath(box, { x: 45, y: 28 }, undefined, { orthogonal: true });
    expect(path).not.toBeNull();
    for (let i = 0; i < path!.points.length - 1; i++) {
      const a = path!.points[i]!;
      const b = path!.points[i + 1]!;
      const isHoriz = Math.abs(a.y - b.y) < 1e-4;
      const isVert = Math.abs(a.x - b.x) < 1e-4;
      expect(isHoriz || isVert).toBe(true);
    }
  });

  test("bidirectional detail links resolve sheet detail number and SEE DETAIL tag line", () => {
    const { model, hwrRiser, cwRun, detailView } = baseModel();

    // Direct element link
    const direct = detailsLinkedToElement(model, hwrRiser.id);
    expect(direct).toHaveLength(1);
    expect(direct[0]).toMatchObject({
      viewId: detailView.id,
      detailNumber: "1",
      sheetNumber: "P-501",
      refCode: "1/P-501",
      linkKind: "element",
    });
    expect(formatSeeDetailRef(direct[0]!)).toBe("SEE DETAIL 1/P-501");

    // System-level link
    const viaSystem = detailsLinkedToElement(model, cwRun.id);
    expect(viaSystem).toHaveLength(1);
    expect(viaSystem[0]?.linkKind).toBe("system");
    expect(viaSystem[0]?.refCode).toBe("1/P-501");

    // Reverse lookup from detail view
    const linkedFromDetail = elementsLinkedToDetail(model, detailView.id);
    expect(linkedFromDetail.some((e) => e.elementId === hwrRiser.id && e.linkKind === "element")).toBe(true);
    expect(linkedFromDetail.some((e) => e.elementId === cwRun.systemId && e.linkKind === "system")).toBe(true);

    // Optional SEE DETAIL line on tag
    const spec = { elementId: hwrRiser.id, template: "pipe_size" as const, leader: true, showDetailRef: true };
    expect(tagLinkedDetail(model, spec)?.viewId).toBe(detailView.id);
    expect(tagLines(model, spec)).toEqual(['¾" copper HWR DN', "SEE DETAIL 1/P-501"]);

    // Draw tag renders both lines cleanly
    const prims: Primitive[] = [];
    const frame: ViewFrame = { center: { x: 150, y: 100 }, size: { x: 300, y: 200 }, scale: 12, modelCenter: { x: 2000, y: 2000 } };
    const item: DrawingItem = {
      id: asElementId("item-tag-1"),
      kind: "drawing_item",
      ownerId: detailView.id,
      shape: "tag",
      points: [{ x: 2400, y: 2400 }],
      tag: spec,
      version: 1,
      authoredRev: {},
    };
    drawTag({ model, view: detailView, prims, toPaper: (p) => modelToPaper(frame, p), scale: 12 }, item);
    const texts = prims.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text").map((p) => p.text);
    expect(texts).toContain("SEE DETAIL 1/P-501");
  });

  test("dragged riser equipment tag grabs outer edge of graphic with 90-degree dot-leader", () => {
    const whId = asElementId("part-wh1");
    const items: OneLineItem[] = [
      // Equipment tank box centered at (50, 50), spanning x=[44, 56], y=[42, 58]
      {
        shape: "polyline",
        points: [
          { x: 44, y: 42 },
          { x: 56, y: 42 },
          { x: 56, y: 58 },
          { x: 44, y: 58 },
        ],
        closed: true,
        weight: "medium",
        nodeId: "wh1",
      },
      {
        shape: "text",
        at: { x: 45, y: 51 },
        widthMm: 10,
        lines: [{ text: "WH-1", bold: true }],
        nodeId: "wh1",
        role: "equipment",
        align: "center",
      },
    ];
    const freeEnd = { x: 60, y: 38 };
    const free = applyTextOffsets([...items], { "wh1#equipment#0": { dx: 24, dy: 12, freeEnd } }, () => whId);
    expect(free.texts[0]?.leader?.end).toEqual(freeEnd);
    applyTextOffsets(
      items,
      { "wh1#equipment#0": { dx: 24, dy: 12, leader: true } },
      (nodeId) => (nodeId === "wh1" ? whId : null),
    );
    const leaderItem = items.find(
      (i): i is Extract<OneLineItem, { shape: "polyline" }> => i.shape === "polyline" && i.nodeId.startsWith("text-leader:"),
    );
    expect(leaderItem).toBeDefined();
    expect(leaderItem!.endDot).toBe(true);
    // Leader tip must land on the outer right/top edge of the WH-1 tank (x=56 or y=58), NOT inside at center (50, 50)
    const tip = leaderItem!.points[leaderItem!.points.length - 1]!;
    expect(tip.x === 56 || tip.y === 58).toBe(true);
    // Every leader segment must be strictly horizontal or vertical (90-degree orthogonal)
    for (let i = 0; i < leaderItem!.points.length - 1; i++) {
      const a = leaderItem!.points[i]!;
      const b = leaderItem!.points[i + 1]!;
      expect(Math.abs(a.x - b.x) < 1e-3 || Math.abs(a.y - b.y) < 1e-3).toBe(true);
    }
  });

  test("tagSituation ignores elements hidden by the view's template or discipline filter", () => {
    const { model, hwrRiser, planView } = baseModel();
    const ductRun: RunSegment = {
      ...hwrRiser,
      id: asElementId("duct-hidden-1"),
      domain: "duct",
      start: { x: 2500, y: 2000, z: 2700 },
      end: { x: 3500, y: 2000, z: 2700 },
      size: { shape: "rect", width: 400, height: 250 },
      links: {},
    };
    const tpl: ViewTemplateElement = {
      id: asElementId("vt-pipes-only"),
      kind: "view_template",
      name: "Pipes Only",
      locks: ["category_overrides"],
      props: {
        categoryOverrides: {
          duct: { visible: false },
        },
      },
      version: 1,
      authoredRev: hwrRiser.authoredRev,
    };
    const filteredView: ViewElement = {
      ...planView,
      props: { ...planView.props, viewTemplateId: tpl.id },
    };
    const nextModel = {
      ...model,
      elements: {
        ...model.elements,
        [ductRun.id]: ductRun,
        [tpl.id]: tpl,
        [filteredView.id]: filteredView,
      },
    };
    const tagItem: DrawingItem = {
      id: asElementId("tag-over-hidden-duct"),
      kind: "drawing_item",
      ownerId: filteredView.id,
      shape: "text",
      points: [{ x: 3000, y: 2000 }],
      text: "",
      tag: { elementId: hwrRiser.id, template: "pipe_size", leader: true },
      version: 1,
      authoredRev: hwrRiser.authoredRev,
    };
    // With the template hiding ducts, the tag sitting over the hidden duct reports 0 crossed lines
    const sitHidden = tagSituation(nextModel, filteredView.id, tagItem);
    expect(sitHidden?.crossesLines).toBe(0);
    expect(sitHidden?.clear).toBe(true);
    // Without the template, the visible duct crosses the tag
    const modelVisible = { ...nextModel, elements: { ...nextModel.elements, [planView.id]: planView } };
    const sitVisible = tagSituation(modelVisible, planView.id, tagItem);
    expect(sitVisible?.crossesLines).toBeGreaterThan(0);
  });
});
