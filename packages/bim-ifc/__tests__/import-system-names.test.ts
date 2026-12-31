/**
 * @jest-environment node
 *
 * What a file's name for a system comes in as, against main's rule before this one (`before`, a copy). It looked for
 * the words of a service's label anywhere in the letters and took the first that matched best. That still holds, but:
 *
 * a. "Vent", a pipe service's label of one short word, and the catch-all's "Other" have to be a word of the name or its
 *    plural. "Ventilation" and "Event hall" held a "vent", and "Another" an "other".
 * b. "Fire protection, wet" also matches a name without the comma that has all three words as its own.
 * c. Of two that match alike, one whose label says the other's and more wins: a hot water return over hot water.
 * d. USERDEFINED alone matches nothing, and a service's own IFC object type beats a name. A system of the author's own
 *    kind came in as hydronic supply, the first service whose IFC type is also USERDEFINED.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { elementsOfKind, landImport, type RunSegment } from "@permitzip/bim-kernel";
import { activeServiceRegistry } from "../../bim-kernel/src/services/registry";
import { hostModel } from "./i9-fixtures";
import { all } from "./record-fixtures";
import { join, linkedReasons, material, plan, port, segment, start } from "./revit-mep-fixtures";

installFirstPartyAddOns();

type Domain = "pipe" | "duct" | "electrical";
interface Stated { readonly name: string; readonly objectType?: string; /** Null: an IfcSystem, which has none. */ readonly type?: string | null; /** Only in the piece's own Revit words, with no system object. */ readonly words?: boolean }

