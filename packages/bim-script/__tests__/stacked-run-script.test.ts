/**
 * @jest-environment node
 *
 * Script-kit tests for 2D schematic stacked-run offsets (`offsetStackedRuns`,
 * `stackedRunSpacingMm`, `stackedRunCallout`) across `documents.planView`,
 * `documents.setView`, `documents.viewTemplate`, and `documents.viewSettings`.
 */
import {
  CATEGORY_OVERRIDES_FEATURE,
  DEFAULT_SETTINGS,
  VIEW_SCHEMATIC_DETAIL_FEATURE,
  VIEW_TEMPLATES_FEATURE,
  planCommit,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, units } from "../src";

const FEATURES = [CATEGORY_OVERRIDES_FEATURE, VIEW_SCHEMATIC_DETAIL_FEATURE, VIEW_TEMPLATES_FEATURE];

function seedModel(): ModelState {
  const base: ModelState = {
    modelId: "stacked-script-test",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const d = withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        base,
        [],
        {
          idempotencyKey: "seed-l1",
          baseRevision: base.revision,
          actor: { id: "avery", name: "Avery", kind: "human" },
          command: { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 } as Command,
        },
        () => "2026-12-14T00:00:00.000Z",
      ),
  );
  if (!d.ok) throw new Error(d.error.message);
  return d.model;
}

describe("documents stacked-run schematic options in @permitzip/bim-script (#1060)", () => {
  it("sets and reads offsetStackedRuns, stackedRunSpacingMm, and stackedRunCallout via planView, setView, viewTemplate, and viewSettings", async () => {
    const model = seedModel();
    const def = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["view", "view_template"] },
      parameters: {},
      run(ctx) {
        const plan = documents.planView(ctx, {
          level: "Level 1",
          name: "L1 Plumbing Water",
          discipline: "plumbing",
          scale: 48,
          detailLevel: "medium",
          offsetStackedRuns: true,
          stackedRunSpacingMm: 2.2,
          stackedRunCallout: true,
        });
        const initial = documents.viewSettings(ctx, plan);

        documents.setView(ctx, plan, { stackedRunSpacingMm: 3.0, stackedRunCallout: false });
        const afterSet = documents.viewSettings(ctx, plan);

        const tpl = documents.viewTemplate(ctx, {
          name: "Plumbing Stacked Template",
          viewTypes: ["floor_plan", "ceiling_plan"],
          locks: ["detail_level"],
          detailLevel: "coarse",
          offsetStackedRuns: true,
          stackedRunSpacingMm: 1.8,
          stackedRunCallout: true,
        });
        const rcp = documents.ceilingView(ctx, {
          level: "Level 1",
          name: "L1 Water RCP",
          viewTemplate: tpl,
          cutHeight: units.ft(9),
        });
        const rcpSettings = documents.viewSettings(ctx, rcp);

        ctx.report("results", { initial, afterSet, rcpSettings });
      },
    });

    const out = await runScript(def, {
      slice: sliceModel(model, def.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "stacked-script-1060",
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const report = out.report?.find((r) => r.label === "results")?.value as {
      initial: { offsetStackedRuns: boolean; stackedRunSpacingMm: number; stackedRunCallout: boolean };
      afterSet: { offsetStackedRuns: boolean; stackedRunSpacingMm: number; stackedRunCallout: boolean };
      rcpSettings: { offsetStackedRuns: boolean; stackedRunSpacingMm: number; stackedRunCallout: boolean };
    };
    expect(report.initial).toMatchObject({ offsetStackedRuns: true, stackedRunSpacingMm: 2.2, stackedRunCallout: true });
    expect(report.afterSet).toMatchObject({ offsetStackedRuns: true, stackedRunSpacingMm: 3.0, stackedRunCallout: false });
    expect(report.rcpSettings).toMatchObject({ offsetStackedRuns: true, stackedRunSpacingMm: 1.8, stackedRunCallout: true });
  });
});
