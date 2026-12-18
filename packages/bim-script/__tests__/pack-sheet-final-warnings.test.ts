/**
 * @jest-environment node
 *
 * A script that places views at rough positions and then packs the sheet
 * applies as one batch whose summary reports only the viewports the saved
 * sheet really leaves past its drawing area (#6). Before, each place step
 * warned on its own, so the apply summary listed every viewport even though
 * `documents.packSheet` had moved them all inside.
 */
import { DEFAULT_SETTINGS, executeCommand, sheetViewportOverhangs, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel, units, type ScriptOutput } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const FT = 304.8;
const VIEWS = 6;

function empty(): ModelState {
  return { modelId: "pack-sheet-warnings", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function script(pack: boolean) {
  return defineScript({
    kind: "layout",
    parameters: {},
    reads: { all: true },
    run(ctx) {
      const sheet = documents.sheet(ctx, { number: "A-501", name: "Details", id: "s-a501" });
      for (let n = 1; n <= VIEWS; n++) {
        // 20 x 10 ft at 1/4" = 1'-0": a 5 x 2 1/2 in frame.
        ctx.edit({ type: "create_view", viewId: `v-${n}`, name: `Detail ${n}`, viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 20 * FT, y: 10 * FT } }, props: { scale: 48 } } as Command);
        // Rough: every frame starts off the right edge of a 36 x 24 in sheet, under the title block.
        documents.place(ctx, sheet, `v-${n}`, { x: units.in(35), y: units.in(3 * n) });
      }
      if (pack) documents.packSheet(ctx, sheet);
    },
  });
}

async function applied(pack: boolean) {
  const model = empty();
  const def = script(pack);
  const out: ScriptOutput = await runScript(def, { slice: sliceModel(model, def.manifest.reads, [], FEATURES), values: {}, scriptHash: `pack-${pack}` });
  if (out.kind !== "edits") throw new Error("expected edits");
  expect(out.batches).toHaveLength(1);
  const r = withUpgradePolicy(() => true, () => executeCommand(model, out.batches[0] as Command));
  if (!r.ok) throw new Error(r.error.message);
  const warnings = (r.summary ?? []).filter((line) => line.includes("runs past the sheet's drawing area"));
  return { warnings, saved: sheetViewportOverhangs(r.model, "s-a501").map((o) => o.message) };
}

describe("documents.place then documents.packSheet in one script", () => {
  it("applies with no overhang warnings: the packed sheet fits", async () => {
    const { warnings, saved } = await applied(true);
    expect(saved).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("control: without the pack, each viewport left past the edge is reported once", async () => {
    const { warnings, saved } = await applied(false);
    expect(saved).toHaveLength(VIEWS);
    expect(warnings).toEqual(saved);
  });
});