/** The kind each stated system comes in as, a run of its own for each; "linked" for one whose run stays on the linked model. Electrical: what an outlet's cable port carries. */
function kindsOf(domain: Domain, stated: readonly Stated[]): readonly string[] {
  const t = start();
  const outlet = (y: number) => {
    const id = t.product("Level 1", "IFCOUTLET", `Outlet ${y}`, [0, 0, 0], t.body([t.extrude(t.rect(100, 100), 50, t.axis3([0, y, 1000]))]), "$");
    const at = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([0, y, 1050]));
    t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'In',$,$,#${at},$,.SINK.,.CABLE.,$`)},#${id}`);
    return { id };
  };
  const runs = stated.map(({ name, objectType, type = "NOTDEFINED", words }, i) => {
    const piece = domain === "electrical" ? outlet(i * 1000) : segment(t, domain === "pipe" ? "IFCPIPESEGMENT" : "IFCDUCTSEGMENT", `Run ${i}`, [0, i * 1000, 3000], [3000, i * 1000, 3000], domain === "pipe" ? { r: 24.13 } : { w: 400, h: 300 });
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
  const carried = new Map(records.flatMap((r) => (r.kind === "part_type" ? [[r.id, r.definition.connectors[0]?.systemKind] as const] : [])));
  for (const r of records) if (domain === "electrical" && r.kind === "part") at.set(Math.round(r.position.y / 1000), carried.get(r.typeId));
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
  // A port isn't given a routing profile's kind, and one that nothing says the kind of is of the catch-all kind.
  if (domain === "electrical") return best && !best.row.routeProfile ? best.row.id : "other";
  return best?.row.id ?? "linked";
}

/** Which of the four explains that a system read as `was` and reads as `now`; "none" when none does. */
function why({ name, objectType, type, words: revit }: Stated, was: string, now: string): string {
  const of = (id: string) => services.find((row) => row.id === id), label = (id: string) => of(id)?.label.toLowerCase() ?? "";
  const kind = (revit ? name : objectType)?.toLowerCase(), said = `${name} ${objectType ?? ""}`.replace(/(\p{Ll}|AHU)(\p{Lu}\p{Ll})/gu, "$1 $2").toLowerCase();
  const ownWord = (word: string) => new RegExp(`(?<!\\p{L})${word}s?(?!\\p{L})`, "u").test(said);
  if (kind && of(now)?.ifc.objectType?.toLowerCase() === kind) return "d";
  if (label(now).includes(",") && label(now).split(/[ ,]+/).every(ownWord)) return "b";
  if (of(was) && label(now).length > label(was).length && label(was).split(" ").every((w) => label(now).includes(w))) return "c";
  if (["vent", "other"].includes(was) && !ownWord(was)) return "a";
  // Main took a USERDEFINED system for the first service of that type, also when nothing else of it matches.
  return type === "USERDEFINED" && now === "other" && of(was)?.ifc.predefinedType === "USERDEFINED" && !label(was).split(" ").every((w) => said.includes(w)) ? "d" : "none";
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

/** Every name in `EVERY` that reads otherwise on a pipe. */
const PIPES = {
  named: {
    "a: other => linked": ["AHUOTHER"],
    "a: vent => linked": ["AHUVENT"],
    "a: vent => other": ["AHUVENT"],
    "b: hydronic_supply => fire_protection_dry": ["Fire protection dry", "FireProtectionDry", "AHUFireProtectionDry"],
    "b: hydronic_supply => fire_protection_wet": ["Fire protection wet", "FireProtectionWet", "AHUFireProtectionWet"],
    "b: linked => fire_protection_dry": ["Fire protection dry", "FireProtectionDry", "AHUFireProtectionDry"],
    "b: linked => fire_protection_wet": ["Fire protection wet", "FireProtectionWet", "AHUFireProtectionWet"],
    "b: other => fire_protection_dry": ["Fire protection dry", "FireProtectionDry", "AHUFireProtectionDry"],
    "b: other => fire_protection_wet": ["Fire protection wet", "FireProtectionWet", "AHUFireProtectionWet"],
    "c: civil.water => civil.fire_water": ["Fire water (site)", "FIRE WATER (SITE)", "Fire water (site)s", "Fire water (site) 1", "Fire water (site)1", "Site Fire water (site)", "Fire water (site) branch"],
    "c: condensate => mechanical.steam_condensate_return": ["Steam condensate return", "STEAM CONDENSATE RETURN", "Steam condensate returns", "Steam condensate return 1", "Steam condensate return1", "SteamCondensateReturn", "steamcondensatereturn", "AHUSteamCondensateReturn", "AHUSTEAMCONDENSATERETURN", "Site Steam condensate return", "Steam condensate return branch"],
    "c: domestic_hot_water => domestic_hot_water_return": ["Domestic hot water return", "DOMESTIC HOT WATER RETURN", "Domestic hot water returns", "Domestic hot water return 1", "Domestic hot water return1", "DomesticHotWaterReturn", "domestichotwaterreturn", "AHUDomesticHotWaterReturn", "AHUDOMESTICHOTWATERRETURN", "Site Domestic hot water return", "Domestic hot water return branch"],
    "c: sanitary => civil.sanitary": ["Sanitary sewer (site)", "SANITARY SEWER (SITE)", "Sanitary sewer (site)s", "Sanitary sewer (site) 1", "Sanitary sewer (site)1", "Site Sanitary sewer (site)", "Sanitary sewer (site) branch"],
    "c: storm => civil.storm": ["Storm (site)", "STORM (SITE)", "Storm (site)s", "Storm (site) 1", "Storm (site)1", "Site Storm (site)", "Storm (site) branch"],
    "c: storm => plumbing_gas.sump_discharge": ["Pumped stormwater", "PUMPED STORMWATER", "Pumped stormwaters", "Pumped stormwater 1", "Pumped stormwater1", "PumpedStormwater", "pumpedstormwater", "AHUPumpedStormwater", "AHUPUMPEDSTORMWATER", "Site Pumped stormwater", "Pumped stormwater branch"],
    "c: vent => plumbing_gas.regulator_vent": ["Gas regulator vent", "GAS REGULATOR VENT", "Gas regulator vents", "Gas regulator vent 1", "Gas regulator vent1", "GasRegulatorVent", "gasregulatorvent", "AHUGasRegulatorVent", "AHUGASREGULATORVENT", "Site Gas regulator vent", "Gas regulator vent branch"],
    "d: grease_waste => civil.fire_water": ["Grease waste vent / SITE_FIRE_WATER"],
    "d: grease_waste => civil.gas_site": ["Grease waste vent / SITE_GAS"],
    "d: grease_waste => civil.sanitary": ["Grease waste vent / SITE_SANITARY"],
    "d: grease_waste => civil.water": ["Grease waste vent / SITE_WATER"],
    "d: other => civil.fire_water": ["S / SITE_FIRE_WATER"],
    "d: other => civil.gas_site": ["S / SITE_GAS"],
    "d: other => civil.water": ["S / SITE_WATER"],
    "d: sanitary => civil.fire_water": ["S / SITE_FIRE_WATER", "Sanitary / SITE_FIRE_WATER"],
    "d: sanitary => civil.gas_site": ["S / SITE_GAS", "Sanitary / SITE_GAS"],
    "d: sanitary => civil.sanitary": ["S / SITE_SANITARY", "Vent 1 / SITE_SANITARY", "Sanitary / SITE_SANITARY", "Grease waste vent / SITE_SANITARY"],
    "d: sanitary => civil.water": ["S / SITE_WATER", "Sanitary / SITE_WATER"],
    "d: sanitary => grease_waste": ["Sanitary / GreaseWaste"],
    "d: sanitary => hydronic_return": ["Sanitary / HydronicReturn"],
    "d: sanitary => hydronic_supply": ["Sanitary / HydronicSupply"],
    "d: sanitary => indirect_waste": ["Sanitary / IndirectWaste"],
    "d: sanitary => mechanical.steam_condensate_return": ["Sanitary / SteamCondensateReturn"],
    "d: sanitary => mechanical.steam_supply": ["Sanitary / SteamSupply"],
    "d: sanitary => plumbing_gas.detergent": ["Sanitary / Detergent"],
    "d: sanitary => plumbing_gas.diesel_return": ["Sanitary / DieselReturn"],
    "d: sanitary => plumbing_gas.diesel_supply": ["Sanitary / DieselSupply"],
    "d: sanitary => plumbing_gas.regulator_vent": ["Sanitary / GasRegulatorVent"],
    "d: sanitary => plumbing_gas.rinse_agent": ["Sanitary / RinseAgent"],
    "d: sanitary => process_water": ["Sanitary / ProcessWater"],
    "d: vent => civil.fire_water": ["Vent 1 / SITE_FIRE_WATER", "Grease waste vent / SITE_FIRE_WATER"],
    "d: vent => civil.gas_site": ["Vent 1 / SITE_GAS", "Grease waste vent / SITE_GAS"],
    "d: vent => civil.water": ["Vent 1 / SITE_WATER", "Grease waste vent / SITE_WATER"],
  },
  alone: ["d: hydronic_supply => other"],
};

describe("against main's rule", () => {
  /** The names that read otherwise, under each change. Those with no word any service has, which only USERDEFINED put somewhere, are left out: `alone` counts on them. */
  const changes = (domain: Domain): { readonly named: Readonly<Record<string, readonly string[]>>; readonly alone: readonly string[] } => {
    const names = new Map<string, Set<string>>(), alone = new Set<string>();
    for (const { stated, change } of differences(domain, EVERY)) {
      if (/^d: .* => other$/.test(change) && ["linked", "other"].includes(before(domain, { ...stated, type: null }))) alone.add(change);
      else names.set(change, (names.get(change) ?? new Set()).add(stated.objectType ? `${stated.name} / ${stated.objectType}` : stated.name));
    }
    return { named: Object.fromEntries([...names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([change, of]) => [change, [...of]])), alone: [...alone] };
  };

  it("every other reading of a pipe is one of the four", () => {
    expect(changes("pipe")).toEqual(PIPES);
  });

  it("a duct has none, and what a cable port carries only that USERDEFINED alone says nothing", () => {
    expect(changes("duct")).toEqual({ named: {}, alone: [] });
    expect(changes("electrical")).toEqual({ named: {}, alone: ["d: civil.electric_site => other"] });
  });

  it("names a file has, on pipes", () => {
    const names = [
      "Grease Waste Vent", "Indirect Waste Vent", "Compressed Air Condensate Drain", "Steam Supply Condensate", "Site Wastewater", "Site Chilled Water", "Site Hot Water", "Site Domestic Hot Water", "Site storm", "Site sanitary sewer", "Site water",
      "VRFRefrigerant", "SDStorm", "SDSTORM", "Natural gases", "Sanitarybranch", "Stormleader", "Condensatepump", "Stormwater", "Stormdrain 2", "Greasewaste", "Domestic Coldwater", "DomesticHotWater", "Sanitary vent", "SAN_VENT", "Vents", "Vent1", "VentStack", "SANVent", "VTRVent", "VENTs",
      "Ventilation", "Venting", "Vented", "Event hall", "Prevent", "Ventstack", "Soilvent", "VENTSTACK", "Another", "Others", "Other 3", "Domestic Hot Water Recirculation", "Domestic Hot Water Return", "Steam condensate return 3", "Gas regulator vent", "Pumped stormwater", "Storm (site)", "Fire Water (site)", "Fire Protection Wet", "Fire Protection Dry",
      "Laundry Fire Protection", "Foundry Fire Protection", "Wetlands Fire Protection", "Fire Protection Drying", "Fireprotection wet", "Fire protection, wet", "Laundry Fire Protection, wet", "Domestic Hot Water Supply and Return",
    ];
    const typed: readonly Stated[] = [{ name: "Site Wastewater", type: "WASTEWATER" }, { name: "Site Chilled Water", type: "CHILLEDWATER" }, { name: "Fire Protection Dry", type: "FIREPROTECTION" }, { name: "S", objectType: "SITE_SANITARY", type: "USERDEFINED" }, { name: "Ventstack", type: "VENT" }, { name: "Laundry Fire Protection", type: "FIREPROTECTION" },
      ...["Sanitary Grease Waste", "Process Water Condensate", "Steam Supply Condensate", "Grease Waste Vent", "X-7"].map((name) => ({ name, type: "USERDEFINED" })), { name: "Domestic Hot Water Return", type: "DOMESTICHOTWATER" }];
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
      "Domestic Hot Water Supply and Return c: domestic_hot_water => domestic_hot_water_return",
      "Fire Protection Dry b: fire_protection_wet => fire_protection_dry",
      "X-7 d: hydronic_supply => other",
      "Domestic Hot Water Return c: domestic_hot_water => domestic_hot_water_return",
    ]);
  });

  it("names a file has, on cable ports", () => {
    const names = ["Datacom", "Voicedata", "Datacenter", "Data", "DATA-01", "Data Cable Tray 1", "Battery DC bus", "Power 1", "Fire alarm loop", "Electric (site)", "Another", "S-1"];
    expect(differences("electrical", names.flatMap((name) => (["NOTDEFINED", null, "DATA", "ELECTRICAL"] as const).map((type) => ({ name, type }))))).toEqual([]);
    expect(kindsOf("electrical", names.slice(0, 6).map((name) => ({ name })))).toEqual(names.slice(0, 6).map(() => "data"));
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
