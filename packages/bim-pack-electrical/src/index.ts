/**
 * `@permitzip/bim-pack-electrical`: the Electrical add-on. `ELECTRICAL_PACK`
 * (installed in every host through `@permitzip/bim-first-party`) and every
 * electrical engine, calc, read and type the screens, tools and other add-ons
 * use. Apache-2.0; built only on the kernel's published entries, `bim-calc`
 * and the add-on contract. The kernel imports nothing from it.
 */
export * from "./pack";
export { disconnectStarterProblem, planDisconnect } from "./connections/disconnect";
export * from "./fire-alarm";
export * from "./controls/values";
export * from "./catalog";
export * from "./facets";
export * from "./services/rows";
export * from "./conduit/products";
export * from "./conduit/manufactured";
export * from "./conduit/fittings";
export * from "./design-limits";
export * from "./measure";
export * from "./agent-tools";
export * from "./script-reads";
export { LOAD_SCENARIO_KINDS, LOAD_SCENARIO_LIMITS, LOAD_SCENARIO_NOTES, loadScenarios, type LoadScenario, type LoadScenarioAnswer, type LoadScenarioPhaseTotal, type LoadScenarioRow } from "./load-scenarios";
export { LOAD_SCENARIO_SHEET, LOAD_SCENARIO_SHEET_ID, loadScenarioBlockOptions, loadScenarioSheetSpec, scenariosFromBlockOptions } from "./load-scenarios-sheet";
export {
  MOTOR_STARTING_VD_SHEET_ID,
  MOTOR_STARTING_VD_TEMPLATE,
  motorStartingVdInputFromOptions,
  motorStartingVdSheetOptions,
  motorStartingVdSheetSpec,
} from "./calc-sheets/motor-starting-vd";
export * from "./annotation/electrical-symbols";
export * from "./annotation/circuit-graphics";
export * from "./calc/aggregation-rules";
export * from "./calc/arc-flash-ieee1584";
export * from "./calc/arc-flash-ieee1584-references";
export * from "./calc/arc-flash-ieee1584-sheet";
export * from "./calc/battery-ups-id";
export * from "./calc/battery-ups";
export * from "./calc/battery-ups-references";
export * from "./calc/battery-ups-sheet";
export * from "./calc/box-fill";
export * from "./calc/demand";
export * from "./calc/equipment-list";
export * from "./calc/fault-current";
export * from "./calc/lpd-compliance-id";
export * from "./calc/lpd-compliance-tables";
export * from "./calc/lpd-compliance";
export * from "./calc/lpd-compliance-references";
export * from "./calc/lpd-compliance-sheet";
export * from "./calc/generator-sizing";
export { NEMA_CODE_LETTERS, type NemaCodeLetter } from "./calc/generator-sizing";
export * from "./calc/generator-sizing-references";
export * from "./calc/generator-sizing-sheet";
export * from "./calc/harmonic-distortion";
export * from "./calc/harmonic-distortion-references";
export * from "./calc/harmonic-distortion-sheet";
export * from "./calc/ground-grid-ieee80";
export * from "./calc/ground-grid-ieee80-references";
export * from "./calc/ground-grid-ieee80-sheet";
export * from "./calc/feeder-type";
export * from "./calc/lightning-nfpa780-id";
export * from "./calc/lightning-nfpa780-references";
export * from "./calc/lightning-nfpa780";
export * from "./calc/lightning-nfpa780-sheet";
export * from "./calc/motor";
export * from "./calc/motor-starting-vd-id";
export * from "./calc/motor-starting-vd";
export * from "./calc/motor-starting-vd-references";
export * from "./calc/nac-voltage-drop-id";
export * from "./calc/nac-voltage-drop";
export * from "./calc/nac-voltage-drop-references";
export * from "./calc-sheets/nac-voltage-drop";
export * from "./calc/nec";
export * from "./calc/modeled-fill";
export * from "./calc/raceway-cost";
export * from "./calc/plugins";
export * from "./calc/power-factor-capacitor-id";
export * from "./calc/power-factor-capacitor";
export * from "./calc/power-factor-capacitor-references";
export * from "./calc/power-factor-capacitor-sheet";
export * from "./calc/transformer-candidates";
export * from "./calc/transformer-sizing-id";
export * from "./calc/transformer-sizing";
export * from "./calc/transformer-sizing-references";
export * from "./calc/transformer-sizing-sheet";
export * from "./calc/service-size";
export * from "./calc/selective-coordination-id";
export * from "./calc/selective-coordination";
export * from "./calc/selective-coordination-references";
export * from "./calc/selective-coordination-sheet";
export * from "./calc/size-circuit";
export * from "./calc/solar-pv-nec690";
export * from "./calc/solar-pv-nec690-references";
export * from "./calc/solar-pv-nec690-sheet";
export * from "./calc/working-space";
export * from "./calc/evse-ems-nec625";
export * from "./calc/evse-ems-nec625-references";
export * from "./calc-sheets/evse-ems-nec625";
export * from "./calc/cable-tray-nec392";
export * from "./calc/cable-tray-nec392-references";
export * from "./calc-sheets/cable-tray-nec392";
export * from "./connections/adapter";
export * from "./connections/balance";
export * from "./connections/check";
export * from "./connections/host-supply";
export * from "./connections/dedicated-circuits";
export * from "./connections/engine";
export * from "./connections/demand-area";
export * from "./connections/equipment";
export * from "./connections/equipment-connection";
export * from "./connections/estimates";
export * from "./connections/fed-from";
export * from "./connections/outage";
export * from "./connections/supply-path";
export * from "./connections/standby";
export * from "./connections/inventory";
export * from "./connections/loads";
export * from "./connections/panel";
export * from "./connections/proposals";
export * from "./connections/readiness";
export * from "./connections/rebalance";
export * from "./connections/recorded-code";
export * from "./connections/rules";
export * from "./connections/service-layout";
export * from "./connections/wall-face-device-copy";
export * from "./connections/sources";
export * from "./connections/synthetic";
export * from "./connections/systems";
export * from "./connections/templates";
export * from "./diagrams/electrical-graph";
export * from "./diagrams/one-line-layout";
export * from "./diagrams/one-line-model";
export * from "./diagrams/controls-diagram";
export * from "./diagrams/feeder-types";
export * from "./fields/electrical-resolver";
export * from "./fields/feeder-types";
export * from "./fields/feeder-cell";
export * from "./fields/providers/electrical";
export * from "./fields/rules-registry";
export * from "./library/electrical";
export * from "./propose/types";
export * from "./propose/accept";
export * from "./propose/receptacles";
export * from "./propose/proposer";
export * from "./propose/device-choices";
export * from "./propose/agent-proposal";
export * from "./schedules/distribution-forms";
export * from "./schedules/distribution-templates";
export * from "./schedules/list-templates";
// Two modules name a `DemandInput`: the load engine's (what a demand rule set reads) is the package's; the calc's is `DemandCalcInput`.
export type { DemandInput } from "./connections/rules";
export type { DemandInput as DemandCalcInput } from "./calc/demand";
export * from "./lint";
// Plain data for host screens (tab ids, labels, slots); a host imports `ADDON_UI` under its own name.
export { ADDON_UI } from "./ui";
export * from "./agent-copy";
// Round 12: circuit planning (what Add to circuit, Edit circuit, Feed and the "+" grip send), moved out of the host screens.
export * from "./circuiting/plan";
export * from "./circuiting/branch-wire";
export * from "./circuiting/drop";
export * from "./circuiting/link-load";
export * from "./circuiting/connect";
export * from "./circuiting/continue";
export * from "./photometrics";
export { ELECTRICAL_MATERIAL, ELECTRICAL_MATERIALS } from "./materials";
export { ELECTRICAL_EFFECTS } from "./connections/effects";
// #2348: a read-only electrical load basis for a handoff (what the parts say, what a pinned source says, what is missing).
export * from "./load-basis";
export * from "./utility-boundary";
export * from "./circuiting/wire-settings";
