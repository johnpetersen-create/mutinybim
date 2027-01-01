/** @jest-environment node */
import { asElementId, asRevision, builtinFormTemplate, canonicalJson, contentDigestOfSync, elementsOfKind, evaluateFormSchedule, readModelSnapshot, utf8Bytes, type ModelState } from "@permitzip/bim-kernel";
import { PACK_READ_POINT, PackSet, WHOLE_MODEL_READ_SCOPE as whole } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS } from "../src/index";
import type { compareWetCases } from "../src/fp-cases";
import { readTree } from "../src/fp-schedule";
import { fpSupplyCommand } from "../src/fp-supply";
import { fpTeeCommand } from "../src/fp-tee";
import { applyCommand as apply, fixture, pin, run } from "./fp-fixture";

function supplied(residualGpm = 100): ModelState {
  const m = fixture(0);
  const tee = apply(m, fpTeeCommand(m, "tee-b-f1", 0.35, 1.25, "Synthetic T1"));
  return apply(tee, fpSupplyCommand(tee, "s", { staticPsi: 80, residualPsi: 40, residualGpm, source: "Synthetic A" }));
}

/** The same edit a person saves: the type's version and the revision move with it. */
const saved = (m: ModelState, minimumPsi: number, typeId = "QA-2-type") =>
  apply(m, { type: "set_parameters", id: typeId.slice(0, -5), scope: "type", values: { fp_min_psi: minimumPsi } });

/** Both sprinklers on one type, the second turned to face its pipe. */
function sharedType(m: ModelState): ModelState {
  const head = m.elements["QA-2"], type = m.elements["QA-1-type"];
  if (head?.kind !== "part" || !type) throw Error("Missing fixture head");
  const { ["QA-2-type"]: _unused, ...elements } = m.elements;
  return { ...m, elements: { ...elements, "QA-2": { ...head, typeId: type.id, rotationDeg: 90 } } } as ModelState;
}

