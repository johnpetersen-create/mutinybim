// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/tracer-volume";
import {
  checkScriptOutput, defineScript, resolveValues, runScript, sliceModel, thermal, type ScriptDefinition,
} from "../src";
import { searchHits } from "../src/discovery";

const blank: ModelState = { modelId: "volume-test", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: {} };
const features = serverProtocol().features;

function run(script: ScriptDefinition, model = blank) {
  return runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], features),
    values: resolveValues(script.manifest, {}),
    scriptHash: "volume-test",
  });
}

describe("tracer volumes in the script kit", () => {
  it.each([
    "tracer volume", "3D contaminant playback", "volumetric tracer", "OpenFOAM volume",
    "3D tracer playback", "exhaust removal", "tracer voxels", "contaminant volume", "fan inlet tracer",
  ])("finds the import first for %s", query => {
    expect(searchHits(query, true)[0]?.name).toBe("thermal.setTracerVolume");
  });

  it.each(["duct tracer", "hose playback", "OpenFOAM duct cells", "exhaust hose tracer"])("finds the passage import for %s", query => {
    expect(searchHits(query, true)[0]?.name).toBe("thermal.setTracerPassages");
  });

  it("encodes integer bands in high-digit order and splits long runs", () => {
    expect(thermal.encodeTracerRuns([1, 1, 1, 0, 1, 1, 1, 1])).toBe("ICAAID");
    expect(thermal.encodeTracerRuns(Array.from({ length: 513 }, () => 7))).toBe("//4A");
    expect(() => thermal.encodeTracerRuns([8])).toThrow();
  });

  async function sampleModel() {
    const output = await run(example);
    let model = blank;
    const checked = checkScriptOutput(blank, output, { features, onAfterEdits(after) { model = after; } });
    expect(checked.ok).toBe(true);
    return model;
  }

  it("uses the working plan, keeps the slice and binds the volume to its clock", async () => {
    const model = await sampleModel();
    const plan = Object.values(model.elements).find(e => e.kind === "view");
    expect(plan).toMatchObject({ props: { velocitySlice: {
      passages: { method: "Synthetic section order test", frames: [
        { seconds: 0, bands: "AB" }, { seconds: 30, bands: "oAYA" }, { seconds: 60, bands: "IAQA" },
      ] },
      rows: [[1.2, 0.03], [0.1, null]],
      playback: { stopSeconds: 30, volume: {
        runId: "test-volume", mask: "ICAAID", sourceCell: 0, outletCells: [7],
        frames: ["AG", "wAYAgAoAgAYAQA", "YAgAQBYAgAoA"],
      } },
    } } });
    expect(blank.elements).toEqual({});
  });

  it("refuses a partial read before trying to attach data", async () => {
    const model = await sampleModel();
    await expect(run(defineScript({
      kind: "layout", reads: { ids: ["plan"] }, parameters: {},
      run(ctx) {
        thermal.setTracerVolume(ctx, "plan", {
          runId: "volume", nx: 2, ny: 1, nz: 2, x0Mm: 0, y0Mm: 0, z0Mm: 0, dxMm: 100, dyMm: 100, dzMm: 100,
          sourceCell: 0, outletCells: [], mask: "ID", frames: ["AD", "AD"],
        });
      },
    }), model)).rejects.toThrow(/thermal.setTracerVolume.*complete working model/);
  });
});
