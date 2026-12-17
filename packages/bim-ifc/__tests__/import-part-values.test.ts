/**
 * @jest-environment node
 *
 * #135 step 5 (the last gap of #65): a part type's parameter values come back
 * on import. The export writes each value under its parameter's label, which
 * is not a key, so it now writes a thin key beside it (`MutinyBIM_ParameterKeys`:
 * `name;kind;unit`). The reader hands the type's values and the product's own
 * over apart, each number with the unit the file settles, and the part rule
 * builds the type's parameters and values from them.
 *
 * Before this the imported type had `typeParams: []`, `typeValues: {}`, so an
 * imported panel had no voltage or phases and both electrical-room circuits
 * stayed in the report.
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  executeCommand,
  gatedRecordFeatures,
  instanceValueIssues,
  landImport,
  partTypeIssues,
  type BimElement,
  type ImportValue,
  type ModelState,
  type ParamDef,
  type ParamValue,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
  type ServiceLink,
} from "@permitzip/bim-kernel";
import { runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import electricalRoom from "../../bim-script/examples/electrical-room";
import plumbingRiser from "../../bim-script/examples/plumbing-riser";
import rooftopUnit from "../../bim-script/examples/rooftop-unit";
import { IfcText, hostModel } from "./i9-fixtures";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const PROJECT = { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Synthetic examples" };
const SOURCE = { referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture", "mechanical", "electrical", "plumbing"] };
const PANEL = "125A 120/208V 1-phase 3-wire 30 circuit, main breaker";
const RECEPTACLE = "20A 125V NEMA 5-20R";

async function build(def: ScriptDefinition): Promise<Log> {
  const m = new Log({ modelId: "examples", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:import-part-values" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  for (const batch of out.batches) m.ok(batch);
  return m;
}

const exported = (model: ModelState): string => exportIfc({ model, project: PROJECT, timeStamp: "2026-11-12T00:00:00" }).text;
const empty = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const readBack = (text: string) => importIfc(text, { model: empty(), ...SOURCE });
const read = (text: string) => readIfcSource(text, SOURCE);

const ofKind = <K extends BimElement["kind"]>(els: Iterable<BimElement>, kind: K) => [...els].filter((e): e is Extract<BimElement, { kind: K }> => e.kind === kind);
const typeNamed = (els: Iterable<BimElement>, name: string): PartTypeElement => {
  const found = ofKind(els, "part_type").find((t) => t.definition.typeName === name);
  if (!found) throw new Error(`no part type ${name}`);
  return found;
};
const partMarked = (els: Iterable<BimElement>, mark: string): PartInstance => {
  const found = ofKind(els, "part").find((p) => p.mark === mark);
  if (!found) throw new Error(`no part ${mark}`);
  return found;
};
const byName = (params: readonly ParamDef[]): Record<string, ParamDef> => Object.fromEntries(params.map((p) => [p.name, p]));
/** A stored number as the file can carry it: STEP reals are written to 15 figures. */
const asWritten = (values: Readonly<Record<string, ParamValue>>): Record<string, ParamValue> => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === "number" ? Number(v.toPrecision(15)) : v]));
const aboutValues = (notes: readonly string[]): string[] => notes.filter((n) => n.includes("brought in as"));
const brief = (v: ImportValue) => [v.set, v.property, v.value, v.unit ?? null, v.parameter.name, v.parameter.kind, v.parameter.unit ?? null];

