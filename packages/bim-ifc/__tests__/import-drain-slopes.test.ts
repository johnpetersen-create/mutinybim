/**
 * @jest-environment node
 *
 * A drain a file draws at exactly its system's least slope comes in. An import keeps a run's ends to a millionth of a
 * millimetre, finer than the grid a drawn run is stored on, and the slope check allows for rounding only on that grid:
 * so about half of such drains were refused as under their least slope. The import now puts the two end heights of a
 * drain the check would refuse on that grid, when the same check then takes it (`import/drain-slopes.ts`). A drain
 * short of it by more than about 0.002 mm of fall keeps its ends as read, and comes in marked as too flat
 * (`import-flat-drains.test.ts`).
 */
import {
  landImport, planIfcImport, slopeInPerFt, validateModel,
  type BimElement, type ImportSource, type ModelState, type RunFitting, type RunSegment,
} from "@permitzip/bim-kernel";
import * as renewedMarks from "../../bim-kernel/src/import/renewed-marks";
import * as drainSlopes from "../../bim-kernel/src/import/drain-slopes";
import * as flatDrains from "../../bim-kernel/src/import/flat-drains";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { exportIfc, exportIfcOntoBase, IfcBaseRefusal, readIfcSource } from "../src";
import { hostModel, strictDrainSlopeHost, type IfcText } from "./i9-fixtures";
import { all, importInto } from "./record-fixtures";
import { join, material, port, segment, start, type P3, type Piece } from "./revit-mep-fixtures";

/** Outside radii, mm, by nominal size. */
const R = { 1.5: 24.13, 2: 30.1625, 3: 44.45, 4: 57.15, 6: 84.1375, 8: 109.5375 } as const;
type Inch = keyof typeof R;
/** Falls, mm per mm of plan. */
const QUARTER = 1 / 48;
const EIGHTH = 1 / 96;
const SIXTEENTH = 1 / 192;
/** Half a step of the grid a drawn run is stored on, and a little for arithmetic. */
const HALF_STEP = 0.0005 + 1e-9;

const add = (a: P3, b: P3, k = 1): P3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
/** One mm of plan at `deg`, falling `fall`. */
const along = (deg: number, fall: number): P3 => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), -fall];

class Drains {
  readonly t: IfcText = start();
  readonly ids: number[] = [];

  /** A pipe from its high end to its low one; `up`: the file writes it the other way round. */
  pipe(name: string, high: P3, low: P3, inch: Inch = 2, up = false): Piece {
    const p = up ? segment(this.t, "IFCPIPESEGMENT", name, low, high, { r: R[inch] }) : segment(this.t, "IFCPIPESEGMENT", name, high, low, { r: R[inch] });
    this.ids.push(p.id);
    return up ? { id: p.id, ports: [p.ports[1]!, p.ports[0]!] } : p;
  }

  /** A fitting as a box round `at` and its openings, a port at each. */
  fitting(name: string, at: P3, openings: readonly P3[], inch: Inch = 2, kind = "$"): Piece {
    const points = [at, ...openings];
    const lo = [0, 1, 2].map((i) => Math.min(...points.map((p) => p[i]!)) - R[inch]);
    const hi = [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i]!)) + R[inch]);
    const { t } = this;
    const shape = t.body([t.extrude(t.rect(hi[0]! - lo[0]!, hi[1]! - lo[1]!), hi[2]! - lo[2]!, t.axis3([(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, lo[2]!]))]);
    const id = t.product("Level 1", "IFCPIPEFITTING", name, [0, 0, 0], shape, kind);
    this.ids.push(id);
    return { id, ports: openings.map((o, i) => {
      const d = add(o, at, -1);
      const l = Math.hypot(...d);
      return port(t, id, `P${i}`, o, [d[0] / l, d[1] / l, d[2] / l]);
    }) };
  }

  /** One drain, for a file whose only use is its system. */
  withOne(): this {
    this.pipe("Drain 0", [0, 0, 1_000], [1_000, 0, 900]);
    return this;
  }

  text(classification = "Sanitary"): string {
    this.t.pset("Mechanical", this.ids, { "System Classification": classification, "System Name": `${classification} 1` });
    material(this.t, "PVC", this.ids);
    return this.t.text();
  }
}

const readText = (text: string): ImportSource => readIfcSource(text, { sourceId: "ver-1", label: "Drains", disciplines: ["plumbing"] });

