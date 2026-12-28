// SPDX-License-Identifier: Apache-2.0
import { asElementId, type Command, type ModelState } from "@permitzip/bim-kernel";
import { compileModelToEpJson, roomCapacitanceOf, STAGED_UNIT_CHART_ID, stagedModeLabel, stagedUnitCommands, type StagedUnitChartShows, type StagedUnitResult } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { RECORDED_STAGED_UNIT } from "./showcase-staged-unit.recorded";
import { showcaseTable } from "./showcase-table";

/**
 * M-319: RTU-81 run in whole compressor stages, the way its sequence of
 * operation says, from its published cooling and reheat tables.
 *
 * The Showcase is built without EnergyPlus, so the numbers are from a recorded
 * run of this same model, saved the way a run with its results saved leaves
 * them. The energyplus-staged-units test runs the real program and fails when
 * the recording no longer matches. Run it with RECORD_SHOWCASE_ENERGY=1 to
 * record again.
 */
/** A recorded day: ids are plain text in the file. */
export type RecordedStagedDay = Omit<StagedUnitResult, "equipmentId" | "rooms"> & { readonly equipmentId: string; readonly rooms: readonly (Omit<StagedUnitResult["rooms"][number], "spaceId"> & { readonly spaceId: string })[] };

export const STAGED_UNIT_SHEET = "sheet-m319";
export const RECORDED_STAGED_MARK = "RTU-81";
const NAMES = ["Hot day", "Humid day", "Cold day"] as const;

const F = (c: number): string => convert(c, "degC", "degF").toFixed(1);
const cfm = (m3PerS: number): string => Math.round(convert(m3PerS, "m3/s", "cfm")).toLocaleString("en-US");
const time = (minutes: number | null | undefined): string => (minutes == null ? "-" : `${minutes} min`);
const hours = (h: number | undefined): string => (h ? h.toFixed(1) : "-");

const recordedDays = (): readonly StagedUnitResult[] =>
  RECORDED_STAGED_UNIT.days.map((d) => ({ ...d, equipmentId: asElementId(d.equipmentId), rooms: d.rooms.map((r) => ({ ...r, spaceId: asElementId(r.spaceId) })) }));

