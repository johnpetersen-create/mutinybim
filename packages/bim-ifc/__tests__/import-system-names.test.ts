/**
 * @jest-environment node
 *
 * What a file's name for a system comes in as, against main's rule before this one (`before`, a copy). It looked for
 * the words of a service's label anywhere in the letters and took the first that matched best. That still holds, but:
 *
 * a. "Vent", a label of one short word, and the catch-all's "Other" have to be a word of the name or its plural.
 *    "Ventilation" and "Event hall" held a "vent", and "Another" an "other".
 * b. The comma in "Fire protection, wet" is no part of a word.
 * c. Of two that match alike, one whose label says the other's and more wins: a hot water return over hot water.
 * d. USERDEFINED says nothing, and a service's own IFC object type beats a name. A system of the author's own kind came
 *    in as hydronic supply, the first service whose IFC type is also USERDEFINED.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { elementsOfKind, landImport, type RunSegment } from "@permitzip/bim-kernel";
import { activeServiceRegistry } from "../../bim-kernel/src/services/registry";
import { hostModel } from "./i9-fixtures";
import { all } from "./record-fixtures";
import { join, linkedReasons, material, plan, port, segment, start } from "./revit-mep-fixtures";

installFirstPartyAddOns();

type Domain = "pipe" | "duct";
interface Stated { readonly name: string; readonly objectType?: string; /** Null: an IfcSystem, which has none. */ readonly type?: string | null; /** Only in the piece's own Revit words, with no system object. */ readonly words?: boolean }

