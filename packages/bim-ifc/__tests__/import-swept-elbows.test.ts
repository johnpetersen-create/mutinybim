/**
 * @jest-environment node
 *
 * An elbow drawn as one round section swept along one arc, whose surface isn't read, comes in when that arc runs from
 * one of its openings to the other: its ends on the pipes' ends, facing along them, turning as they turn, at their
 * size. An arc drawn anywhere else, or cut, stays linked. It can't have a third opening to miss.
 *
 * Fails before the change: every such elbow stayed linked.
 */
import { mitredTube } from "@permitzip/bim-first-party/seed";
import { keptSetsCurrent, keptSetsOf, landImport, pipeSpec, validateModel, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, exportIfcOntoBase, importIfc } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostModel, type IfcText } from "./i9-fixtures";
import { all, importInto } from "./record-fixtures";
import { READ, join, linkedReasons, material, plan, port, segment, start, type P3 } from "./revit-mep-fixtures";

const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };
const NOT_READ = "it is a kind of fitting that isn't read from the file yet";

const segments = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment");
const fittings = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunFitting => r.kind === "run_fitting");
const plus = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

interface Arc {
  readonly r?: number;
  readonly bend?: number;
  readonly profile?: number;
  /** Where on its circle it starts and stops, degrees. */
  readonly from?: number;
  readonly to?: number;
  readonly forward?: boolean;
  /** The solid's own position; the circle's middle. */
  readonly position?: number;
  readonly middle?: readonly [number, number];
  /** StartParam and EndParam, as written. */
  readonly trims?: string;
  /** Angles written in degrees (the file says so: `inDegrees`), not radians. */
  readonly degrees?: boolean;
}

