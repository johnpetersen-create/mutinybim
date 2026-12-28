/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { serverProtocol } from "@permitzip/bim-sync";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { runScript, sliceModel } from "../src";
import example from "../examples/civil-ponding";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("reports both covering bases for C-110 D and counts the water once", async () => {
  const model = showcase();
  const report = async (m: typeof model) => {
    const slice = sliceModel(m, example.manifest.reads, [], serverProtocol().features);
    const out = await runScript(example, { slice, values: {}, scriptHash: "sha256:c110" });
    if (out.kind !== "edits") throw new Error("Expected a read-only ponding report");
    expect(out.steps).toBe(0);
    return out.report?.find(row => row.label === "Two covering basins on C-110")?.value;
  };
  // The bowl has 120 equal triangular sectors and a 900 mm depth.
  const volumeMm3 = expect.closeTo(60 * 10_000 ** 2 * Math.sin(Math.PI / 60) * 900 / 3, 0);
  expect(await report(model)).toMatchObject({
    surfaceId: "gs-c110-shared", status: "ok",
    pockets: [{ classification: "intended-basin", volumeMm3, basinId: "c110-basin-a", coveringBasinIds: ["c110-basin-a", "c110-basin-b"] }],
  });
  // Removing the first match changes attribution, but does not remove the pocket.
  const elements = { ...model.elements };
  delete elements["c110-basin-a"];
  expect(await report({ ...model, elements })).toMatchObject({
    pockets: [{ classification: "intended-basin", volumeMm3, basinId: "c110-basin-b", coveringBasinIds: ["c110-basin-b"] }],
  });
});
