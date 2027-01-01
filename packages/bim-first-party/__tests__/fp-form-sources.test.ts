/** @jest-environment node */
import { evaluateFormSchedule, formScheduleSupport, traceFormCell, type FormScheduleDef, type ModelState } from "@permitzip/bim-kernel";
import { FP_BALANCED, FP_LOSSES } from "../src/fp-balanced";
import { fpTeeCommand } from "../src/fp-tee";
import { readTree } from "../src/fp-schedule";
import { applyCommand as apply, fixture, run } from "./fp-fixture";
import { wetMain } from "./fp-route-fixture";

function definition(form: FormScheduleDef) {
  if (!form.template) throw Error("Missing native template");
  return { kind: form.kind, template: form.template, elementId: "s" };
}

function study(level = 0) {
  const base = fixture(level);
  const valve = apply(base, { type: "place_run_accessory", accessoryId: "v", segmentId: "fp-s1", atMm: 1000, family: "pipe.valve.study_gate", params: { valve_state: "open" } });
  const rated = apply(valve, { type: "set_fitting_coefficient", fittingId: "v", role: "body", c: 2, by: "Synthetic V1", at: "2026-01-01T00:00:00Z" });
  return apply(rated, fpTeeCommand(rated, "tee-b-f1", 0.35, 1.25, "Synthetic T1"));
}
const metric = (m: ModelState) => apply(m, { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });

function source(m: ModelState, form: FormScheduleDef, ids: readonly string[], field: string) {
  const out = traceFormCell(m, definition(form), { ids, field });
  if ("refused" in out) throw Error(out.refused);
  return out.source;
}

test.each([FP_BALANCED, FP_LOSSES])("every $kind cell traces to the value it prints, in either unit system", form => {
  const us = study();
  for (const m of [us, metric(us)]) {
    const { grid, problem } = evaluateFormSchedule(m, definition(form));
    expect(problem).toBeNull();
    expect(grid.rows.length).toBeGreaterThan(1);
    const { receipt } = run(m) as { receipt: { snapshotDigest: string } };
    grid.rows.forEach((row, i) => formScheduleSupport.templateColumnKeys(definition(form)).forEach((field, j) => {
      const found = source(m, form, grid.rowIds[i]!, field!);
      expect(found.printed).toBe(row[j]);
      expect(found.basis).not.toBe("");
      expect(found.snapshot).toMatch(/^sha512:/);
      expect(found.snapshot).toHaveLength(receipt.snapshotDigest.length);
      for (const r of found.records) expect(m.elements[r.id]).toBeDefined();
    }));
  }
});

test("an outlet's value keeps the solver's number and unit, and the way from the entry", () => {
  const us = study(), si = metric(us);
  const { audit, rows } = readTree(us, "s");
  const head = audit.outlets.find(h => h.id === "QA-2")!;
  const ids = [head.id, rows[head.section]!.runId];
  for (const m of [us, si]) {
    expect(source(m, FP_BALANCED, ids, "flow")).toMatchObject({ value: head.flowGpm, unit: "gpm" });
    expect(source(m, FP_BALANCED, ids, "pressure")).toMatchObject({ value: head.outletPsi, unit: "psi" });
  }
  expect(source(si, FP_BALANCED, ids, "flow").printed).not.toBe(source(us, FP_BALANCED, ids, "flow").printed);
  const at = source(us, FP_BALANCED, ids, "loss");
  const chain: string[] = [];
  for (let i = head.section; i >= 0; i = audit.sections[i]!.parent) chain.unshift(audit.sections[i]!.runId);
  expect(chain.length).toBeGreaterThan(1);
  expect(at.paths).toEqual([{ to: head.id, steps: chain.map(id => expect.objectContaining({ id })) }]);
  expect(at.records.map(r => r.id)).toEqual(expect.arrayContaining(["s", "QA-2", head.typeId, "v", "tee-b-f1"]));
});

/** H0 at the end of the main governs. H1 and H2 don't. */
const uneven = () => wetMain(0, 9000, [{ at: 3000, side: 2000 }, { at: 6000, side: 2000 }]);
const rowOf = (m: ModelState, head: string) => evaluateFormSchedule(m, definition(FP_BALANCED)).grid.rowIds.find(ids => ids[0] === head)!;
const ids = (from: readonly { id: string }[]) => from.map(r => r.id);
/** The same model with one outlet type asking for another minimum. */
function withMinimum(m: ModelState, typeId: string, psi: number): ModelState {
  const type = m.elements[typeId];
  if (type?.kind !== "part_type" || typeof type.definition.typeValues.fp_min_psi !== "number") throw Error("Missing rated type " + typeId);
  const definition = { ...type.definition, typeValues: { ...type.definition.typeValues, fp_min_psi: psi } };
  return { ...m, elements: { ...m.elements, [typeId]: { ...type, definition } } };
}

