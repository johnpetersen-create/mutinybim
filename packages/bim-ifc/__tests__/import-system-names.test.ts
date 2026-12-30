/**
 * @jest-environment node
 *
 * What a file's name for a system comes in as. The importer looked for a service's label anywhere in the letters, so
 * "Ventilation" and "Event hall" held a "vent", "Fire Protection Wet" was missed for the comma in its label, and a
 * return was taken for the supply its name also holds. A system of the author's own kind (USERDEFINED) came in as the
 * first service whose IFC type is also USERDEFINED, hydronic supply. Now whole words count, the longer label wins, and
 * USERDEFINED says nothing.
 *
 * Every label in the ways people write it still finds its own service: those that did before are held here too.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { elementsOfKind, landImport, planIfcImport, type ImportSource, type MepSystem, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { systemWords } from "../../bim-kernel/src/import/system-words";
import { activeServiceRegistry } from "../../bim-kernel/src/services/registry";
import { exportIfcOntoBase, readIfcFile } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostModel } from "./i9-fixtures";
import { all, importInto, sha384 } from "./record-fixtures";
import { join, linkedReasons, material, plan, port, segment, start } from "./revit-mep-fixtures";

installFirstPartyAddOns();

type Domain = "pipe" | "duct";
interface Stated { readonly name: string; readonly objectType?: string; readonly type?: string; /** Only in the piece's own Revit words, with no system object. */ readonly words?: boolean }

/** The kind each stated system comes in as, a run of its own for each; "linked" for one whose run stays on the linked model. */
function kindsOf(domain: Domain, stated: readonly Stated[]): readonly string[] {
  const t = start();
  const runs = stated.map(({ name, objectType, type = "NOTDEFINED", words }, i) => {
    const piece = segment(t, domain === "pipe" ? "IFCPIPESEGMENT" : "IFCDUCTSEGMENT", `Run ${i}`, [0, i * 1000, 3000], [3000, i * 1000, 3000], domain === "pipe" ? { r: 24.13 } : { w: 400, h: 300 });
    if (words) t.pset("Mechanical", [piece.id], { "System Name": `S ${i}`, "System Classification": name });
    else {
      const group = t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,'${name}',$,${objectType ? `'${objectType}'` : "$"},$,.${type}.`);
      t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${piece.id}),$,#${group}`);
    }
    return piece.id;
  });
  if (domain === "pipe") material(t, "PVC", runs);
  const { records } = plan(t);
  const kinds = new Map(records.flatMap((r) => (r.kind === "mep_system" ? [[r.id, r.systemKind] as const] : [])));
  const at = new Map(records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => [Math.round(r.start.y / 1000), kinds.get(r.systemId)]));
  return stated.map((_, i) => at.get(i) ?? "linked");
}

const services = activeServiceRegistry().rows.filter((row) => row.asSystem);
const upper = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase();

/** A label the ways people write it. */
function waysToWrite(label: string): readonly string[] {
  const words = label.replace(/[^\p{L} ]/gu, "").split(/\s+/);
  const plain = words.join(" ");
  return [label, label.toUpperCase(), plain, `${plain} 1`, `${plain}1`, `${plain}s`, `Unit A ${plain}`, words.join("_").toUpperCase(), words.join("-"), words.map(upper).join(""), words.join("").toLowerCase(), [...words].reverse().join(" ")];
}

describe.each<[Domain]>([["pipe"], ["duct"]])("a %s in a system named after a registered service", (domain) => {
  const cases = services.filter((row) => row.connector === domain).flatMap((row) => waysToWrite(row.label).flatMap((name) => [
    { kind: row.id, stated: { name } },
    { kind: row.id, stated: { name, type: "USERDEFINED" } },
    { kind: row.id, stated: { name: "S", objectType: name, type: "USERDEFINED" } },
    { kind: row.id, stated: { name, words: true } },
  ]));

  it("comes in as that service, however the label is written and wherever the file says it", () => {
    const kinds = kindsOf(domain, cases.map(({ stated }) => stated));
    expect(cases.flatMap(({ kind, stated }, i) => (kinds[i] === kind ? [] : [{ stated, kind, read: kinds[i] }]))).toEqual([]);
  });
});

