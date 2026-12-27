/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { openQuestionsOf } from "../src/risk-report";
import type { Finding } from "@permitzip/bim-lint";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, checks, defineScript, documents, evaluateClashes, evaluateRiskReport, routes, runScript, sliceModel, units, type RiskReport, type ScriptDefinition } from "../src";

const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

const READS = { levels: true, kinds: ["room", "space", "question", "run_segment", "run_fitting", "mep_system"] };

/**
 * Two levels. On L1, room 101 (20 x 20 ft) holds a duct crossing and the
 * question on the supply duct; room 102 (20 x 20 ft) holds a question pinned
 * to a point. A second crossing on L1 is in no room, and one on L2 too (L2
 * has no rooms). One question is answered and does not count.
 */
async function seed(): Promise<{ model: ModelState; supply: string }> {
  const empty: ModelState = { modelId: "risk", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let supply = "";
  const script = defineScript({
    kind: "route",
    reads: READS,
    parameters: {},
    run(ctx) {
      const ft = units.ft;
      const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
      // A question's pin is plain millimetres.
      const pin = (x: number, y: number) => ({ x: x * 304.8, y: y * 304.8 });
      const l1 = building.level(ctx, { id: "L1", name: "L1", elevation: ft(0) });
      const l2 = building.level(ctx, { id: "L2", name: "L2", elevation: ft(15) });
      building.room(ctx, { id: "room-101", level: l1, number: "101", name: "Mech", outline: [at(0, 0), at(20, 0), at(20, 20), at(0, 20)] });
      building.room(ctx, { id: "room-102", level: l1, number: "102", name: "Office", outline: [at(20, 0), at(40, 0), at(40, 20), at(20, 20)] });
      const size = routes.rect(units.in(20), units.in(12));
      const cross = (level: string, tag: string, cx: number, cy: number) => {
        const a = routes.along(ctx, { level, domain: "duct", size, system: { id: `supply-${tag}`, kind: "supply_air" }, height: ft(9), points: [at(cx - 8, cy), at(cx + 8, cy)] });
        routes.along(ctx, { level, domain: "duct", size, system: { id: `return-${tag}`, kind: "return_air" }, height: ft(9), points: [at(cx, cy - 8), at(cx, cy + 8)] });
        return a;
      };
      supply = cross(l1, "a", 10, 10).segment(1);
      cross(l1, "b", 10, 32);
      cross(l2, "c", 30, 10);
      documents.addQuestion(ctx, { id: "q-duct", text: "Can the supply duct drop 6 in. here?", askOf: "Mechanical", elementIds: [supply] });
      documents.addQuestion(ctx, { id: "q-wall", text: "Is this partition full height?", askOf: "Architect", point: { levelId: l1, position: pin(30, 10) } });
      documents.addQuestion(ctx, { id: "q-done", text: "Ceiling height in 101?", askOf: "Architect", point: { levelId: l1, position: pin(5, 5) } });
      ctx.edit({ type: "answer_question", questionId: "q-done", answer: "9 ft." });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The risk fixture did not build.");
  return { model: built, supply };
}

async function report(model: ModelState, spec: Parameters<typeof checks.riskReport>[1]): Promise<RiskReport> {
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run(ctx) { ctx.report("Risk", checks.riskReport(ctx, spec)); } });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected a report.");
  return output.report?.find((r) => r.label === "Risk")?.value as RiskReport;
}

let model: ModelState;
let supply: string;
beforeAll(async () => { ({ model, supply } = await seed()); });

const HARD = { types: ["hard"] } as const;

it("puts each clash and open question once in its room, else its level, with counts and density side by side", async () => {
  const r = await report(model, { clashes: HARD });
  expect(evaluateClashes(model, { types: ["hard"] })).toHaveLength(3);
  expect(r).toMatchObject({ bucket: "room", units: "imperial", areaUnit: "sf", densityPer: "1,000 sf", sources: ["clashes", "questions:open"], totals: { clashes: 3, "questions:open": 2 }, omittedBuckets: 0, outside: 0, repeated: 0 });
  expect(r.unlocated.total).toBe(0);
  const by = Object.fromEntries(r.buckets.map((b) => [b.key, b]));
  expect(r.buckets.map((b) => b.key)).toEqual(["room:room-101", "level:L1", "room:room-102", "level:L2"]);
  expect(by["room:room-101"]).toMatchObject({ levelId: "L1", roomNumber: "101", roomName: "Mech", area: 400, total: 2, counts: { clashes: 1, "questions:open": 1 }, categories: { "clash-hard": 1, question: 1 }, density: { clashes: 2.5, "questions:open": 2.5, total: 5 } });
  expect(by["room:room-101"]?.elementIds).toContain(supply);
  expect(by["room:room-102"]).toMatchObject({ area: 400, total: 1, counts: { clashes: 0, "questions:open": 1 }, density: { total: 2.5 }, findingIds: ["q-wall"] });
  // On the level but in no room: no floor area to divide by, so no density.
  expect(by["level:L1"]).toMatchObject({ total: 1, area: null, density: null, counts: { clashes: 1 } });
  expect(by["level:L2"]).toMatchObject({ levelName: "L2", total: 1, area: null, density: null });
  expect(r.locatedBy).toEqual({ point: 4, element: 1, level: 0 });
});

it("buckets by level with the rooms drawn on it as the area, and gives metric densities per 100 m²", async () => {
  const r = await report(model, { clashes: HARD, bucket: "level", units: "metric" });
  expect(r).toMatchObject({ bucket: "level", units: "metric", areaUnit: "m²", densityPer: "100 m²" });
  expect(r.buckets).toMatchObject([
    // 800 sf = 74.32 m²: 4 findings per 74.32 m² is 5.38 per 100 m².
    { key: "level:L1", total: 4, area: 74.32, counts: { clashes: 2, "questions:open": 2 }, density: { total: 5.38 } },
    { key: "level:L2", total: 1, area: null, density: null },
  ]);
});

it("keeps only the levels or rooms asked for and counts the rest as outside", async () => {
  const onL1 = await report(model, { clashes: HARD, levels: ["l1"] });
  expect(onL1.buckets.map((b) => b.key)).toEqual(["room:room-101", "level:L1", "room:room-102"]);
  expect(onL1.outside).toBe(1);
  const inRooms = await report(model, { clashes: HARD, rooms: ["room-102"], sources: ["questions:open"] });
  expect(inRooms).toMatchObject({ sources: ["questions:open"], totals: { "questions:open": 1 }, outside: 1 });
  expect(inRooms.buckets.map((b) => b.key)).toEqual(["room:room-102"]);
});

it("uses the selected footprint for level density, including rooms without findings", async () => {
  const spec = { bucket: "level", units: "imperial", sources: ["questions:open"] } as const;
  const single = await report(model, { ...spec, rooms: ["room-102", "room-102"] });
  expect(single.buckets).toMatchObject([{ key: "level:L1", total: 1, area: 400, density: { total: 2.5 } }]);
  expect(single.outside).toBe(1);
  const pin = openQuestionsOf(model).filter((q) => q.id === "q-wall");
  const both = evaluateRiskReport(model, [], pin, { bucket: "level", units: "imperial", rooms: ["room-101", "room-102"] });
  expect(both.buckets).toMatchObject([{ key: "level:L1", total: 1, area: 800, density: { total: 1.25 } }]);
});

it("refuses a source, bucket or option it does not know, in words", async () => {
  await expect(report(model, { sources: ["clashs" as never] })).rejects.toThrow(/"clashs" is not a source.*did you mean "clashes"/);
  await expect(report(model, { sources: null as never })).rejects.toThrow(/sources is a list/);
  await expect(report(model, { maxBuckets: 1.5 })).rejects.toThrow(/whole number/);
  await expect(report(model, { bucket: "grid" as never })).rejects.toThrow(/bucket is "room" or "level"/);
  await expect(report(model, { rooms: "east" as never })).rejects.toThrow(/rooms must be a list/);
  await expect(report(model, { levels: [null as never] })).rejects.toThrow(/levels must be a list/);
  await expect(report(model, { clashes: { maxFindings: 1 } as never })).rejects.toThrow(/maxFindings/);
  await expect(report(model, { zone: "A" } as never)).rejects.toThrow(/zone/);
});

const finding = (id: string, over: Partial<Finding> = {}): Finding => ({
  id, rule: "clash-hard", severity: "error", elementIds: [], at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0 }, message: "m", ...over,
});

it("puts a finding with no point, element or level in the unlocated bucket, and counts a repeated finding once", () => {
  const r = evaluateRiskReport(model, [
    { source: "clashes", findings: [finding("a"), finding("b", { at: { level: "L2", x_ft: 0, y_ft: 0, z_ft: 0 } })] },
    { source: "ruleset:documents", findings: [finding("a"), finding("nc", { rule: "clash-hard", subject: "not-checked" })] },
  ], null);
  expect(r.unlocated).toEqual({ total: 1, counts: { clashes: 1, "ruleset:documents": 0 }, findingIds: ["a"] });
  expect(r.buckets).toMatchObject([{ key: "level:L2", total: 1 }]);
  expect(r.locatedBy).toEqual({ point: 0, element: 0, level: 1 });
  expect(r.repeated).toBe(1);
});

it("uses a clash at the origin, keeps spatial anchors and counts the plan union once", async () => {
  const empty: ModelState = { ...model, elements: {}, connections: [] };
  const script = defineScript({
    kind: "route", reads: READS, parameters: {},
    run(ctx) {
      const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
      const square = (x: number) => [at(x, -10), at(x + 20, -10), at(x + 20, 10), at(x, 10)];
      const level = building.level(ctx, { id: "L", name: "Lobby", elevation: units.ft(0) });
      building.room(ctx, { id: "west", number: "1", name: "West", level, outline: square(-10) });
      building.room(ctx, { id: "east", number: "2", name: "East", level, outline: square(10) });
      building.space(ctx, { id: "zone1", number: "3", name: "Zone 1", level, outline: square(-10) });
      building.space(ctx, { id: "zone2", number: "4", name: "Zone 2", level, outline: square(20) });
      for (const id of ["L", "east", "zone1"]) documents.addQuestion(ctx, {
        id: "q-" + id, text: "Check " + id, askOf: "Architect", elementIds: [id],
      });
      const duct = { level, domain: "duct" as const, size: routes.rect(units.in(20), units.in(12)), height: units.ft(9) };
      routes.along(ctx, { ...duct, system: { id: "s", kind: "supply_air" }, points: [at(-4, 0), at(40, 0)] });
      routes.along(ctx, { ...duct, system: { id: "r", kind: "return_air" }, points: [at(0, -4), at(0, 40)] });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(m) { built = m; } });
  if (!checked.ok || !built) throw new Error("The spatial risk fixture did not build.");
  const result = await report(built, { clashes: HARD, levels: ["Lobby"] });
  expect(result.outside).toBe(0);
  expect(result.locatedBy).toEqual({ point: 1, element: 3, level: 0 });
  expect(result.buckets).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "room:west", total: 1, counts: { clashes: 1, "questions:open": 0 } }),
    expect.objectContaining({ key: "room:east", area: 400, findingIds: ["q-east"] }),
    expect.objectContaining({ key: "room:zone1", area: 400, findingIds: ["q-zone1"] }),
    expect.objectContaining({ key: "level:L", area: null, findingIds: ["q-L"] }),
  ]));
  const level = await report(built, { clashes: HARD, bucket: "level" });
  expect(level.buckets).toMatchObject([{ key: "level:L", area: 1000, total: 4, density: { total: 4 } }]);
  const absent = finding("missing", { at: { level: "Lobby", x_ft: 0, y_ft: 0, z_ft: 0 }, elementIds: ["east"] });
  expect(evaluateRiskReport(built, [{ source: "ruleset:documents", findings: [absent] }], null).buckets[0]?.roomId).toBe("east");
});
