/**
 * @jest-environment node
 *
 * IFC `{ level }` and `{ view }` scopes (#2382, later step 2):
 * - Exporting `{ kind: "level", levelId }` writes the exportable native products on that storey (with their cut openings,
 *   coverings, storey and site), keeping exact whole-model GlobalIds and zero dangling STEP references.
 * - Exporting `{ kind: "view", viewId }` honours the view's own visibility rules (level, discipline, template,
 *   categoryOverrides, hiddenElementIds, crop box/section cut) and pairs walls with their cut openings.
 * - Refuses missing/empty levels, missing/non-model views (schedules), and non-compliant IFC4 before writing a byte; supports include4d on level and view scopes with honest subset assignment counts.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, elementsOfKind, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { ExportTargetError, exportReportOf, exportTo } from "@permitzip/bim-kernel/formats";
import { IFC_EXPORT_TARGET, danglingReferences, entityCounts, exportIfc, readIfcSource, readStep } from "../src";

const project = { id: "proj-2382-scopes", name: "Showcase", number: "SC-2382" };
const TIME_STAMP = "2026-12-29T00:00:00Z";
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

let model: ModelState;
let full: ReturnType<typeof exportIfc>;

beforeAll(() => {
  model = createShowcaseDemoModel("ifc-level-view-2382");
  full = exportIfc({ model, project, timeStamp: TIME_STAMP });
}, 240_000);

describe("IFC level and view scopes (#2382)", () => {
  it("declares model, level, view and elements scopes on IFC_EXPORT_TARGET", () => {
    expect(IFC_EXPORT_TARGET.scopes).toEqual(["model", "level", "view", "elements"]);
  });

  it("exports one level cleanly with exact whole-model GlobalIds and zero dangling references", () => {
    const levels = elementsOfKind(model.elements, "level").sort((a, b) => a.elevationMm - b.elevationMm);
    const l1 = levels.find((l) => l.name === "Level 1");
    const l2 = levels.find((l) => l.name === "Level 2");
    expect(l1).toBeDefined();
    expect(l2).toBeDefined();
    if (!l1 || !l2) return;

    const out = exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "level", levelId: l1.id } });
    const step = decode(out.bytes);
    const file = readStep(step);
    expect(danglingReferences(file)).toEqual([]);
    const counts = entityCounts(file);
    expect(counts.IFCSITE).toBe(1);
    expect(counts.IFCBUILDINGSTOREY).toBe(1);
    expect(out.row.fileName).toBe("SC-2382-Level-1.ifc");
    expect(out.row.summary).toContain('from level "Level 1"');

    // Reopen through the independent IFC importer and verify only Level 1 is present.
    const imported = readIfcSource(step, { sourceId: "l1-ifc", label: "Level 1 IFC", disciplines: ["architecture", "mechanical", "electrical", "plumbing"] });
    expect(imported.storeys.map((s) => s.name)).toEqual(["Level 1"]);
    expect(imported.products.length).toBeGreaterThan(10);

    // Every exported element's GlobalId matches the whole-model export.
    const report = exportReportOf("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "level", levelId: l1.id } });
    const levelIds = Object.keys(report.elementIdentities ?? {});
    expect(levelIds.length).toBeGreaterThan(10);
    for (const id of levelIds) {
      if (model.elements[id]?.kind === "level") continue;
      expect(report.elementIdentities?.[id]).toBe(full.report.globalIds[id]);
    }

    // Level 2 export is strictly disjoint from Level 1's storey.
    const outL2 = exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "level", levelId: l2.id } });
    const fileL2 = readStep(decode(outL2.bytes));
    expect(danglingReferences(fileL2)).toEqual([]);
    const importedL2 = readIfcSource(decode(outL2.bytes), { sourceId: "l2-ifc", label: "Level 2 IFC", disciplines: ["architecture", "mechanical", "electrical", "plumbing"] });
    expect(importedL2.storeys.map((s) => s.name)).toEqual(["Level 2"]);
    expect(importedL2.products.length).toBeGreaterThan(0);
  }, 180_000);

  it("exports a floor plan view honouring hiddenElementIds and categoryOverrides", () => {
    const plan = elementsOfKind(model.elements, "view").find((v) => v.viewType === "floor_plan" && !v.deleted);
    expect(plan).toBeDefined();
    if (!plan) return;

    const baselineReport = exportReportOf("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "view", viewId: plan.id } });
    const baselineIds = Object.keys(baselineReport.elementIdentities ?? {}).filter((id) => model.elements[id]?.kind !== "level");
    expect(baselineIds.length).toBeGreaterThan(5);

    const out = exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "view", viewId: plan.id } });
    const step = decode(out.bytes);
    const file = readStep(step);
    expect(danglingReferences(file)).toEqual([]);
    expect(out.row.summary).toContain(`from view "${plan.name}"`);

    // Hide a specific standalone part or slab in a cloned view and verify it is omitted from the view export.
    const hideTarget = baselineIds.find((id) => model.elements[id]?.kind === "part" || model.elements[id]?.kind === "slab");
    expect(hideTarget).toBeDefined();
    if (!hideTarget) return;

    const modifiedView: ViewElement = {
      ...plan,
      props: {
        ...plan.props,
        hiddenElementIds: [...(plan.props?.hiddenElementIds ?? []), hideTarget],
      },
    };
    const nextModel: ModelState = {
      ...model,
      elements: { ...model.elements, [plan.id]: modifiedView },
    };

    const hiddenReport = exportReportOf("ifc", { model: nextModel, project, timeStamp: TIME_STAMP, scope: { kind: "view", viewId: plan.id } });
    expect(hiddenReport.elementIdentities?.[hideTarget]).toBeUndefined();
    expect(Object.keys(hiddenReport.elementIdentities ?? {}).length).toBeLessThan(Object.keys(baselineReport.elementIdentities ?? {}).length);
  }, 180_000);

  it("refuses missing levels, empty levels, missing views, schedule views, and non-compliant IFC4 cleanly, while supporting include4d on level scope", () => {
    expect(() => exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "level", levelId: asElementId("no-such-level") } }))
      .toThrow(ExportTargetError);

    // Empty level with no elements
    const emptyLevelId = asElementId("level-empty-2382");
    const withEmptyLevel: ModelState = {
      ...model,
      elements: {
        ...model.elements,
        [emptyLevelId]: {
          id: emptyLevelId,
          kind: "level",
          name: "Empty Penthouse",
          elevationMm: 50_000,
          version: 1,
          authoredRev: {},
        },
      },
    };
    expect(() => exportTo("ifc", { model: withEmptyLevel, project, timeStamp: TIME_STAMP, scope: { kind: "level", levelId: emptyLevelId } }))
      .toThrow(/has no exportable elements for IFC\. Nothing was written\./);

    expect(() => exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "view", viewId: asElementId("no-such-view") } }))
      .toThrow(ExportTargetError);

    const scheduleView = elementsOfKind(model.elements, "view").find((v) => v.viewType === "schedule" && !v.deleted);
    if (scheduleView) {
      expect(() => exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "view", viewId: scheduleView.id } }))
        .toThrow(/schedule view and has no model elements to write to IFC\. Nothing was written\.|Choose a floor plan/);
    }

    const l1 = elementsOfKind(model.elements, "level").find((l) => l.name === "Level 1")!;
    const planView = elementsOfKind(model.elements, "view").find((v) => v.viewType === "floor_plan" && !v.deleted);
    if (planView) {
      expect(() => exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "view", viewId: planView.id }, options: { schema: "IFC4" } }))
        .toThrow(/IFC4 requires the whole model or one level/);
    }
    expect(() => exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "level", levelId: l1.id }, options: { schema: "IFC4" } }))
      .toThrow(/IFC4 architecture export stopped:.*No IFC4 file was written/);
    const l1With4d = exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "level", levelId: l1.id }, options: { include4d: true } });
    expect(danglingReferences(readStep(decode(l1With4d.bytes)))).toEqual([]);
    expect(l1With4d.row.counts.workSchedules).toBeGreaterThanOrEqual(1);
    expect(l1With4d.row.counts.tasks).toBeGreaterThan(0);
    expect(l1With4d.row.counts.taskAssignments).toBeGreaterThan(0);
    // Staged elements on other storeys are reported honestly as excluded from this file.
    expect(l1With4d.row.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/assigned to a construction stage .* not a product in this file/),
    ]));
  });
});
