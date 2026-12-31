/**
 * @jest-environment node
 *
 * What a file's name for a system comes in as, against main's rule before this one (`before`, a copy). It looked for
 * the words of a service's label anywhere in the letters and took the first that matched best. That still holds, but:
 *
 * a. "Vent", a pipe service's label of one short word, and the catch-all's "Other" have to be a word of the name or its
 *    plural. "Ventilation" and "Event hall" held a "vent", and "Another" an "other". With IFC type VENT it
 *    still counts anywhere.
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

/** Every name in `EVERY` that reads otherwise on a pipe, and with which IFC types. */
const PIPES = {
  named: {
    "a: other => linked": ["AHUOTHER [none]"],
    "a: vent => linked": ["AHUVENT [none]"],
    "a: vent => other": ["AHUVENT [NOTDEFINED USERDEFINED]"],
    "b: hydronic_supply => fire_protection_dry": ["Fire protection dry [USERDEFINED]", "FireProtectionDry [USERDEFINED]", "AHUFireProtectionDry [USERDEFINED]"],
    "b: hydronic_supply => fire_protection_wet": ["Fire protection wet [USERDEFINED]", "FireProtectionWet [USERDEFINED]", "AHUFireProtectionWet [USERDEFINED]"],
    "b: linked => fire_protection_dry": ["Fire protection dry [none]", "FireProtectionDry [none]", "AHUFireProtectionDry [none]"],
    "b: linked => fire_protection_wet": ["Fire protection wet [none]", "FireProtectionWet [none]", "AHUFireProtectionWet [none]"],
    "b: other => fire_protection_dry": ["Fire protection dry [NOTDEFINED]", "FireProtectionDry [NOTDEFINED]", "AHUFireProtectionDry [NOTDEFINED]"],
    "b: other => fire_protection_wet": ["Fire protection wet [NOTDEFINED]", "FireProtectionWet [NOTDEFINED]", "AHUFireProtectionWet [NOTDEFINED]"],
    "c: civil.water => civil.fire_water": ["Fire water (site) [all]", "FIRE WATER (SITE) [NOTDEFINED USERDEFINED none]", "Fire water (site)s [NOTDEFINED USERDEFINED none]", "Fire water (site) 1 [NOTDEFINED USERDEFINED none]", "Fire water (site)1 [NOTDEFINED USERDEFINED none]", "Site Fire water (site) [NOTDEFINED USERDEFINED none]", "Fire water (site) branch [NOTDEFINED USERDEFINED none]"],
    "c: condensate => mechanical.steam_condensate_return": ["Steam condensate return [all -USERDEFINED -DRAINAGE]", "STEAM CONDENSATE RETURN [NOTDEFINED none]", "Steam condensate returns [NOTDEFINED none]", "Steam condensate return 1 [NOTDEFINED none]", "Steam condensate return1 [NOTDEFINED none]", "SteamCondensateReturn [NOTDEFINED none]", "steamcondensatereturn [NOTDEFINED none]", "AHUSteamCondensateReturn [NOTDEFINED none]", "AHUSTEAMCONDENSATERETURN [NOTDEFINED none]", "Site Steam condensate return [NOTDEFINED none]", "Steam condensate return branch [NOTDEFINED none]"],
    "c: domestic_hot_water => domestic_hot_water_return": ["Domestic hot water return [all]", "DOMESTIC HOT WATER RETURN [NOTDEFINED USERDEFINED none]", "Domestic hot water returns [NOTDEFINED USERDEFINED none]", "Domestic hot water return 1 [NOTDEFINED USERDEFINED none]", "Domestic hot water return1 [NOTDEFINED USERDEFINED none]", "DomesticHotWaterReturn [NOTDEFINED USERDEFINED none]", "domestichotwaterreturn [NOTDEFINED USERDEFINED none]", "AHUDomesticHotWaterReturn [NOTDEFINED USERDEFINED none]", "AHUDOMESTICHOTWATERRETURN [NOTDEFINED USERDEFINED none]", "Site Domestic hot water return [NOTDEFINED USERDEFINED none]", "Domestic hot water return branch [NOTDEFINED USERDEFINED none]"],
    "c: refrigerant => mechanical.refrigerant_discharge": ["Refrigerant discharge [all -USERDEFINED -REFRIGERATION]", "REFRIGERANT DISCHARGE [NOTDEFINED none]", "Refrigerant discharges [NOTDEFINED none]", "Refrigerant discharge 1 [NOTDEFINED none]", "Refrigerant discharge1 [NOTDEFINED none]", "RefrigerantDischarge [NOTDEFINED none]", "refrigerantdischarge [NOTDEFINED none]", "AHURefrigerantDischarge [NOTDEFINED none]", "AHUREFRIGERANTDISCHARGE [NOTDEFINED none]", "Site Refrigerant discharge [NOTDEFINED none]", "Refrigerant discharge branch [NOTDEFINED none]"],
    "c: refrigerant => mechanical.refrigerant_liquid": ["Refrigerant liquid [all -USERDEFINED -REFRIGERATION]", "REFRIGERANT LIQUID [NOTDEFINED none]", "Refrigerant liquids [NOTDEFINED none]", "Refrigerant liquid 1 [NOTDEFINED none]", "Refrigerant liquid1 [NOTDEFINED none]", "RefrigerantLiquid [NOTDEFINED none]", "refrigerantliquid [NOTDEFINED none]", "AHURefrigerantLiquid [NOTDEFINED none]", "AHUREFRIGERANTLIQUID [NOTDEFINED none]", "Site Refrigerant liquid [NOTDEFINED none]", "Refrigerant liquid branch [NOTDEFINED none]"],
    "c: refrigerant => mechanical.refrigerant_suction": ["Refrigerant suction [all -USERDEFINED -REFRIGERATION]", "REFRIGERANT SUCTION [NOTDEFINED none]", "Refrigerant suctions [NOTDEFINED none]", "Refrigerant suction 1 [NOTDEFINED none]", "Refrigerant suction1 [NOTDEFINED none]", "RefrigerantSuction [NOTDEFINED none]", "refrigerantsuction [NOTDEFINED none]", "AHURefrigerantSuction [NOTDEFINED none]", "AHUREFRIGERANTSUCTION [NOTDEFINED none]", "Site Refrigerant suction [NOTDEFINED none]", "Refrigerant suction branch [NOTDEFINED none]"],
    "c: sanitary => civil.sanitary": ["Sanitary sewer (site) [all -WASTEWATER -USERDEFINED]", "SANITARY SEWER (SITE) [NOTDEFINED none]", "Sanitary sewer (site)s [NOTDEFINED none]", "Sanitary sewer (site) 1 [NOTDEFINED none]", "Sanitary sewer (site)1 [NOTDEFINED none]", "Site Sanitary sewer (site) [NOTDEFINED none]", "Sanitary sewer (site) branch [NOTDEFINED none]"],
    "c: storm => civil.storm": ["Storm (site) [all]", "STORM (SITE) [NOTDEFINED USERDEFINED none]", "Storm (site)s [NOTDEFINED USERDEFINED none]", "Storm (site) 1 [NOTDEFINED USERDEFINED none]", "Storm (site)1 [NOTDEFINED USERDEFINED none]", "Site Storm (site) [NOTDEFINED USERDEFINED none]", "Storm (site) branch [NOTDEFINED USERDEFINED none]"],
    "c: storm => plumbing_gas.sump_discharge": ["Pumped stormwater [all]", "PUMPED STORMWATER [NOTDEFINED USERDEFINED none]", "Pumped stormwaters [NOTDEFINED USERDEFINED none]", "Pumped stormwater 1 [NOTDEFINED USERDEFINED none]", "Pumped stormwater1 [NOTDEFINED USERDEFINED none]", "PumpedStormwater [NOTDEFINED USERDEFINED none]", "pumpedstormwater [NOTDEFINED USERDEFINED none]", "AHUPumpedStormwater [NOTDEFINED USERDEFINED none]", "AHUPUMPEDSTORMWATER [NOTDEFINED USERDEFINED none]", "Site Pumped stormwater [NOTDEFINED USERDEFINED none]", "Pumped stormwater branch [NOTDEFINED USERDEFINED none]"],
    "c: vent => plumbing_gas.regulator_vent": ["Gas regulator vent [all -VENT -USERDEFINED]", "GAS REGULATOR VENT [NOTDEFINED none]", "Gas regulator vents [NOTDEFINED none]", "Gas regulator vent 1 [NOTDEFINED none]", "Gas regulator vent1 [NOTDEFINED none]", "GasRegulatorVent [NOTDEFINED none]", "gasregulatorvent [NOTDEFINED none]", "AHUGasRegulatorVent [NOTDEFINED none]", "AHUGASREGULATORVENT [NOTDEFINED none]", "Site Gas regulator vent [NOTDEFINED none]", "Gas regulator vent branch [NOTDEFINED none]"],
    "d: grease_waste => civil.fire_water": ["Grease waste vent / SITE_FIRE_WATER [USERDEFINED]"],
    "d: grease_waste => civil.gas_site": ["Grease waste vent / SITE_GAS [USERDEFINED]"],
    "d: grease_waste => civil.sanitary": ["Grease waste vent / SITE_SANITARY [USERDEFINED]"],
    "d: grease_waste => civil.water": ["Grease waste vent / SITE_WATER [USERDEFINED]"],
    "d: other => civil.fire_water": ["S / SITE_FIRE_WATER [NOTDEFINED]"],
    "d: other => civil.gas_site": ["S / SITE_GAS [NOTDEFINED]"],
    "d: other => civil.water": ["S / SITE_WATER [NOTDEFINED]"],
    "d: sanitary => civil.fire_water": ["S / SITE_FIRE_WATER [WASTEWATER]", "Sanitary / SITE_FIRE_WATER [NOTDEFINED none]"],
    "d: sanitary => civil.gas_site": ["S / SITE_GAS [WASTEWATER]", "Sanitary / SITE_GAS [NOTDEFINED none]"],
    "d: sanitary => civil.sanitary": ["S / SITE_SANITARY [NOTDEFINED none]", "Vent 1 / SITE_SANITARY [NOTDEFINED none]", "Sanitary / SITE_SANITARY [NOTDEFINED none]", "Grease waste vent / SITE_SANITARY [NOTDEFINED none]"],
    "d: sanitary => civil.water": ["S / SITE_WATER [WASTEWATER]", "Sanitary / SITE_WATER [NOTDEFINED none]"],
    "d: sanitary => grease_waste": ["Sanitary / GreaseWaste [WASTEWATER]"],
    "d: sanitary => hydronic_return": ["Sanitary / HydronicReturn [WASTEWATER]"],
    "d: sanitary => hydronic_supply": ["Sanitary / HydronicSupply [WASTEWATER]"],
    "d: sanitary => indirect_waste": ["Sanitary / IndirectWaste [WASTEWATER]"],
    "d: sanitary => mechanical.refrigerant_discharge": ["Sanitary / RefrigerantDischarge [WASTEWATER]"],
    "d: sanitary => mechanical.refrigerant_liquid": ["Sanitary / RefrigerantLiquid [WASTEWATER]"],
    "d: sanitary => mechanical.refrigerant_suction": ["Sanitary / RefrigerantSuction [WASTEWATER]"],
    "d: sanitary => mechanical.steam_condensate_return": ["Sanitary / SteamCondensateReturn [WASTEWATER]"],
    "d: sanitary => mechanical.steam_supply": ["Sanitary / SteamSupply [WASTEWATER]"],
    "d: sanitary => plumbing_gas.detergent": ["Sanitary / Detergent [WASTEWATER]"],
    "d: sanitary => plumbing_gas.diesel_return": ["Sanitary / DieselReturn [WASTEWATER]"],
    "d: sanitary => plumbing_gas.diesel_supply": ["Sanitary / DieselSupply [WASTEWATER]"],
    "d: sanitary => plumbing_gas.regulator_vent": ["Sanitary / GasRegulatorVent [WASTEWATER]"],
    "d: sanitary => plumbing_gas.rinse_agent": ["Sanitary / RinseAgent [WASTEWATER]"],
    "d: sanitary => process_water": ["Sanitary / ProcessWater [WASTEWATER]"],
    "d: vent => civil.fire_water": ["Vent 1 / SITE_FIRE_WATER [NOTDEFINED none WASTEWATER]", "Grease waste vent / SITE_FIRE_WATER [NOTDEFINED none WASTEWATER]"],
    "d: vent => civil.gas_site": ["Vent 1 / SITE_GAS [NOTDEFINED none WASTEWATER]", "Grease waste vent / SITE_GAS [NOTDEFINED none WASTEWATER]"],
    "d: vent => civil.water": ["Vent 1 / SITE_WATER [NOTDEFINED none WASTEWATER]", "Grease waste vent / SITE_WATER [NOTDEFINED none WASTEWATER]"],
  },
  alone: ["d: hydronic_supply => other"],
};

