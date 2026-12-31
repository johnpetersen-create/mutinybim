/**
 * @jest-environment node
 *
 * A duct the file draws a hair off level comes in level. Routing takes a run as level within 0.01 mm; an
 * import keeps its ends finer than that, so one that rises 0.02 mm over its whole length was refused as sloped. Up to
 * 0.1 mm of rise, both ends go to their middle height. A run the check takes already keeps its ends exactly, one that
 * rises more keeps its slope (`import-sloped-ducts.test.ts`), and pipe, conduit and cable tray are never touched. One note says how many, and the most an end moved. Where
 * setting runs level would lose, open or move anything else that comes in, whether a joint at a takeoff, a bend, or a
 * whole part of the import that landing gives up on, runs are left as drawn, so nothing is lost by it.
 *
 * Fails before the fix: the runs that rise 0.01 to 0.1 mm stay on the linked model.
 */
import { DEFAULT_SETTINGS, FITTING_FAMILY_POINT, asRevision, keptSetsCurrent, keptSetsOf, landImport, planIfcImport, validateModel, withUpgradePolicy, type BimElement, type ImportSource, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, readIfcSource } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { activePackSet } from "../../bim-kernel/src/packs/scope";
import { ALL_AS_DRAWN, SET_LEVEL, levelNearRun, levelWithoutLoss, type AsDrawn } from "../../bim-kernel/src/import/level-runs";
import { settleDropped } from "../../bim-kernel/src/import/apply";
import { planInScope } from "../../bim-kernel/src/import/plan";
import { hostModel } from "./i9-fixtures";
import { levelRunNetwork, lostBetween, movedUntouched } from "./level-run-networks";
import { READ, join, material, plan, port, segment, start, type P3 } from "./revit-mep-fixtures";

