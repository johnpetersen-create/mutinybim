/**
 * @jest-environment node
 *
 * Round-trip score (`scoreIfcRoundTrip`) and the census it compares files with (`ifcCensus`), on small hand-written
 * files. The census tests give a file one thing at a time and check both that it is found and that its look-alike is
 * not. The score tests take a file through the real import and export; where an export must lose something on
 * purpose, a hand-made exporter stands in (`exportModel`).
 */
import { meshFileBodies, type ModelState } from "@permitzip/bim-kernel";
import {
  compareIfcRoundTripScores, exportIfc, ifcCensus, isIfcRoundTripScore, scoreIfcRoundTrip,
  type IfcAspect, type IfcCensus, type IfcRoundTripScore, type RoundTripExport, type ScoreIfcRoundTripOptions,
} from "../src";
import { IfcText, architectureAndStructure } from "./i9-fixtures";
import { F1, F2, LANDING, stairFile } from "./stair-flight-fixtures";

const DIGEST = `sha384:${"a".repeat(96)}`;
const run = (text: string, opts: Partial<ScoreIfcRoundTripOptions> = {}) => scoreIfcRoundTrip(text, { fileName: "test.ifc", digest: DIGEST, ...opts }).score;
const rowOf = (s: IfcRoundTripScore, name: string) => {
  const row = s.objects.find((o) => o.name === name);
  if (!row) throw new Error(`no row named ${name}`);
  return row;
};
const factsOf = (c: IfcCensus, name: string, aspect: IfcAspect) => [...(c.objects.find((o) => o.name === name)?.facts[aspect] ?? [])].sort();
/** An exporter that always writes `text`. */
const always = (text: string, globalIds: Record<string, string> = {}) => (): RoundTripExport => ({ text, globalIds, warnings: [] });
const box = (t: IfcText) => t.extrude(t.rect(500, 500), 1000);
const start = () => {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  return t;
};
const rel = (t: IfcText, type: string, objects: readonly number[], to: string) => t.add(type, `${t.guid()},$,$,$,(${objects.map((o) => `#${o}`).join(",")}),${to}`);

afterEach(() => meshFileBodies.clear());

describe("ifcCensus: what hangs on each object", () => {
  it("reads sets and their members off the object and its type, and a set list as well as one set", () => {
    const t = start();
    const a = t.wall("Level 1", "A", [0, 0], 3000, 200, 3000), b = t.wall("Level 1", "B", [0, 5000], 3000, 200, 3000);
    t.pset("Shared", [a, b], { Fire: "1 HR" });
    const typeSet = t.add("IFCPROPERTYSET", `${t.guid()},$,'From type',$,(#${t.add("IFCPROPERTYSINGLEVALUE", "'Core',$,IFCLABEL('x'),$")})`);
    const type = t.add("IFCWALLTYPE", `${t.guid()},$,'W',$,$,(#${typeSet}),$,$,$,.STANDARD.`);
    rel(t, "IFCRELDEFINESBYTYPE", [b], `#${type}`);
    const quantities = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Base',$,$,(#${t.add("IFCQUANTITYLENGTH", "'Length',$,$,3000.,$")})`);
    const other = t.add("IFCPROPERTYSET", `${t.guid()},$,'Listed',$,(#${t.add("IFCPROPERTYSINGLEVALUE", "'P',$,IFCLABEL('x'),$")})`);
    rel(t, "IFCRELDEFINESBYPROPERTIES", [a], `IFCPROPERTYSETDEFINITIONSET((#${quantities},#${other}))`);
    rel(t, "IFCRELDEFINESBYPROPERTIES", [a], `#${t.add("IFCDOORLININGPROPERTIES", `${t.guid()},$,'Door 12:10000001',$,$,$,$,$,$,$,$,$,$,$,$`)}`);
    const c = ifcCensus(t.text());
    expect(factsOf(c, "A", "propertySets")).toEqual(["IFCDOORLININGPROPERTIES", "Listed", "Shared"]);
    expect(factsOf(c, "A", "properties")).toEqual(["Listed / P", "Shared / Fire"]);
    expect(factsOf(c, "A", "quantitySets")).toEqual(["Base"]);
    expect(factsOf(c, "A", "quantities")).toEqual(["Base / Length"]);
    expect(factsOf(c, "B", "properties")).toEqual(["From type / Core", "Shared / Fire"]);
    expect(factsOf(c, "B", "quantities")).toEqual([]);
    expect(c.counts).toMatchObject({ propertySets: 3, quantitySets: 1 });
  });

  it("reads a material however it is given, and the object's own before its type's", () => {
    const t = start();
    const m = (name: string) => t.add("IFCMATERIAL", `'${name}',$,$`);
    const profile = t.rect(100, 100);
    const layers = (name: string) => t.add("IFCMATERIALLAYERSET", `(#${t.add("IFCMATERIALLAYER", `#${m(name)},100.,$,$,$,$,$`)},#${t.add("IFCMATERIALLAYER", "$,20.,.T.,$,$,$,$")}),'Set',$`);
    const forms: Record<string, number> = {
      one: m("One"),
      list: t.add("IFCMATERIALLIST", `(#${m("L1")},#${m("L2")})`),
      layered: t.add("IFCMATERIALLAYERSETUSAGE", `#${layers("Layered")},.AXIS2.,.POSITIVE.,0.,$`),
      profiled: t.add("IFCMATERIALPROFILESETUSAGE", `#${t.add("IFCMATERIALPROFILESET", `'P',$,(#${t.add("IFCMATERIALPROFILE", `$,$,#${m("Profiled")},#${profile},$,$`)}),$`)},$,$`),
      parts: t.add("IFCMATERIALCONSTITUENTSET", `'C',$,(#${t.add("IFCMATERIALCONSTITUENT", `'Frame',$,#${m("Framed")},$,$`)})`),
    };
    for (const [name, id] of Object.entries(forms)) rel(t, "IFCRELASSOCIATESMATERIAL", [t.product("Level 1", "IFCMEMBER", name, [0, 0, 0], t.body([box(t)]), ".MEMBER.")], `#${id}`);
    const typed = t.product("Level 1", "IFCMEMBER", "typed", [0, 0, 0], t.body([box(t)]), ".MEMBER."), both = t.product("Level 1", "IFCMEMBER", "both", [0, 0, 0], t.body([box(t)]), ".MEMBER.");
    const type = t.type("IFCMEMBERTYPE", "T", [typed, both], "MEMBER");
    rel(t, "IFCRELASSOCIATESMATERIAL", [type], `#${m("Type's")}`.replace("'", ""));
    rel(t, "IFCRELASSOCIATESMATERIAL", [both], `#${m("Own")}`);
    const c = ifcCensus(t.text().replace("'Type's'", "'Types'"));
    const materials = (name: string) => factsOf(c, name, "materials");
    expect(Object.keys(forms).map(materials)).toEqual([["One"], ["L1", "L2"], ["Layered"], ["Profiled"], ["Framed"]]);
    expect(materials("typed")).toEqual(["Types"]);
    expect(materials("both")).toEqual(["Own"]);
  });

  it("reads classifications, groups, openings and room boundaries", () => {
    const t = start();
    const wall = t.wall("Level 1", "Wall", [0, 0], 6000, 200, 3000);
    t.door("Level 1", wall, [0, 0], 1500, 900, 2100, "D");
    t.door("Level 1", wall, [0, 0], 4000, 900, 2100, "D2");
    const room = t.product("Level 1", "IFCSPACE", "Room", [0, 0, 0], t.body([box(t)]), ".ELEMENT.,.INTERNAL.,$");
    const system = t.add("IFCCLASSIFICATION", "$,$,$,'Uniclass',$,$,$");
    const parent = t.add("IFCCLASSIFICATIONREFERENCE", `$,'EF',$,#${system},$,$`);
    rel(t, "IFCRELASSOCIATESCLASSIFICATION", [wall], `#${t.add("IFCCLASSIFICATIONREFERENCE", `$,'EF_25','Walls',#${parent},$,$`)}`);
    t.assign(t.add("IFCGROUP", `${t.guid()},$,'East wing',$,$`), [wall]);
    t.add("IFCRELSPACEBOUNDARY", `${t.guid()},$,$,$,#${room},#${wall},$,.PHYSICAL.,.INTERNAL.`);
    t.add("IFCRELSPACEBOUNDARY1STLEVEL", `${t.guid()},$,$,$,#${room},$,$,.VIRTUAL.,.INTERNAL.,$`);
    const c = ifcCensus(t.text());
    expect(factsOf(c, "Wall", "classifications")).toEqual(["Uniclass: EF_25"]);
    expect(factsOf(c, "Wall", "groups")).toEqual(["East wing"]);
    expect(factsOf(c, "Wall", "openings")).toEqual(["opening 1", "opening 2"]);
    expect(factsOf(c, "Room", "roomBoundaries")).toEqual([expect.stringMatching(/^with 0/), "with nothing named"]);
    expect(c.counts).toMatchObject({ openings: 2, roomBoundaries: 2, groups: 1, classifications: 2 });
  });

  it("finds a colour and a layer on the shape, a mapped shape, a cut shape, the type's shape and the material, and not a curve's style", () => {
    const t = start();
    const rgb = t.add("IFCCOLOURRGB", "$,0.5,0.5,0.5");
    const surface = t.add("IFCSURFACESTYLE", `'S',.BOTH.,(#${t.add("IFCSURFACESTYLERENDERING", `#${rgb},$,$,$,$,$,$,$,.FLAT.`)})`);
    const curve = t.add("IFCCURVESTYLE", `'C',$,$,#${rgb},$`);
    const paint = (item: number | null, style = `#${surface}`) => t.add("IFCSTYLEDITEM", `${item === null ? "$" : `#${item}`},(${style}),$`);
    const layer = (name: string, item: number) => t.add("IFCPRESENTATIONLAYERASSIGNMENT", `'${name}',$,(#${item}),$`);
    const thing = (name: string, items: readonly number[]) => t.product("Level 1", "IFCMEMBER", name, [0, 0, 0], items.length > 0 ? t.body(items) : null, ".MEMBER.");

    const direct = box(t);
    paint(direct, `#${t.add("IFCPRESENTATIONSTYLEASSIGNMENT", `(#${surface})`)}`);
    layer("Direct", direct);
    thing("direct", [direct]);
    const plain = box(t);
    paint(plain, `#${curve}`);
    thing("curve only", [plain]);
    const inner = box(t);
    paint(inner);
    layer("Inner", inner);
    const rep = t.add("IFCSHAPEREPRESENTATION", `#${t.context},'Body','SweptSolid',(#${inner})`);
    const map = t.add("IFCREPRESENTATIONMAP", `#${t.axis3([0, 0, 0])},#${rep}`);
    const target = t.add("IFCCARTESIANTRANSFORMATIONOPERATOR3D", `$,$,#${t.pt(0, 0, 0)},$,$`);
    thing("mapped", [t.add("IFCMAPPEDITEM", `#${map},#${target}`)]);
    const operand = box(t);
    paint(operand);
    thing("cut", [t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${operand},#${box(t)}`)]);
    const typed = thing("typed", []);
    rel(t, "IFCRELDEFINESBYTYPE", [typed], `#${t.add("IFCMEMBERTYPE", `${t.guid()},$,'T',$,$,$,(#${map}),$,$,.MEMBER.`)}`);
    const material = t.add("IFCMATERIAL", "'Steel',$,$");
    t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${t.add("IFCSTYLEDREPRESENTATION", `#${t.context},$,$,(#${paint(null)})`)}),#${material}`);
    rel(t, "IFCRELASSOCIATESMATERIAL", [thing("by material", [box(t)])], `#${material}`);
    const c = ifcCensus(t.text());
    expect(c.objects.filter((o) => o.facts.colours).map((o) => o.name)).toEqual(["direct", "mapped", "cut", "typed", "by material"]);
    expect(factsOf(c, "direct", "layers")).toEqual(["Direct"]);
    expect(factsOf(c, "mapped", "layers")).toEqual(["Inner"]);
    expect(factsOf(c, "typed", "layers")).toEqual(["Inner"]);
    expect(c.objects.every((o) => o.body)).toBe(true);
  });

  it("doesn't call an axis a body, and finds a whole's body in its parts", () => {
    const t = start();
    const axis = t.body([t.add("IFCPOLYLINE", `(#${t.pt(0, 0)},#${t.pt(1000, 0)})`)], "Axis", "Curve2D");
    t.product("Level 1", "IFCMEMBER", "axis only", [0, 0, 0], axis, ".MEMBER.");
    const whole = t.product("Level 1", "IFCROOF", "whole", [0, 0, 0], null, ".FLAT_ROOF.");
    const part = t.product("Level 1", "IFCSLAB", "part", [0, 0, 0], t.body([box(t)]), ".ROOF.");
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${whole},(#${part})`);
    t.product("Level 1", "IFCROOF", "empty", [0, 0, 0], null, ".FLAT_ROOF.");
    expect(ifcCensus(t.text()).objects.map((o) => [o.name, o.body])).toEqual([["axis only", false], ["whole", true], ["part", true], ["empty", false]]);
  });

  it("tells an object's own body from one only its parts have", () => {
    const t = start();
    const whole = t.product("Level 1", "IFCROOF", "whole", [0, 0, 0], t.body([box(t)]), ".FLAT_ROOF.");
    const bare = t.product("Level 1", "IFCROOF", "bare", [0, 0, 0], null, ".FLAT_ROOF.");
    for (const of of [whole, bare]) t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${of},(#${t.product("Level 1", "IFCSLAB", "part", [0, 0, 0], t.body([box(t)]), ".ROOF.")})`);
    expect(ifcCensus(t.text()).objects.filter((o) => o.entity === "IfcRoof").map((o) => [o.name, o.ownBody, o.bodyParts.length, o.body])).toEqual([["whole", true, 1, true], ["bare", false, 1, true]]);
  });

  it("ends on references that loop or point nowhere", () => {
    const t = start();
    const n = 9000;
    // A shape mapping itself, a classification under itself, a cut of itself, wholes that are parts of each other.
    const a = t.product("Level 1", "IFCMEMBER", "A", [0, 0, 0], n, ".MEMBER."), b = t.product("Level 1", "IFCMEMBER", "B", [0, 0, 0], 777777, ".MEMBER.");
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${a},(#${b})`);
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${b},(#${a})`);
    rel(t, "IFCRELASSOCIATESCLASSIFICATION", [a], `#${n + 5}`);
    rel(t, "IFCRELASSOCIATESMATERIAL", [a], "#888888");
    rel(t, "IFCRELDEFINESBYPROPERTIES", [a], "#888888");
    rel(t, "IFCRELDEFINESBYTYPE", [b], "#888888");
    const loops = [
      `#${n}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${n + 1}));`,
      `#${n + 1}=IFCSHAPEREPRESENTATION(#1,'Body','MappedRepresentation',(#${n + 2},#${n + 4}));`,
      `#${n + 2}=IFCMAPPEDITEM(#${n + 3},$);`,
      `#${n + 3}=IFCREPRESENTATIONMAP($,#${n + 1});`,
      `#${n + 4}=IFCBOOLEANRESULT(.UNION.,#${n + 4},#${n + 4});`,
      `#${n + 5}=IFCCLASSIFICATIONREFERENCE($,'X',$,#${n + 5},$,$);`,
    ].join("\n");
    const c = ifcCensus(t.text().replace("ENDSEC;\nEND-ISO", `${loops}\nENDSEC;\nEND-ISO`));
    expect(factsOf(c, "A", "classifications")).toEqual(["X"]);
    expect(factsOf(c, "A", "materials")).toEqual([]);
  });

  it("counts elements it can't follow, and refuses text that isn't STEP", () => {
    const t = start();
    t.wall("Level 1", "Good", [0, 0], 3000, 200, 3000);
    t.add("IFCWALL", "'not a GlobalId',$,'Bad',$,$,$,$,$,$");
    t.add("IFCWALL", "$,$,'None',$,$,$,$,$,$");
    t.add("IFCWALLTYPE", "$,$,'Not an object',$,$,$,$,$,$,.STANDARD.");
    t.add("IFCOPENINGELEMENT", "$,$,'Not an object',$,$,$,$,$,$");
    const c = ifcCensus(t.text());
    expect(c.objects.map((o) => o.name)).toEqual(["Good"]);
    expect(c.withoutId).toEqual({ IfcWall: 2 });
    expect(run(t.text()).notes.join(" ")).toMatch(/2 objects have no valid GlobalId .*2 IfcWall/);
    expect(() => ifcCensus("not STEP")).toThrow(/^STEP/);
  });

  it("leaves no object out without a note: a padded GlobalId, and entities only older versions have", () => {
    const t = start();
    t.wall("Level 1", "Good", [0, 0], 3000, 200, 3000);
    const at = `#${t.add("IFCLOCALPLACEMENT", `$,#${t.axis3([0, 0, 0])}`)}`;
    t.add("IFCWALL", `${t.guid().replace(/'$/, " '")},$,'Padded',$,$,${at},$,$,$`);
    const older = ["IfcEquipmentElement", "IfcElectricalElement", "IfcElectricDistributionPoint", "IfcProxy", "IfcChamferEdgeFeature", "IfcRoundedEdgeFeature", "IfcLinearElement"];
    const each = (n: number) => Object.fromEntries(older.map((entity) => [entity, n]));
    for (const entity of older.map((name) => name.toUpperCase())) {
      t.add(entity, `'bad',$,'Placed',$,$,${at},$,$`);
      t.add(entity, "'bad',$,'Not placed',$,$,$,$,$");
      t.add(entity, `${t.guid()},$,'Good id, not placed',$,$,$,$,$`);
      t.add(entity, `${t.guid()},$,'Counted',$,$,${at},$,$`);
    }
    const c = ifcCensus(t.text());
    expect(c.objects.map((o) => o.name)).toEqual(["Good", ...older.map(() => "Counted")]);
    expect(c.withoutId).toEqual({ IfcWall: 1, ...each(2) });
    expect(c.unplaced).toEqual(each(1));
    const notes = run(t.text()).notes.join(" ");
    expect(notes).toMatch(/15 objects have no valid GlobalId .*1 IfcWall/);
    expect(notes).toMatch(/7 objects have no placement .*1 IfcEquipmentElement/);
  });
});

describe("scoreIfcRoundTrip: what is left of each object", () => {
  it("notes a project, site, building, storey or type with no valid GlobalId", () => {
    const t = start();
    for (const entity of ["IFCSITE", "IFCBUILDING"]) t.add(entity, "'bad',$,'X',$,$,$,$,$,.ELEMENT.,$,$,$");
    t.add("IFCWALLTYPE", "$,$,'X',$,$,$,$,$,$,.STANDARD.");
    const s = run(t.text());
    expect(s.counts.ids).toMatchObject({ site: { inFile: 0 }, building: { inFile: 0 }, type: { inFile: 0 } });
    expect(s.notes.join(" ")).toMatch(/Without a valid GlobalId, so not in the ids: 1 IfcSite, 1 IfcBuilding, 1 IfcWallType\./);
    expect(run(start().text()).notes).toEqual([]);
  });

  it("doesn't call an object folded when it only got a new GlobalId", () => {
    const t = start();
    t.wall("Level 1", "A", [0, 0], 3000, 200, 3000);
    t.wall("Level 1", "B", [0, 5000], 3000, 200, 3000);
    const text = t.text();
    /** Today's export with a new GlobalId for every record that has the id of an object of `of`. */
    const renumbered = (of: string) => (model: ModelState): RoundTripExport => {
      const { text: out, report } = exportIfc({ model, project: { id: "p", name: "p" }, timeStamp: "2026-01-01T00:00:00Z" });
      const ids = new Set(ifcCensus(of).objects.map((o) => o.globalId));
      const fresh = (id: string) => (ids.has(id) ? `3${id.slice(1)}` : id);
      return { text: out.replace(/'([0-3][0-9A-Za-z_$]{21})'/g, (_, id: string) => `'${fresh(id)}'`), globalIds: Object.fromEntries(Object.entries(report.globalIds).map(([k, id]) => [k, fresh(id)])), warnings: [] };
    };
    const s = run(text, { exportModel: renumbered(text) });
    expect(s.counts).toMatchObject({ present: 0, folded: 0, missing: 2, missingBecause: { new_id: 2, not_written: 0 } });
    const a = rowOf(s, "A");
    expect(a).toMatchObject({ status: "missing", cause: "new_id", reason: "it is in the export, but under a new GlobalId" });
    const c = compareIfcRoundTripScores(run(text), s);
    expect(c.objectsWorse.map((o) => [o.change, o.nowFolded])).toEqual([1, 2].map(() => ["in the export -> missing (it is in the export, but under a new GlobalId)", undefined]));
    expect(isIfcRoundTripScore(JSON.parse(JSON.stringify(s)))).toBe(true);

    // A stair renumbered: its flights and landing are still part of it, and only the stair itself has a new id.
    const stair = stairFile("HALF_TURN_STAIR", [F1, F2], LANDING);
    const r = run(stair, { exportModel: renumbered(stair) });
    expect(r.counts).toMatchObject({ present: 0, folded: 3, missing: 1, missingBecause: { new_id: 1 } });
    expect(rowOf(r, "Stair:Concrete Pan").cause).toBe("new_id");
  });

  it("finds what converted, and says why what stayed linked is missing", () => {
    const s = run(architectureAndStructure().text);
    expect(s.counts).toMatchObject({ objects: 10, present: 9, folded: 0, missing: 1, missingBecause: { linked: 1, refused: 0, not_written: 0, new_id: 0, not_mentioned: 0 }, classes: { same: 9, more_specific: 0, different: 0 }, bodyLost: 0 });
    expect(rowOf(s, "Storefront")).toMatchObject({ status: "missing", cause: "linked", reason: expect.stringMatching(/no shape of its own/) });
    expect(rowOf(s, "Wall A")).toMatchObject({ status: "present", exportedAs: "IfcWall", classIs: "same", hadBody: true, hasBody: true, had: { propertySets: 1, properties: 2, openings: 1 }, lost: {} });
    // The new model's own Level 1 takes the ground storey's place; the type gets a new id.
    expect(s.counts.ids).toMatchObject({ project: { inFile: 1, kept: 0 }, storey: { inFile: 2, kept: 1 }, type: { inFile: 1, kept: 0 } });
    expect(s.file.schema).toBe("IFC4");
    expect(s.exported.schema).toBe("IFC4X3_ADD2");
    expect(s.notCompared).toMatch(/position, its shape and its property values were not compared.*which colour is not compared/);
    expect(isIfcRoundTripScore(JSON.parse(JSON.stringify(s)))).toBe(true);
  });

  it("gives the same score twice, and says when the import never mentions an object", () => {
    const t = start();
    t.product("Level 1", "IFCANNOTATION", "Note", [0, 0, 0], t.body([box(t)], "Annotation", "Annotation2D"));
    const text = t.text();
    expect(run(text)).toEqual(run(text));
    expect(rowOf(run(text), "Note")).toMatchObject({ status: "missing", cause: "not_mentioned" });
  });

  it("calls a stair's flights and landing folded into the stair, not present and not missing", () => {
    const text = stairFile("HALF_TURN_STAIR", [F1, F2], LANDING);
    const s = run(text);
    const stair = rowOf(s, "Stair:Concrete Pan");
    expect(s.counts).toMatchObject({ objects: 4, present: 1, folded: 3, missing: 0 });
    for (const name of ["Stair:Concrete Pan:1", "Stair:Concrete Pan:2", "Landing"]) expect(rowOf(s, name)).toMatchObject({ status: "folded", into: { globalId: stair.globalId, entity: "IfcStair" } });

    // The stair itself left out of the export: its parts are missing with it, though the import still ties them to it.
    const empty = start().text();
    const gone = run(text, { exportModel: (model) => ({ ...always(empty)(), globalIds: exportIfc({ model, project: { id: "p", name: "p" }, timeStamp: "2026-01-01T00:00:00Z" }).report.globalIds }) });
    expect(gone.counts).toMatchObject({ present: 0, folded: 0, missing: 4, missingBecause: { not_written: 4 } });
  });

  it("only counts an object with that GlobalId, as often as the export has it", () => {
    const t = start();
    t.wall("Level 1", "First", [0, 0], 3000, 200, 3000);
    t.wall("Level 1", "Second", [0, 5000], 3000, 200, 3000);
    const s = run(t.text());
    const [first, second] = [rowOf(s, "First").globalId, rowOf(s, "Second").globalId];
    // The first wall's id is on a property set in the export: that isn't the wall.
    const e = IfcText.start();
    e.storey("L", 0);
    e.add("IFCPROPERTYSET", `'${first}',$,'S',$,()`);
    e.add("IFCWALL", `'${second}',$,'Second',$,$,$,$,$,$`);
    expect(run(t.text(), { exportModel: always(e.text()) }).objects.map((o) => o.status)).toEqual(["missing", "present"]);
    // Both walls with one id, and one wall with it in the export.
    const twice = run(t.text().replace(second, first).replace(second, first), { exportModel: always(e.text().replace("IFCPROPERTYSET", "IFCMATERIALX").replace(second, first)) });
    expect(twice.counts).toMatchObject({ present: 1, missing: 1 });
    expect(twice.notes.join(" ")).toMatch(/1 GlobalId is used by more than one object/);
  });

  it("tells a rename and a closer class from a changed one", () => {
    const t = start();
    t.product("Level 1", "IFCWALLSTANDARDCASE", "wall", [0, 0, 0], t.body([box(t)]), "$");
    const basin = t.product("Level 1", "IFCFLOWTERMINAL", "basin", [0, 0, 0], t.body([box(t)]));
    t.type("IFCSANITARYTERMINALTYPE", "Basin", [basin], "WASHHANDBASIN");
    t.product("Level 1", "IFCFURNISHINGELEMENT", "chair", [0, 0, 0], t.body([box(t)]));
    t.product("Level 1", "IFCBEAM", "beam", [0, 0, 0], t.body([box(t)]), ".BEAM.");
    const text = t.text();
    const exported = text.replace("IFCWALLSTANDARDCASE", "IFCWALL").replace("IFCFLOWTERMINAL", "IFCSANITARYTERMINAL").replace("IFCFURNISHINGELEMENT", "IFCFURNITURE").replace("IFCBEAM(", "IFCBUILDINGELEMENTPROXY(");
    const s = run(text, { exportModel: always(exported) });
    expect(s.objects.map((o) => [o.name, o.classIs])).toEqual([["wall", "same"], ["basin", "more_specific"], ["chair", "more_specific"], ["beam", "different"]]);
  });

  it("doesn't call a closer class right when the type named another", () => {
    const t = start();
    const lamp = t.product("Level 1", "IFCFLOWTERMINAL", "lamp", [0, 0, 0], t.body([box(t)]));
    t.type("IFCLIGHTFIXTURETYPE", "Lamp", [lamp], "POINTSOURCE");
    t.product("Level 1", "IFCFLOWTERMINAL", "untyped", [0, 0, 0], t.body([box(t)]));
    const text = t.text();
    const as = (entity: string) => run(text, { exportModel: always(text.replaceAll("IFCFLOWTERMINAL", entity)) });
    const [right, wrong, general] = [as("IFCLIGHTFIXTURE"), as("IFCSANITARYTERMINAL"), as("IFCFLOWTERMINAL")];
    expect([right, wrong, general].map((s) => rowOf(s, "lamp").classIs)).toEqual(["more_specific", "different", "same"]);
    // Nothing in the file says what the untyped one is, so any kind of terminal is a closer class.
    expect(rowOf(wrong, "untyped").classIs).toBe("more_specific");
    expect(compareIfcRoundTripScores(right, general).objectsWorse).toContainEqual(expect.objectContaining({ name: "lamp", change: "class IfcLightFixture -> IfcFlowTerminal" }));
    expect(compareIfcRoundTripScores(general, right).objectsWorse).toEqual([]);
  });

  it("sees a changed name and a lost type", () => {
    const t = start();
    const good = t.wall("Level 1", "Good", [0, 0], 3000, 200, 3000);
    t.product("Level 1", "IFCMEMBER", "", [0, 0, 0], t.body([box(t)]), ".MEMBER.");
    t.type("IFCWALLTYPE", "W", [good], "STANDARD");
    const text = t.text();
    const same = run(text, { exportModel: always(text) });
    expect(same.counts.aspects).toMatchObject({ names: { objects: 1, objectsKept: 1 }, types: { objects: 1, objectsKept: 1 } });
    const renamed = run(text, { exportModel: always(text.replace("'Good'", "'Imported wall'").replace("IFCRELDEFINESBYTYPE", "IFCRELX")) });
    expect(rowOf(renamed, "Good").lost).toMatchObject({ names: ["Good"], types: ["a type"] });
    expect(compareIfcRoundTripScores(same, renamed).objectsWorse).toEqual([expect.objectContaining({ name: "Good", change: "lost its name: Good; lost its type" })]);
    // Another type is still a type: which one isn't compared, and the score says so.
    expect(same.notCompared).toMatch(/PredefinedType, ObjectType and Tag.*which type/);
  });

  it("counts a body as lost when only a dangling item or a 2D reference remains", () => {
    const t = start();
    const solid = box(t);
    t.product("Level 1", "IFCMEMBER", "Post", [0, 0, 0], t.body([solid]), ".MEMBER.");
    const line = t.add("IFCPOLYLINE", `(#${t.pt(0, 0)},#${t.pt(1000, 0)})`);
    const text = t.text();
    const shape = `'Body','SweptSolid',(#${solid})`;
    const as = (replacement: string) => run(text, { exportModel: always(text.replace(shape, replacement)) });
    const intact = as(`'Body','SweptSolid',(#999999,#${solid})`);
    expect(intact.counts.bodyLost).toBe(0);
    for (const score of [as("'Body','SweptSolid',(#999999)"), as(`'Reference','Curve2D',(#${line})`)]) {
      expect(score.counts.bodyLost).toBe(1);
      expect(compareIfcRoundTripScores(intact, score).objectsWorse).toEqual([expect.objectContaining({ name: "Post", change: "lost its body" })]);
    }
  });

  it("counts a body as lost when only a part of the object still has one", () => {
    const t = start();
    const whole = t.product("Level 1", "IFCROOF", "whole", [0, 0, 0], t.body([box(t)]), ".FLAT_ROOF.");
    const part = t.product("Level 1", "IFCSLAB", "part", [0, 0, 0], t.body([box(t)]), ".ROOF.");
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${whole},(#${part})`);
    const text = t.text();
    const bare = text.replace(/(IFCROOF\('[^']+',\$,'whole',\$,\$,#\d+,)#\d+/, "$1$$");
    expect(bare).not.toBe(text);
    const s = run(text, { exportModel: always(bare) });
    expect(rowOf(s, "whole")).toMatchObject({ hadBody: true, hasBody: false });
    expect(s.counts.bodyLost).toBe(1);
    // Written as a whole drawn by a part it didn't have before, its shape is still there.
    const id = /IFCSLAB\('([^']+)'/.exec(text)?.[1] ?? "";
    expect(run(text, { exportModel: always(bare.replaceAll(id, `1${id.slice(1)}`)) }).counts.bodyLost).toBe(0);
    // One that never had its own keeps what its parts give it, and one drawn by its parts before may be drawn itself.
    expect(run(bare, { exportModel: always(bare) }).counts.bodyLost).toBe(0);
    expect(run(bare, { exportModel: always(text) }).counts.bodyLost).toBe(0);
  });

  it("keeps a type's id only as often as the export has it", () => {
    const file = (n: number) => {
      const t = start();
      t.wall("Level 1", "A", [0, 0], 3000, 200, 3000);
      const id = t.guid();
      for (let i = 0; i < n; i++) t.add("IFCWALLTYPE", `${id},$,'W${i}',$,$,$,$,$,$,.STANDARD.`);
      return t.text();
    };
    expect(run(file(2), { exportModel: always(file(1)) }).counts.ids.type).toEqual({ inFile: 2, kept: 1 });
    expect(run(file(2), { exportModel: always(file(2)) }).counts.ids.type).toEqual({ inFile: 2, kept: 2 });
  });

  it("sees one wall lose a shared set while the file ends up with more sets", () => {
    const file = (setsOf: (a: number, b: number) => readonly (readonly number[])[]) => {
      const t = start();
      const a = t.wall("Level 1", "A", [0, 0], 3000, 200, 3000), b = t.wall("Level 1", "B", [0, 5000], 3000, 200, 3000);
      for (const on of setsOf(a, b)) t.pset("Fire", on, { Rating: "1 HR" });
      return t.text();
    };
    const s = run(file((a, b) => [[a, b]]), { exportModel: always(file((a) => [[a], [a]])) });
    expect(s.entities.propertySets).toEqual({ before: 1, after: 2 });
    expect(s.counts.aspects.propertySets).toEqual({ objects: 2, objectsKept: 1, items: 2, itemsKept: 1 });
    expect(rowOf(s, "B").lost).toEqual({ propertySets: ["Fire"], properties: ["Fire / Rating"] });
  });
});

describe("scoreIfcRoundTrip: mesh files", () => {
  /** A pyramid: no simple solid, so it only comes in as a mesh file. */
  const pyramid = () => {
    const t = start();
    const list = t.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,0.),(1000.,0.,0.),(1000.,800.,0.),(0.,800.,0.),(500.,400.,1200.)),$");
    const set = t.add("IFCTRIANGULATEDFACESET", `#${list},$,.T.,((1,3,2),(1,4,3),(1,2,5),(2,3,5),(3,4,5),(4,1,5)),$`);
    t.product("Level 1", "IFCBUILDINGELEMENTPROXY", "Thing", [2000, 3000, 0], t.body([set], "Body", "Tessellation"), "$");
    return t.text();
  };

  it("loads them, so the object comes out with its body", () => {
    const s = run(pyramid());
    expect(s.meshFiles).toEqual({ mode: "on", loaded: 1, notLoaded: [] });
    expect(rowOf(s, "Thing")).toMatchObject({ status: "present", hadBody: true, hasBody: true });
    expect(s.exported.warnings).toEqual([]);
  });

  it("isolates temporary files and releases them even when the export fails", () => {
    const before = meshFileBodies.counts;
    const options = { fileName: "shape.ifc" };
    const first = scoreIfcRoundTrip(pyramid(), options);
    expect(meshFileBodies.counts).toEqual(before);
    expect(scoreIfcRoundTrip(pyramid(), options).exportedText).toBe(first.exportedText);
    let key = "";
    expect(() => run(pyramid(), {
      loadMeshFile: (digest, bytes, modelId) => {
        key = digest;
        return meshFileBodies.add(modelId, digest, bytes);
      },
      exportModel: (model) => {
        expect(meshFileBodies.has(model.modelId, key)).toBe(true);
        expect(meshFileBodies.has("import-score", key)).toBe(false);
        expect(meshFileBodies.has(null, key)).toBe(false);
        throw new Error("cancelled export");
      },
    })).toThrow("cancelled export");
    expect(meshFileBodies.counts).toEqual(before);
  });

  it("says so when one isn't loaded, and that its object has no body", () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const s = run(pyramid(), { loadMeshFile: () => "the disk is full" });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/exported without a body/), expect.anything());
    log.mockRestore();
    expect(s.meshFiles).toEqual({ mode: "on", loaded: 0, notLoaded: [expect.stringMatching(/^sha384:.*the disk is full$/)] });
    expect(rowOf(s, "Thing")).toMatchObject({ status: "present", hadBody: true, hasBody: false });
    expect(s.counts.bodyLost).toBe(1);
    expect(s.notes.join(" ")).toMatch(/1 mesh file was not loaded/);
    expect(s.exported.warnings.join(" ")).toMatch(/it has no body in the file/);
  });

  it("without a place for them, leaves the object linked, as the hosted app does", () => {
    const s = run(pyramid(), { meshFiles: false });
    expect(s.meshFiles).toEqual({ mode: "off", loaded: 0, notLoaded: [] });
    expect(rowOf(s, "Thing")).toMatchObject({ status: "missing", cause: "linked" });
    expect(compareIfcRoundTripScores(run(pyramid()), s).mismatch.join(" ")).toMatch(/One run kept mesh files/);
  });
});

describe("compareIfcRoundTripScores", () => {
  const original = () => {
    const t = start();
    const a = t.wall("Level 1", "A", [0, 0], 3000, 200, 3000), b = t.wall("Level 1", "B", [0, 5000], 3000, 200, 3000);
    t.pset("Fire", [a], { Rating: "1 HR" });
    t.pset("Sound", [b], { Rating: "50" });
    return t.text();
  };
  const text = original();
  const as = (exported: string) => run(text, { exportModel: always(exported) });
  const same = as(text);

  it("finds nothing between two equal runs", () => {
    expect(compareIfcRoundTripScores(same, as(text))).toEqual({ worse: [], better: [], objectsWorse: [], idsWorse: [], mismatch: [] });
  });

  it("flags one object's loss even when another gains as much", () => {
    const before = as(text.replace("'Sound'", "'Gone'"));
    const after = as(text.replace("'Fire'", "'Gone'"));
    expect(before.counts).toEqual(after.counts);
    const c = compareIfcRoundTripScores(before, after);
    expect(c.worse).toEqual([]);
    expect(c.objectsWorse).toEqual([expect.objectContaining({ name: "A", change: "lost property sets: Fire; lost properties: Fire / Rating" })]);
  });

  it("flags a missing object, a lost body, a changed class and a lost id", () => {
    const wall = /IFCWALL\(('[^']+'),\$,'A',\$,\$,(#\d+),(#\d+)/;
    expect(compareIfcRoundTripScores(same, as(text.replace(wall, "IFCWALLTYPE($1,$,'A',$$,$$,$2,$3"))).objectsWorse).toEqual([expect.objectContaining({ name: "A", change: expect.stringMatching(/^in the export -> missing/) })]);
    expect(compareIfcRoundTripScores(same, as(text.replace(wall, "IFCWALL($1,$,'A',$$,$$,$2,$$"))).objectsWorse).toEqual([expect.objectContaining({ name: "A", change: "lost its body" })]);
    expect(compareIfcRoundTripScores(same, as(text.replace(wall, "IFCBUILDINGELEMENTPROXY($1,$,'A',$$,$$,$2,$3"))).objectsWorse).toEqual([expect.objectContaining({ name: "A", change: "class IfcWall -> IfcBuildingElementProxy" })]);
    const c = compareIfcRoundTripScores(same, as(text.replace(/IFCBUILDINGSTOREY\('./, "IFCBUILDINGSTOREY('1")));
    expect(c.idsWorse).toEqual([expect.objectContaining({ entity: "IfcBuildingStorey", change: "its id is no longer kept" })]);
    expect(c.worse).toEqual([{ count: "storey ids kept", before: 1, after: 0 }]);
  });

  it("doesn't call it worse when a missing object comes back without a body and as a proxy", () => {
    const missing = as(text.replace(/IFCWALL\(('[^']+'),\$,'A'/, "IFCWALLTYPE($1,$,'A'"));
    const back = as(text.replace(/IFCWALL\(('[^']+'),\$,'A',\$,\$,(#\d+),(#\d+)/, "IFCBUILDINGELEMENTPROXY($1,$,'A',$$,$$,$2,$$"));
    const c = compareIfcRoundTripScores(missing, back);
    expect(c.worse).toEqual([]);
    expect(c.objectsWorse).toEqual([]);
    expect(c.better.map((b) => b.count)).toContain("objects in the export");
  });

  it("flags an object that becomes part of another, names both, and marks it apart from a loss", () => {
    const stair = stairFile("HALF_TURN_STAIR", [F1, F2], LANDING);
    // Before: an export that wrote the flights and landing on their own. After: today's, which folds them into the stair.
    const c = compareIfcRoundTripScores(run(stair, { exportModel: always(stair) }), run(stair));
    const parts = c.objectsWorse.filter((o) => o.nowFolded);
    expect(parts.map((o) => o.name).sort()).toEqual(["Landing", "Stair:Concrete Pan:1", "Stair:Concrete Pan:2"]);
    for (const p of parts) expect(p.change).toMatch(/^in the export -> folded into IfcStair \S{22}, which is in the export$/);
    expect(c.worse).toContainEqual({ count: "objects in the export", before: 4, after: 1 });
    expect(c.worse.map((w) => w.count)).not.toContain("objects in the export or folded");
  });

  it("doesn't judge the file version", () => {
    const c = compareIfcRoundTripScores(same, as(text.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))")));
    expect(c).toMatchObject({ worse: [], objectsWorse: [], mismatch: [] });
  });

  it("refuses other files, missing digests and other sets of objects", () => {
    const other = { ...same, file: { ...same.file, digest: `sha384:${"b".repeat(96)}` } };
    const none = { ...same, file: { name: same.file.name, schema: same.file.schema } };
    expect(compareIfcRoundTripScores(same, other).mismatch.join(" ")).toMatch(/different files/);
    expect(compareIfcRoundTripScores(same, none).mismatch.join(" ")).toMatch(/digest is missing/);
    expect(compareIfcRoundTripScores(same, { ...same, objects: same.objects.slice(1) }).mismatch.join(" ")).toMatch(/different sets/);
  });

  it("only takes a saved score whose totals match its rows", () => {
    const saved = JSON.parse(JSON.stringify(same)) as IfcRoundTripScore;
    expect(isIfcRoundTripScore(saved)).toBe(true);
    const [first, ...rest] = saved.objects;
    for (const bad of [
      null, {}, { ...saved, format: "other" }, { ...saved, objects: rest }, { ...saved, objects: [...saved.objects, first] }, { ...saved, objects: saved.objects.map(() => null) },
      { ...saved, counts: { ...saved.counts, present: 1 } }, { ...saved, counts: {} }, { ...saved, ids: [] }, { ...saved, meshFiles: undefined },
      { ...saved, objects: [{ ...first, status: "folded" }, ...rest] }, { ...saved, file: { ...saved.file, digest: "sha1:00" } },
    ]) expect(isIfcRoundTripScore(bad)).toBe(false);
  });
});
