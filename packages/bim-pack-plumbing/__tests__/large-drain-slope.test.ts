/**
 * @jest-environment node
 *
 * Drains of 8 in. and larger may lie at 1/16 in. per ft when asked (IPC Table 704.1, last row). They are still drawn at
 * 1/8, and one laid flatter than that gets a note to check the local code, not an error.
 *
 * Over 10 ft: 1/16 in. per ft falls 0.625 in. (15.875 mm), 1/8 falls 1.25 in. (31.75 mm).
 */
import { minSlopeFor, slopeInPerFt, validateModel, withUpgradePolicy, type Command, type ModelState, type RunSize, type SystemKind } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";
import { ipcMinDrainSlope } from "../src/calc/plumbing/drain-slopes";
import { drainageRules } from "../src/lint/drainage";

class Building extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const RULE = "large-drain-flat-slope";
const SIXTEENTH = 0.0625;
const EIGHTH = 0.125;
const pvc = (nominalMm: number): RunSize => ({ shape: "pipe", nominalMm, material: "pvc" });
const inch = (inches: number) => inches * 25.4;

const settings = (codeRules: Record<string, unknown>): Command =>
  ({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: codeRules as never } });
function project(codeRules?: Record<string, unknown>): Building {
  const b = new Building();
  if (codeRules) b.ok(settings(codeRules));
  return b;
}
const run = (nominalMm: number, slope?: number, systemKind: SystemKind = "sanitary"): Command => ({
  type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: pvc(nominalMm), elevationMm: -2 * FT,
  system: { id: "sys-d", kind: systemKind, name: "Drain" },
  points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }], ...(slope !== undefined ? { slopeInPerFt: slope } : {}),
});
const setSlope = (inPerFt: number): Command => ({ type: "set_slope", segmentId: "d-s1", inPerFt });
const ownSlopes = (inPerFt: number): Command => ({ type: "set_system_design", systemId: "sys-d", design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt }] } } });
const slopeOf = (m: ModelState) => {
  const s = m.elements["d-s1"];
  if (s?.kind !== "run_segment") throw new Error("no segment");
  return slopeInPerFt(s);
};
const notes = (m: ModelState) => {
  const engine = new LintEngine(drainageRules);
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === RULE);
};
const slopeErrors = (m: ModelState) => validateModel(m).map((i) => i.message).filter((t) => /drains need at least/.test(t));