test.each(["H0", "H1", "H2"])("the entry pressure in row %s traces to the outlet that sets it, and its path", head => {
  const m = uneven();
  expect(readTree(m, "s").audit.criticalPaths.map(p => p.headId)).toEqual(["H0"]);
  const entry = source(m, FP_BALANCED, rowOf(m, head), "entry");
  expect(ids(entry.records).slice(0, 3)).toEqual(["s", "H0", "H0-type"]);
  expect(ids(entry.records)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^H[12]/)]));
  expect(entry.records[1]!.role).toMatch(/sets the entry pressure/);
  expect(entry.paths.map(p => [p.to, ids(p.steps)])).toEqual([["H0", ["main-s1", "main-s1", "main-s1"]]]);
  expect(entry.basis).toMatch(/H0/);
});

test("only the minimum of a named outlet type moves the entry pressure, until another outlet governs", () => {
  const m = uneven(), row = rowOf(m, "H1");
  const entry = source(m, FP_BALANCED, row, "entry"), was = Number(entry.value);
  for (const h of readTree(m, "s").audit.outlets) {
    const named = ids(entry.records).includes(h.typeId);
    expect(named).toBe(h.id === "H0");
    // Another outlet can ask for more, up to its margin, before it is the one that sets the entry pressure.
    const within = source(withMinimum(m, h.typeId, h.minimumPsi + (named ? 0.3 : h.marginPsi / 2)), FP_BALANCED, row, "entry");
    if (named) expect(within.value).toBeGreaterThan(was + 0.1);
    else expect(within.value).toBeCloseTo(was, 9);
    expect(within.paths.map(p => p.to)).toEqual(["H0"]);
    if (named) continue;
    const past = source(withMinimum(m, h.typeId, h.minimumPsi + h.marginPsi + 0.3), FP_BALANCED, row, "entry");
    expect(past.value).toBeGreaterThan(was + 0.1);
    expect(past.paths.map(p => p.to)).toEqual([h.id]);
    expect(ids(past.records)).toEqual(expect.arrayContaining([h.id, h.typeId]));
    expect(ids(past.records)).not.toContain("H0");
  }
});

test("tied outlets are all named, each with its own path", () => {
  const m = wetMain(0, 6000, [{ at: 3000, side: 3000 }]);
  const entry = source(m, FP_BALANCED, rowOf(m, "H1"), "entry");
  expect(ids(entry.records)).toEqual(expect.arrayContaining(["H0", "H0-type", "H1", "H1-type"]));
  expect(entry.paths.map(p => [p.to, ids(p.steps)])).toEqual([["H0", ["main-s1", "main-s1"]], ["H1", ["main-s1", "arm1-s1"]]]);
  expect(entry.basis).toMatch(/H0 and H1 set it/);
});

test.each(["H0", "H1"])("the total flow in row %s traces to every outlet it adds, and to no one path", head => {
  const m = uneven(), { audit } = readTree(m, "s");
  const total = source(m, FP_BALANCED, rowOf(m, head), "total");
  expect(ids(total.records)).toEqual(expect.arrayContaining(["H0", "H0-type", "H1", "H1-type", "H2", "H2-type"]));
  expect(total.paths).toEqual([]);
  expect(total.basis).toMatch(/all 3 outlet flows/i);
  expect(audit.outlets.reduce((sum, h) => sum + h.flowGpm, 0)).toBeCloseTo(Number(total.value), 6);
});

test("a solved value of another outlet names its own path, and what sets the pressure behind it", () => {
  const m = uneven();
  for (const field of ["flow", "pressure", "margin", "loss"]) {
    const at = source(m, FP_BALANCED, rowOf(m, "H1"), field);
    expect(at.paths.map(p => [p.to, ids(p.steps)])).toEqual([["H1", ["main-s1", "arm1-s1"]]]);
    expect(at.records.find(r => r.id === "H0")?.role).toMatch(/sets the entry pressure/);
    expect(ids(at.records)).toEqual(expect.arrayContaining(["s", "H1", "H1-type", "H0-type"]));
  }
});