/** One round section swept along an arc. As it comes: a quarter turn, in at (-bend, 0), out at (0, bend), its corner at the origin. */
function arc(t: IfcText, a: Arc = {}): number {
  const { r = 100, bend = 150, from = 270, to = 360, forward = true, trims = "$,$" } = a;
  const circle = t.add("IFCCIRCLE", `#${t.axis2(a.middle ?? [-bend, bend])},${bend.toFixed(6)}`);
  const at = (deg: number) => `(IFCPARAMETERVALUE(${(a.degrees ? deg : (deg * Math.PI) / 180).toFixed(14)}))`;
  const path = t.add("IFCTRIMMEDCURVE", `#${circle},${at(from)},${at(to)},.${forward ? "T" : "F"}.,.PARAMETER.`);
  return t.add("IFCSURFACECURVESWEPTAREASOLID", `#${a.profile ?? t.circle(r)},${a.position ? `#${a.position}` : "$"},#${path},${trims},#${t.add("IFCPLANE", `#${t.axis3([0, 0, 0])}`)}`);
}

interface Elbow {
  readonly r?: number;
  readonly bend?: number;
  /** The items of its body. */
  readonly body?: (t: IfcText) => readonly number[];
  /** Its openings: where, from the corner, and the way each faces. */
  readonly openings?: readonly (readonly [P3 | null, P3])[];
}

/** An elbow at `corner`, in from -x and out to +y, with an opening at each end. */
function elbow(t: IfcText, corner: P3, e: Elbow = {}) {
  const { r = 100, bend = 150 } = e;
  const items = e.body?.(t) ?? [arc(t, { r, bend })];
  const id = t.product("Level 1", "IFCDUCTFITTING", "Bend", corner, t.body(items, "Body", "AdvancedSweptSolid"), "$");
  t.pset("Mechanical", [id], SUPPLY);
  const openings = e.openings ?? [[[-bend, 0, 0], [-1, 0, 0]], [[0, bend, 0], [0, 1, 0]]];
  return { id, ports: openings.map(([at, way], i) => port(t, id, `Port ${i + 1}`, at && plus(corner, at), way)) };
}

function duct(t: IfcText, name: string, a: P3, b: P3, r = 100) {
  const d = segment(t, "IFCDUCTSEGMENT", name, a, b, { r });
  t.pset("Mechanical", [d.id], SUPPLY);
  return d;
}

/** Two ducts and the elbow between them. */
function corner(e: Elbow = {}, t = start(), at: P3 = [1000, 0, 3000]): IfcText {
  const { r = 100, bend = 150 } = e;
  const a = duct(t, "A", plus(at, [-1000, 0, 0]), plus(at, [-bend, 0, 0]), r);
  const b = duct(t, "B", plus(at, [0, bend, 0]), plus(at, [0, 1000, 0]), r);
  const f = elbow(t, at, e);
  join(t, a.ports[1]!, f.ports[0]!);
  join(t, f.ports[1]!, b.ports[0]!);
  return t;
}

const met = (p: ReturnType<typeof plan>) => ({ kinds: fittings(p).map((f) => [f.fittingType, f.position]), ends: segments(p).map((s) => [s.start, s.end]) });
const AT = { x: 1000, y: 0, z: 3000 };
const MET = { kinds: [["elbow", AT]], ends: [[{ x: 0, y: 0, z: 3000 }, AT], [AT, { x: 1000, y: 1000, z: 3000 }]] };

const hollow = (t: IfcText, wall: number) => t.add("IFCCIRCLEHOLLOWPROFILEDEF", `.AREA.,$,#${t.axis2([0, 0])},100.,${wall.toFixed(1)}`);
const swept = (a: Arc): Elbow => ({ body: (t) => [arc(t, a)] });

/** The body through a map, whose operator scales it by `scales` (x, then y and z when they differ). */
const through = (scales: readonly [number] | readonly [number, number, number], a: Arc = {}): Elbow => ({ body: (t) => {
  const rep = t.add("IFCSHAPEREPRESENTATION", `#${t.context},'Body','AdvancedSweptSolid',(#${arc(t, a)})`);
  const map = t.add("IFCREPRESENTATIONMAP", `#${t.axis3([0, 0, 0])},#${rep}`);
  const [x, ...others] = scales.map((k) => k.toFixed(6));
  const operator = t.add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D${others.length ? "NONUNIFORM" : ""}`, ["$", "$", `#${t.pt(0, 0, 0)}`, x, "$", ...others].join(","));
  return [t.add("IFCMAPPEDITEM", `#${map},#${operator}`)];
} });

describe("an elbow drawn as one round section swept along one arc", () => {
  it("comes in at the corner its ducts' lines make, with both drawn on to it", () => {
    const p = plan(corner());
    expect(linkedReasons(p)).toEqual([]);
    expect(met(p)).toEqual(MET);
  });

  it.each<[string, Elbow]>([
    ["with a hollow section", { body: (t) => [arc(t, { profile: hollow(t, 2) })] }],
    ["placed through a map", through([1])],
    ["drawn at half size and placed through a map that doubles it", through([2], { r: 50, bend: 75 })],
    ["drawn the other way and placed through a map that mirrors it", { body: (t) => {
      const rep = t.add("IFCSHAPEREPRESENTATION", `#${t.context},'Body','AdvancedSweptSolid',(#${arc(t, { middle: [-150, -150], from: 90, to: 0, forward: false })})`);
      const map = t.add("IFCREPRESENTATIONMAP", `#${t.axis3([0, 0, 0])},#${rep}`);
      return [t.add("IFCMAPPEDITEM", `#${map},#${t.add("IFCCARTESIANTRANSFORMATIONOPERATOR3D", `#${t.dir(1, 0, 0)},#${t.dir(0, -1, 0)},#${t.pt(0, 0, 0)},1.,#${t.dir(0, 0, 1)}`)}`)];
    } }],
    ["with trims that keep the whole arc", swept({ trims: `0.,${(Math.PI / 2).toFixed(12)}` })],
    ["drawn from its other end", swept({ from: 360, to: 270, forward: false })],
    ["with a tighter bend than its section is wide", { bend: 120 }],
  ])("comes in %s", (_, e) => {
    expect(met(plan(corner(e)))).toEqual(MET);
  });

  it("keeps a duct shorter than the elbows are long the right way round, between the two", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000]);
    const first = elbow(t, [1000, 0, 3000]);
    const between = duct(t, "Between", [1000, 150, 3000], [1000, 153, 3000]);
    // In from -y and out to +x: the first one's shape, turned half round.
    const second = elbow(t, [1000, 303, 3000], { body: (f) => [arc(f, { position: f.axis3([0, 0, 0], [0, 0, 1], [-1, 0, 0]) })], openings: [[[0, -150, 0], [0, -1, 0]], [[150, 0, 0], [1, 0, 0]]] });
    const b = duct(t, "B", [1150, 303, 3000], [2000, 303, 3000]);
    for (const [x, y] of [[a.ports[1], first.ports[0]], [first.ports[1], between.ports[0]], [between.ports[1], second.ports[0]], [second.ports[1], b.ports[0]]]) join(t, x!, y!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const far = { x: 1000, y: 303, z: 3000 };
    expect(met(p)).toEqual({ kinds: [["elbow", AT], ["elbow", far]], ends: [[{ x: 0, y: 0, z: 3000 }, AT], [AT, far], [far, { x: 2000, y: 303, z: 3000 }]] });
  });

  it("comes in at a turn of less than a right angle", () => {
    const t = start();
    const [bend, turn] = [150, Math.PI / 6];
    const back = bend * Math.tan(turn / 2);
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const a = duct(t, "A", [0, 0, 3000], [1000 - back, 0, 3000]);
    const b = duct(t, "B", [1000 + back * c, back * s, 3000], [1000 + 1000 * c, 1000 * s, 3000]);
    const f = elbow(t, [1000, 0, 3000], { openings: [[[-back, 0, 0], [-1, 0, 0]], [[back * c, back * s, 0], [c, s, 0]]], ...swept({ middle: [-back, bend], to: 300 }) });
    join(t, a.ports[1]!, f.ports[0]!);
    join(t, f.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(fittings(p).map((e) => [e.fittingType, e.position])).toEqual([["elbow", AT]]);
    expect(fittings(p)[0]!.angleDeg).toBeCloseTo(30, 3);
  });

  it("comes in with a duct a hair off level, set level, and both joined to it", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000.06]);
    const f = elbow(t, [1000, 0, 3000.06]);
    const b = duct(t, "B", [1000, 150, 3000.06], [1000, 1000, 3000.06]);
    join(t, a.ports[1]!, f.ports[0]!);
    join(t, f.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const { dropped, model } = all(() => landImport(hostModel(), p.records));
    expect(dropped).toEqual([]);
    expect(validateModel(model)).toEqual([]);
    const elements = Object.values(model.elements);
    const [bend] = elements.filter((e): e is RunFitting => e.kind === "run_fitting");
    const runs = elements.filter((e): e is RunSegment => e.kind === "run_segment");
    expect(runs.map((r) => r.end.z - r.start.z)).toEqual([0, 0]);
    expect(bend!.ports.map((q) => q.link?.elementId).sort()).toEqual(runs.map((r) => r.id).sort());
    expect(p.report.notes.join()).toContain("1 duct the file draws a hair off level was set level");
  });

  /** Two level 2 in. PVC pipes, 60.325 mm outside, and an elbow of `diameter` between them. */
  function pipes(diameter: number, stated: number | string | undefined, name: string, own?: string) {
    const [t, bend] = [start(), 90];
    const upper = segment(t, "IFCPIPESEGMENT", name, [0, 0, 3000], [1000 - bend, 0, 3000], { r: 30.1625 });
    const lower = segment(t, "IFCPIPESEGMENT", name, [1000, bend, 3000], [1000, 1000, 3000], { r: 30.1625 });
    const id = t.product("Level 1", "IFCPIPEFITTING", "Bend", [1000, 0, 3000], t.body([arc(t, { r: diameter / 2, bend })], "Body", "AdvancedSweptSolid"), "$");
    join(t, upper.ports[1]!, port(t, id, "Port 1", [1000 - bend, 0, 3000], [-1, 0, 0]));
    join(t, port(t, id, "Port 2", [1000, bend, 3000], [0, 1, 0]), lower.ports[0]!);
    t.pset("Mechanical", [upper.id, lower.id, id], { "System Classification": "Domestic Cold Water", "System Name": "Cold 1" });
    material(t, "PVC", [upper.id, lower.id, id]);
    if (own) t.pset("Dimensions", [id], { Size: own });
    if (typeof stated === "string") t.pset("Dimensions", [upper.id, lower.id], { Size: stated });
    else if (stated !== undefined) {
      const size = t.add("IFCPROPERTYSINGLEVALUE", `'NominalDiameter',$,IFCPOSITIVELENGTHMEASURE(${stated.toFixed(3)}),$`);
      const set = t.add("IFCPROPERTYSET", `'0nOmInAlDiAmEtErSeTx01',$,'Pset_PipeSegmentTypeCommon',$,(#${size})`);
      t.add("IFCRELDEFINESBYPROPERTIES", `'0nOmInAlDiAmEtErReLx01',$,$,$,(#${upper.id},#${lower.id}),#${set}`);
    }
    const p = plan(t);
    // Whatever width it is drawn at, it is the size its pipes are.
    for (const f of fittings(p)) expect(f.ports.map((q) => q.size)).toEqual(segments(p).map((s) => s.size));
    return fittings(p).map((f) => f.fittingType);
  }

  it.each<[string, number, number | string | undefined, readonly string[], string]>([
    ["comes in at the pipes' outside diameter", 60.325, undefined, ["elbow"], "Pipe"],
    ["comes in at the size the pipes state, in inches", 50.8, 50.8, ["elbow"], "Pipe"],
    ["comes in at the metric name of the size the pipes state", 50, 50.8, ["elbow"], "Pipe"],
    ["comes in at the size in the pipes' own size property", 50, "2\"", ["elbow"], "Pipe"],
    ["stays linked at a nominal size no pipe states", 50, undefined, [], "Pipe"],
    ["stays linked at a size only the pipes' name gives", 50, undefined, [], "Pipe DN50 2 in"],
    ["stays linked at a stated size that isn't the pipes' own", 80, 76.2, [], "Pipe"],
    ["stays linked at a width that is neither the pipes' nor their stated size", 40, 50.8, [], "Pipe"],
  ])("%s", (_, diameter, size, kinds, name) => {
    expect(pipes(diameter, size, name)).toEqual(kinds);
  });

  it.each<[string, string, number]>([
    ["in inches, one for each opening", '2"\u00f8-2"\u00f8', 1],
    ["by its metric name", "50 mm\u00f8-50 mm\u00f8", 1],
    ["as DN", "DN50-DN50", 1],
    ["in a way that isn't read as a size", "Standard", 1],
    ["and it is the next size down", '1 1/2"\u00f8-1 1/2"\u00f8', 0],
    ["and it is the next size down, with a dash in it", '1-1/2"\u00f8-1-1/2"\u00f8', 0],
    ["and one opening is another size", "50 mm\u00f8-40 mm\u00f8", 0],
    // The pipes' outside diameter: as a size it is another pipe's.
    ["and it is only as wide as the pipes are", "60.325 mm\u00f8-60.325 mm\u00f8", 0],
  ])("states its own size %s", (_, own, count) => {
    expect(pipes(60.325, '2"', "Pipe", own)).toHaveLength(count);
  });

  /** Two pipes of a material, `label` written on them, and an elbow as wide as they are, or `wide`, with `own` written on it. `corner`: the pipes drawn to the corner. */
  function labelled(o: { name: string; od: number; label?: string; own?: string; wide?: number; kind?: string; toCorner?: boolean; labels?: readonly [string, string] }) {
    const t = start();
    const bend = Math.max(90, o.od * 1.5);
    const short = o.toCorner ? 0 : bend;
    const upper = segment(t, "IFCPIPESEGMENT", "Pipe", [0, 0, 3000], [1000 - short, 0, 3000], { r: o.od / 2 });
    const lower = segment(t, "IFCPIPESEGMENT", "Pipe", [1000, short, 3000], [1000, 1000, 3000], { r: o.od / 2 });
    const id = t.product("Level 1", "IFCPIPEFITTING", "Bend", [1000, 0, 3000], t.body([arc(t, { r: (o.wide ?? o.od) / 2, bend })], "Body", "AdvancedSweptSolid"), o.kind ?? "$");
    join(t, upper.ports[1]!, port(t, id, "Port 1", [1000 - short, 0, 3000], [-1, 0, 0]));
    join(t, port(t, id, "Port 2", [1000, short, 3000], [0, 1, 0]), lower.ports[0]!);
    t.pset("Mechanical", [upper.id, lower.id, id], { "System Classification": "Domestic Cold Water", "System Name": "Cold 1" });
    material(t, o.name, [upper.id, lower.id, id]);
    const [one, two] = o.labels ?? [o.label, o.label];
    if (one) t.pset("Dimensions", [upper.id], { Size: one });
    if (two) t.pset("Dimensions", [lower.id], { Size: two });
    if (o.own) t.pset("Dimensions", [id], { Size: o.own });
    const p = plan(t);
    return { runs: segments(p).length, bends: fittings(p).length, why: linkedReasons(p) };
  }
  const twice = (label: string) => `${label}\u00f8-${label}\u00f8`;
  const PVC_2 = { name: "PVC", od: 60.325 };
  const COPPER_2 = { name: "Copper", od: 53.975 };
  const COPPER_HALF = { name: "Copper", od: 15.875 };
  const OTHER_SIZE = "the size the file writes on it doesn't match the size written on the runs it joins, or their nominal size";

  it.each<[string, Parameters<typeof labelled>[0]]>([
    ["2 in. PVC and its elbow both written 51 mm", { ...PVC_2, label: "51 mm\u00f8", own: twice("51 mm") }],
    ["2 in. copper and its elbow both written by their outside diameter", { ...COPPER_2, label: "54 mm\u00f8", own: twice("54 mm") }],
    ["2 in. copper with its outside diameter written on one pipe only", { ...COPPER_2, labels: ["54 mm\u00f8", '2"\u00f8'], own: twice("54 mm") }],
    ["2 in. written 51 mm on the elbow alone", { ...PVC_2, label: '2"\u00f8', own: twice("51 mm") }],
    ["4 in. written 102 mm on the elbow alone", { name: "PVC", od: 114.3, label: '4"\u00f8', own: twice("102 mm") }],
    ["1/2 in. written 13 mm on the elbow alone", { ...COPPER_HALF, label: '1/2"\u00f8', own: twice("13 mm") }],
    ["an elbow written once for both openings", { ...PVC_2, label: '2"\u00f8', own: "50 mm\u00f8" }],
  ])("comes in: %s", (_, o) => {
    expect(labelled(o)).toEqual({ runs: 2, bends: 1, why: [] });
  });

  it.each<[string, Parameters<typeof labelled>[0]]>([
    ["a 3/8 in. elbow, as wide as 1/2 in. is nominally, between 1/2 in. pipes", { ...COPPER_HALF, label: '1/2"\u00f8', wide: 12.7, own: twice('3/8"') }],
    ["the same by its metric name", { ...COPPER_HALF, label: '1/2"\u00f8', wide: 12.7, own: twice("10 mm") }],
    ["one opening of another size", { ...PVC_2, label: "51 mm\u00f8", own: "51 mm\u00f8-38 mm\u00f8" }],
  ])("stays linked: %s", (_, o) => {
    expect(labelled(o)).toEqual({ runs: 2, bends: 0, why: [OTHER_SIZE] });
  });

  it("can't tell a 3/8 in. elbow from a 1/2 in. one by its width when the file writes no size on it", () => {
    expect(labelled({ ...COPPER_HALF, label: '1/2"\u00f8', wide: 12.7 }).bends).toBe(1);
  });

  it.each([undefined, "51 mm", "40 mm", '3"'])("leaves an elbow the file calls a bend as it was, whatever size is written on it (%s)", (own) => {
    // Its pipes are drawn to the corner, so it never needed its arc.
    expect(labelled({ ...PVC_2, kind: ".BEND.", toCorner: true, ...(own ? { own: twice(own) } : {}) })).toEqual({ runs: 2, bends: 1, why: [] });
  });

  it.each(["pvc", "copper"])("brings in every %s elbow it brings in with no size on it, when the size is the one on its pipes", (id) => {
    const product = pipeSpec(id)!;
    const name = id === "pvc" ? "PVC" : "Copper";
    let came = 0;
    for (const row of product.sizes) {
      const nominal = row.nominalIn * 25.4;
      const labels = [`${row.nominalIn}"`, `${nominal.toFixed(1)} mm`, `${Math.round(nominal)} mm`, `${Math.round(row.odMm)} mm`, `${row.odMm.toFixed(1)} mm`];
      for (const label of labels) {
        const pipe = { name, od: row.odMm, label: `${label}\u00f8` };
        const without = labelled(pipe);
        expect([label, labelled({ ...pipe, own: twice(label) })]).toEqual([label, without]);
        came += without.bends;
      }
    }
    expect(came).toBeGreaterThan(product.sizes.length);
  });

  it("stays linked between ducts of two sizes, even when it is near both", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000], 100);
    const b = duct(t, "B", [1000, 150, 3000], [1000, 1000, 3000], 100.8);
    const f = elbow(t, [1000, 0, 3000], swept({ r: 100.4 }));
    join(t, a.ports[1]!, f.ports[0]!);
    join(t, f.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(fittings(p)).toEqual([]);
    expect(linkedReasons(p)).toEqual([expect.stringMatching(/the runs it joins differ in size/)]);
  });

  /** The file with its angle unit stated. */
  function stated(text: string, unit: "degrees" | "radians"): string {
    const radian = "#900001=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);";
    const degree = `#900002=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n#900003=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(${Math.PI / 180}),#900001);\n#900004=IFCCONVERSIONBASEDUNIT(#900002,.PLANEANGLEUNIT.,'DEGREE',#900003);`;
    const added = text.replace(/IFCUNITASSIGNMENT\(\((#\d+)\)\)/, `IFCUNITASSIGNMENT(($1,#${unit === "degrees" ? 900004 : 900001}))`);
    expect(added).not.toBe(text);
    return added.replace("DATA;\n", `DATA;\n${radian}\n${unit === "degrees" ? `${degree}\n` : ""}`);
  }

  it.each<["degrees" | "radians", string, number]>([
    ["degrees", "0.,90.", 1],
    ["degrees", "0.,1.5707963267949", 0],
    ["degrees", "0.,45.", 0],
    ["radians", "0.,1.5707963267949", 1],
    ["radians", "0.,90.", 0],
    ["radians", "IFCPARAMETERVALUE(0.),IFCPARAMETERVALUE(1.5707963267949)", 1],
    ["degrees", "IFCPARAMETERVALUE(0.),IFCPARAMETERVALUE(90.)", 1],
    ["radians", "IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(1.5707963267949)", 0],
    ["radians", "0.,1.5708", 1],
    ["radians", "0.,1.5709", 0],
    ["radians", "0.,0.785398163397448", 0],
  ])("in a file in %s, with trims %s, brings in %d", (unit, trims, count) => {
    const text = stated(corner(swept({ trims, degrees: unit === "degrees" })).text(), unit);
    const p = importIfc(text, { model: hostModel(), ...READ });
    expect(met(p)).toEqual(count ? MET : { kinds: [], ends: [[{ x: 0, y: 0, z: 3000 }, { x: 850, y: 0, z: 3000 }], [{ x: 1000, y: 150, z: 3000 }, { x: 1000, y: 1000, z: 3000 }]] });
  });

  const spoilt: [string, Elbow][] = [
    ["an opening is 2 mm off its duct's end", { openings: [[[-152, 0, 0], [-1, 0, 0]], [[0, 150, 0], [0, 1, 0]]] }],
    ["an opening faces back into the elbow", { openings: [[[-150, 0, 0], [1, 0, 0]], [[0, 150, 0], [0, 1, 0]]] }],
    ["an opening faces 2 degrees off its duct", { openings: [[[-150, 0, 0], [-0.99939, 0.0349, 0]], [[0, 150, 0], [0, 1, 0]]] }],
    ["an opening has no place", { openings: [[null, [-1, 0, 0]], [[0, 150, 0], [0, 1, 0]]] }],
    ["the body has a second item", { body: (t) => [arc(t), arc(t, { r: 60 })] }],
    ["the section isn't round", { body: (t) => [arc(t, { profile: t.rect(200, 200) })] }],
    ["a map scales it unevenly", through([1, 2, 1])],
    ["a map scales it up by half", through([1.5])],
    ["a map scales it up tenfold", through([10])],
    ["the arc is drawn 5 m away", { body: (t) => [arc(t, { position: t.axis3([5000, 0, 0]) })] }],
    ["the arc is drawn 1 m up", { body: (t) => [arc(t, { position: t.axis3([0, 0, 1000]) })] }],
    ["the arc is drawn 2 mm to the side", { body: (t) => [arc(t, { position: t.axis3([2, 0, 0]) })] }],
    ["the arc goes the long way round", swept({ forward: false })],
    ["the arc turns only 45 degrees", swept({ to: 315 })],
    ["the arc turns a hair less than its ducts do", swept({ to: 358.5 })],
    // From the first opening the same way, then off to the right instead of the left.
    ["the arc bends the other way", swept({ middle: [-150, -150], from: 90, to: 0, forward: false })],
    // Its ends are right and its middle is the other side of the straight line between them.
    ["the arc bows outwards between its openings", swept({ middle: [0, 0], from: 180, to: 90, forward: false })],
    ["the arc stands on edge", { body: (t) => [arc(t, { position: t.add("IFCAXIS2PLACEMENT3D", `#${t.pt(0, 0, 0)},#${t.dir(0, -1, 0)},#${t.dir(1, 0, 0)}`) })] }],
    ["the bend radius is three times what the openings show", swept({ bend: 450 })],
    ["the section is twice as wide as its ducts", swept({ r: 200 })],
    ["the section is a fifth as wide as its ducts", swept({ r: 20 })],
    ["the section is off the arc's line", { body: (t) => [arc(t, { profile: t.add("IFCCIRCLEPROFILEDEF", `.AREA.,$,#${t.axis2([500, 0])},100.`) })] }],
    ["its trims cut the arc's end", swept({ trims: "0.,1." })],
    ["its trims cut the arc's start", swept({ trims: "0.5,$" })],
    ["its trims count along the circle, not the arc", swept({ trims: "4.71238898038469,6.28318530717959" })],
    ["its wall is thicker than its radius", { body: (t) => [arc(t, { profile: hollow(t, 120) })] }],
    ["its bend is tighter than its radius", { bend: 90 }],
  ];
  it.each(spoilt)("stays linked when %s", (_, e) => {
    const p = plan(corner(e));
    expect(fittings(p)).toEqual([]);
    expect(linkedReasons(p)).toEqual([NOT_READ]);
    // Its ducts come in as drawn.
    const { bend = 150 } = e;
    expect(met(p).ends).toEqual([[{ x: 0, y: 0, z: 3000 }, { x: 1000 - bend, y: 0, z: 3000 }], [{ x: 1000, y: bend, z: 3000 }, { x: 1000, y: 1000, z: 3000 }]]);
  });

  it("stays linked when a third opening is listed but joined to nothing", () => {
    const p = plan(corner({ openings: [[[-150, 0, 0], [-1, 0, 0]], [[0, 150, 0], [0, 1, 0]], [[150, 0, 0], [1, 0, 0]]] }));
    expect(fittings(p)).toEqual([]);
  });
});

describe("each limit, wherever the elbow stands", () => {
  const places: [string, P3][] = [["near the origin", [1000, 0, 3000]], ["high up", [1000, 0, 312345.678]], ["below ground", [-1234.567, 890.123, -45678.901]], ["far away", [7654321.987, -8765432.123, 98765.432]]];
  const deg = (d: number) => (d * Math.PI) / 180;
  /** By how much it is off, then the elbow or its ducts so. */
  const limits: [string, number, (off: number) => Elbow][] = [
    ["the arc's place", 1, (off) => ({ body: (t) => [arc(t, { position: t.axis3([0, 0, off]) })] })],
    ["an opening's place", 1, (off) => ({ openings: [[[-150, 0, off], [-1, 0, 0]], [[0, 150, 0], [0, 1, 0]]] })],
    ["an opening's direction", 0.5, (off) => ({ openings: [[[-150, 0, 0], [-Math.cos(deg(off)), 0, Math.sin(deg(off))]], [[0, 150, 0], [0, 1, 0]]] })],
    // Turned about the middle of its openings, so its ends stay within 1 mm of them.
    ["the way the arc faces", 0.5, (off) => {
      const [c, s] = [Math.cos(deg(off)), Math.sin(deg(off))];
      return { body: (t) => [arc(t, { position: t.axis3([75 * (c + s - 1), 75 * (1 + s - c), 0], [0, 0, 1], [c, s, 0]) })] };
    }],
    ["the section's width", 1, (off) => swept({ r: 100 + off / 2 })],
  ];
  it.each(limits.flatMap(([what, limit, make]) => places.map(([where, at]) => ({ what, where, limit, make, at }))))("takes $what at $limit off and not a hair more, $where", ({ limit, make, at }) => {
    const drawn = (off: number) => {
      const t = start();
      const a = duct(t, "A", plus(at, [-1000, 0, 0]), plus(at, [-150, 0, 0]));
      const b = duct(t, "B", plus(at, [0, 150, 0]), plus(at, [0, 1000, 0]));
      const f = elbow(t, at, make(off));
      join(t, a.ports[1]!, f.ports[0]!);
      join(t, f.ports[1]!, b.ports[0]!);
      return fittings(plan(t)).length;
    };
    expect([drawn(-limit), drawn(limit), drawn(limit + 0.0002), drawn(-limit - 0.0002)]).toEqual([1, 1, 0, 0]);
  });
});

describe("a drain at its least slope, joined to such an elbow", () => {
  /** Two 2 in. drains at 1/4 in. per ft and the swept elbow between them. The import puts the first one's end heights on the grid (`drain-slopes.ts`). */
  function drains(connectorToleranceMm: number) {
    const [fall, bend, r] = [1 / 48, 90, 30.1625];
    const t = start();
    const at: P3 = [4800.07, 0, 2900.000333 - 4800.07 * fall];
    const [into, out]: P3[] = [plus(at, [-bend, 0, bend * fall]), plus(at, [0, bend, -bend * fall])];
    const upper = segment(t, "IFCPIPESEGMENT", "Upper", [0, 0, 2900.000333], into!, { r });
    const lower = segment(t, "IFCPIPESEGMENT", "Lower", out!, plus(at, [0, 3000.07, -3000.07 * fall]), { r });
    const l = Math.hypot(1, fall);
    // The arc lies in the sloping plane of both drains, which turn a hair less than a right angle.
    const turn = Math.acos((fall / l) ** 2);
    const radius = (bend * l) / Math.tan(turn / 2);
    const position = t.axis3([0, 0, 0], [fall / l, fall / l, 1 / l], [1 / l, 0, -fall / l]);
    const body = arc(t, { r, bend: radius, middle: [-bend * l, radius], to: 270 + (turn * 180) / Math.PI, position });
    const id = t.product("Level 1", "IFCPIPEFITTING", "Bend", at, t.body([body], "Body", "AdvancedSweptSolid"), "$");
    join(t, upper.ports[1]!, port(t, id, "Port 1", into!, [-1 / l, 0, fall / l]));
    join(t, port(t, id, "Port 2", out!, [0, 1 / l, -fall / l]), lower.ports[0]!);
    t.pset("Mechanical", [upper.id, lower.id, id], { "System Classification": "Sanitary", "System Name": "Sanitary 1" });
    material(t, "PVC", [upper.id, lower.id, id]);
    const base = hostModel();
    const model = { ...base, settings: { ...base.settings, connectorToleranceMm } };
    const p = importIfc(t.text(), { model, ...READ });
    const landed = all(() => landImport(model, p.records)).model;
    expect(validateModel(landed)).toEqual([]);
    const runs = Object.values(landed.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    const [fitting] = Object.values(landed.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
    return { p, fitting: fitting!, upper: runs.find((e) => e.start.y === 0 && e.start.x === 0), lower: runs.find((e) => e.end.y > 1000) };
  }

  it("stays joined when its end heights are corrected", () => {
    const { p, fitting, upper, lower } = drains(0.5);
    expect(linkedReasons(p)).toEqual([]);
    expect([upper?.start.z, upper?.end.z]).toEqual([2900, 2799.999]);
    expect([upper?.links.end?.elementId, lower?.links.start?.elementId]).toEqual([fitting.id, fitting.id]);
    expect(fitting.ports.map((q) => q.link?.elementId)).toEqual([upper?.id, lower?.id]);
  });

  it("stays joined when the heights are put back, the drain a hair under its least slope", () => {
    // The corrected end would lie 0.000125 off the elbow, past a joint tolerance of a ten thousandth of a millimetre,
    // thousands of times finer than a new model's: the drain keeps the file's heights, and its slope at import (`flat-drains.ts`).
    const { p, fitting, upper, lower } = drains(0.0001);
    expect(p.report.notes.join()).toContain("Kept the original end heights of one drain to preserve connections");
    expect([upper?.start.z, upper?.end.z]).toEqual([2900.000333, 2799.998875]);
    expect(upper?.provenance?.ifcSlopeAtImport).toBeCloseTo(0.25, 6);
    expect(lower?.provenance?.ifcSlopeAtImport).toBeUndefined();
    expect([upper?.links.end?.elementId, lower?.links.start?.elementId]).toEqual([fitting.id, fitting.id]);
    expect(fitting.ports.map((q) => q.link?.elementId)).toEqual([upper?.id, lower?.id]);
  });
});

describe("a duct's end something else is joined to", () => {
  /** Another elbow at the same corner, drawn as a box: one that is read without its arc. */
  const boxed: Elbow = { body: (t) => [t.extrude(t.rect(250, 250, [-25, 25]), 200, t.axis3([0, 0, -100]))] };
  /** Ducts A and B around the corner, and these elbows between the same two ends. */
  const between = (elbows: readonly Elbow[]) => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000]);
    const b = duct(t, "B", [1000, 150, 3000], [1000, 1000, 3000]);
    const ids = elbows.map((e) => {
      const f = elbow(t, [1000, 0, 3000], e);
      join(t, a.ports[1]!, f.ports[0]!);
      join(t, f.ports[1]!, b.ports[0]!);
      return f;
    });
    return { t, a, b, ids };
  };

  it.each<[string, readonly Elbow[]]>([["first", [{}, boxed]], ["last", [boxed, {}]]])("leaves a box elbow there as it comes in without it, written %s", (_, elbows) => {
    const alone = met(plan(between([boxed]).t));
    expect(alone.kinds).toHaveLength(1);
    const p = plan(between(elbows).t);
    expect(met(p)).toEqual(alone);
    expect(linkedReasons(p)).toHaveLength(1);
  });

  it("brings in neither of two swept elbows on the same ends", () => {
    const p = plan(between([{}, {}]).t);
    expect(fittings(p)).toEqual([]);
    expect(segments(p)).toHaveLength(2);
  });

  it("takes nothing from the box elbows at both ends of a chain it is dropped from", () => {
    // Box, swept and box around three corners; the swept one shares an end with each.
    const chain = (withSwept: boolean) => {
      const t = start();
      const { a, b } = { a: duct(t, "A", [0, 0, 3000], [850, 0, 3000]), b: duct(t, "B", [1000, 150, 3000], [1000, 1850, 3000]) };
      const c = duct(t, "C", [1150, 2000, 3000], [2000, 2000, 3000]);
      const first = elbow(t, [1000, 0, 3000], boxed);
      const second = elbow(t, [1000, 2000, 3000], { body: (f) => [f.extrude(f.rect(250, 250, [25, -25]), 200, f.axis3([0, 0, -100]))], openings: [[[0, -150, 0], [0, -1, 0]], [[150, 0, 0], [1, 0, 0]]] });
      for (const [x, y] of [[a.ports[1], first.ports[0]], [first.ports[1], b.ports[0]], [b.ports[1], second.ports[0]], [second.ports[1], c.ports[0]]]) join(t, x!, y!);
      if (withSwept) {
        const f = elbow(t, [1000, 0, 3000]);
        join(t, a.ports[1]!, f.ports[0]!);
        join(t, f.ports[1]!, b.ports[0]!);
      }
      return met(plan(t));
    };
    expect(chain(false).kinds).toHaveLength(2);
    expect(chain(true)).toEqual(chain(false));
  });

  it("leaves a box elbow there that is joined to a second point of the duct, one with no place of its own", () => {
    const shared = (withSwept: boolean) => {
      const { t, a, b } = between(withSwept ? [{}] : []);
      const f = elbow(t, [1000, 0, 3000], boxed);
      join(t, port(t, a.id, "Second", null), f.ports[0]!);
      join(t, f.ports[1]!, port(t, b.id, "Second", null));
      return met(plan(t));
    };
    expect(shared(false).kinds).toHaveLength(1);
    expect(shared(true)).toEqual(shared(false));
  });

  it("leaves a cap on that end where it comes in without the elbow", () => {
    const capped = (withSwept: boolean) => {
      const { t, a } = between(withSwept ? [{}] : []);
      const id = t.product("Level 1", "IFCDUCTFITTING", "Endcap", [0, 0, 0], t.body([t.extrude(t.circle(100), 20, t.axis3([850, 0, 3000], [1, 0, 0], [0, 1, 0]))]), "$");
      t.pset("Mechanical", [id], SUPPLY);
      join(t, a.ports[1]!, port(t, id, "Port 1", [850, 0, 3000], [-1, 0, 0]));
      return met(plan(t));
    };
    expect(capped(false).kinds.map(([kind]) => kind)).toEqual(["cap"]);
    expect(capped(true)).toEqual(capped(false));
  });
});

describe("an elbow refused while landing", () => {
  it("leaves both ducts as the file draws them, their quantities as history, and says why it was refused", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000]);
    const b = duct(t, "B", [1000, 150, 3000], [1000, 1000, 3000]);
    const f = elbow(t, [1000, 0, 3000]);
    join(t, a.ports[1]!, f.ports[0]!);
    join(t, f.ports[1]!, b.ports[0]!);
    const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_DuctSegmentBaseQuantities',$,$,(#${t.add("IFCQUANTITYLENGTH", "'Length',$,$,850.,$")})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${a.id},#${b.id}),#${set}`);
    const p = plan(t);
    const [bend] = fittings(p);
    // Refuse the elbow alone: a record that doesn't say where it came from.
    const records = structuredClone(p.records);
    Reflect.deleteProperty(records.find((r) => r.id === bend!.id)!, "provenance");
    const landed = landImport(hostModel(), records);
    expect(landed.dropped).toEqual([{ id: bend!.id, reason: expect.stringMatching(/doesn't say which linked model/) }]);
    expect(validateModel(landed.model)).toEqual([]);
    const runs = segments(p).map((s) => landed.model.elements[s.id] as RunSegment);
    expect(runs.map((r) => [r.start, r.end, r.links])).toEqual([[{ x: 0, y: 0, z: 3000 }, { x: 850, y: 0, z: 3000 }, {}], [{ x: 1000, y: 150, z: 3000 }, { x: 1000, y: 1000, z: 3000 }, {}]]);
    for (const r of runs) {
      expect(keptSetsOf(r, landed.model.elements).map((s) => s.name)).toContain("Qto_DuctSegmentBaseQuantities");
      expect(keptSetsCurrent(r, landed.model.elements)).toBe(false);
    }
  });
});

describe("what the file measured on it", () => {
  const QTO = "Qto_DuctFittingBaseQuantities";
  /** Its length and weight as quantities, a length among its properties, and a property that is no size. */
  const measured = (e: Elbow = {}): string => {
    const t = start();
    const [at, r]: [P3, number] = [[1000, 0, 3000], 100];
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000], r);
    const b = duct(t, "B", [1000, 150, 3000], [1000, 1000, 3000], r);
    const f = elbow(t, at, e);
    join(t, a.ports[1]!, f.ports[0]!);
    join(t, f.ports[1]!, b.ports[0]!);
    const length = t.add("IFCQUANTITYLENGTH", "'Length',$,$,235.619449,$");
    const weight = t.add("IFCQUANTITYWEIGHT", "'GrossWeight',$,$,4.25,$");
    const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'${QTO}',$,$,(#${length},#${weight})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${f.id}),#${set}`);
    const size = t.add("IFCPROPERTYSINGLEVALUE", "'Centreline',$,IFCPOSITIVELENGTHMEASURE(235.619449),$");
    const mark = t.add("IFCPROPERTYSINGLEVALUE", "'Reference',$,IFCLABEL('Bend 7'),$");
    const props = t.add("IFCPROPERTYSET", `${t.guid()},$,'Tracking',$,(#${size},#${mark})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${f.id}),#${props}`);
    return t.text();
  };

  it.each<[string, Elbow]>([
    ["drawn at its ducts' width", {}],
    ["drawn a little narrower than them", swept({ r: 99.6 })],
    ["drawn with a wall", { body: (t) => [arc(t, { profile: hollow(t, 2) })] }],
  ])("stays readable but no longer counts, and isn't written as its own: %s", (_, e) => {
    const text = measured(e);
    const { model } = importInto(hostModel(), text);
    const [bend] = Object.values(model.elements).filter((x): x is RunFitting => x.kind === "run_fitting");
    if (!bend) throw new Error("the elbow did not land");
    expect(keptSetsOf(bend, model.elements).map((s) => s.name)).toEqual(expect.arrayContaining([QTO, "Tracking"]));
    expect(keptSetsCurrent(bend, model.elements)).toBe(false);
    const out = exportIfc({ model, project: { id: "test", name: "Elbow" }, timeStamp: "2026-12-29T00:00:00" }).text;
    expect(out).not.toContain(QTO);
    expect(out).not.toContain("'Centreline'");
    expect(out).toContain("'Bend 7'");
    // Onto its own file nothing changed, so the file keeps its own.
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text) }).bytes)).toBe(text);
  });
});

