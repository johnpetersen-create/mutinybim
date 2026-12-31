/**
 * @jest-environment node
 *
 * Revit can class a fitting or valve otherwise than the pipes of its own system: every pipe of "DHW 1" says "Domestic
 * Hot Water", and the elbows between them, of the same system name and system type, say "Domestic Cold Water". The
 * reader made two systems from that, so each elbow stayed linked: "the file puts it in a different system from the run
 * it joins". Now the pipes decide what their system carries, and a piece of the same name and type goes with them.
 *
 * It moves only onto the pipes it is on. It goes nowhere when its system type isn't theirs, when it or they give none,
 * when the pipes themselves disagree, or when anything else it is joined to is outside their system: that may come in
 * joined to it as it is. The file's own words stay on it either way.
 */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { elementsOfKind, executeCommand, ifcImportRecord, landImport, landImportChunk, planIfcImport, type Command, type ImportSource, type MepSystem, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { pipeSizeCommandFrom, type PipeSystemSizing } from "@permitzip/bim-pack-plumbing";
import { IFC_PIPE_CHOICES_HOT, ifcPipeChoicesSource } from "../../bim-first-party/src/seed/showcase-ifc-pipe-choices";
import * as flatDrains from "../../bim-kernel/src/import/flat-drains";
import * as renewedMarks from "../../bim-kernel/src/import/renewed-marks";
import { exportIfc, exportIfcOntoBase, readIfcFile, readIfcSource } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostModel, type IfcText } from "./i9-fixtures";
import { all, importInto, sha384 } from "./record-fixtures";
import { fitting, join, linkedReasons, material, plan, port, READ, segment, start, type P3, type Piece } from "./revit-mep-fixtures";

installFirstPartyAddOns();

/** What Revit writes on a piece: its system's name, classification (null: none) and type (null: none). */
type Words = readonly [name: string, classification: string | null, type: string | null];
const HOT: Words = ["DHW 1", "Domestic Hot Water", "Domestic Hot Water"];
/** In the hot water system by name and type, but classed as cold. */
const MISCLASSED: Words = ["DHW 1", "Domestic Cold Water", "Domestic Hot Water"];
const COLD: Words = ["DCW 1", "Domestic Cold Water", "Domestic Cold Water"];
const RETURN: Words = ["DHW Return 1", "Domestic Hot Water Return", "Domestic Hot Water Return"];
const NO_SYSTEM: Words = ["", null, null];
const DIFFERENT_SYSTEM = "the file puts it in a different system from the run it joins";

function say(t: IfcText, piece: Piece, [name, classification, type]: Words): void {
  t.pset("Mechanical", [piece.id], {
    "System Name": name,
    ...(classification === null ? {} : { "System Classification": classification }),
    ...(type === null ? {} : { "System Type": `Piping System: ${type}` }),
  });
}

const pipe = (t: IfcText, name: string, a: P3, b: P3, words: Words): Piece => {
  const piece = segment(t, "IFCPIPESEGMENT", name, a, b, { r: 24.13 });
  say(t, piece, words);
  material(t, "PVC", [piece.id]);
  return piece;
};

/** An elbow where two pipes meet at `at`: both openings are there, facing `a` and `b`. */
function bendAt(t: IfcText, name: string, at: P3, a: P3, b: P3): Piece {
  const id = t.product("Level 1", "IFCPIPEFITTING", name, [0, 0, 0], t.body([t.extrude(t.rect(20, 20), 20, t.axis3([at[0], at[1], at[2] - 10]))]), ".BEND.");
  return { id, ports: [a, b].map((facing, i) => port(t, id, `Port ${i + 1}`, at, facing)) };
}

/** Two pipes and the elbow between them, `y` along; `reversed` writes the elbow's joins from the pipes' side. */
function bend(t: IfcText, a: Words, b: Words, elbow: Words, y = 0, reversed = false): { readonly a: Piece; readonly b: Piece; readonly elbow: Piece } {
  const p = pipe(t, `Pipe A${y}`, [0, y, 3000], [3000, y, 3000], a);
  const q = pipe(t, `Pipe B${y}`, [3000, y, 3000], [3000, y + 3000, 3000], b);
  const e = bendAt(t, `Elbow ${y}`, [3000, y, 3000], [-1, 0, 0], [0, 1, 0]);
  say(t, e, elbow);
  for (const [far, near] of [[p.ports[1], e.ports[0]], [q.ports[0], e.ports[1]]] as const) reversed ? join(t, far!, near!) : join(t, near!, far!);
  return { a: p, b: q, elbow: e };
}
/** Two hot pipes with a misclassed valve between them; or pipes and a valve with other words. */
function valveOnHotPipes(pipes: Words = HOT, said: Words = MISCLASSED): IfcText {
  const t = start();
  const a = pipe(t, "Pipe A", [0, 0, 3000], [3000, 0, 3000], pipes), v = valve(t, "Valve", 3000, 0, 3000, said), b = pipe(t, "Pipe B", [3100, 0, 3000], [6000, 0, 3000], pipes);
  join(t, a.ports[1]!, v.ports[0]!);
  join(t, v.ports[1]!, b.ports[0]!);
  return t;
}
const oneBend = (a: Words, b: Words, elbow: Words, reversed = false): IfcText => {
  const t = start();
  bend(t, a, b, elbow, 0, reversed);
  return t;
};

/** A part 100 long along x from `x`, with a sized port at each end. */
function valve(t: IfcText, name: string, x: number, y: number, z: number, words: Words): Piece {
  const id = t.product("Level 1", "IFCVALVE", name, [0, 0, 0], t.body([t.extrude(t.rect(100, 60), 60, t.axis3([x + 50, y, z - 30]))]), "$");
  const made = { id, ports: [port(t, id, "In", [x, y, z], [-1, 0, 0]), port(t, id, "Out", [x + 100, y, z], [1, 0, 0])] };
  sized(t, made.ports);
  say(t, made, words);
  return made;
}

/** A box whose one port says it is for cold water. With no words, that port is all that says so. */
function coldInlet(t: IfcText, name: string, at: P3, facing: P3, words: Words = NO_SYSTEM): Piece {
  const id = t.product("Level 1", "IFCSANITARYTERMINAL", name, [0, 0, 0], t.body([t.extrude(t.rect(200, 200), 200, t.axis3([at[0] - facing[0] * 100, at[1] - facing[1] * 100, at[2] - 100]))]), "$");
  const place = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(at, facing, [-facing[1], facing[0], 0]));
  const inlet = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'CW',$,$,#${place},$,.SINK.,.PIPE.,.DOMESTICCOLDWATER.`);
  t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${inlet},#${id}`);
  sized(t, [inlet]);
  say(t, { id, ports: [inlet] }, words);
  return { id, ports: [inlet] };
}

