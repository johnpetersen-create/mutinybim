import { builtinPartType, type ParamValue } from "@permitzip/bim-kernel";

/**
 * What a part is in IFC 4.3, when its class is a part category's built-in
 * one (#258 item 6). That class names one entity for the whole category
 * (`IfcValve` for every pipe accessory, `IfcSanitaryTerminal` for every
 * plumbing fixture), so a meter, a pump or a water heater came out as one of
 * those. Here the part's type says what it is, from values it already holds:
 *
 * - `heater_kind`: a water heater (the AEC library's water heater class reads
 *   the same value and names the same `IfcBoiler` `WATER`);
 * - `drainage_role`: a building-sewer part the drainage checks read;
 * - `default_connection_type`: its starter connection type's designator
 * - `reference_type`: the original library type behind a product variant
 * - `accessory_role`: run supports, roof overflow fittings, condensate pumps and sprinkler heads;
 * - the explicit valve family for valves with no calculated service load.
 *
 * A row applies only under the entity its category's class is homed on, so
 * a pack or firm class with an entity of its own is never changed, and the
 * reader brings each entity written here back to that home (`partHomes`),
 * so the part lands with the class it had. A part none of these values
 * places is written as its category's entity, `USERDEFINED`, named by its
 * family.
 *
 * Choices IFC 4.3 ADD2 leaves open, marked "(?)" below: there is no water
 * heater, backflow preventer, cooking appliance, cleanout or vent terminal
 * type, so the closest documented entity and member is used.
 */

export interface PartEntity {
  /** The schema's spelling. */
  readonly entity: string;
  /** A member of the entity's PredefinedType enumeration. */
  readonly predefinedType: string;
}

const row = (entity: string, predefinedType = "USERDEFINED"): PartEntity => ({ entity, predefinedType });

/** Water heaters: a vessel in which water is heated (?), whatever heats it. */
const WATER_HEATER = row("IfcBoiler", "WATER");

/** Plumbing fixtures, by starter connection type. */
const FIXTURES: ReadonlyMap<string, PartEntity> = new Map(
  Object.entries({
    "WC-FT": row("IfcSanitaryTerminal", "TOILETPAN"),
    "WC-FT-PRIV": row("IfcSanitaryTerminal", "TOILETPAN"),
    "WC-3999-PRIV": row("IfcSanitaryTerminal", "TOILETPAN"),
    "WC-FV": row("IfcSanitaryTerminal", "TOILETPAN"),
    "WC-4350": row("IfcSanitaryTerminal", "TOILETPAN"),
    "LAV-38": row("IfcSanitaryTerminal", "WASHHANDBASIN"),
    UR: row("IfcSanitaryTerminal", "URINAL"),
    LAV: row("IfcSanitaryTerminal", "WASHHANDBASIN"),
    HS: row("IfcSanitaryTerminal", "WASHHANDBASIN"),
    SK1: row("IfcSanitaryTerminal", "SINK"),
    SK2: row("IfcSanitaryTerminal", "SINK"),
    SK3: row("IfcSanitaryTerminal", "SINK"),
    MS: row("IfcSanitaryTerminal", "SINK"),
    DF: row("IfcSanitaryTerminal", "SANITARYFOUNTAIN"),
    // A hose bibb is a faucet (`IfcValve` `FAUCET`), but a valve comes back as a pipe accessory: kept a fixture (?).
    HB: row("IfcSanitaryTerminal"),
    // A floor drain has its trap below it; a floor sink and a trench drain discharge to a separate one (?).
    SHW: row("IfcSanitaryTerminal", "SHOWER"),
    FD: row("IfcWasteTerminal", "FLOORTRAP"),
    FS: row("IfcWasteTerminal", "FLOORWASTE"),
    TD: row("IfcWasteTerminal", "FLOORWASTE"),
    DW: row("IfcElectricAppliance", "DISHWASHER"),
    IM: row("IfcElectricAppliance"),
    "WH-T": WATER_HEATER,
    "WH-E": WATER_HEATER,
    "WH-GT": WATER_HEATER,
    "WH-ET": WATER_HEATER,
    // Gas cooking appliances: IFC has no gas appliance; a burner converts fuel to heat (?).
    "G-RANGE": row("IfcBurner"),
    "G-FRYER": row("IfcBurner"),
    "G-GRILL": row("IfcBurner"),
  }),
);

/** Pipe accessories, by starter connection type. */
const ACCESSORIES: ReadonlyMap<string, PartEntity> = new Map(
  Object.entries({
    MTR: row("IfcFlowMeter", "WATERMETER"),
    GM: row("IfcFlowMeter", "GASMETER"),
    RP: row("IfcPump", "CIRCULATOR"),
    BP: row("IfcPump"),
    SP: row("IfcPump", "SUMPPUMP"),
    ET: row("IfcTank", "EXPANSION"),
    BT: row("IfcTank", "STORAGE"),
    GI: row("IfcInterceptor", "GREASE"),
    RD: row("IfcWasteTerminal", "ROOFDRAIN"),
    ORD: row("IfcWasteTerminal", "ROOFDRAIN"),
    // The open end of a vent stack above the roof (?).
    VTR: row("IfcStackTerminal"),
    // A softener treats water by ion exchange; the closest filter type (?).
    WS: row("IfcFilter", "WATERFILTER"),
    CN: row("IfcFilter"),
    // Backflow preventers: two checks in series; an RPZ adds a relief port between them (?).
    RPZ: row("IfcValve", "DOUBLECHECK"),
    DCVA: row("IfcValve", "DOUBLECHECK"),
    PVB: row("IfcValve", "ANTIVACUUM"),
    PRV: row("IfcValve", "PRESSUREREDUCING"),
    GR: row("IfcValve", "PRESSUREREDUCING"),
    TMV: row("IfcValve", "MIXING"),
  }),
);

