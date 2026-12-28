/**
 * @jest-environment node
 *
 * `exportIfcOntoBase`: import an IFC file, change the model, and write it back onto the same file. Objects nobody
 * touched keep their bytes, moved ones get a new placement and nothing else, and any other change stops the export and
 * names the object. Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, gatedRecordFeatures, landImport, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { GeometryReader, IfcBaseRefusal, danglingReferences, exportIfc, exportIfcOntoBase, importIfc, readStep, type BasePlacement, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { hostedCuts, keptSetsCurrent, keptSetsFingerprint } from "../../bim-kernel/src/import/kept-sets";
import rooftopUnit from "../../bim-script/examples/rooftop-unit";
import { LINK, linesOf, names, scene, went } from "./base-fixtures";
import { IfcText, architectureAndStructure, hostModel } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const MODEL = hostModel();

function imported(text: string, link?: BasePlacement, host = MODEL, label = "Sample"): ModelState {
  return withUpgradePolicy(() => true, () => {
    const plan = importIfc(text, { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label, disciplines: ["architecture"], ...(link ? { placement: link } : {}) });
    return landImport(host, plan.records).model;
  });
}

/** Saved and opened, as a model file is. */
const saved = (m: ModelState): ModelState => JSON.parse(JSON.stringify(m)) as ModelState;

function run(m: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function find(m: ModelState, kind: string, mark?: string): BimElement {
  const el = Object.values(m.elements).find((e) => e.kind === kind && "provenance" in e && e.provenance?.ifcGlobalId && (mark === undefined || JSON.stringify(e).includes(`"${mark}"`)));
  if (!el) throw new Error(`no ${kind} ${mark ?? ""}`);
  return el;
}
const byName = (m: ModelState, text: string, name: string): BimElement => {
  const id = names(text).get(name);
  const el = Object.values(m.elements).find((e) => "provenance" in e && e.provenance?.ifcGlobalId === id);
  if (!el) throw new Error(`no ${name}`);
  return el;
};
const move = (m: ModelState, el: BimElement, x: number, y: number): ModelState => run(m, { type: "move_elements", ids: [el.id], delta: { x, y } });
const patchOf = (m: ModelState, id: string, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...m.elements[id], ...fields } as BimElement } });
const without = (m: ModelState, ...ids: string[]): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => !ids.includes(id))) });

const back = (m: ModelState, text: string, placement?: BasePlacement): IfcBaseExportResult => exportIfcOntoBase({ model: saved(m), base: bytesOfText(text), ...(placement ? { placement } : {}) });
const textFrom = (r: IfcBaseExportResult): string => textOfBytes(r.bytes);

