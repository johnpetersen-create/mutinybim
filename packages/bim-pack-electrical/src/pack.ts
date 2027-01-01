import { EQUIPMENT_RATING_PARAMETERS } from "./calc/equipment-ratings";
/**
 * The Electrical add-on (namespace `electrical`, first-party, round 6): every
 * row the kernel's generic hubs, the calc registry and the agent host read
 * for this trade, contributed through the add-on contract. Ids stay bare
 * (`keepsBareIds`); stored names are frozen.
 *
 * The contract comes from `@permitzip/bim-kernel/packs` (the same objects
 * `@permitzip/bim-pack` re-exports), not `@permitzip/bim-pack` itself:
 * `bim-pack` reads lint, and the lint rules read this package, so a runtime
 * import of `bim-pack` here would load this file half-initialised.
 */
import { ELECTRICAL_COMPONENTS, ELECTRICAL_PLAN_SYMBOLS } from "./annotation/electrical-symbols";
import { ELECTRICAL_EFFECTS } from "./connections/effects";
import { EFFECT_SOURCE_POINT, LAMP_SOURCE_POINT, TAG_STYLE_PRESET_POINT, BLOCK_DEPENDENCY_POINT, BLOCK_HOP_POINT, SERVICE_HOP, type BlockDependencyDef, type BlockHopDef, catalogElementId, linkAdapterId, linkServing, loadAnchorOf, loadIndexOf, FORM_SCHEDULE_POINT, type BimElement, type ElementId, type PartInstance, SYMBOL_POINT, symbolOfComponent, COMMAND_POINT, type PackCommandDef, refuse, POSITION_POLICY_POINT, NETWORK_ADAPTER_POINT, CATALOG_ENTRY_POINT, CONNECTION_FIELD_POINT, DIAGRAM_LAYOUT_POINT, VIEW_GRAPHICS_POINT, LOAD_SECTION_POINT, type NetworkAdapterItem, DIAGRAM_GRAPH_POINT, type DiagramGraphDef, FIELD_PROVIDER_POINT, type FieldProviderRow, FIELD_RESOLVER_POINT, DEDICATED_SPACE_RULE, DERIVED_ZONE_RULE_POINT, type DerivedZoneRuleDef, BUILTIN_LIBRARY_VERSION, BUILTIN_PART_TYPES, PART_TYPE_POINT, type BuiltinPartTypeRow } from "@permitzip/bim-kernel";
import { distributionOf, electricalConnectorIds } from "./connections/systems";
import { ELECTRICAL_CATALOG_ROWS, ELECTRICAL_CONNECTION_FIELDS, demandProfileEntries, electricalLinkDesign, feederTypeScheduleRecords } from "./catalog";
import { LOAD_CLASS_POINT, loadClassRowProblems } from "./catalog/load-classes";
import { ONE_LINE_LAYOUT_ROW } from "./diagrams/one-line-layout";
import { CONTROLS_DIAGRAM_GRAPH, CONTROLS_DIAGRAM_LAYOUT_ROW } from "./diagrams/controls-diagram";
import { CIRCUIT_GRAPHICS_ROW } from "./annotation/circuit-graphics";
import { ELECTRICAL_LOAD_SECTION } from "./facets";
import { electricalSourcesFor } from "./connections/sources";
import { DESIGN_LIMIT_DEFAULT_POINT } from "@permitzip/bim-kernel/policy";
import { ELECTRICAL_DESIGN_LIMIT_DEFAULTS } from "./design-limits";
import { electricalEngineFor, hasRegisteredElectricalRules, DEMAND_RULE_SET_POINT, NODE_DEMAND_PROFILE_KEY, NODE_DEMAND_REASON_KEY } from "./fields/rules-registry";
import { NODE_DEMAND_ZONE_KEY } from "./connections/demand-area";
import { NODE_DEMAND_AREA_KEY, NODE_DEMAND_FACTS_KEY } from "./connections/rules";
import { DISTRIBUTION_FORM_ROWS } from "./schedules/distribution-forms";
import { electricalAdapter, freePositionGroups } from "./connections/adapter";
import { existingCircuitRefusal } from "./connections/panel";
import { executeServiceLayoutCommand, isServiceLayoutCommand, serviceLayoutCommandSchemas } from "./connections/service-layout";
import { copyWallFaceDeviceCommandSchema, executeCopyWallFaceDeviceCommand, isCopyWallFaceDeviceCommand } from "./connections/wall-face-device-copy";
import { electricalDiagramGraph, utilityNodeFor } from "./diagrams/electrical-graph";
import { LINK_TYPE_CATALOG_POINT, type LinkTypeCatalogRow } from "./fields/feeder-types";
import { ELECTRICAL_FIELD_RESOLVER } from "./fields/electrical-resolver";
import { ELECTRICAL_FIELD_PROVIDER } from "./fields/providers/electrical";
import { AGENT_TOOL_POINT, PACK_READ_POINT, contribute, definePack, type ErasedContribution, type Pack, ELECTRICAL_MANIFEST } from "@permitzip/bim-kernel/packs";
import { DISCIPLINE_POINT, FITTING_FAMILY_POINT, MATERIAL_POINT, MEASURE_RULE_POINT, PLAY_VALUES_POINT, PROPOSER_POINT, SERVICE_LINE_CODE_POINT, SERVICE_POINT } from "@permitzip/bim-kernel";
import { ELECTRICAL_MATERIALS } from "./materials";
import { ELECTRICAL_ELEMENT_ROW_FACTS, ELECTRICAL_PLANNED_ROW_FACTS } from "./planned-row-facts";
import { FIRE_ALARM_READS, fireAlarmStarterTypes } from "./fire-alarm";
import { BATTERY_DC_SERVICE, CONTROL_SERVICE, ELECTRICAL_PROFILE_FITTINGS, ELECTRICAL_PROFILE_SERVICE_ROWS, ELECTRICAL_SERVICE_LINE_CODES, ELECTRICAL_SERVICE_ROWS } from "./services/rows";
import { ELECTRICAL_DISCIPLINES } from "./disciplines";
import { RECEPTACLE_PROPOSER } from "./propose/proposer";
import { ELECTRICAL_MEASURE_RULE } from "./measure";
import { CALC_POINT, PREVIEW_CALC_POINT, SOURCE_SUPPLY_POINT, type SourceSupplyRow } from "@permitzip/bim-calc";
import { ELECTRICAL_AGENT_TOOLS, ELECTRICAL_PACK_READS } from "./agent-tools";
import { EXTRA_CONDUCTOR_PLAN, MODELED_CONDUIT_FILL_READ } from "./calc/modeled-fill";
import { RACEWAY_COST_READ } from "./calc/raceway-cost";
import { ELECTRICAL_SCRIPT_READS } from "./script-reads";
import { LOAD_SCENARIO_SHEET } from "./load-scenarios-sheet";
import { ARC_FLASH_IEEE1584_SHEET } from "./calc/arc-flash-ieee1584-sheet";
import { HARMONIC_DISTORTION_SHEET } from "./calc/harmonic-distortion-sheet";
import { SOLAR_PV_NEC690_SHEET } from "./calc/solar-pv-nec690-sheet";
import { GROUND_GRID_IEEE80_SHEET } from "./calc/ground-grid-ieee80-sheet";
import { BATTERY_UPS_IEEE485_SHEET } from "./calc/battery-ups-sheet";
import { MOTOR_STARTING_VD_TEMPLATE } from "./calc-sheets/motor-starting-vd";
import { EVSE_EMS_NEC625_SHEET } from "./calc-sheets/evse-ems-nec625";
import { NAC_VOLTAGE_DROP_SHEET } from "./calc-sheets/nac-voltage-drop";
import { CONDUIT_FITTINGS } from "./conduit/fittings";
import { declaredPoint, type KnownPoint } from "@permitzip/bim-pack/runtime";
import { necRuleSets } from "./calc/aggregation-rules";
import { ELECTRICAL_CALCS, PREVIEW_ELECTRICAL_CALCS } from "./calc/plugins";
import { TRANSFORMER_SIZING_SHEET } from "./calc/transformer-sizing-sheet";
import { LIGHTNING_NFPA780_SHEET } from "./calc/lightning-nfpa780-sheet";
import { POWER_FACTOR_CAPACITOR_SHEET } from "./calc/power-factor-capacitor-sheet";
import { conduitBoxes } from "./library/conduit-boxes";
import { deviceProducts, earlierDeviceProducts } from "./library/device-products";
import { gearProducts } from "./library/gear-products";
import { fireAlarmProducts } from "./library/fire-alarm-products";
import { electricalStarterTypes, supersededElectricalStarterTypes } from "./library/electrical";
import { ELECTRICAL_LINT_RULES } from "./lint";
import { LINT_RULE_POINT } from "@permitzip/bim-lint";
import { electricalConnect } from "./circuiting/connect";
import { ELECTRICAL_SCHEDULE_TEMPLATES } from "./schedules/list-templates";
import { ELECTRICAL_CLASSES } from "./classes";
import { TRANSFORMER_PARAMETERS } from "./diagrams/transformer";
import { CLASS_POINT } from "@permitzip/bim-pack/runtime";
import { ELECTRICAL_KEYNOTE_TABLES } from "./keynotes";
import { LIBRARY_ROWS_POINT, PARAMETER_SET_POINT, type PackParameterSet } from "@permitzip/bim-kernel";
import { ELECTRICAL_LAMPS, ELECTRICAL_PHOTOMETRICS_PARAMETER_SET, ELECTRICAL_RADIANCE_EXPORT_TARGET, PHOTOMETRIC_GRID_ROW } from "./photometrics";
import { EXPORT_TARGET_POINT } from "@permitzip/bim-kernel/formats";
import { LIGHTING_SHEET_CHECK } from "./photometrics/sheet-check";
import { LPD_COMPLIANCE_SHEET } from "./calc/lpd-compliance-sheet";
import { GENERATOR_SIZING_SHEET } from "./calc/generator-sizing-sheet";
import { CABLE_TRAY_NEC392_TEMPLATE } from "./calc-sheets/cable-tray-nec392";
import { SELECTIVE_COORDINATION_SHEET } from "./calc/selective-coordination-sheet";
import { CALC_SHEET_POINT } from "@permitzip/bim-kernel/calc-sheets";
import { RACEWAY_INSTALLATION } from "./conduit/installation";
import { STANDBY_ROLE_PARAMETERS } from "./connections/standby-role";
import { ELECTRICAL_CONTROL_ZONE_PARAMETER_SET } from "./controls/values";
import { ELECTRICAL_SUPPLY_PARAMETER_SET } from "./connections/host-supply";

