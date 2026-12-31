/**
 * @jest-environment node
 *
 * Drains a file draws level, or flatter than their system asks for, come in exactly as drawn, each with its slope at
 * import. No edit can make one flatter than it came in; a drawn or scripted pipe keeps the rule it had. Where the
 * fitting between two of them stays on the linked model, one is left out, so the import adds no clash between
 * them (`import/flat-drains.ts`).
 */
import {
  ROUTING_IMPORT_SLOPE_FEATURE, executeCommand, importChunks, landImport, planIfcImport, slopeInPerFt, validateModel, withUpgradePolicy,
  type BimElement, type Command, type ImportSource, type ModelState, type RunFitting, type RunSegment,
} from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { landImportOnBranch } from "../../bim-sync/src/branches/import-land";
import { InMemoryBranchHost } from "../../bim-sync/src/branches/in-memory";
import { restoreRunEnds, type PlannedFitting } from "../../bim-kernel/src/import/extension-origins";
import * as flatDrains from "../../bim-kernel/src/import/flat-drains";
import * as renewedMarks from "../../bim-kernel/src/import/renewed-marks";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { exportIfc, exportIfcOntoBase, IfcBaseRefusal, readIfcSource } from "../src";
import { hostModel, type IfcText } from "./i9-fixtures";
import { all, importInto } from "./record-fixtures";
import { join, material, port, segment, start, type P3, type Piece } from "./revit-mep-fixtures";

const R2 = 30.1625;
const Q = Math.SQRT1_2;
const add = (a: P3, b: P3, k = 1): P3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

class Drains {
  readonly t: IfcText = start();
  readonly ids: number[] = [];

  pipe(name: string, a: P3, b: P3): Piece {
    const p = segment(this.t, "IFCPIPESEGMENT", name, a, b, { r: R2 });
    this.ids.push(p.id);
    return p;
  }