function land(source: ImportSource, model: ModelState = hostModel(), more: { reviewedPipeSlopeGroups?: readonly string[] } = {}) {
  const plan = planIfcImport(source, { model, referenceId: "ref", sourceKey: "v1", ...more });
  const landed = all(() => landImport(model, plan.records));
  const byName = <T extends BimElement>(name: string, from: (id: string) => BimElement | undefined): T | undefined => {
    const product = source.products.find((p) => p.name === name);
    const id = product && plan.converted.get(product.sourceId);
    return (id ? from(id) : undefined) as T | undefined;
  };
  return {
    plan, landed,
    linked: plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason)),
    run: (name: string) => byName<RunSegment>(name, (id) => landed.model.elements[id]),
    fitting: (name: string) => byName<RunFitting>(name, (id) => landed.model.elements[id]),
    planned: (name: string) => byName<RunSegment>(name, (id) => plan.records.find((r) => r.id === id)),
  };
}

/** Lengths and places with every digit in use, as a file drawn in feet has. */
function numbers(seed: number) {
  let at = seed;
  return () => (at = (at * 16807) % 2147483647) / 2147483647;
}

const onGrid = (v: number) => Math.round(v * 1000) / 1000 === v;

describe("a drain at exactly its least slope", () => {
  it.each<[string, Inch, number]>([["2 in. at 1/4", 2, QUARTER], ["3 in. at 1/8, its least", 3, EIGHTH], ["4 in. at 1/8", 4, EIGHTH]])("comes in at any length and direction, written either way round: %s", (_what, inch, fall) => {
    const next = numbers(7);
    const d = new Drains();
    const drawn = Array.from({ length: 48 }, (_, i) => {
      const high: P3 = [next() * 50_000, i * 9_000 + next() * 500, 1_000 + next() * 900];
      const low = add(high, along((i % 8) * 45, fall), 500 + next() * 7_000);
      const up = i % 2 === 1;
      d.pipe(`Drain ${i}`, high, low, inch, up);
      return { name: `Drain ${i}`, from: up ? low : high, to: up ? high : low };
    });
    const r = land(readText(d.text()));
    expect(r.linked).toEqual([]);
    expect(r.landed.dropped).toEqual([]);
    let settled = 0;
    for (const { name, from, to } of drawn) {
      const run = r.run(name)!;
      for (const [end, file] of [[run.start, from], [run.end, to]] as const) {
        expect(Math.abs(end.x - file[0])).toBeLessThan(1e-5);
        expect(Math.abs(end.y - file[1])).toBeLessThan(1e-5);
        expect(Math.abs(end.z - file[2])).toBeLessThanOrEqual(HALF_STEP + 1e-6);
      }
      expect(Math.sign(run.end.z - run.start.z)).toBe(Math.sign(to[2] - from[2]));
      expect(slopeInPerFt(run)).toBeCloseTo(fall * 12, 3);
      if (onGrid(run.start.z) && onGrid(run.end.z)) settled += 1;
    }
    // Some were put on the grid, and the ones that came in before were left as read.
    expect(settled).toBeGreaterThan(5);
    expect(settled).toBeLessThan(43);
  });

  it.each([0.5, 0.5002])("keeps the sound adjoining pipe with a connector tolerance of %f mm", connectorToleranceMm => {
    const d = new Drains();
    const top: P3 = [0, 0, 2900.000333];
    const end = add(top, along(0, QUARTER), 4800.07);
    const a = d.pipe("At minimum", top, end);
    // A 0.5 mm joint. Rounding the first pipe's lower end up would push the gap over tolerance.
    const start = add(end, [0, 0, -0.5]);
    const b = d.pipe("Unchanged", start, add(start, along(0, QUARTER), 4800));
    join(d.t, a.ports[1]!, b.ports[0]!);
    const host = hostModel();
    const r = land(readText(d.text()), { ...host, settings: { ...host.settings, connectorToleranceMm } });
    expect(r.planned("At minimum")?.links.end?.elementId).toBe(r.planned("Unchanged")?.id);
    expect(r.run("Unchanged")).toBeDefined();
    if (connectorToleranceMm === 0.5) {
      // Its ends stay as read, a hair too flat, so it comes in as a flat drain does (`import-flat-drains.test.ts`).
      expect(r.run("At minimum")?.provenance?.ifcSlopeAtImport).toBeCloseTo(0.25, 6);
      expect(r.plan.report.notes.join()).toContain("preserve connections");
      expect(r.planned("At minimum")?.start.z).toBeCloseTo(top[2], 6);
      expect(r.run("Unchanged")?.links.start?.elementId).toBe(r.run("At minimum")!.id);
    } else {
      expect(r.plan.report.notes.join()).not.toContain("preserve connections");
      expect(r.run("Unchanged")?.links.start?.elementId).toBe(r.run("At minimum")!.id);
    }
    expect(validateModel(r.landed.model)).toEqual([]);
  });

  it.each([false, true])("checks both adjusted ends together at a shared joint (tight downstream connection %s)", tight => {
    const d = new Drains();
    const top: P3 = [0, 0, 2900.000333];
    const middle: P3 = [4800.07, 0, 2799.998875];
    const a = d.pipe("Upper", top, middle);
    const b = d.pipe("Lower", middle, add(middle, along(0, QUARTER), 4800.07));
    join(d.t, a.ports[1]!, b.ports[0]!);
    if (tight) {
      // The lower end cannot move past the tail. Restoring it also requires rechecking the upper pipe.
      const from: P3 = [9600.14, 0, 2699.9975];
      const tail = d.pipe("Tail", from, add(from, along(0, QUARTER), 4800));
      join(d.t, b.ports[1]!, tail.ports[0]!);
    }
    const host = hostModel();
    const r = land(readText(d.text()), { ...host, settings: { ...host.settings, connectorToleranceMm: 0.0001 } });
    if (tight) {
      expect(r.plan.report.notes.join()).toContain("2 drains");
      expect(r.run("Tail")).toBeDefined();
      expect(r.planned("Upper")?.end.z).toBe(middle[2]);
      expect(validateModel(r.landed.model)).toEqual([]);
      return;
    }
    expect(r.landed.dropped).toEqual([]);
    expect(r.run("Upper")?.end.z).toBe(2799.999);
    expect(r.run("Lower")?.start).toEqual(r.run("Upper")?.end);
    expect(r.run("Lower")?.links.start?.elementId).toBe(r.run("Upper")!.id);
    expect(validateModel(r.landed.model)).toEqual([]);
  });

  it("stays joined through a line of bends, some drains put on the grid and some not", () => {
    const next = numbers(11);
    const d = new Drains();
    let at: P3 = [100.123456, 200.654321, 3_000.777777];
    let before: Piece | null = null;
    const names: string[] = [];
    for (let i = 0; i < 12; i++) {
      const dir = along(i % 2 === 0 ? 0 : 90, QUARTER);
      const corner = add(at, dir, 1_500 + next() * 2_000);
      const pipe = d.pipe(`Drain ${i}`, i === 0 ? at : add(at, dir, 90), i === 11 ? corner : add(corner, dir, -90), 2, i % 3 === 0);
      if (before) join(d.t, before.ports[1]!, pipe.ports[0]!);
      names.push(`Drain ${i}`);
      if (i < 11) {
        const bend = d.fitting(`Bend ${i}`, corner, [add(corner, dir, -90), add(corner, along(i % 2 === 0 ? 90 : 0, QUARTER), 90)]);
        join(d.t, pipe.ports[1]!, bend.ports[0]!);
        before = bend;
      }
      at = corner;
    }
    const r = land(readText(d.text()));
    expect([r.linked, r.landed.dropped, r.landed.dependents]).toEqual([[], [], []]);
    const runs = names.map((n) => r.run(n)!);
    const settled = runs.map((run) => onGrid(run.start.z) && onGrid(run.end.z));
    expect(new Set(settled.slice(1).map((s, i) => s !== settled[i]))).toContain(true);
    for (let i = 0; i < 11; i++) {
      const bend = r.fitting(`Bend ${i}`)!;
      expect(bend.fittingType).toBe("elbow");
      expect(bend.ports.map((p) => p.link?.elementId).sort()).toEqual([runs[i]!.id, runs[i + 1]!.id].sort());
      for (const p of bend.ports) {
        const run = r.landed.model.elements[p.link!.elementId] as RunSegment;
        const end = run[p.link!.port as "start" | "end"];
        expect(run.links[p.link!.port as "start" | "end"]?.elementId).toBe(bend.id);
        expect(Math.hypot(end.x - p.position.x, end.y - p.position.y, end.z - p.position.z)).toBeLessThan(0.002);
      }
    }
    expect(validateModel(r.landed.model)).toEqual([]);
  });

  it("keeps its reducer onto a larger drain", () => {
    const d = new Drains();
    const dir = along(0, QUARTER);
    const high: P3 = [0.123457, 0.333333, 2_000.777778];
    const small = d.pipe("Small", high, add(high, dir, 1_900.37), 2);
    const large = d.pipe("Large", add(high, dir, 2_000.37), add(high, dir, 3_337.77), 4);
    const reducer = d.fitting("Reducer", add(high, dir, 1_950.37), [add(high, dir, 1_900.37), add(high, dir, 2_000.37)], 4);
    join(d.t, small.ports[1]!, reducer.ports[0]!);
    join(d.t, large.ports[0]!, reducer.ports[1]!);
    const r = land(readText(d.text()));
    expect([r.linked, r.landed.dropped]).toEqual([[], []]);
    // The smaller drain is refused as read: it came in because its heights went on the grid.
    expect(onGrid(high[2])).toBe(false);
    expect([r.run("Small")!.start.z, r.run("Small")!.end.z].every(onGrid)).toBe(true);
    expect(r.fitting("Reducer")!.fittingType).toBe("transition");
    expect(r.fitting("Reducer")!.ports.map((p) => p.link?.elementId).sort()).toEqual([r.run("Small")!.id, r.run("Large")!.id].sort());
  });

  it.each([0, 1, 2, 3])("takes a branch joined to its side: drain %d", (i) => {
    const next = numbers(100 + i);
    const d = new Drains();
    const dir = along(0, QUARTER);
    const high: P3 = [next() * 999, next() * 999, 3_000 + next() * 900];
    const main = d.pipe("Main", high, add(high, dir, 4_000 + next() * 900), 2);
    const seat = add(high, dir, 2_000.3);
    const out: P3 = [-Math.SQRT1_2, -Math.SQRT1_2, QUARTER];
    const mouth = add(seat, out, 0.001);
    const branch = d.pipe("Branch", add(seat, out, 1_800 + next()), mouth, 2);
    const wye = d.fitting("Wye", seat, [mouth], 2, ".JUNCTION.");
    const side = port(d.t, main.id, "Side", seat, [-Math.SQRT1_2, -Math.SQRT1_2, 0]);
    const own = port(d.t, wye.id, "On", seat, [0, 1, 0]);
    join(d.t, side, own);
    join(d.t, branch.ports[1]!, wye.ports[0]!);
    const r = land(readText(d.text()));
    expect([r.linked, r.landed.dropped, r.landed.dependents]).toEqual([[], [], []]);
    expect(r.fitting("Wye")).toMatchObject({ fittingType: "wye", host: { segmentId: r.run("Main")!.id }, ports: [{ link: { elementId: r.run("Branch")!.id } }] });
    expect(r.run("Main")!.branches).toEqual([r.fitting("Wye")!.id]);
    expect(validateModel(r.landed.model)).toEqual([]);
  });
});

