// SPDX-License-Identifier: Apache-2.0
import { asElementId, type Command, type ModelState } from "@permitzip/bim-kernel";
import { compileModelToEpJson, UNIT_VENTILATION_CHART_ID, ventilationCommands, type VentilationChartShows, type VentilationResult, type VentilationRunOptions } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { RECORDED_CO2_CONTROL } from "./showcase-co2-control.recorded";
import { showcaseTable } from "./showcase-table";

/**
 * M-315: outdoor air set by CO2, simulated. RTU-1 steps its outdoor air on
 * room sensors and RTU-81 on the sensor in its return air, both as their
 * sequences of operation say. RTU-1's sensor is not in its most crowded room,
 * and the sheet shows what that costs.
 *
 * The Showcase is built without EnergyPlus, so the numbers are from a recorded
 * run of this same model, saved the way a run with its results saved leaves
 * them. The energyplus-ventilation test runs the real program and fails when
 * the recording no longer matches. Run it with RECORD_SHOWCASE_ENERGY=1 to
 * record again.
 */
export const CO2_CONTROL_SHEET = "sheet-m315";
/** The outdoor level and the line hours are counted against are this demo's inputs, not a code's limits. */
export const SHOWCASE_CO2_RUN: VentilationRunOptions = { outdoorCo2Ppm: 420, co2LimitPpm: 1100 };
/** The recorded design day: the other cooling day repeats it, and nobody is in on the heating one. */
export const RECORDED_CO2_DAY = "SUMMER-0.4-DB";
export const RECORDED_CO2_UNITS: readonly string[] = ["RTU-1", "RTU-81"];

const cfm = (m3PerS: number): string => Math.round(convert(m3PerS, "m3/s", "cfm")).toLocaleString("en-US");
const ppm = (value: number | undefined): string => (value === undefined ? "not reported" : Math.round(value).toLocaleString("en-US"));

export function showcaseCo2ControlSheet(): readonly Command[] {
  const { units, rooms } = RECORDED_CO2_CONTROL;
  const chart = (unitId: string, show: VentilationChartShows, x: number, y: number): Command => ({
    type: "add_drawing_item", itemId: `fig-m315-${unitId}-${show}`, ownerId: CO2_CONTROL_SHEET, shape: "figure",
    points: [{ x, y }, { x: x + 345, y: y + 150 }],
    figure: { kind: "chart", chart: UNIT_VENTILATION_CHART_ID, params: { unit: unitId, show } },
  });
  return [
    { type: "create_sheet", sheetId: CO2_CONTROL_SHEET, number: "M-315", name: "CO2 AND OUTDOOR AIR CONTROL", discipline: "mechanical", group: "Mechanical", sortOrder: 425 },
    ...units.flatMap((u, i) => [chart(u.equipmentId, "co2", 45 + i * 365, 40), chart(u.equipmentId, "outdoor_air", 45 + i * 365, 200)]),
    showcaseTable(CO2_CONTROL_SHEET, "note-m315-units", 4, 45, 365, 345, "OUTDOOR AIR CONTROL, COOLING DESIGN DAY", [
      "Unit | CO2 sensor | Outdoor air while on, cfm | Rooms need at most, cfm | Hours short | Sensor, ppm | Worst room, ppm",
      ...units.map((u) => `${u.equipmentMark} | ${u.sensor.place === "return" ? "Return air" : "Room"} | ${cfm(u.outdoorAir.leastM3PerS)} to ${cfm(u.outdoorAir.mostM3PerS)} | ${cfm(u.required.mostM3PerS)} | ${u.required.hoursShort} | ${ppm(u.sensor.readingPpm)} | ${ppm(u.sensor.worstRoomPpm)}, ${u.sensor.worstRoom}`),
      "The sensor and worst room are read when they differ most.",
      "The need sums the rooms' own rates, for the people in the run and the air supplied then.",
      "It has no diversity (D) or system efficiency (Ev), so hours short are not a code finding.",
    ]),
    showcaseTable(CO2_CONTROL_SHEET, "note-m315-rooms", 4, 410, 365, 345, "CO2 BY ROOM, COOLING DESIGN DAY", [
      `Room | Most people | Peak CO2, ppm | Hours above ${ppm(SHOWCASE_CO2_RUN.co2LimitPpm)} ppm`,
      ...rooms.map((r) => `${r.label} | ${r.mostPeople} | ${ppm(r.co2.peakPpm)} | ${r.co2.hoursAboveLimit}`),
    ]),
    {
      type: "create_text_note", itemId: "note-m315-basis", ownerId: CO2_CONTROL_SHEET, at: { x: 45, y: 455 }, width: 345, textSize: 4,
      paragraphs: [
        { runs: [{ text: "HOW IT IS SIMULATED", bold: true }] },
        { runs: [{ text: `EnergyPlus ${RECORDED_CO2_CONTROL.engineVersion} design days with ${SHOWCASE_CO2_RUN.outdoorCo2Ppm} ppm outdoors. Each unit's setpoint, release and airflows are read from its sequence of operation. The ${ppm(SHOWCASE_CO2_RUN.co2LimitPpm)} ppm line is this study's own, not a code limit.` }] },
        { runs: [{ text: "RTU-1's sensor is not in the conference room, so it does not see the room's peak. Place the sensor where the people are, or give the conference room its own control." }] },
        { runs: [{ text: "A script runs one with thermal.runEnergyPlus(ctx, { hvacMode: \"auto\", ventilation: { outdoorCo2Ppm }, writeback: true }) and draws it with thermal.placeVentilationChart. The charts follow the last saved run. The tables are from the recorded one." }] },
      ],
    },
  ];
}

/** Add at the end of the build: a change after it puts the results out of date. */
export function showcaseCo2Control(model: ModelState): readonly Command[] {
  const { engineVersion, ranAt, units, rooms, ...head } = RECORDED_CO2_CONTROL;
  const { watchedElementIds } = compileModelToEpJson(model, { hvacMode: "auto", ventilation: SHOWCASE_CO2_RUN });
  const ventilation = {
    ...head, contaminant: null,
    units: units.map((u) => ({ ...u, equipmentId: asElementId(u.equipmentId), sensor: { ...u.sensor, worstRoomId: asElementId(u.sensor.worstRoomId) } })) as VentilationResult["units"],
    rooms: rooms.map((r) => ({ ...r, spaceId: asElementId(r.spaceId) })),
  };
  return ventilationCommands(model, { status: "succeeded", engineVersion, watchedElementIds, ventilation }, { ranAt });
}
