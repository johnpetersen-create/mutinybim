// SPDX-License-Identifier: Apache-2.0
import { defineChartSource, elementsOfKind, partLabelOf, SITE_ID, type ChartColumn } from "@permitzip/bim-kernel";
import { toSI, type Kind, type UnitCode } from "@permitzip/bim-units";
import { z } from "zod";
import { SELECTION_BASIS_REQUIRED, selectionBasisParam } from "@permitzip/bim-pack-thermal";
import { selectionFromUnit } from "../calc/psychrometrics/unit-selection-plugin";
import type { SelectionState } from "../calc/psychrometrics/unit-selection";
import { statePointNumbers } from "../diagrams/unit-air-states";

/**
 * The air a unit handles, as chart rows: the same states its airside schematic
 * prints, solved from the design load on the unit and its type's capacity
 * tables for each drawing. Placed on a psychrometric chart they are the unit's
 * process, and they carry the numbers the schematic gives them.
 */
export const UNIT_AIR_STATES_SOURCE_ID = "mech.unit_air_states";

/** The order that draws a real process between each two rows: room heat, the mixing line, then the coil and fan. */
const PATH: readonly SelectionState["point"][] = ["room", "return", "outdoor", "mixed", "coil_entering", "coil_leaving", "supply"];
const REQUIRED = "Air the room needs";

export const UNIT_AIR_STATES_SOURCE = defineChartSource({
  id: UNIT_AIR_STATES_SOURCE_ID,
  label: "Air states of a unit",
  params: z.strictObject({ unit: z.string({ error: "pick the unit" }).min(1, "pick the unit") }),
  choices: (model) => {
    const key = selectionBasisParam(SELECTION_BASIS_REQUIRED[0]);
    return elementsOfKind(model.elements, "part").flatMap((p) => (p.values?.[key] === undefined ? [] : [{ label: partLabelOf(model.elements, p), params: { unit: p.id } }]));
  },
  read: (model, { unit }) => {
    const part = model.elements[unit];
    const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
    const reads = { ids: [unit, SITE_ID, ...(part?.kind === "part" ? [part.typeId] : [])] };
    if (part?.kind !== "part") return { refused: "The unit this chart reads isn't in the model any more. Pick another", reads };
    const name = partLabelOf(model.elements, part);
    if (type?.kind !== "part_type") return { refused: `${name} has no part type, so its air states can't be worked out`, reads };
    const ran = selectionFromUnit(model.elements, { def: type.definition, values: part.values, label: name });
    if (!ran) return { refused: `${name} keeps no design load. Save one to it with the unit selection check`, reads };
    if ("refused" in ran) return { refused: `${name}: ${ran.refused.replace(/\.$/, "")}`, reads };
    const number = statePointNumbers(type.definition);
    const states = PATH.flatMap((point) => {
      const state = ran.result.states.find((s) => s.point === point);
      return state ? [{ state, group: REQUIRED, label: state.label, tag: number(point) }] : [];
    });
    const modes = (ran.result.dehumidification?.modes ?? []).flatMap((m) => (m.leaving ? [{ state: m.leaving, group: `Leaving the unit, ${m.label}`, label: `Leaving, ${m.label}`, tag: null }] : []));
    const rows = [...states, ...modes];
    const text = (id: string, label: string, of: (r: (typeof rows)[number]) => string | null): ChartColumn => ({ id, label, values: { type: "text", values: rows.map(of) } });
    const quantity = (id: string, label: string, kind: Kind, unitCode: UnitCode, of: (s: SelectionState) => number): ChartColumn => ({ id, label, values: { type: "quantity", kind, values: Float64Array.from(rows, (r) => toSI(of(r.state), unitCode)) } });
    return {
      rowCount: rows.length,
      rowsAre: "air states",
      columns: [
        text("point", "Point", (r) => r.label),
        text("number", "Number", (r) => r.tag),
        text("group", "Air", (r) => r.group),
        quantity("dry_bulb", "Dry bulb", "temperature", "degF", (s) => s.dryBulbF),
        quantity("wet_bulb", "Wet bulb", "temperature", "degF", (s) => s.wetBulbF),
        quantity("humidity_ratio", "Humidity ratio", "humidity_ratio", "kg/kg", (s) => s.humidityRatio),
        quantity("relative_humidity", "Relative humidity", "ratio", "%", (s) => s.relativeHumidityPct),
        quantity("airflow", "Airflow", "flow_air", "cfm", (s) => s.airflowCfm),
      ],
      status: { kind: "live" },
      reads,
    };
  },
});