/** Forty drains at `fall`, every digit in use; which came in, and whether any end differs from what the file has. */
function forty(fall: number, inch: Inch, source: (s: ImportSource) => ImportSource = (s) => s, model?: ModelState, more?: { reviewedPipeSlopeGroups?: readonly string[] }) {
  const next = numbers(23);
  const d = new Drains();
  const drawn = Array.from({ length: 40 }, (_, i) => {
    const high: P3 = [next() * 50_000, i * 9_000 + next() * 500, 1_000 + next() * 900];
    const low = add(high, along((i % 8) * 45, fall), 500 + next() * 7_000);
    d.pipe(`Drain ${i}`, high, low, inch);
    return [high, low] as const;
  });
  const r = land(source(readText(d.text())), model, more);
  const asRead = drawn.every(([high, low], i) => {
    const run = r.planned(`Drain ${i}`)!;
    return Math.abs(run.start.z - high[2]) < 2e-6 && Math.abs(run.end.z - low[2]) < 2e-6;
  });
  return { came: drawn.filter((_, i) => r.run(`Drain ${i}`)).length, marked: drawn.filter((_, i) => r.run(`Drain ${i}`)?.provenance?.ifcSlopeAtImport !== undefined).length, asRead, system: r.plan.records.find((x) => x.kind === "mep_system") };
}

