// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, routes, runScript, sliceModel, structural, units, type SliceModelOptions } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

const { mm } = units;
const source = { modelId: "arch", label: "Shell", elements: [
  { globalId: "C1", name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [-9000, -300, 0, -8600, 100, 3600] },
] } as const;

async function checkRoutes(links: SliceModelOptions) {
  const m = twoLevels();
  m.ok({
    type: "route_run", idPrefix: "duct", levelId: "L1", domain: "duct",
    system: { id: "supply", name: "SA", kind: "supply_air" }, size: { shape: "rect", width: 100, height: 100 },
    elevationMm: 2100, points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }],
  });
  const clearance = mm(100);
  const script = defineScript({
    kind: "route", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      const conduit = routes.suggestConduit(ctx, {
        level: "L1", size: routes.conduit(units.in(1), "emt"), system: { id: "pw", kind: "power", name: "Power" },
        height: mm(2700), start: { at: { x: mm(0), y: mm(0) } }, end: { at: { x: mm(6000), y: mm(0) } },
        region: { min: { x: mm(-500), y: mm(-2000) }, max: { x: mm(6500), y: mm(2000) } }, clearance,
      });
      const single = structural.suggestServiceRoutes(ctx, { run: "duct-s1", clearance });
      const network = structural.suggestNetworkRoutes(ctx, { of: "duct-s1", clearance });
      ctx.report("Routes", {
        status: conduit.status, count: conduit.suggestions.length, rejected: conduit.rejected[0]?.reasons,
        conduit: conduit.notChecked, single: single.notChecked, network: network.limits,
      });
    },
  });
  const slice = sliceModel(m.head, script.manifest.reads, [], SERVER_FEATURES, {}, links);
  const result = await runScript(script, { slice, values: {}, scriptHash: "linked-coverage" });
  expect(result).toMatchObject({ kind: "edits", batches: [] });
  return result.report?.[0]?.value;
}

it.each([
  ["a truncated placement", { linkedSources: [{ ...source, partlyRead: true }] }, /incomplete/i],
  ["an incomplete inventory", { linkedIncomplete: true }, /incomplete/i],
  ["a missing file", { linkedUnread: ["Missing shell"] }, /Missing shell/],
] as const)("keeps %s visible across conduit, single run and network searches", async (_, links, reason) => {
  const warning = expect.arrayContaining([expect.stringMatching(reason)]);
  expect(await checkRoutes(links)).toMatchObject({
    status: "unknown", count: 0, rejected: warning, conduit: warning, single: warning, network: warning,
  });
});

it("still finds the clear conduit when the remote column is the whole link", async () => {
  expect(await checkRoutes({ linkedSources: [source] })).toMatchObject({ status: "found", count: 1 });
});
