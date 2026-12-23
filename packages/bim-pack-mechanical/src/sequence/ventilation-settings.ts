// SPDX-License-Identifier: Apache-2.0
import { asElementId, spaceOf, type BimElement } from "@permitzip/bim-kernel";
import { CFM_TO_M3S, type SequenceVentilationReader } from "@permitzip/bim-pack-thermal";
import type { ResolvedControlPoint } from "../controls/resolve";
import { SETTINGS, unitNames } from "./aliases";
import { unitFactsOf, unitPointsOf } from "./unit";

/**
 * The CO2 control a unit's sequence of operation sets, for its energy model:
 * the same setpoint, release and airflow the sequence and the points list
 * print. A setting with no number is reported, never filled in.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** "1,100", "1100 ppm" or "700 CFM" as a number. */
export function settingNumber(value: string, unit: RegExp): number | null {
  const bare = value.replace(/,/g, "").replace(unit, "").trim();
  const n = bare === "" ? Number.NaN : Number(bare);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const SEQUENCE_VENTILATION_READER: SequenceVentilationReader = {
  id: "mechanical.sequence",
  read(elements: Elements, unitId) {
    const facts = unitFactsOf(elements, unitId);
    if (!facts) return null;
    const points = unitPointsOf(elements, unitId);
    const settings = [SETTINGS.co2sp, SETTINGS.co2rel, SETTINGS.boost].map((s) => ({ name: s.name, point: points.byPurpose.get(s.purpose) }));
    if (settings.every((s) => s.point === undefined)) return null;
    const [setpoint, release, airflow] = settings.map((s, i) => (s.point ? settingNumber(s.point.point.setpoint, i === 2 ? /\s*cfm$/i : /\s*ppm$/i) : null));
    const sensor: ResolvedControlPoint | undefined = unitNames(facts, points).zco2;
    const inUnit = sensor?.host?.id === unitId;
    const room = sensor?.host && !inUnit ? spaceOf(elements, sensor.host.id) : undefined;
    return {
      place: inUnit ? "return" : room ? "rooms" : null,
      roomIds: room ? [room.id] : [],
      setpointPpm: setpoint ?? null,
      releasePpm: release ?? null,
      airflowM3PerS: airflow === null || airflow === undefined ? null : airflow * CFM_TO_M3S,
      blank: settings.filter((_, i) => [setpoint, release, airflow][i] === null).map((s) => s.name),
      recordIds: [...settings.flatMap((s) => (s.point ? [s.point.point.id] : [])), ...(sensor ? [sensor.point.id, ...(sensor.host ? [sensor.host.id] : [])] : [])].map((id) => asElementId(String(id))),
    };
  },
};