describe("which least slope", () => {
  it.each<[string, number, Inch]>([["2 in. a little under 1/4", 0.2499 / 12, 2], ["4 in. a little under 1/8", 0.1249 / 12, 4], ["2 in. at half its least", 0.125 / 12, 2]])("leaves the ends of a drain under it as read, and marks it: %s", (_what, fall, inch) => {
    const r = forty(fall, inch);
    expect(r).toMatchObject({ came: 40, marked: 40, asRead: true });
  });

  it("leaves a level drain level, and marks it", () => {
    const r = forty(0, 2);
    expect(r).toMatchObject({ came: 40, marked: 40, asRead: true });
  });

  it("leaves a steeper drain as read", () => {
    expect(forty(0.3 / 12, 2)).toMatchObject({ came: 40, marked: 0, asRead: true });
  });

  it("is 1/16 from 8 in. up, and not under it", () => {
    expect(forty(SIXTEENTH, 8)).toMatchObject({ came: 40, marked: 0 });
    expect(forty(0.0624 / 12, 8)).toMatchObject({ came: 40, marked: 40, asRead: true });
    expect(forty(SIXTEENTH, 6)).toMatchObject({ came: 40, marked: 40, asRead: true });
  });

  it("is the project's own when it has one: 3 in. at 1/4", () => {
    const host = strictDrainSlopeHost(hostModel());
    expect(forty(QUARTER, 3, undefined, host)).toMatchObject({ came: 40, marked: 0 });
    expect(forty(EIGHTH, 3, undefined, host)).toMatchObject({ marked: 40, asRead: true });
  });

  it("is the system's own when it has one", () => {
    const own = (inPerFt: number) => (s: ImportSource): ImportSource => ({ ...s, groups: s.groups.map((g) => ({ ...g, stated: { classId: null, ...g.stated, systemKind: "sanitary", pipeSlopeBands: [{ maxNominalIn: 12, inPerFt }] } })) });
    const reviewedPipeSlopeGroups = readText(new Drains().withOne().text()).groups.map((g) => g.sourceId);
    const steep = forty(0.3 / 12, 2, own(0.3), undefined, { reviewedPipeSlopeGroups });
    expect(steep.system).toMatchObject({ design: { pipe: { slopes: [{ maxNominalIn: 12, inPerFt: 0.3 }] } } });
    expect(steep.came).toBe(40);
    expect(forty(QUARTER, 2, own(0.3), undefined, { reviewedPipeSlopeGroups })).toMatchObject({ marked: 40, asRead: true });
    expect(forty(EIGHTH, 2, own(0.125), undefined, { reviewedPipeSlopeGroups }).came).toBe(40);
  });

  it("is 1/4 for grease waste, whatever its size", () => {
    const grease = (s: ImportSource): ImportSource => ({ ...s, groups: s.groups.map((g) => ({ ...g, predefinedType: "USERDEFINED", objectType: "GreaseWaste" })) });
    const r = forty(QUARTER, 4, grease);
    expect(r.system).toMatchObject({ systemKind: "grease_waste" });
    expect(r.came).toBe(40);
    expect(forty(EIGHTH, 4, grease)).toMatchObject({ marked: 40, asRead: true });
  });

  it("isn't asked of a water pipe, which keeps its ends as read", () => {
    const d = new Drains();
    const high: P3 = [0.123456, 0.654321, 2_000.777777];
    d.pipe("Cold", high, add(high, along(0, 0.1 / 12), 3_333.3));
    const r = land(readText(d.text("Domestic Cold Water")));
    expect(r.run("Cold")!.start.z).toBe(2_000.777777);
  });
});

