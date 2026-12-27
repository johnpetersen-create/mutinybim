// SPDX-License-Identifier: Apache-2.0

import { bagMeasure, loadAnchorOf, type LoadPointElement, type LoadSaveCheckDef, type ModelState } from "@permitzip/bim-kernel";
import { savedLoadIsQuickEstimate } from "./load-record";

/**
 * Which saved room loads a quick estimate leaves alone. The record's own
 * `basis` and `source` say where it came from:
 *
 * - `calc` with a quick estimate source: an estimate, replaced by the next one.
 * - `calc` with any other `thermal:` source: an EnergyPlus or other solver run.
 * - a `thermal:` source without `calc`: a calculated load a person typed over.
 * - any other cooling or heating load a person or document gave the room.
 *
 * A raw `edit_load_point` that sends only `values` leaves `basis` and `source`
 * as they were, so such a change to an estimate still reads as the estimate.
 */
export type KeptLoadKind = "energyplus" | "calculated" | "typed";

type Elements = ModelState["elements"];

const isThermalRef = (ref: string): boolean => ref.startsWith("thermal:") || ref.startsWith("thermal-loads:");

/** A calculated gain (lighting, equipment, etc.) can share the room and service without being its design-day record. */
export function isCalculatedRoomLoad(load: Partial<Pick<LoadPointElement, "basis" | "source">>): boolean {
  return load.basis === "calc" && load.source?.kind === "calc" && isThermalRef(load.source.ref);
}

const LOAD_NAMES = ["cooling_sensible", "cooling_latent", "cooling_total", "heating_total"].flatMap((name) => [`hvac.${name}`, name]);

/** A cooling or heating load a person or document gave. Another calculation's gain is not one. */
function isTypedRoomLoad(load: LoadPointElement): boolean {
  const calculated = load.source?.kind === "calc" && !(load.basis !== "calc" && isThermalRef(load.source.ref));
  return !calculated && LOAD_NAMES.some((name) => bagMeasure(load.values, name, "thermal_power") !== null);
}

export interface KeptRoomLoad {
  readonly kind: KeptLoadKind;
  readonly loads: readonly LoadPointElement[];
}

/**
 * The loads in one room that a quick estimate must not replace, or null. A
 * typed load beside an earlier estimate is not one: the estimate is updated
 * and the typed load stays as it is. On its own, a typed load is the room's
 * load, and an estimate saved beside it would add to it.
 */
export function roomLoadToKeep(loads: readonly LoadPointElement[]): KeptRoomLoad | null {
  const calculated = loads.filter(isCalculatedRoomLoad);
  const solved = calculated.filter((load) => !savedLoadIsQuickEstimate(load));
  if (solved.length > 0) return { kind: solved.every((load) => load.source?.ref.startsWith("thermal:energyplus")) ? "energyplus" : "calculated", loads: solved };
  if (calculated.length > 0) return null;
  const typed = loads.filter(isTypedRoomLoad);
  return typed.length > 0 ? { kind: "typed", loads: typed } : null;
}

const KIND_WORDS: Readonly<Record<KeptLoadKind, string>> = { energyplus: "EnergyPlus", calculated: "calculated", typed: "typed" };

export function roomName(elements: Elements, spaceId: string): string {
  const space = elements[spaceId];
  return (space?.kind === "space" ? `${space.number ?? ""} ${space.name}`.trim() : "") || spaceId;
}

/** "101 Office keeps its EnergyPlus load." */
export function keptLoadReason(elements: Elements, spaceId: string, kept: KeptRoomLoad): string {
  const n = kept.loads.length;
  return `${roomName(elements, spaceId)} keeps its ${n === 1 ? "" : `${n} `}${KIND_WORDS[kept.kind]} load${n === 1 ? "" : "s"}.`;
}

/** "2 EnergyPlus loads and 1 typed load". */
export function keptLoadCounts(kinds: readonly KeptLoadKind[]): string {
  const parts = (["energyplus", "calculated", "typed"] as const).flatMap((kind) => {
    const n = kinds.filter((k) => k === kind).length;
    return n === 0 ? [] : [`${n} ${KIND_WORDS[kind]} load${n === 1 ? "" : "s"}`];
  });
  return parts.length < 3 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The same rule on the load commands themselves, for a caller that does not plan its save with `thermalLoadTargets`. */
export const ROOM_LOAD_SAVE_CHECK: LoadSaveCheckDef = {
  id: "mechanical.room_load",
  refusal: ({ elements, load, roomLoads }) => {
    const anchor = loadAnchorOf(load);
    if (anchor.kind !== "space" || !savedLoadIsQuickEstimate(load)) return null;
    // An estimate can be updated beside a typed load. A direct edit can
    // instead target that typed load, even when the room has an estimate.
    const previous = elements[load.id];
    const kept: KeptRoomLoad | null = previous?.kind === "load_point" && isTypedRoomLoad(previous)
      ? { kind: "typed", loads: [previous] }
      : roomLoadToKeep(roomLoads);
    return kept && `${keptLoadReason(elements, anchor.id, kept)} A quick estimate doesn't replace it.`;
  },
};
