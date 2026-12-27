// SPDX-License-Identifier: Apache-2.0

import {
  asElementId,
  canonicalJson,
  isKnownLoadService,
  mergeBags,
  setBagChannel,
  type Command,
  type ElementId,
  type LoadPointElement,
  type LoadService,
  type LoadSource,
  type ModelState,
  type QuantityBag,
  type TypedCustomChannel,
} from "@permitzip/bim-kernel";
import { convert, measure } from "@permitzip/bim-units";
import {
  thermalLoadBasisOf,
  type SolvedThermalSpaceLoadResult,
  type ThermalSolveResult,
  type ThermalSpaceLoadResult,
} from "./solver/types";
import { savedLoadIsQuickEstimate, setAirflowBasis, setThermalPower, type SavedAirflowBasis } from "./load-record";
import { isCalculatedRoomLoad, keptLoadReason, roomLoadToKeep, type KeptLoadKind } from "./saved-loads";

/**
 * Deterministic `load_point` writeback for calculated thermal loads
 * (permitzip/mutinybim#306).
 *
 * Emits kernel `create_load` / `edit_load_point` commands anchored to each
 * solved space (`basis: "calc"`, `source: { kind: "calc", ref: "thermal:<engine>:<fingerprint>" }`)
 * carrying typed unit-checked HVAC load channels (`hvac.cooling_sensible`,
 * `hvac.cooling_latent`, `hvac.cooling_total`, `hvac.heating_total`,
 * `hvac.supply_airflow`) plus standard `cfm` on the `QuantityBag`. When the
 * solver says how it sized the airflow, the room's own loads and the assumed
 * supply air differences are saved with it (`THERMAL_AIRFLOW_CHANNELS`).
 *
 * A space's load record is the coil-side load: the room plus its design
 * outdoor air, sensible and latent. Only a result that holds all of it is
 * written. A room-only result, or one whose latent load the solver did not
 * report, is refused with a reason (`planThermalLoadWriteback(...).skipped`):
 * writing it would replace a record with a smaller load under the same name.
 */

export const THERMAL_WRITEBACK_CHANNELS = {
  coolingSensible: { name: "hvac.cooling_sensible", kind: "thermal_power", unit: "W", add: "sum" },
  coolingLatent: { name: "hvac.cooling_latent", kind: "thermal_power", unit: "W", add: "sum" },
  coolingTotal: { name: "hvac.cooling_total", kind: "thermal_power", unit: "W", add: "sum" },
  heatingTotal: { name: "hvac.heating_total", kind: "thermal_power", unit: "W", add: "sum" },
  supplyAirflow: { name: "hvac.supply_airflow", kind: "flow_air", unit: "m3/s", add: "sum" },
} as const satisfies Readonly<Record<string, TypedCustomChannel>>;

export type ThermalWritebackChannelKey = keyof typeof THERMAL_WRITEBACK_CHANNELS;

export interface ThermalWritebackOptions {
  /** Override the load service written to each load point (defaults to `"heat_gain"` when registered, else omitted). */
  readonly service?: LoadService;
  /** Override the deterministic load_point id prefix (default `"lp:thermal:"`). */
  readonly idPrefix?: string;
  /** Let a quick estimate replace EnergyPlus and typed loads. Default false: those rooms keep theirs and are listed in `skipped`. */
  readonly replaceSavedLoads?: boolean;
}

/** Deterministic `load_point` id for a space's calculated thermal loads. */
export function thermalLoadPointId(spaceId: ElementId, idPrefix = "lp:thermal:"): ElementId {
  return asElementId(`${idPrefix}${spaceId}`);
}

type ThermalTarget =
  | { readonly id: ElementId; readonly existing?: LoadPointElement; readonly replaces?: KeptLoadKind }
  /** `keptLoad`: the room keeps the load it has, because a quick estimate doesn't replace it. */
  | { readonly reason: string; readonly keptLoad?: KeptLoadKind };

export interface ThermalLoadTargetOptions {
  readonly idPrefix?: string;
  /** Let a quick estimate replace EnergyPlus and typed loads. Default false: those rooms keep theirs. */
  readonly replaceSavedLoads?: boolean;
}