test("a stored value names only the records that hold it", () => {
  const m = uneven(), row = rowOf(m, "H1");
  expect(source(m, FP_BALANCED, row, "head")).toMatchObject({ paths: [], records: [{ id: "H1" }] });
  const minimum = source(m, FP_BALANCED, row, "minimum");
  expect([ids(minimum.records), minimum.paths]).toEqual([["H1", "H1-type"], []]);
  const s = study(), factor = source(s, FP_LOSSES, ["v", "fp-s1"], "factor");
  expect([ids(factor.records), factor.paths]).toEqual([["v"], []]);
});

test("a metric cell gives the unrounded number in its own unit, and the solved one", () => {
  const us = study(), si = metric(us);
  const { grid } = evaluateFormSchedule(si, definition(FP_BALANCED));
  const flow = source(si, FP_BALANCED, grid.rowIds[0]!, "flow");
  expect(flow.unit).toBe("gpm");
  expect(flow.shown?.unit).toBe("L/s");
  expect(flow.shown?.value.toFixed(3)).toBe(flow.printed);
  expect(source(si, FP_BALANCED, grid.rowIds[0]!, "entry").shown?.unit).toBe("kPa");
  expect(source(us, FP_BALANCED, grid.rowIds[0]!, "flow").shown).toBeUndefined();
  expect(source(si, FP_LOSSES, ["v", "fp-s1"], "bore").shown?.unit).toBe("mm");
  expect(source(si, FP_LOSSES, ["v", "fp-s1"], "factor").shown).toBeUndefined();
});

test("a fitting's loss names its reference pipe, and its K the coefficient's source", () => {
  const m = study();
  const { audit } = readTree(m, "s");
  const valve = audit.fittings![0]!, tee = audit.teeLosses!.find(t => t.role === "branch")!;
  expect(source(m, FP_LOSSES, ["v", "fp-s1"], "loss")).toMatchObject({ value: valve.psi, unit: "psi" });
  const branch = source(m, FP_LOSSES, [tee.id, tee.runId, tee.markerId], "factor");
  expect(source(m, FP_LOSSES, ["v", "fp-s1"], "loss").paths).toMatchObject([{ to: "fp-s1" }]);
  expect(branch).toMatchObject({ value: 1.25, unit: "1", cite: "Synthetic T1" });
  expect(branch.records.map(r => r.id)).toEqual(expect.arrayContaining([tee.id, tee.markerId, tee.runId]));
});

test.each([FP_BALANCED, FP_LOSSES])("a partial copy of the model traces no $kind cell", form => {
  const m = study();
  const row = evaluateFormSchedule(m, definition(form)).grid.rowIds[0]!;
  const field = form === FP_BALANCED ? "flow" : "loss";
  expect(source(m, form, row, field)).toBeDefined();
  expect(traceFormCell({ ...m, partialRead: true }, definition(form), { ids: row, field }))
    .toEqual({ refused: "INCOMPLETE_SCOPE Complete model and connections required" });
});

test("only the K and By cells carry the coefficient's citation", () => {
  const m = study(), def = definition(FP_LOSSES), { grid } = evaluateFormSchedule(m, def);
  const by = grid.headings.indexOf("By");
  grid.rows.forEach((row, i) => formScheduleSupport.templateColumnKeys(def).forEach(field =>
    expect([field, source(m, FP_LOSSES, grid.rowIds[i]!, field!).cite]).toEqual([field, field === "factor" || field === "by" ? row[by] : undefined])));
  expect(new Set(grid.rows.map(row => row[by]))).toEqual(new Set(["Synthetic V1", "Synthetic T1"]));
});

/** The stored inputs of an uneven tree with a drop, a valve, a stretch of smaller pipe and two tees with entered K. */
const INPUTS = {
  c: 120, main: 9000, side: 4000, drop: 800, teeAt: 3000,
  k0: 5.6, k1: 5.6, k2: 5.6, min0: 7, min1: 7, min2: 7,
  valveK: 2, inK: 0.4, outK: 0.6, main1: 0.35, branch1: 1.25, main2: 0.3, branch2: 1.1,
  valveBy: "V1", inBy: "R1", outBy: "R2", tee1By: "T1", tee2By: "T2",
  mainMm: 25.4, sideMm: 25.4, smallMm: 19.05, lastMm: 25.4, dropMm: 25.4,
};
type Inputs = typeof INPUTS;
const TEE1 = "arm1-f1", TEE2 = "arm2-f1", SMALL = "rs-s1", LAST = "rs-s2";