const DISCONNECT_PARAM_CLASSES = [
  "mep.equipment",
  "mep.plumbing_fixture",
  "mep.air_terminal",
  "mep.electrical_device",
  "mep.lighting_fixture",
  "gen.generic_model",
] as const;

/** A panel, switchboard or transformer can name the demand profile it is calculated under, with the reason (#1098). */
export const ELECTRICAL_NODE_DEMAND_PARAMETER_SET: PackParameterSet = {
  id: "electrical.node_demand",
  label: "Electrical demand profile",
  parameters: [
    {
      key: NODE_DEMAND_PROFILE_KEY,
      label: "Demand profile",
      classes: ["mep.electrical_equipment"],
      valueType: "text",
      maxLength: 80,
      group: "Electrical",
      description: "The demand rules this equipment's own calculated load is worked under: a registered rule set (nec-2023-hospital) or a demand profile saved in the model. Used only with a reason. Equipment upstream keeps its own rules.",
    },
    {
      key: NODE_DEMAND_REASON_KEY,
      label: "Demand profile reason",
      classes: ["mep.electrical_equipment"],
      valueType: "text",
      maxLength: 240,
      group: "Electrical",
      description: "Why this equipment departs from the schedule's demand rules. Printed on its schedule.",
    },
    {
      key: NODE_DEMAND_ZONE_KEY,
      label: "Demand area zone ID",
      classes: ["mep.electrical_equipment"],
      valueType: "text",
      maxLength: 200,
      group: "Electrical",
      description: "Zone of selected spaces served by this panel. Check room uses, gross versus net area and exclusions before issue. Clear the zone to use a manual area.",
    },
    {
      key: NODE_DEMAND_AREA_KEY,
      label: "Manual demand floor area",
      classes: ["mep.electrical_equipment"],
      valueType: "quantity",
      kind: "area",
      unit: "m2",
      group: "Electrical",
      description: "Positive floor area in square metres for the dwelling served. A linked zone takes precedence. Check the area basis before issue.",
    },
    {
      key: NODE_DEMAND_FACTS_KEY,
      label: "Demand facts",
      classes: ["mep.electrical_equipment"],
      valueType: "text",
      maxLength: 400,
      group: "Electrical",
      description: "What this equipment gives for the facts a demand profile reads, each in the unit the profile declares: floor_area=120; small_appliance_circuits=2; laundry_circuits=1. They win over the facts saved with the profile.",
    },
  ],
};

