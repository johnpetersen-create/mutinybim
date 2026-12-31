/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, routes, resolveValues, runScript, sliceModel, units, type ScriptContext } from "../src";
import example from "../examples/reconnect-branch";

installFirstPartyAddOns();
const features = Object.values(PROTOCOL_FEATURES);
const base = (): ModelState => ({ modelId: "branch-379", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const runCmds = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
  const r = executeCommand(m, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}, model));
const run = (m: ModelState, body: (ctx: ScriptContext) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }) => {
  const script = defineScript({ kind: "route", reads, parameters: {}, run: body });
  return runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features }, values: {}, scriptHash: "branch-379" });
};
const FT = 304.8;
const pipe = { type: "route_run" as const, levelId: "L1", domain: "pipe" as const, system: { id: "san", kind: "sanitary" as const } };
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });
const site = () => runCmds(base(), [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_sheet", sheetId: "s1", number: "P-1", name: "Plan" },
  ...[0, -4].map((y): Command => ({ ...pipe, idPrefix: `st${y === 0 ? 1 : 2}`, size: pvc(4), elevationMm: 0, points: [{ x: 0, y: y * FT }, { x: 0, y: y * FT, elevationMm: 20 * FT }] })),
  { ...pipe, idPrefix: "br", size: pvc(2), elevationMm: 10 * FT, points: [{ x: 0, y: 0 }, { x: 0, y: 8 * FT }], from: { kind: "run_branch", segmentId: "st1-s1" } },
]);

it("moves a branch to another stack in one edit, keeping its pieces", async () => {
  const m = site();
  let result: ReturnType<typeof routes.reconnectBranch> | undefined;
  const out = await run(m, (ctx) => { result = routes.reconnectBranch(ctx, { branch: "br-s1", into: "st2-s1", height: units.ft(13) }); });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  expect(out.batches).toHaveLength(1);
  const after = runCmds(m, out.batches);
  expect(result).toMatchObject({ removedIds: ["br-f1"], movedIds: ["br-s1"], opens: [] });
  expect((after.elements["br-s1"] as RunSegment).links.start?.elementId).toBe(result?.takeoffId);
  expect((after.elements["br-s1"] as RunSegment).start.z / FT).toBeCloseTo(13, 2);
  expect(validateModel(after)).toEqual([]);
});

it("says why it can't, and sends nothing", async () => {
  const m = site();
  await expect(run(m, (ctx) => { routes.reconnectBranch(ctx, { branch: "br-s1", into: "st1-s1", height: units.ft(30) }); })).rejects.toThrow("routes.reconnectBranch: Moving the");
  await expect(run(m, (ctx) => { routes.reconnectBranch(ctx, { branch: "br-s1", into: "st2-s1", hieght: units.ft(3) } as never); })).rejects.toThrow("hieght");
  await expect(run(m, (ctx) => { routes.reconnectBranch(ctx, { branch: "br-s1", into: "st2-s1" }); }, { kinds: ["run_segment"] })).rejects.toThrow("reads: { all: true }");
});

it.each([["other", 1], ["same", 0]])("runs the example onto the %s stack", async (stack, drawn) => {
  const out = await runScript(example, { slice: { ...sliceModel(base(), example.manifest.reads), features }, values: resolveValues(example.manifest, { height: units.ft(9), stack }), scriptHash: "branch-379-example" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  expect(validateModel(runCmds(base(), out.batches))).toEqual([]);
  expect((out.report?.find((r) => r.label === "New") as { value: unknown[] }).value).toHaveLength(drawn);
});