describe("a pipe in a system whose name was misread", () => {
  it.each<[string, string, Stated]>([
    ["other", "a known word inside another says nothing", { name: "Ventilation 1" }],
    ["other", "a known word inside another says nothing", { name: "Event hall" }],
    ["other", "nor in a system of the author's own kind", { name: "Ventilation", type: "USERDEFINED" }],
    ["linked", "with no IFC type there is no kind to give it", { name: "Ventilation", words: true }],
    ["other", "a kind of the author's own isn't hydronic supply", { name: "X-7", objectType: "Special gases", type: "USERDEFINED" }],
    ["heating_water_supply", "the file's IFC type is left to decide", { name: "Cooling ventilation", type: "HEATING" }],
    ["fire_protection_wet", "a comma in the label is no part of the word", { name: "Fire Protection Wet", words: true }],
    ["fire_protection_dry", "nor when the IFC type fits wet as well", { name: "Fire Protection Dry 2", type: "FIREPROTECTION" }],
    ["domestic_hot_water_return", "the longer label wins", { name: "Domestic Hot Water Return", type: "DOMESTICHOTWATER" }],
    ["mechanical.steam_condensate_return", "the longer label wins", { name: "Steam condensate return 3" }],
    ["plumbing_gas.regulator_vent", "the longer label wins", { name: "Gas regulator vent" }],
    ["civil.storm", "the longer label wins", { name: "Site storm" }],
  ])("comes in as %s: %s", (kind, _why, stated) => {
    expect(kindsOf("pipe", [stated])).toEqual([kind]);
  });
});

it("names that were read right before still are", () => {
  const right: readonly (readonly [string, string])[] = [
    ["Vents", "vent"], ["Storms", "storm"], ["Stormwater", "storm"], ["Stormdrain 2", "storm"], ["Ventstack", "vent"], ["Sanitary drainage", "sanitary"], ["SAN_VENT", "vent"], ["Vent1", "vent"], ["Greasewaste", "grease_waste"],
    ["Domestic Coldwater", "domestic_cold_water"], ["DomesticHotWater", "domestic_hot_water"], ["Sanitary vent", "sanitary"], ["Natural gas - rooftop", "natural_gas"], ["Refrigerantline", "refrigerant"], ["Roof storm", "storm"],
    ["Domestic Hot Water Recirculation", "domestic_hot_water"], ["Condensate drain", "condensate"],
  ];
  expect(kindsOf("pipe", right.map(([name]) => ({ name })))).toEqual(right.map(([, kind]) => kind));
});

it("splits a name only into words it is wholly made of", () => {
  expect(["Stormwater", "Coldwater", "Battery DCbus", "Ventilation", "Event", "Repair", "Prevention"].map(systemWords)).toEqual([["storm", "water"], ["cold", "water"], ["battery", "dc", "bus"], ["ventilation"], ["event"], ["repair"], ["prevention"]]);
  for (const { label } of services) for (const way of waysToWrite(label)) expect([way, systemWords(label).filter((word) => !systemWords(way).includes(word))]).toEqual([way, []]);
});

