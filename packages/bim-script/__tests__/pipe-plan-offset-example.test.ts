/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { installedFirstPartyPacks } from "@permitzip/bim-pack";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/pipe-plan-offset";
import { runScript, sliceModel } from "../src";

const packs = PackSet.create([...installedFirstPartyPacks()]);
const empty: ModelState = { modelId: "pipe-offset", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function commands(rise: boolean) {
  const result = await runScript(example, {
    slice: sliceModel(empty, example.manifest.reads, [], SERVER_FEATURES), values: { rise }, scriptHash: "pipe-offset-test", packs,
  });
  if (result.kind !== "edits") throw new Error(result.kind);
  return result.batches.flatMap(batch => batch.commands);
}

it("keeps the continuous PEX turn on the level route and fits the short rise with jointed elbows", async () => {
  const level = await commands(false);
  expect(level.find(cmd => cmd.type === "route_run")).toMatchObject({
    fittings: { pipe_elbow_45: { family: "pipe.water.pex_bend_45", params: { r_over_d: 8 } } },
  });
  const raised = await commands(true);
  for (const route of [level, raised]) {
    expect(route.filter(cmd => cmd.type === "add_drawing_item" && cmd.lineStyle?.weight === "wide" && cmd.lineStyle.colour === "#1d4ed8")).toHaveLength(2);
  }
  expect(raised.find(cmd => cmd.type === "route_run")).not.toHaveProperty("fittings");
  expect(raised.find(cmd => cmd.type === "offset_run")).toMatchObject({ atMm: 100, offset: { z: 127 } });
});