  /** A box round `at` and its openings, with a port at each opening. */
  fitting(name: string, at: P3, openings: readonly P3[], kind: string): Piece {
    const { t } = this;
    const [lo, hi] = [Math.min, Math.max].map((f, s) => [0, 1, 2].map((i) => f(...[at, ...openings].map((p) => p[i]!)) + (s ? R2 : -R2))) as [number[], number[]];
    const shape = t.body([t.extrude(t.rect(hi[0]! - lo[0]!, hi[1]! - lo[1]!), hi[2]! - lo[2]!, t.axis3([(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, lo[2]!]))]);
    const id = t.product("Level 1", "IFCPIPEFITTING", name, [0, 0, 0], shape, kind);
    this.ids.push(id);
    return { id, ports: openings.map((o, i) => {
      const d = add(o, at, -1);
      const l = Math.hypot(...d);
      return port(t, id, `P${i}`, o, [d[0] / l, d[1] / l, d[2] / l]);
    }) };
  }

  /** A level trunk along X with a wye at its middle, leaning so that the file's flow runs towards +X (1) or -X (-1). */
  wye(flow: 1 | -1): this {
    const seat: P3 = [2_000, 0, 3_000];
    const out: P3 = [-flow * Q, Q, 0];
    const mouth = add(seat, out, 0.001);
    const main = this.pipe("Main", [0, 0, 3_000], [4_000, 0, 3_000]);
    const branch = this.pipe("Branch", add(seat, out, 1_500), mouth);
    const wye = this.fitting("Wye", seat, [mouth], ".JUNCTION.");
    join(this.t, port(this.t, main.id, "Side", seat, [-flow * Q, Q, 0]), port(this.t, wye.id, "On", seat, [0, -1, 0]));
    join(this.t, branch.ports[1]!, wye.ports[0]!);
    return this;
  }

  /** A trunk the file cuts in two at a tee, and the branch there: the tee stays linked, and the branch reaches into the trunk's body. */
  cutTrunk(at: P3, branchLength: number, fall = 0): this {
    const n = this.ids.length;
    const [left, right, side]: P3[] = [add(at, [-60, 0, 0]), add(at, [60, 0, 0]), add(at, [-40 * Q, 40 * Q, 0])];
    const a = this.pipe(`In ${n}`, add(left!, [-2_000, 0, 2_000 * fall]), left!);
    const b = this.pipe(`Out ${n}`, right!, add(right!, [2_000, 0, -2_000 * fall]));
    const c = this.pipe(`Side ${n}`, add(side!, [-branchLength * Q, branchLength * Q, 0]), side!);
    const tee = this.fitting(`Tee ${n}`, at, [left!, right!, side!], ".JUNCTION.");
    [a.ports[1]!, b.ports[0]!, c.ports[1]!].forEach((p, i) => join(this.t, p, tee.ports[i]!));
    return this;
  }

  /** A level trunk along X with a wye every 2.5 m, each leaning so that the file's flow runs towards +X (1) or -X (-1); the first branch turns and falls to the lowest open end. */
  trunk(flows: readonly (1 | -1)[]): this {
    this.pipe("Main", [0, 0, 3_000], [2_500 * (flows.length + 1), 0, 3_000]);
    const main = this.ids[this.ids.length - 1]!;
    flows.forEach((flow, i) => {
      const seat: P3 = [2_500 * (i + 1), 0, 3_000];
      const out: P3 = [-flow * Q, Q, 0];
      const [far, mouth] = [add(seat, out, 1_500), add(seat, out, 0.001)];
      const branch = this.pipe(`Branch ${i}`, far, mouth);
      const wye = this.fitting(`Wye ${i}`, seat, [mouth], ".JUNCTION.");
      join(this.t, port(this.t, main, `Side ${i}`, seat, out), port(this.t, wye.id, "On", seat, [0, -1, 0]));
      join(this.t, branch.ports[1]!, wye.ports[0]!);
      if (i > 0) return;
      const corner = add(far, out, 90);
      const next = add(corner, [0, 1, 0], 90);
      const leg = this.pipe("Leg", next, add(next, [0, 1, -SIXTEENTH], 1_200));
      const bend = this.fitting("Bend", corner, [far, next], "$");
      join(this.t, branch.ports[0]!, bend.ports[0]!);
      join(this.t, leg.ports[0]!, bend.ports[1]!);
    });
    return this;
  }

  /** `by`: whether the file names the system in a property set, or only with a system object. */
  text(by: "words" | "object" = "words"): string {
    if (by === "words") this.t.pset("Mechanical", this.ids, { "System Classification": "Sanitary", "System Name": "Sanitary 1" });
    else {
      const system = this.t.add("IFCDISTRIBUTIONSYSTEM", `${this.t.guid()},$,'Sanitary',$,$,$,.NOTDEFINED.`);
      this.t.add("IFCRELASSIGNSTOGROUP", `${this.t.guid()},$,$,$,(${this.ids.map((id) => `#${id}`).join(",")}),$,#${system}`);
    }
    material(this.t, "PVC", this.ids);
    return this.t.text();
  }
}

const readText = (text: string): ImportSource => readIfcSource(text, { sourceId: "ver-1", label: "Drains", disciplines: ["plumbing"] });

function land(text: string, more: { size?: number; reads?: (feature: string | null) => boolean; turned?: boolean } = {}) {
  const source = readText(text);
  const model = hostModel();
  return withUpgradePolicy(more.reads ?? (() => true), () => {
    const plan = planIfcImport(source, { model, referenceId: "ref", sourceKey: "v1" });
    const landed = landImport(model, more.turned ? [...plan.records.filter((r) => r.kind !== "run_segment"), ...plan.records.filter((r) => r.kind === "run_segment").reverse()] : plan.records, more.size === undefined ? {} : { size: more.size });
    const id = (name: string) => plan.converted.get(source.products.find((p) => p.name === name)?.sourceId ?? "") ?? "";
    return {
      plan, landed, id, model: landed.model,
      run: (name: string) => landed.model.elements[id(name)] as RunSegment | undefined,
      fitting: (name: string) => landed.model.elements[id(name)] as RunFitting | undefined,
      why: (name: string) => [...landed.dropped, ...landed.dependents].find((d) => d.id === id(name))?.reason,
      names: source.products.filter((p) => landed.model.elements[plan.converted.get(p.sourceId) ?? ""]?.kind === "run_segment").map((p) => p.name).sort(),
    };
  });
}

const edit = (m: ModelState, command: unknown) => all(() => executeCommand(m, command as Command));
function edited(m: ModelState, command: unknown): ModelState {
  const r = edit(m, command);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}
const refused = (m: ModelState, command: unknown): string => {
  const r = edit(m, command);
  return r.ok ? "it went through" : r.error.message;
};

function selfClashes(m: ModelState): string[] {
  const engine = new LintEngine();
  engine.build(m);
  return engine.run({ all: true, box: null, documents: [], changed: [] }, { config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-self"] }).map((f) => f.message);
}

/** The branch the model server's own landing makes of `text`. */
async function onServer(text: string, chunkSize: number): Promise<ModelState> {
  const main = hostModel();
  const host = await InMemoryBranchHost.start(main);
  const done = await landImportOnBranch({
    createBranch: (b) => host.registry.create({ baseModelId: main.modelId, ...b }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => (await host.open(id))!.sequencer,
  }, { main, source: readText(text), referenceId: "ref", sourceKey: "v1", branchName: "Drains", actor: { userId: "u", clientId: "c" } as never, chunkSize });
  if (done.status !== "done") throw new Error(done.status);
  return (await host.open(done.branch.modelId))!.sequencer.head();
}
const piecesOf = (m: ModelState) => Object.values(m.elements).filter((e): e is RunSegment | RunFitting => e.kind === "run_segment" || e.kind === "run_fitting").map((e) => e.id).sort();

const flatNotes = (plan: ReturnType<typeof land>["plan"]) => plan.report.notes.filter((n) => /level or flatter/.test(n));
const SIXTEENTH = 1 / 192;
const QUARTER = 1 / 48;

describe("a drain flatter than its system asks for", () => {
  it.each<[string, number]>([["level", 0], ["at 1/16", SIXTEENTH], ["a hair off level", 1e-6], ["just under 1/4", QUARTER - 1e-5]])("comes in exactly as drawn, written either way round: %s", (_what, fall) => {
    const d = new Drains();
    const ends = [0, 45, 90].map((deg, i): [P3, P3] => {
      const a: P3 = [12.345678, i * 5_000 + 0.654321, 2_000.777777];
      const b = add(a, [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), -fall], 3_456.789012);
      return i % 2 ? [b, a] : [a, b];
    });
    ends.forEach(([a, b], i) => d.pipe(`Drain ${i}`, a, b));
    const r = land(d.text());
    expect([r.landed.dropped, r.landed.dependents]).toEqual([[], []]);
    ends.forEach(([a, b], i) => {
      const run = r.run(`Drain ${i}`)!;
      for (const [end, file] of [[run.start, a], [run.end, b]] as const) for (const [k, axis] of (["x", "y", "z"] as const).entries()) expect(Math.abs(end[axis] - file[k]!)).toBeLessThan(1e-5);
      expect(run.provenance?.ifcSlopeAtImport).toBeCloseTo(fall * 12, 6);
    });
    expect(validateModel(r.model)).toEqual([]);
    expect(flatNotes(r.plan)).toEqual(["3 drains are level or flatter than their systems ask for. The ones that come in keep the file's slope, and no edit can make one flatter than it came in. Check that the file means them"]);
  });

  it("isn't what a pumped one is: that needs no slope, so it comes in pumped, with no mark", () => {
    const r = land(textOf((d) => {
      d.t.pset("MutinyBIM_Run", [d.pipe("Pumped", [0, 0, 2_000], [3_000, 0, 2_000]).id], { pumped: true });
      d.pipe("Flat", [0, 5_000, 2_000], [3_000, 5_000, 2_000]);
    }));
    expect(["Pumped", "Flat"].map((name) => [r.run(name)?.values?.["flow.pumped"], r.run(name)?.provenance?.ifcSlopeAtImport])).toEqual([[true, undefined], [undefined, 0]]);
    expect(flatNotes(r.plan)).toEqual([expect.stringMatching(/^1 drain is level/)]);
    expect(validateModel(r.model)).toEqual([]);
  });

  it("is marked and counted only when it is too flat", () => {
    const steep = land(textOf((d) => d.pipe("Steep", [0, 0, 2_000], [3_000, 0, 1_900])));
    expect(steep.run("Steep")!.provenance).not.toHaveProperty("ifcSlopeAtImport");
    expect(flatNotes(steep.plan)).toEqual([]);
    const one = land(textOf((d) => { d.pipe("Steep", [0, 0, 2_000], [3_000, 0, 1_900]); d.pipe("Flat", [0, 5_000, 2_000], [3_000, 5_000, 2_000]); }));
    expect(flatNotes(one.plan)).toEqual(["1 drain is level or flatter than its system asks for. If it comes in, it keeps the file's slope, and no edit can make it flatter than it came in. Check that the file means it"]);
  });
});

function textOf(draw: (d: Drains) => unknown, by?: "words" | "object"): string {
  const d = new Drains();
  draw(d);
  return d.text(by);
}

describe("editing one", () => {
  const flat = (fall: number) => land(textOf((d) => d.pipe("Drain", [0, 0, 2_000], [6_000, 0, 2_000 - 6_000 * fall])));

  it("gets steeper, and no edit makes it flatter than it came in", () => {
    const r = flat(SIXTEENTH);
    const segmentId = r.id("Drain");
    const steep = edited(r.model, { type: "set_slope", segmentId, inPerFt: 0.25 });
    expect(slopeInPerFt(steep.elements[segmentId] as RunSegment)).toBeCloseTo(0.25, 3);
    // Setting a slope keeps its own rule: the least the system asks for.
    for (const m of [r.model, steep]) expect(refused(m, { type: "set_slope", segmentId, inPerFt: 0.06 })).toMatch(/is flatter than the 1\/4" per ft/);
    const run = r.run("Drain")!;
    const ending = (z: number) => validateModel({ ...r.model, elements: { ...r.model.elements, [segmentId]: { ...run, end: { ...run.end, z: run.end.z + z } } } }).map((i) => i.message);
    expect([ending(-5), ending(0), ending(0.001)]).toEqual([[], [], []]);
    for (const z of [0.01, 5, 31.25]) expect(ending(z)).toEqual([expect.stringMatching(/it came in from its file at 1\/16" per ft, and an edit can't make it flatter than that\. 2" Sanitary 1 drains need at least 1\/4" per ft$/)]);
  });

  it("keeps the imported slope when the system minimum is later relaxed", () => {
    const r = flat(2 * SIXTEENTH);
    const { id: segmentId, systemId } = r.run("Drain")!;
    const changed = edited(r.model, { type: "set_system_design", systemId,
      design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt: 0.0625 }] } } });
    // The system now allows 1/16, but this particular drain arrived at 1/8.
    expect(refused(changed, { type: "set_slope", segmentId, inPerFt: 0.0625 })).toMatch(/it came in from its file at 1\/8"/);
    expect(validateModel(edited(changed, { type: "set_slope", segmentId, inPerFt: 0.25 }))).toEqual([]);
  });

  it("moves, splits and jogs with every piece as flat as it was", () => {
    const r = flat(0);
    const segmentId = r.id("Drain");
    const pipes = (m: ModelState) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    expect(validateModel(edited(r.model, { type: "drag_run", elementId: segmentId, delta: { x: 0, y: 0, z: 150 } }))).toEqual([]);
    const cut = edited(r.model, { type: "split_run", idPrefix: "cut", segmentId, atMm: 2_000.5 });
    expect(pipes(cut).map((p) => p.provenance?.ifcSlopeAtImport)).toEqual([0, 0]);
    for (const jog of [
      { type: "change_elevation", idPrefix: "up", segmentId, fromMm: 2_000, elevationMm: 2_300, style: "45" },
      { type: "offset_run", idPrefix: "aside", segmentId, atMm: 1_500, offset: { x: 0, y: 300, z: 0 }, lengthMm: 1_500, style: "45" },
    ]) {
      const after = edited(r.model, jog);
      expect(pipes(after).length).toBeGreaterThan(2);
      expect(validateModel(after).filter((i) => /level|slopes/.test(i.message))).toEqual([]);
    }
  });

  it("keeps it on the jog a sideways drag adds", () => {
    const r = land(textOf((d) => d.wye(1)));
    const after = edited(r.model, { type: "drag_run", elementId: r.id("Branch"), delta: { x: -600 * Q, y: -600 * Q, z: 0 }, reroute: true });
    const pipes = Object.values(after.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    expect(pipes.length).toBeGreaterThan(2);
    expect(pipes.map((p) => p.provenance?.ifcSlopeAtImport)).toEqual(pipes.map(() => 0));
    expect(validateModel(after).filter((i) => /level|slopes/.test(i.message))).toEqual([]);
  });

  it("holds a piece cut or jogged off it to the same slope", () => {
    const r = flat(SIXTEENTH);
    const tail = edited(r.model, { type: "split_run", idPrefix: "cut", segmentId: r.id("Drain"), atMm: 3_000 });
    const piece = tail.elements["cut-s1"] as RunSegment;
    expect(piece.provenance?.ifcSlopeAtImport).toBeCloseTo(1 / 16, 6);
    expect(validateModel({ ...tail, elements: { ...tail.elements, [piece.id]: { ...piece, end: { ...piece.end, z: piece.start.z } } } }).map((i) => i.message)).toEqual(expect.arrayContaining([expect.stringMatching(/can't make it flatter/)]));
    // The slanted leg of a sideways jog runs longer for the same fall.
    expect(refused(r.model, { type: "offset_run", idPrefix: "aside", segmentId: r.id("Drain"), atMm: 1_500, offset: { x: 0, y: 300, z: 0 }, style: "45" })).toMatch(/can't make it flatter/);
  });

  it("changes nothing for a drawn pipe, in the same system or not", () => {
    const r = flat(0);
    const { systemId, levelId, size } = r.run("Drain")!;
    const drawn = (endZ: number) => ({ type: "route_run", idPrefix: "own", levelId, domain: "pipe", size, elevationMm: 1_000, system: { id: systemId, kind: "sanitary" }, points: [{ x: 0, y: 4_000 }, { x: 4_000, y: 4_000, elevationMm: endZ }] });
    const own = edited(r.model, { ...drawn(1_000), points: [{ x: 0, y: 4_000 }, { x: 4_000, y: 4_000 }] });
    const run = Object.values(own.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("own"))!;
    expect(run.provenance?.ifcSlopeAtImport).toBeUndefined();
    expect(slopeInPerFt(run)).toBeGreaterThan(0.24);
    const level = { ...own.elements, [run.id]: { ...run, end: { ...run.end, z: run.start.z } } as BimElement };
    expect(validateModel({ ...own, elements: level }).map((i) => i.message)).toEqual([expect.stringMatching(/is level; 2" .* drains need at least 1\/4" per ft\. Slope it \(set_slope\)/)]);
    expect(refused(own, { type: "set_slope", segmentId: run.id, inPerFt: 0 })).toMatch(/is flatter than the 1\/4" per ft/);
  });
});

describe("two that overlap where their fitting stays linked", () => {
  it("leaves out the one that loses least, and only that one", () => {
    const text = textOf((d) => d.cutTrunk([5_000, 0, 3_000], 700));
    const r = land(text);
    expect(r.fitting("Tee 0")).toBeUndefined();
    expect(r.names).toEqual(["In 0", "Out 0"]);
    expect(r.why("Side 0")).toMatch(/^It is level or flatter than its system asks for, and overlaps the 2" PVC sanitary pipe with no fitting between them in this model/);
    // The plan can't know which of them land, so it doesn't say that all did.
    expect(flatNotes(r.plan)).toEqual([expect.stringMatching(/^3 drains are level or flatter than their systems ask for\. The ones that come in keep the file's slope/)]);
    expect(selfClashes(r.model)).toEqual([]);
    expect(land(textOf((d) => d.cutTrunk([5_000, 0, 3_000], 2_700))).names).toEqual(["Out 0", "Side 0"]);
  });

  it("would clash with both in", () => {
    const spy = jest.spyOn(flatDrains, "overlappingFlatDrains").mockReturnValue([]);
    const r = land(textOf((d) => d.cutTrunk([5_000, 0, 3_000], 700)));
    spy.mockRestore();
    expect(r.names).toHaveLength(3);
    expect(selfClashes(r.model)).toHaveLength(1);
  });

  it("gives the same answer in any order of records and any chunk size", () => {
    const text = textOf((d) => [700, 700, 1_900, 2_000].forEach((l, i) => d.cutTrunk([5_000, i * 9_000, 3_000], l)));
    const want = land(text).names;
    expect(want).toHaveLength(8);
    for (const more of [{ turned: true }, { size: 1 }, { size: 3, turned: true }]) expect(land(text, more).names).toEqual(want);
    const { records } = land(text).plan;
    const pieces = importChunks(records, 1).map((c) => c.filter((x) => x.kind === "run_segment").length).filter((n) => n > 0);
    expect(pieces.filter((n) => n > 1)).toHaveLength(4);
  });

  it("never leaves out a drain that is steep enough", () => {
    const r = land(textOf((d) => {
      d.pipe("Steep and short", [0, 0, 3_000], [400, 0, 3_000 - 400 * QUARTER * 1.5]);
      d.pipe("Flat and long", [200, -20, 2_998], [200, 5_000, 2_998]);
    }));
    expect(r.names).toEqual(["Steep and short"]);
    const both = land(textOf((d) => {
      d.pipe("One", [0, 0, 3_000], [3_000, 0, 2_900]);
      d.pipe("Two", [1_500, -1_000, 2_950], [1_500, 1_000, 2_880]);
    }));
    expect(both.names).toEqual(["One", "Two"]);
  });

  it("brings in both where they only touch, or cross apart", () => {
    const r = land(textOf((d) => {
      d.pipe("Lower", [0, 0, 3_000], [3_000, 0, 3_000]);
      d.pipe("Resting on it", [1_500, -1_000, 3_000 + 2 * R2], [1_500, 1_000, 3_000 + 2 * R2]);
      d.pipe("Square to its end", [3_000 + R2, 60, 3_000], [3_000 + R2, 2_000, 3_000]);
    }));
    expect(r.names).toHaveLength(3);
    expect(selfClashes(r.model)).toEqual([]);
  });

  it("covers a wye that is refused only as it lands", () => {
    const good = land(textOf((d) => d.wye(1)));
    expect([good.names, good.fitting("Wye")?.fittingType]).toEqual([["Branch", "Main"], "wye"]);
    const r = land(textOf((d) => d.wye(-1)));
    expect(r.why("Wye")).toMatch(/would direct flow upstream/);
    expect(r.names).toEqual(["Main"]);
    expect(r.why("Branch")).toMatch(/overlaps the 2" PVC sanitary pipe/);
    expect(selfClashes(r.model)).toEqual([]);
    expect(validateModel(r.model)).toEqual([]);
  });
});

describe("two drains whose bend is refused as it lands", () => {
  // The bend's openings don't meet by `gap`, so it is refused, and each drain gets back the end the file gives it.
  const headOn = (fall: number, gap: number) => textOf((d) => {
    const za = 3_000 - 1_910 * fall;
    const zb = za + gap;
    const a = d.pipe("In", [0, 0, 3_000], [1_910, 0, za]);
    const b = d.pipe("Out", [2_000, 90, zb], [2_000, 3_000, zb + 2_910 * fall]);
    const bend = d.fitting("Bend", [2_000, 0, za], [[1_910, 0, za], [2_000, 90, zb]], "$");
    join(d.t, a.ports[1]!, bend.ports[0]!);
    join(d.t, b.ports[0]!, bend.ports[1]!);
  });

  it.each([[QUARTER, 0.02], [QUARTER, 1], [QUARTER, -0.4], [SIXTEENTH, 0.1], [SIXTEENTH, 1]])("brings both in at the file's own ends and slope: fall %f, gap %f mm", (fall, gap) => {
    const text = headOn(fall, gap);
    for (const size of [2_000, 1]) {
      const r = land(text, { size });
      expect(r.fitting("Bend")).toBeUndefined();
      expect(r.names).toEqual(["In", "Out"]);
      const [a, b] = [r.run("In")!, r.run("Out")!];
      expect([a.end.x, b.start.y]).toEqual([expect.closeTo(1_910, 4), expect.closeTo(90, 4)]);
      for (const run of [a, b]) {
        expect(slopeInPerFt(run)).toBeCloseTo(fall * 12, 4);
        if (run.provenance?.ifcSlopeAtImport !== undefined || fall === SIXTEENTH) expect(run.provenance?.ifcSlopeAtImport).toBe(slopeInPerFt(run));
      }
      expect(validateModel(r.model)).toEqual([]);
    }
  });
});

describe("with an older model server", () => {
  it("leaves them on the linked model, and brings in the rest", () => {
    const text = textOf((d) => { d.pipe("Steep", [0, 0, 2_000], [3_000, 0, 1_900]); d.pipe("Flat", [0, 5_000, 2_000], [3_000, 5_000, 2_000]); });
    const r = land(text, { reads: (f) => f !== ROUTING_IMPORT_SLOPE_FEATURE });
    expect(r.names).toEqual(["Steep"]);
    expect(r.why("Flat")).toMatch(/this model server does not take such drains from a file yet/);
  });
});

describe("a level trunk with several wyes", () => {
  const trunks: readonly (readonly (1 | -1)[])[] = [[-1, -1, -1], [-1, 1, 1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, -1, -1, 1, 1]];

  it("would leave wyes a model just opened calls wrong, judged only by the model at work", () => {
    const spy = jest.spyOn(flatDrains, "openedModelIssues").mockReturnValue([]);
    const open = trunks.map((flows) => validateModel(land(textOf((d) => d.trunk(flows))).model).map((i) => i.message));
    spy.mockRestore();
    expect(open.flat()).toContainEqual(expect.stringMatching(/would direct flow upstream/));
  });

  it.each(trunks.map((flows) => [flows]))("leaves nothing the model reports, in one chunk or several, here or on the model server: %j", async (flows) => {
    const text = textOf((d) => d.trunk(flows));
    const whole = land(text);
    expect(piecesOf(whole.model).length).toBeGreaterThan(1);
    const landed = [whole.model, land(text, { size: 1 }).model, land(text, { size: 3, turned: true }).model, await onServer(text, 2_000), await onServer(text, 1)];
    for (const model of landed) {
      expect(piecesOf(model)).toEqual(piecesOf(whole.model));
      expect(validateModel(model)).toEqual([]);
      expect(validateModel(JSON.parse(JSON.stringify(model)) as ModelState)).toEqual([]);
      expect(selfClashes(model)).toEqual([]);
    }
  });
});

describe("overlaps the plan can't show yet", () => {
  it.each(["first", "last"])("finds a drain that is too flat only once its bend is refused, in any order: the pipe across drawn %s", (drawn) => {
    const text = textOf((d) => {
      const across = () => d.pipe("Steep across", [1_000, 1_500, 3_010], [3_000, 1_500, 2_950]);
      if (drawn === "first") across();
      const za = 3_000 - 1_910 * QUARTER;
      const zb = za + 0.4;
      const a = d.pipe("In", [0, 0, 3_000], [1_910, 0, za]);
      const b = d.pipe("Out", [2_000, 90, zb], [2_000, 3_000, zb + 2_910 * QUARTER]);
      const bend = d.fitting("Bend", [2_000, 0, za], [[1_910, 0, za], [2_000, 90, zb]], "$");
      join(d.t, a.ports[1]!, bend.ports[0]!);
      join(d.t, b.ports[0]!, bend.ports[1]!);
      if (drawn === "last") across();
    });
    const want = land(text);
    expect(want.run("Steep across")).toBeDefined();
    for (const more of [{ size: 1 }, { turned: true }, { size: 1, turned: true }]) {
      const r = land(text, more);
      expect(r.names).toEqual(want.names);
      expect(selfClashes(r.model)).toEqual([]);
    }
    expect(selfClashes(want.model)).toEqual([]);
  });

  it("measures heights from levels the model already has", () => {
    const host = hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3_000 }]);
    const { plan, id } = land(textOf((d) => { d.pipe("Flat", [0, 0, 3_100], [3_000, 0, 3_100]); d.pipe("Steep", [1_500, -1_000, 3_125], [1_500, 1_000, 3_075]); }));
    const up = plan.records.map((r) => (r.id === id("Steep") && r.kind === "run_segment" ? { ...r, levelId: host.elements["L2"]!.id, start: { ...r.start, z: r.start.z - 3_000 }, end: { ...r.end, z: r.end.z - 3_000 } } : r));
    const [others, runs] = [up.filter((r) => r.kind !== "run_segment"), up.filter((r) => r.kind === "run_segment")];
    for (const records of [[...others, ...runs], [...others, ...runs.reverse()]]) {
      const { model } = withUpgradePolicy(() => true, () => landImport(host, records, { size: 1 }));
      expect(piecesOf(model)).toEqual([id("Steep")]);
      expect(selfClashes(model)).toEqual([]);
    }
  });
});

describe("a drain that gets its own end back", () => {
  const back = (endZ: number, mark: number | undefined, leastInPerFt: number | undefined) => {
    const run = { ...land(textOf((d) => d.pipe("Drain", [0, 0, 3_000], [3_000, 0, 2_900]))).run("Drain")!, provenance: { ifcGlobalId: "g", ...(mark === undefined ? {} : { ifcSlopeAtImport: mark }) } };
    const bend = { id: "bend", kind: "run_fitting", ports: [], extensionOrigins: [{ segmentId: run.id, end: "end", point: { ...run.end, z: endZ }, ...(leastInPerFt === undefined ? {} : { leastInPerFt }) }] } as unknown as PlannedFitting;
    return (restoreRunEnds([run, bend], [run], new Set([bend.id]))[0] as RunSegment).provenance;
  };

  it("gets the slope of those ends when it is too flat, whether it had one or not", () => {
    for (const mark of [undefined, 0.2]) expect(back(2_985, mark, 0.25)).toEqual({ ifcGlobalId: "g", ifcSlopeAtImport: expect.closeTo(0.06, 6) });
  });

  it("loses the slope at import when it is steep enough", () => {
    expect(back(2_900, 0.2, 0.25)).toEqual({ ifcGlobalId: "g" });
  });

  it("is left alone when its system asks for no slope", () => {
    expect(back(2_985, undefined, undefined)).toEqual({ ifcGlobalId: "g" });
  });
});

describe("through the model server's own landing", () => {
  it.each([2_000, 1])("lands and leaves out the same ones, %i records at a time", async (chunkSize) => {
    const text = textOf((d) => {
      d.cutTrunk([5_000, 0, 3_000], 700);
      d.pipe("Lower", [0, 20_000, 3_000], [3_000, 20_000, 3_000]);
      d.pipe("Across", [1_500, 19_500, 3_020], [1_500, 22_000, 3_020]);
    });
    const head = await onServer(text, chunkSize);
    const runs = (m: ModelState) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment").map((e) => [e.id, e.start, e.end, e.provenance?.ifcSlopeAtImport]).sort();
    expect(runs(head)).toEqual(runs(land(text).model));
    expect(runs(head)).toHaveLength(3);
    expect(selfClashes(head)).toEqual([]);
  });
});

describe("writing it back", () => {
  const onto = (model: ModelState, text: string, keepOriginal = false) => textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) }).bytes);
  const refusal = (model: ModelState, text: string, keepOriginal = false): string => {
    try {
      onto(model, text, keepOriginal);
    } catch (err) {
      if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
      throw err;
    }
    return "it went through";
  };
  const withoutRecord = (m: ModelState): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([, e]) => String(e.kind) !== "ifc_import")) });
  /** An import from before flat drains came in. */
  const earlier = (text: string): ModelState => {
    const spy = jest.spyOn(flatDrains, "keepFlatDrains").mockReturnValue(null);
    // Landing left the mark it was planned with on what lost a joint.
    const unrenewed = jest.spyOn(renewedMarks, "withMarkRenewed").mockImplementation((_planned, next) => next);
    try {
      return importInto(hostModel(), text).model;
    } finally {
      spy.mockRestore(); unrenewed.mockRestore();
    }
  };
  const bend = (fall: number) => (d: Drains) => {
    const a = d.pipe("Flat", [0, 0, 3_000], [1_910, 0, 3_000]);
    const b = d.pipe("Steep", [2_000, 90, 3_000 - 90 * fall], [2_000, 3_000, 3_000 - 3_000 * fall]);
    const e = d.fitting("Bend", [2_000, 0, 3_000], [[1_910, 0, 3_000], [2_000, 90, 3_000 - 90 * fall]], "$");
    join(d.t, a.ports[1]!, e.ports[0]!);
    join(d.t, b.ports[0]!, e.ports[1]!);
  };
  const bent = (fall: number) => textOf(bend(fall));
  /** A floor drain at the end of a flat pipe. */
  const equipment = (d: Drains) => {
    const a = d.pipe("Flat", [0, 0, 3_000], [2_000, 0, 3_000]);
    const at = d.t.body([d.t.extrude(d.t.rect(200, 200), 200, d.t.axis3([2_100, 0, 2_900]))]);
    const drain = d.t.product("Level 1", "IFCWASTETERMINAL", "Floor drain", [0, 0, 0], at, ".FLOORTRAP.");
    d.ids.push(drain);
    join(d.t, a.ports[1]!, port(d.t, drain, "In", [2_000, 0, 3_000], [-1, 0, 0]));
    d.pipe("Steep", [0, 9_000, 3_000], [2_000, 9_000, 2_900]);
  };
  /** A flat branch on a steep main. */
  const branch = (d: Drains) => {
    const seat: P3 = [2_000, 0, 3_000 - 2_000 * QUARTER];
    const out: P3 = [-Q, Q, 0];
    const mouth = add(seat, out, 0.001);
    const main = d.pipe("Steep", [0, 0, 3_000], [4_000, 0, 3_000 - 4_000 * QUARTER]);
    const side = d.pipe("Flat", add(seat, out, 1_500), mouth);
    const wye = d.fitting("Wye", seat, [mouth], ".JUNCTION.");
    join(d.t, port(d.t, main.id, "Side", seat, out), port(d.t, wye.id, "On", seat, [0, -1, 0]));
    join(d.t, side.ports[1]!, wye.ports[0]!);
  };

  it("gives the original file back byte for byte, one left out or not, with and without the import's record", () => {
    for (const text of [textOf((d) => d.cutTrunk([5_000, 0, 3_000], 700)), textOf((d) => d.wye(-1)), bent(QUARTER), textOf(bend(QUARTER), "object"), textOf(equipment), textOf(branch, "object")]) {
      const { model } = importInto(hostModel(), text);
      expect(onto(model, text)).toBe(text);
      expect(onto(withoutRecord(model), text)).toBe(text);
    }
  });

  it("still sees one that was moved, or made steeper", () => {
    const text = textOf((d) => d.pipe("Flat", [0, 0, 3_000], [3_000, 0, 3_000]));
    const { model } = importInto(hostModel(), text);
    const id = Object.values(model.elements).find((e) => e.kind === "run_segment")!.id;
    for (const c of [{ type: "drag_run", elementId: id, delta: { x: 0, y: 0, z: 50 } }, { type: "set_slope", segmentId: id, inPerFt: 0.25 }]) for (const m of [edited(model, c), withoutRecord(edited(model, c))]) for (const keep of [false, true]) expect(refusal(m, text, keep)).toMatch(/IfcPipeSegment "Flat".*(start|end)/);
  });

  it("writes a jogged one: its new pieces are new objects, never the file's", () => {
    const text = textOf((d) => d.pipe("Flat", [0, 0, 3_000], [6_000, 0, 3_000]));
    const { model } = importInto(hostModel(), text);
    const flat = Object.values(model.elements).find((e): e is RunSegment => e.kind === "run_segment")!;
    const jogged = edited(model, { type: "change_elevation", idPrefix: "up", segmentId: flat.id, fromMm: 2_000, elevationMm: 2_300, style: "45" });
    const added = Object.values(jogged.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id !== flat.id);
    expect(added.map((e) => e.provenance)).toEqual(added.map(() => ({ ifcSlopeAtImport: 0 })));
    // Onto the original it stops at the drain that was cut, as for any other jogged pipe.
    for (const keep of [false, true]) expect(refusal(jogged, text, keep)).toMatch(/IfcPipeSegment "Flat".*end/);
    const out = exportIfc({ model: jogged, project: { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Drains" }, timeStamp: "2026-01-01T00:00:00" });
    const pipes = readText(out.text).products.filter((p) => p.entity === "IfcPipeSegment");
    expect(pipes).toHaveLength(added.length + 1);
    expect(new Set(pipes.map((p) => p.sourceId)).size).toBe(pipes.length);
    expect(pipes.filter((p) => p.sourceId === flat.provenance?.ifcGlobalId)).toHaveLength(1);
  });

  it("takes an older import back when nothing it holds joins one", () => {
    const text = textOf((d) => { d.pipe("Steep", [0, 0, 2_000], [3_000, 0, 1_900]); d.pipe("Flat", [0, 5_000, 2_000], [3_000, 5_000, 2_000]); });
    const model = earlier(text);
    expect(Object.values(model.elements).filter((e) => e.kind === "run_segment")).toHaveLength(1);
    expect(onto(model, text)).toBe(text);
    expect(onto(withoutRecord(model), text)).toBe(text);
  });

  // What an older import holds gains a join to a flat drain that now comes in. Each answer: as is, and with keepOriginal.
  type Answer = "stops" | "same file";
  it.each<[string, (d: Drains) => void, "words" | "object", RegExp, [Answer, Answer]]>([
    ["a bend, system in a property set", bend(QUARTER), "words", /IfcPipeFitting "Bend".*ports/, ["stops", "stops"]],
    ["a bend, system object only", bend(QUARTER), "object", /IfcPipeFitting "Bend".*ports/, ["stops", "same file"]],
    ["equipment, system in a property set", equipment, "words", /IfcWasteTerminal "Floor drain"/, ["stops", "stops"]],
    ["equipment, system object only", equipment, "object", /IfcWasteTerminal "Floor drain"/, ["same file", "same file"]],
    ["a pipe with a branch, system in a property set", branch, "words", /IfcPipeSegment "Steep".*branches/, ["same file", "same file"]],
    ["a pipe with a branch, system object only", branch, "object", /IfcPipeSegment "Steep".*branches/, ["same file", "same file"]],
  ])("on an older import, %s: stops and names it, or gives the file back", (_name, draw, by, named, withRecord) => {
    const text = textOf(draw, by);
    const model = earlier(text);
    const count = (m: ModelState) => Object.values(m.elements).filter((e) => e.kind === "run_segment").length;
    expect(count(importInto(hostModel(), text).model)).toBe(count(model) + 1);
    [false, true].forEach((keep, i) => {
      if (withRecord[i] === "stops") expect(refusal(model, text, keep)).toMatch(named);
      else expect(onto(model, text, keep)).toBe(text);
      // Without the import's own record, all of them stop.
      expect(refusal(withoutRecord(model), text, keep)).toMatch(named);
    });
  });

  it("comes in a second time from a plain export, level and marked", () => {
    const { model } = importInto(hostModel(), textOf((d) => d.pipe("Flat", [0, 0, 3_000], [3_000, 0, 3_000])));
    const { text } = exportIfc({ model, project: { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Drains" }, timeStamp: "2026-01-01T00:00:00" });
    const again = Object.values(land(text).model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    expect(again.map((r) => [r.start.z, r.end.z, r.provenance?.ifcSlopeAtImport])).toEqual([[3_000, 3_000, 0]]);
  });
});
