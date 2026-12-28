/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import turningSpaceExample from "../examples/turning-space";

installFirstPartyAddOns();
const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const empty: ModelState = { modelId: "turning-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition, model = empty): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:turning-space-kit" }));
}
const inRoom = (check: (ctx: ScriptContext) => void): ScriptDefinition => defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    building.walls(ctx, { level, points: [at(0, 0), at(4000, 0), at(4000, 3000), at(0, 3000)], closed: true, thickness: mm(200), height: mm(2700) });
    building.spaceInWalls(ctx, { level, inside: at(500, 500), number: "101", name: "Room" });
    check(ctx);
  },
});
const band = { bottom: mm(50), top: mm(2000) };

describe("building.turningSpace", () => {
  it("runs its example: fits empty and furnished, and 2,000 mm is too small", async () => {
    const out = await run(turningSpaceExample);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    expect(out.report?.map((r) => (r.value as { result: string }).result)).toEqual(["fits", "fits", "too_small"]);
  });

  it("takes the room's number and other length units", async () => {
    const out = await run(inRoom((ctx) => { ctx.report("r", building.turningSpace(ctx, { space: "101", diameter: units.ft(5), band })); }));
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    expect(out.report?.[0]?.value).toMatchObject({ result: "fits", requiredMm: 1524, diameterMm: { found: 2800 } });
  });

  it.each([
    ["an unknown room", { space: "999", diameter: mm(1500), band }, /No space/],
    ["no diameter", { space: "101", band }, /diameter must be a length/],
    ["no band", { space: "101", diameter: mm(1500) }, /band.bottom must be a length/],
    ["an unknown option", { space: "101", diameter: mm(1500), band, code: "x" }, /code/],
  ])("refuses %s", async (_, spec, message) => {
    await expect(run(inRoom((ctx) => { building.turningSpace(ctx, spec as never); }))).rejects.toThrow(message);
  });

  it("refuses to answer from part of a model", async () => {
    const made = await run(turningSpaceExample);
    if (made.kind !== "edits") throw new Error(JSON.stringify(made));
    const furnished = withUpgradePolicy(() => true, () => made.batches.reduce<ModelState>((m, cmd) => {
      const r = executeCommand(m, cmd);
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    }, empty));
    const part = defineScript({ kind: "layout", reads: { kinds: ["space"] }, parameters: {}, run(ctx) { building.turningSpace(ctx, { space: "101", diameter: mm(1500), band }); } });
    await expect(run(part, furnished)).rejects.toThrow("reads: { all: true }");
  });
});