export function showcaseStagedUnitSheet(): readonly Command[] {
  const days = recordedDays();
  const [first] = days;
  if (!first) return [];
  const chart = (show: StagedUnitChartShows, x: number, y: number, designDay: string): Command => ({
    type: "add_drawing_item", itemId: `fig-m319-${show}`, ownerId: STAGED_UNIT_SHEET, shape: "figure",
    points: [{ x, y }, { x: x + 345, y: y + 150 }],
    figure: { kind: "chart", chart: STAGED_UNIT_CHART_ID, params: { unit: first.equipmentId, show, designDay } },
  });
  // The saved result names a design day by its id alone.
  const humid = (days[1] ?? first).designDay.split(" - ")[0] ?? "";
  const modes = [...new Set(days.flatMap((d) => Object.keys(d.hoursByMode)))].sort();
  const row = (label: string, value: (d: StagedUnitResult) => string): string => `${label} | ${days.map(value).join(" | ")}`;
  const heads = days.map((_, i) => NAMES[i] ?? `Day ${i + 1}`).join(" | ");
  const compressors = first.compressors.map((c) => c.stage);
  const of = (d: StagedUnitResult, stage: number) => d.compressors.find((c) => c.stage === stage);
  const room = (d: StagedUnitResult) => d.rooms[0];
  const held = first.rooms[0] ? roomCapacitanceOf(first.roomCapacitance, first.rooms[0].spaceId) : first.roomCapacitance;
  return [
    { type: "create_sheet", sheetId: STAGED_UNIT_SHEET, number: "M-319", name: "RTU-81 IN WHOLE COMPRESSOR STAGES", discipline: "mechanical", group: "Mechanical", sortOrder: 429 },
    chart("modes", 45, 40, humid), chart("humidity", 45, 200, humid), chart("temperature", 45, 360, humid),
    showcaseTable(STAGED_UNIT_SHEET, "note-m319-modes", 4, 415, 40, 345, "HOURS IN EACH MODE", [`Mode | ${heads}`, ...modes.map((id) => row(stagedModeLabel(id), (d) => hours(d.hoursByMode[id])))]),
    showcaseTable(STAGED_UNIT_SHEET, "note-m319-compressors", 4, 415, 145, 345, "COMPRESSORS", [
      `Compressor stage | ${heads}`,
      ...compressors.flatMap((stage) => [
        row(`Stage ${stage}, starts an hour`, (d) => hours(of(d, stage)?.startsPerHour)),
        row(`Stage ${stage}, shortest run`, (d) => time(of(d, stage)?.shortestRunMinutes)),
        row(`Stage ${stage}, shortest off`, (d) => time(of(d, stage)?.shortestOffMinutes)),
      ]),
    ]),
    showcaseTable(STAGED_UNIT_SHEET, "note-m319-room", 4, 415, 235, 345, `ROOM ${first.controlRoom} AND OUTDOOR AIR`, [
      `Result | ${heads}`,
      row("Room, °F", (d) => { const r = room(d); return r ? `${F(r.temperatureC.least)} to ${F(r.temperatureC.most)}` : "-"; }),
      row("Room, % RH", (d) => { const r = room(d); return r ? `${r.relativeHumidityPct.least} to ${r.relativeHumidityPct.most}` : "-"; }),
      row("Hours above the cooling setpoint", (d) => hours(room(d)?.coolingUnmetHours)),
      row("Hours below the heating setpoint", (d) => hours(room(d)?.heatingUnmetHours)),
      row("Coldest supply air, °F", (d) => (d.supplyAirC ? F(d.supplyAirC.least) : "-")),
      row("Outdoor air, cfm", (d) => (d.outdoorAir ? [...new Set([cfm(d.outdoorAir.leastM3PerS), cfm(d.outdoorAir.mostM3PerS)])].join(" to ") : "-")),
      row("Outdoor air its room needs, cfm", (d) => (d.outdoorAir?.needM3PerS != null ? cfm(d.outdoorAir.needM3PerS) : "-")),
      row("Hours held at a table's edge", (d) => hours(d.heldAtTableEdge.hours)),
    ]),
    {
      type: "create_text_note", itemId: "note-m319-basis", ownerId: STAGED_UNIT_SHEET, at: { x: 415, y: 345 }, width: 345, textSize: 4,
      paragraphs: [
        { runs: [{ text: "HOW IT IS SIMULATED", bold: true }] },
        { runs: [{ text: `EnergyPlus ${RECORDED_STAGED_UNIT.engineVersion} design days in one-minute steps. A stage is on or off, at its own airflow and at the capacity of the unit's published table (M-308). Times and differentials are from its sequence of operation (BA-201).` }] },
        { runs: [{ text: "Free cooling comes first. A cooling call in a humid room runs subcooling. The unit's subcooling table is for stage 2, so both compressors run for it, at stage 2 airflow, even when stage 1 could cool the room. With no cooling call, hot gas reheat dries the room." }] },
        { runs: [{ text: `Furniture and finishes store heat and moisture. The room holds ${held.heat.multiple} times the heat of its air and ${held.moisture.multiple} times the moisture, ${held.heat.source === "stated" ? held.heat.from : "the least published for furnished rooms (LBNL 2017; EPA 2001 in NREL/TP-5500-57441)"}. Compressor starts depend on it. Set your own with roomCapacitance.` }] },
        { runs: [{ text: "A room is counted above its cooling setpoint from 0.4 °F past it. Stage 2 waits for 2 °F, so many of these hours are the sequence's own." }] },
        { runs: [{ text: "Not in the run: start-up loss, water drying off the coil into the room, and a supply air low limit in free cooling. The unit states no heating output, so EnergyPlus sized its heating coil." }] },
        { runs: [{ text: "Break room 219B is on the unit's zone with only an exhaust grille, so it gets no supply air and no share of a stage's airflow. Its exhaust and the transfer air into it are not in the run." }] },
        { runs: [{ text: "A script runs one with thermal.runEnergyPlus(ctx, { hvacMode: \"auto\", stagedUnits: [\"RTU-81\"], writeback: true }). The charts follow the last saved run. The tables are from the recorded one. A screening check: compare it with the unit's trend data." }] },
      ],
    },
  ];
}

/** Add at the end of the build: a change after it puts the results out of date. */
export function showcaseStagedUnit(model: ModelState): readonly Command[] {
  const { engineVersion, ranAt, timestepsPerHour } = RECORDED_STAGED_UNIT;
  const { watchedElementIds } = compileModelToEpJson(model, { hvacMode: "auto", stagedUnits: [RECORDED_STAGED_MARK] });
  return stagedUnitCommands(model, { status: "succeeded", engineVersion, watchedElementIds, stagedUnits: { timestepsPerHour, units: recordedDays(), notes: [] } }, { ranAt });
}