describe("writing it back", () => {
  it("goes back onto its own file unchanged, and into a new file and in again as the same elbow", () => {
    const text = corner().text();
    const { model } = importInto(hostModel(), text);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text) }).bytes)).toBe(text);
    const again = importIfc(exportIfc({ model, project: { id: "test", name: "Elbow" }, timeStamp: "2026-12-29T00:00:00" }).text, { model: hostModel(), ...READ });
    expect(fittings(again).map((f) => [f.fittingType, f.position])).toEqual(MET.kinds);
    expect(landImport(hostModel(), again.records).dropped).toEqual([]);
  });

  it("still writes an older import back when none of the file's such fittings come in now either", () => {
    // Its opening has no place, so it stays linked as it did before, and its ducts are as the file draws them.
    const text = corner({ openings: [[null, [-1, 0, 0]], [[0, 150, 0], [0, 1, 0]]] }).text();
    const { model } = importInto(hostModel(), text);
    const runs = Object.values(model.elements).filter((e) => e.kind === "run_segment" || e.kind === "run_fitting");
    expect(runs.map((e) => e.kind === "run_segment" && [e.start.x, e.end.x, e.start.y, e.end.y])).toEqual([[0, 850, 0, 0], [1000, 1000, 150, 1000]]);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text) }).bytes)).toBe(text);
  });

  it("stops for an import made before these elbows came in, and says another version made it", () => {
    const t = corner();
    // One the change doesn't touch.
    duct(t, "Elsewhere", [0, 5000, 3000], [900, 5000, 3000]);
    const text = t.text();
    // As it came in then: no elbow, and each duct ending where the file draws it.
    const before = (landed: ModelState): ModelState => {
      const elements = { ...landed.elements };
      for (const e of Object.values(landed.elements)) {
        if (e.kind === "run_fitting") delete elements[e.id];
        if (e.kind !== "run_segment") continue;
        if (e.start.y === 5000) continue;
        elements[e.id] = e.start.x === 0 ? { ...e, links: {}, end: { ...e.end, x: 850 } } : { ...e, links: {}, start: { ...e.start, y: 150 } };
      }
      return { ...landed, elements };
    };
    const { model } = importInto(hostModel(), text, "v1", undefined, {}, before);
    expect(Object.values(model.elements).filter((e) => e.kind === "run_fitting")).toEqual([]);
    for (const keepOriginal of [false, true]) {
      expect(() => exportIfcOntoBase({ model, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) })).toThrow(/another version of MutinyBIM imported it/);
    }
  });
});