const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };
const DRAIN = { "System Classification": "Sanitary", "System Name": "Sanitary 1" };
const DUCT = { w: 400, h: 200 };
const HAIR = /a hair off level/;
const empty = (): ModelState => ({ modelId: "level", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const land = (records: readonly BimElement[], into: ModelState = hostModel()) => withUpgradePolicy(() => true, () => landImport(into, records));
const segments = (model: ModelState) => Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
const notes = (p: { report: { notes: readonly string[] } }) => p.report.notes.filter((n) => HAIR.test(n));

function ducts(pieces: readonly (readonly [P3, P3])[]) {
  const t = start();
  const made = pieces.map(([a, b], i) => segment(t, "IFCDUCTSEGMENT", `Duct ${i}`, a, b, DUCT));
  t.pset("Mechanical", made.map((m) => m.id), SUPPLY);
  const p = plan(t);
  const landed = land(p.records);
  return { p, landed, runs: segments(landed.model), planned: p.records.filter((r): r is RunSegment => r.kind === "run_segment") };
}

type Text = ReturnType<typeof start>;
const SMALL = { r: 75 };
const TINY = { r: 50 };
const duct = (t: Text, name: string, a: P3, b: P3, section: Parameters<typeof segment>[5] = DUCT) => segment(t, "IFCDUCTSEGMENT", name, a, b, section);
const fittings = (model: ModelState) => Object.values(model.elements).filter((e): e is RunFitting => e.kind === "run_fitting");

/** An elbow with two openings that say no place, as Revit's IFC2X3 export writes them, joined to two ducts' ends. */
function elbow(t: Text, at: P3, one: number, two: number): number {
  const id = t.product("Level 1", "IFCDUCTFITTING", "Elbow", [0, 0, 0], t.body([t.extrude(t.rect(320, 320), 200, t.axis3(at))]), "$");
  for (const [i, end] of [one, two].entries()) {
    const own = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Port ${i}',$,$,$,$,.SOURCEANDSINK.`);
    t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${own},#${id}`);
    join(t, end, own);
  }
  return id;
}

/** A takeoff from the side or the top of `host` to the end `branch`, a box `h` high standing on `at`, with openings that say no place. */
function takeoff(t: Text, at: P3, host: number, branch: number, h = 50): number {
  const id = t.product("Level 1", "IFCDUCTFITTING", "Takeoff", [0, 0, 0], t.body([t.extrude(h === 50 ? t.rect(150, 150) : t.rect(150, 50), h, t.axis3(at))]), "$");
  const port = (owner: number) => {
    const own = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Port',$,$,$,$,.SOURCEANDSINK.`);
    t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${own},#${owner}`);
    return own;
  };
  join(t, port(host), port(id));
  join(t, branch, port(id));
  return id;
}

/** The file landed in a project with this join tolerance; `at`: the run it draws under a name, when it came in. */
function landWith(t: Text, members: readonly number[], connectorToleranceMm: number) {
  t.pset("Mechanical", members, SUPPLY);
  const base = hostModel();
  const host = { ...base, settings: { ...base.settings, connectorToleranceMm } };
  const source = readIfcSource(t.text(), READ);
  const p = planIfcImport(source, { model: host, ...READ });
  const landed = land(p.records, host);
  expect(validateModel(landed.model)).toEqual([]);
  const at = (name: string) => segments(landed.model).find((r) => r.id === p.converted.get(source.products.find((x) => x.name === name)!.sourceId));
  return { p, landed, at };
}

describe("runs drawn a hair off level", () => {
  it.each([0.0101, 0.02, 0.05, 0.0999])("brings in a duct that rises %d mm level, at its middle height", (rise) => {
    const { p, landed, runs } = ducts([[[0, 0, 3000], [3000, 0, 3000 + rise]]]);
    expect(landed.dropped).toEqual([]);
    expect(runs).toHaveLength(1);
    const [r] = runs as [RunSegment];
    expect(r.start.z).toBe(r.end.z);
    expect(r.start.z).toBeCloseTo(3000 + rise / 2, 5);
    expect([r.start.x, r.end.x]).toEqual([expect.closeTo(0, 5), expect.closeTo(3000, 5)]);
    expect(validateModel(landed.model)).toEqual([]);
    expect(notes(p)).toHaveLength(1);
  });

  it.each([1000, 3000, 10000])("applies the inclusive 0.1 mm limit at elevation %d", (z) => {
    const atLimit = ducts([[[0, 0, z], [3000, 0, z + 0.1]]]);
    expect(atLimit.runs).toHaveLength(1);
    expect(atLimit.runs[0]?.start.z).toBeCloseTo(z + 0.05, 6);
    expect(atLimit.runs[0]?.end.z).toBe(atLimit.runs[0]?.start.z);
    const over = ducts([[[0, 0, z], [3000, 0, z + 0.100001]]]);
    // It comes in as drawn.
    expect(over.runs.map((r) => [r.start.z, r.end.z])).toEqual([[z, expect.closeTo(z + 0.100001, 7)]]);
    expect(notes(over.p)).toEqual([]);
  });

  it.each([0, 0.08])("keeps source quantities as history only if levelling changed the duct, rise %s", (rise) => {
    const t = start();
    const { id } = duct(t, "A", [0, 0, 3000], [2500, 0, 3000 + rise]);
    t.pset("Mechanical", [id], SUPPLY);
    t.pset("Tracking", [id], { Reference: "Duct A" });
    const length = t.add("IFCQUANTITYLENGTH", "'Length',$,$," + (rise ? String(Math.hypot(2500, rise)) : "2500.") + ",$");
    const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_DuctSegmentBaseQuantities',$,$,(#${length})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${set}`);
    const { model } = land(plan(t).records);
    const [run] = segments(model);
    if (!run) throw new Error("Duct did not land");
    expect(run.start.z).toBe(run.end.z);
    expect(keptSetsOf(run, model.elements).map((s) => s.name)).toContain("Qto_DuctSegmentBaseQuantities");
    expect(keptSetsCurrent(run, model.elements)).toBe(rise === 0);
    const out = exportIfc({ model, project: { id: "test", name: "Duct" }, timeStamp: "2026-12-20T00:00:00" });
    const back = readIfcSource(out.text, READ).products.find((item) => item.entity === "IfcDuctSegment");
    expect(back?.runLength).toBe(2500);
    expect(back?.properties.Tracking?.Reference).toBe("Duct A");
  });

  it("keeps the quantities of a duct left at its slope current, beside one set level in the same file", () => {
    const t = start();
    const alone = duct(t, "Alone", [0, 9000, 3000], [2500, 9000, 3000.08]);
    const sloped = duct(t, "Sloped", [0, 12000, 3000], [2500, 12000, 3052]);
    // Set level on its own, and put back as drawn in a later round: level, it would lose the riser on it.
    const trunk = duct(t, "Trunk", [0, 0, 3000], [5000, 0, 3000.09]);
    const riser = duct(t, "Riser", [4500, 0, 3150.081], [4500, 0, 4500], SMALL);
    const tap = takeoff(t, [4500, 0, 3100.081], trunk.id, riser.ports[0]!);
    for (const [id, length] of [[alone.id, Math.hypot(2500, 0.08)], [sloped.id, Math.hypot(2500, 52)], [trunk.id, Math.hypot(5000, 0.09)]] as const) {
      const quantity = t.add("IFCQUANTITYLENGTH", `'Length',$,$,${length},$`);
      const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_DuctSegmentBaseQuantities',$,$,(#${quantity})`);
      t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${set}`);
    }
    const { p, at, landed } = landWith(t, [alone.id, sloped.id, trunk.id, riser.id, tap], 0.025);
    const read = (name: string) => {
      const run = at(name)!;
      return { rise: Math.round((run.end.z - run.start.z) * 100) / 100, kept: keptSetsOf(run, landed.model.elements).some((s) => s.name === "Qto_DuctSegmentBaseQuantities"), current: keptSetsCurrent(run, landed.model.elements) };
    };
    expect({ alone: read("Alone"), sloped: read("Sloped"), trunk: read("Trunk") }).toEqual({
      alone: { rise: 0, kept: true, current: false }, sloped: { rise: 52, kept: true, current: true }, trunk: { rise: 0.09, kept: true, current: true },
    });
    expect(notes(p)).toEqual([expect.stringMatching(/^1 run .* left as drawn/), expect.stringMatching(/^1 duct .* set level/)]);
  });

  it("keeps the ends of a duct the level check takes already exactly as read, and says nothing", () => {
    const { p, runs } = ducts([[[0, 0, 3000], [3000, 0, 3000.005]], [[0, 5000, 3000], [3000, 5000, 3000]]]);
    expect(runs.map((r) => [r.start.z, r.end.z])).toEqual([[3000, expect.closeTo(3000.005, 6)], [3000, 3000]]);
    expect(notes(p)).toEqual([]);
  });

  it("leaves a duct that slopes at its slope: more than 0.1 mm of rise, or a very short one that leans a degree", () => {
    const { p, landed, runs } = ducts([[[0, 0, 3000], [3000, 0, 3000.11]], [[0, 5000, 3000], [3000, 5000, 3030]]]);
    expect(landed.dropped).toEqual([]);
    expect(runs.map((r) => r.end.z - r.start.z)).toEqual([expect.closeTo(0.11, 5), expect.closeTo(30, 5)]);
    expect(notes(p)).toEqual([]);
    const short = ducts([[[0, 0, 3000], [5, 0, 3000.0999]]]);
    expect(short.planned.every((r) => r.start.z !== r.end.z)).toBe(true);
  });

  it("levels a duct before a bend draws it on, so the bend's reach doesn't turn 0.09 mm of rise into 0.13", () => {
    const t = start();
    // The first rises 0.09 over 700 and stops 300 short of the corner, so its line is 0.13 up there: more than the
    // limit for a duct as read.
    const a = duct(t, "West", [0, 0, 3000], [700, 0, 3000.09]);
    const b = duct(t, "North", [1000, 300, 3000.1], [1000, 3000, 3000.1]);
    const e = elbow(t, [850, 150, 2900], a.ports[1]!, b.ports[0]!);
    const { p, landed, at } = landWith(t, [a.id, b.id, e], 0.5);
    expect(landed.dropped).toEqual([]);
    const west = at("West");
    expect(west).toMatchObject({ end: { x: expect.closeTo(1000, 3) } });
    expect(west?.start.z).toBe(west?.end.z);
    expect(fittings(landed.model)).toHaveLength(1);
    expect(notes(p)).toHaveLength(1);
  });

  it.each([
    // The takeoff sits near the high end, where setting the trunk level lowers it 0.036.
    { tolerance: 0.04, joined: true },
    { tolerance: 0.03, joined: false },
  ])("keeps the riser on a takeoff whose joint only just meets, with a join tolerance of $tolerance mm", ({ tolerance, joined }) => {
    const t = start();
    const trunk = duct(t, "Trunk", [0, 0, 3000], [5000, 0, 3000.09]);
    const riser = duct(t, "Riser", [4500, 0, 3150.081], [4500, 0, 4500], SMALL);
    const tap = takeoff(t, [4500, 0, 3100.081], trunk.id, riser.ports[0]!);
    const { p, at, landed } = landWith(t, [trunk.id, riser.id, tap], tolerance);
    expect(at("Riser")).toBeDefined();
    // Left as drawn, it leans a hair and takes no branch.
    expect(at("Trunk")?.start.z === at("Trunk")?.end.z).toBe(joined);
    expect(at("Trunk")?.branches).toHaveLength(joined ? 1 : 0);
    expect(at("Riser")?.links.start?.elementId).toBe(joined ? fittings(landed.model)[0]!.id : undefined);
    expect(notes(p)).toEqual([expect.stringMatching(joined ? /set level/ : /^1 run the file draws a hair off level was left as drawn/)]);
  });

  it.each([false, true])("checks two levelled ducts at one takeoff together, and leaves both as drawn when one has to be (%s)", (tight) => {
    const t = start();
    // Level, the trunk and its branch meet. As drawn, the branch starts 0.036 above the level trunk.
    const trunk = duct(t, "Trunk", [0, 0, 3000], [5000, 0, 3000.09]);
    const branch = duct(t, "Branch", [4500, 250, 3000.081], [4500, 5000, 3000.009], SMALL);
    const members = [trunk.id, branch.id, takeoff(t, [4500, 225, 2925], trunk.id, branch.ports[0]!, 150)];
    if (tight) {
      // A riser near the branch's low end, which setting the branch level would lift 0.028 into.
      const riser = duct(t, "Riser", [4500, 4500, 3125.0166], [4500, 4500, 4500], TINY);
      members.push(riser.id, takeoff(t, [4500, 4500, 3075.0166], branch.id, riser.ports[0]!));
    }
    const { p, at } = landWith(t, members, 0.025);
    if (tight) {
      // The riser comes in, as it does when nothing is set level. Left as drawn, the branch misses its takeoff on a level
      // trunk, and landing would set both aside. So the trunk stays as drawn too, and all three come in.
      expect(at("Riser")).toBeDefined();
      expect(at("Branch")!.start.z - at("Branch")!.end.z).toBeCloseTo(0.072, 5);
      expect(at("Trunk")!.end.z - at("Trunk")!.start.z).toBeCloseTo(0.09, 5);
      expect(notes(p)).toEqual([expect.stringMatching(/^2 runs the file draws a hair off level were left as drawn/)]);
    } else {
      expect(at("Trunk")?.branches).toHaveLength(1);
      expect(at("Branch")?.links.start?.elementId).toBe(at("Trunk")?.branches[0]);
      for (const name of ["Trunk", "Branch"]) expect(at(name)?.start.z).toBe(at(name)?.end.z);
    }
  });

  it("keeps both of two ducts end to end when levelling one takes their joint past the join tolerance: the joint is left open", () => {
    const t = start();
    const a = duct(t, "First", [0, 0, 3000], [3000, 0, 3000.09]);
    // 0.02 above the first one's end as drawn, 0.065 above it once level.
    const b = duct(t, "Second", [3000, 0, 3000.11], [6000, 0, 3000.11]);
    join(t, a.ports[1]!, b.ports[0]!);
    const { p, landed, at } = landWith(t, [a.id, b.id], 0.05);
    expect(landed.dropped).toEqual([]);
    expect([at("First")?.links.end, at("Second")?.links.start]).toEqual([undefined, undefined]);
    expect(p.report.notes.join()).toContain("their ends don't meet where the file joins them");
  });

  it("never touches pipe: a drain and a supply that rise 0.05 mm keep their ends", () => {
    for (const [system, name] of [[DRAIN, "PVC"], [{ "System Classification": "Domestic Cold Water", "System Name": "Cold 1" }, "Copper"]] as const) {
      const t = start();
      const made = segment(t, "IFCPIPESEGMENT", "Pipe", [0, 0, 3000], [3000, 0, 3000.05], { r: 22.225 / 2 });
      t.pset("Mechanical", [made.id], system);
      material(t, name, [made.id]);
      const p = plan(t);
      for (const r of p.records) if (r.kind === "run_segment") expect(r.end.z - r.start.z).toBeCloseTo(0.05, 5);
      expect(notes(p)).toEqual([]);
    }
  });
});

describe("what the import says of them", () => {
  it("counts one, or several, in one line with the most an end moved, and only those that came in", () => {
    expect(notes(ducts([[[0, 0, 3000], [3000, 0, 3000.02]]]).p)).toEqual(['1 duct the file draws a hair off level was set level; no end moved more than 0.01"']);
    const t = start();
    const made = [0.02, 0.09, 0].map((rise, i) => segment(t, "IFCDUCTSEGMENT", `Duct ${i}`, [0, i * 2000, 3000], [3000, i * 2000, 3000 + rise], DUCT));
    // No system, so it stays on the linked model and isn't counted.
    segment(t, "IFCDUCTSEGMENT", "No system", [0, 9000, 3000], [3000, 9000, 3000.05], DUCT);
    t.pset("Mechanical", made.map((m) => m.id), SUPPLY);
    expect(notes(plan(t))).toEqual(['2 ducts the file draws a hair off level were set level; no end moved more than 0.01"']);
  });
});

/** The file as read, with the far end of every piece of a run that lies along x `rise` higher. */
function tilt(source: ImportSource, rise: number): ImportSource {
  return {
    ...source,
    products: source.products.map((p) => {
      if (!p.geometry.extrusions.length || !p.entity.endsWith("Segment")) return p;
      return { ...p, geometry: { ...p.geometry, extrusions: p.geometry.extrusions.map((e) => ({ ...e, along: { ...e.along, z: e.along.z + (e.along.x < 0 ? -rise : rise) } })) } };
    }),
  };
}

const CONDUIT = { type: "route_run", levelId: "lvl", domain: "conduit", size: { shape: "conduit", tradeSizeMm: 25.4, conduitType: "emt" }, elevationMm: 2100, system: { id: "s", kind: "power", name: "Power" } } as const;

/** A model drawn here, written to a file and read again. */
function throughFile(model: ModelState): ImportSource {
  const out = exportIfc({ model, project: { id: "5e1f0c2a-7b44-4d0e-9a63-2c8b1d7e4f10", name: "Synthetic" }, timeStamp: "2026-12-02T00:00:00" });
  return readIfcSource(out.text, { sourceId: "rt", label: "Round trip", disciplines: ["electrical"] });
}

describe("conduit stays as the file draws it", () => {
  function level(): Log {
    const m = new Log(empty());
    m.ok({ type: "create_level", levelId: "lvl", name: "Level", elevationMm: 0 });
    return m;
  }

  it("refuses a conduit that rises 0.05 mm, as before", () => {
    const m = level();
    m.ok({ ...CONDUIT, idPrefix: "c", points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }] });
    const p = planIfcImport(tilt(throughFile(m.head), 0.05), { model: empty(), referenceId: "ref", sourceKey: "rt" });
    const landed = land(p.records, empty());
    expect(p.records.filter((r) => r.kind === "run_segment")).toHaveLength(1);
    expect(segments(landed.model)).toEqual([]);
    expect(landed.dropped.map((d) => d.reason)).toEqual([expect.stringMatching(/isn't level/)]);
    expect(notes(p)).toEqual([]);
  });

  it("isn't joined into a path that turns too far by setting it level, which would lose the whole import", () => {
    const m = level();
    // Two paths of three 90° bends each, the second running straight on from the first.
    m.ok({ ...CONDUIT, idPrefix: "a", points: [{ x: 0, y: 0 }, { x: -3000, y: 0 }, { x: -3000, y: 3000 }, { x: 4000, y: 3000 }, { x: 4000, y: 6000 }] });
    m.ok({ ...CONDUIT, idPrefix: "b", points: [{ x: 4000, y: 6010 }, { x: 4000, y: 9000 }, { x: 8000, y: 9000 }, { x: 8000, y: 5000 }, { x: 12000, y: 5000 }] });
    const runs = segments(m.head);
    const last = runs.find((r) => r.end.x === 4000 && Math.abs(r.end.y - 6000) < 0.01)!;
    const first = runs.find((r) => Math.abs(r.start.y - 6010) < 0.01)!;
    // The first path's last run falls 0.09 and the second path lies 0.44 higher: 0.53 apart, 0.485 were the run level.
    const up = <P extends { readonly z: number }>(at: P): P => ({ ...at, z: at.z + 0.44 });
    const elements: Record<string, BimElement> = { ...m.head.elements };
    for (const e of Object.values(m.head.elements)) {
      if (!e.id.startsWith("b")) continue;
      if (e.kind === "run_segment") elements[e.id] = { ...e, start: up(e.start), end: up(e.end) };
      if (e.kind === "run_fitting") elements[e.id] = { ...e, position: up(e.position), ports: e.ports.map((q) => ({ ...q, position: up(q.position) })) };
    }
    elements[last.id] = { ...last, end: { ...last.end, z: last.end.z - 0.09 }, links: { ...last.links, end: { elementId: first.id, port: "start" } } };
    elements[first.id] = { ...first, start: { ...up(first.start), y: 6000 }, end: up(first.end), links: { ...first.links, start: { elementId: last.id, port: "end" } } };
    const p = planIfcImport(throughFile({ ...m.head, elements }), { model: empty(), referenceId: "ref", sourceKey: "rt" });
    const landed = land(p.records, empty());
    const isRun = (e: BimElement) => e.kind === "run_segment" || e.kind === "run_fitting";
    expect([p.records.filter(isRun).length, Object.values(landed.model.elements).filter(isRun).length]).toEqual([14, 13]);
    expect(notes(p)).toEqual([]);
  });
});

it("meets no limit on a path's turns and no trap's rule: only other trades' fittings have them", () => {
  const rows = activePackSet().items(FITTING_FAMILY_POINT);
  const limited = rows.filter((row) => row.runTurnLimit || row.family.pipe?.form === "trap");
  // Both rules are in force here.
  expect(new Set(limited.map((row) => row.family.domain))).toEqual(new Set(["conduit", "pipe"]));
});

/** A file planned as `planIfcImport` does, with how often that took. */
function planned(source: ImportSource, model: ModelState) {
  let rounds = 0;
  const round = (asDrawn: AsDrawn) => {
    rounds++;
    return planInScope(source, { model, ...READ }, asDrawn);
  };
  const made = levelWithoutLoss(model, round);
  return { ...made, rounds };
}

it("plans a file once with no such run, and twice when nothing is lost", () => {
  for (const [rise, rounds] of [[0, 1], [0.05, 2]] as const) {
    const t = start();
    t.pset("Mechanical", [duct(t, "Duct", [0, 0, 3000], [4000, 0, 3000 + rise]).id], SUPPLY);
    expect(planned(readIfcSource(t.text(), READ), hostModel()).rounds).toBe(rounds);
  }
});

it("keeps a bend its duct would be levelled away from", () => {
  const t = start();
  // As drawn the two ducts end 0.925 apart at the bend, near enough to read it; with West set level, 1.105.
  const west = duct(t, "West", [500, 0, 3000], [700, 0, 3000.09]);
  const north = duct(t, "North", [1000, 300, 3001.15], [1000, 3000, 3001.15]);
  const { p, at, landed } = landWith(t, [west.id, north.id, elbow(t, [850, 150, 2900], west.ports[1]!, north.ports[0]!)], 0.5);
  expect(at("North")?.links.start?.elementId).toBe(fittings(landed.model)[0]?.id);
  expect(at("North")?.start).toEqual({ x: 1000, y: 0, z: 3001.15 });
  expect(at("West")!.end.z - at("West")!.start.z).toBeGreaterThan(0.09);
  expect(notes(p)).toEqual([expect.stringMatching(/^1 run the file draws a hair off level was left as drawn, because setting such runs level would have lost/)]);
});

describe("a chain of takeoffs that landing refuses one after another", () => {
  /** A trunk that rises 0.05, with `count` branches each off the side of the one before, too near its end; and 20 ducts of their own. */
  function chain(count: number) {
    const t = start();
    const z = 3000.025;
    const trunk = duct(t, "Trunk", [0, 0, 3000], [5000, 0, 3000.05]);
    const members = [trunk.id];
    const branches: readonly (readonly [P3, P3, number])[] = [
      [[4800, 250, z], [4800, 2250, z], 75], [[4925, 520, z], [6925, 520, z], 55], [[5195, 625, z], [5195, 2625, z], 38], [[5283, 895, z], [7283, 895, z], 25],
    ];
    let host = trunk.id;
    for (const [i, [a, b, r]] of branches.slice(0, count).entries()) {
      const run = duct(t, `Branch ${i + 1}`, a, b, { r });
      const back = i % 2 === 0;
      const body = t.extrude(back ? t.rect(r * 2, 50) : t.rect(50, r * 2), r * 2, t.axis3([a[0] - (back ? 0 : 25), a[1] - (back ? 25 : 0), z - r]));
      const id = t.product("Level 1", "IFCDUCTFITTING", `Takeoff ${i + 1}`, [0, 0, 0], t.body([body]), "$");
      const port = (owner: number) => {
        const own = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Port',$,$,$,$,.SOURCEANDSINK.`);
        t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${own},#${owner}`);
        return own;
      };
      join(t, port(host), port(id));
      join(t, run.ports[0]!, port(id));
      members.push(run.id, id);
      host = run.id;
    }
    for (let i = 0; i < 20; i++) members.push(duct(t, `Alone ${i}`, [0, 9000 + i * 1000, 3000], [3000, 9000 + i * 1000, 3000]).id);
    t.pset("Mechanical", members, SUPPLY);
    const base = hostModel();
    const model = { ...base, settings: { ...base.settings, connectorToleranceMm: 0.5 } };
    const source = readIfcSource(t.text(), READ);
    const landed = (records: readonly BimElement[]) => Object.values(land(records, model).model.elements).filter((e) => e.kind === "run_segment" || e.kind === "run_fitting").length;
    const p = planIfcImport(source, { model, ...READ });
    return { p, now: landed(p.records), drawn: landed(planInScope(source, { model, ...READ }, ALL_AS_DRAWN).records), level: landed(planInScope(source, { model, ...READ }, SET_LEVEL).records) };
  }

  it("leaves the trunk as drawn when setting it level needs more rounds than landing takes, which would lose everything", () => {
    const { p, now, drawn, level } = chain(4);
    // Set level whatever it costs, the whole import comes in empty.
    expect({ now, drawn, level }).toEqual({ now: 25, drawn: 25, level: 0 });
    expect(notes(p)).toEqual([expect.stringMatching(/^1 run the file draws a hair off level was left as drawn/)]);
  });

  it("sets the trunk level, and brings it in too, when landing's last round is enough", () => {
    const { p, now, drawn, level } = chain(3);
    expect({ now, drawn, level }).toEqual({ now: 24, drawn: 24, level: 24 });
    expect(notes(p)).toEqual([expect.stringMatching(/^1 duct the file draws a hair off level was set level/)]);
  });
});

it("sets a duct level at a join tolerance of 0, though a duct at an angle elsewhere works out a rounding away from itself", () => {
  const t = start();
  const members = [duct(t, "Alone", [0, 0, 3000], [3000, 0, 3000.05]).id];
  // Lines whose own ends lie up to a few billionths of a millimetre off them, as computed.
  for (let i = 1; i <= 8; i++) members.push(duct(t, `Angled ${i}`, [0, i * 9000, 3000], [2000.123 + i * 77.7, i * 9000 + 2000.123 + i * 77.7, 3000], SMALL).id);
  const { p, at } = landWith(t, members, 0);
  expect(at("Alone")?.start.z).toBe(at("Alone")?.end.z);
  expect(notes(p)).toEqual([expect.stringMatching(/^1 duct the file draws a hair off level was set level/)]);
});

it("doesn't blame levelling for a joint that is broken as the file draws it", () => {
  const t = start();
  const trunk = duct(t, "Trunk", [0, 0, 3000], [5000, 0, 3000.05]);
  // Level as read, and drawn on to the trunk by its takeoff: further along its own line it would rise 0.0123.
  const branch = duct(t, "Branch", [2500, 250, 3000.025], [2500, 1250, 3000.0348], SMALL);
  const side = takeoff(t, [2500, 225, 2925], trunk.id, branch.ports[0]!, 150);
  // A tap whose riser starts 0.8 off its opening, past the 0.5 tolerance.
  const riser = duct(t, "Riser", [2500, 900, 3075.8314], [2500, 900, 4500], TINY);
  const tap = t.product("Level 1", "IFCDUCTFITTING", "Tap", [0, 0, 0], t.body([t.extrude(t.rect(100, 100), 0.8, t.axis3([2500, 900, 3075.0314]))]), ".JUNCTION.");
  join(t, port(t, branch.id, "Side", [2500, 900, 3075.0314], [0, 0, 1]), port(t, tap, "In", [2500, 900, 3075.0314], [0, 0, -1]));
  join(t, riser.ports[0]!, port(t, tap, "Out", [2500, 900, 3075.8314], [0, 0, 1]));
  const { p, at } = landWith(t, [trunk.id, branch.id, riser.id, side, tap], 0.5);
  expect(at("Trunk")?.branches).toHaveLength(1);
  expect(at("Branch")?.links.start?.elementId).toBe(at("Trunk")?.branches[0]);
  expect(notes(p)).toEqual([expect.stringMatching(/^2 ducts the file draws a hair off level were set level/)]);
});

it.each([0, 30])("loses, opens and moves nothing that comes in with every run as drawn, in made-up networks near the limits starting at seed %d", (firstSeed) => {
  const base = hostModel();
  let [more, leftDrawn, most] = [0, 0, 0];
  for (let seed = firstSeed; seed < firstSeed + 30; seed++) {
    const { text, toleranceMm } = levelRunNetwork(seed);
    const model = { ...base, settings: { ...base.settings, connectorToleranceMm: toleranceMm } };
    const source = readIfcSource(text, READ);
    const { plan, levelled, rounds } = planned(source, model);
    // With every run as drawn, but for those set level, which aren't held to how they lean as drawn.
    const drawn = planInScope(source, { model, ...READ }, ALL_AS_DRAWN).records;
    const first = planInScope(source, { model, ...READ }, SET_LEVEL).levelled;
    const leaning = new Set(drawn.filter((r) => r.kind === "run_segment" && first.has(r.id) && Math.abs(r.end.z - r.start.z) >= 0.01).map((r) => r.id));
    const had = land(settleDropped(drawn, leaning).kept, model).model.elements;
    const allDrawn = land(drawn, model).model.elements;
    const now = land(plan.records, model).model.elements;
    expect({ seed, lost: lostBetween(had, now, Math.min(toleranceMm, 1)) }).toEqual({ seed, lost: [] });
    // One set level still comes in, joined some other way or not.
    expect({ seed, gone: [...leaning].filter((id) => allDrawn[id] && !now[id]) }).toEqual({ seed, gone: [] });
    most = Math.max(most, rounds);
    expect({ seed, moved: movedUntouched(had, now, new Set(levelled.keys())) }).toEqual({ seed, moved: [] });
    if (Object.keys(now).length > Object.keys(had).length) more++;
    if (notes(plan).some((n) => /left as drawn/.test(n))) leftDrawn++;
    // It is what the import itself plans.
    if (seed < firstSeed + 5) expect(planIfcImport(source, { model, ...READ }).records).toEqual(plan.records);
  }
  // The networks do put both rules to work.
  expect(more).toBeGreaterThan(15);
  expect(leftDrawn).toBeGreaterThan(1);
  // Once more than the two plans it compares, or twice, and then it stops.
  expect([3, 4]).toContain(most);
}, 60_000);

it("leaves a cable tray as drawn: its import matches exact faces", () => {
  const m = new Log(empty());
  m.ok({ type: "create_level", levelId: "lvl", name: "Level", elevationMm: 0 });
  m.ok({ type: "route_run", idPrefix: "t", levelId: "lvl", domain: "profile", size: { shape: "rect", width: 450, height: 100, openWallMm: 2 }, elevationMm: 2100, system: { id: "s", kind: "electrical.data_tray", name: "Tray" }, points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }] });
  const out = exportIfc({ model: m.head, project: { id: "synthetic-tray", name: "Synthetic" }, timeStamp: "2026-12-02T00:00:00" });
  const source = readIfcSource(out.text, { sourceId: "rt", label: "Round trip", disciplines: ["electrical"] });
  const [run] = Object.values(m.head.elements).filter((e): e is RunSegment => e.kind === "run_segment");
  // The same rise sets a duct of its size level.
  const raised = { ...run!, end: { ...run!.end, z: run!.end.z + 0.05 } };
  expect([levelNearRun(raised), levelNearRun({ ...raised, domain: "duct" })]).toEqual([null, expect.anything()]);
  // Its line comes from the ports on its two faces, so the far one is raised with the body.
  const raise = (from: ImportSource, rise: number): ImportSource => ({
    ...from, products: from.products.map((x) => ({ ...x, ports: x.ports.map((q) => (q.position && q.position.x > 1000 ? { ...q, position: { ...q.position, z: q.position.z + rise } } : q)) })),
  });
  const planTilted = (rise: number) => planIfcImport(raise(tilt(source, rise), rise), { model: empty(), referenceId: "ref", sourceKey: "rt" });
  expect(segments(land(planTilted(0).records, empty()).model)).toHaveLength(1);
  const p = planTilted(0.05);
  expect(notes(p)).toEqual([]);
  const [tray] = p.records.filter((r): r is RunSegment => r.kind === "run_segment");
  expect(Math.abs(tray!.end.z - tray!.start.z)).toBeCloseTo(0.05, 5);
});