function refusal(m: ModelState, text: string, placement?: BasePlacement): string {
  try {
    back(m, text, placement);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
  throw new Error("the export went through");
}

/** `now` with the marks of the import as they were in `was`, as a version that didn't renew them left it. */
const withMarksOf = (was: ModelState, now: ModelState): ModelState => ({ ...now, elements: Object.fromEntries(Object.entries(now.elements).map(([id, e]) => {
  const before = was.elements[id];
  return [id, before && "provenance" in before && before.provenance ? { ...e, provenance: before.provenance } : e];
})) as ModelState["elements"] });

/** A material whose colour the file states. */
function colour(t: IfcText, name: string, rgb: string): number {
  const m = t.add("IFCMATERIAL", `'${name}',$,$`);
  const shade = t.add("IFCSURFACESTYLESHADING", `#${t.add("IFCCOLOURRGB", `$,${rgb}`)},$`);
  const item = t.add("IFCSTYLEDITEM", `$,(#${t.add("IFCSURFACESTYLE", `'${name}',.BOTH.,(#${shade})`)}),$`);
  t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${t.add("IFCSTYLEDREPRESENTATION", `#${t.context},'Style','Material',(#${item})`)}),#${m}`);
  return m;
}

const changedLines = (a: string, b: string): string[] => linesOf(b).filter((l) => !linesOf(a).includes(l));
/** Records nothing names, by number. */
function unused(text: string): number[] {
  const named = new Set([...text.matchAll(/#(\d+)(?!\d*\s*=)/g)].map((m) => Number(m[1])));
  return [...readStep(text).entities.keys()].filter((id) => !named.has(id));
}

/** What the model says about the imported objects, without edit bookkeeping and the import's own mark. */
function facts(m: ModelState): unknown[] {
  return Object.values(m.elements).filter((e) => e.id.startsWith("imp.")).map((e) => {
    const { version: _v, authoredRev: _a, provenance: _p, classSource: _s, schemaVersion: _r, ...rest } = JSON.parse(JSON.stringify(e)) as Record<string, unknown>;
    // The app moves a component's own position and leaves its point placement behind; the position is the one that counts.
    if (rest.kind === "component") delete rest.placement;
    return JSON.parse(JSON.stringify(rest, (_k, v: unknown) => (typeof v === "number" ? Math.round(v * 100) / 100 + 0 : v))) as unknown;
  });
}

describe("nothing changed", () => {
  it("gives the file back byte for byte", () => {
    const text = scene();
    const r = back(imported(text), text);
    expect(textFrom(r)).toBe(text);
    expect(r.report).toMatchObject({ moved: [], missing: [], changedRecords: 0, addedRecords: 0, linked: 1 });
  });

  it.each(["IFCLENGTHMEASURE", "IFCPOSITIVELENGTHMEASURE", "IFCNONNEGATIVELENGTHMEASURE"])("moves a table by 1,000 mm in yards defined as three feet with %s", (measure) => {
    const text = scene("ft").replace(/IFCUNITASSIGNMENT\(\(#(\d+)\)\);/,
      `IFCUNITASSIGNMENT((#810002));\n#810001=IFCMEASUREWITHUNIT(${measure}(3.),#$1);\n#810002=IFCCONVERSIONBASEDUNIT(#1,.LENGTHUNIT.,'YARD',#810001);`);
    const tableX = (file: string) => {
      const step = readStep(file);
      const table = [...step.entities.values()].find(e => e.type === "IFCFURNISHINGELEMENT")!;
      return new GeometryReader(step, 3 * 304.8).placement(table.args[5]).o.x;
    };
    const m = imported(text);
    expect(textFrom(back(m, text))).toBe(text);
    const written = textFrom(back(move(m, byName(m, text, "Table"), 1000, 0), text));
    expect(tableX(written) - tableX(text)).toBeCloseTo(1000, 4);
  });

  it.each([
    ["missing", "IFCUNITASSIGNMENT(())", "it has no length unit"],
    ["ambiguous", "IFCUNITASSIGNMENT((#1,#810003));\n#810003=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)", "it has 2 length units"],
    ["cyclic", "IFCUNITASSIGNMENT((#810003));\n#810003=IFCCONVERSIONBASEDUNIT(#1,.LENGTHUNIT.,'ODD',#810004);\n#810004=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#810003)", "doesn't say how long it is"],
  ])("leaves bytes alone but refuses movement when the project length unit is %s", (_reason, unit, why) => {
    const text = scene("m").replace(/IFCUNITASSIGNMENT\(\(#\d+\)\)/, unit);
    const m = imported(text);
    expect(textFrom(back(m, text))).toBe(text);
    expect(refusal(move(m, byName(m, text, "Table"), 300, 0), text)).toContain(why);
  });

  it("counts a move there and back as nothing", () => {
    const text = scene("ft");
    const m = imported(text, LINK);
    const table = find(m, "component");
    expect(textFrom(back(move(move(m, table, 333.3, -77.7), table, -333.3, 77.7), text, LINK))).toBe(text);
    // Every edit rounds to a thousandth, so that much is left over at most.
    const at = Reflect.get(table, "position") as { x: number; y: number };
    expect(textFrom(back(patchOf(m, table.id, { position: { x: at.x + 0.001, y: at.y - 0.001 } }), text, LINK))).toBe(text);
  });

  it("isn't stopped by a record's layout or a class MutinyBIM fills in by itself", () => {
    const text = scene();
    const m = imported(text);
    const table = find(m, "component");
    const { classId: _c, classSource: _s, ...bare } = table as unknown as Record<string, unknown>;
    const m2 = { ...m, elements: { ...m.elements, [table.id]: { ...bare, classId: "arch.furniture", classSource: "recognised", schemaVersion: 7 } as unknown as BimElement } };
    expect(textFrom(back(m2, text))).toBe(text);
  });

  it("isn't stopped by a lock or a note on how settled a value is, and says those aren't in the file", () => {
    const text = scene();
    const m = imported(text);
    const table = find(m, "component");
    const r = back(patchOf(m, table.id, { locked: { by: "u" }, valueBasis: { height: "assumed" } }), text);
    expect(textFrom(r)).toBe(text);
    expect(r.report.warnings.join("\n")).toMatch(/IFC files don't carry them/);
  });
});

describe.each([undefined, LINK])("moves, with the link at %p", (link) => {
  const turn = ((link?.rotationDeg ?? 0) * Math.PI) / 180;
  /** A shift in the model as the file's own world has it. */
  const inFile = (x: number, y: number) => [x * Math.cos(turn) + y * Math.sin(turn), -x * Math.sin(turn) + y * Math.cos(turn)].map((v) => Math.round(v * 1000) / 1000 + 0);

  it.each(["mm", "m", "ft", "in"] as const)("in %s: each object goes where the model has it, alone, and comes back in there", (unit) => {
    const text = scene(unit);
    const m = imported(text, link);
    const cases: ReadonlyArray<readonly [ModelState, Record<string, unknown>, number]> = [
      [move(m, find(m, "component"), 300, 200), { Table: [...inFile(300, 200), 0, 0, 0] }, 1],
      [move(m, find(m, "part"), -50.5, 0.4), { Diffuser: [...inFile(-50.5, 0.4), 0, 0, 0] }, 1],
      [move(m, byName(m, text, "Wall B"), 300, 200), { "Wall B": [...inFile(300, 200), 0, 0, 0] }, 1],
      // A wall takes its doors and their holes along.
      [move(m, byName(m, text, "Wall A"), 300, 200), Object.fromEntries(["Wall A", "Door", "Door 2", "Opening", "Opening 2"].map((n) => [n, [...inFile(300, 200), 0, 0, 0]])), 5],
    ];
    for (const [edited, expected, lines] of cases) {
      const r = back(edited, text, link);
      const after = textFrom(r);
      const moved = went(text, after);
      expect(Object.keys(moved).sort()).toEqual(Object.keys(expected).sort());
      for (const [name, d] of Object.entries(moved)) (expected[name] as number[]).forEach((v, i) => expect(Math.abs(d[i]! - v)).toBeLessThan(0.003));
      expect(changedLines(text, after)).toHaveLength(lines);
      expect(linesOf(after)).toHaveLength(linesOf(text).length);
      expect(unused(after)).toEqual(unused(text));
      const again = imported(after, link);
      expect(facts(again)).toEqual(facts(edited));
      expect(textFrom(back(again, after, link))).toBe(after);
    }
  });

  it("a door slides along its wall with its own hole, and the other door stays", () => {
    const text = scene();
    const m = imported(text, link);
    const door = find(m, "opening", "D-1");
    const r = back(move(m, door, ...([400 * Math.cos(turn), 400 * Math.sin(turn)] as const)), text, link);
    const moved = went(text, textFrom(r));
    expect(Object.keys(moved).sort()).toEqual(["Door", "Opening"]);
    for (const d of Object.values(moved)) expect(Math.abs(d[0]! - 400)).toBeLessThan(0.003);
    expect(r.report.moved.map((o) => o.entity)).toEqual(["IfcDoor"]);
  });

  it.each([15, 90, 213])("a part turned by %d degrees, raised and moved keeps its own shape and spot", (angleDeg) => {
    const text = scene("m");
    const m = imported(text, link);
    const part = find(m, "part");
    const turnedModel = run(m, { type: "rotate_elements", ids: [part.id], angleDeg });
    const edited = run(turnedModel, { type: "move_elements", ids: [part.id], delta: { x: 1000, y: -500 }, dzMm: 25 });
    const r = back(edited, text, link);
    const after = textFrom(r);
    expect(Object.keys(went(text, after))).toEqual(["Diffuser"]);
    // Its axis had no directions of its own: both are written now, as the schema asks.
    expect(changedLines(text, after).filter((l) => l.includes("IFCDIRECTION"))).toHaveLength(2);
    expect(facts(imported(after, link))).toEqual(facts(edited));
  });
});

describe("several edits, and small ones", () => {
  it("two objects moved differently, one of them by less than a millimetre", () => {
    const text = scene("in");
    const m = imported(text);
    const edited = move(move(m, find(m, "component"), 0.3, 0), find(m, "part"), 1000, 1000);
    const r = back(edited, text);
    expect(went(text, textFrom(r))).toEqual({ Table: [0.3, 0, 0, 0, 0], Diffuser: [1000, 1000, 0, 0, 0] });
  });

  it("a storey that merged into the model's own level keeps its record", () => {
    const text = scene().replace("'Level 1'", "'Ground'");
    const m = imported(text);
    expect(Object.values(m.elements).filter((e) => e.kind === "level").map((e) => e.id)).toContain("L1");
    const after = textFrom(back(move(m, find(m, "component"), 10, 10), text));
    expect(after).toContain("'Ground'");
  });

  it("two storeys with one name: the level named after the link still matches", () => {
    const text = scene().replace("'Level 2'", "'Level 1'");
    const m = imported(text, undefined, MODEL, "North block");
    expect(Object.values(m.elements).flatMap((e) => (e.kind === "level" ? [e.name] : []))).toContain("Level 1 (North block)");
    const r = back(m, text);
    expect(textFrom(r)).toBe(text);
    // The import gave that name to its own level, so it isn't one that differs.
    expect(r.report.warnings.join("\n")).not.toMatch(/level "/i);
  });

  it("a roof made of its slabs moves with them", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const place = t.place(t.storeyPlacements.get("Level 1")!, t.axis3([0, 0, 2400]));
    const roof = t.add("IFCROOF", `${t.guid()},$,'Roof',$,$,#${place},$,$,.NOTDEFINED.`);
    t.contained.set(t.storeys.get("Level 1")!, [roof]);
    const c = 1 / Math.hypot(1, 0.25);
    const parts = ([1, -1] as const).map((up, i) => {
      const position = t.axis3([6000, 2000 + i * 4000, 500], [0, -0.25 * up * c, c], [1, 0, 0]);
      const along = [0, 0.25 * up * c, c] as const;
      const own = t.place(place, t.axis3([0, 0, 0]));
      return t.add("IFCSLAB", `${t.guid()},$,'Plane ${i + 1}',$,$,#${own},#${t.body([t.extrude(t.rect(12_000, 4000 / c), 40, position, along)])},$,.ROOF.`);
    });
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${roof},(${parts.map((p) => `#${p}`).join(",")})`);
    // A second object, still, so it shows where the link is.
    t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    const text = t.text();
    const m = imported(text);
    const rec = find(m, "architecture.roof");
    expect(rec).toHaveProperty("provenance.ifcPartGlobalIds", [expect.any(String), expect.any(String)]);
    const shift = (v: unknown): unknown => Array.isArray(v) ? v.map(shift) : typeof v === "object" && v !== null ? ("x" in v && "y" in v ? { ...v, x: Number(v.x) + 500, y: Number(v.y) } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x)]))) : v;
    const outlined = Object.fromEntries(["outline", "placement"].flatMap((k) => (Reflect.has(rec, k) ? [[k, shift(Reflect.get(rec, k))]] : [])));
    const r = back(patchOf(m, rec.id, outlined), text);
    expect(went(text, textFrom(r))).toEqual({ Roof: [500, 0, 0, 0, 0], "Plane 1": [500, 0, 0, 0, 0], "Plane 2": [500, 0, 0, 0, 0] });
    // The planes stand under the roof, so its own line is the only one that changes.
    expect(changedLines(text, textFrom(r))).toHaveLength(1);
  });
});

describe("records other objects use too are never changed", () => {
  /** The table's placement, axis and point, and what else uses each. */
  const shared = (what: "placement" | "axis" | "point" | "directions") =>
    scene("mm", (t, _k, ids) => {
      const lines = (t as unknown as { lines: string[] }).lines;
      const ref = (id: number, i: number) => Number([...(lines[id - 1] ?? "").matchAll(/#(\d+)/g)].map((m) => m[1])[i]);
      const place = ref(ids.table!, 1);
      const rel = ref(place, 1);
      const axis = ref(place, 2);
      const point = ref(axis, 1);
      let own = place;
      if (what === "axis") own = t.add("IFCLOCALPLACEMENT", `#${rel},#${axis}`);
      if (what === "point") own = t.place(rel, t.add("IFCAXIS2PLACEMENT3D", `#${point},$,$`));
      if (what === "directions") {
        const [z, x] = [t.dir(0, 0, 1), t.dir(1, 0, 0)];
        lines[axis - 1] = `#${axis}=IFCAXIS2PLACEMENT3D(#${point},#${z},#${x});`;
        own = t.place(rel, t.add("IFCAXIS2PLACEMENT3D", `#${t.pt(9000, 9000, 0)},#${z},#${x}`));
      }
      const chair = t.add("IFCFURNISHINGELEMENT", `${t.guid()},$,'Chair',$,$,#${own},#${t.body([t.extrude(t.rect(500, 500), 450)])},$`);
      t.contained.get(t.storeys.get("Level 1")!)!.push(chair);
    });

  it.each(["placement", "axis", "point", "directions"] as const)("a shared %s: the other object stays, then both move and nothing is left over", (what) => {
    const text = shared(what);
    const m = imported(text);
    const [table, chair] = [byName(m, text, "Table"), byName(m, text, "Chair")];
    const one = back(move(m, table, 300, 200), text);
    expect(went(text, textFrom(one))).toEqual({ Table: [300, 200, 0, 0, 0] });
    expect(unused(textFrom(one))).toEqual(unused(text));
    // The one that stays keeps its own line: only the moved object may name a new record.
    expect(textFrom(one)).toContain(linesOf(text).find((l) => l.includes("'Chair'"))!);
    const two = back(move(move(m, table, 300, 200), chair, -100, 0), text);
    expect(went(text, textFrom(two))).toEqual({ Table: [300, 200, 0, 0, 0], Chair: [-100, 0, 0, 0, 0] });
    expect(unused(textFrom(two))).toEqual(unused(text));
    expect(danglingReferences(readStep(textFrom(two)))).toEqual([]);
    expect(facts(imported(textFrom(two)))).toEqual(facts(move(move(m, table, 300, 200), chair, -100, 0)));
  });
});

describe("what is placed relative to a moved object", () => {
  /** A lamp on the table (linked: it has no body), with a bulb on the lamp, and a port of the diffuser. */
  const withChildren = () =>
    scene("mm", (t, _k, ids) => {
      const lines = (t as unknown as { lines: string[] }).lines;
      const placeOf = (id: number) => Number([...(lines[id - 1] ?? "").matchAll(/#(\d+)/g)][1]?.[1]);
      const lampAt = t.place(placeOf(ids.table!), t.axis3([100, 100, 750]));
      const lamp = t.add("IFCCURTAINWALL", `${t.guid()},$,'Lamp',$,$,#${lampAt},$,$,.NOTDEFINED.`);
      const bulb = t.add("IFCCURTAINWALL", `${t.guid()},$,'Bulb',$,$,#${t.place(lampAt, t.axis3([0, 0, 300]))},$,$,.NOTDEFINED.`);
      t.contained.get(t.storeys.get("Level 1")!)!.push(lamp, bulb);
      const port = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Port',$,$,#${t.place(placeOf(ids.diffuser!), t.axis3([0, 0, 300]))},$,.SINK.,.DUCT.,.SUPPLYAIR.`);
      t.add("IFCRELNESTS", `${t.guid()},$,$,$,#${ids.diffuser},(#${port})`);
    });

  it("its ports go with it, and anything else stays where it was and is named", () => {
    const text = withChildren();
    const m = imported(text);
    const r = back(move(move(m, find(m, "component"), 300, 200), find(m, "part"), 1000, 0), text);
    expect(went(text, textFrom(r))).toEqual({ Table: [300, 200, 0, 0, 0], Diffuser: [1000, 0, 0, 0, 0], Port: [1000, 0, 0, 0, 0] });
    expect(r.report.stayed.map((o) => o.name)).toEqual(["Lamp"]);
    expect(r.report.warnings.join("\n")).toContain('"Lamp"');
  });

  it("a turned object leaves them too", () => {
    const text = withChildren().replace("IFCFURNISHINGELEMENT", "IFCAIRTERMINAL").replace(/('Table',\$,\$,#\d+,#\d+,\$)\)/, "$1,.DIFFUSER.)");
    const m = imported(text);
    const table = byName(m, text, "Table");
    const r = back(run(m, { type: "rotate_elements", ids: [table.id], angleDeg: 40 }), text);
    expect(Object.keys(went(text, textFrom(r)))).toEqual(["Table"]);
  });
});

describe("a change it can't write stops the export and names the object", () => {
  const text = scene();
  let m: ModelState;
  beforeAll(() => {
    m = imported(text);
  });

  const edits: ReadonlyArray<readonly [string, (m: ModelState) => ModelState, RegExp]> = [
    ["a wall made higher", (x) => patchOf(x, byName(x, text, "Wall A").id, { height: 3300 }), /IfcWall "Wall A".*changed: height/],
    ["a wall made longer", (x) => { const w = byName(x, text, "Wall A"); return patchOf(x, w.id, { end: { x: 7000, y: 0 } }); }, /IfcWall "Wall A".*changed: end\n?[^]*|joined to it/],
    ["a wall moved and turned", (x) => patchOf(x, byName(x, text, "Wall A").id, { start: { x: 0, y: 100 }, end: { x: 6000, y: 300 } }), /IfcWall "Wall A".*changed: start, end/],
    ["a door made wider", (x) => patchOf(x, find(x, "opening", "D-1").id, { width: 1000 }), /IfcDoor "Door".*changed: width/],
    ["a door slid and made wider", (x) => patchOf(x, find(x, "opening", "D-1").id, { width: 1000, offset: 1600 }), /IfcDoor "Door".*changed: /],
    ["a door in another wall", (x) => patchOf(x, find(x, "opening", "D-1").id, { hostId: byName(x, text, "Wall B").id }), /IfcDoor "Door".*changed: hostId/],
    ["a new mark", (x) => patchOf(x, find(x, "part").id, { mark: "SD-9" }), /IfcAirTerminal "Diffuser".*changed: mark/],
    ["another level", (x) => patchOf(x, find(x, "part").id, { levelId: "L1" }), /IfcAirTerminal "Diffuser".*changed: levelId/],
    ["another type", (x) => patchOf(x, find(x, "part").id, { typeId: "other" }), /IfcAirTerminal "Diffuser".*changed: typeId/],
    ["a value", (x) => { const w = byName(x, text, "Wall A"); return patchOf(x, w.id, { values: { ...(Reflect.get(w, "values") as object), color: "red" } }); }, /IfcWall "Wall A".*changed: color/],
    ["a class a person set", (x) => patchOf(x, find(x, "component").id, { classId: "arch.casework", classSource: undefined }), /Table.*changed: classId/],
    ["a field nobody knows yet", (x) => patchOf(x, find(x, "component").id, { zzNew: 1 }), /Table.*changed: zzNew/],
    ["a kept property", (x) => { const w = byName(x, text, "Wall A"); return patchOf(x, w.id, { provenance: { ...(Reflect.get(w, "provenance") as object), ifcSets: [] } }); }, /1 of the \d+ imported objects[^]*IfcWall "Wall A".*its property sets or source differ/],
    ["a level at another height", (x) => { const l = Object.values(x.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))!; return patchOf(x, l.id, { elevationMm: 3600 }); }, /level "Level 2".*changed: elevationMm; used by .*Diffuser/],
    ["a type several objects use", (x) => { const t = Object.values(x.elements).find((e) => e.kind === "part_type")!; return patchOf(x, t.id, { zz: 1 }); }, /part type.*differs in: zz; used by .*Diffuser/],
    ["a copy", (x) => ({ ...x, elements: { ...x.elements, copy: { ...find(x, "part"), id: "copy" } as BimElement } }), /Diffuser.*a copy \(copy\)/],
    ["a copy whose original is gone", (x) => { const p = find(x, "part"); return without({ ...x, elements: { ...x.elements, copy: { ...p, id: "copy" } as BimElement } }, p.id); }, /Diffuser.*a copy \(copy\)/],
    ["a new wall", (x) => ({ ...x, elements: { ...x.elements, w9: { ...byName(x, text, "Wall B"), id: "w9", provenance: undefined } as unknown as BimElement } }), /wall \(w9\): in the model, but not in the file/],
    ["an object the file doesn't give", (x) => ({ ...x, elements: { ...x.elements, "imp.v1.other": { ...find(x, "component"), id: "imp.v1.other", provenance: undefined } as unknown as BimElement } }), /imp\.v1\.other.*reading this file again doesn't give/],
    ["a connection", (x) => ({ ...x, connections: [{ id: "c1", a: { elementId: find(x, "part").id, end: "start" }, b: { elementId: find(x, "component").id, end: "end" } }] as unknown as ModelState["connections"] }), /Diffuser.*newly connected to.*Table/],
  ];
  it.each(edits)("%s", (_name, edit, said) => {
    const words = refusal(edit(m), text);
    expect(words).toMatch(said);
  });

  it("one bad change stops the good ones too, and every bad one is named", () => {
    const bad = patchOf(patchOf(move(m, find(m, "component"), 300, 200), find(m, "part").id, { mark: "X" }), byName(m, text, "Wall A").id, { height: 1 });
    expect(refusal(bad, text)).toMatch(/2 changes can't[^]*(Wall A[^]*Diffuser|Diffuser[^]*Wall A)/);
  });

  it("a wall whose move stretched the walls joined to it: names them and says why", () => {
    const corner = scene("mm", (t) => void t.wall("Level 1", "Wall C", [6000, 0], 4000, 200, 3000, 90));
    const c = imported(corner);
    const words = refusal(move(c, byName(c, corner, "Wall A"), 0, 500), corner);
    expect(words).toMatch(/Wall C.*changed: /);
    expect(words).toContain("Moving a wall also stretches the walls, slabs and ceilings joined to it");
  });
});

describe("doors, holes and parts that can't follow", () => {
  it("a wall that holds a door the model doesn't have", () => {
    const text = scene();
    const m = imported(text);
    const gone = without(m, find(m, "opening", "D-1").id);
    expect(refusal(move(gone, byName(gone, text, "Wall A"), 300, 0), text)).toMatch(/isn't in the model[^]*Wall A[^]*Door/);
  });

  it("a door whose hole is part of the wall's own shape can't slide", () => {
    // No relation says which hole is the door's: the import finds its wall by where it stands.
    const text = linesOf(scene()).filter((l) => !/IFCRELFILLSELEMENT|IFCRELVOIDSELEMENT/.test(l)).join("\n");
    const m = imported(text);
    const door = find(m, "opening", "D-1");
    expect(refusal(move(m, door, 200, 0), text)).toMatch(/no separate hole[^]*IfcDoor "Door".*slid/);
    // With its wall it can move: the hole is in the wall's shape.
    expect(Object.keys(went(text, textFrom(back(move(m, byName(m, text, "Wall A"), 200, 0), text)))).sort()).toEqual(["Door", "Door 2", "Wall A"]);
  });

  it("a linked part of a moved object", () => {
    const text = scene("mm", (t, _k, ids) => {
      const shade = t.product("Level 1", "IFCCURTAINWALL", "Shade", [4000, 2000, 900], null, ".NOTDEFINED.");
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${ids.diffuser},(#${shade})`);
    });
    const m = imported(text);
    expect(refusal(move(m, byName(m, text, "Diffuser"), 300, 0), text)).toMatch(/can't be moved apart[^]*Diffuser[^]*moved[^]*Shade[^]*its part, not in the model/);
  });

  it("relations and placements that loop or point nowhere don't matter to what moves", () => {
    const text = scene("mm", (t, _k, ids) => {
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${ids.front},(#${ids.front})`);
      t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#99999,#99998`);
      // Two placements each placed relative to the other, with an object on one.
      const [one, two] = [t.place(null, t.axis3([1, 1, 1])), t.place(null, t.axis3([2, 2, 2]))];
      const lines = (t as unknown as { lines: string[] }).lines;
      lines[one - 1] = lines[one - 1]!.replace("($,", `(#${two},`);
      lines[two - 1] = lines[two - 1]!.replace("($,", `(#${one},`);
      t.add("IFCCURTAINWALL", `${t.guid()},$,'Lost',$,$,#${one},$,$,.NOTDEFINED.`);
    });
    const m = imported(text);
    expect(went(text, textFrom(back(move(m, find(m, "component"), 1, 1), text)))).toEqual({ Table: [1, 1, 0, 0, 0] });
  });
});

describe("an object deleted in the model", () => {
  it("stays in the file, and the report names it", () => {
    const text = scene();
    const m = imported(text);
    const r = back(without(m, find(m, "part").id), text);
    expect(textFrom(r)).toBe(text);
    expect(r.report.missing.map((o) => o.name)).toEqual(["Diffuser"]);
    expect(r.report.warnings.join("\n")).toMatch(/still in the file: IfcAirTerminal "Diffuser"/);
  });

  it("a record marked deleted counts as gone", () => {
    const text = scene();
    const m = imported(text);
    expect(back(patchOf(m, find(m, "component").id, { deleted: true }), text).report.missing.map((o) => o.name)).toEqual(["Table"]);
  });
});

describe("the wrong file, or the right one placed elsewhere", () => {
  const text = scene();
  it("a model with nothing imported", () => expect(refusal(MODEL, text)).toContain("Nothing in this model was imported"));
  it("a file nothing came from", () => {
    const t = IfcText.start();
    t.storey("Level 7", 0);
    expect(refusal(imported(text), t.text())).toContain("Nothing in this model came from this IFC file");
  });
  it("text that isn't IFC", () => expect(refusal(imported(text), "hello")).toContain("can't be read as IFC"));
  it("objects from two files", () => {
    const m = imported(text);
    const part = find(m, "part");
    const two = { ...m, elements: { ...m.elements, "imp.v2.x": { ...part, id: "imp.v2.x", provenance: { ...(Reflect.get(part, "provenance") as object), source: "ver-2" } } as BimElement } };
    expect(refusal(two, text)).toContain("2 imported files");
  });
  it("a link that was moved: says which place would fit, and that place works", () => {
    const m = imported(text, LINK);
    const said = /--base-placement (\S+)/.exec(refusal(m, text))?.[1];
    expect(said).toBe("12.3456,-7.0123,0,30");
    expect(textFrom(back(m, text, LINK))).toBe(text);
    // From a wrong place given, it finds the same one.
    expect(refusal(m, text, { dx: 1000, dy: 0, dz: 0, rotationDeg: 10 })).toContain("12.3456,-7.0123,0,30");
  });
  it("a file whose converted object was edited since", () => {
    const edited = text.replace("'1 HR'", "'2 HR'");
    expect(refusal(imported(text), edited)).toMatch(/2 of the \d+ imported objects still in the model don't read back/);
  });
  it("a file whose linked object was edited since goes through: nothing in the model can show it", () => {
    const edited = text.replace("'Storefront'", "'Shopfront'");
    const r = back(imported(text), edited);
    expect(textFrom(r)).toBe(edited);
    expect(r.report.linked).toBe(1);
  });
  it("the only object moved, with no mark from its import: can't tell it from a moved link", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    const m = imported(t.text());
    expect(refusal(move(m, find(m, "component"), 300, 0), t.text())).toContain("Not one object is where the file has it");
  });
});

describe("every plan point of a moved object shifts alike", () => {
  const RING = [[0, 0], [5000, 0], [5000, 4000], [0, 4000]] as const;
  const HOLE = [[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]] as const;
  const text = scene("mm", (t) => {
    const ring = (pts: readonly (readonly [number, number])[]) => t.add("IFCPOLYLINE", `(${[...pts, pts[0]!].map(([x, y]) => `#${t.pt(x, y)}`).join(",")})`);
    const profile = t.add("IFCARBITRARYPROFILEDEFWITHVOIDS", `.AREA.,$,#${ring(RING)},(#${ring(HOLE)})`);
    t.product("Level 1", "IFCCOVERING", "Board", [500, 20_000, 0], t.body([t.extrude(profile, 20, t.axis3([0, 0, 2700]))]), ".CEILING.");
  });
  const ceiling = (m: ModelState) => find(m, "ceiling") as BimElement & { readonly outline: readonly { x: number; y: number }[]; readonly holes: readonly (readonly { x: number; y: number }[])[] };
  const by = (pts: readonly { x: number; y: number }[], x: number) => pts.map((p) => ({ x: p.x + x, y: p.y }));

  it("a ceiling whose outline moved and its hole didn't: stops", () => {
    const m = imported(text);
    const c = ceiling(m);
    expect(c.holes).toHaveLength(1);
    expect(refusal(run(m, { type: "edit_ceiling", ceilingId: c.id, outline: by(c.outline, 100) } as Command), text)).toMatch(/IfcCovering "Board".*changed: outline/);
  });

  it("a ceiling whose outline and hole moved alike: a plain move", () => {
    const m = imported(text);
    const c = ceiling(m);
    const r = back(run(m, { type: "edit_ceiling", ceilingId: c.id, outline: by(c.outline, 100), holes: c.holes.map((h) => by(h, 100)) } as Command), text);
    expect(went(text, textFrom(r))).toEqual({ Board: [100, 0, 0, 0, 0] });
    expect(refusal(run(m, { type: "edit_ceiling", ceilingId: c.id, holes: c.holes.map((h) => by(h, 100)) } as Command), text)).toMatch(/"Board".*changed: holes/);
  });

  it.each([
    ["a ceiling", "ceiling", { reference: { x: 1, y: 1 } }, "reference"],
    ["a ceiling's tile grid", "ceiling", { grid: { spacingXMm: 600, spacingYMm: 600, origin: { x: 1, y: 1 } } }, "grid"],
    ["a wall", "wall", { corner: { x: 1, y: 1 } }, "corner"],
    ["a table", "component", { corner: { x: 1, y: 1 } }, "corner"],
  ])("%s that got another point as well as moving: stops", (_name, kind, extra, key) => {
    const m = imported(text);
    const el = find(m, kind);
    const point = Reflect.has(el, "outline") ? patchOf(m, el.id, { outline: by((el as unknown as { outline: { x: number; y: number }[] }).outline, 100), holes: ceiling(m).holes.map((h) => by(h, 100)) }) : move(m, el, 100, 0);
    expect(refusal(patchOf(point, el.id, extra), text)).toMatch(new RegExp(`changed: .*${key}`));
  });

  it.each(["component", "part"])("a %s whose position got something else than a new x and y: stops", (kind) => {
    const m = imported(text);
    const el = find(m, kind);
    const position = Reflect.get(el, "position") as object;
    expect(refusal(patchOf(m, el.id, { position: { ...position, z: 250 } }), text)).toMatch(/changed: position/);
    expect(refusal(patchOf(move(m, el, 100, 0), el.id, { position: { x: 5, y: 5, z: 250 } }), text)).toMatch(/changed: position/);
  });
});

describe("the model's own records the file has something for", () => {
  const text = scene();

  it("a renamed level that one of the file's storeys became: says the file keeps its own name", () => {
    // Nothing the import keeps names the level here, so when it got its name can't be told.
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    const alone = t.text();
    const r = back(run(imported(alone), { type: "update_level", levelId: "L1", name: "Ground" } as Command), alone);
    expect(textFrom(r)).toBe(alone);
    expect(r.report.warnings.join("\n")).toContain('Level "Ground" is named "Level 1" in the file. The file keeps its own.');
    expect(back(imported(alone), alone).report.warnings.join("\n")).not.toMatch(/level "/i);
  });

  const rename = (levelId: string, name: string, more: object = {}) => ({ type: "update_level", levelId, name, ...more }) as Command;
  const TWO = hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3500 }]);

  it.each([["walls with doors, and a table", text], ["walls, a door, a room, a slab and a column", architectureAndStructure().text]] as const)("a renamed level under %s: the file is as it was, and the report says it keeps its own name", (_what, file) => {
    const m = imported(file, undefined, TWO);
    const kinds = new Set(Object.values(m.elements).map((e) => String(e.kind)));
    expect([...kinds]).toEqual(expect.arrayContaining(file === text ? ["wall", "opening", "component"] : ["wall", "opening", "room", "slab"]));
    const one = back(run(m, rename("L1", "Ground")), file);
    expect(textFrom(one)).toBe(file);
    expect(one.report.warnings).toContain('Level "Ground" is named "Level 1" in the file. The file keeps its own.');
    const both = back(run(run(m, rename("L1", "Ground")), rename("L2", "Upper")), file);
    expect(textFrom(both)).toBe(file);
    expect(both.report.warnings).toContain('Level "Ground" is named "Level 1" in the file; Level "Upper" is named "Level 2" in the file. The file keeps its own.');
  });

  it("a level renamed and raised at once: stops and gives both", () => {
    expect(refusal(run(imported(text), rename("L1", "Ground", { elevationMm: 30 })), text)).toContain('Level "Ground" is at 30 mm; the file has it named "Level 1" and at 0 mm. If you changed that since the import, change it back');
    // Too far off for the import to use it, so only the general causes can be given.
    expect(refusal(run(imported(text), rename("L1", "Ground", { elevationMm: 400 })), text)).toMatch(/a level or material the model had before the import was changed or deleted/);
  });

  describe("a level that can't go through is named by what was done to it", () => {
    /** Two storeys, each with a wall with a door, and a table, all with property sets. */
    const german = (() => {
      const t = IfcText.start();
      for (const [storey, z, n] of [["Erdgeschoss", 0, "EG"], ["Dachgeschoss", 2700, "DG"]] as const) {
        t.storey(storey, z);
        const wall = t.wall(storey, `Wand ${n}`, [0, 0], 5000, 200, 2500);
        const door = t.door(storey, wall, [0, 0], 1500, 900, 2100, `T-${n}`);
        const table = t.product(storey, "IFCFURNISHINGELEMENT", `Tisch ${n}`, [2000, 2000, 0], t.body([t.extrude(t.rect(800, 800), 700)]));
        t.pset("Pset_X", [wall, door, table], { A: "1" });
      }
      return t.text();
    })();
    const levels = (...of: Array<readonly [string, string, number]>) => hostModel(of.map(([id, name, elevationMm]) => ({ id, name, elevationMm })));
    /** Only the message: what comes after it lists the objects. */
    const said = (m: ModelState) => refusal(m, german).split("\n")[0] ?? "";
    const ifChanged = "If you changed that since the import, change it back";

    it("two levels that swapped names: stops, because the import goes by a level's name first", () => {
      const m = imported(german, undefined, levels(["L1", "Erdgeschoss", 0], ["L2", "Dachgeschoss", 2700]));
      const swapped = [rename("L1", "Between"), rename("L2", "Erdgeschoss"), rename("L1", "Dachgeschoss")].reduce(run, m);
      expect(said(swapped)).toContain(`What differs: Level "Dachgeschoss" is named "Erdgeschoss" in the file; Level "Erdgeschoss" is named "Dachgeschoss" in the file. ${ifChanged}`);
    });

    it.each([
      ["a host level", levels(["L1", "Erdgeschoss", 0], ["L2", "Dachgeschoss", 2700])],
      ["an imported level", MODEL],
    ] as const)("refuses a rename that duplicates %s and diagnoses an older file that already has the conflict", (_kind, host) => {
      const m = imported(german, undefined, host);
      const change = withUpgradePolicy(() => true, () => executeCommand(m, rename("L1", "Dachgeschoss")));
      expect(change).toMatchObject({ ok: false, error: { code: "already_exists", message: "There is already a level named Dachgeschoss" } });
      // The rename guard sees unpartitioned levels now. A saved model can
      // still contain the old collision, so exercise export independently.
      const legacy = patchOf(m, "L1", { name: "Dachgeschoss" });
      expect(said(legacy)).toContain(`What differs: Level "Dachgeschoss" is named "Erdgeschoss" in the file. ${ifChanged}`);
    });

    it("a level given another storey's name, beside levels that had names of their own before the import: names it alone, and undoing that works", () => {
      const named = imported(german, undefined, levels(["L1", "Ground floor", 0], ["L2", "Upper", 2700]));
      expect(textFrom(back(named, german))).toBe(german);
      for (const [id, name, its, other] of [["L2", "Erdgeschoss", "Dachgeschoss", "Ground floor"], ["L1", "Dachgeschoss", "Erdgeschoss", "Upper"], ["L2", "erdgeschoss", "Dachgeschoss", "Ground floor"]] as const) {
        const changed = run(named, rename(id, name));
        const words = said(changed);
        expect(words).toContain(`What differs: Level "${name}" is named "${its}" in the file. ${ifChanged}`);
        expect(words).not.toContain(other);
        expect(textFrom(back(run(changed, rename(id, its)), german))).toBe(german);
      }
    });

    it("a level at no storey's height, given a storey's name: says where it is and where the file has that storey", () => {
      const named = imported(german, undefined, levels(["L1", "Ground floor", 0], ["L2", "Dachgeschoss", 2700], ["L3", "Attic", 7000]));
      const words = said(run(named, rename("L3", "Erdgeschoss")));
      expect(words).toContain(`What differs: Level "Erdgeschoss" is at 7000 mm; the file has it at 0 mm. ${ifChanged}`);
      expect(words).not.toContain("Ground floor");
    });

    it("a level given another storey's name and one that was raised: gives both, the renamed one first", () => {
      const named = imported(german, undefined, levels(["L1", "Ground floor", 0], ["L2", "Upper", 2700]));
      expect(said(run(run(named, rename("L2", "Erdgeschoss")), { type: "update_level", levelId: "L1", elevationMm: 30 } as Command)))
        .toContain('What differs: Level "Erdgeschoss" is named "Dachgeschoss" in the file; Level "Ground floor" is at 30 mm; the file has it named "Erdgeschoss" and at 0 mm.');
    });

    it("levels that were swapped and then raised, or only raised: compares each with its own storey, and names no other", () => {
      const m = imported(german, undefined, levels(["L1", "Erdgeschoss", 0], ["L2", "Dachgeschoss", 2680]));
      const raise = (id: string, elevationMm: number) => ({ type: "update_level", levelId: id, elevationMm }) as Command;
      const swapped = [rename("L1", "Between"), rename("L2", "Erdgeschoss"), rename("L1", "Dachgeschoss"), raise("L1", 330)].reduce(run, m);
      expect(said(swapped)).toContain('Level "Dachgeschoss" is at 330 mm; the file has it named "Erdgeschoss" and at 0 mm');
      const raised = said(run(m, raise("L1", 330)));
      expect(raised).toContain(`What differs: Level "Erdgeschoss" is at 330 mm; the file has it at 0 mm. ${ifChanged}`);
      expect(raised).not.toContain("Dachgeschoss");
    });

    it("a level whose storey another level of the model within 50 mm takes: names the renamed one, not the other", () => {
      const words = said(run(imported(german, undefined, levels(["N", "Near", 30], ["L1", "Erdgeschoss", 0])), rename("L1", "Ground")));
      expect(words).toContain(`What differs: Level "Ground" is named "Erdgeschoss" in the file. ${ifChanged}`);
      expect(words).not.toContain("Near");
    });

    it("one the import made, beside one that had another name before the import: names the renamed one only", () => {
      const m = imported(german);
      const upper = Object.values(m.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))?.id ?? "";
      const words = said(run(m, rename(upper, "Attic")));
      expect(words).toContain('the likely reason is a level changed after the import: Level "Attic" is named "Dachgeschoss" in the file. Undo that');
      expect(words).not.toContain("Erdgeschoss");
      // Also when the model's own level is just as in the file.
      const same = imported(german, undefined, levels(["L1", "Erdgeschoss", 0]));
      expect(said(run(same, rename(upper, "Attic")))).toContain('after the import: Level "Attic" is named "Dachgeschoss" in the file. Undo that');
      // With the marks of an older version both show; only what surely changed is to be undone.
      const both = run(run(m, rename(upper, "Attic")), rename("L1", "Ground"));
      expect(said(withMarksOf(m, both))).toContain('Level "Attic" is named "Dachgeschoss" in the file. Undo that, then export again. These differ too, maybe since before the import: Level "Ground" is named "Erdgeschoss" in the file.');
    });

    it.each(["Wand EG", "Tisch EG"])("%s moved before its level was renamed: names the level and the way out", (name) => {
      const m = imported(german);
      const moved = move(m, byName(m, german, name), 0, 100);
      expect(said(run(moved, rename("L1", "Ground")))).toMatch(/An object moved before its level was renamed or raised also counts as changed, and that may be so here: Level "Ground" is named "Erdgeschoss" in the file\. If you changed that since the import, change it back for the export\./);
      expect(back(run(run(moved, rename("L1", "Ground")), rename("L1", "Level 1")), german).report.moved.map((o) => o.name)).toContain(name);
      // On a level that is as in the file, an edited object isn't put down to it.
      const own = imported(german, undefined, levels(["L1", "Erdgeschoss", 0]));
      const edited = byName(own, german, name);
      expect(said(patchOf(own, edited.id, { mark: "X-9" }))).not.toContain("before its level");
    });
  });

  it("a renamed level whose old name a new level got: stops", () => {
    const m = run(run(imported(text), rename("L1", "Ground")), { type: "create_level", levelId: "X", name: "Level 1", elevationMm: 0 } as Command);
    expect(refusal(m, text)).toMatch(/don't read back from this file/);
  });

  it("a renamed level the import made: stops and names it", () => {
    const m = imported(text);
    const upper = Object.values(m.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))?.id ?? "";
    expect(refusal(run(m, rename(upper, "Upper")), text)).toMatch(/level "Level 2" [^\n]*changed: name/);
  });

  it("a wall moved after its level was renamed goes; moved before that, it stops until the level has its old name again", () => {
    const m = imported(text);
    const moved = (from: ModelState) => move(from, byName(m, text, "Wall B"), 300, 0);
    const after = back(moved(run(m, rename("L1", "Ground"))), text);
    expect(after.report.moved).toHaveLength(1);
    expect(after.report.warnings).toContain('Level "Ground" is named "Level 1" in the file. The file keeps its own.');
    const before = run(moved(m), rename("L1", "Ground"));
    expect(refusal(before, text)).toMatch(/"Wall B".*no longer as it was imported; differs from the file in: start, end/);
    expect(textFrom(back(run(before, rename("L1", "Level 1")), text))).toBe(textFrom(after));
  });

  it("a level renamed by a version that left the marks as they were: stops and names it", () => {
    const m = imported(text);
    const renamed = run(m, rename("L1", "Ground"));
    expect(refusal(withMarksOf(m, renamed), text)).toMatch(/the likely reason is a level.*: Level "Ground" is named "Level 1" in the file\. If you changed that since the import/);
  });

  it.each<[string, string, (id: string) => Command[]]>([
    ["a group", "groupId", (id) => [{ type: "create_group", groupId: "east", name: "East" }, { type: "assign_elements_to_group", ids: [id], groupId: "east" }] as Command[]],
    ["a later phase", "phaseCreated", (id) => [{ type: "create_phase", phaseId: "later", name: "Later" }, { type: "set_element_phases", ids: [id], phaseCreated: "later" }] as Command[]],
    ["a phase to be demolished in", "phaseDemolished", (id) => [{ type: "create_phase", phaseId: "later", name: "Later" }, { type: "demolish_elements", ids: [id], phaseId: "later" }] as Command[]],
    ["a construction stage", "constructionStageId", (id) => [{ type: "add_construction_stage", stageId: "shell", name: "Shell" }, { type: "set_construction_stage", elementIds: [id], stageId: "shell" }] as Command[]],
  ])("an object given %s: stops and names it, also when its level was renamed before or after", (_what, field, commands) => {
    const m = imported(text);
    const ground = rename("L1", "Ground");
    for (const [el, words] of [[byName(m, text, "Wall B"), 'IfcWall "Wall B"'], [byName(m, text, "Table"), 'IfcFurnishingElement "Table"'], [find(m, "opening", "D-1"), 'IfcDoor "Door"']] as const) {
      for (const list of [commands(el.id), [...commands(el.id), ground], [ground, ...commands(el.id)]]) {
        const said = refusal(list.reduce(run, m), text);
        expect(said.split("\n").find((line) => line.startsWith(words))).toContain(`changed: ${field}`);
      }
    }
  });

  it("two levels with one name: the one the import used is meant", () => {
    const m = imported(text);
    const r = back({ ...m, elements: { ...m.elements, L9: { ...m.elements["L1"], id: "L9", elevationMm: 90_000 } as BimElement } }, text);
    expect(r.report.warnings.join("\n")).toMatch(/No object of the import stands on 1 level of the model.*: Level 1\./);
    expect(r.report.warnings.join("\n")).not.toMatch(/level "/i);
  });

  it("grid lines, new or older than the import: stops and counts them", () => {
    const m = imported(text);
    const line = (id: string, label: string, a: readonly [number, number], b: readonly [number, number]) => ({ id, kind: "grid", version: 1, authoredRev: {}, label, start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] } }) as unknown as BimElement;
    const lines = [line("g1", "1", [0, 0], [0, 9000]), line("g2", "2", [5000, 0], [5000, 9000]), line("ga", "A", [0, 0], [9000, 0]), line("gb", "B", [0, 5000], [9000, 5000])];
    const words = refusal({ ...m, elements: { ...m.elements, ...Object.fromEntries(lines.map((l) => [l.id, l])) } }, text);
    expect(words).toMatch(/^1 change can't/);
    expect(words).toContain('4 grid records, such as grid (g1): in the model, but not in the file');
    // A view beside them isn't in any IFC export, so it isn't named.
    const view = { id: "v1", kind: "view", version: 1, authoredRev: {}, name: "Plan", viewType: "plan", cropMin: { x: 0, y: 0 }, cropMax: { x: 1, y: 1 } } as unknown as BimElement;
    const both = refusal({ ...m, elements: { ...m.elements, v1: view, ...Object.fromEntries(lines.map((l) => [l.id, l])) } }, text);
    expect(both).toContain("(g1)");
    expect(both).not.toContain("v1");
  });

  it("the site's true north: stops and says it may be older than the import", () => {
    const m = run(imported(text), { type: "set_true_north", angleDeg: 20 } as Command);
    expect(refusal(m, text)).toMatch(/site.*true north.*before or after the import/);
  });
});

describe("untouched objects that don't read back: says what probably caused it", () => {
  const text = scene("mm", (t, _k, ids) => t.pset("Pset_Own", [ids.a!, ids.b!, ids.table!, ids.diffuser!], { Kind: "x" }));

  it("the model's own level was moved after the import: names the level, and doesn't blame the file first", () => {
    const words = refusal(run(imported(text), { type: "update_level", levelId: "L1", elevationMm: 400 } as Command), text);
    expect(words).toMatch(/don't read back.*the likely reason is a level changed after the import.*: Level "Level 1" is at 400 mm; the file has it at 0 mm\./);
    expect(words).not.toContain("changed: ");
  });

  it("a level the file calls something else: names it both ways", () => {
    const other = text.replace("'Level 1'", "'Floor 0'");
    expect(other).not.toBe(text);
    const m = imported(other);
    expect(textFrom(back(m, other))).toBe(other);
    const r = back(run(m, { type: "update_level", levelId: "L1", name: "Ground" } as Command), other);
    expect(textFrom(r)).toBe(other);
    expect(r.report.warnings).toContain('Level "Ground" is named "Floor 0" in the file. The file keeps its own.');
    // At that height the import has no reason to use it, so only the general causes can be given.
    expect(refusal(run(m, { type: "update_level", levelId: "L1", elevationMm: 400 } as Command), other)).toMatch(/a level or material the model had before the import was changed or deleted/);
  });

  it("that level was deleted", () => {
    expect(refusal(without(imported(text), "L1"), text)).toMatch(/a level or material the model had before the import was changed or deleted/);
  });

  /** Wall A has two coloured layers, and wall B one plain coloured material. */
  const coloured = scene("mm", (t, _k, ids) => {
    const layers = [[colour(t, "Brick", "0.7,0.2,0.1"), 90], [colour(t, "Block", "0.5,0.5,0.4"), 110]].map(([m, mm]) => `#${t.add("IFCMATERIALLAYER", `#${m},${mm},.F.,$,$,$,$`)}`);
    const set = t.add("IFCMATERIALLAYERSET", `(${layers.join(",")}),'Brick wall',$`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a}),#${t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS2.,.POSITIVE.,-100.,$`)}`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.b}),#${colour(t, "Concrete", "0.6,0.6,0.6")}`);
  });
  it("one object whose material a person took away isn't taken for an older import", () => {
    const two = scene("mm", (t, _k, ids) => t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a},#${ids.b}),#${colour(t, "Concrete", "0.6,0.6,0.6")}`));
    const m = imported(two);
    const wall = byName(m, two, "Wall B");
    const { "material.id": had, ...values } = (wall as unknown as { values: Record<string, unknown> }).values;
    expect(had).toBeDefined();
    expect(refusal(patchOf(m, wall.id, { values }), two)).toMatch(/^1 change can't[^]*"Wall B".*changed: material\.id/);
  });

  it("a file whose material got another colour: stops, and says the file may have been edited", () => {
    expect(refusal(imported(coloured), coloured.replace("0.7,0.2,0.1", "0.1,0.2,0.7"))).toMatch(/^1 difference .*made in the file[^]*material "Brick": differs in: color/);
  });

  it("a material a person recoloured: stops, since that can't be told from another version's reading", () => {
    const m = imported(coloured);
    const brick = Object.values(m.elements).find((e) => e.kind === "service_catalog" && JSON.stringify(e).includes('"Brick"'))!;
    expect(refusal(patchOf(m, brick.id, { entry: { ...(brick as unknown as { entry: object }).entry, color: "#a6a6a6" } }), coloured)).toMatch(/^1 difference .*add --keep-original[^]*material "Brick": differs in: color/);
  });

  it("objects whose mark no longer fits them: named as changed, however alike the change is", () => {
    const m = imported(text);
    const all = { ...m, elements: Object.fromEntries(Object.values(m.elements).map((e) => {
      const rec = e as unknown as { provenance?: { ifcSets?: unknown; ifcGlobalId?: string } };
      return [e.id, rec.provenance?.ifcSets && rec.provenance.ifcGlobalId ? { ...rec, provenance: { ...rec.provenance, ifcSetsOf: "older" }, extra: 1 } : e];
    })) as unknown as ModelState["elements"] };
    expect(refusal(all, text)).toMatch(/^4 changes can't[^]*"Table".*no longer as it was imported; differs from the file in: extra/);
  });
});

describe("a file another version of MutinyBIM imported", () => {
  const FIELDS: Readonly<Record<string, string | boolean>> = { FireRating: "1 HR" };
  /** Walls, a table and a diffuser with a material, a room, a type and a property set two objects share. */
  const text = scene("mm", (t, _k, ids) => {
    const steel = colour(t, "Steel", "0.5,0.5,0.6");
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a},#${ids.b},#${ids.table}),#${steel}`);
    const room = t.product("Level 1", "IFCSPACE", "Office", [1000, 1000, 100], t.body([t.extrude(t.rect(3000, 2000), 2600)]), ".ELEMENT.,.INTERNAL.,$");
    t.pset("Pset_Room", [room], FIELDS);
    // The import leaves a ramp in the file.
    t.product("Level 1", "IFCRAMP", "Ramp", [5000, 4000, 0], t.body([t.extrude(t.rect(1000, 3000), 300)]), ".NOTDEFINED.");
    t.pset("Pset_Own", [ids.table!, ids.diffuser!], FIELDS);
    t.pset("Pset_Door", [ids.door!, ids.door2!], FIELDS);
    t.type("IFCAIRTERMINALTYPE", "Diffuser type", [ids.diffuser!]);
  });
  type Rec = Record<string, unknown> & { readonly id: string; readonly kind: string; readonly values?: Record<string, unknown>; readonly provenance?: Record<string, unknown> };
  const rec = (e: BimElement) => e as unknown as Rec;

  /** The model as an importer that gave `change` instead would have left it, each object with that importer's own mark. */
  function by(m: ModelState, change: (e: Rec) => object | null): ModelState {
    const changed = Object.values(m.elements).flatMap((e) => change(rec(e)) ?? []) as unknown as BimElement[];
    const elements = Object.fromEntries(changed.map((e) => [e.id, e]));
    return { ...m, elements: Object.fromEntries(changed.map((e) => {
      const p = rec(e).provenance;
      return [e.id, p?.ifcSetsOf ? { ...e, provenance: { ...p, ifcSetsOf: keptSetsFingerprint(e, hostedCuts(elements, e.id)) } } : e];
    })) as ModelState["elements"] };
  }
  /** An importer that read the material of wall B only, and no height for a room. */
  const readLess = (m: ModelState) => by(m, (e) => {
    if (e.kind === "room") return { ...e, heightMm: undefined };
    if (e.provenance?.ifcGlobalId === names(text).get("Wall B") || e.values?.["material.id"] === undefined) return e;
    const { "material.id": _m, ...values } = e.values;
    return { ...e, values };
  });
  const now = imported(text);
  const older = readLess(now);
  const objectOf = (m: ModelState, name: string) => (name === "Office" ? find(m, "room") : byName(m, text, name));
  const steelOf = (m: ModelState) => Object.values(m.elements).find((e) => e.kind === "service_catalog" && JSON.stringify(e).includes('"Steel"'))!;
  const keep = (m: ModelState, base = text) => exportIfcOntoBase({ model: saved(m), base: bytesOfText(base), keepOriginal: true });
  const keepRefusal = (m: ModelState, base = text): string => {
    try {
      keep(m, base);
    } catch (err) {
      if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
      throw err;
    }
    throw new Error("the export went through");
  };

  it("the objects are untouched by their mark: the file comes back, and the report names what it gives more for", () => {
    for (const name of ["Wall A", "Table", "Office"]) expect(saved(older).elements[objectOf(older, name).id]).not.toEqual(saved(now).elements[objectOf(now, name).id]);
    const r = back(older, text);
    expect(textFrom(r)).toBe(text);
    expect(r.report.readsMore.map((o) => o.name).sort()).toEqual(["Office", "Table", "Wall A"]);
    expect(r.report.keptOriginal).toEqual([]);
    expect(r.report.warnings.join("\n")).toMatch(/The file gives more for 3 objects nobody touched.*or the file was edited since/);
  });

  it("nothing else is needed to show the place than one untouched object", () => {
    const alone = { ...older, elements: Object.fromEntries(Object.entries(older.elements).filter(([id, e]) => id === objectOf(older, "Table").id || !rec(e).provenance?.ifcGlobalId)) };
    expect(textFrom(back(alone, text))).toBe(text);
  });

  it("a door that reads differently now goes along with its wall", () => {
    const otherDoor = by(now, (e) => (e.id === find(now, "opening", "D-1").id ? { ...e, mark: "Old" } : e));
    const r = keep(move(otherDoor, objectOf(otherDoor, "Wall A"), 300, 200));
    expect(r.report.keptOriginal).toHaveLength(1);
    expect(Object.keys(went(text, textFrom(r))).sort()).toEqual(["Door", "Door 2", "Opening", "Opening 2", "Wall A"]);
  });

  it("an edited door beside one that reads differently now: the door is named, not its wall", () => {
    const [d1, d2] = [find(now, "opening", "D-1").id, find(now, "opening", "D-2").id];
    const other = by(now, (e) => (e.id === d2 ? { ...e, height: 2000 } : e));
    expect(keepRefusal(patchOf(other, d1, { width: 1000 }))).toMatch(/^1 change can't[^]*IfcDoor.*changed: width$/);
  });

  it("a door slides, though the wall it is in reads differently now", () => {
    const door = find(older, "opening", "D-1");
    const r = back(move(older, door, 400, 0), text);
    expect(Object.keys(went(text, textFrom(r))).sort()).toEqual(["Door", "Opening"]);
    expect(r.report.moved.map((o) => o.entity)).toEqual(["IfcDoor"]);
  });

  const door = find(older, "opening", "D-1");
  const table = objectOf(older, "Table");
  it.each<[string, () => ModelState, RegExp]>([
    ["moved", () => move(older, table, 300, 200), /"Table".*no longer as it was imported/],
    ["another height", () => patchOf(older, table.id, { height: 900 }), /"Table".*no longer as it was imported.*height/],
    ["another material", () => patchOf(older, table.id, { values: { ...rec(table).values, "material.id": "project.other" } }), /"Table".*material\.id/],
    ["the material the file has, set by hand", () => patchOf(older, table.id, { values: rec(objectOf(now, "Table")).values, height: 900 }), /"Table".*height/],
    ["another phase", () => run(older, { type: "set_element_phases", ids: [table.id], phaseCreated: "phase-existing" } as Command), /"Table".*phaseCreated/],
    ["a field nobody knows", () => patchOf(older, table.id, { extra: 1 }), /"Table".*extra/],
    ["its property sets", () => patchOf(older, table.id, { provenance: { ...rec(table).provenance, ifcSets: [{ name: "Mine", kind: "property", properties: [] }] } }), /don't read back/],
    ["its GlobalId", () => patchOf(older, table.id, { provenance: { ...rec(table).provenance, ifcGlobalId: "0000000000000000000zzz" } }), /don't read back/],
    ["a room's name", () => patchOf(older, objectOf(older, "Office").id, { name: "Mine" }), /"Office".*name/],
    ["a door in a wall, another width", () => patchOf(older, door.id, { width: 1000 }), /IfcDoor.*changed: width/],
    ["a copy", () => ({ ...older, elements: { ...older.elements, copy: { ...table, id: "copy" } as BimElement } }), /a copy/],
  ])("an edit still stops, with the option too: %s", (_name, edit, words) => {
    expect(refusal(edit(), text)).toMatch(words);
    expect(keepRefusal(edit())).toMatch(words);
  });

  it("a connection made since still stops", () => {
    const joined = { ...older, connections: [...older.connections, { a: { elementId: table.id, connectorId: "x" }, b: { elementId: objectOf(older, "Diffuser").id, connectorId: "y" } }] } as unknown as ModelState;
    expect(keepRefusal(joined)).toContain("newly connected to");
  });

  it("the wrong file or an edited one isn't hidden by the mark", () => {
    // Another value in a property set, another place for an object, and another place for the link.
    expect(keepRefusal(older, text.replace("'1 HR'", "'2 HR'"))).toMatch(/don't read back/);
    const at = "IFCCARTESIANPOINT((4000.,2000.,0.))";
    expect(text).toContain(at);
    expect(keepRefusal(older, text.replace(at, "IFCCARTESIANPOINT((4100.,2000.,0.))"))).toMatch(/don't read back/);
    expect(keepRefusal(imported(text, LINK))).toContain("--base-placement 12.3456,-7.0123,0,30");
    // Another size in the file: not a place, so the person decides, and it is named.
    const taller = text.replace("2600.", "2700.");
    expect(taller).not.toBe(text);
    expect(refusal(now, taller)).toMatch(/add --keep-original[^]*"Office".*untouched here, but differs from the file in: heightMm/);
    expect(keep(now, taller).report.keptOriginal.join()).toContain('"Office"');
  });

  it("a level raised since isn't hidden by the mark, even where an older import left the place out", () => {
    const placeless = by(older, (e) => (e.kind === "room" ? { ...e, placement: undefined } : e));
    expect(() => back(placeless, text)).toThrow(/add --keep-original/);
    expect(textFrom(keep(placeless))).toBe(text);
    expect(keepRefusal(run(placeless, { type: "update_level", levelId: "L1", elevationMm: 400 } as Command))).toMatch(/don't read back/);
  });

  describe("what the mark doesn't show, on an object whose mark fits", () => {
    const asIs = (m: ModelState, id: string) => expect(keptSetsCurrent(m.elements[id]!, m.elements)).toBe(true);
    const ramp = () => {
      const wallB = objectOf(now, "Wall B");
      const el = { ...wallB, id: "imp.v1.ramp", provenance: { ...rec(wallB).provenance, ifcGlobalId: names(text).get("Ramp") } } as unknown as BimElement;
      return by({ ...now, elements: { ...now.elements, [el.id]: el } }, (e) => e);
    };

    it.each([["locked", { by: "u" }], ["valueBasis", { height: "assumed" }]] as const)("%s: exports, and the report says it isn't in the file", (key, value) => {
      for (const [m, id] of [[older, table.id], [ramp(), "imp.v1.ramp"]] as const) {
        expect(keep(m).report.warnings.join("\n")).not.toMatch(/IFC files don't carry them/);
        const noted = patchOf(m, id, { [key]: value });
        asIs(noted, id);
        const r = keep(noted);
        expect(textFrom(r)).toBe(text);
        expect(r.report.warnings.join("\n")).toMatch(/IFC files don't carry them/);
      }
    });

    it.each([["ifcReferenceId", "other"], ["ifcPartGlobalIds", ["0000000000000000000zzz"]], ["ifcSets", []], ["source", "other"], ["unknown", 1]] as const)("provenance.%s: stops", (key, value) => {
      const m = patchOf(older, table.id, { provenance: { ...rec(table).provenance, [key]: value } });
      asIs(m, table.id);
      expect(keepRefusal(m)).toMatch(key === "source" ? /holds objects from 2 imported files/ : /don't read back[^]*"Table"/);
    });

    it("a wall's door given a phase to be demolished in: stops and names the door", () => {
      const m = run(older, { type: "set_element_phases", ids: [door.id], phaseDemolished: "phase-new" } as Command);
      asIs(m, objectOf(m, "Wall A").id);
      expect(keepRefusal(m)).toMatch(/^1 change can't[^]*IfcDoor.*changed: phaseDemolished/);
    });

    it("a renamed level, with marks renewed for it: the model's own is reported, one the import made stops", () => {
      const renamed = (levelId: string) => by(run(older, { type: "update_level", levelId, name: "Mine" } as Command), (e) => e);
      const mine = renamed("L1");
      asIs(mine, table.id);
      const r = back(mine, text);
      expect(textFrom(r)).toBe(text);
      expect(r.report.warnings.join("\n")).toContain('Level "Mine" is named "Level 1" in the file');
      const upper = Object.values(older.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))!;
      const theirs = renamed(upper.id);
      asIs(theirs, objectOf(theirs, "Diffuser").id);
      expect(keepRefusal(theirs)).toMatch(/level "[^"]+".*differs in: name/);
    });
  });

  it("a door the file puts on no storey goes by its wall", () => {
    const number = /#(\d+)=IFCDOOR\(/.exec(text)?.[1] ?? "";
    const loose = text.replace(/=IFCRELCONTAINEDINSPATIALSTRUCTURE\([^;]*;/g, (rel) => rel.replace(`,#${number},`, ","));
    expect(loose).not.toBe(text);
    const m = imported(loose);
    const id = find(m, "opening", "D-1").id;
    const r = keep(by(m, (e) => (e.id === id ? { ...e, mark: "Old" } : e)), loose);
    expect(textFrom(r)).toBe(loose);
    expect(r.report.keptOriginal).toEqual([expect.stringMatching(/IfcDoor.*mark/)]);
  });

  describe("a phase or group", () => {
    const phased = (m: ModelState, ids: string[]) => run(m, { type: "set_element_phases", ids, phaseCreated: "phase-existing" } as Command);
    const grouped = (m: ModelState, ids: string[]) => run(run(m, { type: "create_group", groupId: "grp-a", name: "A" } as Command), { type: "assign_elements_to_group", ids, groupId: "grp-a" } as Command);

    it("the active one at the import: no mark fits, so it stops with that reason and doesn't call the objects edited", () => {
      const active = imported(text, undefined, run(MODEL, { type: "set_active_phase", phaseId: "phase-existing" } as Command));
      expect(keptSetsCurrent(objectOf(active, "Table"), active.elements)).toBe(false);
      // The same, by the importer that read less: it marked the objects before they got the phase.
      const marks = new Map(Object.values(older.elements).map((e) => [e.id, rec(e)]));
      const m = { ...active, elements: Object.fromEntries(Object.values(active.elements).map((e) => {
        const o = marks.get(e.id);
        return [e.id, o?.provenance?.ifcSetsOf ? { ...o, phaseCreated: rec(e).phaseCreated } : e];
      })) as ModelState["elements"] };
      const words = keepRefusal(m);
      expect(words).toMatch(/another phase or group was the active one when the file was imported/);
      expect(words).toMatch(/"Table".*: differs from the file in: .*; apart from [\w, ]+ it is as it was imported/);
      expect(words).not.toContain("no longer as it was imported");
    });

    it.each([["phaseCreated", phased], ["groupId", grouped]] as const)("%s set on an object that reads differently, or that isn't read now: stops and names it", (key, set) => {
      expect(keepRefusal(set(older, [table.id]))).toMatch(new RegExp(`^\\d changes? can't[^]*"Table".*differs from the file in: .*${key}.*; apart from ${key} it is`));
      const wallB = objectOf(now, "Wall B");
      const ramp = { ...wallB, id: "imp.v1.ramp", provenance: { ...rec(wallB).provenance, ifcGlobalId: names(text).get("Ramp") } } as unknown as BimElement;
      const m = by({ ...now, elements: { ...now.elements, [ramp.id]: ramp } }, (e) => e);
      expect(textFrom(keep(m))).toBe(text);
      expect(keepRefusal(set(m, [ramp.id]))).toMatch(new RegExp(`"Ramp".*doesn't give this object, and apart from ${key} it is as it was imported`));
      // Moved as well: that is an edit.
      expect(keepRefusal(move(set(older, [table.id]), table, 300, 0))).toMatch(/"Table".*no longer as it was imported/);
    });
  });

  // The mark holds a level's name only. Another level can have that name by now.
  describe("moved to another level that then got the old level's name", () => {
    const swap = (m: ModelState, id: string, elevationMm: number): ModelState => {
      const up = run(m, { type: "create_level", levelId: "X", name: "Up", elevationMm } as Command);
      const moved = patchOf(up, id, { partition: { ...(up.elements[id] as unknown as { partition: object }).partition, level: "Up" } });
      const alone = { ...moved, elements: Object.fromEntries(Object.entries(moved.elements).filter(([key, e]) => key === id || !rec(e).provenance?.ifcGlobalId)) };
      return run(run(alone, { type: "update_level", levelId: "L1", name: "Old" } as Command), { type: "update_level", levelId: "X", name: "Level 1" } as Command);
    };
    const wall = (m: ModelState) => objectOf(m, "Wall B").id;
    /** Wall B with less read of it, as `readLess` leaves the others. */
    const less = by(now, (e) => (e.id === wall(now) ? { ...e, values: undefined } : e));

    it.each([[now, 40], [now, 3000], [less, 40], [less, 3000]] as const)("a wall (%#): stops, with the option too, though its mark fits", (m, height) => {
      const swapped = swap(m, wall(m), height);
      expect(keptSetsCurrent(swapped.elements[wall(m)]!, swapped.elements)).toBe(true);
      expect(keepRefusal(swapped)).toMatch(/don't read back/);
    });

    it("the other level at the very same height: the wall is where the file has it", () => {
      expect(textFrom(back(swap(less, wall(less), 0), text))).toBe(text);
    });

    it("an object this version no longer reads stops as well", () => {
      const wallB = objectOf(now, "Wall B");
      const id = "imp.v1.ramp";
      const ramp = { ...wallB, id, provenance: { ...rec(wallB).provenance, ifcGlobalId: names(text).get("Ramp") } } as unknown as BimElement;
      const m = by({ ...now, elements: { ...now.elements, [id]: ramp } }, (e) => e);
      const kept = keep(m);
      expect(textFrom(kept)).toBe(text);
      expect(kept.report.keptOriginal).toEqual([expect.stringMatching(/IfcRamp "Ramp".*doesn't give this object/)]);
      const swapped = swap(m, id, 3000);
      expect(keptSetsCurrent(swapped.elements[id]!, swapped.elements)).toBe(true);
      expect(keepRefusal(swapped)).toMatch(/^1 change can't[^]*"Ramp".*doesn't give this object/);
      const only = by({ ...now, elements: { ...now.elements, [id]: { ...ramp, partition: { ...(rec(ramp).partition as object), level: "Up" } } as unknown as BimElement } }, (e) => e);
      expect(keepRefusal(run(only, { type: "create_level", levelId: "X", name: "Up", elevationMm: 3000 } as Command))).toMatch(/^1 change can't[^]*"Ramp".*doesn't give this object/);
    });
  });

  it("a value the import gave otherwise, in an untouched object: the person decides", () => {
    const other = by(now, (e) => (e.id === table.id ? { ...e, height: 700 } : e));
    expect(refusal(other, text)).toMatch(/^1 difference .*add --keep-original[^]*"Table".*untouched here, but differs from the file in: height/);
    const r = keep(other);
    expect(textFrom(r)).toBe(text);
    expect(r.report.keptOriginal).toEqual([expect.stringMatching(/"Table".*height/)]);
  });

  describe("records without a mark: materials, types and shared property sets", () => {
    const typeOf = () => Object.values(older.elements).find((e) => String(e.kind) === "part_type")!;
    const setOf = () => Object.values(older.elements).find((e) => String(e.kind) === "ifc_set" && JSON.stringify(e).includes("Pset_Own"))!;
    it.each<[string, () => BimElement, (e: Rec) => object, RegExp]>([
      ["a material", () => steelOf(older), (e) => ({ entry: { ...(e.entry as object), color: "#123456" } }), /material "Steel"/],
      ["a type", typeOf, (e) => ({ definition: { ...(e.definition as object), typeName: "Mine" } }), /IfcAirTerminal|part type/],
      ["a shared property set", setOf, (e) => ({ set: { ...(e.set as object), properties: [] } }), /property set "Pset_Own"/],
    ])("%s that differs stops, and with the option the file's is kept and named", (_name, which, edit, words) => {
      const el = which();
      const m = patchOf(older, el.id, edit(rec(el)));
      expect(refusal(m, text)).toMatch(/^1 difference .*add --keep-original\. No file was written/);
      expect(refusal(m, text)).toMatch(words);
      const r = keep(m);
      expect(textFrom(r)).toBe(text);
      expect(r.report.keptOriginal).toEqual([expect.stringMatching(words)]);
      expect(r.report.warnings.join("\n")).toMatch(/any edit to it isn't in the file/);
      // The option lets nothing else through, and a move beside it is written.
      expect(keepRefusal(patchOf(m, table.id, { height: 900 }))).toMatch(/^1 change can't[^]*"Table"/);
      expect(refusal(patchOf(m, table.id, { height: 900 }), text)).toContain("1 more difference would need --keep-original");
      expect(Object.keys(went(text, textFrom(keep(move(m, door, 400, 0)))))).toHaveLength(2);
    });

    it("a level with another name still stops with the option", () => {
      const upper = Object.values(older.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))!;
      expect(keepRefusal(patchOf(older, upper.id, { name: "Mine" }))).toMatch(/level "[^"]+".*changed: name/);
    });
  });

  describe("objects only one of the two imports makes", () => {
    it("one the import makes now and didn't then: in the file, and not called deleted", () => {
      const r = back(without(older, table.id), text);
      expect(textFrom(r)).toBe(text);
      expect(r.report.missing.map((o) => o.name)).toEqual(["Table"]);
      expect(r.report.warnings.join("\n")).toContain("not in the model (not brought in by the import, or deleted since)");
    });

    /** A hole of the file that an importer made an opening of, which the import doesn't do now. */
    const hole = "imp.v1.hole";
    const record = (globalId: string | undefined) => ({ ...find(now, "opening", "D-2"), id: hole, hostId: objectOf(now, "Wall B").id, provenance: { ...rec(find(now, "opening", "D-2")).provenance, ifcGlobalId: globalId } }) as unknown as BimElement;
    const withHole = (globalId = names(text).get("Storefront")) => by({ ...now, elements: { ...now.elements, [hole]: record(globalId) } }, (e) => e);
    it("does not let a historical opening overwrite an independent table move", () => {
      const m = withHole(names(text).get("Table"));
      expect(keepRefusal(move(m, objectOf(m, "Table"), 300, 0))).toMatch(/its pieces moved apart in the model: imp\.v1\.\S+ and imp\.v1\.\S+/);
    });

    it("requires a historical opening to name one real product, not a comment or an ambiguous id", () => {
      const id = "0000000000000000000zzz";
      const opening = "IFCOPENINGELEMENT('" + id + "',$,'Opening',$,$,$,$,$,.OPENING.);";
      const marked = (body: string) => text.replace("DATA;", "DATA;\n" + body);
      for (const type of ["IFCOPENINGELEMENT", "IFCOPENINGSTANDARDCASE"]) {
        const original = marked("#810001=" + opening.replace("IFCOPENINGELEMENT", type));
        expect(textFrom(keep(withHole(id), original))).toBe(original);
      }
      expect(keepRefusal(withHole(id), marked("/* #810001=" + opening + " */"))).toMatch(/imp\.v1\.hole.*nothing in the file has its GlobalId/);
      expect(keepRefusal(withHole(id), marked("#810001=" + opening + "\n#810002=" + opening))).toMatch(/imp\.v1\.hole.*2 records of the file have its GlobalId/);
      expect(keepRefusal(withHole(id), marked("#810001=IFCGROUP('" + id + "',$,'Group',$,$);"))).toMatch(/imp\.v1\.hole.*what has its GlobalId in the file isn't an object/);
    });

    it("one it made then and doesn't now: needs the option, and an edit to it stops", () => {
      const m = withHole();
      expect(refusal(m, text)).toMatch(/add --keep-original[^]*imp\.v1\.hole.*reading this file again doesn't give this object/);
      const r = keep(m);
      expect(textFrom(r)).toBe(text);
      expect(r.report.keptOriginal).toEqual([expect.stringContaining(hole)]);
      expect(keepRefusal(patchOf(m, hole, { width: 1000 }))).toMatch(/"Wall B".*the doors or windows in it differ/);
    });
    it("one the file doesn't have, and a level the import doesn't make: stop with the option too", () => {
      expect(keepRefusal(withHole("0000000000000000000zzz"))).toMatch(/^1 change can't[^]*imp\.v1\.hole/);
      const level = Object.values(now.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))!;
      expect(keepRefusal({ ...now, elements: { ...now.elements, "imp.v1.old": { ...level, id: "imp.v1.old", name: "Old", elevationMm: 50_000 } as BimElement } })).toMatch(/^1 change can't[^]*level "Old"/);
    });
  });
});

describe("what the model does to everything it reads: not taken for the file's", () => {
  const text = scene();
  const objects = (m: ModelState) => Object.values(m.elements).filter((e) => "provenance" in e && e.provenance?.ifcGlobalId).map((e) => e.id);
  const said = (r: IfcBaseExportResult) => r.report.warnings.join("\n");
  const all = (m: ModelState, ...commands: readonly object[]) => commands.reduce<ModelState>((at, c) => run(at, c as Command), m);

  it("every object put in another phase, and that phase made the active one: stops", () => {
    const m = imported(text);
    const words = refusal(all(m, { type: "set_element_phases", ids: objects(m), phaseCreated: "phase-existing" }, { type: "set_active_phase", phaseId: "phase-existing" }), text);
    expect(words).toMatch(/"Table".*changed: phaseCreated/);
    expect(words).toContain("another phase or group was the active one when the file was imported");
  });

  it("every object put in a group, and that group made the active one: stops", () => {
    const m = imported(text);
    const words = refusal(all(m, { type: "create_group", groupId: "grp-a", name: "A" }, { type: "assign_elements_to_group", ids: objects(m), groupId: "grp-a" }, { type: "set_active_group", groupId: "grp-a" }), text);
    expect(words).toMatch(/"Table".*changed: groupId/);
  });

  it("one object in another phase, and that phase active: names that one only", () => {
    const m = imported(text);
    const words = refusal(all(m, { type: "set_element_phases", ids: [byName(m, text, "Table").id], phaseCreated: "phase-existing" }, { type: "set_active_phase", phaseId: "phase-existing" }), text);
    expect(words).toMatch(/^1 change can't/);
    expect(words).toMatch(/"Table".*changed: phaseCreated/);
  });

  it("another active phase alone: the file comes back", () => {
    expect(textFrom(back(all(imported(text), { type: "set_active_phase", phaseId: "phase-existing" }), text))).toBe(text);
  });

  it("imported with another phase active: stops and says that may be why", () => {
    const m = imported(text, undefined, run(MODEL, { type: "set_active_phase", phaseId: "phase-existing" } as Command));
    expect(refusal(m, text)).toContain("another phase or group was the active one when the file was imported");
  });

  it.each([
    ["objects", (m: ModelState) => [{ type: "set_element_locks", ids: objects(m), locked: true }]],
    ["a category", () => [{ type: "lock_category", category: "walls", locked: true }]],
    ["the group they are in", () => [{ type: "lock_group", groupId: "grp-general", locked: true }]],
  ] as const)("%s locked: exports, and says locks aren't in the file", (_name, commands) => {
    const m = imported(text);
    const r = back(all(m, ...commands(m)), text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toMatch(/Locks/);
    expect(said(back(m, text))).not.toMatch(/Locks/);
  });

  it("walls locked before the import: it kept them out, and the report doesn't call them deleted", () => {
    const m = imported(text, undefined, run(MODEL, { type: "lock_category", category: "walls", locked: true } as Command));
    expect(Object.values(m.elements).some((e) => e.kind === "wall")).toBe(false);
    const r = back(m, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toMatch(/objects not in the model \(not brought in by the import, or deleted since\) are still in the file: .*"Wall A"/);
  });

  it("a renamed level is named when the one object on it moved, and when it was deleted", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    t.product("Level 1", "IFCFURNISHINGELEMENT", "Desk", [9000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    t.storey("Level 2", 3000);
    t.product("Level 2", "IFCFURNISHINGELEMENT", "Shelf", [4000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    const two = t.text();
    const m = run(without(imported(two), byName(imported(two), two, "Desk").id), { type: "update_level", levelId: "L1", name: "Ground" } as Command);
    expect(said(back(without(m, byName(m, two, "Table").id), two))).toContain('Level "Ground" is named "Level 1" in the file');
    const r = back(move(m, byName(m, two, "Table"), 300, 0), two);
    expect(r.report.moved).toHaveLength(1);
    expect(said(r)).toContain('Level "Ground" is named "Level 1" in the file');
  });

  it("a level that no longer counts as a storey: says so", () => {
    const r = back(run(imported(text), { type: "update_level", levelId: "L1", buildingStory: false } as Command), text);
    expect(said(r)).toMatch(/Level "Level 1" is not a building storey; the file has it as a building storey/);
  });

  it("a material the import reused, recoloured or given a density since: named, with what differs", () => {
    const layered = scene("mm", (t, _k, ids) => {
      const set = t.add("IFCMATERIALLAYERSET", `(#${t.add("IFCMATERIALLAYER", `#${t.add("IFCMATERIAL", "'Brick',$,$")},200,.F.,$,$,$,$`)}),'Brick wall',$`);
      t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a}),#${t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS2.,.POSITIVE.,-100.,$`)}`);
    });
    const brick = { type: "material", id: "project.old_brick", name: "Brick", color: "#a6a6a6" };
    const m = imported(layered, undefined, all(MODEL, { type: "save_catalog_entry", entry: brick }));
    expect(JSON.stringify(m.elements)).not.toContain('"project.brick"');
    expect(said(back(m, layered))).not.toContain("Brick");
    for (const [entry, key] of [[{ ...brick, color: "#ff0000" }, "color"], [{ ...brick, densityKgM3: 1900 }, "densityKgM3"]] as const) {
      const edited = all(m, { type: "save_catalog_entry", entry });
      const r = back(edited, layered);
      expect(textFrom(r)).toBe(layered);
      expect(said(r)).toMatch(new RegExp(`material "Brick" \\(${key}\\)`));
      // Also when the wall that used it is gone.
      expect(said(back(without(edited, byName(edited, layered, "Wall A").id), layered))).toMatch(new RegExp(`material "Brick" \\(${key}\\)`));
    }
  });

  it("a tolerance the model was given since: the ducts the file joins are still read as joined", async () => {
    const empty: ModelState = { ...MODEL, elements: {} };
    const log = new Log(empty);
    const out = await runScript(rooftopUnit, { slice: sliceModel(empty, rooftopUnit.manifest.reads, [], [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])]), values: {}, scriptHash: "sha256:base-export" });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    for (const batch of out.batches) log.ok(batch);
    const ducts = exportIfc({ model: log.head, project: { id: "p", name: "p" }, timeStamp: "2026-11-12T00:00:00" }).text;
    const m = imported(ducts);
    expect(JSON.stringify(m.elements)).toContain('"links":{"start"');
    expect(textFrom(back(m, ducts))).toBe(ducts);
    // No two ends are this near, so with the model's own number nothing would join.
    expect(textFrom(back({ ...m, settings: { ...m.settings, connectorToleranceMm: -1 } }, ducts))).toBe(ducts);
  });

  it("the add-ons the file was read with are named", () => {
    const m = imported(text);
    const r = back({ ...m, settings: { ...m.settings, packs: [{ id: "someone.addon", version: "1.0.0" }] } }, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toMatch(/add-ons as they are now \(someone\.addon\)/);
    expect(said(back(m, text))).not.toContain("add-ons");
  });

  it("a file whose properties were edited: a level that always had another name isn't blamed", () => {
    const own = scene("mm", (t, _k, ids) => t.pset("Pset_Own", [ids.a!, ids.b!, ids.table!], { Kind: "x" })).replace("'Level 1'", "'Floor 0'");
    const words = refusal(imported(own), own.replace(/'Kind'/g, "'Sort'"));
    expect(words).toMatch(/it was edited since/);
    expect(words).not.toMatch(/Level 1|the likely reason/);
  });
});

describe("what was deleted", () => {
  it("a level, a type and a property set the import made are named", () => {
    const text = scene();
    const m = imported(text);
    const kinds = ["level", "part_type", "ifc_set"];
    const ids = Object.values(m.elements).filter((e) => e.id.startsWith("imp.") && kinds.includes(String(e.kind)));
    expect(new Set(ids.map((e) => String(e.kind)))).toEqual(new Set(kinds));
    for (const el of ids) {
      const r = back(without(m, el.id), text);
      expect(textFrom(r)).toBe(text);
      expect(r.report.warnings.join("\n")).toMatch(/not in the model \(not brought in by the import, or deleted since\)/);
      expect(r.report.warnings.join("\n")).toContain(el.id);
    }
  });
});

describe("the materials and layer sets the import made", () => {
  /** Wall A of 90 brick and 110 of a material with no name. */
  const layered = scene("mm", (t, _k, ids) => {
    const layers = [[`#${t.add("IFCMATERIAL", "'Brick',$,$")}`, 90], ["$", 110]].map(([m, mm]) => `#${t.add("IFCMATERIALLAYER", `${m},${mm},.F.,$,$,$,$`)}`);
    const set = t.add("IFCMATERIALLAYERSET", `(${layers.join(",")}),'Brick wall',$`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a}),#${t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS2.,.POSITIVE.,-100.,$`)}`);
  });
  const entryOf = (m: ModelState, name: string) => Object.values(m.elements).find((e) => e.kind === "service_catalog" && (e.entry as { name?: string }).name === name)!;
  const edit = (m: ModelState, name: string, fields: object) => patchOf(m, entryOf(m, name).id, { entry: { ...(entryOf(m, name) as unknown as { entry: object }).entry, ...fields } });

  it("not edited: the file comes back, and they aren't listed as left out", () => {
    const r = back(imported(layered), layered);
    expect(textFrom(r)).toBe(layered);
    expect(r.report.notIncluded).toEqual({});
  });

  it.each([
    ["Brick wall", { name: "Cavity wall" }, 'material layer set "Cavity wall": differs in: name'],
    ["Brick wall", { layers: [{ materialId: "project.brick", thicknessMm: 200 }] }, 'material layer set "Brick wall": differs in: layers'],
    ["Brick", { name: "Stone" }, 'material "Stone": differs in: name'],
    ["Brick", { color: "#ff0000" }, 'material "Brick": differs in: color'],
  ])("%s edited to %j: stops and names it", (name, fields, said) => {
    expect(refusal(edit(imported(layered), name, fields), layered)).toContain(said);
  });

  it("a deleted one is named", () => {
    const m = imported(layered);
    for (const name of ["Brick", "Brick wall"]) {
      const r = back(without(m, entryOf(m, name).id), layered);
      expect(textFrom(r)).toBe(layered);
      expect(r.report.warnings.join("\n")).toMatch(new RegExp(`not in the model \\(not brought in by the import, or deleted since\\).*"${name}"`));
    }
  });

  it("one with the same id that may be older than the import: stops and says so", () => {
    const m = imported(layered);
    const brick = { ...entryOf(m, "Brick"), entry: { type: "material", id: "project.brick", name: "Brick", color: "#aa3322" } } as unknown as BimElement;
    const m2 = imported(layered, undefined, { ...MODEL, elements: { ...MODEL.elements, [brick.id]: brick } });
    expect(refusal(m2, layered)).toMatch(/material "Brick": .*color.*before the import/);
  });

  it("ones the model had before the import are used as they are", () => {
    const m = imported(layered);
    const id = "etype:material:PROJECT.OLD_BRICK";
    const brick = { ...entryOf(m, "Brick"), id, entry: { type: "material", id: "project.old_brick", name: "Brick", color: "#aa3322" } } as unknown as BimElement;
    const host = { ...MODEL, elements: { ...MODEL.elements, [id]: brick } };
    const m2 = imported(layered, undefined, host);
    expect(JSON.stringify(entryOf(m2, "Brick wall"))).toContain("project.old_brick");
    expect(textFrom(back(m2, layered))).toBe(layered);
  });
});

describe("what the report says isn't in the file", () => {
  it("an empty level, records no IFC export writes, and the project's settings", () => {
    const text = scene();
    const m = imported(text);
    const level = { ...MODEL.elements["L1"], id: "L9", name: "Penthouse", elevationMm: 90_000 } as BimElement;
    const r = back({ ...m, elements: { ...m.elements, L9: level, v1: { id: "v1", kind: "view", version: 1, authoredRev: {}, name: "Plan", viewType: "plan", cropMin: { x: 0, y: 0 }, cropMax: { x: 1, y: 1 } } as unknown as BimElement } }, text);
    expect(textFrom(r)).toBe(text);
    const said = r.report.warnings.join("\n");
    expect(said).toMatch(/No object of the import stands on 1 level of the model.*: Penthouse\./);
    expect(said).toMatch(/1 view/);
    expect(said).toMatch(/project's settings/);
  });
});

describe("files written in other ways keep every byte they had", () => {
  const plain = scene();
  const table = /#(\d+)=IFCFURNISHINGELEMENT/.exec(plain)![1]!;
  const variants: ReadonlyArray<readonly [string, string]> = [
    ["CRLF line ends", plain.replace(/\n/g, "\r\n")],
    ["no line end at the end", plain.trimEnd()],
    ["a byte order mark", `\u00ef\u00bb\u00bf${plain}`],
    ["two records on a line", plain.replace(/;\n(?=#\d+=IFCDIRECTION)/g, "; ")],
    ["records over several lines, lower case and spaced", plain.replace(/=IFCCARTESIANPOINT\(\(/g, " = ifccartesianpoint (\n  ( ").replace(/\$,\$,\$,\$,/g, "$ ,\n\t$, $,$,")],
    ["comments, with record text in them", plain.replace(/\n#(\d+)=IFCLOCALPLACEMENT/g, `\n/* #${table}=IFCWALL('it''s;'); */ #$1=IFCLOCALPLACEMENT`)],
    ["names with record text, quotes and letters of another encoding", plain.replace("'Wall B'", `'#5=X(1);''\u00e9\u00ff /* '`).replace("'Storefront'", "'\\X2\\00E9\\X0\\ \\S\\i'")],
  ];
  it.each(variants)("%s", (_name, text) => {
    const m = imported(new TextDecoder().decode(bytesOfText(text)));
    expect(textFrom(back(m, text))).toBe(text);
    const after = textFrom(back(move(m, byName(m, plain, "Table"), 300, 200), text));
    // Take the one new point out of both: the rest is the same text.
    const point = after.replace(/4300\.\s*,\s*2200\./, "4000.,2000.");
    expect(point.length).toBe(text.length);
    let differ = 0;
    for (let i = 0; i < text.length; i++) if (after[i] !== text[i]) differ += 1;
    expect(differ).toBe(2);
    expect(went(text, after)).toEqual({ Table: [300, 200, 0, 0, 0] });
  });

  it("a file with a second DATA section, or a record number used twice, is refused when something moved", () => {
    const m = imported(plain);
    const moved = saved(move(m, find(m, "component"), 300, 200));
    for (const text of [plain.replace("END-ISO", "DATA;\n#1=IFCWALL();\nENDSEC;\nEND-ISO"), plain.replace("ENDSEC;\nEND", "#1=IFCDIRECTION((1.,0.,0.));\nENDSEC;\nEND")]) {
      expect(() => exportIfcOntoBase({ model: moved, base: bytesOfText(text) })).toThrow();
    }
  });
});