function sized(t: IfcText, ports: readonly number[]): void {
  const size = t.add("IFCPROPERTYSINGLEVALUE", "'NominalDiameter',$,IFCPOSITIVELENGTHMEASURE(38.1),$");
  const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_DistributionPortTypePipe',$,(#${size})`);
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(${ports.map((p) => `#${p}`).join(",")}),#${set}`);
}

const systems = (p: ReturnType<typeof plan>) => p.records.filter((r): r is MepSystem => r.kind === "mep_system").map((s) => `${s.name}: ${s.systemKind}`);
const count = (p: ReturnType<typeof plan>, kind: "run_segment" | "run_fitting") => p.records.filter((r) => r.kind === kind).length;
const read = (text: string): ImportSource => readIfcSource(text, READ);
/** Each product's system words by its name, as the reader made its group. */
const groupsByName = (source: ImportSource) => Object.fromEntries(source.products.map((p) => [p.name, p.groupIds]));

/** The source as the reader gave it before: each product in the system its own words make. */
function before(source: ImportSource): ImportSource {
  const groups = new Map<string, ImportSource["groups"][number] & { memberIds: string[] }>();
  const products = source.products.map((p) => {
    const [made] = source.groups.filter((g) => g.madeFrom && p.groupIds.includes(g.sourceId));
    if (!made) return p;
    const said = p.properties.Mechanical ?? {};
    const classification = String(said["System Classification"] ?? String(said["System Type"]).replace("Piping System: ", ""));
    const sourceId = `revit system: ${classification} / ${said["System Name"]}`;
    const group = groups.get(sourceId) ?? { ...made, sourceId, objectType: classification, memberIds: [] };
    group.memberIds.push(p.sourceId);
    groups.set(sourceId, group);
    return { ...p, groupIds: p.groupIds.map((id) => (id === made.sourceId ? sourceId : id)) };
  });
  return { ...source, products, groups: [...source.groups.filter((g) => !g.madeFrom), ...groups.values()] };
}

/** What comes in of a source, by name, and which pieces are joined. */
function landedOf(source: ImportSource): { readonly pieces: readonly string[]; readonly joins: readonly string[] } {
  const { records } = planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "v1" });
  const { elements } = all(() => landImport(hostModel(), records)).model;
  const names = new Map(source.products.map((p) => [p.sourceId, p.name]));
  const pieces = [...elementsOfKind(elements, "run_segment"), ...elementsOfKind(elements, "run_fitting"), ...elementsOfKind(elements, "part")];
  const nameOf = new Map<string, string>(pieces.map((e) => [e.id, names.get(e.provenance?.ifcGlobalId ?? "") ?? e.id]));
  const links = (e: (typeof pieces)[number]) => (e.kind === "run_fitting" ? e.ports.map((p) => p.link) : Object.values(e.links ?? {}));
  return {
    pieces: [...nameOf.values()].sort(),
    joins: pieces.flatMap((e) => links(e).flatMap((link) => (link ? [`${nameOf.get(e.id)} > ${nameOf.get(link.elementId) ?? link.elementId}`] : []))).sort(),
  };
}

