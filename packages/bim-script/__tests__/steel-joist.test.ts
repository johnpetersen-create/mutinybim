/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, measureElement, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { frameOf } from "@permitzip/bim-pack-structural";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

async function run(body: (ctx: ScriptContext) => void) {
  let model: ModelState = { modelId: "joist-example", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", reads: { all: true }, run(ctx) {
    building.level(ctx, { id: "roof", name: "Roof", elevation: units.ft(15) });
    body(ctx);
  } });
  const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
  const output = await runScript(script, { slice, values: {}, scriptHash: "sha256:steel-joist" });
  if (output.kind !== "edits") throw new Error("Expected edits.");
  for (const batch of output.batches) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, batch));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  return model;
}

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const envelope = { level: "roof", width: units.mm(200), depth: units.mm(600), from: at(0, 0), to: at(12000, 0) };
const joist = { ...envelope, role: "joist", mark: "J1", totalLoad: units.of("line_load", 5, "kN/m"), liveLoad: units.of("line_load", 0, "plf") } as const;

it("keeps uniform and panel loads separate and takes off no fictitious solid steel", async () => {
  const { elements } = await run(ctx => {
    structural.steelJoist(ctx, { ...joist, id: "j", endOffset: units.mm(5000) });
    structural.steelJoist(ctx, { ...envelope, from: at(0, 2000), to: at(12000, 2000), id: "g", role: "girder", mark: "G1", totalLoad: units.of("force", 40, "kN"), liveLoad: units.of("force", 15, "kN") });
    building.beam(ctx, { ...envelope, id: "solid", from: at(0, 4000), to: at(12000, 4000) });
  });
  expect(elements.j).toMatchObject({ kind: "beam", classId: "struct.steel_joist", depthMm: 600, widthMm: 200, values: { mark: "J1", "struct.joist_total": 5000, "struct.joist_live": 0 } });
  expect(elements.g).toMatchObject({ classId: "struct.joist_girder", values: { mark: "G1", "struct.panel_total": 40000, "struct.panel_live": 15000 } });
  // Neither the joist nor its girder can absorb tributary loads or act as a solid support.
  expect(frameOf({ elements }).beams.map(beam => beam.id)).toEqual(["solid"]);
  const measures = (id: string) => measureElement(elements, elements[id]!)?.values;
  expect(measures("j")).toEqual({ "qto.length": 13, "qto.count": 1 });
  expect(measures("g")).toEqual({ "qto.length": 12, "qto.count": 1 });
  expect(measures("solid")?.["qto.volume"]).toBeCloseTo(1.44);
});

it("refuses ambiguous envelopes, mismatched load kinds and impossible live loads", async () => {
  await expect(run(ctx => structural.steelJoist(ctx, { ...joist, mark: " " }))).rejects.toThrow(/mark/);
  await expect(run(ctx => structural.steelJoist(ctx, { ...joist, depth: units.mm(0) }))).rejects.toThrow(/positive lengths/);
  await expect(run(ctx => structural.steelJoist(ctx, { ...joist, role: "girder" }))).rejects.toThrow(/panel point/);
  await expect(run(ctx => structural.steelJoist(ctx, { ...joist, liveLoad: units.of("line_load", 6, "kN/m") }))).rejects.toThrow(/between zero/);
});
