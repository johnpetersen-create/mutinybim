// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, routes, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/run-line-codes";

installFirstPartyAddOns();
const features = serverProtocol().features;
const empty: ModelState = { modelId: "line-codes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function reports(script: typeof example, values: Record<string, boolean | string> = {}): Promise<Record<string, unknown>> {
  const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], features), values, scriptHash: "sha256:line-codes-test" });
  if (out.kind !== "edits") throw new Error("expected edits");
  return Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value]));
}

it("labels one leg of a sanitary system, leaves the other alone, and resets", async () => {
  const others = { "Condensate system": { printed: "CD", own: null, system: "Synthetic condensate" }, "Other sanitary run": { printed: "SAN", own: null, system: "Synthetic sanitary" } };
  expect(await reports(example, { label: "CD", reset: false })).toMatchObject({ ...others, "Labelled leg": { printed: "CD", own: "CD", system: "Synthetic sanitary" } });
  expect(await reports(example, { label: "CD", reset: true })).toMatchObject({ ...others, "Labelled leg": { printed: "SAN", own: null, system: "Synthetic sanitary" } });
});

const leg = (body: (ctx: ScriptContext, id: string) => void) => defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    ctx.edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    const run = routes.along(ctx, { level: "L1", domain: "pipe", size: routes.pipe(units.in(2), "pvc"), system: { id: "san-1", kind: "sanitary", name: "Sanitary" }, height: units.ft(8), points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(20), y: units.ft(0) }, { x: units.ft(20), y: units.ft(20) }] });
    body(ctx, run.segment(1));
  },
}) as unknown as typeof example;

it("labels a connected run from one of its pieces", async () => {
  expect(await reports(leg((ctx, id) => ctx.report("n", routes.setLineCode(ctx, { run: id, lineCode: "CD" }).length)))).toEqual({ n: 2 });
});

it.each([
  ["no runs", (ctx: ScriptContext) => { routes.setLineCode(ctx, { lineCode: "CD" }); }, /one of `segments`, `handle` or `run`/],
  ["a long code", (ctx: ScriptContext, id: string) => { routes.setLineCode(ctx, { segments: [id], lineCode: "CONDENSATE DRAIN" }); }, /too long/],
])("refuses %s", async (_n, body, why) => {
  await expect(reports(leg(body))).rejects.toThrow(why);
});

it("a route handle never labels another route with the same id prefix", async () => {
  const out = await reports(leg((ctx) => {
    const line = (id: string, y: number) => routes.along(ctx, { id, level: "L1", domain: "pipe", size: routes.pipe(units.in(2), "pvc"), system: { id: "san-1", kind: "sanitary", name: "Sanitary" }, height: units.ft(8), points: [{ x: units.ft(0), y: units.ft(y) }, { x: units.ft(20), y: units.ft(y) }] });
    const first = line("drain", 30);
    const other = line("drain-east", 40);
    ctx.report("affected", routes.setLineCode(ctx, { handle: first, lineCode: "CD" }));
    ctx.report("other", routes.lineCode(ctx, other.segment(1)).printed);
  }));
  expect(out).toEqual({ affected: ["drain-s1"], other: "SAN" });
});
