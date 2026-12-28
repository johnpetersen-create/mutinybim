/**
 * @jest-environment node
 *
 * #2389: photometric-sheet-incomplete through the script kit. It draws the
 * sheet, so it needs the whole model: a script that read only some kinds is
 * told so, and a complete read of one level or zone is not taken for the
 * whole model.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE, builtinFormTemplate, builtinPartType, executeCommand, gatedRecordFeatures, withUpgradePolicy,
  type Command, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import lightingSheetCheck from "../examples/lighting-sheet-check";
import { checks, defineScript, runScript, sliceModel } from "../src";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE];
const RULE = "photometric-sheet-incomplete";

function lightingSheetWithoutSummary(): ModelState {
  const troffer = builtinPartType("builtin:troffer-2x4-led-em@1");
  if (!troffer) throw new Error("Missing built-in fixture type.");
  const pts = [{ x: 0, y: 0 }, { x: 4800, y: 0 }, { x: 4800, y: 3200 }, { x: 0, y: 3200 }];
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", types: [{ typeId: troffer.id, definition: troffer.definition }] },
    { type: "add_architecture", levelId: "L1", walls: pts.map((start, i) => ({ wallId: "wall-" + i, start, end: pts[(i + 1) % pts.length]!, thicknessMm: 150, heightMm: 3000 })),
      rooms: [{ roomId: "room-100", number: "100", name: "Open office", outline: pts }], openings: [], casework: [] },
    { type: "place_part", partId: "light-1", typeId: troffer.id, levelId: "L1", position: { x: 2400, y: 1600 }, offsetMm: 2700, mark: "LT-1" },
    { type: "create_view", viewId: "plan", name: "Lighting Plan", viewType: "ceiling_plan", crop: { min: { x: -300, y: -300 }, max: { x: 5100, y: 3500 } },
      props: { level: "Level 1", scale: 48, discipline: "electrical", photometrics: { photometricsMode: "normal", gridSpacingFt: 2 } } },
    { type: "create_view", viewId: "summary", name: "Photometric Summary", viewType: "schedule",
      props: { discipline: "electrical", formSchedule: { kind: "photometric_summary", template: builtinFormTemplate("photometric_summary") } } },
    { type: "create_sheet", sheetId: "sheet", number: "E-801", name: "Lighting" },
    { type: "place_viewport", viewportId: "vp-plan", sheetId: "sheet", viewId: "plan", center: { x: 150, y: 150 } },
  ];
  const initial: ModelState = { modelId: "kit-lighting-sheet", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(command.type + ": " + result.error.message);
    return result.model;
  }, initial));
}

function check(reads: Record<string, unknown>, areaOnly = false, model = lightingSheetWithoutSummary()) {
  const script = defineScript({
    kind: "layout", reads: reads as never, parameters: {},
    run(ctx) { ctx.report("findings", checks.clashes(ctx, { onlyRules: [RULE] }).map((f) => f.message)); },
  });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES, {}, areaOnly ? { areaOnly: true } : {});
  return runScript(script, { slice, values: {}, scriptHash: "sha256:photometric-sheet" });
}

it("reports the missing summary schedule when the script reads the whole model", async () => {
  const result = await check({ all: true });
  expect(result.report?.find((r) => r.label === "findings")?.value).toEqual(["Sheet E-801 shows normal photometrics but no photometric summary schedule"]);
});

it("tells a script that read only some kinds to read the whole model", async () => {
  await expect(check({ levels: true, kinds: ["sheet", "view", "viewport"] })).rejects.toThrow(/photometric-sheet-incomplete draws the sheet, so it needs the whole model/);
});

it("does not take a complete read of one level or zone for the whole model", async () => {
  const result = await check({ all: true }, true);
  const report = (label: string) => result.report?.find((r) => r.label === label)?.value;
  expect(report("findings")).toEqual([]);
  // Listed as not run, with the reason, so an empty list is not read as a pass.
  expect(report("Rules that did not run")).toEqual([expect.objectContaining({ rule: RULE, reason: expect.stringContaining("needs the whole model") })]);
});

it("checks E-900 before and after placing the summary while E-801 still needs its own", async () => {
  let model = lightingSheetWithoutSummary();
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const slice = sliceModel(model, lightingSheetCheck.manifest.reads, [], features);
  const result = await runScript(lightingSheetCheck, { slice, values: {}, scriptHash: "sha256:lighting-sheet-example" });
  if (result.kind !== "edits") throw new Error(`Expected edits, got ${result.kind}`);
  expect(result.report).toEqual([
    { label: "Lighting sheet: before", value: ["Sheet E-900 shows normal photometrics but no photometric summary schedule"] },
    { label: "Lighting sheet: after", value: "No findings: the overlay draws and the summary has rows." },
  ]);
  withUpgradePolicy(() => true, () => {
    for (const batch of result.batches) {
      const applied = executeCommand(model, batch);
      if (!applied.ok) throw new Error(applied.error.message);
      model = applied.model;
    }
  });
  const all = await check({ all: true }, false, model);
  expect(all.report?.find(r => r.label === "findings")?.value).toEqual(["Sheet E-801 shows normal photometrics but no photometric summary schedule"]);
});