/** The file without the property and quantity sets whose name `drop` takes: the sets, what hangs them on a product, and their place on a type. */
function withoutSets(text: string, drop: (name: string) => boolean): string {
  const lines = text.split(/\r?\n/);
  const gone = new Set<string>();
  for (const line of lines) {
    const set = /^(#\d+)=IFC(?:PROPERTYSET|ELEMENTQUANTITY)\('[^']*',\$,'([^']*)'/.exec(line);
    if (set?.[1] && drop(set[2] ?? "")) gone.add(set[1]);
  }
  return lines
    .filter((line) => {
      if (gone.has(line.split("=")[0] ?? "")) return false;
      const rel = /=IFCRELDEFINESBYPROPERTIES\(.*,(#\d+)\);$/.exec(line);
      return !(rel?.[1] && gone.has(rel[1]));
    })
    .map((line) =>
      /^#\d+=IFC\w+TYPE\(/.test(line)
        ? line.replace(/\((#\d+(?:,#\d+)*)\)/, (_all, ids: string) => {
            const kept = ids.split(",").filter((id) => !gone.has(id));
            return kept.length > 0 ? `(${kept.join(",")})` : "$";
          })
        : line,
    )
    .join("\n");
}

/** One line of the file replaced; fails when the line isn't there, so a test never passes on an unchanged file. */
function replaced(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`the file has no ${from}`);
  return text.replace(from, () => to);
}

describe("electrical-room: the panel's type values come back, and so do the circuits", () => {
  let log: Log;
  let text: string;
  beforeAll(async () => {
    log = await build(electricalRoom);
    text = exported(log.head);
  });

  it("the export writes one key beside each value written under its label, on the type, and none for the value in a standard home", () => {
    const keys = [...text.matchAll(/IFCPROPERTYSINGLEVALUE\('([^']+)',\$,IFCLABEL\('([a-z_]+;[a-z]+;[^']*)'\),\$\)/g)].map((m) => `${m[1]} = ${m[2]}`);
    expect(keys.sort()).toEqual([
      "Bus rating = bus_rating;number;a",
      "Circuits = circuits;number;count",
      "Depth = depth;length;mm",
      "Enclosure = enclosure;choice;",
      "Height = height;length;mm",
      "Mains = mains;text;",
      "NEMA configuration = nema;text;",
      "Phases = phases;choice;",
      "Rating = rating;number;a",
      "Width = width;length;mm",
    ]);
    // Two types, one keys set each; a part with no values of its own gets none.
    expect(text.match(/'MutinyBIM_ParameterKeys'/g)).toHaveLength(2);
  });

  it("the reader hands the type's values over apart from the part's own, each number with its unit and each value with its parameter", () => {
    const panel = read(text).products.find((p) => p.name === "LP-1");
    expect(panel?.typeValues?.unnamed).toBe(0);
    expect(panel?.typeValues?.values.map(brief)).toEqual([
      ["MutinyBIM_Parameters", "Bus rating", 125, "A", "bus_rating", "number", "a"],
      ["MutinyBIM_Parameters", "Circuits", 30, "ea", "circuits", "number", "count"],
      ["MutinyBIM_Parameters", "Depth", 101.6, "mm", "depth", "length", "mm"],
      ["MutinyBIM_Parameters", "Enclosure", "NEMA 1", null, "enclosure", "choice", null],
      ["MutinyBIM_Parameters", "Height", 762, "mm", "height", "length", "mm"],
      ["MutinyBIM_Parameters", "Mains", "125A MCB", null, "mains", "text", null],
      ["MutinyBIM_Parameters", "Phases", "1", null, "phases", "choice", null],
      ["MutinyBIM_Parameters", "Width", 361.95, "mm", "width", "length", "mm"],
      // No key: the standard home names the parameter.
      ["Pset_ElectricalDeviceCommon", "RatedVoltage", 208, "V", "voltage", "number", "v"],
    ]);
    // The part has no values of its own, and its bookkeeping sets aren't counted as values nobody named.
    expect(panel?.ownValues ?? null).toBeNull();
    // The merged map is as it was.
    expect(panel?.properties["Pset_ElectricalDeviceCommon"]).toEqual({ RatedVoltage: 208 });
  });

  it("LP-1's type comes back with its nine type values and the parameters they are values of", () => {
    const original = typeNamed(Object.values(log.head.elements), PANEL).definition;
    expect(original.typeValues).toEqual({ width: 361.95, height: 762, depth: 101.6, bus_rating: 125, voltage: 208, phases: "1", circuits: 30, mains: "125A MCB", enclosure: "NEMA 1" });
    const plan = readBack(text);
    const got = typeNamed(plan.records, PANEL).definition;
    expect(got.typeValues).toEqual(original.typeValues);
    // The built-in panel is installed, so each definition is whole again: its limits and its choices.
    expect(byName(got.typeParams)).toEqual(byName(original.typeParams));
    expect(partTypeIssues(got)).toEqual([]);
    expect(partMarked(plan.records, "LP-1").values).toEqual({});
    expect(aboutValues(plan.report.notes)).toEqual([]);
  });

  it("both circuits come back as links on a plain import, an edit command works on them, and the imported LP-1 can feed a new one", () => {
    const plan = readBack(text);
    const landed = landImport(empty(), plan.records);
    expect(landed.dropped).toEqual([]);
    const links = ofKind(Object.values(landed.model.elements), "service_link");
    expect(links.map((l) => l.description).sort()).toEqual(["Bedroom receptacles", "Living room receptacles"]);
    expect(plan.report.notes.filter((n) => n.includes("brought in"))).toEqual([]);
    const panel = partMarked(Object.values(landed.model.elements), "LP-1");
    expect([...(panel.feeds ?? [])].sort()).toEqual(links.map((l) => l.id).sort());
    const [link] = links as [ServiceLink, ...ServiceLink[]];
    const edited = executeCommand(landed.model, { type: "edit_service_link", linkId: link.id, description: "Renamed here", electrical: { ratingA: 15 } });
    expect(edited.ok && edited.model.elements[link.id]).toMatchObject({ description: "Renamed here", electrical: { ratingA: 15 } });
    // A receptacle taken off its circuit goes on a new one fed from the imported panel.
    const m = new Log(landed.model);
    const member = link.members[0];
    if (!member) throw new Error("the link has no members");
    m.ok({ type: "remove_link_members", linkId: link.id, elementIds: [member.elementId] });
    m.ok({ type: "create_service_link", linkId: "new-circuit", sourceId: panel.id, members: [{ elementId: member.elementId }] });
    expect(m.head.elements["new-circuit"]).toMatchObject({ kind: "service_link", source: { elementId: panel.id, port: "bus" } });
  });

  it("the same file with every MutinyBIM set taken out: only the value in a standard home comes back, and LP-1 still can't feed anything", () => {
    const stripped = withoutSets(text, (name) => name.startsWith("MutinyBIM_"));
    expect(stripped).not.toContain("'MutinyBIM_");
    const plan = readBack(stripped);
    const got = typeNamed(plan.records, PANEL).definition;
    expect(got.typeValues).toEqual({ voltage: 208 });
    expect(got.typeParams).toEqual([{ name: "voltage", label: "Voltage", kind: "number", unit: "v", min: 0 }]);
    expect(typeNamed(plan.records, RECEPTACLE).definition.typeValues).toEqual({ voltage: 120 });
    expect(partTypeIssues(got)).toEqual([]);
    // Nothing is left in the file to count, so the report's note is the circuits', with the reason.
    expect(plan.report.notes).toEqual([
      "2 circuits and feeders weren't brought in (Bedroom receptacles and Living room receptacles): the file doesn't say which of the things in it feeds the others, and none of them can feed anything as they came in; anything in them that converted came in on its own, so set them up again by hand",
    ]);
    const landed = landImport(empty(), plan.records);
    const m = new Log(landed.model);
    const panel = partMarked(Object.values(landed.model.elements), "LP-1");
    const receptacle = ofKind(Object.values(landed.model.elements), "part").find((p) => p.mark !== "LP-1");
    if (!receptacle) throw new Error("no receptacle came in");
    expect(m.refused({ type: "create_service_link", linkId: "x", sourceId: panel.id, members: [{ elementId: receptacle.id }] })).toContain("can't feed anything");
  });

  it("an export from before the keys (the values under their labels, and no key): only the value in a standard home comes back, and the report counts the rest", () => {
    const plan = readBack(withoutSets(text, (name) => name === "MutinyBIM_ParameterKeys"));
    expect(typeNamed(plan.records, PANEL).definition.typeValues).toEqual({ voltage: 208 });
    // One note for the whole file, not one per type.
    expect(aboutValues(plan.report.notes)).toEqual(["10 values on 2 part types weren't brought in as parameters (the file names no parameter for them); add the ones you need to the types by hand"]);
  });

  it("a number written plain, with no unit, isn't stored, and the report says so", () => {
    const plain = replaced(text, "IFCPROPERTYSINGLEVALUE('Bus rating',$,IFCELECTRICCURRENTMEASURE(125.),$)", "IFCPROPERTYSINGLEVALUE('Bus rating',$,IFCREAL(125.),$)");
    const plan = readBack(plain);
    const got = typeNamed(plan.records, PANEL).definition;
    expect(got.typeValues["bus_rating"]).toBeUndefined();
    expect(got.typeParams.map((p) => p.name)).not.toContain("bus_rating");
    expect(Object.keys(got.typeValues)).toHaveLength(8);
    expect(partTypeIssues(got)).toEqual([]);
    expect(aboutValues(plan.report.notes)).toEqual([`${PANEL}: 1 value the file gives wasn't brought in as a parameter (1 is a number whose unit the file doesn't say); add it to the type by hand if you need it`]);
  });

  it("a number written as another kind of measure than its parameter stores isn't stored either", () => {
    const wrong = replaced(text, "IFCPROPERTYSINGLEVALUE('Bus rating',$,IFCELECTRICCURRENTMEASURE(125.),$)", "IFCPROPERTYSINGLEVALUE('Bus rating',$,IFCLENGTHMEASURE(125.),$)");
    const plan = readBack(wrong);
    expect(typeNamed(plan.records, PANEL).definition.typeValues["bus_rating"]).toBeUndefined();
    expect(aboutValues(plan.report.notes)).toHaveLength(1);
  });

  it("a property carrying its own unit is read in that unit: kiloamperes and inches", () => {
    const lines = text.split("\n");
    const end = lines.findIndex((l, i) => i > 10 && l.startsWith("ENDSEC;"));
    const own = [
      "#900001=IFCSIUNIT(*,.ELECTRICCURRENTUNIT.,.KILO.,.AMPERE.);",
      "#900002=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);",
      "#900003=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
      "#900004=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(25.4),#900003);",
      "#900005=IFCCONVERSIONBASEDUNIT(#900002,.LENGTHUNIT.,'INCH',#900004);",
    ];
    let withUnits = [...lines.slice(0, end), ...own, ...lines.slice(end)].join("\n");
    withUnits = replaced(withUnits, "IFCPROPERTYSINGLEVALUE('Bus rating',$,IFCELECTRICCURRENTMEASURE(125.),$)", "IFCPROPERTYSINGLEVALUE('Bus rating',$,IFCELECTRICCURRENTMEASURE(0.125),#900001)");
    withUnits = replaced(withUnits, "IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(361.95),$)", "IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(14.25),#900005)");
    const panel = read(withUnits).products.find((p) => p.name === "LP-1");
    expect(panel?.typeValues?.values.filter((v) => v.property === "Bus rating" || v.property === "Width").map(brief)).toEqual([
      ["MutinyBIM_Parameters", "Bus rating", 0.125, "kA", "bus_rating", "number", "a"],
      ["MutinyBIM_Parameters", "Width", 14.25, "in", "width", "length", "mm"],
    ]);
    const got = typeNamed(readBack(withUnits).records, PANEL).definition;
    expect(got.typeValues).toMatchObject({ bus_rating: 125, width: 361.95, height: 762 });
  });

  it("a file whose unit for a kind of measure isn't the one here is converted: volts written in kilovolts", () => {
    const unit = /#(\d+)=IFCSIUNIT\(\*,\.ELECTRICVOLTAGEUNIT\.,\$,\.VOLT\.\);/.exec(text);
    if (!unit) throw new Error("the export has no volt unit to change");
    let kilo = replaced(text, unit[0], `#${unit[1]}=IFCSIUNIT(*,.ELECTRICVOLTAGEUNIT.,.KILO.,.VOLT.);`);
    kilo = replaced(kilo, "IFCPROPERTYSINGLEVALUE('RatedVoltage',$,IFCELECTRICVOLTAGEMEASURE(208.),$)", "IFCPROPERTYSINGLEVALUE('RatedVoltage',$,IFCELECTRICVOLTAGEMEASURE(0.208),$)");
    expect(typeNamed(readBack(kilo).records, PANEL).definition.typeValues["voltage"]).toBe(208);
  });

  it("a property nothing names a parameter for isn't made one, and the report counts it", () => {
    const type = /^(#\d+=IFCELECTRICDISTRIBUTIONBOARDTYPE\(.*?,)\((#\d+(?:,#\d+)*)\)/m.exec(text);
    if (!type) throw new Error("the export has no board type with sets");
    const lines = replaced(text, type[0], `${type[1]}(${type[2]},#900011)`).split("\n");
    const end = lines.findIndex((l, i) => i > 10 && l.startsWith("ENDSEC;"));
    const foreign = [...lines.slice(0, end), "#900010=IFCPROPERTYSINGLEVALUE('Finish',$,IFCLABEL('Grey'),$);", "#900011=IFCPROPERTYSET('3cUkl32yn9qRSPvBJVyWw5',$,'Acme_Panel',$,(#900010));", ...lines.slice(end)].join("\n");
    const plan = readBack(foreign);
    const got = typeNamed(plan.records, PANEL).definition;
    expect(Object.keys(got.typeValues)).toHaveLength(9);
    expect(got.typeParams.map((p) => p.label)).not.toContain("Finish");
    expect(aboutValues(plan.report.notes)).toEqual(["1 value on 1 part type wasn't brought in as a parameter (the file names no parameter for it); add the ones you need to the type by hand"]);
    // It is still among the product's plain properties, as before.
    expect(read(foreign).products.find((p) => p.name === "LP-1")?.properties["Acme_Panel"]).toEqual({ Finish: "Grey" });
  });

  it("a length written as a positive or non-negative length is a length in the file's length unit", () => {
    let constrained = replaced(text, "IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(361.95),$)", "IFCPROPERTYSINGLEVALUE('Width',$,IFCPOSITIVELENGTHMEASURE(361.95),$)");
    constrained = replaced(constrained, "IFCPROPERTYSINGLEVALUE('Depth',$,IFCLENGTHMEASURE(101.6),$)", "IFCPROPERTYSINGLEVALUE('Depth',$,IFCNONNEGATIVELENGTHMEASURE(101.6),$)");
    const plan = readBack(constrained);
    expect(typeNamed(plan.records, PANEL).definition.typeValues).toMatchObject({ width: 361.95, depth: 101.6, height: 762 });
    expect(aboutValues(plan.report.notes)).toEqual([]);
  });

  describe("a unit the project names for a kind of measure and that can't be read", () => {
    const oddUnit = (file: string, type: string, name: string): string => {
      const unit = new RegExp(`#(\\d+)=IFCSIUNIT\\(\\*,\\.${type}\\.,[^;]*;`).exec(file);
      if (!unit) throw new Error(`the export has no ${type}`);
      const lines = file.split("\n");
      const end = lines.findIndex((l, i) => i > 10 && l.startsWith("ENDSEC;"));
      return [...lines.slice(0, end), "#900030=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);", ...lines.slice(end)].join("\n").replace(unit[0], () => `#${unit[1]}=IFCCONTEXTDEPENDENTUNIT(#900030,.${type}.,'${name}');`);
    };

    it("is not taken for the SI unit: a voltage in an unreadable project unit isn't stored, on the type or on a connection point, and the report says so", () => {
      const odd = oddUnit(text, "ELECTRICVOLTAGEUNIT", "statvolt");
      const plan = readBack(odd);
      const got = typeNamed(plan.records, PANEL).definition;
      expect(got.typeValues["voltage"]).toBeUndefined();
      expect(Object.keys(got.typeValues)).toHaveLength(8);
      expect(aboutValues(plan.report.notes)).toEqual([
        `${RECEPTACLE}: 1 value the file gives wasn't brought in as a parameter (1 is a number whose unit the file doesn't say); add it to the type by hand if you need it`,
        `${PANEL}: 1 value the file gives wasn't brought in as a parameter (1 is a number whose unit the file doesn't say); add it to the type by hand if you need it`,
      ]);
      // The receptacle's connection point had 120 V from the file's port set: not in a unit nobody can read.
      expect(typeNamed(plan.records, RECEPTACLE).definition.connectors.map((c) => c.voltage)).toEqual([undefined]);
      expect(typeNamed(readBack(text).records, RECEPTACLE).definition.connectors.map((c) => c.voltage)).toEqual([120]);
    });

    it("a length is left unsettled by the reader, and a link's rating isn't taken for amperes", () => {
      const panel = read(oddUnit(text, "LENGTHUNIT", "furlong")).products.find((p) => p.name === "LP-1");
      expect(panel?.typeValues?.values.filter((v) => v.property === "Width").map(brief)).toEqual([["MutinyBIM_Parameters", "Width", 361.95, null, "width", "length", "mm"]]);
      const amps = oddUnit(text, "ELECTRICCURRENTUNIT", "abampere").replace(/IFCPROPERTYSINGLEVALUE\('Rating',\$,IFCELECTRICCURRENTMEASURE\(20\.\),\$\)/g, "IFCPROPERTYSINGLEVALUE('Rating',$,IFCELECTRICCURRENTMEASURE(35.),$)");
      const plan = readBack(amps);
      expect(ofKind(plan.records, "service_link").map((l) => l.electrical)).toEqual([{ ratingA: 20 }, { ratingA: 20 }]);
      expect(typeNamed(plan.records, PANEL).definition.typeValues["bus_rating"]).toBeUndefined();
    });

    it("a kind of measure the project names no unit for is still in the SI unit, as before", () => {
      const unit = /#(\d+)=IFCSIUNIT\(\*,\.ELECTRICVOLTAGEUNIT\.,\$,\.VOLT\.\);/.exec(text);
      if (!unit) throw new Error("the export has no volt unit");
      const absent = text.replace(new RegExp(`(IFCUNITASSIGNMENT\\(\\([^)]*?)#${unit[1]},`), "$1");
      expect(absent).not.toBe(text);
      expect(typeNamed(readBack(absent).records, PANEL).definition.typeValues["voltage"]).toBe(208);
    });
  });

  it("values a part has of its own come back on that part, and the type holds the parameter for all of its parts", () => {
    const m = new Log(log.head);
    const panel = partMarked(Object.values(m.head.elements), "LP-1");
    const receptacles = ofKind(Object.values(m.head.elements), "part").filter((p) => p.mark !== "LP-1");
    const [first, second, third] = receptacles;
    if (!first || !second || !third) throw new Error("the room has fewer than three receptacles");
    m.ok({ type: "set_parameters", id: panel.id, scope: "instance", values: { panel_name: "LP-1A", aic: 22000, mounting: "Surface" } });
    m.ok({ type: "set_parameters", id: first.id, scope: "instance", values: { gfci: true } });
    m.ok({ type: "set_parameters", id: second.id, scope: "instance", values: { load: 360, circuit: "LP-1-3" } });
    const file = exported(m.head);
    // The binding is where the set hangs: the part's own values and their keys are on the part, not on its type.
    const source = read(file);
    const readPanel = source.products.find((p) => p.name === "LP-1");
    expect(readPanel?.ownValues?.values.map(brief)).toEqual([
      ["MutinyBIM_Parameters", "Mounting", "Surface", null, "mounting", "text", null],
      ["MutinyBIM_Parameters", "Panel name", "LP-1A", null, "panel_name", "text", null],
      ["MutinyBIM_Parameters", "Short-circuit rating", 22000, "A", "aic", "number", "a"],
    ]);
    expect(readPanel?.typeValues?.values).toHaveLength(9);
    const plan = readBack(file);
    const landed = landImport(empty(), plan.records);
    expect(landed.dropped).toEqual([]);
    const els = Object.values(landed.model.elements);
    const panelType = typeNamed(els, PANEL).definition;
    const originalPanel = typeNamed(Object.values(m.head.elements), PANEL).definition;
    expect(byName(panelType.instanceParams)).toEqual(byName(originalPanel.instanceParams));
    expect(partMarked(els, "LP-1").values).toEqual({ panel_name: "LP-1A", aic: 22000, mounting: "Surface" });
    // One receptacle type for all eleven, holding every parameter any of them has a value for.
    const receptacleType = typeNamed(els, RECEPTACLE);
    const originalReceptacle = typeNamed(Object.values(m.head.elements), RECEPTACLE).definition;
    expect(byName(receptacleType.definition.instanceParams)).toEqual(byName(originalReceptacle.instanceParams));
    const came = ofKind(els, "part").filter((p) => p.typeId === receptacleType.id);
    expect(came).toHaveLength(11);
    const valuesOf = (stored: PartInstance) => came.find((p) => p.position.x === stored.position.x && p.position.y === stored.position.y)?.values;
    expect(valuesOf(first)).toEqual({ gfci: true });
    expect(valuesOf(second)).toEqual({ load: 360, circuit: "LP-1-3" });
    expect(valuesOf(third)).toEqual({});
    for (const p of ofKind(els, "part")) {
      const type = els.find((e) => e.id === p.typeId);
      expect(type?.kind === "part_type" ? [...partTypeIssues(type.definition), ...instanceValueIssues(type.definition, p.values)] : null).toEqual([]);
    }
    expect(aboutValues(plan.report.notes)).toEqual([]);
    // The circuits still come back.
    expect(ofKind(els, "service_link")).toHaveLength(2);
  });
});

describe("the other examples: the values a model has are the same after the round trip", () => {
  it.each([
    ["electrical-room", electricalRoom, [PANEL, RECEPTACLE]],
    ["plumbing-riser", plumbingRiser, ["Floor mounted", "Counter"]],
    ["rooftop-unit", rooftopUnit, ["10 ton"]],
  ] as const)("%s", async (_name, def, typeNames) => {
    const model = (await build(def)).head;
    const plan = readBack(exported(model));
    const originals = ofKind(Object.values(model.elements), "part_type");
    expect(originals.map((t) => t.definition.typeName).sort()).toEqual([...typeNames].sort());
    for (const original of originals) {
      const got = typeNamed(plan.records, original.definition.typeName).definition;
      expect(got.typeValues).toEqual(asWritten(original.definition.typeValues));
      // A parameter comes back when it has a value, and then as it was defined.
      const valued = original.definition.typeParams.filter((p) => original.definition.typeValues[p.name] !== undefined);
      expect(byName(got.typeParams)).toEqual(byName(valued));
      expect(partTypeIssues(got)).toEqual([]);
    }
    // No part of the examples has a value of its own, before or after.
    expect(ofKind(Object.values(model.elements), "part").map((p) => p.values)).toEqual(ofKind(Object.values(model.elements), "part").map(() => ({})));
    expect(ofKind(plan.records, "part").map((p) => p.values)).toEqual(ofKind(plan.records, "part").map(() => ({})));
    expect(aboutValues(plan.report.notes)).toEqual([]);
    expect(landImport(empty(), plan.records).dropped).toEqual([]);
  });
});

describe("a part type no installed add-on ships", () => {
  /** A type of the firm's own: parameters whose labels aren't their names, units IFC has no measure for, and values in two standard homes. */
  const definition: PartTypeDefinition = {
    familyName: "Test units",
    typeName: "Test unit 5",
    category: "mechanical_equipment",
    typeParams: [
      { name: "flow_rate", label: "Airflow", kind: "number", unit: "cfm", min: 0 },
      { name: "duty", label: "Duty", kind: "choice", choices: ["lead", "standby"] },
      { name: "efficiency", label: "Efficiency", kind: "number", unit: "percent", min: 0, max: 100 },
      { name: "apparent", label: "Apparent power", kind: "number", unit: "va" },
      { name: "tilt", label: "Tilt", kind: "angle" },
      { name: "stages", label: "Stages", kind: "number" },
      { name: "casing", label: "Casing", kind: "material" },
      { name: "voltage", label: "Voltage", kind: "text" },
      { name: "weight", label: "Shipping weight", kind: "number", unit: "lb" },
      { name: "mca", label: "Minimum circuit ampacity", kind: "number", unit: "a" },
    ],
    typeValues: { flow_rate: 1200, duty: "lead", efficiency: 92.5, apparent: 4800, tilt: 15, stages: 2, casing: "Galvanized steel", voltage: "208/230", weight: 410, mca: 32 },
    instanceParams: [
      { name: "serial", label: "Serial number", kind: "text" },
      { name: "setpoint", label: "Setpoint", kind: "number", unit: "psi" },
      { name: "enabled", label: "Enabled", kind: "boolean" },
    ],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 800, 1000] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1000, 800] }],
    tagFields: ["mark"],
    source: { kind: "cut_sheet", fileName: "synthetic-unit.pdf" },
  };

  let text: string;
  beforeAll(async () => {
    const m = await build(rooftopUnit);
    const level = ofKind(Object.values(m.head.elements), "level")[0];
    if (!level) throw new Error("the example has no level");
    expect(partTypeIssues(definition)).toEqual([]);
    m.ok({ type: "place_part", partId: "tu-1", typeId: "test.unit.5", partType: definition, levelId: level.id, position: { x: 3000, y: 3000 }, mark: "TU-1", values: { serial: "A-001", setpoint: 12.5, enabled: true } });
    m.ok({ type: "place_part", partId: "tu-2", typeId: "test.unit.5", levelId: level.id, position: { x: 6000, y: 3000 }, mark: "TU-2", values: { enabled: false } });
    text = exported(m.head);
  });

  it("preserves a legacy apparent-power rating and a separate real-power field through IFC", async () => {
    const m = await build(rooftopUnit);
    const level = ofKind(Object.values(m.head.elements), "level")[0];
    if (!level) throw new Error("the example has no level");
    const rated: PartTypeDefinition = {
      ...definition,
      typeName: "Rated test unit",
      typeParams: [
        ...definition.typeParams,
        { name: "kva", label: "Apparent rating", kind: "number", unit: "kw" },
        { name: "kw", label: "Real rating", kind: "number", unit: "kw" },
      ],
      typeValues: { ...definition.typeValues, kva: 112.625, kw: 75 },
    };
    m.ok({ type: "place_part", partId: "rated", typeId: "test.rated", partType: rated, levelId: level.id, position: { x: 3000, y: 3000 }, mark: "TU-R" });
    const file = exported(m.head);
    const back = typeNamed(readBack(file).records, rated.typeName).definition;
    expect(back.typeValues).toMatchObject({ kva: 112.625, kw: 75 });
    const values = read(file).products.find((p) => p.name === "TU-R")?.typeValues?.values;
    expect(values).toContainEqual(expect.objectContaining({ value: 112.625, unit: "kVA" }));
  });

  it("the export keys a value in a standard home when the home alone wouldn't give the parameter back", () => {
    const keys = Object.fromEntries([...text.matchAll(/IFCPROPERTYSINGLEVALUE\('([^']+)',\$,IFCLABEL\('([a-z_]+;[a-z]+;[^']*)'\),\$\)/g)].map((m) => [m[1], m[2]]));
    expect(keys).toMatchObject({
      Airflow: "flow_rate;number;cfm",
      Efficiency: "efficiency;number;percent",
      Stages: "stages;number;",
      Tilt: "tilt;angle;",
      // A text parameter in the home a voltage number has, and a weight under another label: each key says where its value is.
      Voltage: "voltage;text;;Pset_ElectricalDeviceCommon;RatedVoltage",
      "Shipping weight": "weight;number;lb;MutinyBIM_Quantities;OperatingWeight",
    });
    // The home gives this one back as it is defined, so it has no key.
    expect(keys["Minimum circuit ampacity"]).toBeUndefined();
  });

  it("every value comes back in the unit its parameter stores; a choice comes back as text, and limits aren't made up", () => {
    const plan = importIfc(text, { model: empty(), ...SOURCE });
    const got = typeNamed(plan.records, "Test unit 5").definition;
    expect(got.typeValues).toEqual(definition.typeValues);
    expect(byName(got.typeParams)).toEqual({
      flow_rate: { name: "flow_rate", label: "Airflow", kind: "number", unit: "cfm" },
      duty: { name: "duty", label: "Duty", kind: "text" },
      efficiency: { name: "efficiency", label: "Efficiency", kind: "number", unit: "percent" },
      apparent: { name: "apparent", label: "Apparent power", kind: "number", unit: "va" },
      tilt: { name: "tilt", label: "Tilt", kind: "angle" },
      stages: { name: "stages", label: "Stages", kind: "number" },
      casing: { name: "casing", label: "Casing", kind: "material" },
      voltage: { name: "voltage", label: "Voltage", kind: "text" },
      weight: { name: "weight", label: "Shipping weight", kind: "number", unit: "lb" },
      mca: { name: "mca", label: "Minimum circuit ampacity", kind: "number", unit: "a" },
    });
    expect(byName(got.instanceParams)).toEqual({
      serial: { name: "serial", label: "Serial number", kind: "text" },
      setpoint: { name: "setpoint", label: "Setpoint", kind: "number", unit: "psi" },
      enabled: { name: "enabled", label: "Enabled", kind: "boolean" },
    });
    expect(partTypeIssues(got)).toEqual([]);
    expect(partMarked(plan.records, "TU-1").values).toEqual({ serial: "A-001", setpoint: 12.5, enabled: true });
    expect(partMarked(plan.records, "TU-2").values).toEqual({ enabled: false });
    expect(partMarked(plan.records, "TU-1").typeId).toBe(partMarked(plan.records, "TU-2").typeId);
    expect(aboutValues(plan.report.notes)).toEqual([]);
    expect(landImport(empty(), plan.records).dropped).toEqual([]);
  });

  it("a second round trip gives the same file values again", () => {
    const first = landImport(empty(), importIfc(text, { model: empty(), ...SOURCE }).records).model;
    const second = importIfc(exported(first), { model: empty(), ...SOURCE });
    const got = typeNamed(second.records, "Test unit 5").definition;
    expect(got.typeValues).toEqual(definition.typeValues);
    expect(partMarked(second.records, "TU-1").values).toEqual({ serial: "A-001", setpoint: 12.5, enabled: true });
  });

  it("a number written as power is not taken for apparent power: it isn't stored, and the report says so", () => {
    const watts = replaced(text, "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCREAL(4800.),$)", "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCPOWERMEASURE(1200.),$)");
    const plan = importIfc(watts, { model: empty(), ...SOURCE });
    const got = typeNamed(plan.records, "Test unit 5").definition;
    expect(got.typeValues["apparent"]).toBeUndefined();
    expect(got.typeParams.map((p) => p.name)).not.toContain("apparent");
    expect(aboutValues(plan.report.notes)).toEqual(["Test unit 5: 1 value the file gives wasn't brought in as a parameter (1 is a number whose unit the file doesn't say); add it to the type by hand if you need it"]);
  });

  it.each(["IFCNORMALISEDRATIOMEASURE", "IFCRATIOMEASURE", "IFCPOSITIVERATIOMEASURE"])("a percentage written as a ratio (%s) is converted: 0.925 is 92.5 %%", (measure) => {
    // What the export itself writes is the stored number, plain: that still comes back as it is.
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Efficiency',$,IFCREAL(92.5),$)");
    const ratio = replaced(text, "IFCPROPERTYSINGLEVALUE('Efficiency',$,IFCREAL(92.5),$)", `IFCPROPERTYSINGLEVALUE('Efficiency',$,${measure}(0.925),$)`);
    const read = readIfcSource(ratio, SOURCE).products.find((p) => p.name === "TU-1")?.typeValues?.values.find((v) => v.parameter.name === "efficiency");
    expect(read).toMatchObject({ value: 0.925, unit: "1" });
    const plan = importIfc(ratio, { model: empty(), ...SOURCE });
    expect(typeNamed(plan.records, "Test unit 5").definition.typeValues["efficiency"]).toBe(92.5);
    expect(aboutValues(plan.report.notes)).toEqual([]);
  });

  it("a ratio on a parameter that isn't one isn't stored; on a bare number it is the number", () => {
    const onVa = replaced(text, "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCREAL(4800.),$)", "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCRATIOMEASURE(0.5),$)");
    expect(typeNamed(importIfc(onVa, { model: empty(), ...SOURCE }).records, "Test unit 5").definition.typeValues["apparent"]).toBeUndefined();
    const onBare = replaced(text, "IFCPROPERTYSINGLEVALUE('Stages',$,IFCREAL(2.),$)", "IFCPROPERTYSINGLEVALUE('Stages',$,IFCRATIOMEASURE(2.),$)");
    expect(typeNamed(importIfc(onBare, { model: empty(), ...SOURCE }).records, "Test unit 5").definition.typeValues["stages"]).toBe(2);
  });

  it("an angle written as a positive plane angle is an angle in the file's angle unit", () => {
    const angle = /IFCPROPERTYSINGLEVALUE\('Tilt',\$,IFCPLANEANGLEMEASURE\(([0-9.]+)\),\$\)/.exec(text);
    if (!angle) throw new Error("the export has no tilt");
    const positive = replaced(text, angle[0], `IFCPROPERTYSINGLEVALUE('Tilt',$,IFCPOSITIVEPLANEANGLEMEASURE(${angle[1]}),$)`);
    expect(typeNamed(importIfc(positive, { model: empty(), ...SOURCE }).records, "Test unit 5").definition.typeValues["tilt"]).toBe(15);
  });

  describe("a number that names a unit of its own the reader can't read", () => {
    const PLAIN = "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCREAL(4800.),$)";
    const leftNote = "Test unit 5: 1 value the file gives wasn't brought in as a parameter (1 is a number whose unit the file doesn't say); add it to the type by hand if you need it";
    /** The file with lines put in before the end of its data. */
    const withLines = (file: string, extra: readonly string[]): string => {
      const lines = file.split("\n");
      const end = lines.findIndex((l, i) => i > 10 && l.startsWith("ENDSEC;"));
      return [...lines.slice(0, end), ...extra, ...lines.slice(end)].join("\n");
    };

    it("10 with no unit, on a parameter stored in a unit a file has no measure for, is 10 of that unit", () => {
      const plan = importIfc(replaced(text, PLAIN, "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCREAL(10.),$)"), { model: empty(), ...SOURCE });
      expect(typeNamed(plan.records, "Test unit 5").definition.typeValues["apparent"]).toBe(10);
      expect(aboutValues(plan.report.notes)).toEqual([]);
    });

    it("10 kVA, the unit named only by its name, is not taken for 10 VA: it isn't stored, and the report says so", () => {
      const kva = withLines(replaced(text, PLAIN, "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCREAL(10.),#900021)"), ["#900020=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);", "#900021=IFCCONTEXTDEPENDENTUNIT(#900020,.USERDEFINED.,'kVA');"]);
      const read = readIfcSource(kva, SOURCE).products.find((p) => p.name === "TU-1")?.typeValues?.values.find((v) => v.parameter.name === "apparent");
      expect(read).toMatchObject({ value: 10 });
      expect(read?.unit).toBeUndefined();
      const plan = importIfc(kva, { model: empty(), ...SOURCE });
      const got = typeNamed(plan.records, "Test unit 5").definition;
      expect(got.typeValues["apparent"]).toBeUndefined();
      expect(got.typeParams.map((p) => p.name)).not.toContain("apparent");
      expect(Object.keys(got.typeValues)).toHaveLength(9);
      expect(partTypeIssues(got)).toEqual([]);
      expect(aboutValues(plan.report.notes)).toEqual([leftNote]);
    });

    it("a unit that is missing from the file is not the project's unit either", () => {
      const dangling = replaced(text, PLAIN, "IFCPROPERTYSINGLEVALUE('Apparent power',$,IFCREAL(10.),#987654)");
      const plan = importIfc(dangling, { model: empty(), ...SOURCE });
      expect(typeNamed(plan.records, "Test unit 5").definition.typeValues["apparent"]).toBeUndefined();
      expect(aboutValues(plan.report.notes)).toEqual([leftNote]);
      // A measured number too: amperes with a unit that isn't there are not the project's amperes.
      const measured = replaced(text, "IFCPROPERTYSINGLEVALUE('MinimumCircuitAmpacity',$,IFCELECTRICCURRENTMEASURE(32.),$)", "IFCPROPERTYSINGLEVALUE('MinimumCircuitAmpacity',$,IFCELECTRICCURRENTMEASURE(32.),#987654)");
      expect(typeNamed(importIfc(measured, { model: empty(), ...SOURCE }).records, "Test unit 5").definition.typeValues["mca"]).toBeUndefined();
    });

    it("a quantity that names an unreadable unit isn't stored either", () => {
      const weight = /IFCQUANTITYWEIGHT\('OperatingWeight',\$,\$,([0-9.]+),\$\)/.exec(text);
      if (!weight) throw new Error("the export has no weight quantity");
      const odd = withLines(replaced(text, weight[0], `IFCQUANTITYWEIGHT('OperatingWeight',$,#900021,${weight[1]},$)`), ["#900020=IFCDIMENSIONALEXPONENTS(0,1,0,0,0,0,0);", "#900021=IFCCONTEXTDEPENDENTUNIT(#900020,.MASSUNIT.,'stone');"]);
      const plan = importIfc(odd, { model: empty(), ...SOURCE });
      expect(typeNamed(plan.records, "Test unit 5").definition.typeValues["weight"]).toBeUndefined();
      expect(aboutValues(plan.report.notes)).toEqual([leftNote]);
    });
  });
});

