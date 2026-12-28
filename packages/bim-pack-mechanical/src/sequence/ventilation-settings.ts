// SPDX-License-Identifier: Apache-2.0
import { asElementId, spaceOf, type BimElement } from "@permitzip/bim-kernel";
import { CFM_TO_M3S, type OccupantDiversityReader, type SequenceVentilationReader } from "@permitzip/bim-pack-thermal";
import type { ResolvedControlPoint } from "../controls/resolve";
import { storedOccupantDiversity } from "../fields/ventilation-inputs";
import { SETTINGS, unitNames } from "./aliases";
import { unitControlSettings } from "./control-settings";
import { setpointIn } from "./setpoint-number";
import { unitFactsOf, unitPointsOf } from "./unit";

/**
 * The CO2 control a unit's sequence of operation sets, for its energy model:
 * the same setpoint, release and airflow the sequence and the points list
 * print. A setting with no number is reported, never filled in.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const SEQUENCE_VENTILATION_READER: SequenceVentilationReader = {
  id: "mechanical.sequence",
  controls: unitControlSettings,
  read(elements: Elements, unitId) {
    const facts = unitFactsOf(elements, unitId);
    if (!facts) return null;
    const points = unitPointsOf(elements, unitId);
    const settings = [SETTINGS.co2sp, SETTINGS.co2rel, SETTINGS.boost].map((s) => ({ name: s.name, point: points.byPurpose.get(s.purpose) }));
    if (settings.every((s) => s.point === undefined)) return null;
    const read = settings.map((s, i) => (s.point && s.point.point.setpoint.trim() !== "" ? setpointIn(s.point.point.setpoint, i === 2 ? "CFM" : "ppm") : null));
    const [setpoint, release, airflow] = read.map((v) => (typeof v === "number" ? v : null));
    const sensor: ResolvedControlPoint | undefined = unitNames(facts, points).zco2;
    const inUnit = sensor?.host?.id === unitId;
    const room = sensor?.host && !inUnit ? spaceOf(elements, sensor.host.id) : undefined;
    return {
      place: inUnit ? "return" : room ? "rooms" : null,
      roomIds: room ? [room.id] : [],
      setpointPpm: setpoint ?? null,
      releasePpm: release ?? null,
      airflowM3PerS: airflow === null || airflow === undefined ? null : airflow * CFM_TO_M3S,
      blank: settings.filter((_, i) => read[i] === null).map((s) => s.name),
      unreadable: settings.flatMap((s, i) => (typeof read[i] === "string" ? [{ name: s.name, problem: read[i] }] : [])),
      recordIds: [...settings.flatMap((s) => (s.point ? [s.point.point.id] : [])), ...(sensor ? [sensor.point.id, ...(sensor.host ? [sensor.host.id] : [])] : [])].map((id) => asElementId(String(id))),
    };
  },
};

/** The diversity stored on a unit (`mechanical.setOccupantDiversity`), for the words on its energy model's result. */
export const OCCUPANT_DIVERSITY_READER: OccupantDiversityReader = {
  id: "mechanical.occupant_diversity",
  read(elements: Elements, unitId) {
    const unit = elements[unitId];
    return unit ? storedOccupantDiversity(unit) : null;
  },
};
