/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { runScript, sliceModel } from "../src";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import example from "../examples/electrical-supply-path";

it("runs the public supply path example with complete scope and refuses area-only evidence", async () => {
  const b = new Building();
  b.place("mdp", "switchboard", { panel_name: "MDP" });
  b.place("hp-1", "panel480", { panel_name: "HP-1" });
  b.place("rtu-1", "mech3", { voltage: 460, load_va: 9000 });
  b.ok({ type: "create_service_link", linkId: "feeder", sourceId: "mdp", positions: [1, 3, 5], members: [{ elementId: "hp-1" }] });
  b.ok({ type: "create_service_link", linkId: "branch", sourceId: "hp-1", positions: [1, 3, 5], members: [{ elementId: "rtu-1" }] });
  const slice = sliceModel(b.head, example.manifest.reads, [], SERVER_FEATURES);
  const run = (areaOnly: boolean) => runScript(example, {
    slice: areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: "sha256:supply-path",
  });
  expect(await run(false)).toMatchObject({ kind: "edits", steps: 0, report: [{ label: "Positive modeled path from MDP", value: {
    scope: "complete", rows: [{ loadId: "rtu-1", status: "connected", steps: [{ linkId: "feeder" }, { linkId: "branch" }] },
      { loadId: "hp-1", status: "connected", steps: [{ linkId: "feeder" }] }],
  } }] });
  expect(await run(true)).toMatchObject({ kind: "edits", steps: 0, report: [{ value: { scope: "incomplete", rows: [
    { status: "unassessed", reason: "incomplete_scope" }, { status: "unassessed", reason: "incomplete_scope" },
  ] } }] });
});