export const ELECTRICAL_DISCONNECT_PARAMETER_SET: PackParameterSet = {
  id: "electrical.disconnect",
  label: "Electrical local disconnect",
  parameters: [
    {
      key: "electrical.disconnect_required",
      label: "Local disconnect required",
      classes: DISCONNECT_PARAM_CLASSES,
      valueType: "boolean",
      group: "Electrical",
      description: "Whether NEC 440.14 / 430.102 requires a local disconnect switch for this equipment.",
    },
    {
      key: "electrical.local_disconnect",
      label: "Local disconnect status",
      classes: DISCONNECT_PARAM_CLASSES,
      valueType: "text",
      group: "Electrical",
      description: "Local disconnect requirement state ('required' or 'not_required').",
    },
    {
      key: "electrical.disconnect_note",
      label: "Local disconnect note",
      classes: DISCONNECT_PARAM_CLASSES,
      valueType: "text",
      group: "Electrical",
      description: "Optional code exemption or equipment disconnect note (e.g. factory integral disconnect).",
    },
  ],
};

const [serviceLayoutSchema] = serviceLayoutCommandSchemas;

const SERVICE_LAYOUT_COMMAND: PackCommandDef = {
  type: "place_service_layout",
  schema: serviceLayoutSchema,
  execute(model, command) {
    if (!isServiceLayoutCommand(command)) refuse("invalid_value", `${command.type} isn't a service layout`);
    return executeServiceLayoutCommand(model, command);
  },
};

