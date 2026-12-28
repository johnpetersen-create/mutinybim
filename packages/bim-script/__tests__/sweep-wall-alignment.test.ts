/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures } from "@permitzip/bim-kernel";
import { SWEEP_WALL_RULE, asSweep, sweepWallBindingOf } from "@permitzip/bim-pack-architecture";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, evaluateClashes, listCheckRules, sliceAsModel, sliceModel, runScript, units } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const fresh = () => new Log({ modelId: "trim-check", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const { mm } = units;

async function fixture() {
  const log = fresh();
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: mm(0), id: "L1" });
      const wall = building.wall(ctx, { level, from: { x: mm(0), y: mm(0) }, to: { x: mm(4000), y: mm(0) }, thickness: mm(200), height: mm(3000), id: "W" });
      building.sweepAlongWall(ctx, wall, { side: "right", extend: mm(100), section: building.trimProfile("band"), id: "top" });
      building.sweepAlongWall(ctx, wall, { side: "left", height: mm(900), section: building.trimProfile("sill"), id: "sill" });
      building.sweep(ctx, { level, points: [{ x: mm(0), y: mm(1000) }, { x: mm(4000), y: mm(1000) }], section: building.trimProfile("band"), id: "free" });
      ctx.report("Initial check", checks.clashes(ctx, { onlyRules: [SWEEP_WALL_RULE] }));
    },
  });
  const output = await runScript(script, { slice: sliceModel(log.head, script.manifest.reads, [], features), values: {}, scriptHash: "trim-fixture" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  for (const batch of output.batches) log.ok(batch);
  return log;
}
const wallId = (log: Log) => Object.values(log.head.elements).find(el => el.kind === "wall")!.id;
const findings = (log: Log) => evaluateClashes(log.head, { onlyRules: [SWEEP_WALL_RULE] });
const ids = (log: Log) => findings(log).map(f => f.elementIds[0]).sort();

test("wall-bound sweeps keep their placement instructions; free sweeps are ignored", async () => {
  const m = await fixture();
  expect(sweepWallBindingOf(m.head.elements.top!)).toEqual({ wallId: wallId(m), side: "right", heightMm: null, extendMm: 100 });
  expect(sweepWallBindingOf(m.head.elements.free!)).toBeNull();
  expect(ids(m)).toEqual([]);
  m.ok({ type: "move_elements", ids: [wallId(m)], delta: { x: 0, y: 500 } });
  expect(ids(m)).toEqual(["sill", "top"]);
  expect(findings(m)[0]?.message).toContain(`wall ${wallId(m)}`);
  m.ok({ type: "move_elements", ids: [wallId(m)], delta: { x: 0, y: -500 } });
  expect(ids(m)).toEqual([]);
});

test("top follows height, fixed-height trim does not; wall thickness changes both faces", async () => {
  const m = await fixture();
  const wall = m.head.elements[wallId(m)]!;
  if (wall.kind !== "wall") throw new Error("No wall");
  m.ok({ type: "set_element_placement", elementId: wallId(m), placement: wall.placement, heightMm: 3300 });
  expect(ids(m)).toEqual(["top"]);
  m.ok({ type: "set_element_thickness", elementIds: [wallId(m)], thicknessMm: 300 });
  expect(ids(m)).toEqual(["sill", "top"]);
});

test("deleted or replaced walls are reported; malformed references are unmeasured", async () => {
  const m = await fixture();
  m.ok({ type: "delete_elements", ids: [wallId(m)], policy: "disconnect" });
  expect(ids(m)).toEqual(["sill", "top"]);
  m.ok({ type: "set_element_values", elementIds: ["top"], values: { "architecture.sweep_wall_binding": "broken" } });
  expect(ids(m)).toEqual(["sill"]);
});

test("an opening does not change the wall face path", async () => {
  const m = await fixture();
  m.ok({ type: "create_hosted", elementId: "D1", kind: "opening", openingType: "door", hostId: wallId(m), s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  expect(ids(m)).toEqual([]);
});

test("partial reads cannot turn a missing wall into a stale finding", async () => {
  const m = await fixture();
  const partial = sliceModel(m.head, { levels: true, kinds: ["architecture.sweep"] });
  expect(() => evaluateClashes(sliceAsModel(partial), { onlyRules: [SWEEP_WALL_RULE] }, [], partial)).toThrow(/include wall/);
  const complete = sliceModel(m.head, { levels: true, kinds: ["architecture.sweep", "wall"] });
  expect(evaluateClashes(sliceAsModel(complete), { onlyRules: [SWEEP_WALL_RULE] }, [], complete)).toEqual([]);
  for (const ruleset of ["default", "coordination", "issue"] as const) {
    expect(evaluateClashes(m.head, { ruleset }).filter(f => f.rule === SWEEP_WALL_RULE)).toEqual([]);
  }
  expect(listCheckRules(m.head, { ids: [SWEEP_WALL_RULE] })).toMatchObject([{ id: SWEEP_WALL_RULE, enabled: false, inRuleset: false, rulesets: [] }]);
});

test("the same endpoints in reverse put the unchanged trim on the wrong face", async () => {
  const { head } = await fixture();
  const top = head.elements.top;
  const sweep = top && asSweep(top);
  if (!top || !sweep) throw new Error("No top trim");
  const reversed = Object.assign({}, top, { start: sweep.end, end: sweep.start, points: [sweep.end, sweep.start] });
  const model = { ...head, elements: { ...head.elements, top: reversed } };
  expect(evaluateClashes(model, { onlyRules: [SWEEP_WALL_RULE] }).map((f) => f.elementIds[0])).toEqual(["top"]);
});