/** The kind each stated system comes in as, a run of its own for each; "linked" for one whose run stays on the linked model. */
function kindsOf(domain: Domain, stated: readonly Stated[]): readonly string[] {
  const t = start();
  const runs = stated.map(({ name, objectType, type = "NOTDEFINED", words }, i) => {
    const piece = segment(t, domain === "pipe" ? "IFCPIPESEGMENT" : "IFCDUCTSEGMENT", `Run ${i}`, [0, i * 1000, 3000], [3000, i * 1000, 3000], domain === "pipe" ? { r: 24.13 } : { w: 400, h: 300 });
    if (words) t.pset("Mechanical", [piece.id], { "System Name": `S ${i}`, "System Classification": name });
    else {
      const said = `${t.guid()},$,'${name}',$,${objectType ? `'${objectType}'` : "$"}`;
      const group = type === null ? t.add("IFCSYSTEM", said) : t.add("IFCDISTRIBUTIONSYSTEM", `${said},$,.${type}.`);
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
type Service = (typeof services)[number];

/** Main's rule before this one, as it was. */
function before(domain: Domain, { name, objectType, type = "NOTDEFINED", words: revit }: Stated): string {
  const predefinedType = revit ? null : type, kind = revit ? name : objectType;
  const words = `${revit ? "S" : name} ${kind ?? ""}`.toLowerCase();
  let best: { row: Service; score: number } | null = null;
  for (const row of services) {
    if (row.connector !== domain) continue;
    let score = 0;
    if (predefinedType && row.ifc.predefinedType === predefinedType) score += 2;
    if (kind && row.ifc.objectType && row.ifc.objectType.toLowerCase() === kind.toLowerCase()) score += 2;
    if (row.label.toLowerCase().split(/\s+/).every((w) => words.includes(w))) score += 3;
    if (score > 0 && (!best || score > best.score)) best = { row, score };
  }
  return best?.row.id ?? "linked";
}

/** Which of the four explains that a system read as `was` and reads as `now`; "none" when none does. */
function why({ name, objectType, type, words: revit }: Stated, was: string, now: string): string {
  const of = (id: string) => services.find((row) => row.id === id), said = `${name} ${objectType ?? ""}`.toLowerCase();
  const kind = (revit ? name : objectType)?.toLowerCase(), label = (id: string) => of(id)?.label.toLowerCase() ?? "";
  if (kind && of(now)?.ifc.objectType?.toLowerCase() === kind) return "d";
  if (label(now).includes(",") && label(now).replace(",", "").split(" ").every((w) => said.includes(w))) return "b";
  if (label(now).length > label(was).length && label(was).split(" ").every((w) => label(now).includes(w))) return "c";
  if (["vent", "other"].includes(was) && !new RegExp(`(?<!\\p{L})${was}s?(?!\\p{L})`, "u").test(said)) return "a";
  // Main counted the type as a match with every service that has none of its own.
  return type === "USERDEFINED" && of(was)?.ifc.predefinedType === "USERDEFINED" ? "d" : "none";
}

/** Every one that reads otherwise than on main: why, what it was and what it is. */
function differences(domain: Domain, stated: readonly Stated[]): readonly { readonly stated: Stated; readonly change: string }[] {
  const now = kindsOf(domain, stated);
  return stated.flatMap((each, i) => {
    const was = before(domain, each), is = now[i] ?? "linked";
    return was === is ? [] : [{ stated: each, change: `${why(each, was, is)}: ${was} => ${is}` }];
  });
}

const joined = (label: string) => label.replace(/[^\p{L}]+(\p{L})/gu, (_, first: string) => first.toUpperCase()).replace(/[^\p{L}]/gu, "");
const LABELS = services.map((row) => row.label);
const NO_TYPE = ["NOTDEFINED", "USERDEFINED", null] as const;
const TYPES = [...new Set([...services.map((row) => row.ifc.predefinedType), ...NO_TYPE])];
const OBJECT_TYPES = [...new Set(services.flatMap((row) => row.ifc.objectType ?? []))];
/** Every label with every IFC type; in other ways of writing it, and with every service's own object type, without one. */
const EVERY: readonly Stated[] = [
  ...LABELS.flatMap((name) => TYPES.map((type) => ({ name, type }))),
  ...LABELS.flatMap((label) => [label.toUpperCase(), `${label}s`, `${label} 1`, `${label}1`, label.replace(/[^\p{L} ]/gu, ""), joined(label), joined(label).toLowerCase(), `AHU${joined(label)}`, `AHU${joined(label)}`.toUpperCase(), `Site ${label}`, `${label} branch`]).flatMap((name) => NO_TYPE.map((type) => ({ name, type }))),
  ...LABELS.filter((label) => !label.includes(",")).map((name) => ({ name, words: true })),
  ...OBJECT_TYPES.flatMap((objectType) => ["S", "Vent 1", "Sanitary", "Grease waste vent"].flatMap((name) => [...NO_TYPE, "WASTEWATER"].map((type) => ({ name, objectType, type })))),
];

describe("against main's rule", () => {
  it("every other reading of a pipe is one of the four, and a duct has none", () => {
    expect([...new Set(differences("pipe", EVERY).map(({ change }) => change))].sort()).toEqual([
      "a: other => linked",
      "a: vent => linked",
      "a: vent => other",
      "b: hydronic_supply => fire_protection_dry",
      "b: hydronic_supply => fire_protection_wet",
      "b: linked => fire_protection_dry",
      "b: linked => fire_protection_wet",
      "b: other => fire_protection_dry",
      "b: other => fire_protection_wet",
      "c: civil.water => civil.fire_water",
      "c: condensate => mechanical.steam_condensate_return",
      "c: domestic_hot_water => domestic_hot_water_return",
      "c: sanitary => civil.sanitary",
      "c: storm => civil.storm",
      "c: storm => plumbing_gas.sump_discharge",
      "c: vent => plumbing_gas.regulator_vent",
      "d: grease_waste => civil.fire_water",
      "d: grease_waste => civil.gas_site",
      "d: grease_waste => civil.sanitary",
      "d: grease_waste => civil.water",
      "d: grease_waste => vent",
      "d: hydronic_supply => other",
      "d: other => civil.fire_water",
      "d: other => civil.gas_site",
      "d: other => civil.water",
      "d: sanitary => civil.fire_water",
      "d: sanitary => civil.gas_site",
      "d: sanitary => civil.sanitary",
      "d: sanitary => civil.water",
      "d: sanitary => grease_waste",
      "d: sanitary => hydronic_return",
      "d: sanitary => hydronic_supply",
      "d: sanitary => indirect_waste",
      "d: sanitary => mechanical.steam_condensate_return",
      "d: sanitary => mechanical.steam_supply",
      "d: sanitary => plumbing_gas.detergent",
      "d: sanitary => plumbing_gas.diesel_return",
      "d: sanitary => plumbing_gas.diesel_supply",
      "d: sanitary => plumbing_gas.regulator_vent",
      "d: sanitary => plumbing_gas.rinse_agent",
      "d: sanitary => process_water",
      "d: vent => civil.fire_water",
      "d: vent => civil.gas_site",
      "d: vent => civil.water",
    ]);
    expect(differences("duct", EVERY)).toEqual([]);
  });

  it("names a file has, on pipes", () => {
    const names = [
      "Grease Waste Vent", "Indirect Waste Vent", "Compressed Air Condensate Drain", "Steam Supply Condensate", "Site Wastewater", "Site Chilled Water", "Site Hot Water", "Site Domestic Hot Water", "Site storm", "Site sanitary sewer", "Site water",
      "VRFRefrigerant", "SDStorm", "SDSTORM", "Natural gases", "Sanitarybranch", "Stormleader", "Condensatepump", "Stormwater", "Stormdrain 2", "Greasewaste", "Domestic Coldwater", "DomesticHotWater", "Sanitary vent", "SAN_VENT", "Vents", "Vent1", "VentStack", "SANVent", "VTRVent", "VENTs",
      "Ventilation", "Venting", "Vented", "Event hall", "Prevent", "Ventstack", "Soilvent", "VENTSTACK", "Another", "Others", "Other 3", "Domestic Hot Water Recirculation", "Domestic Hot Water Return", "Steam condensate return 3", "Gas regulator vent", "Pumped stormwater", "Storm (site)", "Fire Water (site)", "Fire Protection Wet", "Fire Protection Dry",
    ];
    const typed: readonly Stated[] = [{ name: "Site Wastewater", type: "WASTEWATER" }, { name: "Site Chilled Water", type: "CHILLEDWATER" }, { name: "Fire Protection Dry", type: "FIREPROTECTION" }, { name: "S", objectType: "SITE_SANITARY", type: "USERDEFINED" }, { name: "Ventstack", type: "VENT" }, { name: "Domestic Hot Water Return", type: "DOMESTICHOTWATER" }];
    expect(differences("pipe", [...names.map((name) => ({ name, type: null })), ...typed]).map(({ stated, change }) => `${stated.name} ${change}`)).toEqual([
      "Ventilation a: vent => linked",
      "Venting a: vent => linked",
      "Vented a: vent => linked",
      "Event hall a: vent => linked",
      "Prevent a: vent => linked",
      "Ventstack a: vent => linked",
      "Soilvent a: vent => linked",
      "VENTSTACK a: vent => linked",
      "Another a: other => linked",
      "Domestic Hot Water Return c: domestic_hot_water => domestic_hot_water_return",
      "Steam condensate return 3 c: condensate => mechanical.steam_condensate_return",
      "Gas regulator vent c: vent => plumbing_gas.regulator_vent",
      "Pumped stormwater c: storm => plumbing_gas.sump_discharge",
      "Storm (site) c: storm => civil.storm",
      "Fire Water (site) c: civil.water => civil.fire_water",
      "Fire Protection Wet b: linked => fire_protection_wet",
      "Fire Protection Dry b: linked => fire_protection_dry",
      "Fire Protection Dry b: fire_protection_wet => fire_protection_dry",
      "Domestic Hot Water Return c: domestic_hot_water => domestic_hot_water_return",
    ]);
  });

  it("names a file has, on ducts", () => {
    const names = ["HVACSupplyAir", "AHUSupplyAir", "AHUSUPPLYAIR", "Returnairplenum", "Exhausted air", "Supply Air - AHU 2", "Outside air vent", "Ventilation", "Venting"];
    expect(differences("duct", names.flatMap((name) => NO_TYPE.map((type) => ({ name, type }))))).toEqual([]);
  });
});

it.each<[Domain]>([["pipe"], ["duct"]])("every service's own label reads as that %s service, also numbered, in capitals and in Revit's words", (domain) => {
  const cases = services.filter((row) => row.connector === domain).flatMap((row) => [
    ...[row.label, row.label.toUpperCase(), `${row.label}s`, `${row.label} 1`, `${row.label}1`, `Unit A ${row.label}`].flatMap((name) => NO_TYPE.map((type) => ({ kind: row.id, stated: { name, type } }))),
    ...(row.ifc.objectType ? NO_TYPE.map((type) => ({ kind: row.id, stated: { name: "S", objectType: row.ifc.objectType, type } })) : []),
    // In Revit's words a comma parts one system's name from the next.
    { kind: row.id, stated: { name: row.label.replace(",", ""), words: true } },
  ]);
  const kinds = kindsOf(domain, cases.map(({ stated }) => stated));
  expect(cases.flatMap(({ kind, stated }, i) => (kinds[i] === kind ? [] : [{ stated, kind, read: kinds[i] }]))).toEqual([]);
});

/** They can say air or a plumbing vent, and the rule hears only of the run that asks first, so in a system of pipes and ducts the file's order would decide. */
describe.each(["Venting", "Vented", "Ventilation"])("a system named %s says no kind", (name) => {
  it("on pipes and on ducts", () => {
    expect(kindsOf("pipe", [{ name }, { name, words: true }, { name, type: null }, { name, type: "VENTILATION" }])).toEqual(["other", "linked", "linked", "linked"]);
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