const WALL_FACE_DEVICE_COPY_COMMAND: PackCommandDef = {
  type: "copy_wall_face_device_with_branch",
  schema: copyWallFaceDeviceCommandSchema,
  execute(model, command) {
    if (!isCopyWallFaceDeviceCommand(command)) refuse("invalid_value", `${command.type} isn't a wall-face device copy`);
    return executeCopyWallFaceDeviceCommand(model, command);
  },
};

/** The NEC 110.26(E) dedicated equipment space above a panel: a placed part's clearances that keep out foreign systems. */
const DEDICATED_SPACE: DerivedZoneRuleDef = { id: DEDICATED_SPACE_RULE, label: "Dedicated equipment space", ifcPredefinedType: "RESERVATION", takes: (z) => z.excludes === "foreign_systems" };

const SURFACES: NetworkAdapterItem["surfaces"] = {
  groups: {
    electrical: { label: "Electrical default", color: 0xd9a21b, roughness: 0.5, metalness: 0.2, realistic: { color: 0xe3e4e1, roughness: 0.42, metalness: 0.05 } },
  },
  parts: { electrical_equipment: "electrical", electrical_device: "electrical", lighting_fixture: "electrical" },
  runs: {
    profile: {
      segment: "electrical",
      material: (el) => {
        const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
        return size?.shape === "rect" && size.openWallMm !== undefined ? "electrical.cable_tray_aluminum" : "electrical.switchgear_ansi61";
      },
    },
    conduit: {
      segment: "electrical", useSystemColor: false,
      material: (el) => {
        const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
        const values = "values" in el ? el.values : undefined;
        const spec = String(values?.["conduitType"] ?? values?.["racewayType"] ?? (size?.shape === "conduit" ? size.conduitType : "")).toLowerCase();
        if (spec.includes("pvc")) return "electrical.pvc_conduit";
        if (spec.includes("rmc") || spec.includes("imc") || spec.includes("rigid")) return "electrical.rmc_conduit";
        return "electrical.emt_conduit";
      },
    },
  },
};

