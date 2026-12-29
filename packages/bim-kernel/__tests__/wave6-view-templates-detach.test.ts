import { z } from "zod";
import {
  DEFAULT_SETTINGS,
  KNOWN_VIEW_TEMPLATE_KERNEL_KEYS,
  VIEW_GRAPHICS_POINT,
  VIEW_TEMPLATE_LOCK_GROUP_KEYS,
  VIEW_TEMPLATE_LOCK_KEYS,
  asElementId,
  asRevision,
  bakeResolvedTemplateProps,
  commandSchema,
  executeCommand,
  extractTemplateProps,
  resolveViewProps,
  toDocumentRecord,
  withUpgradePolicy,
  type Command,
  type ExecuteOk,
  type ModelState,
  type ViewElement,
  type ViewProps,
} from "../src/index";
import { PackSet, contribute, definePack, withPackSet } from "../src/packs/index";

const TEST_PACK = definePack(
  { id: "test_detach_graphics", name: "Test Detach Graphics", version: "1.0.0", kernel: ">=0.1.0" },
  [
    contribute(VIEW_GRAPHICS_POINT, [
      {
        id: "test_detach_graphics.overlay",
        label: "Test detach overlay",
        hintsKey: "customPackDisplay",
        hintsSchema: z.object({
          mode: z.enum(["schematic", "detailed"]),
          density: z.number(),
          hints: z.record(z.string(), z.unknown()).optional(),
        }),
        order: 100,
        draw: () => {},
      },
    ]),
  ],
);

function blankModel(): ModelState {
  return { modelId: "vt-detach-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function runOk(model: ModelState, cmd: Command): ExecuteOk {
  const res = executeCommand(model, cmd);
  if (!res.ok) throw new Error(`${cmd.type} refused: ${res.error.message}`);
  return res;
}

function run(model: ModelState, cmd: Command): ModelState {
  return runOk(model, cmd).model;
}

function withTestEnv<T>(fn: () => T): T {
  return withUpgradePolicy(
    () => true,
    () => withPackSet(PackSet.create([TEST_PACK]), fn),
  );
}

function makeBoundPlanModel(): ModelState {
  let m = blankModel();
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 3658 });
  m = run(m, {
    type: "create_view_template",
    viewTemplateId: "vt-full",
    name: "Full Standard Plan",
    viewTypes: ["floor_plan"],
    locks: ["discipline", "detail_level", "category_overrides", "view_range", "annotations", "pack_props"],
    props: {
      discipline: "mechanical",
      detailLevel: "fine",
      scale: 96,
      hiddenCategories: ["rooms", "grids"],
      categoryOverrides: { duct: { halftone: true, visible: true } },
      hiddenDraftingCategories: ["tags"],
      cutHeightMm: 1500,
      viewBottomMm: 0,
      viewTopRef: "level_above",
      hideDeviceMarks: true,
      customPackDisplay: { mode: "schematic", density: 3 },
    } as never,
  });
  m = run(m, {
    type: "create_view",
    viewId: "v-1",
    name: "Level 1 Plan",
    viewType: "floor_plan",
    props: {
      level: "Level 1",
      viewTemplateId: "vt-full",
      discipline: "architecture",
      detailLevel: "medium",
      scale: 48,
      viewTopMm: 2400,
      hideDeviceMarks: false,
      customPackDisplay: { mode: "detailed", density: 1, hints: { itemA: [[10, 20]] } },
    } as never,
  });
  return m;
}

