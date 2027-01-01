/** @jest-environment node */
import designRiskChanges from "../examples/design-risk-changes";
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
async function seed(extraRooms = 0, officeDepth = 20): Promise<{ model: ModelState; supply: string }> {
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
      building.room(ctx, { id: "room-102", level: l1, number: "102", name: "Office", outline: [at(20, 0), at(40, 0), at(40, officeDepth), at(20, officeDepth)] });
      for (let i = 0; i < extraRooms; i++) {
        const x = 100 + i * 25;
        building.room(ctx, { id: "busy-" + i, level: l2, number: String(210 + i), name: "Waiting",
          outline: [at(x, 0), at(x + 20, 0), at(x + 20, 20), at(x, 20)] });
        documents.addQuestion(ctx, { id: "busy-q-" + i, text: "Finish?", askOf: "Architect",
          point: { levelId: l2, position: pin(x + 5, 5) } });
      }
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
      if (!extraRooms) documents.addQuestion(ctx, { id: "q-wall", text: "Is this partition full height?", askOf: "Architect", point: { levelId: l1, position: pin(30, officeDepth / 2) } });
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

it("ranks the full population before limiting the density report", async () => {
  const { model: smallOffice } = await seed(0, 5);
  const options = { clashes: HARD, maxBuckets: 1 };
  const counts = await report(smallOffice, options);
  expect(counts.buckets[0]).toMatchObject({ key: "room:room-101", total: 2 });
  const dense = await report(smallOffice, { ...options, orderBy: "density" });
  expect(dense.buckets).toHaveLength(1);
  expect(dense.buckets[0]).toMatchObject({ key: "room:room-102", total: 1, density: { total: 10 } });
  expect(dense.totals).toEqual(counts.totals);
  expect(dense.omittedBuckets).toBe(counts.omittedBuckets);
});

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

describe("where recent changes landed (#2282, join with the version change of #2274)", () => {
  const onLevel = (levelId: string) => Object.values(model.elements).filter((el) => el.kind === "run_segment" && "levelId" in el && el.levelId === levelId).map((el) => el.id).sort();

  it("counts each changed element once in the room it stands in, else its level, beside the findings", async () => {
    const l2 = onLevel("L2");
    expect(l2.length).toBeGreaterThan(0);
    const r = await report(model, { clashes: HARD, changes: { label: "Issue 1 to Issue 2", elementIds: [supply, supply, "room-102", ...l2, "gone-1"] } });
    const by = Object.fromEntries(r.buckets.map((b) => [b.key, b]));
    expect(by["room:room-101"]).toMatchObject({ total: 2, changed: 1, changedIds: [supply] });
    // The room itself changed: it lands in its own bucket, beside its one question.
    expect(by["room:room-102"]).toMatchObject({ total: 1, changed: 1, changedIds: ["room-102"] });
    expect(by["level:L2"]).toMatchObject({ total: 1, changed: l2.length, changedIds: l2 });
    expect(by["level:L1"]).toMatchObject({ total: 1, changed: 0, changedIds: [] });
    // This script reads some kinds only, so an id it didn't load may be one of another kind: not read, not removed.
    expect(r.changes).toEqual({ label: "Issue 1 to Issue 2", given: 3 + l2.length, located: 2 + l2.length, unlocated: 0, removed: 0, notRead: 1, outside: 0, unlocatedIds: [], removedIds: [], notReadIds: ["gone-1"] });
    // The findings are counted as before.
    expect(r.totals).toEqual({ clashes: 3, "questions:open": 2 });
  });

  it("says an element is removed only when the read is the whole model, and an element on no level is unlocated", () => {
    const sheet = { id: "sheet-x", kind: "sheet", number: "X-1", name: "X" } as unknown as ModelState["elements"][string];
    const withSheet: ModelState = { ...model, elements: { ...model.elements, "sheet-x": sheet } };
    const r = evaluateRiskReport(withSheet, [], null, { changes: { label: "c", elementIds: [supply, "gone-1", "sheet-x"] } });
    expect(r.changes).toMatchObject({ located: 1, removed: 1, removedIds: ["gone-1"], notRead: 0, unlocated: 1, unlocatedIds: ["sheet-x"] });
    expect(r.buckets).toMatchObject([{ key: "room:room-101", total: 0, changed: 1 }]);
    const partial = evaluateRiskReport(withSheet, [], null, { changes: { label: "c", elementIds: ["gone-1"], completeRead: false } });
    expect(partial.changes).toMatchObject({ removed: 0, notRead: 1, notReadIds: ["gone-1"] });
  });

  it("keeps removed elements out of the current rooms and cannot infer removal outside the loaded area", async () => {
    const current = model.elements[supply];
    if (!current) throw new Error("Missing supply");
    const deleted = { ...current, deleted: true };
    const changes = { label: "Demo", elementIds: [supply] };
    const reduced = { ...model, elements: { ...model.elements, [supply]: deleted } };
    expect(evaluateRiskReport(reduced, [], null, { changes }).changes).toMatchObject({ removed: 1, located: 0 });
    const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      ctx.report("Area", checks.riskReport(ctx, { changes: { label: "Demo", elementIds: ["outside"] } }));
    } });
    const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}, { areaOnly: true });
    const result = await runScript(script, { slice, values: {}, scriptHash: "sample" });
    expect(result).toMatchObject({ kind: "edits", report: [{ value: { changes: { removed: 0, notRead: 1 } } }] });
  });

  it("lists a bucket that took changes but holds no findings, after those that hold findings", async () => {
    const r = await report(model, { sources: ["questions:open"], changes: { label: "Moved ducts", elementIds: onLevel("L2") } });
    expect(r.buckets.map((b) => [b.key, b.total, b.changed])).toEqual([
      ["room:room-101", 1, 0],
      ["room:room-102", 1, 0],
      ["level:L2", 0, onLevel("L2").length],
    ]);
    expect(r.buckets[2]).toMatchObject({ counts: { "questions:open": 0 }, density: null, findingIds: [] });
  });

  it("takes what cost.versionDelta returns: the measured elements behind its lines, and how many changed in all", async () => {
    const line = (ids: readonly string[]) => ({ measure: "length", group: "duct", delta: 1, unit: "ft", label: "+1 ft of duct", contributors: ids.map((elementId) => ({ elementId, before: 0, after: 1, existsBefore: false, existsAfter: true, changedHostedIds: [] })) });
    const delta = { fromVersion: "v1", toVersion: "v2", fromName: "Issue 1", toName: "Issue 2", fromRevision: 3, toRevision: 9, changedCount: 12, lines: [line([supply]), line([supply, "gone-2"])], digest: "sha256:0" };
    const one = await report(model, { clashes: HARD, changes: { ...delta, changedCount: 1 } as never });
    expect(one.changes).toMatchObject({ given: 2, changedCount: 1 });
    await expect(report(model, { changes: { lines: [] } as never })).rejects.toThrow(/full result of cost.versionDelta/);
    await expect(report(model, { changes: { ...delta, lines: [null] } as never })).rejects.toThrow(/full result of cost.versionDelta/);
    const r = await report(model, { clashes: HARD, changes: delta as never });
    expect(r.changes).toMatchObject({ label: "Issue 1 to Issue 2", given: 2, changedCount: 12, located: 1, notRead: 1, notReadIds: ["gone-2"] });
    expect(r.buckets.find((b) => b.key === "room:room-101")).toMatchObject({ changed: 1 });
  });

  it("keeps only the levels asked for, counting the other changes as outside", async () => {
    const r = await report(model, { clashes: HARD, levels: ["L1"], changes: { label: "c", elementIds: [supply, ...onLevel("L2")] } });
    expect(r.changes).toMatchObject({ located: 1, outside: onLevel("L2").length });
    expect(r.buckets.some((b) => b.key === "level:L2")).toBe(false);
  });

  it("leaves the report as it was without changes, and refuses changes it can't read, in words", async () => {
    const r = await report(model, { clashes: HARD });
    expect(r.changes).toBeUndefined();
    expect(r.buckets.every((b) => b.changed === undefined && b.changedIds === undefined)).toBe(true);
    await expect(report(model, { changes: ["a"] as never })).rejects.toThrow(/changes is what cost.versionDelta returns, or \{ label, elementIds \}/);
    await expect(report(model, { changes: { label: "", elementIds: [] } })).rejects.toThrow(/changes.label says what changed/);
    await expect(report(model, { changes: { label: "c", elementIds: [7] as never } })).rejects.toThrow(/changes.elementIds must be a list/);
    await expect(report(model, { changes: { label: "c", elementIds: [], changedCount: -1 } })).rejects.toThrow(/changedCount is a whole number/);
    await expect(report(model, { changes: { label: "c", elementIds: [], ids: [] } as never })).rejects.toThrow(/ids/);
    await expect(report(model, { changes: { lines: "x" } as never })).rejects.toThrow(/changes.lines must be the lines/);
  });
});