const ADAPTER: NetworkAdapterItem = {
  surfaces: SURFACES, id: "electrical", adapter: electricalAdapter, sourcesFor: electricalSourcesFor, connect: electricalConnect,
  assetSupply: { serviceId: "power", basis: "the served-from circuit and feeders that power it" },
};

const ELECTRICAL_DIAGRAM_UI = {
  treeOrdering: true,
  emptyMessage: "nothing to draw yet. Place and feed panels from the Electrical tab.",
} as const;

const ONE_LINE: DiagramGraphDef = {
  kind: "one_line",
  ui: ELECTRICAL_DIAGRAM_UI,
  build: (elements, hints, context) => electricalDiagramGraph(elements, hints, "dotted", context.units),
  roots(elements, graph, hints) {
    if (hints.utility === false) return graph.roots;
    // A root drawn only because its feeders loop is not a service either.
    const looped = new Set(graph.warnings.flatMap((w) => (w.kind === "loop" ? [w.elementId] : [])));
    return graph.roots.map((r) => (r.elementId && looped.has(r.elementId) ? null : utilityNodeFor(elements, r)) ?? r);
  },
};

const RISER: DiagramGraphDef = { kind: "electrical_riser", ui: ELECTRICAL_DIAGRAM_UI, build: (elements, hints, context) => electricalDiagramGraph(elements, hints, "dashed", context.units) };

type Elements = Readonly<Record<string, BimElement>>;

function partOf(elements: Elements, id: string | undefined): PartInstance | null {
  const el = id ? elements[id] : undefined;
  return el?.kind === "part" ? el : null;
}

/** The board that feeds a part: a panel's feeder source, a device's circuit panel. */
function feedingBoard(elements: Elements, part: PartInstance): PartInstance | null {
  const info = distributionOf(elements, part);
  if (info) return info.input ? partOf(elements, linkServing(elements, part.id, info.input)?.source.elementId) : null;
  for (const connector of electricalConnectorIds(elements, part)) {
    const link = linkServing(elements, part.id, connector);
    if (link) return partOf(elements, link.source.elementId);
  }
  return null;
}

/** The `service` hop: the top of a subject's supply chain (the service entrance), or the project's main service with no subject. */
const SERVICE_HOP_ROW: BlockHopDef = {
  id: SERVICE_HOP,
  target(model, subjectId, opts) {
    const elements = model.elements;
    if (subjectId === undefined) {
      // Distribution lists sources first, then by name: the first one is a service nothing feeds.
      const first = electricalEngineFor(opts.rules, model).distribution(model)[0];
      return first ?? null;
    }
    const subject = elements[subjectId];
    // A circuit or feeder reads the service of the board it leaves.
    let at = subject?.kind === "service_link" ? partOf(elements, subject.source.elementId) : partOf(elements, subjectId);
    if (!at) return null;
    const seen = new Set<string>();
    for (;;) {
      seen.add(at.id);
      const up = feedingBoard(elements, at);
      if (!up || seen.has(up.id)) return distributionOf(elements, at) ? at.id : null;
      at = up;
    }
  },
};