describe("a wet sprinkler system named only in Revit's words", () => {
  it("comes in whole: its pipes, the elbow between them and the head on them, joined", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Branch", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
    const b = segment(t, "IFCPIPESEGMENT", "Drop", [3000, 0, 3000], [3000, 0, 2000], { r: 24.13 });
    const box = (x: number, z: number, h: number) => t.body([t.extrude(t.circle(30), h, t.axis3([x, 0, z]))]);
    const elbow = t.product("Level 1", "IFCPIPEFITTING", "Elbow", [0, 0, 0], box(3000, 2970, 60), ".BEND.");
    const head = t.product("Level 1", "IFCFIRESUPPRESSIONTERMINAL", "Head", [0, 0, 0], box(3000, 1950, 50), ".SPRINKLER.");
    join(t, a.ports[1]!, port(t, elbow, "In", [3000, 0, 3000], [-1, 0, 0]));
    join(t, b.ports[0]!, port(t, elbow, "Out", [3000, 0, 3000], [0, 0, -1]));
    join(t, b.ports[1]!, port(t, head, "Inlet", [3000, 0, 2000], [0, 0, 1]));
    t.pset("Mechanical", [a.id, b.id, elbow, head], { "System Name": "FP 1", "System Classification": "Fire Protection Wet" });
    material(t, "PVC", [a.id, b.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const { model, dropped } = all(() => landImport(hostModel(), p.records));
    expect(dropped).toEqual([]);
    expect(elementsOfKind(model.elements, "mep_system").map((s) => s.systemKind)).toEqual(["fire_protection_wet"]);
    expect(elementsOfKind(model.elements, "run_fitting").flatMap((f) => f.ports.map((q) => Boolean(q.link)))).toEqual([true, true]);
    expect(elementsOfKind(model.elements, "run_segment").find((s) => s.start.z !== s.end.z)?.links).toMatchObject({ start: expect.anything(), end: expect.anything() });
    const [type] = elementsOfKind(model.elements, "part_type");
    expect(type?.definition.connectors.map((c) => c.systemKind)).toEqual(["fire_protection_wet"]);
  });
});

/** A file with a sanitary pipe, and one in a "Ventilation" system: with its own IFC type, or only in Revit's words. */
function mixed(words: boolean): string {
  const t = start();
  const san = segment(t, "IFCPIPESEGMENT", "Sanitary pipe", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
  const air = segment(t, "IFCPIPESEGMENT", "Ventilation pipe", [0, 2000, 3000], [3000, 2000, 3000], { r: 24.13 });
  for (const [piece, name] of [[san, "Sanitary"], [air, "Ventilation"]] as const) {
    if (words) t.pset("Mechanical", [piece.id], { "System Name": `${name} 1`, "System Classification": name });
    else t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${piece.id}),$,#${t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,'${name}',$,$,$,.NOTDEFINED.`)}`);
  }
  material(t, "PVC", [san.id, air.id]);
  return t.text();
}

describe("a model that holds an import made before", () => {
  const VENT = "Vent for now";
  /** The source with its "Ventilation" system under a name read as a vent, to plan what the old match made of it. */
  const asVent = (source: ImportSource): ImportSource => ({ ...source, groups: source.groups.map((g) => (/Ventilation/.test(`${g.name} ${g.objectType}`) ? { ...g, name: VENT, objectType: null } : g)) });

  it.each([true, false])("keeps its systems and pipes when the file comes in again beside it (only Revit's words: %s)", (words) => {
    const text = mixed(words);
    const source = readIfcFile(text, sha384(text), { sourceId: "ver-v1", label: "Mixed", disciplines: ["plumbing"] });
    const host = hostModel();
    const older = all(() => landImport(host, planIfcImport(asVent(source), { model: host, referenceId: "ref", sourceKey: "v1" }).records).model);
    expect(elementsOfKind(older.elements, "mep_system").map((s) => s.systemKind).sort()).toEqual(["sanitary", "vent"]);
    const again = all(() => landImport(older, planIfcImport(source, { model: older, referenceId: "ref", sourceKey: "v2" }).records));
    expect(again.dropped).toEqual([]);
    for (const kind of ["run_segment", "mep_system"] as const) for (const e of elementsOfKind(older.elements, kind)) expect(again.model.elements[e.id]).toEqual(e);
    const added = elementsOfKind(again.model.elements, "mep_system").filter((s: MepSystem) => !older.elements[s.id]).map((s) => s.systemKind).sort();
    expect(added).toEqual(words ? ["sanitary"] : ["other", "sanitary"]);
  });

  it.each([true, false])("a new import writes back to its file byte for byte (only Revit's words: %s)", (words) => {
    const text = mixed(words);
    const { model }: { model: ModelState } = importInto(hostModel(), text);
    expect(elementsOfKind(model.elements, "run_segment")).toHaveLength(words ? 1 : 2);
    expect(textOfBytes(exportIfcOntoBase({ model, base: bytesOfText(text) }).bytes)).toBe(text);
  });
});
