// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, routes, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/drainage-angles";

installFirstPartyAddOns();
const features = serverProtocol().features;
const { ft } = units;
const empty: ModelState = { modelId: "drainage-angles", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: typeof example): Promise<{ model: ModelState; reports: Record<string, unknown> }> {
  const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:drainage-angles-test" });
  if (out.kind !== "edits") throw new Error("expected edits");
  let model = empty;
  for (const batch of out.batches) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, batch));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  return { model, reports: Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value])) };
}

it("routes the fewest-bend branches with real wyes and bends", async () => {
  const { model, reports } = await run(example);
  expect(validateModel(model)).toEqual([]);
  const families = (prefix: string) => Object.values(model.elements).flatMap((e) => (e.kind === "run_fitting" && e.id.startsWith(prefix) ? [e.family] : []));
  expect(families("example-angle-wye")).toEqual(["dwv.wye"]);
  expect(families("example-angle-bend").sort()).toEqual(expect.arrayContaining(["dwv.sixteenth_bend"]));
  expect(families("example-angle-bend")).toHaveLength(2);
  expect(families("example-angle-turn")).toEqual(["dwv.sixth_bend"]);
  expect(reports["Straight in"]).toEqual([{ angleDeg: 90, bends: 0 }, { angleDeg: 45, bends: 0 }]);
  expect(reports["No route"]).toEqual([expect.stringMatching(/takes a 40° turn.*22½°, 45°, 60° or 90°/), expect.stringMatching(/takes a 85° turn/)]);
});

const drain = (body: (ctx: ScriptContext, trunk: string) => void) => defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    ctx.edit({ type: "create_level", levelId: "L", name: "L", elevationMm: 0 });
    const main = routes.along(ctx, { level: "L", domain: "pipe", system: { id: "s", kind: "sanitary", name: "S" }, id: "t", size: routes.pipe(units.in(4), "pvc"), height: ft(8),
      slope: { rise: units.in(0.25), per: ft(1) }, flow: "with_points", points: [{ x: ft(0), y: ft(0) }, { x: ft(40), y: ft(0) }] });
    body(ctx, main.segment(1));
  },
}) as typeof example;

it("gives the same takeoffs, bend locations and refusals after full turns in either direction", async () => {
  await run(drain((ctx, trunk) => {
    const from = { x: ft(24), y: ft(8) };
    const at = (headingDeg: number) => routes.branchOptions(ctx, { trunk, from, headingDeg, size: routes.pipe(units.in(2), "pvc"), leg: ft(3) });
    expect(at(-67.5).options.map((o) => o.turnDeg)).toEqual([22.5, 22.5]);
    expect(at(-5).refused).toHaveLength(2);
    for (const heading of [-67.5, -45, -5]) {
      expect(at(heading + 3 * 360)).toEqual(at(heading));
      expect(at(heading - 3 * 360)).toEqual(at(heading));
    }
  }));
});

it("says why there is no route: too close, past the end, on the trunk's line", async () => {
  const { reports } = await run(drain((ctx, trunk) => {
    const at = (x: number, y: number) => routes.branchOptions(ctx, { trunk, from: { x: ft(x), y: ft(y) }, size: routes.pipe(units.in(2), "pvc") });
    ctx.report("close", at(10, 0.5).refused.map((r) => r.reason));
    ctx.report("past", at(38, 6).refused.map((r) => [r.angleDeg, r.reason]));
    ctx.report("line", at(50, 0).refused.map((r) => r.reason));
  }));
  expect(reports.close).toEqual([expect.stringContaining("too close"), expect.stringContaining("too close")]);
  expect(reports.past).toEqual([[45, "It would meet the trunk's line past its downstream end"]]);
  expect(reports.line).toEqual([expect.stringContaining("on the trunk's line"), expect.stringContaining("on the trunk's line")]);
});

it("refuses a misspelled option and duct", async () => {
  await expect(run(drain((ctx, trunk) => { routes.branchOptions(ctx, { trunk, from: { x: ft(1), y: ft(9) }, size: routes.pipe(units.in(2), "pvc"), heading: 0 } as never); }))).rejects.toThrow(/heading/);
  await expect(run(drain((ctx, trunk) => { routes.branchOptions(ctx, { trunk, from: { x: ft(1), y: ft(9) }, size: routes.round(units.in(6)) }); }))).rejects.toThrow(/routes\.pipe/);
});