describe("against main's rule", () => {
  /**
   * The names that read otherwise, under each change, with the IFC types they do so with ("none": an IfcSystem; "all -VENT": every one but VENT). Those
   * with no word any service has, which only USERDEFINED put somewhere, are left out: `alone` has their change.
   */
  const changes = (domain: Domain): { readonly named: Readonly<Record<string, readonly string[]>>; readonly alone: readonly string[] } => {
    const names = new Map<string, Map<string, string[]>>(), alone = new Set<string>();
    for (const { stated, change } of differences(domain, EVERY)) {
      if (/^d: .* => other$/.test(change) && ["linked", "other"].includes(before(domain, { ...stated, type: null }))) {
        alone.add(change);
        continue;
      }
      const under = names.get(change) ?? new Map<string, string[]>(), name = stated.objectType ? `${stated.name} / ${stated.objectType}` : stated.name;
      under.set(name, [...(under.get(name) ?? []), stated.words ? "Revit" : stated.type ?? "none"]);
      names.set(change, under);
    }
    const listed = (of: ReadonlyMap<string, readonly string[]>) => [...of].map(([name, types]) => {
      const without = TYPES.map((type) => type ?? "none").filter((type) => !types.includes(type));
      return `${name} [${without.length > types.length ? types.join(" ") : ["all", ...without].join(" -")}]`;
    });
    return { named: Object.fromEntries([...names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([change, of]) => [change, listed(of)])), alone: [...alone] };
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
    const typed: readonly Stated[] = [{ name: "Site Wastewater", type: "WASTEWATER" }, { name: "Site Chilled Water", type: "CHILLEDWATER" }, { name: "Fire Protection Dry", type: "FIREPROTECTION" }, { name: "S", objectType: "SITE_SANITARY", type: "USERDEFINED" }, { name: "Ventstack", type: "VENT" }, { name: "Storm Drain", type: "VENT" }, { name: "Another vented", type: "VENT" }, { name: "Laundry Fire Protection", type: "FIREPROTECTION" },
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

  it("a name that holds a vent anywhere still says so with IFC type VENT, whatever else it says", () => {
    const names = ["Sanitary Venting", "Sanitaryvent", "Stormvent", "Grease Waste Venting", "Condensate Venting", ...LABELS.flatMap((label) => [`${label} venting`, `${label}vent`])].map((name) => ({ name, type: "VENT" }));
    expect(differences("pipe", names)).toEqual([]);
    expect(kindsOf("pipe", names.slice(0, 5))).toEqual(["vent", "vent", "vent", "vent", "vent"]);
    // Without the type the other service is all that is left of the name.
    expect(kindsOf("pipe", [{ name: "Stormvent" }, { name: "Stormvent", type: null }])).toEqual(["storm", "storm"]);
  });

  it("names a file has, on cable ports", () => {
    const names = ["Datacom", "Voicedata", "Datacenter", "Data", "DATA-01", "Data Cable Tray 1", "Battery DC bus", "Power 1", "Fire alarm loop", "Electric (site)", "Another", "S-1"];
    expect(differences("electrical", names.flatMap((name) => (["NOTDEFINED", null, "DATA", "ELECTRICAL"] as const).map((type) => ({ name, type }))))).toEqual([]);
    expect(kindsOf("electrical", names.slice(0, 6).map((name) => ({ name })))).toEqual(names.slice(0, 6).map(() => "data"));
  });

  it("an object type that also has the words of its service's label beats a name and an IFC type together, and one that hasn't doesn't", () => {
    expect(kindsOf("pipe", ["HydronicSupply", "SITE_WATER"].map((objectType) => ({ name: "Sanitary", objectType, type: "WASTEWATER" })))).toEqual(["hydronic_supply", "sanitary"]);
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
