/**
 * The agent tools the Mechanical add-on declares (AGENT_TOOL_POINT) and the
 * reads they run (PACK_READ_POINT). None yet: the duct, airflow and
 * ventilation tools (bim_suggest_duct_size, bim_pressure_report,
 * bim_set_terminal_airflow, bim_run_calc's ventilation calcs) are generic
 * routing and calc tools in the host, and stay there.
 */
import type { AgentToolDescriptor, PackReadScope } from "@permitzip/bim-pack/runtime";
import { libraryUseLoads, thermalDesignDayBasis } from "@permitzip/bim-pack-thermal";
import type { ModelState } from "@permitzip/bim-kernel";
import { RUN_PERFORMANCE_READ_ROW } from "./routing/performance-read";
import { roomMeshRead } from "./airflow/room-mesh";
import { DUCT_SIZE_READ_ROW } from "./routing/duct-size-read";
import { ENERGY_CODE_READ } from "./energy-code/catalog";
import { DUCT_BLANKS_READ } from "./fabrication/duct-blanks";
import { CONTROL_READS } from "./controls/reads";
import { SEQUENCE_READS } from "./sequence/reads";
import { roomTerminalsRead } from "./airflow/room-terminals";
import { diffuserJetsRead } from "./airflow/diffuser-jets";
import { OUTDOOR_AIR_READ } from "./calc/psychrometrics/outdoor-air-delivery";

/** A read an agent tool runs (`kernel.pack_read` v1). A refusal is `{ refused: "<plain words>" }`. */
export interface MechanicalPackRead {
  readonly id: string;
  readonly label: string;
  run(model: ModelState, input: unknown, scope?: PackReadScope): unknown;
}

const THERMAL_DESIGN_DAY_BASIS: MechanicalPackRead = {
  id: "mechanical.thermal_design_day_basis",
  label: "EnergyPlus compiler input digest, exact zone map, source units and missing design facts",
  run: (model) => thermalDesignDayBasis(model),
};

const LIBRARY_USE_LOADS: MechanicalPackRead = {
  id: "mechanical.library_use_loads",
  label: "Heat per person, lights and equipment for room uses matched by name, linked or unresolved",
  run(model, _input, scope) {
    if (!scope?.complete) return { refused: "Use reads.all for room boundaries, space uses and load points." };
    return libraryUseLoads(model);
  },
};

export const MECHANICAL_AGENT_TOOLS: readonly AgentToolDescriptor[] = [];

export const MECHANICAL_PACK_READS: readonly MechanicalPackRead[] = [roomMeshRead, RUN_PERFORMANCE_READ_ROW, DUCT_SIZE_READ_ROW, THERMAL_DESIGN_DAY_BASIS, LIBRARY_USE_LOADS, OUTDOOR_AIR_READ, ...CONTROL_READS, ...SEQUENCE_READS, ENERGY_CODE_READ, DUCT_BLANKS_READ, roomTerminalsRead, diffuserJetsRead];