/** Everything a distribution node's loads read: itself, its type, every link it feeds, their members, types, catalog rows, groups, and the nodes below. */
function distributionDeps(elements: Elements, rootId: ElementId, out: Set<ElementId>): void {
  const stack: ElementId[] = [rootId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop() as ElementId;
    if (seen.has(id)) continue;
    seen.add(id);
    const part = partOf(elements, id);
    out.add(id);
    if (!part) continue;
    out.add(part.typeId);
    for (const lid of loadIndexOf(elements).servedBy(id)) {
      out.add(lid);
      const lp = elements[lid];
      if (lp?.kind === "load_point") {
        const anchor = loadAnchorOf(lp);
        if (anchor.kind === "space" || anchor.kind === "zone") out.add(anchor.id);
      }
    }
    if (part.groupId) out.add(part.groupId as ElementId);
    for (const linkId of part.feeds ?? []) {
      out.add(linkId);
      const link = elements[linkId];
      if (link?.kind !== "service_link" || linkAdapterId(link) !== "electrical") continue;
      const mark = electricalLinkDesign(link)?.feederType;
      if (mark) out.add(catalogElementId("feeder_type", mark));
      for (const m of link.members) {
        const member = partOf(elements, m.elementId);
        out.add(m.elementId);
        if (!member) continue;
        out.add(member.typeId);
        if (member.groupId) out.add(member.groupId as ElementId);
        const ct = member.values.connection_type;
        if (typeof ct === "string" && ct.trim() !== "") out.add(catalogElementId("connection_type", ct));
        if (link.role === "feeder") stack.push(member.id);
      }
    }
  }
}

const DISTRIBUTION_DEPS: BlockDependencyDef = {
  id: "distribution",
  collect(elements, id, out, opts) {
    const part = partOf(elements, id);
    if (!part || !distributionOf(elements, part)) return false;
    distributionDeps(elements, id, out);
    // A schedule can calculate under a demand profile saved in the project; there are few, so every one is a dependency.
    for (const record of demandProfileEntries({ elements })) out.add(catalogElementId("demand_profile", record.entry.name));
    // One the node or the block names that isn't saved yet: saving it later (same id as its record) redraws the block.
    for (const named of [opts?.rules, part.values[NODE_DEMAND_PROFILE_KEY]]) {
      if (typeof named === "string" && named.trim() !== "" && !hasRegisteredElectricalRules(named)) out.add(catalogElementId("demand_profile", named));
    }
    return true;
  },
};

const FIELDS: FieldProviderRow = { id: "electrical", provider: ELECTRICAL_FIELD_PROVIDER, rank: 10 };

const FEEDER_TYPES: LinkTypeCatalogRow = { id: "feeder_types", read: feederTypeScheduleRecords };

/** A panel, switchboard or transformer as a source: the system it supplies, for the load totals by source. */
const SOURCE_SUPPLY: SourceSupplyRow = {
  id: "distribution",
  read(elements, part) {
    const dist = distributionOf(elements, part);
    return dist ? { name: dist.name, voltageV: dist.system.lineToLine, phases: dist.system.phases } : null;
  },
};

/** The starter part types (switches, 277/480 V distribution, a transformer, a 480 V makeup air unit); earlier versions stay readable. */
const electricalStarters = electricalStarterTypes(BUILTIN_LIBRARY_VERSION);
const earlierStarters = supersededElectricalStarterTypes(BUILTIN_LIBRARY_VERSION);
const productBases = [...BUILTIN_PART_TYPES, ...electricalStarters];
// Manufacturer options reference a specific starter revision. Keep the
// original pair readable when both the mounting and reference id change.
const priorMounts = earlierStarters.filter(entry => /^builtin:(equipment-connection-|meter-stack-|transformer-|generator-|ats-)/.test(entry.id));
const priorProducts = [...deviceProducts(priorMounts), ...gearProducts(priorMounts)];
const fireAlarmStarters = fireAlarmStarterTypes(BUILTIN_LIBRARY_VERSION);

const PART_TYPES: readonly BuiltinPartTypeRow[] = [
  ...electricalStarters.map((entry) => ({ entry })),
  ...deviceProducts(productBases).map((entry) => ({ entry })),
  ...gearProducts(productBases).map((entry) => ({ entry })),
  ...conduitBoxes(BUILTIN_LIBRARY_VERSION).map((entry) => ({ entry })),
  ...fireAlarmStarters.map((entry) => ({ entry })),
  ...fireAlarmProducts(fireAlarmStarters).map((entry) => ({ entry })),
  ...[...earlierStarters, ...priorProducts, ...earlierDeviceProducts(productBases)].map((entry) => ({ entry, superseded: true })),
];