/** Each input at other values, and the stored record that holds it. Large steps let another outlet take over the entry pressure. */
const CHANGES: readonly [keyof Inputs, string, readonly (number | string)[]][] = [
  ["c", "s", [100]], ["main", "main-s1", [9100]], ["side", LAST, [4100]], ["drop", "arm2-s1", [900]], ["teeAt", TEE1, [3100]],
  ["k0", "H0-type", [5.7, 8]], ["k1", "H1-type", [5.7, 8]], ["k2", "H2-type", [5.7, 8]],
  ["min0", "H0-type", [7.1, 12]], ["min1", "H1-type", [7.01, 12]], ["min2", "H2-type", [7.01, 12]],
  ["valveK", "v", [3]], ["inK", "rs-f1", [0.5]], ["outK", "rs-f2", [0.7]],
  ["main1", "fp-tee-study-" + TEE1, [0.4]], ["branch1", "fp-tee-study-" + TEE1, [1.5]], ["main2", "fp-tee-study-" + TEE2, [0.4]], ["branch2", "fp-tee-study-" + TEE2, [1.5]],
  ["valveBy", "v", ["V9"]], ["inBy", "rs-f1", ["R9"]], ["outBy", "rs-f2", ["R9"]], ["tee1By", "fp-tee-study-" + TEE1, ["T9"]], ["tee2By", "fp-tee-study-" + TEE2, ["T9"]],
  ["mainMm", "main-s1", [31.75]], ["sideMm", "arm1-s1", [12.7]], ["smallMm", SMALL, [12.7]], ["lastMm", LAST, [31.75]], ["dropMm", "arm2-s1", [19.05]],
];

/** A tree drawn from these inputs. A pipe's size is written on it and on the port it meets, as routing would. */
function mixed(change: Partial<Inputs> = {}): ModelState {
  const at = { ...INPUTS, ...change };
  let m = wetMain(0, at.main, [{ at: at.teeAt, side: at.side }, { at: 6000, drop: at.drop }]);
  m = apply(m, { type: "resize_stretch", idPrefix: "rs", segmentIds: ["arm1-s1"], fromMm: 1000, toMm: 3000,
    size: { shape: "pipe", nominalMm: 19.05, material: "black_steel", spec: "sch40" }, transition: { family: "pipe.water.reducer", params: { joint: "threaded" } } });
  m = apply(m, { type: "place_run_accessory", accessoryId: "v", segmentId: "main-s1", atMm: 1000, family: "pipe.valve.study_gate", params: { valve_state: "open" } });
  for (const [fittingId, c, by] of [["v", at.valveK, at.valveBy], ["rs-f1", at.inK, at.inBy], ["rs-f2", at.outK, at.outBy]])
    m = apply(m, { type: "set_fitting_coefficient", fittingId, role: "body", c, by, at: "2026-01-01T00:00:00Z" });
  const elements = { ...m.elements }, system = elements.s;
  if (system?.kind !== "mep_system") throw Error("Missing system");
  elements.s = { ...system, design: { pipe: { ...system.design?.pipe, hazenC: at.c } } };
  for (const [id, nominalMm] of [["main-s1", at.mainMm], ["arm1-s1", at.sideMm], [SMALL, at.smallMm], [LAST, at.lastMm], ["arm2-s1", at.dropMm]] as const) {
    const run = elements[id];
    if (run?.kind !== "run_segment" || run.size.shape !== "pipe") throw Error("Missing pipe " + id);
    const size = { ...run.size, nominalMm };
    elements[id] = { ...run, size };
    for (const f of Object.values(elements)) if (f?.kind === "run_fitting" && f.ports.some(p => p.link?.elementId === id))
      elements[f.id] = { ...f, ports: f.ports.map(p => p.link?.elementId === id ? { ...p, size } : p) };
    const type = elements[run.links.end?.elementId + "-type"];
    if (type?.kind === "part_type") elements[type.id] = { ...type, definition: { ...type.definition, connectors: type.definition.connectors.map(c => ({ ...c, diameter: nominalMm })) } };
  }
  for (const [id, k, min] of [["H0-type", at.k0, at.min0], ["H1-type", at.k1, at.min1], ["H2-type", at.k2, at.min2]] as const) {
    const type = elements[id];
    if (type?.kind !== "part_type") throw Error("Missing type " + id);
    elements[id] = { ...type, definition: { ...type.definition, typeValues: { ...type.definition.typeValues, fp_k_gpm_sqrt_psi: k, fp_min_psi: min } } };
  }
  m = { ...m, elements };
  m = apply(m, fpTeeCommand(m, TEE1, at.main1, at.branch1, at.tee1By));
  return apply(m, fpTeeCommand(m, TEE2, at.main2, at.branch2, at.tee2By));
}

