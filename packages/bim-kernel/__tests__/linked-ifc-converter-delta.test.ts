import {
  DEFAULT_SETTINGS,
  ELEMENTS_LINKED_COPY_FEATURE,
  PARTS_LINKED_COPY_FEATURE,
  REFERENCE_DISPLAY_PRESETS,
  applyReferenceDisplay,
  asRevision,
  executeCommand,
  linkedCopiesOf,
  linkedCopyDeltas,
  linkedElementPose,
  linkedSurfaceCopyStampOf,
  referenceDisplayPreset,
  referencePresetDisplay,
  resolveReferenceDisplay,
  withPens,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type LinkedSurfaceElement,
  type LinkedSurfaceSource,
  type ModelState,
  type PartInstance,
  type SheetReference,
} from "../src";

function baseModel(): ModelState {
  const els = [
    { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
  ] as unknown as BimElement[];
  return {
    modelId: "kernel-linked-copy-834",
    revision: asRevision(1),
    elements: Object.fromEntries(els.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function runCmd(model: ModelState, command: Command, features: ReadonlySet<string> | "all" = "all"): ModelState {
  const allow = features === "all" ? () => true : (feature: string) => features.has(feature);
  const res = withUpgradePolicy(allow, () => executeCommand(model, command));
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

const RECT_0_DEG: LinkedSurfaceElement = {
  globalId: "el-move",
  name: "Unit A",
  ifcClass: "IfcBuildingElementProxy",
  typeName: "Standard Type A",
  kind: "other",
  box: [1000, 1000, 0, 1800, 1400, 900],
  hull: [1000, 1000, 1800, 1000, 1800, 1400, 1000, 1400],
};

const RECT_ROT_0: LinkedSurfaceElement = {
  globalId: "el-rot",
  name: "Unit B",
  ifcClass: "IfcBuildingElementProxy",
  typeName: "Type B",
  kind: "other",
  box: [3000, 1000, 2700, 4200, 1600, 2800],
  hull: [3000, 1000, 4200, 1000, 4200, 1600, 3000, 1600],
};

const TYPE_CHANGE_V1: LinkedSurfaceElement = {
  globalId: "el-type",
  name: "Unit C",
  ifcClass: "IfcBuildingElementProxy",
  typeName: "Model X-100",
  kind: "other",
  box: [5000, 1000, 0, 5600, 1600, 900],
};

const REMOVED_V1: LinkedSurfaceElement = {
  globalId: "el-del",
  name: "Unit D",
  ifcClass: "IfcBuildingElementProxy",
  typeName: "Model D",
  kind: "other",
  box: [7000, 1000, 0, 7600, 1600, 900],
};

const SOURCE_V1: LinkedSurfaceSource = {
  linkId: "arch-link",
  modelId: "arch-file-v1",
  label: "Arch.ifc",
  revision: "rev-1",
  elements: [RECT_0_DEG, RECT_ROT_0, TYPE_CHANGE_V1, REMOVED_V1],
};

describe("linked-copy part provenance and revision delta engine (#834)", () => {
  it("extracts deterministic plan pose and detects 90° and 45° rotations without vertex-order false positives", () => {
    const p0 = linkedElementPose(RECT_0_DEG);
    expect(p0.center).toEqual({ x: 1400, y: 1200 });
    expect(p0.baseMm).toBe(0);
    expect(p0.rotationDeg).toBe(0);

    // Same hull starting at a different corner gives identical rotationDeg.
    const reordered = linkedElementPose({ ...RECT_0_DEG, hull: [1800, 1400, 1000, 1400, 1000, 1000, 1800, 1000] });
    expect(reordered.rotationDeg).toBe(0);

    // Rotated 90° around center (3600, 1300): long axis now along Y.
    const rot90 = linkedElementPose({
      ...RECT_ROT_0,
      box: [3300, 700, 2700, 3900, 1900, 2800],
      hull: [3300, 700, 3900, 700, 3900, 1900, 3300, 1900],
    });
    expect(rot90.rotationDeg).toBe(90);

    // Rotated 45°: hull corners rotated by 45°.
    const c = Math.SQRT1_2;
    const hw = 400;
    const hh = 200;
    const corners = [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ].flatMap(([lx, ly]) => [1400 + lx! * c - ly! * c, 1200 + lx! * c + ly! * c]);
    const rot45 = linkedElementPose({ ...RECT_0_DEG, hull: corners });
    expect(rot45.rotationDeg).toBeCloseTo(45, 0);
  });

  it("refuses set_element_linked_copy on a part when peer lacks parts:linked_copy, and writes stamp + snapshot when advertised", () => {
    let { model, partIds } = modelWithParts(1);
    const partId = partIds[0]!;
    const stamp = linkedSurfaceCopyStampOf(SOURCE_V1, RECT_0_DEG);

    // Older peer advertising only elements:linked_copy refuses stamping a part.
    const refused = withUpgradePolicy(
      (feature) => feature === "elements:core" || feature === ELEMENTS_LINKED_COPY_FEATURE,
      () => executeCommand(model, { type: "set_element_linked_copy", stamps: [{ elementId: partId, stamp }] }),
    );
    expect(refused.ok).toBe(false);

    // Current peer advertising parts:linked_copy stores the stamp and snapshot cleanly.
    model = runCmd(
      model,
      { type: "set_element_linked_copy", stamps: [{ elementId: partId, stamp }] },
      new Set(["elements:core", ELEMENTS_LINKED_COPY_FEATURE, PARTS_LINKED_COPY_FEATURE]),
    );
    const updated = model.elements[partId] as PartInstance;
    expect(updated.provenance?.ifcGlobalId).toBe("el-move");
    expect(updated.provenance?.linkedCopy).toEqual(stamp);
    expect(linkedCopiesOf(model.elements).some((c) => c.el.id === partId)).toBe(true);
  });

  it("detects moved, rotated, type_changed, deleted, and partlyRead states across linked revisions", () => {
    let { model, partIds } = modelWithParts(4);
    const items = [RECT_0_DEG, RECT_ROT_0, TYPE_CHANGE_V1, REMOVED_V1];
    model = runCmd(model, {
      type: "set_element_linked_copy",
      stamps: partIds.map((id, i) => ({ elementId: id, stamp: linkedSurfaceCopyStampOf(SOURCE_V1, items[i]!) })),
    });

    // At v1, all 4 are current.
    const atV1 = linkedCopyDeltas(model.elements, [SOURCE_V1]);
    expect(atV1).toMatchObject({ total: 4, current: 4, moved: 0, rotated: 0, typeChanged: 0, deleted: 0, notLoaded: 0 });

    // At v2: el-move shifted +600 mm X, el-rot rotated 90°, el-type changed typeName, el-del removed.
    const sourceV2: LinkedSurfaceSource = {
      linkId: "arch-link",
      modelId: "arch-file-v2",
      label: "Arch.ifc",
      revision: "rev-2",
      elements: [
        { ...RECT_0_DEG, box: [1600, 1000, 0, 2400, 1400, 900], hull: [1600, 1000, 2400, 1000, 2400, 1400, 1600, 1400] },
        { ...RECT_ROT_0, box: [3300, 700, 2700, 3900, 1900, 2800], hull: [3300, 700, 3900, 700, 3900, 1900, 3300, 1900] },
        { ...TYPE_CHANGE_V1, typeName: "Model X-200" },
      ],
    };
    const atV2 = linkedCopyDeltas(model.elements, [sourceV2]);
    expect(atV2).toMatchObject({ total: 4, current: 0, moved: 1, rotated: 1, typeChanged: 1, deleted: 1, notLoaded: 0 });
    const byGlobal = new Map(atV2.rows.map((r) => [r.globalId, r]));
    expect(byGlobal.get("el-move")).toMatchObject({ status: "moved", shiftMm: 600, changes: ["moved"] });
    expect(byGlobal.get("el-rot")).toMatchObject({ status: "rotated", rotationDeltaDeg: 90, changes: ["rotated"] });
    expect(byGlobal.get("el-type")).toMatchObject({ status: "type_changed", previousTypeName: "Model X-100", currentTypeName: "Model X-200" });
    expect(byGlobal.get("el-del")).toMatchObject({ status: "deleted", changes: ["deleted"] });

    // A partly-read source never falsely reports missing elements as deleted.
    const partial = linkedCopyDeltas(model.elements, [{ ...sourceV2, partlyRead: true }]);
    expect(partial.deleted).toBe(0);
    expect(partial.notLoaded).toBe(1);

    // Unloaded link reports all as notLoaded.
    const unloaded = linkedCopyDeltas(model.elements, []);
    expect(unloaded).toMatchObject({ total: 4, notLoaded: 4, rows: [] });
  });

  it("background_halftone preset sets halftone tone with thin cut and beyond pens and switches cleanly", () => {
    expect(REFERENCE_DISPLAY_PRESETS).toContain("background_halftone");
    const display = referencePresetDisplay("background_halftone");
    expect(display).toEqual({ visible: true, halftone: true, cutPen: "thin", beyondPen: "thin" });
    expect(referenceDisplayPreset(display)).toBe("background_halftone");

    const resolvedDrawing = resolveReferenceDisplay(display, "drawing", "architecture");
    expect(resolvedDrawing).toMatchObject({ visible: true, halftone: true, cutPen: "thin", beyondPen: "thin", transparencyPct: 0 });
    const resolved3d = resolveReferenceDisplay(display, "3d", "architecture");
    expect(resolved3d).toMatchObject({ visible: true, halftone: true, cutPen: "thin", beyondPen: "thin", transparencyPct: 30 });

    // Switching from background_halftone back to plain halftone clears the preset's thin pens while keeping hiddenElements.
    const withHidden = { ...display, hiddenElements: ["el-1"] };
    const backToHalftone = withPens(referencePresetDisplay("halftone"), withHidden);
    expect(backToHalftone).toEqual({ visible: true, halftone: true, hiddenElements: ["el-1"] });
    expect(referenceDisplayPreset(backToHalftone)).toBe("halftone");

    // applyReferenceDisplay tones cut & projection strokes to halftone + thin pen.
    const sheetRef: SheetReference = {
      plan: {
        id: "arch-link",
        source: { file: "Arch.ifc", sha256: "0".repeat(64) },
        level: { name: "L1", elevationMm: 0 },
        cutHeightMm: 1200,
        bounds: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } },
        layers: [
          { id: "cut-wall", discipline: "architecture", kind: "cut", category: "IFCWALL", segments: [0, 0, 5000, 0] },
          { id: "proj-wall", discipline: "architecture", kind: "projection", category: "IFCWALL", segments: [0, 200, 5000, 200] },
        ],
        labels: [],
      },
      pen: "wide",
      tone: "ink",
      strokes: { cut: { pen: "wide", tone: "ink" }, projection: { pen: "medium", tone: "ink" } },
    };
    const styled = applyReferenceDisplay(sheetRef, resolvedDrawing)!;
    expect(styled.tone).toBe("halftone");
    expect(styled.strokes?.cut).toEqual({ pen: "thin", tone: "halftone" });
    expect(styled.strokes?.projection).toEqual({ pen: "thin", tone: "halftone" });
  });
});

function modelWithParts(count: number): { model: ModelState; partIds: string[] } {
  let model = baseModel();
  const partType = {
    schemaVersion: 1 as const,
    familyName: "Generic Unit",
    typeName: "Test Box",
    category: "generic" as const,
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    geometry: [{ kind: "box" as const, center: [0, 0, 200] as [number, number, number], size: [400, 400, 400] as [number, number, number] }],
    symbol: [{ kind: "rect" as const, center: [0, 0] as [number, number], size: [400, 400] as [number, number] }],
    tagFields: [],
    connectors: [],
    source: { kind: "builtin" as const, libraryVersion: "1" },
  };
  const partIds: string[] = [];
  for (let i = 0; i < count; i++) {
    const partId = `part-${i + 1}`;
    partIds.push(partId);
    model = runCmd(model, {
      type: "place_part",
      partId,
      typeId: "test.unit@1",
      ...(i === 0 ? { partType } : {}),
      levelId: "L1",
      position: { x: 1000 + i * 2000, y: 1000 },
      mark: `U-${i + 1}`,
    });
  }
  return { model, partIds };
}