/** Pipe accessories, by drainage role. */
const DRAINAGE: ReadonlyMap<string, PartEntity> = new Map(
  Object.entries({
    sewage_pump: row("IfcPump", "SUBMERSIBLEPUMP"),
    backwater_valve: row("IfcValve", "CHECK"),
    drain_outfall: row("IfcWasteTerminal", "USERDEFINED"),
  }),
);

interface HomeSpec {
  readonly entity: string;
  readonly byConnectionType: ReadonlyMap<string, PartEntity>;
  readonly byDrainageRole: ReadonlyMap<string, PartEntity>;
  readonly heater: PartEntity | null;
}

// Stable type parameters travel with a translated or renamed family, including on IFC import.
const ACCESSORY_ROLES: ReadonlyMap<string, PartEntity> = new Map([
  ["pipe_hanger", row("IfcDiscreteAccessory")],
  ["condensate_pump", row("IfcPump", "SUMPPUMP")],
  ["roof_scupper", row("IfcWasteTerminal", "ROOFDRAIN")],
  ["downspout_nozzle", row("IfcWasteTerminal")],
  ["sprinkler_head", row("IfcFireSuppressionTerminal", "SPRINKLER")],
]);

// Some valves have no connection load designator. These exact family names
// also identify their previously saved variants without changing pinned types.
const VALVE_FAMILIES: ReadonlyMap<string, PartEntity> = new Map([
  ["Air admittance valve", row("IfcValve", "ANTIVACUUM")],
  ["Utility gas service pressure reducer", row("IfcValve", "PRESSUREREDUCING")],
]);

const NO_ROWS: ReadonlyMap<string, PartEntity> = new Map();

/** The category homes this reads under (upper case), with what places a part there. */
const HOMES: ReadonlyMap<string, HomeSpec> = new Map([
  ["IFCSANITARYTERMINAL", { entity: "IfcSanitaryTerminal", byConnectionType: FIXTURES, byDrainageRole: NO_ROWS, heater: WATER_HEATER }],
  ["IFCVALVE", { entity: "IfcValve", byConnectionType: ACCESSORIES, byDrainageRole: DRAINAGE, heater: null }],
]);

const text = (v: ParamValue | undefined): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/**
 * The entity and PredefinedType a part of a category's built-in class is
 * written as; null when its class's entity isn't one this reads under.
 */
export function partEntity(home: string, typeValues: Readonly<Record<string, ParamValue>>, familyName: string): PartEntity | null {
  const at = HOMES.get(home.toUpperCase());
  if (!at) return null;
  if (at.heater && text(typeValues.heater_kind)) return at.heater;
  const accessory = at.entity === "IfcValve" && ACCESSORY_ROLES.get(text(typeValues.accessory_role) ?? "");
  if (accessory) return accessory;
  const role = text(typeValues.drainage_role);
  const byRole = role ? at.byDrainageRole.get(role) : undefined;
  if (byRole) return byRole;
  const designator = text(typeValues.default_connection_type);
  const direct = designator ? at.byConnectionType.get(designator) : undefined;
  if (direct) return direct;
  // A product can carry a more specific load type, or no demand at all
  // (e.g. a pump). Inherit only the original type's classification within
  // this same category. Never change the actual equipment connection load.
  const reference = text(typeValues.reference_type);
  const base = reference ? builtinPartType(reference)?.definition : undefined;
  const starter = text(base?.typeValues.default_connection_type);
  const category = at.entity === "IfcValve" ? "pipe_accessory" : "plumbing_fixture";
  if (base?.category === category && starter) {
    const inherited = at.byConnectionType.get(starter);
    if (inherited) return inherited;
  }
  const valve = at.entity === "IfcValve" ? VALVE_FAMILIES.get(familyName) : undefined;
  return valve ?? row(at.entity);
}

const homesOf = new Map<string, Array<{ readonly home: string; readonly predefinedType: string }>>();
for (const at of HOMES.values()) {
  for (const r of [...at.byConnectionType.values(), ...at.byDrainageRole.values(), ...(at.heater ? [at.heater] : [])]) {
    if (r.entity === at.entity) continue;
    const key = r.entity.toUpperCase();
    const list = homesOf.get(key) ?? [];
    if (!list.some((x) => x.home === at.entity && x.predefinedType === r.predefinedType)) list.push({ home: at.entity, predefinedType: r.predefinedType });
    homesOf.set(key, list);
  }
}

/**
 * The category entities a product of this entity was written from, nearest
 * first: the one whose rows write this PredefinedType, then any other that
 * writes the entity. Empty for an entity written from none.
 */
export function partHomes(entity: string, predefinedType: string | null, accessoryRole?: string | null): readonly string[] {
  // A role must agree with the written entity and subtype. Leave an unrelated
  // discrete accessory (such as a structural bracket) to its own mapping.
  const accessory = accessoryRole ? ACCESSORY_ROLES.get(accessoryRole) : undefined;
  if (accessory?.entity.toUpperCase() === entity.toUpperCase() && accessory.predefinedType === predefinedType?.toUpperCase()) return ["IfcValve"];
  const list = homesOf.get(entity.toUpperCase()) ?? [];
  const pt = predefinedType?.toUpperCase() ?? null;
  const exact = list.filter((x) => x.predefinedType === pt).map((x) => x.home);
  return [...new Set([...exact, ...list.map((x) => x.home)])];
}