/** A main with equal 3 m ways to A and B, and a shorter way to C ahead of them. Each has its own type. */
function equalBranches(minimums: { A: number; B: number; C?: number }): ModelState {
  let m = fixture(0);
  const edit = (command: unknown) => { m = apply(m, command); };
  const pipe = { type: "route_run", levelId: "deck", domain: "pipe", elevationMm: 9000, system: { id: "even", kind: "fire_protection_wet", name: "Even" },
    size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" } };
  edit({ ...pipe, idPrefix: "a", points: [{ x: 0, y: 20000 }, { x: 8000, y: 20000 }] });
  for (const [idPrefix, x, length] of [["b", 5000, 3000], ["c", 2000, 1000]] as const)
    if (idPrefix === "b" || minimums.C !== undefined)
      edit({ ...pipe, idPrefix, points: [{ x, y: 20000 }, { x, y: 20000 + length }], from: { kind: "run_branch", segmentId: "a-s1" } });
  edit({ type: "set_system_design", systemId: "even", design: { pipe: { hazenC: 120, frictionMethod: "hazen_williams" } } });
  for (const [id, minimumPsi] of Object.entries(minimums)) {
    const run = m.elements[id.toLowerCase() + "-s1"], model = m.elements[id === "A" ? "QA-1-type" : "QA-2-type"];
    if (run?.kind !== "run_segment" || model?.kind !== "part_type") throw Error("Missing way to " + id);
    const { x, y, z } = run.end, { definition } = model;
    edit({ type: "place_part", partId: id, typeId: id + "-type", levelId: "deck", mark: id, position: { x, y }, offsetMm: z,
      partType: { ...definition, typeName: id, typeValues: { ...definition.typeValues, fp_min_psi: minimumPsi } } });
    edit({ type: "connect_runs", a: { elementId: run.id, port: "end" }, b: { elementId: id, port: "inlet" } });
  }
  for (const tee of elementsOfKind(m.elements, "run_fitting").filter(f => f.systemId === "even")) edit(fpTeeCommand(m, tee.id, 0.5, 0.5, "Synthetic T1"));
  return apply(m, fpSupplyCommand(m, "even", { staticPsi: 80, residualPsi: 40, residualGpm: 100, source: "Synthetic A" }));
}

type Result = ReturnType<typeof compareWetCases>;
const pack = PackSet.create(FIRST_PARTY_ADDONS).rowsByPack(PACK_READ_POINT).flatMap(p => p.rows).find(r => r.id === "fire_protection.compare_cases")!;
const compare = (m: ModelState, cases: unknown, more: object = {}, scope: Parameters<typeof pack.run>[2] = whole) =>
  pack.run(m, { systemId: "s", cases, ...more }, scope);
const raise = (minimumPsi: number, label = "Raised", typeId = "QA-2-type") => ({ label, minimums: [{ typeId, minimumPsi }] });

function rowsOf(m: ModelState, cases: unknown, more: object = {}) {
  const result = compare(m, cases, more) as Result | { refused: string };
  if ("refused" in result) throw Error(result.refused);
  return result.rows;
}

/** How many times `act` writes out a whole model, which is what a digest costs. */
function wholeModelsWritten(act: () => void): number {
  const write = jest.spyOn(JSON, "stringify");
  act();
  const count = write.mock.calls.filter(([value]) => value !== null && typeof value === "object" && "elements" in value && "settings" in value).length;
  write.mockRestore();
  return count;
}

function solved(row: ReturnType<typeof rowsOf>[number] | undefined) {
  if (!row || !("report" in row)) throw Error(row ? row.refused : "Missing row");
  return row;
}

test("a changed minimum matches two direct reads, and the slope is one sprinkler's", () => {
  const before = supplied(), after = saved(before, 15);
  const untouched = canonicalJson(before);
  let rows: ReturnType<typeof rowsOf> = [];
  expect(wholeModelsWritten(() => { rows = rowsOf(before, [raise(15), raise(15, "Near", "QA-1-type")]); })).toBe(3);
  expect(rows.map(r => r.label)).toEqual(["As modeled", "Raised", "Near"]);
  const a = run(before) as ReturnType<typeof solved>["report"], b = readTree(after, "s");
  const first = solved(rows[0]), second = solved(rows[1]);
  expect(first).toEqual({ label: "As modeled", report: a, delta: null, sensitivity: null, withheld: null });
  expect(second.report).toMatchObject({ entryPsi: b.entryPsi, totalGpm: b.totalGpm, rows: b.rows, revision: before.revision });
  expect(second.delta).toEqual({
    entryPsi: b.entryPsi - a.entryPsi, totalGpm: b.totalGpm - a.totalGpm,
    availablePsi: b.audit.supplyCurve!.availablePsi! - a.audit.supplyCurve!.availablePsi!,
    marginPsi: b.audit.supplyCurve!.marginPsi! - a.audit.supplyCurve!.marginPsi!, governingChanged: false,
  });
  expect(second.delta!.entryPsi).toBeGreaterThan(0);
  expect(solved(rows[2]).delta).toMatchObject({ governingChanged: true });
  expect(second.sensitivity).toMatchObject({ headId: "QA-2", typeId: "QA-2-type", fromPsi: 7, toPsi: 15 });
  expect(second.sensitivity!.marginPsiPerPsi! * 8).toBeCloseTo(second.delta!.marginPsi!, 10);
  expect(new Set(rows.map(r => solved(r).report.receipt.snapshotDigest)).size).toBe(3);
  expect(canonicalJson(before)).toBe(untouched);
});

test("a request that isn't plain, or a model that isn't whole, refuses before any case is solved", () => {
  const model = supplied();
  let touched = 0;
  const touch = <T,>(value: T) => { touched++; return value; };
  const good = raise(9);
  const hole = [good, raise(10, "Later")];
  Reflect.deleteProperty(hole, 0);
  const getter = [good];
  Object.defineProperty(getter, 1, { enumerable: true, configurable: true, get: () => touch(raise(10, "Later")) });
  const lists: unknown[] = [
    hole, getter, Object.assign([good], { note: "stray" }), [], {}, null, [good, null], [good, [good]],
    [good, { get label() { return touch("Later"); }, minimums: good.minimums }],
    [{ ...good, hazenC: 150 }], [raise(0)], [{ label: "None", minimums: [] }], Array.from({ length: 13 }, (_, i) => raise(9, "Case " + i)),
  ];
  expect(wholeModelsWritten(() => {
    for (const cases of lists) expect(compare(model, cases)).toEqual({ refused: expect.any(String) });
    expect(compare(model, [good], { snapshotDigest: "md5:abc" })).toEqual({ refused: expect.any(String) });
    expect(compare({ ...model, partialRead: true }, [good])).toEqual({ refused: expect.stringContaining("INCOMPLETE_SCOPE") });
    expect(compare(model, [good], {}, { complete: false, holdsAll: () => true })).toEqual({ refused: expect.stringContaining("INCOMPLETE_SCOPE") });
  })).toBe(0);
  expect(touched).toBe(0);
});

test("the digest of an earlier answer refuses a model that has changed since", () => {
  const model = supplied();
  const first = compare(model, [raise(15)]) as Result;
  const { snapshotDigest } = first;
  expect(snapshotDigest).toBe(pin(model).snapshotDigest);
  expect(compare(readModelSnapshot(canonicalJson(model), "again"), [raise(15)], { snapshotDigest })).toEqual(first);
  const sha384 = contentDigestOfSync(utf8Bytes(canonicalJson(model)), "sha384");
  expect(solved(rowsOf(model, [raise(15)], { snapshotDigest: sha384 })[0]).report.receipt.snapshotDigest).toBe(sha384);
  // Same revision, another minimum.
  expect(compare({ ...saved(model, 9), revision: model.revision }, [raise(15)], { snapshotDigest })).toEqual({ refused: expect.stringContaining("STALE_SNAPSHOT") });
});

test("a case that can't be built refuses its own row and leaves the others", () => {
  const model = supplied();
  const rows = rowsOf(model, [
    raise(9, "Pipe", "fp-s1"), raise(15), raise(9, "None", "absent"),
    { label: "Twice", minimums: [...raise(9).minimums, ...raise(10).minimums] },
    raise(15, " raised "), raise(15, "as MODELED"), raise(15, "Two\nlines"),
  ]);
  expect(rows.map(r => [r.label, "refused" in r ? r.refused.split(" ")[0] : null])).toEqual([
    ["As modeled", null], ["Pipe", "OUTLET_TYPE"], ["Raised", null], ["None", "OUTLET_TYPE"], ["Twice", "OUTLET_TYPE"],
    ["raised", "DUPLICATE_CASE"], ["as MODELED", "DUPLICATE_CASE"], ["Case 7", "INVALID_LABEL"],
  ]);
  for (const row of rows) if ("refused" in row) expect(Object.keys(row).sort()).toEqual(["label", "refused"]);
  expect([rows[0], rows[2]]).toEqual(rowsOf(model, [raise(15)]));
});

test("a shared type or a second change prints its totals without a slope", () => {
  const shared = sharedType(supplied()), base = supplied();
  // Another sprinkler of the type that this system doesn't feed still moves with it.
  const spare = { ...base, elements: { ...base.elements, spare: { ...base.elements["QA-2"], id: "spare", links: {} } } } as unknown as ModelState;
  for (const [model, tried, why] of [
    [shared, raise(9, "Shared", "QA-1-type"), "SHARED_TYPE"],
    [spare, raise(15), "SHARED_TYPE"],
    [base, { label: "Both", minimums: [...raise(15).minimums, ...raise(9, "", "QA-1-type").minimums] }, "SEVERAL_CHANGES"],
    [base, raise(7), "NO_MINIMUM_CHANGED"],
  ] as const) {
    const row = solved(rowsOf(model, [tried])[1]);
    expect(row).toMatchObject({ sensitivity: null, withheld: why });
    expect(row.delta).not.toBeNull();
  }
  expect(solved(rowsOf(shared, [raise(9, "Shared", "QA-1-type")])[1]).report.audit.outlets.map(h => h.minimumPsi)).toEqual([9, 9]);
});

test("a refused reference is not replaced by the next case", () => {
  const rows = rowsOf(saved(supplied(), 1e300), [raise(7, "Same"), raise(15)]);
  expect(rows[0]).toHaveProperty("refused");
  for (const row of rows.slice(1)) expect(solved(row)).toMatchObject({ delta: null, sensitivity: null, withheld: "BASELINE_REFUSED" });
});

test("demand past the tested flow leaves the margin unknown in the row, the change and the slope", () => {
  const demand = readTree(supplied(), "s").totalGpm;
  const row = solved(rowsOf(supplied(demand + 1), [raise(20)])[1]);
  expect(row.report.audit.supplyCurve).toMatchObject({ status: "above_range", marginPsi: null });
  expect(row.delta).toMatchObject({ availablePsi: null, marginPsi: null, entryPsi: expect.any(Number) });
  expect(row.sensitivity).toMatchObject({ marginPsiPerPsi: null, entryPsiPerPsi: expect.any(Number) });
});

test("the solver's last digits are no change, and a step of a ten-millionth of a psi still is one", () => {
  // QA-2 governs, so one more psi at QA-1 moves nothing.
  const slack = solved(rowsOf(saved(supplied(), 12), [raise(8, "Slack", "QA-1-type")])[1]);
  expect(slack.delta).toEqual({ entryPsi: 0, totalGpm: 0, availablePsi: 0, marginPsi: 0, governingChanged: false });
  expect(slack.sensitivity).toMatchObject({ headId: "QA-1", entryPsiPerPsi: 0, gpmPerPsi: 0, marginPsiPerPsi: 0 });

  const model = supplied(), [, small, psi, lost] = rowsOf(model, [raise(7 + 1e-7, "Small"), raise(7.001, "Larger"), raise(7 + 1e-12, "Lost")]).map(solved);
  expect(small!.delta!.entryPsi).toBeGreaterThan(1.5e-7);
  expect(small!.delta!.totalGpm).toBeGreaterThan(0);
  for (const slope of ["entryPsiPerPsi", "gpmPerPsi", "marginPsiPerPsi"] as const)
    expect(small!.sensitivity![slope]! / psi!.sensitivity![slope]!).toBeCloseTo(1, 3);
  // A governing sprinkler can't have a slope of zero. This step is just too small to measure.
  expect(lost).toMatchObject({ delta: { entryPsi: 0, totalGpm: 0 }, sensitivity: null, withheld: "OUT_OF_RANGE" });
});

const still = { delta: { entryPsi: 0, totalGpm: 0, availablePsi: 0, marginPsi: 0 }, withheld: null,
  sensitivity: { entryPsiPerPsi: 0, gpmPerPsi: 0, marginPsiPerPsi: 0 } };
const changed = { withheld: null, sensitivity: { entryPsiPerPsi: expect.any(Number) } };

/** Try one minimum on the equal-branch tree and name what governs after it. */
function tried(m: ModelState, id: "A" | "B" | "C", minimumPsi: number) {
  const row = solved(rowsOf(m, [raise(minimumPsi, "Tried", id + "-type")], { systemId: "even" })[1]);
  return { row, governs: row.report.audit.criticalPaths.map(p => p.headId).sort().join() };
}

test("a sprinkler that only comes level with the governing one changes nothing", () => {
  // Equal ways: one more psi at A brings it to B's 8.
  const level = tried(equalBranches({ A: 7, B: 8 }), "A", 8);
  expect(level).toMatchObject({ governs: "A,B", row: { ...still, delta: { ...still.delta, governingChanged: true } } });

  const pair = equalBranches({ A: 8, B: 8 });
  expect(tried(pair, "A", 7)).toMatchObject({ governs: "B", row: still });
  const above = tried(pair, "A", 9);
  expect(above).toMatchObject({ governs: "A", row: changed });
  expect(above.row.sensitivity!.entryPsiPerPsi).toBeGreaterThan(0.5);
  // It governed before and still does, so a zero here is a step too small to measure.
  expect(tried(pair, "A", 8 + 1e-12)).toMatchObject({ governs: "A,B", row: { sensitivity: null, withheld: "OUT_OF_RANGE" } });
  // B governs alone, so lowering it onto the tie does move the answer.
  expect(tried(equalBranches({ A: 7, B: 8 }), "B", 7)).toMatchObject({ governs: "A,B", row: changed });
});

test("three sprinklers that tie follow the same rule", () => {
  const slack = equalBranches({ A: 8, B: 8, C: 5 });
  const reached = solved(rowsOf(slack, [raise(6, "Near", "C-type")], { systemId: "even" })[0]).report.audit.outlets.find(h => h.id === "C")!.outletPsi;
  expect(reached).toBeGreaterThan(8);
  expect(tried(slack, "C", reached)).toMatchObject({ governs: "A,B,C", row: still });
  expect(tried(equalBranches({ A: 7, B: 8, C: reached }), "A", 8)).toMatchObject({ governs: "A,B,C", row: still });

  const all = equalBranches({ A: 8, B: 8, C: reached });
  for (const [id, psi] of [["A", 8], ["B", 8], ["C", reached]] as const) {
    expect(tried(all, id, psi - 1)).toMatchObject({ governs: "A,B,C".replace(id, "").replace(",,", ",").replace(/^,|,$/g, ""), row: still });
    expect(tried(all, id, psi + 1)).toMatchObject({ governs: id, row: changed });
    expect(tried(all, id, psi + 1e-12)).toMatchObject({ governs: "A,B,C", row: { sensitivity: null, withheld: "OUT_OF_RANGE" } });
  }
});

test("a replaced label is not one that another row has", () => {
  const rows = rowsOf(supplied(), [raise(9, "case 2"), raise(9, "a\nb"), raise(9, "Case 2 (2)"), raise(9, "c\nd"), raise(9, "Case 4")]);
  expect(new Set(rows.map(r => r.label.toUpperCase())).size).toBe(rows.length);
  expect(rows.map(r => "refused" in r ? r.refused.split(" ")[0] : r.label)).toEqual(["As modeled", "case 2", "INVALID_LABEL", "Case 2 (2)", "INVALID_LABEL", "Case 4"]);
});

const kind = "fire_protection.minimum_cases";
const form = (m: ModelState, elementId = "s") => evaluateFormSchedule(m, { kind, elementId, template: builtinFormTemplate(kind) });

test("the live form prints the solved cases and says which rows are one sprinkler's", () => {
  const model = supplied();
  const shown = form(model);
  expect(shown.problem).toBeNull();
  const now = readTree(model, "s"), raised = readTree(saved(model, 8), "s");
  expect(shown.grid.rows).toHaveLength(3);
  expect(shown.grid.rows[0]?.slice(0, 4)).toEqual(["AS MODELED", "2", "-", now.entryPsi.toFixed(3)]);
  expect(shown.grid.rows[2]).toEqual(["QA-2-type", "1", "8.00", raised.entryPsi.toFixed(3), (raised.entryPsi - now.entryPsi).toFixed(3),
    raised.totalGpm.toFixed(3), (raised.totalGpm - now.totalGpm).toFixed(3), raised.audit.supplyCurve!.marginPsi!.toFixed(3),
    raised.audit.criticalPaths.map(p => p.headId).join(", "), "YES"]);
  // QA-2 governs, so one more psi at QA-1 is no change, not the solver's last digit.
  const slack = apply(model, { type: "set_parameters", id: "QA-2", scope: "type", values: { fp_min_psi: 12 } });
  expect(form(slack).grid.rows[1]?.slice(4, 7)).toEqual(["0.000", readTree(slack, "s").totalGpm.toFixed(3), "0.000"]);
  expect(shown.notes.join(" ")).toContain(pin(model).snapshotDigest.slice(0, 23));
  expect(form(sharedType(model)).grid.rows.map(r => r.at(-1))).toEqual(["-", "NO"]);
  expect(form(fixture(0)).grid.rows.map(r => r[7])).toEqual(["Unknown", "Unknown", "Unknown"]);
  expect(form({ ...model, partialRead: true }).problem).toContain("INCOMPLETE_SCOPE");
  const metric = form(apply(model, { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" }));
  expect(metric.grid.headings).toEqual(expect.arrayContaining(["Entry kPa", "Change kPa", "Change L/s", "Supply margin kPa"]));
  expect(form({ ...model, revision: asRevision(model.revision + 1) }).notes.join(" ")).toContain("rev " + (model.revision + 1));
});

test("the form says NO only for a type that is on more than one sprinkler", () => {
  const even = form(equalBranches({ A: 7, B: 8 }), "even");
  expect(even.problem).toBeNull();
  expect(even.grid.rows.map(r => [r[0], r[1], r[4], r[6], r[9]])).toEqual([
    ["AS MODELED", "2", "-", "-", "-"], ["A-type", "1", "0.000", "0.000", "YES"], ["B-type", "1", expect.stringMatching(/^1\./), expect.any(String), "YES"],
  ]);
  expect(even.grid.rows[1]?.[8]).toBe("A, B");
  // One of the type here and one on no pipe at all are still two.
  const base = supplied();
  const spare = { ...base, elements: { ...base.elements, spare: { ...base.elements["QA-2"], id: "spare", links: {} } } } as unknown as ModelState;
  expect(form(spare).grid.rows.map(r => r.slice(0, 2).concat(r.at(-1)!))).toEqual([["AS MODELED", "2", "-"], ["QA-1-type", "1", "YES"], ["QA-2-type", "1", "NO"]]);
});

test("a host cannot replace a sprinkler type ID with a link label in the comparison", () => {
  const m = supplied();
  const head = m.elements["QA-2"], old = m.elements["QA-2-type"];
  if (head?.kind !== "part" || old?.kind !== "part_type") throw Error("Missing sprinkler");
  const id = asElementId("L1|north");
  const { ["QA-2-type"]: _unused, ...elements } = m.elements;
  const renamed = { ...m, elements: { ...elements, [id]: { ...old, id }, "QA-2": { ...head, typeId: id } } } as ModelState;
  expect(readTree(renamed, "s").audit.outlets.map(h => h.typeId)).toContain(id);
  expect(form(renamed).problem).toMatch(/plain text for Type raised/i);
});
