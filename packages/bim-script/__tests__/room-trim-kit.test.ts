// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/room-trim";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "trim-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition, model = empty): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:room-trim-kit" }));
}

it("measures trim at the inside perimeter, deducting only openings crossing each height", async () => {
  const out = await run(example);
  // 5.8 by 3.8 m, with a 900 mm door, a raised window and a metre-wide full opening.
  expect(out.report?.[0]?.value).toMatchObject([{
    baseboard: { gross: 19200, openings: 1900, net: 17300 },
    crown: { gross: 19200, openings: 1000, net: 18200 },
  }]);
});

it("does not silently drop room or crown options or rely on a partial read", async () => {
  const reading = (spec: unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }) => defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { ctx.report("trim", cost.roomTrim(ctx, spec as Parameters<typeof cost.roomTrim>[1])); },
  });
  const base = { baseboardHeight: units.mm(100) };
  await expect(run(reading({ ...base, roomIds: ["101"] }))).rejects.toThrow(/roomIds/);
  await expect(run(reading({ ...base, spaceIds: "101" }))).rejects.toThrow(/list of space ids/);
  await expect(run(reading({ crown: { top: units.m(2), depth: units.mm(90) } }))).rejects.toThrow(/depth/);
  const drawn = await run(example);
  if (drawn.kind !== "edits") throw new Error("The room was not created");
  let model = empty;
  for (const command of drawn.batches.flatMap((b) => b.commands)) {
    const made = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!made.ok) throw new Error(made.error.message);
    model = made.model;
  }
  await expect(run(reading(base, { kinds: ["space"] }), model)).rejects.toThrow(/all: true/);
});
