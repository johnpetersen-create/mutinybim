/** @jest-environment node */
import { modelWith, wall } from "../../bim-kernel/__tests__/a13b-fixtures";
import { building, defineScript, runScript, sliceModel } from "../src";

const model = modelWith([wall("w", { x: 0, y: 0 }, { x: 5000, y: 0 })]);
const ids = ["w"];

it.each(["partial", "area"])("refuses %s slices even if all loaded records are present", async (scope) => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.report("group", building.groupAssignmentReview(ctx, { ids, group: "grp-general" }));
      ctx.report("creation", building.creationPhaseReview(ctx, { ids, phase: "phase-existing" }));
      ctx.report("demolition", building.demolitionPhaseReview(ctx, { ids, phase: "phase-new" }));
    },
  });
  const base = sliceModel(model, script.manifest.reads);
  const slice = scope === "area" ? { ...base, areaOnly: true as const } : { ...base, complete: undefined };
  const result = await runScript(script, { slice, values: {}, scriptHash: "bulk-phase" });
  expect(result).toMatchObject({ steps: 0, report: Array.from({ length: 3 }, () => ({ value: { ok: false, message: expect.stringMatching(/all model|whole model/) } })) });
});

it("reads current edits, stages nothing during review and clears only an explicitly selected demolition", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.edit({ type: "set_element_phases", ids, phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
      ctx.report("creation", building.creationPhaseReview(ctx, { ids, phase: "phase-existing" }));
      const review = building.demolitionPhaseReview(ctx, { ids, phase: null });
      ctx.report("clear", review);
      if (review.ok && review.command) ctx.edit(review.command);
      ctx.report("again", building.demolitionPhaseReview(ctx, { ids, phase: null }));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "bulk-phase" });
  expect(result).toMatchObject({ steps: 2, report: [
    { value: { ok: true, unchanged: 1, command: null } },
    { value: { ok: true, eligible: 1, command: { type: "set_element_phases", ids, phaseDemolished: null } } },
    { value: { ok: true, unchanged: 1, command: null } },
  ] });
});