describe("8 in. and larger drains at 1/16 in. per ft", () => {
  it.each([["8 in.", inch(8)], ["DN 200", 200], ["12 in.", inch(12)]])("%s is accepted at 1/16 with one note, and at 1/8 without", (_size, mm) => {
    const flat = project().ok(run(mm, SIXTEENTH));
    expect(slopeOf(flat)).toBeCloseTo(SIXTEENTH, 4);
    expect(slopeErrors(flat)).toEqual([]);
    expect(notes(flat)).toEqual([expect.objectContaining({ severity: "info", elementIds: ["d-s1"] })]);
    const usual = project().ok(run(mm, EIGHTH));
    expect([slopeErrors(usual), notes(usual)]).toEqual([[], []]);
  });

  it("is still drawn at 1/8 when no slope is given, and set back to it", () => {
    const b = project();
    expect(slopeOf(b.ok(run(inch(8))))).toBeCloseTo(EIGHTH, 4);
    expect(slopeOf(b.ok(setSlope(SIXTEENTH)))).toBeCloseTo(SIXTEENTH, 4);
    expect(slopeOf(b.ok({ type: "set_slope", segmentId: "d-s1" }))).toBeCloseTo(EIGHTH, 4);
  });

  it("is refused flatter than 1/16, drawn or set", () => {
    expect(project().try(run(inch(8), 0.06))).toMatch(/flatter than the 1\/16" per ft Drain needs for 8" pipe/);
    const b = project();
    b.ok(run(inch(8)));
    expect(b.try(setSlope(0.06))).toMatch(/flatter than the 1\/16" per ft/);
  });

  it.each([["3 in.", inch(3)], ["6 in.", inch(6)], ["DN 160", 160], ["199 mm", 199]])("%s keeps its 1/8", (_size, mm) => {
    expect(project().try(run(mm, SIXTEENTH))).toMatch(/flatter than the 1\/8" per ft/);
    expect(notes(project().ok(run(mm, EIGHTH)))).toEqual([]);
  });

  it("can't be made 6 in. while it lies at 1/16", () => {
    const b = project();
    b.ok(run(inch(8), SIXTEENTH));
    const smaller: Command = { type: "resize_stretch", idPrefix: "r", segmentIds: ["d-s1"], size: pvc(inch(6)) };
    expect(b.try(smaller)).toMatch(/6" Drain drains need at least 1\/8" per ft/);
    b.ok(setSlope(EIGHTH));
    b.ok(smaller);
  });
});

describe("what keeps its own minimum", () => {
  it.each<[SystemKind, number, RegExp]>([
    ["grease_waste", 0.25, /1\/4" per ft/],
    ["storm", EIGHTH, /1\/8" per ft/],
    ["condensate", EIGHTH, /1\/8" per ft/],
  ])("an 8 in. %s drain is refused at 1/16 and drawn at %s", (kind, least, message) => {
    expect(project().try(run(inch(8), SIXTEENTH, kind))).toMatch(message);
    const m = project().ok(run(inch(8), undefined, kind));
    expect(slopeOf(m)).toBeCloseTo(least, 4);
    expect(notes(m)).toEqual([]);
  });

  it("indirect waste is read as sanitary", () => {
    expect(notes(project().ok(run(inch(8), SIXTEENTH, "indirect_waste")))).toHaveLength(1);
  });

  it("a UPC project stays at 1/8", () => {
    expect(project({ codeBasis: "UPC 2021" }).try(run(inch(8), SIXTEENTH))).toMatch(/1\/8" per ft/);
    expect(notes(project({ codeBasis: "UPC 2021" }).ok(run(inch(8), EIGHTH)))).toEqual([]);
  });

  it("project slopes that stop below 8 in. leave it to the project's code", () => {
    const drainage = { minSlopes: [{ maxNominalIn: 4, inPerFt: 0.25 }] };
    expect(project({ codeBasis: "UPC 2021", drainage }).try(run(inch(8), SIXTEENTH))).toMatch(/1\/8" per ft/);
    expect(slopeOf(project({ codeBasis: "IPC 2021", drainage }).ok(run(inch(8), SIXTEENTH)))).toBeCloseTo(SIXTEENTH, 4);
  });

  it("project slopes that cover 8 in. are used", () => {
    expect(project({ drainage: { minSlopes: [{ maxNominalIn: 1000, inPerFt: EIGHTH }] } }).try(run(inch(8), SIXTEENTH))).toMatch(/1\/8" per ft/);
  });

  it("a system's own slopes win, steeper or flatter, and a flatter drain still gets the note", () => {
    const b = project();
    b.ok(run(inch(8)));
    b.ok(ownSlopes(EIGHTH));
    expect(b.try(setSlope(SIXTEENTH))).toMatch(/1\/8" per ft/);
    b.ok(ownSlopes(0.03));
    const m = b.ok(setSlope(0.03));
    expect(slopeErrors(m)).toEqual([]);
    expect(notes(m)).toHaveLength(1);
    // Under 1/16 the IPC's table doesn't allow it either, so the note doesn't name it.
    expect(notes(m)[0]!.message).not.toMatch(/IPC/);
  });

  it.each([[7.6, EIGHTH], [7.873, EIGHTH], [7.874, SIXTEENTH], [8, SIXTEENTH]])("routing and calculations agree at %s in.", (size, expected) => {
    expect(minSlopeFor(size, undefined)).toBe(expected);
    expect(ipcMinDrainSlope(size)).toBe(expected);
  });

  it("the kernel's own band, with no add-on asked", () => {
    expect([2.5, 3, 6, 6.299, 7.5, 7.874, 8, 48].map((n) => minSlopeFor(n, undefined))).toEqual([0.25, EIGHTH, EIGHTH, EIGHTH, EIGHTH, SIXTEENTH, SIXTEENTH, SIXTEENTH]);
  });
});

describe("a model drawn before this", () => {
  it("8 in. drains at 1/8 have no slope finding, note or other drainage finding", () => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok(run(inch(8), EIGHTH));
    const m = b.ok({ ...run(inch(10), EIGHTH), idPrefix: "e", points: [{ x: 0, y: 5 * FT }, { x: 10 * FT, y: 5 * FT }] } as Command);
    const found = () => { const engine = new LintEngine(drainageRules); engine.build(m, []); return engine.check({ config: DEFAULT_LINT_CONFIG }).map((f) => f.rule); };
    expect([validateModel(m).map((i) => i.message), found()]).toEqual([[], []]);
  });
});

describe("one note per system", () => {
  const second = (slope: number, size = inch(10)): Command => ({ ...run(size, slope), idPrefix: "e", points: [{ x: 0, y: 5 * FT }, { x: 10 * FT, y: 5 * FT }] }) as Command;

  it("lists every flat drain, the flattest first, and leaves out the steeper ones", () => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok(run(inch(8), 0.09));
    b.ok(second(SIXTEENTH));
    const m = b.ok({ ...second(EIGHTH), idPrefix: "f", points: [{ x: 0, y: 9 * FT }, { x: 10 * FT, y: 9 * FT }] } as Command);
    const found = notes(m);
    expect(found).toHaveLength(1);
    expect([...found[0]!.elementIds].sort()).toEqual(["d-s1", "e-s1"]);
    expect(found[0]!.message).toMatch(/^2 drains of 8" or larger in Drain are flatter than 1\/8" per ft; the flattest falls 1\/16" per ft\. The IPC allows it/);
  });

  it("lists the 8 flattest of a longer list, and is a new note when one it leaves out changes", () => {
    const b = project();
    const at = (i: number): Command => ({ ...run(inch(8), 0.12 - i * 0.005), idPrefix: `m${i}`, points: [{ x: 0, y: i * 5 * FT }, { x: 10 * FT, y: i * 5 * FT }] }) as Command;
    for (let i = 0; i < 10; i++) b.ok(at(i));
    const [first, ...more] = notes(b.head);
    expect(more).toEqual([]);
    expect(first!.message).toMatch(/^10 drains of 8" or larger/);
    expect([...first!.elementIds].sort()).toEqual(["m2-s1", "m3-s1", "m4-s1", "m5-s1", "m6-s1", "m7-s1", "m8-s1", "m9-s1"]);
    // m0 is the steepest, so it isn't listed, yet the finding still covers it.
    const after = notes(b.ok({ type: "set_slope", segmentId: "m0-s1", inPerFt: EIGHTH }))[0]!;
    expect([...after.elementIds].sort()).toEqual([...first!.elementIds].sort());
    expect(after.id).not.toBe(first!.id);
  });

  it("two systems get one each", () => {
    const b = project();
    b.ok(run(inch(8), SIXTEENTH));
    expect(notes(b.ok({ ...second(SIXTEENTH), system: { id: "sys-e", kind: "sanitary", name: "Other" } } as Command))).toHaveLength(2);
  });

  it("follows an edit to one pipe", () => {
    const b = project();
    b.ok(run(inch(8), SIXTEENTH));
    const before = b.ok(second(SIXTEENTH));
    const engine = new LintEngine(drainageRules);
    engine.build(before, []);
    const after = b.ok(setSlope(EIGHTH));
    engine.advance(after, ["d-s1"]);
    const found = engine.run(engine.scopeFor(["d-s1"], [], [], FT), { config: DEFAULT_LINT_CONFIG, previous: before }).filter((f) => f.rule === RULE);
    expect(found.map((f) => f.elementIds)).toEqual([["e-s1"]]);
  });

  it("does not name the IPC when one of them is flatter than its table", () => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok(run(inch(8)));
    b.ok(ownSlopes(0));
    b.ok(setSlope(SIXTEENTH));
    expect(notes(b.ok(second(0.062))).map((f) => f.message).join()).not.toMatch(/IPC/);
  });
});

describe("what the note says", () => {
  const said = (codeRules?: Record<string, unknown>, own = false, kind: SystemKind = "sanitary") => {
    const b = project(codeRules);
    b.ok(run(inch(8), undefined, kind));
    if (own) b.ok(ownSlopes(SIXTEENTH));
    return notes(b.ok(setSlope(SIXTEENTH))).map((f) => f.message).join();
  };

  it("names the IPC on an IPC project, and says so when no code is set", () => {
    expect(said({ codeBasis: "IPC 2021" })).toMatch(/falls 1\/16" per ft, flatter than 1\/8" per ft\. The IPC allows it from 8" up \(Table 704\.1\)\. Check that the local code allows it$/);
    expect(said()).toMatch(/No plumbing code is set, so the IPC's Table 704\.1 is used, .* Check that the local code allows it$/);
  });

  it.each([["UPC 2021", "sanitary"], ["Sample County Plumbing Code", "sanitary"], ["IPC 2021", "storm"]] as const)("does not name the IPC for %s, %s", (codeBasis, kind) => {
    const text = said({ codeBasis }, true, kind);
    expect(text).toMatch(/flatter than 1\/8" per ft\. Check that the local code allows it$/);
    expect(text).not.toMatch(/IPC/);
  });

  it.each([["level", 0, /is level, flatter than/], ["a hair under 1/16", 0.062, /flatter than/]] as const)("does not name the IPC for a drain that is %s", (_what, fall, text) => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok(run(inch(8)));
    b.ok(ownSlopes(0));
    const said = notes(b.ok(setSlope(fall))).map((f) => f.message).join();
    expect(said).toMatch(text);
    expect(said).not.toMatch(/IPC/);
  });

  it("speaks metric in a metric project", () => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok(run(inch(8), SIXTEENTH));
    const m: ModelState = { ...b.head, settings: { ...b.head.settings, unitSystem: "metric" } };
    const text = notes(m)[0]!.message;
    expect(text).not.toMatch(/"/);
    expect(text).toMatch(/^The DN200 PVC .* The IPC allows it from DN200 up/);
  });

  it("is given again when only the project's code changes", () => {
    const b = project({ codeBasis: "IPC 2021" });
    b.ok(run(inch(8)));
    b.ok(ownSlopes(SIXTEENTH));
    b.ok(setSlope(SIXTEENTH));
    const engine = new LintEngine(drainageRules);
    const before = b.head;
    engine.build(before, []);
    const after = b.ok(settings({ codeBasis: "UPC 2021" }));
    const changed = Object.keys(after.elements).filter((id) => after.elements[id] !== before.elements[id]);
    engine.advance(after, changed);
    const found = engine.run(engine.scopeFor(changed, [], [], 10 * FT), { config: DEFAULT_LINT_CONFIG, previous: before }).filter((f) => f.rule === RULE);
    expect(found.map((f) => f.message).join()).toMatch(/flatter than/);
    expect(found.map((f) => f.message).join()).not.toMatch(/IPC/);
  });
});
