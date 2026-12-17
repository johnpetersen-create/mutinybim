import { SERVICES_REGISTRY_FEATURE, ROUTING_PROFILE_FEATURE, type FittingFamilyRow, type ServiceLineCodeDef, type ServiceRow } from "@permitzip/bim-kernel";

/**
 * The Electrical add-on's service rows (`SERVICE_POINT`, round 14 K14): power
 * and lighting circuits, data and fire alarm cabling. Ids are the stored
 * system-kind and load-service strings and never change; each row is round
 * 13's kernel row byte for byte (`k14-stand-ins-gone`, frozen bytes).
 */

const dist = (predefinedType: string) => ({ system: "IfcDistributionSystem" as const, predefinedType });

/** Signal-only ports have no branch-circuit load or mains adapter. */
export const CONTROL_SERVICE: ServiceRow = {
  id: "electrical.controls", label: "Control signal", discipline: "electrical", medium: "signal",
  regime: "signal", connector: "electrical", quantities: [], asSystem: true, asLoad: false,
  ifc: dist("SIGNAL"), graphics: { colour: "#8060b8", pattern: "solid" }, feature: SERVICES_REGISTRY_FEATURE, flowUnit: "",
};

/** A battery string is an isolated DC link. Its rating does not represent
 * a panel load and must never be treated as 480 V line-to-line AC. */
export const BATTERY_DC_SERVICE: ServiceRow = {
  id: "electrical.battery_dc", label: "Battery DC bus", discipline: "electrical", medium: "electric",
  regime: "electric", connector: "electrical", quantities: [], asSystem: true, asLoad: false,
  // A switchboard tie or feeder named "bus" alone is still AC power.
  ifc: { ...dist("ELECTRICAL"), portKeywords: ["battery", "dc"] }, graphics: { colour: "#8060b8", pattern: "solid" }, feature: SERVICES_REGISTRY_FEATURE, flowUnit: "",
};

export const ELECTRICAL_SERVICE_ROWS: readonly ServiceRow[] = [
  { id: "power", label: "Power", discipline: "electrical", medium: "electric", regime: "electric", connector: "electrical", adapter: "electrical", quantities: ["load.va"], asSystem: true, asLoad: true, ifc: dist("ELECTRICAL"), graphics: { colour: "#d9a21b", pattern: "solid" }, flowUnit: "VA", solver: "nec_demand" },
  { id: "lighting", label: "Lighting", discipline: "electrical", medium: "electric", regime: "electric", connector: "electrical", adapter: "electrical", quantities: ["load.va"], asSystem: true, asLoad: false, ifc: dist("LIGHTING"), graphics: { colour: "#e0b23a", pattern: "solid" }, flowUnit: "VA", solver: "nec_demand" },
  { id: "data", label: "Data", discipline: "electrical", medium: "data", regime: "signal", connector: "electrical", quantities: [], asSystem: true, asLoad: false, ifc: dist("DATA"), graphics: { colour: "#607d8b", pattern: "solid" }, flowUnit: "" },
  { id: "fire_alarm", label: "Fire alarm", discipline: "electrical", medium: "signal", regime: "signal", connector: "electrical", quantities: [], asSystem: true, asLoad: false, ifc: dist("SIGNAL"), graphics: { colour: "#d8463b", pattern: "solid" }, flowUnit: "" },
];

/** Separate modelled paths. These do not redefine load or circuit service rows. */
export const ELECTRICAL_PROFILE_SERVICE_ROWS: readonly ServiceRow[] = [
  { id: "electrical.data_tray", label: "Data cable tray", discipline: "electrical", medium: "data", regime: "signal", connector: "electrical",
    quantities: [], asSystem: true, asLoad: false, feature: ROUTING_PROFILE_FEATURE, routeProfile: "open",
    ifc: { ...dist("DATA"), routeProfile: {
      segment: { entity: "IfcCableCarrierSegment", predefinedType: "CABLETRAYSEGMENT" },
      elbow: { entity: "IfcCableCarrierFitting", predefinedType: "BEND" },
    } }, graphics: { colour: "#467083", pattern: "solid" },
  },
  { id: "electrical.busway_path", label: "Busway coordination envelope", discipline: "electrical", medium: "electric", regime: "electric",
    connector: "electrical", quantities: [], asSystem: true, asLoad: false, feature: ROUTING_PROFILE_FEATURE, routeProfile: "enclosed",
    ifc: { ...dist("ELECTRICAL"), routeProfile: {
      segment: { entity: "IfcCableSegment", predefinedType: "BUSBARSEGMENT" },
      elbow: { entity: "IfcCableFitting", predefinedType: "USERDEFINED", objectType: "Busway bend coordination envelope" },
    } }, graphics: { colour: "#ae8021", pattern: "solid" },
  },
];

export const ELECTRICAL_PROFILE_FITTINGS: readonly FittingFamilyRow[] = [
  { scope: "electrical.data_tray", id: "profile.data_tray.bend", name: "Cable tray bend" },
  { scope: "electrical.busway_path", id: "profile.busway.bend", name: "Busway bend envelope" },
].map(({ scope, id, name }) => ({
  family: { id, name, smacnaType: "", domain: "profile", fittingTypes: ["elbow"], shapes: ["rect"], angles: "90",
    params: [], geometry: "mitred_elbow", loss: "not_calculated", description: "Schematic level 90° turn. No product takeoff or installed rating is assumed." },
  defaults: [{ scope, slot: "elbow_rect", choice: { family: id } }],
  mismatch: (_family, fitting) => fitting.systemKind !== scope ? `${name} belongs to another route profile` : null,
}));

/** Default repeating inline schematic codes for electrical pathway services. */
export const ELECTRICAL_SERVICE_LINE_CODES: readonly ServiceLineCodeDef[] = [
  { id: "electrical.fire_alarm", serviceId: "fire_alarm", lineCode: "FA" },
];