/**
 * Match by calculation source and room, independent of the tool that wrote the
 * record. Never edit a different room just because its ID matches the template.
 * Reserve new IDs throughout a batch, including when a manual record owns one.
 * `source` is what the caller will save: a quick estimate leaves a room's
 * EnergyPlus or typed load alone unless `replaceSavedLoads` is set.
 */
export function thermalLoadTargets(model: ModelState, opts: ThermalLoadTargetOptions = {}): (spaceId: ElementId, source: LoadSource) => ThermalTarget {
  const bySpace = new Map<ElementId, LoadPointElement[]>();
  for (const el of Object.values(model.elements)) {
    if (el.kind !== "load_point" || el.anchor?.kind !== "space") continue;
    const loads = bySpace.get(el.anchor.id);
    if (loads) loads.push(el);
    else bySpace.set(el.anchor.id, [el]);
  }
  const reserved = new Set<ElementId>();
  const requested = new Set<ElementId>();
  return (spaceId, source) => {
    if (requested.has(spaceId)) return { reason: `Room ${spaceId} appears more than once in this calculation.` };
    requested.add(spaceId);
    const loads = bySpace.get(spaceId) ?? [];
    const calculated = loads.filter(isCalculatedRoomLoad);
    if (calculated.length > 1) return { reason: `Room ${spaceId} has multiple calculated thermal load records. Reconcile them before saving.` };
    const kept = savedLoadIsQuickEstimate({ basis: "calc", source }) ? roomLoadToKeep(loads) : null;
    if (kept) {
      const reason = keptLoadReason(model.elements, spaceId, kept);
      const [only] = kept.loads;
      if (!opts.replaceSavedLoads) return { reason, keptLoad: kept.kind };
      if (kept.loads.length > 1 || !only) return { reason: `${reason} Combine them or remove them before you replace them with an estimate.`, keptLoad: kept.kind };
      if (only.rates || only.count !== undefined) return { reason: `${reason} It is a rate, not a load. Remove it before you replace it with an estimate.`, keptLoad: kept.kind };
      return { id: only.id, existing: only, replaces: kept.kind };
    }
    const [existing] = calculated;
    if (existing) return { id: existing.id, existing };
    const base = thermalLoadPointId(spaceId, opts.idPrefix);
    let id = base;
    for (let n = 2; model.elements[id] || reserved.has(id); n++) id = asElementId(`${base}:${n}`);
    reserved.add(id);
    return { id };
  };
}

