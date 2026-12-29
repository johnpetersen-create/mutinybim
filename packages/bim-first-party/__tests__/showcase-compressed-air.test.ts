// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { PLUMBING_PACK_READS } from "@permitzip/bim-pack-plumbing";
import { measure, measureIn } from "@permitzip/bim-units";
import type { CompressedAirLoopReport, CompressedAirLoopSpec } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";
import { AIR_SHEET, AIR_SYSTEM, airRing, airRingSheet } from "../src/seed/showcase-compressed-air";

const read = PLUMBING_PACK_READS.find(r => r.id === "plumbing.compressed_air_loop");
installFirstPartyAddOns();
let model: ModelState = { modelId: "air-loop", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
function apply(command: Command) {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw new Error(r.error.message);
  model = r.model;
}
apply({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
airRing().forEach(apply);
airRingSheet(model).forEach(apply);
const pa = (n: number) => measure("pressure", n, "Pa");
const mm = (n: number) => measure("length", n, "mm");
const pipe = (piece: string, localK: number[]) => ({ segment: "p146-" + piece, bore: mm(25), roughness: mm(0.002), localK });
const load = (name: string, scfm: number) => ({ segment: "p146-" + name + "-s1", end: "end" as const,
  standardFlow: measure("flow_air", scfm, "cfm"), minimumGauge: pa(701000) });
const spec: CompressedAirLoopSpec = {
  system: AIR_SYSTEM, source: { segment: "p146-feed-s1", end: "end", pressure: pa(700000), reference: "gauge" },
  atmosphericPressure: pa(101325), temperature: measure("temperature", 25, "degC"),
  standardPressure: pa(101325), standardTemperature: measure("temperature", 20, "degC"),
  loads: [load("west", 20), load("east", 35)],
  pipes: [pipe("ring-s1", [0.4, 0.4]), pipe("ring-s2", [1.2]), pipe("ring-s3", [0.4, 0.2, 0.4]), pipe("ring-s4", [1.2]),
    pipe("feed-s1", [1]), pipe("west-s1", [1]), pipe("east-s1", [1])],
};
const review = (input = spec, m: ModelState = model) => read?.run(m, input) as CompressedAirLoopReport;

test("a real routed ring splits at hosted stations and handles gauge or absolute source pressure", () => {
  const r = review();
  expect(r).toMatchObject({ sourceAbsolute: pa(801325) });
  expect(r.totalStandardFlow.value).toBeCloseTo(55 * 0.3048 ** 3 / 60, 10);
  expect(r.massFlow.value).toBeCloseTo(101325 / (287.05 * 293.15) * 55 * 0.3048 ** 3 / 60, 10);
  expect(review({ ...spec, source: { ...spec.source, reference: "absolute", pressure: pa(801325) } })).toEqual(r);
  expect(r.spans).toHaveLength(10);
  expect(r.spans.filter(s => s.segment === "p146-ring-s3").map(s => s.length.value)).toEqual([2.5, 5, 2.5]);
  const feed = r.spans.find(s => s.segment === "p146-feed-s1");
  expect(feed && measureIn(feed.standardFlow, "cfm")).toBeCloseTo(-55, 9);
  expect(r.outlets.every(o => (o.margin?.value ?? 0) < 0)).toBe(true);
  expect(r.maximumDrop.value).toBeGreaterThan(0);
  const smaller = review({ ...spec, pipes: spec.pipes.map(p => ({ ...p, bore: mm(20) })) });
  expect(smaller.maximumDrop.value).toBeGreaterThan(r.maximumDrop.value);
  expect(sceneToSvg(buildSheetSceneFor(model, AIR_SHEET, { projectName: "Showcase" }))).toContain("SCFM");
  expect(sheetProof(model, AIR_SHEET).findings).toEqual([]);
});

test("an explicitly idle lateral retains its tee pressure with no flow or friction loss", () => {
  const r = review({ ...spec, loads: [load("west", 20), load("east", 0)] });
  expect(r).not.toHaveProperty("refused");
  expect(measureIn(r.totalStandardFlow, "cfm")).toBeCloseTo(20, 10);
  const idle = r.spans.find(s => s.segment === "p146-east-s1");
  expect(idle).toMatchObject({ standardFlow: { value: 0 }, peakVelocity: { value: 0 }, drop: pa(0), reynolds: 0 });
  const tee = r.spans.find(s => s.segment === "p146-ring-s3" && s.index === 0)?.endAbsolute;
  expect(tee?.value).toBeLessThan(r.sourceAbsolute.value);
  expect(idle?.startAbsolute).toEqual(tee);
  expect(r.outlets[1]?.absolute).toEqual(tee);
  expect(r.outlets[1]?.margin?.value).toBeCloseTo((tee?.value ?? 0) - 101325 - 701000, 7);
});

test("with all outlets idle the ring stays at source pressure", () => {
  const r = review({ ...spec, loads: [load("west", 0), load("east", 0)] });
  expect(r).toMatchObject({ totalStandardFlow: { value: 0 }, maximumDrop: pa(0), minimumGauge: pa(700000) });
  for (const s of r.spans) {
    expect(s.startAbsolute).toEqual(r.sourceAbsolute);
    expect(s.endAbsolute).toEqual(r.sourceAbsolute);
    expect(s.standardFlow.value).toBe(0);
    expect(s.friction).toBe(0);
  }
});

test("refuses missing demands, stale K counts, partial network reads, mixed units, duplicates and overloading", () => {
  expect(review({ ...spec, loads: [load("west", 0)] })).toMatchObject({ refused: expect.stringContaining("p146-east-s1") });
  for (const change of [
    { loads: [load("west", 1e-10), load("east", 0)] }, { loads: [load("west", -1), load("east", 20)] },
    { loads: [load("west", 20)] }, { loads: [load("west", 20), load("east", 20000)] },
    { pipes: spec.pipes.slice(1) }, { pipes: [...spec.pipes, pipe("west-s1", [1])] },
    { pipes: [pipe("ring-s1", [0.4]), ...spec.pipes.slice(1)] },
    { pipes: [pipe("ring-s1", [0.4, -0.4]), ...spec.pipes.slice(1)] },
    { standardPressure: mm(20) }, { temperature: measure("temperature", 190, "K") }, { system: "missing" },
  ]) expect(review({ ...spec, ...change })).toHaveProperty("refused");
  expect(read?.run(model, spec, { complete: false, holdsAll: k => k !== "run_fitting" })).toHaveProperty("refused");
});
