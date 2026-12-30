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
import { elementsOfKind, landImport, type RunSegment } from "@permitzip/bim-kernel";
import { systemWords } from "../../bim-kernel/src/import/system-words";
import { activeServiceRegistry } from "../../bim-kernel/src/services/registry";
import { hostModel } from "./i9-fixtures";
import { all } from "./record-fixtures";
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
    // In Revit's words a comma parts one system's name from the next.
    ...(name.includes(",") ? [] : [{ kind: row.id, stated: { name, words: true } }]),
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

/**
 * On main "Venting" and "Vented" held a "vent", on pipes too. They can say either air or a plumbing vent, and the rule
 * hears only of the run that asks first, so in a system of pipes and ducts the file's order would decide.
 */
describe.each(["Venting", "Vented", "Ventilation"])("a system named %s says no kind", (name) => {
  it("on pipes and on ducts", () => {
    expect(kindsOf("pipe", [{ name }, { name, words: true }])).toEqual(["other", "linked"]);
    expect(kindsOf("duct", [{ name }, { name, words: true }])).toEqual(["linked", "linked"]);
  });

  it.each([true, false])("on pipes and ducts together, the pipe first: %s", (pipeFirst) => {
    const t = start();
    const pipe = () => segment(t, "IFCPIPESEGMENT", "Pipe", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 }).id, duct = () => segment(t, "IFCDUCTSEGMENT", "Duct", [0, 2000, 3000], [3000, 2000, 3000], { w: 400, h: 300 }).id;
    const pieces = pipeFirst ? [pipe(), duct()] : [duct(), pipe()];
    material(t, "PVC", [pieces[pipeFirst ? 0 : 1]!]);
    t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(${pieces.map((id) => `#${id}`).join(",")}),$,#${t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,'${name}',$,$,$,.NOTDEFINED.`)}`);
    expect(plan(t).records.flatMap((r) => (r.kind === "mep_system" ? [r.systemKind] : []))).not.toContain("vent");
  });

  it("is a vent where the file's IFC type says so", () => {
    expect(kindsOf("pipe", [{ name, type: "VENT" }])).toEqual(["vent"]);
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
  // No name holds a word this long, so it isn't taken apart.
  expect(systemWords("pipe".repeat(20))).toEqual(["pipe".repeat(20)]);
  for (const { label } of services) for (const way of waysToWrite(label)) expect([way, systemWords(label).filter((word) => !systemWords(way).includes(word))]).toEqual([way, []]);
});

it("a wet sprinkler system named only in Revit's words comes in joined: pipes, elbow and valve. Its head has no class here and stays linked", () => {
  const t = start();
  const a = segment(t, "IFCPIPESEGMENT", "Branch", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
  const b = segment(t, "IFCPIPESEGMENT", "Drop", [3000, 0, 3000], [3000, 0, 2000], { r: 24.13 });
  const make = (entity: string, name: string, at: readonly [number, number, number], h: number, type: string) => t.product("Level 1", entity, name, [0, 0, 0], t.body([t.extrude(t.circle(30), h, t.axis3([...at]))]), type);
  const elbow = make("IFCPIPEFITTING", "Elbow", [3000, 0, 2970], 60, ".BEND."), head = make("IFCFIRESUPPRESSIONTERMINAL", "Head", [3000, 0, 1950], 50, ".SPRINKLER.");
  const valve = t.product("Level 1", "IFCVALVE", "Valve", [0, 0, 0], t.body([t.extrude(t.rect(100, 60), 60, t.axis3([-50, 0, 2970]))]), "$");
  const outlet = port(t, valve, "Out", [0, 0, 3000], [1, 0, 0]);
  const size = t.add("IFCPROPERTYSINGLEVALUE", "'NominalDiameter',$,IFCPOSITIVELENGTHMEASURE(38.1),$");
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${outlet}),#${t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_DistributionPortTypePipe',$,(#${size})`)}`);
  join(t, a.ports[0]!, outlet);
  join(t, a.ports[1]!, port(t, elbow, "In", [3000, 0, 3000], [-1, 0, 0]));
  join(t, b.ports[0]!, port(t, elbow, "Out", [3000, 0, 3000], [0, 0, -1]));
  join(t, b.ports[1]!, port(t, head, "Inlet", [3000, 0, 2000], [0, 0, 1]));
  t.pset("Mechanical", [a.id, b.id, elbow, head, valve], { "System Name": "FP 1", "System Classification": "Fire Protection Wet" });
  material(t, "PVC", [a.id, b.id]);
  const p = plan(t);
  expect(linkedReasons(p)).toEqual(["no class in this model takes it"]);
  const { model, dropped } = all(() => landImport(hostModel(), p.records));
  expect(dropped).toEqual([]);
  expect(elementsOfKind(model.elements, "mep_system").map((s) => s.systemKind)).toEqual(["fire_protection_wet"]);
  expect(elementsOfKind(model.elements, "run_fitting").flatMap((f) => f.ports.map((q) => Boolean(q.link)))).toEqual([true, true]);
  // The valve's own connection point carries what its system does, so the pipe takes it.
  expect(elementsOfKind(model.elements, "part_type").flatMap((type) => type.definition.connectors.map((c) => c.systemKind))).toEqual(["fire_protection_wet"]);
  expect(elementsOfKind(model.elements, "part").map((part) => Object.keys(part.links ?? {}).length)).toEqual([1]);
});
