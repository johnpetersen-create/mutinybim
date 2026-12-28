/**
 * @jest-environment node
 *
 * A script that reads only sheets, viewports and views still measures titles in the model's own view title style.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

const commands: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_view", viewId: "v-1", name: "Level 1 Plan", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 4800, y: 4800 } }, props: { level: "Level 1", scale: 48 } },
  { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "Floor Plan" },
  { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-1", center: { x: 300, y: 250 } },
  { type: "create_view", viewId: "v-2", name: "Enlarged Plan", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 2400, y: 2400 } }, props: { level: "Level 1", scale: 24 } },
  { type: "create_sheet", sheetId: "sh-2", number: "A-401", name: "Enlarged Plans" },
  { type: "place_viewport", viewportId: "vp-2", sheetId: "sh-2", viewId: "v-2", center: { x: 300, y: 250 } },
  { type: "add_drawing_item", itemId: "co-1", ownerId: "v-1", shape: "callout", points: [{ x: 500, y: 500 }, { x: 2500, y: 2500 }, { x: 3000, y: 3000 }], callout: { viewId: "v-2" } },
  { type: "create_text_style", styleId: "titles", name: "Titles", background: "transparent", textSizeMm: 20, defaultFor: ["view_title"] },
];

const model = withUpgradePolicy(() => true, () =>
  commands.reduce<ModelState>((m, command) => {
    const out = executeCommand(m, command);
    if (!out.ok) throw new Error(out.error.message);
    return { ...out.model, revision: (m.revision + 1) as Revision };
  }, { modelId: "partial-reads", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }),
);

async function inspected(viewId: string, reads: Parameters<typeof defineScript>[0]["reads"]) {
  const script = defineScript({ kind: "check", reads, parameters: {}, run: (ctx) => ctx.report("layout", { printed: documents.printedSize(ctx, viewId), layout: documents.inspectSheetLayout(ctx, "sh-1") }) });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:partial-reads" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  return out.report?.find((r) => r.label === "layout")?.value;
}

it.each(["v-1", "v-2"])("measures the styled title of %s the same with partial reads as with the whole model", async (viewId) => {
  const whole = await inspected(viewId, { all: true });
  expect(whole).toBeDefined();
  expect(await inspected(viewId, { kinds: ["sheet", "viewport", "view", "level"] })).toEqual(whole);
});