describe("a piece Revit classes otherwise than the pipes of its system", () => {
  it.each([false, true])("comes in on those pipes, in their one system (joins written from the pipes' side: %s)", (reversed) => {
    const p = plan(oneBend(HOT, HOT, MISCLASSED, reversed));
    expect(linkedReasons(p)).toEqual([]);
    expect(systems(p)).toEqual(["DHW 1: domestic_hot_water"]);
    expect([count(p, "run_segment"), count(p, "run_fitting")]).toEqual([2, 1]);
    expect(new Set(p.records.flatMap((r) => (r.kind === "run_segment" || r.kind === "run_fitting" ? [r.systemId] : []))).size).toBe(1);
    // Landed too, with both ends joined.
    const landed = all(() => landImport(hostModel(), p.records));
    expect(landed.dropped).toEqual([]);
    const [elbow] = elementsOfKind(landed.model.elements, "run_fitting");
    expect(elbow?.ports.map((port) => port.link !== undefined && port.link !== null)).toEqual([true, true]);
  });

  it("gives the pipes' system the id it had without that piece", () => {
    const id = (elbow: Words) => read(oneBend(HOT, HOT, elbow).text()).groups.map((g) => g.sourceId);
    expect(id(MISCLASSED)).toEqual(id(HOT));
  });

  it("makes no system for a classification nothing is left in, and keeps one that still has members", () => {
    const t = oneBend(HOT, HOT, MISCLASSED);
    const valve = fitting(t, "IFCPIPEFITTING", "Valve", [9000, 9000, 3000], [[8940, 9000, 3000]]);
    expect(read(t.text()).groups.map((g) => [g.objectType, g.memberIds?.length])).toEqual([["Domestic Hot Water", 3]]);
    say(t, valve, ["DHW 1", "Domestic Cold Water", null]);
    expect(read(t.text()).groups.map((g) => [g.objectType, g.memberIds?.length])).toEqual([["Domestic Hot Water", 3], ["Domestic Cold Water", 1]]);
  });

  it("moves a valve as it does a fitting", () => {
    const t = valveOnHotPipes();
    const source = read(t.text()), groups = groupsByName(source);
    expect(groups.Valve).toEqual(groups["Pipe A"]);
    // Its connection points carry what its system does, so the pipes join it now.
    expect(landedOf(before(source)).joins).toEqual([]);
    expect(landedOf(source).joins).toEqual(["Pipe A > Valve", "Pipe B > Valve", "Valve > Pipe A", "Valve > Pipe B"]);
  });

  it.each<[string, (said: Words) => IfcText]>([["an elbow", (said) => oneBend(RETURN, RETURN, said)], ["a valve", (said) => valveOnHotPipes(RETURN, said)]])("sizes and checks a hot water return with %s classed as cold water as one where it is classed right", (_, drawn) => {
    const [odd, right] = [[RETURN[0], "Domestic Cold Water", RETURN[2]] as const, RETURN].map((said) => {
      const landed = importInto(hostModel(), drawn(said).text()).model, [system] = elementsOfKind(landed.elements, "mep_system");
      const flow = all(() => executeCommand(landed, { type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", dhwrBySystem: { [system!.id]: { designFlowGpm: 4.5, maxVelocityFps: 3 } } } } as Command));
      if (!flow.ok) throw new Error(flow.error.message);
      const sized = builtinCalcRegistry().run({ calc: "plumbing.size_system", inputs: { system_id: system!.id }, model: flow.model, state: "VA" });
      if (!sized.ok) throw new Error(sized.reason);
      const lint = new LintEngine();
      lint.build(flow.model, []);
      const findings = lint.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, projectName: "Return" });
      return { sized: sized.run.detail as PipeSystemSizing, findings: findings.map((x) => [x.rule, x.message]).sort() };
    });
    expect(odd).toEqual(right);
    // One loop of both pipes, with its two real open ends and nothing else to report.
    expect(odd!.sized).toMatchObject({ service: "dhwr", systemKind: "domestic_hot_water_return", totalLoad: 4.5 });
    expect(pipeSizeCommandFrom(odd!.sized, true, "k")).toMatchObject({ ok: true, command: { label: "Sized 2 pipes on DHW Return 1 from 4.5 gpm recirculation flow" } });
    expect(odd!.findings.map(([rule]) => rule)).toEqual(["open-run-end", "open-run-end"]);
  });

  it.each([["Fire Protection Pre-Action", true], ["Fire Protection Pre-Action", false], ["Ventilation", true], ["Ventilation", false]])("moves a valve too when the pipes' system says no kind (%s; the file says its openings are for pipe: %s): it no longer says it carries cold water, and nothing else changes", (said, forPipe) => {
    const made = read(valveOnHotPipes(["FP 1", said, said], ["FP 1", "Domestic Cold Water", said]).text());
    const source: ImportSource = forPipe ? made : { ...made, products: made.products.map((p) => ({ ...p, ports: p.ports.map((opening) => ({ ...opening, domain: null })) })) };
    const openings = (from: ImportSource) => {
      const { records, report } = planIfcImport(from, { model: hostModel(), referenceId: "ref", sourceKey: "v1" });
      const carried = records.flatMap((r) => (r.kind === "part_type" ? (r.definition.connectors ?? []).map((c) => c.systemKind) : []));
      return { carried, unsaid: report.notes.filter((n) => n.includes("nothing in the file says what it connects to")).length };
    };
    expect([openings(before(source)), openings(source)]).toEqual([{ carried: ["domestic_cold_water", "domestic_cold_water"], unsaid: 0 }, forPipe ? { carried: ["other", "other"], unsaid: 0 } : { carried: [], unsaid: 1 }]);
    // The pipes stay linked either way, so there is nothing for the valve to join.
    expect([landedOf(before(source)), landedOf(source)]).toEqual([{ pieces: ["Valve"], joins: [] }, { pieces: ["Valve"], joins: [] }]);
  });

  it("moves a duct's fitting as it does a pipe's", () => {
    const t = start();
    const words: Words = ["Air 1", "Supply Air", "Supply Air"];
    const duct = segment(t, "IFCDUCTSEGMENT", "Duct", [0, 0, 3000], [3000, 0, 3000], { w: 400, h: 300 });
    const cap = fitting(t, "IFCDUCTFITTING", "Cap", [3000, 0, 3000], [[3000, 0, 3000.001]]);
    say(t, duct, words);
    say(t, cap, ["Air 1", "Exhaust Air", "Supply Air"]);
    join(t, duct.ports[1]!, cap.ports[0]!);
    const groups = groupsByName(read(t.text()));
    expect(groups.Cap).toEqual(groups.Duct);
  });

  it("keeps the file's own classification on the piece", () => {
    const text = oneBend(HOT, HOT, MISCLASSED).text();
    const elbow = read(text).products.find((p) => p.name === "Elbow 0");
    expect(elbow?.properties.Mechanical).toMatchObject({ "System Classification": "Domestic Cold Water" });
    const { model } = importInto(hostModel(), text);
    const out = exportIfc({ model, project: { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "S" }, timeStamp: "2026-01-01T00:00:00" }).text;
    const said = read(out).products.filter((p) => p.name === "Elbow 0").map((p) => p.properties.Mechanical?.["System Classification"]);
    expect(said).toEqual(["Domestic Cold Water"]);
  });
});

describe("a piece stays in the system its own words make", () => {
  it.each<[string, Words, Words, Words]>([
    ["when its system type is another", HOT, HOT, ["DHW 1", "Domestic Cold Water", "Domestic Cold Water"]],
    ["when it gives no system type", HOT, HOT, ["DHW 1", "Domestic Cold Water", null]],
    ["when its system name is another", HOT, HOT, ["DHW 2", "Domestic Cold Water", "Domestic Hot Water"]],
    // A hot-named elbow on cold pipes: it moves to the hot system, never to theirs.
    ["when it joins the pipes of a third system", COLD, COLD, MISCLASSED],
  ])("%s, and stays linked for that", (_when, a, b, elbow) => {
    const t = oneBend(a, b, elbow);
    pipe(t, "Hot pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT);
    const p = plan(t);
    expect(count(p, "run_fitting")).toBe(0);
    expect(linkedReasons(p)).toEqual([DIFFERENT_SYSTEM]);
  });

  it.each(["None", "Undefined", "Domestic Hot Water, Domestic Cold Water"])("when a shared system type is ambiguous: %s", (type) => {
    const run: Words = ["DHW 1", "Domestic Hot Water", type];
    const t = oneBend(run, run, ["DHW 1", "Domestic Cold Water", type]);
    const p = plan(t);
    expect(count(p, "run_fitting")).toBe(0);
    expect(linkedReasons(p)).toEqual([DIFFERENT_SYSTEM]);
  });

  it("when no pipe of its name gives a system type; one that does settles it", () => {
    const untyped: Words = ["DHW 1", "Domestic Hot Water", null];
    const t = oneBend(untyped, untyped, MISCLASSED);
    expect(linkedReasons(plan(t))).toEqual([DIFFERENT_SYSTEM]);
    pipe(t, "Typed pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT);
    expect(linkedReasons(plan(t))).toEqual([]);
  });

  it("when the pipes of that name and type disagree, in either order", () => {
    for (const [a, b] of [[HOT, MISCLASSED], [MISCLASSED, HOT]] as const) {
      const t = oneBend(HOT, HOT, MISCLASSED);
      pipe(t, "Far 1", [0, 9000, 3000], [3000, 9000, 3000], a);
      pipe(t, "Far 2", [0, 12_000, 3000], [3000, 12_000, 3000], b);
      const p = plan(t);
      expect(count(p, "run_fitting")).toBe(0);
      expect(linkedReasons(p)).toEqual([DIFFERENT_SYSTEM]);
    }
  });

  it.each([false, true])("when it joins a pipe of the system it would leave, so it still comes in there (joins from the pipes' side: %s)", (reversed) => {
    // These pipes share its name and classification, but not its type; the hot pipe elsewhere would have drawn it away.
    const own: Words = ["DHW 1", "Domestic Cold Water", null];
    const t = oneBend(own, own, MISCLASSED, reversed);
    pipe(t, "Hot pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(count(p, "run_fitting")).toBe(1);
    expect(systems(p)).toEqual(["DHW 1: domestic_cold_water", "DHW 1: domestic_hot_water"]);
  });

  const hotElsewhere = (t: IfcText) => pipe(t, "Hot pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT);
  /** Nothing about the file's import differs from before. */
  const asBefore = (t: IfcText) => {
    const source = read(t.text()), was = before(source);
    expect(groupsByName(source)).toEqual(groupsByName(was));
    expect(landedOf(source)).toEqual(landedOf(was));
    return landedOf(source);
  };

  it("when the pipes it is on are in no system, and take theirs from it", () => {
    const t = oneBend(NO_SYSTEM, NO_SYSTEM, MISCLASSED);
    hotElsewhere(t);
    expect(asBefore(t).pieces).toEqual(["Elbow 0", "Hot pipe", "Pipe A0", "Pipe B0"]);
    expect(systems(plan(t))).toEqual(["DHW 1: domestic_cold_water", "DHW 1: domestic_hot_water"]);
  });

  it("when such pipes would be drains in the other system, too level to land", () => {
    const t = oneBend(NO_SYSTEM, NO_SYSTEM, ["S 1", "Vent", "Sanitary"]);
    pipe(t, "Drain", [0, 9000, 3000], [3000, 9000, 2900], ["S 1", "Sanitary", "Sanitary"]);
    expect(asBefore(t).pieces).toEqual(["Drain", "Elbow 0", "Pipe A0", "Pipe B0"]);
  });

  it("when it is a valve on cold pipes of another name, which join it as it is", () => {
    const t = start();
    const a = pipe(t, "Pipe A", [0, 0, 3000], [3000, 0, 3000], COLD), v = valve(t, "Valve", 3000, 0, 3000, MISCLASSED), b = pipe(t, "Pipe B", [3100, 0, 3000], [6000, 0, 3000], COLD);
    join(t, a.ports[1]!, v.ports[0]!);
    join(t, v.ports[1]!, b.ports[0]!);
    hotElsewhere(t);
    expect(asBefore(t).joins).toHaveLength(4);
  });

  it("when a part beside it says only at its port what it carries", () => {
    const t = start();
    const a = pipe(t, "Pipe A", [0, 0, 3000], [3000, 0, 3000], NO_SYSTEM), e = bendAt(t, "Elbow", [3000, 0, 3000], [-1, 0, 0], [0, 1, 0]), sink = coldInlet(t, "Sink", [3000, 0, 3000], [0, -1, 0]);
    say(t, e, MISCLASSED);
    join(t, a.ports[1]!, e.ports[0]!);
    join(t, e.ports[1]!, sink.ports[0]!);
    hotElsewhere(t);
    expect(asBefore(t).joins).toContain("Sink > Elbow");
  });

  it("when it is joined to nothing", () => {
    const t = start();
    valve(t, "Valve", 3000, 0, 3000, MISCLASSED);
    hotElsewhere(t);
    asBefore(t);
  });

  it("when another product has its id: which of them is meant can't be told", () => {
    const t = oneBend(HOT, HOT, MISCLASSED);
    bend(t, HOT, HOT, MISCLASSED, 6000);
    const text = t.text();
    const [first, second] = ["Elbow 0", "Elbow 6000"].map((name) => text.match(new RegExp(`IFCPIPEFITTING\\('([^']+)',[^\n]*'${name}'`))?.[1]);
    if (!first || !second) throw new Error("the file has two elbows");
    const same = read(text.replace(`'${second}'`, `'${first}'`));
    expect(same.products.filter((p) => p.sourceId === first)).toHaveLength(2);
    expect(groupsByName(same)).toEqual(groupsByName(before(same)));
    expect(groupsByName(read(text))["Elbow 0"]).toEqual(groupsByName(read(text))["Pipe A0"]);
  });

  /** Fittings in a line, each joined to the next, then a hot pipe at the end; `ring` joins the first and last fitting too. Written last first when `backwards`. */
  const chain = (words: readonly Words[], backwards: boolean, ring = false): Readonly<Record<string, readonly string[]>> => {
    const t = start();
    const make = [...words.map((w, i) => () => {
      const piece = fitting(t, "IFCPIPEFITTING", `P${i}`, [i * 1000 + 500, 0, 3000], [[i * 1000, 0, 3000], [i * 1000 + 1000, 0, 3000], [i * 1000 + 500, 500, 3000]]);
      say(t, piece, w);
      return piece;
    }), () => pipe(t, "End", [words.length * 1000, 0, 3000], [words.length * 1000 + 1000, 0, 3000], HOT)];
    const made: Piece[] = [];
    for (const i of backwards ? [...make.keys()].reverse() : make.keys()) made[i] = make[i]!();
    for (const i of made.keys()) if (made[i + 1]) backwards ? join(t, made[i + 1]!.ports[0]!, made[i]!.ports[1]!) : join(t, made[i]!.ports[1]!, made[i + 1]!.ports[0]!);
    if (ring) join(t, made[0]!.ports[2]!, made[words.length - 1]!.ports[2]!);
    return groupsByName(read(t.text()));
  };

  it.each([[false, false], [true, false], [false, true], [true, true]])("all of a joined group or none of it, whatever the order of the file (backwards: %s, in a ring: %s)", (backwards, ring) => {
    const five = Array.from({ length: 5 }, () => MISCLASSED);
    const free = chain(five, backwards, ring);
    for (const i of five.keys()) expect(free[`P${i}`]).toEqual(free.End);
    const held = chain([["DHW 1", "Domestic Cold Water", null], ...five], backwards, ring);
    for (const i of five.keys()) expect(held[`P${i + 1}`]).toEqual(held.P0);
    expect(held.P0).not.toEqual(held.End);
  });

  it("when the pipes give no classification: their system type, read as one, decides for no other piece", () => {
    const custom: Words = ["DHW 1", null, "DHW custom"];
    const elbow: Words = ["DHW 1", "Domestic Cold Water", "DHW custom"];
    const t = oneBend(["DHW 1", "Domestic Hot Water", "DHW custom"], ["DHW 1", "Domestic Hot Water", "DHW custom"], elbow);
    pipe(t, "Unsaid", [0, 9000, 3000], [3000, 9000, 3000], custom);
    expect(count(plan(t), "run_fitting")).toBe(1);
    const only = oneBend(custom, custom, elbow);
    expect(groupsByName(read(only.text()))).toEqual(groupsByName(before(read(only.text()))));
  });

  it("when no pipe states a classification; a pipe that states none doesn't count against those that do", () => {
    const unsaid: Words = ["DHW 1", null, null];
    const none = oneBend(unsaid, unsaid, MISCLASSED);
    expect(read(none.text()).groups.map((g) => g.objectType)).toEqual(["Domestic Cold Water"]);
    const some = oneBend(HOT, HOT, MISCLASSED);
    pipe(some, "Unsaid", [0, 9000, 3000], [3000, 9000, 3000], unsaid);
    pipe(some, "Two at once", [0, 12_000, 3000], [3000, 12_000, 3000], ["DHW 1", "Domestic Hot Water,Domestic Cold Water", "Domestic Hot Water"]);
    expect(count(plan(some), "run_fitting")).toBe(1);
  });

  it("when the file has a system object for it", () => {
    const t = start();
    const { a, b, elbow } = bend(t, HOT, HOT, MISCLASSED);
    const system = (name: string, type: string, ids: readonly number[]) => {
      const g = t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,'${name}',$,$,$,.${type}.`);
      t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(${ids.map((id) => `#${id}`).join(",")}),$,#${g}`);
    };
    system("Hot", "DOMESTICHOTWATER", [a.id, b.id]);
    system("Cold", "DOMESTICCOLDWATER", [elbow.id]);
    const p = plan(t);
    expect(count(p, "run_fitting")).toBe(0);
    expect(linkedReasons(p)).toEqual([DIFFERENT_SYSTEM]);
  });
});

describe("made-up lines of pipes, elbows, valves and inlets with words of every kind", () => {
  const POOL: readonly Words[] = [NO_SYSTEM, NO_SYSTEM, HOT, HOT, HOT, MISCLASSED, MISCLASSED, MISCLASSED, ["DHW 1", "Domestic Cold Water", null], COLD, ["DHW 1", "Domestic Cold Water", "Return"],
    ["DHW 1", null, null], ["DHW 1", null, "Domestic Hot Water"], ["DHW 1,DCW 1", "Domestic Hot Water,Domestic Cold Water", null], ["S 1", "Sanitary", "Sanitary"], ["S 1", "Vent", "Sanitary"], ["S 1", "Vent", "Sanitary"]];

  /** A line that turns between x and y, on one grade, level or steep enough for a drain. */
  function lineOf(seed: number): IfcText {
    let state = seed + 1;
    const pick = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 16) % n; };
    const t = start();
    pipe(t, "Hot pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT);
    pipe(t, "Drain", [0, 12_000, 3000], [3000, 12_000, 2900], ["S 1", "Sanitary", "Sanitary"]);
    pipe(t, "Return pipe", [0, 15_000, 3000], [3000, 15_000, 3000], ["DHW 1", "Domestic Hot Water Return", "Return"]);
    const drop = pick(2) * 50, back = pick(2) === 1, length = 3 + pick(7), usual = POOL[pick(POOL.length)]!;
    let at: P3 = [0, 0, 3000], alongY = false, last: number | undefined;
    for (let i = 0; i < length; i++) {
      const words = pick(3) === 0 ? POOL[pick(POOL.length)]! : pick(3) === 0 ? MISCLASSED : usual, facing: P3 = alongY ? [0, -1, 0] : [1, 0, 0], kind = i % 2 === 0 ? "pipe" : ["bend", "bend", "valve"][pick(3)];
      let piece: Piece;
      if (kind === "bend") {
        alongY = !alongY;
        piece = bendAt(t, `Elbow ${i}`, at, [-facing[0], -facing[1], 0], alongY ? [0, -1, 0] : [1, 0, 0]);
        say(t, piece, words);
      } else if (kind === "valve" && !alongY) {
        piece = valve(t, `Valve ${i}`, at[0], at[1], at[2], words);
        at = [at[0] + 100, at[1], at[2]];
      } else {
        const to: P3 = [at[0] + facing[0] * 2000, at[1] + facing[1] * 2000, at[2] - drop];
        piece = pipe(t, `Pipe ${i}`, at, to, words);
        at = to;
      }
      if (last !== undefined) back ? join(t, piece.ports[0]!, last) : join(t, last, piece.ports[0]!);
      last = piece.ports[1];
    }
    if (pick(3) === 0 && last !== undefined) join(t, last, coldInlet(t, "Inlet", at, alongY ? [0, 1, 0] : [-1, 0, 0], pick(2) === 0 ? NO_SYSTEM : MISCLASSED).ports[0]!);
    return t;
  }

  it("bring in and join all they did before, and more", () => {
    const lost: unknown[] = [];
    let moved = 0, gained = 0, inlets = 0, drains = 0;
    for (let seed = 0; seed < 300; seed++) {
      const source = read(lineOf(seed).text()), was = before(source), then = landedOf(was), now = landedOf(source);
      const missing = [...then.pieces.filter((name) => !now.pieces.includes(name)), ...then.joins.filter((name) => !now.joins.includes(name))];
      if (missing.length > 0) lost.push({ seed, missing });
      moved += source.products.filter((p, i) => p.groupIds[0] !== was.products[i]?.groupIds[0]).length;
      gained += now.pieces.length - then.pieces.length + now.joins.length - then.joins.length;
      inlets += then.joins.filter((name) => name.startsWith("Inlet")).length;
      drains += then.joins.filter((name) => name.startsWith("Pipe")).length;
    }
    expect(lost).toEqual([]);
    // The lines hold what they are meant to compare.
    for (const n of [moved, gained, inlets, drains]) expect(n).toBeGreaterThan(5);
  });
});

describe("a model that holds an import made before", () => {
  const text = oneBend(HOT, HOT, MISCLASSED).text();
  const withValve = valveOnHotPipes().text();

  /** A model with the import of `file` as it was made before, and its import record unless `record` is false. `kind`: what the hot water return's name was read as then. */
  function olderOf(file: string, record: boolean, kind?: string): ModelState {
    const made = before(readIfcFile(file, sha384(file), { sourceId: "ver-v1", label: "Sample shell", disciplines: ["architecture"] }));
    const source: ImportSource = kind === undefined ? made : { ...made, groups: made.groups.map((g) => (g.objectType === RETURN[1] ? { ...g, stated: { classId: null, ...g.stated, systemKind: kind } } : g)) };
    return all(() => {
      const host = hostModel();
      const { records } = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1" });
      // Landing left the mark it was planned with on what lost a joint.
      const unrenewed = jest.spyOn(renewedMarks, "withMarkRenewed").mockImplementation((_planned, next) => next);
      const landed = landImport(host, records).model;
      unrenewed.mockRestore();
      if (!record) return landed;
      const stored = landImportChunk(landed, [ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: "v1", planned: records })!]);
      if (!stored.ok) throw new Error(stored.error.message);
      return stored.model;
    });
  }

  it.each([[true, false], [true, true], [false, true]])("a misclassed valve on hot pipes writes back byte for byte (import record: %s, keepOriginal: %s)", (record, keepOriginal) => {
    const model = olderOf(withValve, record);
    expect(elementsOfKind(model.elements, "part")).toHaveLength(1);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(withValve), ...(keepOriginal ? { keepOriginal } : {}) }).bytes)).toBe(withValve);
  });

  it("without its import record such a valve needs keepOriginal: its connection points carry something else now, which can't be told from an edit", () => {
    expect(() => exportIfcOntoBase({ model: olderOf(withValve, false), base: bytesOfText(withValve) })).toThrow("--keep-original");
  });
  const older = (): ModelState => all(() => landImport(hostModel(), planIfcImport(before(read(text)), { model: hostModel(), referenceId: "ref", sourceKey: "v1" }).records).model);

  it("keeps what it has when the file comes in again beside it, elbow and all", () => {
    const model = older();
    expect(elementsOfKind(model.elements, "run_fitting")).toEqual([]);
    const [oldSystem] = elementsOfKind(model.elements, "mep_system");
    const again = all(() => landImport(model, planIfcImport(read(text), { model, referenceId: "ref", sourceKey: "v2" }).records));
    expect(again.dropped).toEqual([]);
    for (const kind of ["run_segment", "mep_system"] as const) for (const e of elementsOfKind(model.elements, kind)) expect(again.model.elements[e.id]).toEqual(e);
    expect(elementsOfKind(again.model.elements, "mep_system").map((s) => s.systemKind)).toEqual(["domestic_hot_water", "domestic_hot_water"]);
    const [elbow] = elementsOfKind(again.model.elements, "run_fitting");
    expect(elbow?.systemId).not.toBe(oldSystem?.id);
    // The new system stands for the same one in the file as the old.
    expect(new Set(elementsOfKind(again.model.elements, "mep_system").map((s) => s.provenance?.ifcGlobalId)).size).toBe(1);
  });

  it.each([false, true])("writes back to its file byte for byte (keepOriginal: %s)", (keepOriginal) => {
    const model = olderOf(text, true);
    expect(elementsOfKind(model.elements, "run_fitting")).toEqual([]);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) }).bytes)).toBe(text);
  });

  it.each([true, false])("a return that was read as hot water, with an elbow that comes in now, writes back byte for byte; without its record only with keepOriginal (import record: %s)", (record) => {
    const file = oneBend(RETURN, RETURN, [RETURN[0], "Domestic Cold Water", RETURN[2]]).text();
    const now = importInto(hostModel(), file).model;
    expect(elementsOfKind(now.elements, "mep_system").map((s) => s.systemKind)).toEqual(["domestic_hot_water_return"]);
    expect(elementsOfKind(now.elements, "run_fitting").map((e) => e.ports.filter((p) => p.link).length)).toEqual([2]);
    const model = olderOf(file, record, "domestic_hot_water");
    expect(elementsOfKind(model.elements, "mep_system").map((s) => s.systemKind)).toEqual(["domestic_hot_water"]);
    expect(elementsOfKind(model.elements, "run_fitting")).toEqual([]);
    const back = (keepOriginal: boolean) => exportIfcOntoBase({ model, base: bytesOfText(file), ...(keepOriginal ? { keepOriginal } : {}) });
    if (!record) expect(() => back(false)).toThrow(expect.objectContaining({ message: expect.stringContaining("--keep-original"), objects: [expect.objectContaining({ object: expect.stringContaining('mep system "DHW Return 1"') })] }));
    for (const keepOriginal of record ? [false, true] : [true]) {
      const { bytes, report } = back(keepOriginal);
      expect(textOfBytes(bytes)).toBe(file);
      expect(report.warnings.join(" / ")).toContain(`${record ? "reads it otherwise" : "any edit to it isn't in the file"}: mep system "DHW Return 1"`);
    }
  });

  it("writes a new import back to its file byte for byte", () => {
    const { model } = importInto(hostModel(), text);
    expect(elementsOfKind(model.elements, "run_fitting")).toHaveLength(1);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text) }).bytes)).toBe(text);
  });
});