describe("such an elbow off the level", () => {
  const RAD = Math.PI / 180;
  const [c, s] = [Math.cos(20 * RAD), Math.sin(20 * RAD)];
  const [cos30, sin30] = [Math.cos(30 * RAD), Math.sin(30 * RAD)];
  const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const times = (a: P3, k: number): P3 => [a[0] * k, a[1] * k, a[2] * k];

  /** The way the air runs in and the way it runs out, square to each other. */
  it.each<[string, P3, P3]>([
    ["from a level duct to one straight up", [1, 0, 0], [0, 0, 1]],
    ["from a level duct to one straight down", [1, 0, 0], [0, 0, -1]],
    ["from a duct climbing at 20° to a level one", [c, 0, s], [0, 1, 0]],
    ["between two climbing ducts", [c, 0, s], [-s * sin30, cos30, c * sin30]],
    ["between two sloping ducts in one upright plane", [c, 0, s], [-s, 0, c]],
  ])("comes in %s, each at its own slope", (_, into, out) => {
    const t = start();
    const at: P3 = [1000, 0, 3000];
    const a = duct(t, "A", plus(at, times(into, -1000)), plus(at, times(into, -150)));
    const b = duct(t, "B", plus(at, times(out, 150)), plus(at, times(out, 1000)));
    const f = elbow(t, at, {
      body: (file) => [arc(file, { position: file.axis3([0, 0, 0], cross(into, out), into) })],
      openings: [[times(into, -150), times(into, -1)], [times(out, 150), out]],
    });
    join(t, a.ports[1]!, f.ports[0]!);
    join(t, f.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const { dropped, model } = all(() => landImport(hostModel(), p.records));
    expect(dropped).toEqual([]);
    expect(validateModel(model)).toEqual([]);
    const elements = Object.values(model.elements);
    const bends = elements.filter((e): e is RunFitting => e.kind === "run_fitting");
    const runs = elements.filter((e): e is RunSegment => e.kind === "run_segment");
    const near = (q: P3) => ({ x: expect.closeTo(q[0], 2), y: expect.closeTo(q[1], 2), z: expect.closeTo(q[2], 2) });
    expect(bends.map((e) => [e.fittingType, e.position])).toEqual([["elbow", near(at)]]);
    expect(bends[0]!.angleDeg).toBeCloseTo(90, 3);
    expect(bends[0]!.ports.map((q) => q.link?.elementId).sort()).toEqual(runs.map((r) => r.id).sort());
    const ends = runs.map((r) => [r.start, r.end]);
    expect(ends).toHaveLength(2);
    expect(ends).toEqual(expect.arrayContaining([[near(plus(at, times(into, -1000))), near(at)], [near(at), near(plus(at, times(out, 1000)))]]));
  });
});

describe("such an elbow near a flexible duct", () => {
  /** A flexible duct drawn as a tube round `line`, named flexible by its type, with an opening at each end. */
  function flexible(t: IfcText, line: readonly P3[]) {
    const { positionsMm, indices } = mitredTube(line.map(([x, y, z]) => ({ x, y, z })), 200);
    const triples = (list: ArrayLike<number>, write: (n: number) => string) => Array.from({ length: list.length / 3 }, (_, i) => `(${[0, 1, 2].map((k) => write(list[3 * i + k]!)).join(",")})`).join(",");
    const points = t.add("IFCCARTESIANPOINTLIST3D", `(${triples(positionsMm, (n) => n.toFixed(5))})`);
    const mesh = t.add("IFCTRIANGULATEDFACESET", `#${points},$,.T.,(${triples(indices, (n) => String(n + 1))}),$`);
    const id = t.product("Level 1", "IFCDUCTSEGMENT", "Flex", [0, 0, 0], t.body([mesh], "Body", "Tessellation"), "$");
    t.type("IFCDUCTSEGMENTTYPE", "Flex Duct Round", [id]);
    t.pset("Mechanical", [id], SUPPLY);
    return { id, ports: [port(t, id, "1", line[0]!, [0, -1, 0]), port(t, id, "2", line.at(-1)!, [80 / Math.hypot(80, 130), 130 / Math.hypot(80, 130), 0])] };
  }
  /** Leaves (1000, y) along +y and bends towards +x. */
  const from = (y: number): readonly P3[] => [[1000, y, 3000], [1000, y + 150, 3000], [1040, y + 300, 3000], [1120, y + 430, 3000]];
  const near = ([x, y, z]: P3) => ({ x: expect.closeTo(x, 2), y: expect.closeTo(y, 2), z: expect.closeTo(z, 2) });
  const flexOf = (p: ReturnType<typeof plan>) => segments(p).find((s) => s.flex);

  it("comes in beside one: the straight duct between them is drawn on to the elbow and stays joined to the flexible one", () => {
    const line = from(1000), t = start();
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000]), straight = duct(t, "B", [1000, 150, 3000], [1000, 1000, 3000]);
    const f = elbow(t, [1000, 0, 3000]), soft = flexible(t, line);
    for (const [x, y] of [[a.ports[1], f.ports[0]], [f.ports[1], straight.ports[0]], [straight.ports[1], soft.ports[0]]]) join(t, x!, y!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(fittings(p).map((f) => [f.fittingType, f.position])).toEqual([["elbow", AT]]);
    const { dropped, model } = all(() => landImport(hostModel(), p.records));
    expect(dropped).toEqual([]);
    expect(validateModel(model)).toEqual([]);
    const runs = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    const b = runs.find((r) => !r.flex && r.end.y === 1000)!, bent = runs.find((r) => r.flex)!;
    expect([b.start, b.end]).toEqual([AT, near([1000, 1000, 3000])]);
    expect(b.links.end?.elementId).toBe(bent.id);
    expect(bent.flex!.path).toHaveLength(line.length - 2);
  });

  it("stays linked when one of its own openings is on one, and moves neither duct's end", () => {
    const line = from(150), t = start();
    const a = duct(t, "A", [0, 0, 3000], [850, 0, 3000]);
    const f = elbow(t, [1000, 0, 3000]), soft = flexible(t, line);
    join(t, a.ports[1]!, f.ports[0]!);
    join(t, f.ports[1]!, soft.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([NOT_READ]);
    expect(fittings(p)).toEqual([]);
    expect(segments(p).filter((s) => !s.flex).map((s) => [s.start, s.end])).toEqual([[{ x: 0, y: 0, z: 3000 }, { x: 850, y: 0, z: 3000 }]]);
    const bent = flexOf(p)!;
    const ends = [bent.start, bent.end].sort((u, v) => u.y - v.y);
    expect(ends).toEqual([near(line[0]!), near(line.at(-1)!)]);
  });
});