/** Six pairs of drains, each pair joined by a bend. */
function pairs(): string {
  const next = numbers(41);
  const d = new Drains();
  for (let i = 0; i < 6; i++) {
    const [one, two] = [along(0, QUARTER), along(90, QUARTER)];
    const high: P3 = [next() * 900, i * 9_000 + next() * 500, 2_000 + next() * 900];
    const corner = add(high, one, 1_500 + next() * 2_000);
    const a = d.pipe(`High ${i}`, high, add(corner, one, -90));
    const b = d.pipe(`Low ${i}`, add(corner, two, 90), add(corner, two, 1_500 + next() * 2_000));
    const bend = d.fitting(`Bend ${i}`, corner, [add(corner, one, -90), add(corner, two, 90)]);
    join(d.t, a.ports[1]!, bend.ports[0]!);
    join(d.t, b.ports[0]!, bend.ports[1]!);
  }
  return d.text();
}

const runsOf = (m: ModelState) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
const withoutRecord = (m: ModelState): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([, e]) => String(e.kind) !== "ifc_import")) });
const onto = (model: ModelState, text: string, keepOriginal = false) => textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) }).bytes);
function refusal(model: ModelState, text: string, keepOriginal = false): string {
  try {
    onto(model, text, keepOriginal);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
  throw new Error("the export went through");
}

describe("writing it out again", () => {
  it("gives the original file back byte for byte, with and without the import's record", () => {
    const text = pairs();
    const { model } = importInto(hostModel(), text);
    expect(runsOf(model)).toHaveLength(12);
    expect(onto(model, text)).toBe(text);
    expect(onto(withoutRecord(model), text)).toBe(text);
  });

  it("still sees a drain that was moved", () => {
    const text = pairs();
    const { model } = importInto(hostModel(), text);
    const run = runsOf(model).find((r) => onGrid(r.start.z) && onGrid(r.end.z))!;
    const moved = { ...run, start: { ...run.start, z: run.start.z + 5 } };
    expect(refusal({ ...model, elements: { ...model.elements, [run.id]: moved } }, text)).toMatch(/IfcPipeSegment "(High|Low) \d".*start/);
  });

  it("comes in a second time with the same ends", () => {
    const { model } = importInto(hostModel(), pairs());
    const { text, report } = exportIfc({ model, project: { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Drains" }, timeStamp: "2026-01-01T00:00:00" });
    const again = land(readIfcSource(text, { sourceId: "ver-2", label: "Again", disciplines: ["plumbing"] }));
    expect(again.landed.dropped).toEqual([]);
    for (const run of runsOf(model)) {
      const id = again.plan.converted.get(report.globalIds[run.id]!);
      const twin = again.landed.model.elements[id!] as RunSegment;
      for (const end of ["start", "end"] as const) for (const axis of ["x", "y", "z"] as const) expect(Math.abs(twin[end][axis] - run[end][axis])).toBeLessThan(2e-6);
    }
  });

  // Before this, a bend could come in without the drain that was refused beside it. Read again, the file now joins
  // the two, so the bend no longer reads as it was imported and the export stops rather than guess. Importing the
  // file again clears it. The drains themselves are still what the file gives.
  it("stops on a bend imported before this without its drain, and names it", () => {
    const text = pairs();
    // Landing left such a bend the mark it was planned with, too.
    const unrenewed = jest.spyOn(renewedMarks, "withMarkRenewed").mockImplementation((_planned, next) => next);
    const earlier = jest.spyOn(drainSlopes, "settleDrainSlopes").mockReturnValue(0);
    const flat = jest.spyOn(flatDrains, "keepFlatDrains").mockReturnValue(null);
    const { model } = importInto(hostModel(), text);
    expect(runsOf(model).length).toBeLessThan(12);
    unrenewed.mockRestore();
    const renewed = importInto(hostModel(), text).model;
    expect(onto(model, text)).toBe(text);
    earlier.mockRestore();
    flat.mockRestore();
    const why = refusal(model, text);
    expect(why).toMatch(/another version of MutinyBIM/);
    expect(why).toMatch(/IfcPipeFitting "Bend \d".*ports/);
    expect(why).not.toContain("IfcPipeSegment");
    expect(refusal(model, text, true)).toMatch(/IfcPipeFitting "Bend \d".*ports/);

    // With its mark renewed, the bend shows that nobody edited it: the export still stops, and can keep the file's own.
    expect(Object.keys(renewed.elements).sort()).toEqual(Object.keys(model.elements).sort());
    const now = refusal(renewed, text);
    expect(now).toContain("add --keep-original");
    expect(now).toMatch(/IfcPipeFitting "Bend \d".*ports/);
    expect(now).not.toContain("IfcPipeSegment");
    const { bytes, report } = exportIfcOntoBase({ model: renewed, base: bytesOfText(text), keepOriginal: true });
    expect(textOfBytes(bytes)).toBe(text);
    expect(report.keptOriginal.length).toBeGreaterThan(0);
    for (const kept of report.keptOriginal) expect(kept).toMatch(/^IfcPipeFitting "Bend \d" .*untouched here, but differs from the file in: ports/);
  });
});