describe("two parameters of one type that share a label", () => {
  /** Each pair shares a label: one of the two goes to a standard set, the other to the set of values under their labels. */
  const definition: PartTypeDefinition = {
    familyName: "Test units",
    typeName: "Twin labels",
    category: "mechanical_equipment",
    typeParams: [
      { name: "volt_note", label: "Voltage", kind: "text" },
      { name: "voltage", label: "Voltage", kind: "text" },
      { name: "manufacturer", label: "Maker", kind: "text" },
      { name: "supplier", label: "Maker", kind: "text" },
    ],
    typeValues: { volt_note: "see nameplate", voltage: "208/230", manufacturer: "Acme", supplier: "Northside" },
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 800, 1000] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1000, 800] }],
    tagFields: ["mark"],
    source: { kind: "cut_sheet", fileName: "synthetic-unit.pdf" },
  };

  it("each keeps its own key in the file, and all four come back as they were", async () => {
    const m = await build(rooftopUnit);
    const level = ofKind(Object.values(m.head.elements), "level")[0];
    if (!level) throw new Error("the example has no level");
    m.ok({ type: "place_part", partId: "tw-1", typeId: "test.twin", partType: definition, levelId: level.id, position: { x: 3000, y: 3000 }, mark: "TW-1" });
    const text = exported(m.head);
    // The part's keys: a duct fitting's settings in the example carry keys of their own (`import-fitting-params.test.ts`).
    const keys = Object.fromEntries([...text.matchAll(/IFCPROPERTYSINGLEVALUE\('([^']+)',\$,IFCLABEL\('([a-z_]+;[a-z]+;[^']*)'\),\$\)/g)].filter((k) => !k[2]?.includes(";MutinyBIM_Fitting;")).map((k) => [k[1], k[2]]));
    expect(keys).toEqual({
      Voltage: "volt_note;text;",
      "Voltage [voltage]": "voltage;text;;Pset_ElectricalDeviceCommon;RatedVoltage;Voltage",
      Maker: "manufacturer;text;;Pset_ManufacturerTypeInformation;Manufacturer",
      "Maker [supplier]": "supplier;text;;MutinyBIM_Parameters;Maker;Maker",
    });
    const plan = importIfc(text, { model: empty(), ...SOURCE });
    const got = typeNamed(plan.records, "Twin labels").definition;
    expect(got.typeValues).toEqual(definition.typeValues);
    expect(byName(got.typeParams)).toEqual(byName(definition.typeParams));
    expect(partTypeIssues(got)).toEqual([]);
    expect(aboutValues(plan.report.notes)).toEqual([]);
  });
});