describe("an older import of a hot pipe with fittings on its side", () => {
  /** Of another system type, so it stays in the system its own words make. */
  const STAYS_COLD: Words = ["DHW 1", "Domestic Cold Water", "Another type"];

  /** A hot pipe with a tap every 1.5 m, one for each of `taps`, and a hot pipe on each, which starts on the centre line of the first. */
  function tapped(...taps: readonly Words[]): string {
    const t = start();
    const main = pipe(t, "Main", [0, 0, 3000], [6000, 0, 3000], HOT);
    taps.forEach((words, i) => {
      const x = (i + 1) * 1500, id = t.product("Level 1", "IFCPIPEFITTING", `Tap ${i + 1}`, [0, 0, 0], t.body([t.extrude(t.rect(40, 100), 40, t.axis3([x, 50, 2980]))]), ".JUNCTION.");
      const side = port(t, main.id, `Side ${i + 1}`, [x, 0, 3000], [0, 1, 0]), on = port(t, id, "Trunk", [x, 0, 3000], [0, -1, 0]), out = port(t, id, "Branch", [x, 0, 3000], [0, 1, 0]);
      say(t, { id, ports: [on, out] }, words);
      const branch = pipe(t, `Branch ${i + 1}`, [x, 0, 3000], [x, 3000, 3000], HOT);
      join(t, side, on);
      join(t, out, branch.ports[0]!);
    });
    return t.text();
  }

  /** The model with an import that had the taps named in `had` on the pipe, whatever the file says of them now. */
  function olderWith(file: string, had: readonly string[]): ModelState {
    const now = before(readIfcFile(file, sha384(file), { sourceId: "ver-v1", label: "Sample shell", disciplines: ["architecture"] }));
    const hot = now.products.find((p) => p.name === "Main")!.groupIds, ids = now.products.filter((p) => had.includes(p.name ?? "")).map((p) => p.sourceId);
    const source: ImportSource = { ...now, products: now.products.map((p) => (ids.includes(p.sourceId) ? { ...p, groupIds: hot } : p)), groups: now.groups.map((g) => (hot.includes(g.sourceId) ? { ...g, memberIds: [...(g.memberIds ?? []), ...ids] } : g)) };
    return all(() => {
      const host = hostModel(), { records } = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1" });
      // Landing left the mark it was planned with on what lost a joint.
      const unrenewed = jest.spyOn(renewedMarks, "withMarkRenewed").mockImplementation((_planned, next) => next);
      const landed = landImport(host, records).model;
      unrenewed.mockRestore();
      const stored = landImportChunk(landed, [ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: "v1", planned: records })!]);
      if (!stored.ok) throw new Error(stored.error.message);
      return stored.model;
    });
  }
  const mainOf = (model: ModelState) => elementsOfKind(model.elements, "run_segment").reduce((a, b) => (b.branches.length > a.branches.length || Math.abs(b.end.x - b.start.x) > Math.abs(a.end.x - a.start.x) ? b : a));
  const back = (model: ModelState, file: string, keepOriginal = false) => textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(file), ...(keepOriginal ? { keepOriginal } : {}) }).bytes);

  it.each<[string, readonly Words[], readonly string[], number]>([
    ["its only tap is", [MISCLASSED], [], 1],
    ["one more tap is, beside one it had", [HOT, MISCLASSED], ["Tap 1"], 2],
    ["one more tap is, before one it had", [MISCLASSED, HOT], ["Tap 2"], 2],
  ])("writes back byte for byte when %s read now", (_, taps, had, now) => {
    const file = tapped(...taps), older = olderWith(file, had);
    expect(mainOf(older).branches).toHaveLength(had.length);
    expect(mainOf(importInto(hostModel(), file).model).branches).toHaveLength(now);
    expect(back(older, file)).toBe(file);
  });

  it.each<[string, readonly Words[], readonly string[], number]>([
    ["a tap it had isn't read any more", [STAYS_COLD], ["Tap 1"], 0],
    ["one of two isn't", [HOT, STAYS_COLD], ["Tap 1", "Tap 2"], 1],
    ["it has another tap than the file gives now", [STAYS_COLD, MISCLASSED], ["Tap 1"], 1],
  ])("still needs keepOriginal when %s", (_, taps, had, now) => {
    const file = tapped(...taps), older = olderWith(file, had);
    expect(mainOf(older).branches).toHaveLength(had.length);
    expect(mainOf(importInto(hostModel(), file).model).branches).toHaveLength(now);
    expect(() => back(older, file)).toThrow("--keep-original");
    expect(back(older, file, true)).toBe(file);
  });

  it("still stops, with keepOriginal too, when a person took a tap off, although the file also gives one more now", () => {
    const file = tapped(HOT, MISCLASSED), older = olderWith(file, ["Tap 1"]), main = mainOf(older);
    const edited: ModelState = { ...older, elements: { ...older.elements, [main.id]: { ...main, branches: [] } } };
    for (const keepOriginal of [false, true]) expect(() => back(edited, file, keepOriginal)).toThrow(/can't be written onto the original file/);
  });
});