/** This pack's contributions: the wave-1 kernel rows in their order, then the demand rule sets, calcs, part types, lint rules and agent tools. */
export const ELECTRICAL_CONTRIBUTIONS: readonly ErasedContribution[] = [
  contribute(DISCIPLINE_POINT, ELECTRICAL_DISCIPLINES),
  contribute(CLASS_POINT, ELECTRICAL_CLASSES),
  contribute(PARAMETER_SET_POINT, [TRANSFORMER_PARAMETERS, ELECTRICAL_PHOTOMETRICS_PARAMETER_SET, ELECTRICAL_DISCONNECT_PARAMETER_SET, ELECTRICAL_CONTROL_ZONE_PARAMETER_SET, ELECTRICAL_NODE_DEMAND_PARAMETER_SET, STANDBY_ROLE_PARAMETERS, ELECTRICAL_SUPPLY_PARAMETER_SET, RACEWAY_INSTALLATION, EQUIPMENT_RATING_PARAMETERS]),
  contribute(COMMAND_POINT, [SERVICE_LAYOUT_COMMAND, WALL_FACE_DEVICE_COPY_COMMAND]),
  contribute(NETWORK_ADAPTER_POINT, [ADAPTER]),
  contribute(EFFECT_SOURCE_POINT, [ELECTRICAL_EFFECTS]),
  contribute(LAMP_SOURCE_POINT, [ELECTRICAL_LAMPS]),
  contribute(DERIVED_ZONE_RULE_POINT, [DEDICATED_SPACE]),
  contribute(LINK_TYPE_CATALOG_POINT, [FEEDER_TYPES]),
  contribute(CATALOG_ENTRY_POINT, ELECTRICAL_CATALOG_ROWS),
  contribute(CONNECTION_FIELD_POINT, ELECTRICAL_CONNECTION_FIELDS),
  contribute(DIAGRAM_LAYOUT_POINT, [ONE_LINE_LAYOUT_ROW, CONTROLS_DIAGRAM_LAYOUT_ROW]),
  contribute(VIEW_GRAPHICS_POINT, [CIRCUIT_GRAPHICS_ROW, PHOTOMETRIC_GRID_ROW]),
  contribute(CALC_SHEET_POINT, [
    LIGHTING_SHEET_CHECK,
    LOAD_SCENARIO_SHEET,
    TRANSFORMER_SIZING_SHEET,
    LPD_COMPLIANCE_SHEET,
    GENERATOR_SIZING_SHEET,
    ARC_FLASH_IEEE1584_SHEET,
    HARMONIC_DISTORTION_SHEET,
    SOLAR_PV_NEC690_SHEET,
    GROUND_GRID_IEEE80_SHEET,
    BATTERY_UPS_IEEE485_SHEET,
    LIGHTNING_NFPA780_SHEET,
    POWER_FACTOR_CAPACITOR_SHEET,
    MOTOR_STARTING_VD_TEMPLATE,
    EVSE_EMS_NEC625_SHEET,
    CABLE_TRAY_NEC392_TEMPLATE,
    NAC_VOLTAGE_DROP_SHEET,
    SELECTIVE_COORDINATION_SHEET,
  ]),
  contribute(LOAD_SECTION_POINT, [ELECTRICAL_LOAD_SECTION]),
  contribute(SERVICE_POINT, [...ELECTRICAL_SERVICE_ROWS, ...ELECTRICAL_PROFILE_SERVICE_ROWS, CONTROL_SERVICE, BATTERY_DC_SERVICE]),
  contribute(FITTING_FAMILY_POINT, [...ELECTRICAL_PROFILE_FITTINGS, ...CONDUIT_FITTINGS]),
  contribute(SERVICE_LINE_CODE_POINT, ELECTRICAL_SERVICE_LINE_CODES),
  contribute(DESIGN_LIMIT_DEFAULT_POINT, ELECTRICAL_DESIGN_LIMIT_DEFAULTS),
  contribute(FIELD_PROVIDER_POINT, [FIELDS]),
  contribute(DIAGRAM_GRAPH_POINT, [ONE_LINE, RISER, CONTROLS_DIAGRAM_GRAPH]),
  contribute(SYMBOL_POINT, [...ELECTRICAL_COMPONENTS.map(symbolOfComponent), ...ELECTRICAL_PLAN_SYMBOLS]),
  contribute(BLOCK_HOP_POINT, [SERVICE_HOP_ROW]),
  contribute(BLOCK_DEPENDENCY_POINT, [DISTRIBUTION_DEPS]),
  contribute(FORM_SCHEDULE_POINT, DISTRIBUTION_FORM_ROWS),
  contribute(FIELD_RESOLVER_POINT, [ELECTRICAL_FIELD_RESOLVER]),
  contribute(TAG_STYLE_PRESET_POINT, [
    { id: "electrical.circuit", rank: 30, preset: { id: "electrical.circuit", trade: "electrical", name: "Circuit", description: "The panel and circuit a device is on (HP1-43,45).", lines: ["{circuit}"], box: "none", leader: true, appliesTo: ["part", "equipment"] } },
  ]),
  contribute(POSITION_POLICY_POINT, [{ id: "electrical", groups: (spaces, occupied, poles, valid) => freePositionGroups(spaces, occupied, poles, valid), lockedRefusal: existingCircuitRefusal }]),
  contribute(DEMAND_RULE_SET_POINT, necRuleSets()),
  contribute(CALC_POINT, ELECTRICAL_CALCS),
  contribute(PREVIEW_CALC_POINT, PREVIEW_ELECTRICAL_CALCS),
  contribute(SOURCE_SUPPLY_POINT, [SOURCE_SUPPLY]),
  contribute(PART_TYPE_POINT, PART_TYPES),
  contribute(LINT_RULE_POINT, ELECTRICAL_LINT_RULES),
  contribute(AGENT_TOOL_POINT, ELECTRICAL_AGENT_TOOLS),
  contribute(PACK_READ_POINT, [...ELECTRICAL_PACK_READS, ELECTRICAL_PLANNED_ROW_FACTS, ELECTRICAL_ELEMENT_ROW_FACTS, ...ELECTRICAL_SCRIPT_READS, ...FIRE_ALARM_READS, EXTRA_CONDUCTOR_PLAN, MODELED_CONDUIT_FILL_READ, RACEWAY_COST_READ]),
  contribute(EXPORT_TARGET_POINT, [ELECTRICAL_RADIANCE_EXPORT_TARGET]),
  contribute(MEASURE_RULE_POINT, [ELECTRICAL_MEASURE_RULE]),
  contribute(PROPOSER_POINT, [RECEPTACLE_PROPOSER]),
  contribute(LIBRARY_ROWS_POINT, [...ELECTRICAL_SCHEDULE_TEMPLATES, ...ELECTRICAL_KEYNOTE_TABLES]),
  contribute(MATERIAL_POINT, ELECTRICAL_MATERIALS),
  // What the 3D view colours a raceway by.
  contribute(PLAY_VALUES_POINT, [{ id: "electrical.raceways", keys: ["conduitType", "racewayType"] }]),
];

export const ELECTRICAL_PACK: Pack = definePack(ELECTRICAL_MANIFEST, ELECTRICAL_CONTRIBUTIONS);

/** The points Electrical declares for other packs (a firm's demand rules, a link-type catalog, load classes); pass to `runPackConformance` as `points`. */
export const ELECTRICAL_POINTS: readonly KnownPoint[] = [
  declaredPoint(DEMAND_RULE_SET_POINT, (items) => items.flatMap((r) => (typeof r.demand === "function" ? [] : [`demand rule set ${r.id} has no demand`]))),
  declaredPoint(LINK_TYPE_CATALOG_POINT, (items) => items.flatMap((r) => (typeof r.read === "function" ? [] : [`link-type catalog ${r.id} has no read`]))),
  // Load classes beyond the built-in eight (a range, a dryer, EV charging): another add-on's rows.
  declaredPoint(LOAD_CLASS_POINT, loadClassRowProblems),
];
