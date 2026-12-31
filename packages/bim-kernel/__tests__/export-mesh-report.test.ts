/**
 * @jest-environment node
 *
 * #2155: Built-in 3D mesh export targets (`glb`, `obj`, `stl`, `usdz`) provide
 * `report()` derived from the exact same extraction pass as `write()`, so
 * preflight counts, warnings, skipped kinds, approximations (including #4607
 * omitted detailed part visuals and fallback bounding geometry), schema, and
 * notes cannot drift from the written file.
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  exampleRooftopUnit,
  executeCommand,
  setPartMeshProvider,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
} from "../src";
import { ExportTargetError, exportReportOf, exportTo } from "../src/formats";

const PROJECT = { id: "mesh-report-proj", name: "Mesh Report Fixture" };
const TIME_STAMP = "2026-12-31T00:00:00.000Z";

function runAll(base: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model = base;
    for (const cmd of commands) {
      const res = executeCommand(model, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      model = { ...res.model, revision: asRevision(model.revision + 1) };
    }
    return model;
  });
}

function buildFixture(): ModelState {
  const base: ModelState = {
    modelId: "mesh-report-model",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };

  const detailedType: PartTypeDefinition = {
    familyName: "Equipment",
    typeName: "Detailed Pump",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    symbol: [{ kind: "rect", center: [0, 0], size: [800, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
    geometry: [{ kind: "box", center: [0, 0, 400], size: [800, 600, 800] }],
    visualAsset: { format: "glb", uri: "data:model/gltf-binary;base64,Z2xURgIAAAAMAAAA" },
  };

  const emptyType: PartTypeDefinition = {
    familyName: "Placeholder",
    typeName: "Empty Part",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    symbol: [],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
    geometry: [],
  };

  const model = runAll(base, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
    {
      type: "create_element",
      elementId: "w-1",
      kind: "wall",
      levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
      size: { thicknessMm: 200, heightMm: 3000 },
    },
    {
      type: "place_part",
      partId: "part-detailed-1",
      typeId: "pt-detailed",
      partType: detailedType,
      levelId: "L1",
      position: { x: 2000, y: 2000 },
      rotationDeg: 0,
      mark: "P-1",
    },
    {
      type: "create_view",
      viewId: "v-plan-1",
      name: "Level 1 Plan",
      viewType: "floor_plan",
      props: { level: "L1", scale: 48 },
    },
  ]);

  const emptyTypeEl: PartTypeElement = {
    id: asElementId("pt-empty"),
    kind: "part_type",
    version: 1,
    authoredRev: {},
    partition: { level: "*", zone: "*", discipline: "general" },
    definition: emptyType,
  };

  const emptyPart: PartInstance = {
    id: asElementId("part-empty-1"),
    kind: "part",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "*", discipline: "general" },
    typeId: asElementId("pt-empty"),
    levelId: asElementId("L1"),
    position: { x: 4000, y: 2000 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "E-1",
    values: {},
  };

  const plannedPart: PartInstance = {
    id: asElementId("part-planned-1"),
    kind: "part",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "*", discipline: "general" },
    typeId: asElementId("pt-detailed"),
    levelId: asElementId("L1"),
    position: { x: 3000, y: 2000 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "P-PLANNED",
    values: {},
    planned: { note: "Future phase" },
  };

  const fallbackType: PartTypeElement = {
    id: asElementId("pt-modeled"),
    kind: "part_type",
    version: 1,
    authoredRev: {},
    partition: { level: "*", zone: "*", discipline: "general" },
    definition: exampleRooftopUnit(),
  };

  const fallbackPart: PartInstance = {
    id: asElementId("part-fallback-1"),
    kind: "part",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "*", discipline: "general" },
    typeId: asElementId("pt-modeled"),
    levelId: asElementId("L1"),
    position: { x: 5000, y: 2000 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "FB-1",
    values: {},
  };

  return {
    ...model,
    elements: {
      ...model.elements,
      "pt-empty": emptyTypeEl,
      "part-empty-1": emptyPart,
      "part-planned-1": plannedPart,
      "pt-modeled": fallbackType,
      "part-fallback-1": fallbackPart,
    },
  };
}

describe("3D mesh export targets report() matches write() (#2155)", () => {
  beforeEach(() => {
    setPartMeshProvider(null);
  });

  it.each(["glb", "obj", "stl", "usdz"] as const)(
    "exportReportOf(%s) matches exportTo(%s) metadata verbatim across counts, warnings, skipped, approximated, schema, and notes",
    (target) => {
      const model = buildFixture();
      const input = { model, project: PROJECT, timeStamp: TIME_STAMP, scope: { kind: "model" as const } };

      const report = exportReportOf(target, input);
      const written = exportTo(target, input);

      expect(report.target).toBe(target);
      expect(report.modelId).toBe(model.modelId);
      expect(report.revision).toBe(model.revision);
      expect(report.scope).toEqual(input.scope);
      expect(report.summary).toBe(written.row.summary);
      expect(report.counts).toEqual(written.row.counts);
      expect(report.warnings).toEqual(written.row.warnings);
      expect(report.skipped).toEqual(written.row.skipped);
      expect(report.approximated).toEqual(written.row.approximated);
      expect(report.schema).toBe(written.row.schema);
      expect(report.notes).toEqual(written.row.notes);

      // Verify #4607 detailed visual omission appears in BOTH warnings and approximated
      expect(report.warnings.some((w) => w.includes("Detailed Pump") && w.includes("detailed 3D model"))).toBe(true);
      expect(report.approximated).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            elementId: "part-detailed-1",
            kind: "detailed_model_omitted",
          }),
          expect.objectContaining({
            elementId: "part-fallback-1",
            kind: "placeholder_body",
          }),
        ]),
      );

      // Verify skipped records include planned parts, empty-geometry parts, and non-geometric views/levels
      expect(report.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "part", count: 1, reason: expect.stringMatching(/Planned/i) }),
          expect.objectContaining({ kind: "part", count: 1, reason: expect.stringMatching(/No 3D mesh/i) }),
          expect.objectContaining({ kind: "view", count: 1 }),
          expect.objectContaining({ kind: "level", count: 2 }),
        ]),
      );
    },
  );

  it("supports level and elements scopes and refuses unsupported sheet scope in words", () => {
    const model = buildFixture();
    const levelReport = exportReportOf("glb", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "level", levelId: asElementId("L1") },
    });
    const levelWritten = exportTo("glb", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "level", levelId: asElementId("L1") },
    });
    expect(levelReport.counts).toEqual(levelWritten.row.counts);
    expect(levelReport.approximated).toEqual(levelWritten.row.approximated);

    const elemReport = exportReportOf("obj", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "elements", ids: [asElementId("part-detailed-1")] },
      options: { unit: "in", upAxis: "z" },
    });
    const elemWritten = exportTo("obj", {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "elements", ids: [asElementId("part-detailed-1")] },
      options: { unit: "in", upAxis: "z" },
    });
    expect(elemReport.summary).toBe(elemWritten.row.summary);
    expect(elemReport.notes).toEqual(elemWritten.row.notes);
    expect(elemReport.approximated).toHaveLength(1);

    expect(() =>
      exportReportOf("glb", {
        model,
        project: PROJECT,
        timeStamp: TIME_STAMP,
        scope: { kind: "sheet", sheetId: asElementId("s-1") },
      }),
    ).toThrow(ExportTargetError);
  });
});