/** The same with a file whose systems are objects of their own, so its pieces need no property sets: `sets` gives them some. */
describe("an older import of a piece that has one more join in the file now", () => {
  const systemOf = (t: IfcText, pieces: readonly number[], name: string, type: string, sets: boolean): string => {
    if (sets) t.pset("Notes", [...pieces], { Note: "As built" });
    t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(${pieces.map((id) => `#${id}`).join(",")}),$,#${t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,'${name}',$,$,$,.${type}.`)}`);
    return t.text();
  };
  const run = (t: IfcText, name: string, a: P3, b: P3) => segment(t, "IFCPIPESEGMENT", name, a, b, { r: 24.13 });

  /** A hot pipe with two taps on its side and a pipe on each. */
  function tapped(sets: boolean): string {
    const t = start(), main = run(t, "Main", [0, 0, 3000], [6000, 0, 3000]);
    const pieces = [1, 2].flatMap((n) => {
      const x = n * 2000, branch = run(t, `Branch ${n}`, [x, 0, 3000], [x, 3000, 3000]);
      const tap = t.product("Level 1", "IFCPIPEFITTING", `Tap ${n}`, [0, 0, 0], t.body([t.extrude(t.rect(40, 100), 40, t.axis3([x, 50, 2980]))]), ".JUNCTION.");
      join(t, port(t, main.id, `Side ${n}`, [x, 0, 3000], [0, 1, 0]), port(t, tap, "Trunk", [x, 0, 3000], [0, -1, 0]));
      join(t, port(t, tap, "Out", [x, 0, 3000], [0, 1, 0]), branch.ports[0]!);
      return [branch.id, tap];
    });
    material(t, "PVC", [main.id, pieces[0]!, pieces[2]!]);
    return systemOf(t, [main.id, ...pieces], "Domestic Hot Water", "DOMESTICHOTWATER", sets);
  }

  /** A drain, an elbow and a drain that falls `fall` mm. One that lies level was refused before flat drains came in, and the elbow comes in open there. */
  function drained(sets: boolean, fall = 100): string {
    const t = start(), a = run(t, "Upper", [0, 0, 3100], [3000, 0, 3000]), b = run(t, "Lower", [3000, 0, 3000], [3000, 3000, 3000 - fall]);
    const elbow = bendAt(t, "Elbow", [3000, 0, 3000], [-1, 0, 0], [0, 1, 0]);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    material(t, "PVC", [a.id, b.id]);
    return systemOf(t, [a.id, elbow.id, b.id], "Sanitary", "DRAINAGE", sets);
  }

  const sourceOf = (file: string): ImportSource => readIfcFile(file, sha384(file), { sourceId: "ver-v1", label: "Sample shell", disciplines: ["architecture"] });
  const idOf = (file: string, name: string) => `imp.v1.${sourceOf(file).products.find((p) => p.name === name)!.sourceId}`;
  /** An import of `file` that read `products` in it, with or without its record. */
  function importOf(file: string, products: ImportSource["products"], record: boolean): ModelState {
    const source: ImportSource = { ...sourceOf(file), products };
    return all(() => {
      const host = hostModel(), { records } = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1" });
      // Landing left the mark it was planned with on what lost a joint.
      const unrenewed = jest.spyOn(renewedMarks, "withMarkRenewed").mockImplementation((_planned, next) => next);
      const landed = landImport(host, records).model;
      unrenewed.mockRestore();
      if (!record) return landed;
      const stored = landImportChunk(landed, [ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: "v1", planned: records })!]);
      if (!stored.ok) throw new Error(stored.error.message);
      return stored.model;
    });
  }
  /** One that couldn't read the second tap. */
  const olderTapped = (file: string, record: boolean) => importOf(file, sourceOf(file).products.filter((p) => p.name !== "Tap 2"), record);
  /** One that took the lower drain for level, from before flat drains came in. */
  const olderDrained = (file: string, sets: boolean, record: boolean) => {
    const level = sourceOf(drained(sets, 0)).products.find((p) => p.name === "Lower")!;
    const refused = jest.spyOn(flatDrains, "keepFlatDrains").mockReturnValue(null);
    try {
      return importOf(file, sourceOf(file).products.map((p) => (p.name === "Lower" ? level : p)), record);
    } finally {
      refused.mockRestore();
    }
  };
  /** What the export does without and with `keepOriginal`: writes the file back as it is, or stops. */
  const back = (model: ModelState, file: string): readonly string[] => [false, true].map((keepOriginal) => {
    try {
      return textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(file), keepOriginal }).bytes) === file ? "same" : "changed";
    } catch (error) {
      if (error instanceof Error && /can't be written onto the original file|--keep-original/.test(error.message)) return "stops";
      throw error;
    }
  });
  const edit = (model: ModelState, id: string, change: object): ModelState => ({ ...model, elements: { ...model.elements, [id]: { ...model.elements[id]!, ...change } as ModelState["elements"][string] } });

  const WAYS = [true, false].flatMap((sets) => [true, false].map((record) => ({ sets, record, is: `${sets ? "with" : "without"} property sets, ${record ? "with" : "without"} a record` })));
  const NEITHER = "without property sets, without a record";

  it.each(WAYS)("writes back a pipe that gains a branch, $is, unless it has neither", ({ sets, record, is }) => {
    const file = tapped(sets), older = olderTapped(file, record), id = idOf(file, "Main");
    const branches = (model: ModelState) => elementsOfKind(model.elements, "run_segment").find((el) => el.id === id)?.branches.length;
    expect([branches(older), branches(importInto(hostModel(), file).model)]).toEqual([1, 2]);
    // With neither, nothing shows that nobody took that branch off.
    expect(back(older, file)).toEqual(is === NEITHER ? ["stops", "stops"] : ["same", "same"]);
  });

  it.each(WAYS)("stops, with keepOriginal too, for an edit to such a pipe or to the tap it had, $is", ({ sets, record }) => {
    const file = tapped(sets), older = olderTapped(file, record), id = idOf(file, "Main"), tapId = idOf(file, "Tap 1"), tap = older.elements[tapId];
    if (tap?.kind !== "run_fitting") throw new Error("the older import has the first tap");
    const along = (p: { readonly x: number; readonly y: number }) => ({ ...p, x: p.x + 300 });
    const edits: Readonly<Record<string, ModelState>> = {
      "branch taken off": edit(older, id, { branches: [] }),
      "another in its place": edit(older, id, { branches: [idOf(file, "Branch 1")] }),
      "the same twice": edit(older, id, { branches: [tapId, tapId] }),
      "pipe resized": edit(older, id, { size: { shape: "pipe", nominalMm: 50.8, material: "pvc" } }),
      "tap moved along": edit(older, tapId, { position: along(tap.position), ports: tap.ports.map((p) => ({ ...p, position: along(p.position) })) }),
    };
    expect(Object.entries(edits).map(([what, model]) => [what, ...back(model, file)])).toEqual(Object.keys(edits).map((what) => [what, "stops", "stops"]));
  });

  // Only a run that landing refused leaves a fitting open. With property sets the elbow's mark is from before that, so it
  // reads as edited and stops, with keepOriginal too. The record is made after it, so without property sets that tells.
  it.each(WAYS)("never writes back a fitting that gains a join without keepOriginal, $is", ({ sets, record, is }) => {
    const file = drained(sets), older = olderDrained(file, sets, record), id = idOf(file, "Elbow");
    const joins = (model: ModelState) => elementsOfKind(model.elements, "run_fitting").find((el) => el.id === id)?.ports.filter((p) => p.link).length;
    expect([joins(older), joins(importInto(hostModel(), file).model)]).toEqual([1, 2]);
    expect(back(older, file)).toEqual(["stops", is === "without property sets, with a record" ? "same" : "stops"]);
  });
});