/** Every value of a form as solved, by row and column, and everything its trace names. */
function traced(m: ModelState, form: FormScheduleDef) {
  const def = definition(form), { grid, problem } = evaluateFormSchedule(m, def);
  if (problem) throw Error(problem);
  return new Map(grid.rowIds.flatMap(row => formScheduleSupport.templateColumnKeys(def).map(field => {
    const at = source(m, form, row, field!);
    const named = new Set([...ids(at.records), ...ids(at.solvedWith ?? []), ...at.paths.flatMap(p => ids(p.steps))]);
    return [row[0] + " " + row[1] + " " + field, { field: field!, value: at.value, named }] as const;
  })));
}
const moved = (a: number | string, b: number | string) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) > 1e-8 * Math.max(1, Math.abs(a)) : a !== b;

test.each<[string, FormScheduleDef, readonly string[]]>([
  ["outlet", FP_BALANCED, ["head"]],
  ["fitting-loss", FP_LOSSES, ["id", "kind", "state"]],
])("every stored input that moves a value of the %s schedule is named in its trace", (_name, form, fixed) => {
  const was = traced(mixed(), form), unnamed: string[] = [], movers = new Map<string, Set<string>>();
  for (const [input, record, steps] of CHANGES) for (const step of steps) {
    const now = traced(mixed({ [input]: step }), form);
    expect([...now.keys()]).toEqual([...was.keys()]);
    for (const [cell, { field, value, named }] of was) {
      if (!moved(value, now.get(cell)!.value)) continue;
      movers.set(field, (movers.get(field) ?? new Set()).add(input));
      if (!named.has(record)) unnamed.push(cell + " moves with " + input + " of " + record);
    }
  }
  expect(unnamed).toEqual([]);
  // Every other column was moved by something, so none passes for want of a change.
  const columns = formScheduleSupport.templateColumnKeys(definition(form)).filter(field => !fixed.includes(field!));
  expect([...movers.keys()].sort()).toEqual([...columns].sort());
  // A solved flow rests on every entered number of the tree but the valve's: it stands before the first branch, so it moves the pressures alone.
  const numbers = CHANGES.map(([input]) => input).filter(input => !input.endsWith("By") && input !== "valveK");
  expect([...movers.get("flow")!].sort()).toEqual([...numbers].sort());
});

test("a fitting's flow and loss name every outlet fed through its pipe, apart from the one that sets the entry pressure", () => {
  const m = mixed(), { audit, rows } = readTree(m, "s"), { grid } = evaluateFormSchedule(m, definition(FP_LOSSES));
  const governing = audit.criticalPaths.map(p => p.headId);
  expect(governing).toHaveLength(1);
  const sizes = new Set<number>();
  for (const row of grid.rowIds) for (const field of ["flow", "loss"]) {
    const at = source(m, FP_LOSSES, row, field);
    const section = rows.findIndex(r => r.runId === row[1] && [r.teeLoss, ...(r.fittings ?? [])].some(f => f?.id === row[0]));
    const fed = audit.outlets.filter(h => {
      let i = h.section;
      while (i > section) i = audit.sections[i]!.parent;
      return i === section;
    });
    sizes.add(fed.length);
    if (field === "flow") expect(fed.reduce((sum, h) => sum + h.flowGpm, 0)).toBeCloseTo(Number(at.value), 6);
    expect(ids(at.records.filter(r => /^Outlet fed through this pipe/.test(r.role)))).toEqual(ids(fed));
    expect(ids(at.records)).toEqual(expect.arrayContaining(fed.map(h => h.typeId)));
    expect(ids(at.records.filter(r => /sets the entry pressure/.test(r.role)))).toEqual(governing);
    expect(at.basis).toMatch(fed.length > 1 ? new RegExp("sum of the " + fed.length + " outlet flows fed through it") : /the one outlet fed through/);
    for (const h of fed) expect(at.basis).toContain(h.id);
    // The other outlets move it too, through the losses they share. They aren't called fed or governing.
    const rest = audit.outlets.filter(h => !fed.includes(h) && !governing.includes(h.id));
    expect(at.records.filter(r => ids(rest).includes(r.id))).toEqual([]);
    expect(ids(at.solvedWith ?? [])).toEqual(expect.arrayContaining(ids(rest)));
  }
  expect([...sizes].sort()).toEqual([1, 2, 3]);
});