it.each([0, 20])("draws the changed room without adding sample findings, even with %i busier rooms upstairs", async (count) => {
  const { model } = await seed(count);
  const slice = sliceModel(model, designRiskChanges.manifest.reads, [], SERVER_FEATURES);
  const output = await runScript(designRiskChanges, {
    slice: { ...slice, versionDelta: {
      modelId: model.modelId,
      from: { versionId: "i1", revision: 2, name: "Issue 1" },
      to: { versionId: "i2", revision: 3, name: "Issue 2" },
      changedCount: 1, elements: { modified: 1, added: 0, removed: 0, byKind: [{ kind: "room", modified: 1, added: 0, removed: 0 }] },
      lines: [{ measure: "area", group: "room", delta: 10, unit: "sf", label: "Room area",
        contributors: [{ elementId: "room-102", before: 390, after: 400, existsBefore: true, existsAfter: true, changedHostedIds: [] }] }],
      digest: "sha256:case",
    } },
    values: {}, scriptHash: "sample",
  });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  if (count) {
    const summary = output.report?.find(r => r.label === "Findings and changes by room")?.value;
    expect(summary).toMatchObject({ buckets: Array.from({ length: 20 }, () => ({ changed: 0 })) });
  }
  expect(output.report?.find(r => r.label === "Rooms boxed as changed")?.value).toEqual(["102"]);
  expect(output.report?.find(r => r.label === "Changes plan")?.value).toMatchObject({ level: "L1", rooms: ["room-102"] });
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, output, { features: SERVER_FEATURES, pictures: false, onAfterEdits(next) { after = next; } });
  if (!checked.ok || !after) throw new Error(JSON.stringify(checked));
  const created = Object.values(after.elements).filter(e => !model.elements[e.id]);
  expect(created.some(e => e.kind === "view" && e.props?.level === "L1")).toBe(true);
  expect(created.filter(e => e.kind === "drawing_item")).toHaveLength(4);
  expect(created.filter(e => ["question", "run_segment", "room", "level"].includes(e.kind))).toEqual([]);
});

it("draws the self-contained comparison when no versions were supplied", async () => {
  const output = await execute({ modelId: "sample-only", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, designRiskChanges);
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  expect(output.report?.find(r => r.label === "Rooms boxed as changed")?.value).toEqual(["C-1", "C-3"]);
});