describe("a label that is already the name another parameter's key would take", () => {
  /** `alias` is labelled exactly what the second `Maker` key would be named, and one label has the key's own separator in it. */
  const definition: PartTypeDefinition = {
    familyName: "Test units",
    typeName: "Triple labels",
    category: "mechanical_equipment",
    typeParams: [
      { name: "alias", label: "Maker [supplier]", kind: "text" },
      { name: "manufacturer", label: "Maker", kind: "text" },
      { name: "supplier", label: "Maker", kind: "text" },
      { name: "model", label: "Model; series", kind: "text" },
      { name: "series", label: "Model; series", kind: "text" },
    ],
    typeValues: { alias: "AB", manufacturer: "Acme", supplier: "Northside", model: "M-5", series: "S" },
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 800, 1000] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1000, 800] }],
    tagFields: ["mark"],
    source: { kind: "cut_sheet", fileName: "synthetic-unit.pdf" },
  };

  it("every key keeps a name of its own, and all the values come back under the labels they had", async () => {
    const m = await build(rooftopUnit);
    const level = ofKind(Object.values(m.head.elements), "level")[0];
    if (!level) throw new Error("the example has no level");
    expect(partTypeIssues(definition)).toEqual([]);
    m.ok({ type: "place_part", partId: "tr-1", typeId: "test.triple", partType: definition, levelId: level.id, position: { x: 3000, y: 3000 }, mark: "TR-1" });
    const text = exported(m.head);
    const plan = importIfc(text, { model: empty(), ...SOURCE });
    const got = typeNamed(plan.records, "Triple labels").definition;
    expect(got.typeValues).toEqual(definition.typeValues);
    expect(byName(got.typeParams)).toEqual(byName(definition.typeParams));
    expect(aboutValues(plan.report.notes)).toEqual([]);
  });
});