it("Showcase G-919 holds its hot water pipes and elbow in the system the reader puts them in", () => {
  const t = start();
  const [h1, e1, h2] = IFC_PIPE_CHOICES_HOT.map(({ name, entity, ends, classification }) => {
    const [a, b] = ends.map((p): P3 => [p.x, p.y, p.z]) as [P3, P3];
    const piece = entity === "IfcPipeSegment" ? segment(t, "IFCPIPESEGMENT", name, a, b, { r: 15.875 / 2 }) : bendAt(t, name, a, [-1, 0, 0], [0, 1, 0]);
    say(t, piece, ["G-919 Hot Water", classification, "Domestic Hot Water"]);
    return piece;
  });
  join(t, h1!.ports[1]!, e1!.ports[0]!);
  join(t, h2!.ports[0]!, e1!.ports[1]!);
  const told = read(t.text());
  const shown = ifcPipeChoicesSource();
  const names = IFC_PIPE_CHOICES_HOT.map((piece) => piece.name);
  const groupIds = (source: ImportSource) => names.map((name) => source.products.find((p) => p.name === name)?.groupIds);
  expect(groupIds(told)).toEqual(groupIds(shown));
  const kinds = (source: ImportSource) => names.map((name) => source.products.find((p) => p.name === name)).map((p) => [p?.entity, p?.predefinedType, p?.generalEntities]);
  expect(kinds(told)).toEqual(kinds(shown));
  const [group] = told.groups;
  expect(shown.groups.find((g) => g.sourceId === group?.sourceId)).toMatchObject({ entity: group?.entity, name: group?.name, objectType: group?.objectType, madeFrom: group?.madeFrom });
});