function round2(v: number): number {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

/** What a room's load record holds: its coil loads, its airflow and, when known, how the airflow was sized. */
export type RoomLoadRecord = Pick<SolvedThermalSpaceLoadResult, "coolingSensibleW" | "coolingLatentW" | "coolingTotalW" | "heatingTotalW" | "supplyAirflowM3PerS"> & {
  readonly airflowBasis?: SavedAirflowBasis;
};

/** A saved value holds at most this many of its unit, so a larger load is saved in kW. */
const MAX_SAVED_VALUE = 1_000_000;

/**
 * The values of a room's calculated load record. Every tool that saves room
 * loads writes these same channels: an edit merges by name, so a tool with its
 * own names would leave the last tool's loads in place for every reader.
 */
export function thermalLoadBag(room: RoomLoadRecord): QuantityBag {
  const airflow = Math.max(0, room.supplyAirflowM3PerS);
  let bag: QuantityBag = { cfm: Math.min(MAX_SAVED_VALUE, round2(convert(airflow, "m3/s", "cfm"))) };
  const load = (channel: TypedCustomChannel, watts: number): void => {
    bag = setThermalPower(bag, channel, watts);
  };
  load(THERMAL_WRITEBACK_CHANNELS.coolingSensible, room.coolingSensibleW);
  load(THERMAL_WRITEBACK_CHANNELS.coolingLatent, room.coolingLatentW);
  load(THERMAL_WRITEBACK_CHANNELS.coolingTotal, room.coolingTotalW);
  load(THERMAL_WRITEBACK_CHANNELS.heatingTotal, room.heatingTotalW);
  bag = setBagChannel(bag, THERMAL_WRITEBACK_CHANNELS.supplyAirflow, measure("flow_air", airflow, "m3/s"));
  return room.airflowBasis ? setAirflowBasis(bag, room.airflowBasis) : bag;
}

function buildThermalSource(result: ThermalSolveResult): LoadSource {
  const rawRef = `thermal:${result.engine}:${result.inputFingerprint}`;
  return {
    kind: "calc",
    ref: rawRef.length <= 200 ? rawRef : rawRef.slice(0, 200),
  };
}

function buildSpaceMark(model: ModelState, spaceId: ElementId): string {
  const el = model.elements[spaceId];
  const raw = el?.kind === "space" && el.number ? `TH-${el.number}` : `TH-${spaceId}`;
  return raw.trim().slice(0, 40);
}

function buildSpaceNote(space: SolvedThermalSpaceLoadResult): string {
  const airflow = space.airflowBasis ? `; airflow set by room ${space.airflowBasis.governedBy === "ventilation" ? "outdoor air" : space.airflowBasis.governedBy}` : "";
  const raw = `Peak cooling (${space.peakCoolingConditionId}): ${Math.round(space.coolingTotalW)} W; heating (${space.peakHeatingConditionId}): ${Math.round(space.heatingTotalW)} W; room + outdoor air${airflow}`;
  return raw.slice(0, 200);
}

/** A space the writeback left alone, and why. */
export interface ThermalWritebackSkip {
  readonly spaceId: ElementId;
  readonly reason: string;
  /** Set when the room keeps an EnergyPlus or typed load that a quick estimate would have replaced. */
  readonly keptLoad?: KeptLoadKind;
}

export interface ThermalWritebackPlan {
  readonly commands: readonly Command[];
  /** Spaces whose result was not written: room-only loads, a value the solver did not report, or a saved load the room keeps. */
  readonly skipped: readonly ThermalWritebackSkip[];
}

/**
 * Why a space result cannot be written as its load record, or `null` when it
 * can. The record is the coil-side load, so the result must be one too and
 * must hold a solved latent load.
 */
export function thermalWritebackRefusal(space: ThermalSpaceLoadResult): string | null {
  if (space.coolingLatentW === null || space.coolingTotalW === null) {
    return space.unavailable?.coolingLatentW ?? "The solver did not report a latent cooling load for this space.";
  }
  if (space.outdoorAirM3PerS === null || !Number.isFinite(space.outdoorAirM3PerS) || space.outdoorAirM3PerS < 0) {
    return space.unavailable?.outdoorAirM3PerS ?? "The solver did not report valid design outdoor air for this space.";
  }
  if (![space.coolingSensibleW, space.coolingLatentW, space.coolingTotalW, space.heatingTotalW, space.supplyAirflowM3PerS].every((n) => Number.isFinite(n) && n >= 0)) {
    return "The solver did not report valid room loads and supply airflow.";
  }
  if (thermalLoadBasisOf(space) !== "coil_with_ventilation") {
    return "This result covers the room alone. The saved load must also cover outdoor air.";
  }
  return null;
}

function isWritable(space: ThermalSpaceLoadResult): space is SolvedThermalSpaceLoadResult {
  return thermalWritebackRefusal(space) === null;
}

/** What a caller is about to save on a room's record. A field left out is one the edit doesn't set. */
export interface RoomLoadEdit {
  readonly values: QuantityBag;
  readonly source: LoadSource;
  readonly note: string;
  readonly mark?: string;
  readonly service?: LoadService | undefined;
}

/** True when a record already holds this load. An edit that changes nothing is refused, which would stop the rest of a save. */
export function roomLoadIsSaved(existing: LoadPointElement, next: RoomLoadEdit): boolean {
  if (existing.basis !== "calc") return false;
  if (next.mark !== undefined && existing.mark !== next.mark) return false;
  if (existing.note !== next.note) return false;
  if (next.service !== undefined && existing.service !== next.service) return false;
  if (existing.source?.kind !== next.source.kind || existing.source.ref !== next.source.ref) return false;
  // An edit merges onto the saved values, so channels another tool left there are no difference.
  return canonicalJson(mergeBags(existing.values, next.values)) === canonicalJson(existing.values);
}

/**
 * Plan the writeback of calculated thermal loads onto each space in `model`:
 * deterministic kernel commands (`create_load` for new space load points,
 * `edit_load_point` for updated ones) for every space whose result is a whole
 * coil-side load, and the spaces left alone with the reason for each.
 *
 * Idempotent: re-running with unchanged results emits zero commands so
 * `edit_load_point` never trips its no-op refusal.
 */
export function planThermalLoadWriteback(
  model: ModelState,
  result: ThermalSolveResult,
  opts: ThermalWritebackOptions = {},
): ThermalWritebackPlan {
  if (result.status !== "succeeded" || result.spaces.length === 0) return { commands: [], skipped: [] };

  const targetFor = thermalLoadTargets(model, opts);
  const service: LoadService | undefined =
    opts.service !== undefined ? opts.service : isKnownLoadService("heat_gain") ? "heat_gain" : undefined;
  const source = buildThermalSource(result);

  const sortedSpaces = [...result.spaces].sort((a, b) => (a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0));

  type CreateLoadEntry = Extract<Command, { readonly type: "create_load" }>["loads"][number];
  const toCreate: CreateLoadEntry[] = [];
  const edits: Command[] = [];
  const skipped: ThermalWritebackSkip[] = [];

  for (const [i, space] of sortedSpaces.entries()) {
    const spaceEl = model.elements[space.spaceId];
    if (spaceEl?.kind !== "space") continue;
    // Never choose between conflicting rows for the same room, even when a
    // third-party solver sends them in separate parts of a result.
    if (sortedSpaces[i - 1]?.spaceId === space.spaceId) continue;
    if (sortedSpaces[i + 1]?.spaceId === space.spaceId) {
      skipped.push({ spaceId: space.spaceId, reason: `Room ${space.spaceId} appears more than once in this calculation.` });
      continue;
    }
    if (!isWritable(space)) {
      skipped.push({
        spaceId: space.spaceId,
        reason: thermalWritebackRefusal(space) ?? space.unavailable?.outdoorAirM3PerS ?? "The solver did not report this space's design outdoor air.",
      });
      continue;
    }

    const target = targetFor(space.spaceId, source);
    if ("reason" in target) {
      skipped.push({ spaceId: space.spaceId, ...target });
      continue;
    }
    const { id: loadId, existing } = target;
    const values = thermalLoadBag(space);
    const mark = buildSpaceMark(model, space.spaceId);
    const note = buildSpaceNote(space);

    if (existing?.kind === "load_point") {
      if (roomLoadIsSaved(existing, { values, source, mark, note, service })) continue;
      edits.push({
        type: "edit_load_point",
        loadId,
        values,
        basis: "calc",
        source,
        mark,
        note,
        ...(service !== undefined ? { service } : {}),
        ...(target.replaces ? { replaceSavedLoads: true } : {}),
      });
    } else if (!existing) {
      toCreate.push({
        id: loadId,
        anchor: { kind: "space", id: space.spaceId },
        values,
        basis: "calc",
        source,
        mark,
        note,
        ...(service !== undefined ? { service } : {}),
      });
    }
  }

  const commands: Command[] = [];
  if (toCreate.length > 0) {
    commands.push({
      type: "create_load",
      loads: toCreate,
    });
  }
  commands.push(...edits);
  return { commands, skipped };
}

/**
 * The commands of `planThermalLoadWriteback`: spaces whose result is not a
 * whole coil-side load get no command. Use the plan to tell the person which.
 */
export function buildThermalLoadWritebackCommands(
  model: ModelState,
  result: ThermalSolveResult,
  opts: ThermalWritebackOptions = {},
): readonly Command[] {
  return planThermalLoadWriteback(model, result, opts).commands;
}