describe("a large file from another tool", () => {
  const TYPES = 320;
  /** 320 diffusers, each of its own type and each with three properties nothing names a parameter for; the last also has a keyed number with no unit. */
  function file(): string {
    const t = IfcText.start("mm");
    t.storey("Level 1", 0);
    const storey = t.storeys.get("Level 1") ?? 0;
    const value = (name: string, v: string) => `#${t.add("IFCPROPERTYSINGLEVALUE", `'${name}',$,${v},$`)}`;
    for (let i = 0; i < TYPES; i++) {
      const placement = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([(i % 20) * 1000, Math.floor(i / 20) * 1000, 2700], [0, 0, 1], [1, 0, 0]));
      const id = t.add("IFCAIRTERMINAL", `${t.guid()},$,'SD-${i}',$,$,#${placement},#${t.body([t.extrude(t.rect(600, 400), 300)])},'SD-${i}',.DIFFUSER.`);
      t.contained.set(storey, [...(t.contained.get(storey) ?? []), id]);
      const sets = [t.add("IFCPROPERTYSET", `${t.guid()},$,'Acme_Diffuser',$,(${[value("Finish", "IFCLABEL('White')"), value("Series", `IFCLABEL('S${i}')`), value("Listed", "IFCBOOLEAN(.T.)")].join(",")})`)];
      if (i === TYPES - 1) {
        sets.push(t.add("IFCPROPERTYSET", `${t.guid()},$,'MutinyBIM_Parameters',$,(${value("Airflow", "IFCREAL(250.)")})`));
        sets.push(t.add("IFCPROPERTYSET", `${t.guid()},$,'MutinyBIM_ParameterKeys',$,(${value("Airflow", "IFCLABEL('airflow;number;cfm')")})`));
      }
      const type = t.add("IFCAIRTERMINALTYPE", `${t.guid()},$,'Diffuser ${i}',$,$,(${sets.map((s) => `#${s}`).join(",")}),$,$,$,.DIFFUSER.`);
      t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(#${id}),#${type}`);
    }
    return t.text();
  }

  it("the properties nobody named a parameter for are one note for the whole file, and the real warning on the last type is still there", () => {
    const plan = importIfc(file(), { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Acme MEP", disciplines: ["mechanical"] });
    expect(ofKind(plan.records, "part_type")).toHaveLength(TYPES);
    expect(aboutValues(plan.report.notes)).toEqual([
      `${TYPES * 3} values on ${TYPES} part types weren't brought in as parameters (the file names no parameter for them); add the ones you need to the types by hand`,
      `Diffuser ${TYPES - 1}: 1 value the file gives wasn't brought in as a parameter (1 is a number whose unit the file doesn't say); add it to the type by hand if you need it`,
    ]);
    // Far under the report's cap on notes, so nothing else a file says is crowded out.
    expect(plan.report.notes.length).toBeLessThan(10);
  });
});

describe("a file in feet, from another tool that writes the same keys", () => {
  /** Two diffusers of one type whose boxes sit differently (so the type splits in two), the type's values in feet and cubic feet per minute. */
  function file(): string {
    const t = IfcText.start("ft");
    t.storey("Level 1", 0);
    const storey = t.storeys.get("Level 1") ?? 0;
    const placed = (name: string, at: readonly [number, number, number], offset: readonly [number, number]) => {
      const placement = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(at, [0, 0, 1], [1, 0, 0]));
      const id = t.add("IFCAIRTERMINAL", `${t.guid()},$,'${name}',$,$,#${placement},#${t.body([t.extrude(t.rect(2, 1.5, offset), 1)])},'${name}',.DIFFUSER.`);
      t.contained.set(storey, [...(t.contained.get(storey) ?? []), id]);
      return id;
    };
    const a = placed("SD-1", [10, 10, 9], [0, 0]);
    const b = placed("SD-2", [20, 10, 9], [1, 0.75]);
    const minute = t.add("IFCCONVERSIONBASEDUNIT", `#${t.add("IFCDIMENSIONALEXPONENTS", "0,0,1,0,0,0,0")},.TIMEUNIT.,'MINUTE',#${t.add("IFCMEASUREWITHUNIT", `IFCTIMEMEASURE(60.),#${t.add("IFCSIUNIT", "*,.TIMEUNIT.,$,.SECOND.")}`)}`);
    const cubicFoot = t.add("IFCCONVERSIONBASEDUNIT", `#${t.add("IFCDIMENSIONALEXPONENTS", "3,0,0,0,0,0,0")},.VOLUMEUNIT.,'CUBIC FOOT',#${t.add("IFCMEASUREWITHUNIT", `IFCVOLUMEMEASURE(0.028316846592),#${t.add("IFCSIUNIT", "*,.VOLUMEUNIT.,$,.CUBIC_METRE.")}`)}`);
    const cfm = t.add("IFCDERIVEDUNIT", `(#${t.add("IFCDERIVEDUNITELEMENT", `#${cubicFoot},1`)},#${t.add("IFCDERIVEDUNITELEMENT", `#${minute},-1`)}),.VOLUMETRICFLOWRATEUNIT.,$,$`);
    const value = (name: string, v: string, unit = "$") => `#${t.add("IFCPROPERTYSINGLEVALUE", `'${name}',$,${v},${unit}`)}`;
    const values = t.add("IFCPROPERTYSET", `${t.guid()},$,'MutinyBIM_Parameters',$,(${[value("Neck", "IFCLENGTHMEASURE(0.5)"), value("Airflow", "IFCVOLUMETRICFLOWRATEMEASURE(250.)", `#${cfm}`), value("Pattern", "IFCLABEL('4-way')")].join(",")})`);
    const keys = t.add("IFCPROPERTYSET", `${t.guid()},$,'MutinyBIM_ParameterKeys',$,(${[value("Neck", "IFCLABEL('neck;length;mm')"), value("Airflow", "IFCLABEL('airflow;number;cfm')"), value("Pattern", "IFCLABEL('pattern;choice;')")].join(",")})`);
    const type = t.add("IFCAIRTERMINALTYPE", `${t.guid()},$,'Diffuser 24x18',$,$,(#${values},#${keys}),$,$,$,.DIFFUSER.`);
    t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(#${a},#${b}),#${type}`);
    // SD-2 alone has a value of its own.
    const own = t.add("IFCPROPERTYSET", `${t.guid()},$,'MutinyBIM_Parameters',$,(${value("Balanced", "IFCBOOLEAN(.T.)")})`);
    const ownKeys = t.add("IFCPROPERTYSET", `${t.guid()},$,'MutinyBIM_ParameterKeys',$,(${value("Balanced", "IFCLABEL('balanced;boolean;')")})`);
    for (const set of [own, ownKeys]) t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${b}),#${set}`);
    return t.text();
  }

  it("lengths in feet come in as millimetres, a flow in its own unit as it is; both shapes of the type hold the same values, and each part its own", () => {
    const plan = importIfc(file(), { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Acme MEP", disciplines: ["mechanical"] });
    const types = ofKind(plan.records, "part_type");
    // One file type, two boxes: two part types, as before, now with the same parameters and values.
    expect(types).toHaveLength(2);
    for (const type of types) {
      expect(type.definition.typeValues).toEqual({ neck: 152.4, airflow: 250, pattern: "4-way" });
      expect(type.definition.typeParams).toEqual([
        { name: "neck", label: "Neck", kind: "length", unit: "mm" },
        { name: "airflow", label: "Airflow", kind: "number", unit: "cfm" },
        { name: "pattern", label: "Pattern", kind: "text" },
      ]);
      expect(type.definition.instanceParams).toEqual([{ name: "balanced", label: "Balanced", kind: "boolean" }]);
      expect(partTypeIssues(type.definition)).toEqual([]);
    }
    expect(partMarked(plan.records, "SD-1").values).toEqual({});
    expect(partMarked(plan.records, "SD-2").values).toEqual({ balanced: true });
    expect(partMarked(plan.records, "SD-1").typeId).not.toBe(partMarked(plan.records, "SD-2").typeId);
    expect(aboutValues(plan.report.notes)).toEqual([]);
    expect(landImport(hostModel(), plan.records).dropped).toEqual([]);
  });
});