describe("view template lock-group helpers & non-destructive detach (#1057)", () => {
  it("refuses a bound template update with the top below the cut", () => {
    withTestEnv(() => {
      const model = makeBoundPlanModel();
      const update = (viewTopMm: number) => executeCommand(model, {
        type: "update_view_template", viewTemplateId: "vt-full",
        props: { viewTopRef: "associated_level", cutHeightMm: 1524, viewTopMm },
      });
      expect(update(1219.2)).toMatchObject({ ok: false, error: { message: expect.stringContaining("top of the view") } });
      expect(update(1524).ok).toBe(true);
    });
  });

  it("exports canonical VIEW_TEMPLATE_LOCK_GROUP_KEYS, KNOWN_VIEW_TEMPLATE_KERNEL_KEYS, extractTemplateProps, and fallback bakeResolvedTemplateProps", () => {
    for (const key of VIEW_TEMPLATE_LOCK_KEYS) {
      expect(Array.isArray(VIEW_TEMPLATE_LOCK_GROUP_KEYS[key])).toBe(true);
    }
    expect(VIEW_TEMPLATE_LOCK_GROUP_KEYS.view_range).toContain("showFloorUnderlay");
    expect(VIEW_TEMPLATE_LOCK_GROUP_KEYS.visual_style).toContain("atmosphere");
    expect(KNOWN_VIEW_TEMPLATE_KERNEL_KEYS.has("showFloorUnderlay")).toBe(true);
    expect(KNOWN_VIEW_TEMPLATE_KERNEL_KEYS.has("atmosphere")).toBe(true);
    expect(KNOWN_VIEW_TEMPLATE_KERNEL_KEYS.has("level")).toBe(true);
    expect(KNOWN_VIEW_TEMPLATE_KERNEL_KEYS.has("viewTemplateId")).toBe(true);

    const extracted = extractTemplateProps(
      {
        level: "Level 1",
        viewTemplateId: asElementId("vt-1"),
        discipline: "mechanical",
        detailLevel: "fine",
        showFloorUnderlay: true,
        customPackDisplay: { mode: "schematic", density: 2, hints: { drag: [1, 2] } },
      } as unknown as ViewProps,
      ["discipline", "view_range", "pack_props"],
    );
    expect(extracted).toEqual({
      discipline: "mechanical",
      showFloorUnderlay: true,
      customPackDisplay: { mode: "schematic", density: 2 },
    });

    // Missing or deleted template: bakeResolvedTemplateProps returns view.props without viewTemplateId
    const orphanView: Pick<ViewElement, "viewType" | "props"> = {
      viewType: "floor_plan",
      props: { level: "Level 1", viewTemplateId: asElementId("vt-missing"), detailLevel: "coarse" },
    };
    expect(bakeResolvedTemplateProps({}, orphanView)).toEqual({
      level: "Level 1",
      detailLevel: "coarse",
    });
  });

  it("saves a template from a 3D view with a walk profile, leaving the profile on the view and keeping add-on settings", () => {
    withTestEnv(() => {
      const model = run(blankModel(), { type: "create_3d_view", viewId: "walk", name: "Walk", walkProfile: { eyeHeightMm: 1200 } });
      const view = model.elements["walk"] as ViewElement;
      expect(view.props?.walkProfile).toEqual({ eyeHeightMm: 1200 });
      const props = extractTemplateProps({ ...view.props, customPackDisplay: { mode: "schematic", density: 2 } } as ViewProps, VIEW_TEMPLATE_LOCK_KEYS);
      expect(props).toMatchObject({ customPackDisplay: { mode: "schematic", density: 2 } });
      const saved = run(model, commandSchema.parse({ type: "create_view_template", viewTemplateId: "vt-walk", name: "From walk", locks: [...VIEW_TEMPLATE_LOCK_KEYS], props }));
      expect(saved.elements["vt-walk"]).toMatchObject({ kind: "view_template", props });
      expect(props).not.toHaveProperty("walkProfile");
    });
  });

  it("preserves resolved template settings on non-destructive detach, records authored keys, updates partition, and preserves view-local pack_props hints", () => {
    withTestEnv(() => {
      const beforeModel = makeBoundPlanModel();
      const detachRes = runOk(beforeModel, {
        type: "set_view_properties",
        viewId: "v-1",
        props: { viewTemplateId: null },
      });
      const detached = detachRes.model.elements["v-1"] as ViewElement;

      expect(detached.props?.viewTemplateId).toBeUndefined();
      expect(detached.props?.discipline).toBe("mechanical");
      expect(detached.partition?.discipline).toBe("mechanical");
      expect(detached.props?.detailLevel).toBe("fine");
      expect(detached.props?.scale).toBe(96);
      expect(detached.props?.hiddenCategories).toEqual(["rooms", "grids"]);
      expect(detached.props?.categoryOverrides).toEqual({ duct: { halftone: true, visible: true } });
      expect(detached.props?.hiddenDraftingCategories).toEqual(["tags"]);
      expect(detached.props?.cutHeightMm).toBe(1500);
      expect(detached.props?.viewBottomMm).toBe(0);
      expect(detached.props?.viewTopRef).toBe("level_above");
      // Stale view-local viewTopMm was replaced by template's view_range tuple
      expect(detached.props?.viewTopMm).toBeUndefined();
      expect(detached.props?.hideDeviceMarks).toBe(true);
      // pack_props merged without losing view-local hints
      expect((detached.props as Record<string, unknown>).customPackDisplay).toEqual({
        mode: "schematic",
        density: 3,
        hints: { itemA: [[10, 20]] },
      });

      // All baked keys recorded in authored for field-level conflict tracking
      const authoredFields = new Set(detachRes.authored.filter((a) => a.elementId === "v-1").map((a) => a.field));
      for (const expectedKey of [
        "viewTemplateId",
        "discipline",
        "detailLevel",
        "scale",
        "hiddenCategories",
        "categoryOverrides",
        "hiddenDraftingCategories",
        "cutHeightMm",
        "viewBottomMm",
        "viewTopRef",
        "viewTopMm",
        "hideDeviceMarks",
        "customPackDisplay",
      ]) {
        expect(authoredFields.has(`doc.props.${expectedKey}`)).toBe(true);
      }

      // Detached view stays independent if the template is later edited
      const afterTplEdit = run(detachRes.model, {
        type: "update_view_template",
        viewTemplateId: "vt-full",
        props: { detailLevel: "coarse", discipline: "electrical" },
      });
      const stillIndependent = resolveViewProps(afterTplEdit.elements, afterTplEdit.elements["v-1"] as ViewElement);
      expect(stillIndependent.template).toBeNull();
      expect(stillIndependent.props.detailLevel).toBe("fine");
      expect(stillIndependent.props.discipline).toBe("mechanical");
    });
  });

  it("supports atomic co-sent overrides during detach ({ viewTemplateId: null, detailLevel: 'coarse' })", () => {
    withTestEnv(() => {
      const m = makeBoundPlanModel();
      const res = runOk(m, {
        type: "set_view_properties",
        viewId: "v-1",
        props: { viewTemplateId: null, detailLevel: "coarse" },
      });
      const v = res.model.elements["v-1"] as ViewElement;
      expect(v.props?.viewTemplateId).toBeUndefined();
      // Co-sent override wins over template's "fine"
      expect(v.props?.detailLevel).toBe("coarse");
      // Other locked template props were baked first
      expect(v.props?.discipline).toBe("mechanical");
      expect(v.props?.hiddenCategories).toEqual(["rooms", "grids"]);
      expect(v.props?.cutHeightMm).toBe(1500);
      expect(v.props?.viewTopRef).toBe("level_above");
      expect(v.partition?.discipline).toBe("mechanical");
    });
  });

  it("discards locked template settings when resetTemplateProps: true is passed", () => {
    withTestEnv(() => {
      const m = makeBoundPlanModel();
      const res = runOk(m, {
        type: "set_view_properties",
        viewId: "v-1",
        props: { viewTemplateId: null },
        resetTemplateProps: true,
      });
      const v = res.model.elements["v-1"] as ViewElement;
      expect(v.props?.viewTemplateId).toBeUndefined();
      // Reverts to the view's prior local values
      expect(v.props?.discipline).toBe("architecture");
      expect(v.partition?.discipline).toBe("architecture");
      expect(v.props?.detailLevel).toBe("medium");
      expect(v.props?.scale).toBe(48);
      expect(v.props?.viewTopMm).toBe(2400);
      expect(v.props?.viewTopRef).toBeUndefined();
      expect(v.props?.hiddenCategories).toBeUndefined();
      expect(v.props?.categoryOverrides).toBeUndefined();
      expect(v.props?.hideDeviceMarks).toBe(false);
    });
  });

  it("bakes resolved template props onto every bound view when delete_view_template runs", () => {
    withTestEnv(() => {
      let m = makeBoundPlanModel();
      m = run(m, {
        type: "create_view",
        viewId: "v-2",
        name: "Level 2 Plan",
        viewType: "floor_plan",
        props: {
          level: "Level 2",
          viewTemplateId: "vt-full",
          discipline: "plumbing",
          detailLevel: "coarse",
        },
      });

      const delRes = runOk(m, { type: "delete_view_template", viewTemplateId: "vt-full" });
      for (const vid of ["v-1", "v-2"]) {
        const v = delRes.model.elements[vid] as ViewElement;
        expect(v.props?.viewTemplateId).toBeUndefined();
        expect(v.props?.discipline).toBe("mechanical");
        expect(v.partition?.discipline).toBe("mechanical");
        expect(v.props?.detailLevel).toBe("fine");
        expect(v.props?.hiddenCategories).toEqual(["rooms", "grids"]);
        expect(v.props?.categoryOverrides).toEqual({ duct: { halftone: true, visible: true } });
        expect(v.props?.viewTopRef).toBe("level_above");
      }
      // v-1 local hints survived template deletion
      expect(((delRes.model.elements["v-1"] as ViewElement).props as Record<string, unknown>).customPackDisplay).toEqual({
        mode: "schematic",
        density: 3,
        hints: { itemA: [[10, 20]] },
      });
    });
  });

  it("restores viewTemplateId and prior local props cleanly in 1-step Undo via restore_document_elements", () => {
    withTestEnv(() => {
      const beforeModel = makeBoundPlanModel();
      const beforeView = beforeModel.elements["v-1"] as ViewElement;
      const beforeRecord = toDocumentRecord(beforeView);
      expect(beforeRecord).not.toBeNull();

      const detachedModel = run(beforeModel, {
        type: "set_view_properties",
        viewId: "v-1",
        props: { viewTemplateId: null },
      });
      const detachedView = detachedModel.elements["v-1"] as ViewElement;
      expect(detachedView.props?.viewTemplateId).toBeUndefined();
      expect(detachedView.props?.discipline).toBe("mechanical");

      const undoneModel = run(detachedModel, {
        type: "restore_document_elements",
        items: [{ elementId: "v-1", before: beforeRecord, expectedVersion: detachedView.version }],
      });
      const restoredView = undoneModel.elements["v-1"] as ViewElement;
      expect(restoredView.props?.viewTemplateId).toBe("vt-full");
      expect(restoredView.props?.discipline).toBe("architecture");
      expect(resolveViewProps(undoneModel.elements, restoredView).props.discipline).toBe("mechanical");
    });
  });

  it("filters view-type-illegal keys when baking (showFloorUnderlay omitted on floor_plan, plan range omitted on section/3D, atmosphere omitted on plan)", () => {
    withTestEnv(() => {
      let m = blankModel();
      m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
      // Multi-view-type template carrying ceiling-plan, plan, and 3D props
      m = run(m, {
        type: "create_view_template",
        viewTemplateId: "vt-multi",
        name: "Multi-Type Standard",
        locks: ["view_range", "visual_style", "detail_level", "discipline"],
        props: {
          discipline: "electrical",
          detailLevel: "fine",
          cutHeightMm: 1500,
          viewBottomMm: 0,
          viewTopRef: "level_above",
          showFloorUnderlay: true,
          visualStyle: "shaded_edges",
          atmosphere: { lightingPreset: "noon", hdriMode: "studio" },
        } as never,
      });

      // Floor plan bound to multi-type template
      m = run(m, {
        type: "create_view",
        viewId: "v-fp",
        name: "L1 Floor Plan",
        viewType: "floor_plan",
        props: { level: "Level 1", viewTemplateId: "vt-multi" },
      });
      // Ceiling plan bound to same template
      m = run(m, {
        type: "create_view",
        viewId: "v-rcp",
        name: "L1 RCP",
        viewType: "ceiling_plan",
        props: { level: "Level 1", viewTemplateId: "vt-multi" },
      });
      // Section bound to same template
      m = run(m, {
        type: "create_view",
        viewId: "v-sec",
        name: "Section A",
        viewType: "section",
        props: {
          viewTemplateId: "vt-multi",
          section: { start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, direction: 1, depthMm: 3000 },
        },
      });
      // 3D view bound to same template
      m = run(m, {
        type: "create_view",
        viewId: "v-3d",
        name: "3D View",
        viewType: "three_d",
        props: { viewTemplateId: "vt-multi" },
      });

      // Detach all four — every single one must succeed checkProps without refusal
      m = run(m, { type: "set_view_properties", viewId: "v-fp", props: { viewTemplateId: null } });
      m = run(m, { type: "set_view_properties", viewId: "v-rcp", props: { viewTemplateId: null } });
      m = run(m, { type: "set_view_properties", viewId: "v-sec", props: { viewTemplateId: null } });
      m = run(m, { type: "set_view_properties", viewId: "v-3d", props: { viewTemplateId: null } });

      const fp = m.elements["v-fp"] as ViewElement;
      expect(fp.props?.showFloorUnderlay).toBeUndefined();
      expect(fp.props?.atmosphere).toBeUndefined();
      expect(fp.props?.cutHeightMm).toBe(1500);
      expect(fp.props?.viewTopRef).toBe("level_above");
      expect(fp.props?.detailLevel).toBe("fine");

      const rcp = m.elements["v-rcp"] as ViewElement;
      expect(rcp.props?.showFloorUnderlay).toBe(true);
      expect(rcp.props?.atmosphere).toBeUndefined();

      const sec = m.elements["v-sec"] as ViewElement;
      expect(sec.props?.showFloorUnderlay).toBeUndefined();
      expect(sec.props?.cutHeightMm).toBeUndefined();
      expect(sec.props?.viewTopRef).toBeUndefined();
      expect(sec.props?.viewBottomMm).toBeUndefined();
      expect(sec.props?.viewDepthMm).toBeUndefined();
      expect(sec.props?.atmosphere).toBeUndefined();
      expect(sec.props?.discipline).toBe("electrical");
      expect(sec.props?.detailLevel).toBe("fine");

      const v3d = m.elements["v-3d"] as ViewElement;
      expect(v3d.props?.cutHeightMm).toBeUndefined();
      expect(v3d.props?.viewTopRef).toBeUndefined();
      expect(v3d.props?.showFloorUnderlay).toBeUndefined();
      expect(v3d.props?.atmosphere).toEqual({ lightingPreset: "noon", hdriMode: "studio" });
      expect(v3d.props?.visualStyle).toBe("shaded_edges");
    });
  });
});
