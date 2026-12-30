/**
 * @jest-environment node
 *
 * Revit can class a fitting or valve otherwise than the pipes of its own system: every pipe of "DHW 1" says "Domestic
 * Hot Water", and the elbows between them, of the same system name and system type, say "Domestic Cold Water". The
 * reader made two systems from that, so each elbow stayed linked: "the file puts it in a different system from the run
 * it joins". Now the pipes decide what their system carries, and a piece of the same name and type goes with them.
 *
 * It goes nowhere when its system type isn't theirs, when it or they give none, when the pipes themselves disagree,
 * or when it is joined to something that stays in the system it would leave, straight or through other pieces. The file's own words stay on it either way.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { elementsOfKind, ifcImportRecord, landImport, landImportChunk, planIfcImport, type ImportSource, type MepSystem, type ModelState } from "@permitzip/bim-kernel";
import { IFC_PIPE_CHOICES_HOT, ifcPipeChoicesSource } from "../../bim-first-party/src/seed/showcase-ifc-pipe-choices";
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
const oneBend = (a: Words, b: Words, elbow: Words, reversed = false): IfcText => {
  const t = start();
  bend(t, a, b, elbow, 0, reversed);
  return t;
};

const systems = (p: ReturnType<typeof plan>) => p.records.filter((r): r is MepSystem => r.kind === "mep_system").map((s) => `${s.name}: ${s.systemKind}`);
const count = (p: ReturnType<typeof plan>, kind: "run_segment" | "run_fitting") => p.records.filter((r) => r.kind === kind).length;
const read = (text: string): ImportSource => readIfcSource(text, READ);
/** Each product's system words by its name, as the reader made its group. */
const groupsByName = (source: ImportSource) => Object.fromEntries(source.products.map((p) => [p.name, p.groupIds]));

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
    const t = oneBend(HOT, HOT, HOT);
    const id = t.product("Level 1", "IFCVALVE", "Valve", [0, 0, 0], t.body([t.extrude(t.rect(50, 50), 50, t.axis3([1000, 0, 3000]))]), "$");
    say(t, { id, ports: [] }, MISCLASSED);
    const groups = groupsByName(read(t.text()));
    expect(groups.Valve).toEqual(groups["Pipe A0"]);
  });

  it("moves a duct's fitting as it does a pipe's", () => {
    const t = start();
    const words: Words = ["Air 1", "Supply Air", "Supply Air"];
    const duct = segment(t, "IFCDUCTSEGMENT", "Duct", [0, 0, 3000], [3000, 0, 3000], { w: 400, h: 300 });
    const cap = fitting(t, "IFCDUCTFITTING", "Cap", [3000, 0, 3000], [[3000, 0, 3000.001]]);
    say(t, duct, words);
    say(t, cap, ["Air 1", "Exhaust Air", "Supply Air"]);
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

  /** Cold pipes with no system type: a misclassed elbow on them would be drawn away by the typed hot pipe elsewhere. */
  const STAYS: Words = ["DHW 1", "Domestic Cold Water", null];
  const NO_SYSTEM: Words = ["", null, null];
  const hotElsewhere = (t: IfcText) => pipe(t, "Hot pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT);
  /** A run along x at y 0, turned up at 3000 by the elbow: the pipe after it, and one more straight on from that. */
  const threePipes = (first: Words, elbow: Words, second: Words, third: Words) => {
    const t = start();
    const { b } = bend(t, first, second, elbow);
    const c = pipe(t, "Pipe C", [3000, 3000, 3000], [3000, 6000, 3000], third);
    join(t, b.ports[1]!, c.ports[0]!);
    return t;
  };
  const systemOf = (p: ReturnType<typeof plan>) => {
    const names = new Map(p.records.flatMap((r) => (r.kind === "mep_system" ? [[r.id, `${r.name}: ${r.systemKind}`] as const] : [])));
    return p.records.flatMap((r) => (r.kind === "run_segment" || r.kind === "run_fitting" ? [names.get(r.systemId)] : [])).sort();
  };
  const COLD_KIND = "DHW 1: domestic_cold_water", HOT_KIND = "DHW 1: domestic_hot_water";

  it("when a pipe in no system joins it to a pipe that stays: all of it still comes in together", () => {
    const parts = [NO_SYSTEM, MISCLASSED, NO_SYSTEM, STAYS] as const;
    const without = plan(threePipes(...parts));
    const t = threePipes(...parts);
    hotElsewhere(t);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(systemOf(p)).toEqual([...systemOf(without), HOT_KIND]);
    expect(systemOf(p).filter((name) => name === COLD_KIND)).toHaveLength(4);
  });

  it("when two pipes in no system, one after the other, are between them", () => {
    const t = start();
    const { b } = bend(t, NO_SYSTEM, NO_SYSTEM, MISCLASSED);
    const c = pipe(t, "Pipe C", [3000, 3000, 3000], [3000, 6000, 3000], NO_SYSTEM);
    const d = pipe(t, "Pipe D", [3000, 6000, 3000], [3000, 9000, 3000], STAYS);
    join(t, b.ports[1]!, c.ports[0]!);
    hotElsewhere(t);
    const elbowAndEnds = () => {
      const groups = groupsByName(read(t.text()));
      return [groups["Elbow 0"], groups["Pipe D"], groups["Hot pipe"]].map((g) => g?.[0]);
    };
    // Until the last join is there, nothing holds the elbow.
    const [free, , hot] = elbowAndEnds();
    expect(free).toBe(hot);
    join(t, c.ports[1]!, d.ports[0]!);
    const [held, cold] = elbowAndEnds();
    expect(held).toBe(cold);
  });

  it.each(["IFCVALVE", "IFCPIPEFITTING"] as const)("when it joins an %s that stays, or another piece that does", (entity) => {
    const t = start();
    const piece = (kind: typeof entity, name: string, x: number, words: Words) => {
      const id = t.product("Level 1", kind, name, [0, 0, 0], t.body([t.extrude(t.rect(50, 50), 50, t.axis3([x, 0, 3000]))]), "$");
      const made = { id, ports: [port(t, id, "In", [x - 25, 0, 3000], [-1, 0, 0]), port(t, id, "Out", [x + 25, 0, 3000], [1, 0, 0])] };
      say(t, made, words);
      return made;
    };
    hotElsewhere(t);
    const stays = piece(entity, "Stays", 0, STAYS), next = piece("IFCPIPEFITTING", "Next", 50, MISCLASSED), last = piece(entity, "Last", 100, MISCLASSED);
    piece("IFCPIPEFITTING", "Alone", 5000, MISCLASSED);
    join(t, next.ports[0]!, stays.ports[1]!);
    join(t, next.ports[1]!, last.ports[0]!);
    const groups = groupsByName(read(t.text()));
    expect(groups.Next).toEqual(groups.Stays);
    expect(groups.Last).toEqual(groups.Stays);
    expect(groups.Alone).toEqual(groups["Hot pipe"]);
    expect(groups.Stays).not.toEqual(groups["Hot pipe"]);
  });

  /** Each product's group, by name, with the file written forwards and backwards; they must agree. */
  const groupsEitherWay = (write: (t: IfcText, backwards: boolean) => void) => {
    const [forwards, backwards] = [false, true].map((back) => {
      const t = start();
      write(t, back);
      return Object.fromEntries(Object.entries(groupsByName(read(t.text()))).sort(([a], [b]) => a.localeCompare(b)));
    });
    expect(backwards).toEqual(forwards);
    return forwards!;
  };
  /** Pieces in a line along x, each joined to the next, and the last to the first in a loop; written last first when `backwards`. */
  const line = (t: IfcText, words: readonly Words[], { backwards = false, loop = false, y = 0 } = {}) => {
    const order = words.map((_, i) => i);
    const made = new Map<number, Piece>();
    for (const i of backwards ? order.reverse() : order) {
      made.set(i, pieceAt(t, `P${i}`, i, y, words[i]!));
    }
    for (const i of made.keys()) {
      const next = made.get(i + 1) ?? (loop ? made.get(0) : undefined);
      if (next) join(t, made.get(i)!.ports[1]!, next.ports[0]!);
    }
  };
  /** A pipe for words of no system or of hot or staying pipes; a fitting for the rest. */
  const pieceAt = (t: IfcText, name: string, i: number, y: number, words: Words): Piece => {
    if (words === NO_SYSTEM || words === STAYS || words === HOT) return pipe(t, name, [i * 1000, y, 3000], [i * 1000 + 1000, y, 3000], words);
    const piece = fitting(t, "IFCPIPEFITTING", name, [i * 1000 + 500, y, 3000], [[i * 1000, y, 3000], [i * 1000 + 1000, y, 3000]]);
    say(t, piece, words);
    return piece;
  };

  it("in a chain of any length, whichever end the file writes first", () => {
    const chain = [STAYS, ...Array.from({ length: 6 }, () => [MISCLASSED, NO_SYSTEM]).flat()];
    const held = groupsEitherWay((t, backwards) => { line(t, chain, { backwards }); pipe(t, "Hot pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT); });
    for (let i = 1; i < chain.length; i += 2) expect(held[`P${i}`]).toEqual(held.P0);
    const free = groupsEitherWay((t, backwards) => { line(t, chain.slice(1), { backwards }); pipe(t, "Hot pipe", [0, 9000, 3000], [3000, 9000, 3000], HOT); });
    for (let i = 0; i < chain.length - 1; i += 2) expect(free[`P${i}`]).toEqual(free["Hot pipe"]);
  });

  it("in a loop: all of it stays with one piece that does, and all of it moves without one", () => {
    const loop = [MISCLASSED, NO_SYSTEM, MISCLASSED, NO_SYSTEM];
    const groups = (words: readonly Words[]) => groupsEitherWay((t, backwards) => { line(t, words, { backwards, loop: true }); hotElsewhere(t); });
    const held = groups([...loop, STAYS]);
    expect([held.P0, held.P2]).toEqual([held.P4, held.P4]);
    const free = groups(loop);
    expect([free.P0, free.P2]).toEqual([free["Hot pipe"], free["Hot pipe"]]);
  });

  it("when a pipe in no system is between it and a piece that would go to another system, so that pipe still comes in", () => {
    const RETURN: Words = ["DHW 1", "Domestic Hot Water Return", "Return"];
    const words = [MISCLASSED, NO_SYSTEM, ["DHW 1", "Domestic Cold Water", "Return"]] as const;
    const write = (t: IfcText, backwards: boolean) => {
      line(t, words, { backwards });
      hotElsewhere(t);
      pipe(t, "Return pipe", [0, 12_000, 3000], [3000, 12_000, 3000], RETURN);
    };
    const groups = groupsEitherWay(write);
    expect(groups.P0).toEqual(["revit system: Domestic Cold Water / DHW 1"]);
    expect(groups.P2).toEqual(groups.P0);
    const t = start();
    write(t, false);
    expect(systemOf(plan(t))).toContain(COLD_KIND);
  });

  it("but a pipe in no system that joins only pieces that move goes with them", () => {
    const t = threePipes(NO_SYSTEM, MISCLASSED, NO_SYSTEM, HOT);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(systemOf(p)).toEqual([HOT_KIND, HOT_KIND, HOT_KIND, HOT_KIND]);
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

/** The source as the reader gave it before: the elbow in a system of its own words. */
function before(source: ImportSource): ImportSource {
  const [hot] = source.groups;
  const elbow = source.products.find((p) => p.name === "Elbow 0");
  if (!hot || !elbow) throw new Error("the file has one system and an elbow");
  const cold = { ...hot, sourceId: "revit system: Domestic Cold Water / DHW 1", objectType: "Domestic Cold Water", memberIds: [elbow.sourceId] };
  return {
    ...source,
    groups: [{ ...hot, memberIds: (hot.memberIds ?? []).filter((id) => id !== elbow.sourceId) }, cold],
    products: source.products.map((p) => (p === elbow ? { ...p, groupIds: [cold.sourceId] } : p)),
  };
}

describe("a model that holds an import made before", () => {
  const text = oneBend(HOT, HOT, MISCLASSED).text();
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
    const source = before(readIfcFile(text, sha384(text), { sourceId: "ver-v1", label: "Sample shell", disciplines: ["architecture"] }));
    const model = all(() => {
      const host = hostModel();
      const { records } = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1" });
      const landed = landImport(host, records).model;
      const record = ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: "v1", planned: records });
      if (!record) throw new Error("no record");
      const stored = landImportChunk(landed, [record]);
      if (!stored.ok) throw new Error(stored.error.message);
      return stored.model;
    });
    expect(elementsOfKind(model.elements, "run_fitting")).toEqual([]);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) }).bytes)).toBe(text);
  });

  it("writes a new import back to its file byte for byte", () => {
    const { model } = importInto(hostModel(), text);
    expect(elementsOfKind(model.elements, "run_fitting")).toHaveLength(1);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text) }).bytes)).toBe(text);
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
