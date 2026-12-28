// SPDX-License-Identifier: Apache-2.0
import { pipePositionOn, resolveConnectors, runNeighbours, runNodeElementId, segmentAxisLengthMm, unitSystemOf, type BimElement, type ElementId, type ModelState, type PartInstance, type RunSegment } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn } from "@permitzip/bim-units";
import { z } from "zod";
import { isCheckOrClosingFitting, isClosingDevicePart, isExpansionTankPart, isWaterHeaterPart, POTABLE_KINDS } from "../lint/plumbing";
import { drawnPipeVolumeGal, expansionTankCheck } from "./expansion-tank";

/**
 * One thermal expansion tank against the water it stands for. The water is
 * read from the model: the storage of every heater the tank is piped to, and
 * the hot and return pipe drawn from them. The tank's volume and air charge
 * come from the part. Temperatures and pressures are stated, on the systems
 * or in the call. Nothing is assumed: whatever is missing is named.
 *
 * It also reads what a volume check can't show: a tank cut off from its
 * heater by a check valve, and an air charge that isn't the fill pressure.
 */

/** Allow for gauge precision unless the charge changes whether the tank can take the expansion. */
const CHARGE_SLACK_PSI = 1;

const psi = z.number().finite().min(0).max(1000);
const tempF = z.number().finite().min(32).max(212);
const inputSchema = z.object({
  tank: z.string().trim().min(1),
  maxPressurePsi: psi.optional(),
  fillPressurePsi: psi.optional(),
  prechargePsi: psi.optional(),
  coldF: tempF.optional(),
  hotF: tempF.optional(),
  addedGal: z.number().finite().min(0).max(1_000_000).optional(),
}).strict();

export type ExpansionTankProblem =
  | "not_connected" | "no_heater" | "cut_off" | "heater_volume_missing" | "input_missing" | "input_wrong"
  | "too_small" | "charge_missing" | "charge_not_fill" | "other_tanks";

export interface ExpansionTankReview {
  readonly tank: string;
  readonly mark: string;
  readonly tankGal: number | null;
  /** The air charge used, and where it came from. */
  readonly prechargePsi: number | null;
  readonly prechargeFrom: "call" | "part" | "type" | null;
  readonly heaters: readonly { readonly id: string; readonly mark: string; readonly storageGal: number | null }[];
  /** Hot and return pipe drawn from those heaters. */
  readonly pipes: readonly { readonly systemId: string; readonly name: string; readonly gal: number }[];
  readonly addedGal: number;
  /** All the water that heats up. Null while a heater's storage is unknown. */
  readonly heatedGal: number | null;
  readonly coldF: number | null;
  readonly hotF: number | null;
  readonly fillPressurePsi: number | null;
  readonly maxPressurePsi: number | null;
  readonly expansionGal: number | null;
  /** The smallest tank that takes it when charged to the fill pressure. */
  readonly requiredGal: number | null;
  /** The same with the charge the tank has now. Null when it is unknown, or so high that the tank takes no water. */
  readonly requiredAsChargedGal: number | null;
  /** By volume, as charged now. "not_known" while anything is missing. */
  readonly status: "enough" | "too_small" | "not_known";
  readonly problems: readonly { readonly problem: ExpansionTankProblem; readonly elementIds: readonly string[]; readonly message: string }[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "The tank's pressure and temperature ratings, and how much water its diaphragm can take. Use the maker's data.",
  "That the most pressure given is below the relief valve's setting.",
  "Cold water piping. It is taken not to heat up.",
  "Pipe that isn't drawn. Add its water as addedGal.",
] as const;

type Elements = ModelState["elements"];
type Said = { readonly value: number; readonly from: "part" | "type" } | null;

function numberOf(elements: Elements, part: PartInstance, key: string): Said {
  const own = part.values[key];
  if (own !== undefined) return typeof own === "number" && Number.isFinite(own) ? { value: own, from: "part" } : null;
  const type = elements[part.typeId];
  const shared = type?.kind === "part_type" ? type.definition.typeValues[key] : undefined;
  return typeof shared === "number" && Number.isFinite(shared) ? { value: shared, from: "type" } : null;
}

/** A tankless heater holds next to no water. Any other heater has to say how much. */
function storageOf(elements: Elements, part: PartInstance): number | null {
  const stated = numberOf(elements, part, "capacity_gal");
  if (stated && stated.value !== 0) return stated.value > 0 ? stated.value : null;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const kind = part.values.heater_kind ?? type.definition.typeValues.heater_kind;
  return (typeof kind === "string" && /tankless/i.test(kind)) || /\b(tankless|instantaneous)\b/i.test(`${type.definition.familyName} ${type.definition.typeName}`) ? 0 : null;
}

interface Reached { readonly parts: Map<string, PartInstance>; readonly runs: Set<string>; readonly systems: Set<string> }

/** How far along a pipe `id` meets it, mm from its start. */
function meetsAt(elements: Elements, pipe: RunSegment, id: string): number {
  return pipePositionOn(elements, pipe, id, segmentAxisLengthMm(pipe));
}

/**
 * What the tank's water touches: along potable pipe, and through valves, accessories and heaters. `past` also crosses
 * check valves. An inline valve sits on a pipe without splitting it, so a pipe is walked piece by piece between them.
 */
function reach(elements: Elements, tank: PartInstance, past: boolean): Reached {
  const parts = new Map<string, PartInstance>([[tank.id, tank]]);
  const runs = new Set<string>();
  const systems = new Set<string>();
  const queue: { readonly id: string; readonly piece: number }[] = [];
  const seen = new Set<string>();
  const isShut = (id: string): boolean => { const f = elements[id]; return f?.kind === "run_fitting" && f.host !== undefined && isCheckOrClosingFitting(elements, f); };
  const pieceOf = (pipe: RunSegment, id: string): number => { const at = meetsAt(elements, pipe, id); return past ? 0 : pipe.branches.filter((b) => isShut(b) && meetsAt(elements, pipe, b) < at).length; };
  const enter = (node: string, from: string): void => {
    const id = runNodeElementId(node);
    const el = elements[id];
    const piece = el?.kind === "run_segment" ? pieceOf(el, from) : 0;
    if (seen.has(`${id}|${piece}`)) return;
    seen.add(`${id}|${piece}`);
    queue.push({ id, piece });
  };
  const through = (part: PartInstance): void => {
    const type = elements[part.typeId];
    if (type?.kind !== "part_type") return;
    for (const c of resolveConnectors(type.definition, part.values)) if (c.domain === "pipe" && POTABLE_KINDS.has(c.systemKind)) for (const n of runNeighbours(elements, `${part.id}#${c.id}`)) enter(n, part.id);
  };
  seen.add(`${tank.id}|0`);
  through(tank);
  for (const next of queue) {
    const el = elements[next.id];
    if (el?.kind === "part") {
      parts.set(el.id, el);
      const type = elements[el.typeId];
      if (type?.kind !== "part_type" || (!past && isClosingDevicePart(elements, el))) continue;
      if (type.definition.category === "pipe_accessory" || isWaterHeaterPart(elements, el, type.definition)) through(el);
    } else if (el?.kind === "run_segment" || el?.kind === "run_fitting") {
      const system = elements[el.systemId];
      if (system?.kind !== "mep_system" || !POTABLE_KINDS.has(system.systemKind)) continue;
      runs.add(el.id);
      systems.add(system.id);
      if (el.kind === "run_fitting" && !past && isCheckOrClosingFitting(elements, el)) continue;
      // A return tees off the hot supply under its own system ID. Only follow potable services.
      for (const n of runNeighbours(elements, el.id, { acrossSystems: true })) {
        if (el.kind !== "run_segment" || pieceOf(el, runNodeElementId(n)) === next.piece) enter(n, el.id);
      }
    }
  }
  return { parts, runs, systems };
}

function heatersIn(elements: Elements, reached: Reached): PartInstance[] {
  return [...reached.parts.values()].filter((p) => { const t = elements[p.typeId]; return t?.kind === "part_type" && isWaterHeaterPart(elements, p, t.definition); });
}

const nameOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark !== "" ? el.mark : el.id);
const names = (els: readonly BimElement[]): string => els.map(nameOf).join(", ");

/** Read one expansion tank. `refused` says what the call got wrong; everything about the tank itself is in `problems`. */
export function reviewExpansionTank(model: ModelState, input: unknown, scope?: PackReadScope): ExpansionTankReview | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { refused: "Name the tank. Pressures are psi of 0 or more, coldF and hotF are °F from 32 to 212, and addedGal is gallons of 0 or more." };
  if (scope && !["part", "part_type", "run_segment", "run_fitting", "mep_system"].every((k) => scope.holdsAll(k)))
    return { refused: "This follows the pipe from the tank to its heaters, so read it all: add part, part_type, run_segment, run_fitting and mep_system to reads.kinds." };
  const { elements } = model;
  const { addedGal = 0, ...said } = parsed.data;
  const tank = elements[said.tank];
  if (tank?.kind !== "part" || !isExpansionTankPart(elements, tank)) return { refused: `${said.tank} is not an expansion tank in this read.` };

  const problems: { problem: ExpansionTankProblem; elementIds: readonly string[]; message: string }[] = [];
  const say = (problem: ExpansionTankProblem, els: readonly { readonly id: string }[], message: string): void => { problems.push({ problem, elementIds: els.map((e) => e.id), message }); };
  const mark = nameOf(tank);
  const metric = unitSystemOf(model) === "metric";
  const vol = (gal: number, places = 1): string => (metric ? `${round(measureIn(measure("volume", gal, "gal"), "L"), places)} L` : `${round(gal, places)} gal`);
  const press = (v: number): string => (metric ? `${round(measureIn(measure("pressure", v, "psi"), "kPa"), 0)} kPa` : `${round(v, 1)} psi`);
  const temp = (v: number): string => (metric ? `${round((v - 32) / 1.8, 1)} °C` : `${round(v, 1)} °F`);

  // ---- the water it stands for
  const near = reach(elements, tank, false);
  const far = reach(elements, tank, true);
  const heaters = heatersIn(elements, far).sort((a, b) => nameOf(a).localeCompare(nameOf(b), "en", { numeric: true }) || a.id.localeCompare(b.id));
  const cutOff = heaters.filter((h) => !near.parts.has(h.id));
  if (near.runs.size === 0) say("not_connected", [tank], `${mark} isn't on any water pipe.`);
  else if (heaters.length === 0) say("no_heater", [tank], `No water heater is on ${mark}'s pipe, so there is no heated water to read.`);
  if (cutOff.length > 0) say("cut_off", [tank, ...cutOff], `A check valve, backflow preventer or pressure reducing valve is between ${mark} and ${names(cutOff)}. Water that expands there can't reach the tank.`);
  const others = [...near.parts.values()].filter((p) => p.id !== tank.id && isExpansionTankPart(elements, p));
  if (others.length > 0) say("other_tanks", others, `${names(others)} ${others.length === 1 ? "is" : "are"} on the same water. This reads ${mark} as if it took all of it.`);
  const stored = heaters.map((h) => ({ id: h.id, mark: nameOf(h), storageGal: storageOf(elements, h) }));
  const unknown = heaters.filter((_, i) => stored[i]?.storageGal === null);
  if (unknown.length > 0) say("heater_volume_missing", unknown, `${names(unknown)}: add the storage volume (capacity_gal).`);
  // The inlet side of a recirculation pump can have a different system ID from its outlet at the heater.
  const hot = [...far.systems].filter((id) => {
    const s = elements[id];
    return s?.kind === "mep_system" && (s.systemKind === "domestic_hot_water" || s.systemKind === "domestic_hot_water_return");
  }).sort();
  const pipes = hot.map((systemId) => { const s = elements[systemId]; return { systemId, name: s?.kind === "mep_system" ? s.name : systemId, gal: drawnPipeVolumeGal(elements, systemId, far.runs) }; });
  const heatedGal = heaters.length === 0 || unknown.length > 0 ? null : stored.reduce((t, h) => t + (h.storageGal ?? 0), 0) + pipes.reduce((t, p) => t + p.gal, 0) + addedGal;

  // ---- what the systems state, unless the call does
  const designOf = (kind: string, key: "waterTempF" | "supplyPressurePsi"): number | null => {
    const stated = [...far.systems].flatMap((id) => { const s = elements[id]; const v = s?.kind === "mep_system" && s.systemKind === kind ? s.design?.pipe?.[key] : undefined; return v === undefined ? [] : [v]; });
    return stated.length === 0 ? null : key === "waterTempF" && kind === "domestic_cold_water" ? Math.min(...stated) : Math.max(...stated);
  };
  const coldF = said.coldF ?? designOf("domestic_cold_water", "waterTempF");
  const hotF = said.hotF ?? designOf("domestic_hot_water", "waterTempF");
  const fill = said.fillPressurePsi ?? designOf("domestic_cold_water", "supplyPressurePsi");
  const max = said.maxPressurePsi ?? null;
  const volume = numberOf(elements, tank, "volume_gal");
  const tankGal = volume && volume.value > 0 ? volume.value : null;
  const partCharge = numberOf(elements, tank, "precharge_psi");
  const charge = said.prechargePsi !== undefined ? { value: said.prechargePsi, from: "call" as const } : partCharge && psi.safeParse(partCharge.value).success ? partCharge : null;

  // ---- the tank
  const given = { systemGal: heatedGal, coldF, hotF, fillPsi: fill, maxPsi: max, tankGal };
  const atFill = expansionTankCheck(given);
  if (atFill.kind === "needs_input") {
    // An unknown volume always has its own message above.
    const missing = atFill.missing.filter((m) => m !== "the system volume");
    if (atFill.missing.length === 0) say("input_wrong", [tank], `${atFill.message}.`);
    else if (missing.length > 0) say("input_missing", [tank], `Can't check ${mark}'s volume yet: add ${missing.join(", ")}.`);
  }
  const checked = atFill.kind === "checked" ? atFill : null;
  const asCharged = checked && charge ? expansionTankCheck({ ...given, prechargePsi: charge.value }) : null;
  const required = asCharged?.kind === "checked" ? asCharged.requiredGal : null;
  const assumed = said.fillPressurePsi === undefined && fill !== null;
  if (!charge) say("charge_missing", [tank], `${mark} needs a valid air charge (precharge_psi) with the tank empty of water.`);
  if (checked && !checked.ok) say("too_small", [tank], `${mark} is ${vol(checked.tankGal)}. ${vol(heatedGal ?? 0)} heated from ${temp(coldF ?? 0)} to ${temp(hotF ?? 0)} grows ${vol(checked.expansionGal, 2)}, and that needs a tank of ${vol(checked.requiredGal)} or more, charged to ${press(fill ?? 0)}.`);
  const enoughAsCharged = asCharged?.kind === "checked" && asCharged.ok;
  if (charge && fill !== null && (Math.abs(charge.value - fill) > CHARGE_SLACK_PSI || (checked?.ok && !enoughAsCharged))) {
    let effect = "";
    if (checked && required === null) {
      effect = " Charged like that it takes no water before the most pressure is passed.";
    } else if (checked && required !== null) {
      if (checked.ok && !enoughAsCharged) {
        // A small shortfall can round both volumes to the same tenth, even the same hundredth.
        const installed = vol(checked.tankGal);
        const needs = vol(required) === installed ? vol(required, 2) : vol(required);
        effect = needs === installed
          ? ` Charged like that the ${installed} tank is too small, even though the rounded volumes agree.`
          : ` Charged like that it would need ${needs}, and it is ${installed}.`;
      } else {
        effect = ` Charged like that it needs ${vol(required)} instead of ${vol(checked.requiredGal)}.`;
      }
    }
    say("charge_not_fill", [tank], `${mark} is charged to ${press(charge.value)}${charge.from === "type" ? " (its library type's figure)" : ""}. ${assumed ? "The calculation assumes a supply of" : "The cold fill is"} ${press(fill)}. Verify cold static pressure at the tank before matching the charge.${effect}`);
  }
  const status = !checked || !charge || heaters.length === 0 || cutOff.length > 0 ? "not_known" : enoughAsCharged ? "enough" : "too_small";

  return {
    tank: tank.id, mark, tankGal, prechargePsi: charge?.value ?? null, prechargeFrom: charge?.from ?? null,
    heaters: stored, pipes, addedGal, heatedGal, coldF, hotF, fillPressurePsi: fill, maxPressurePsi: max,
    expansionGal: checked?.expansionGal ?? null, requiredGal: checked?.requiredGal ?? null, requiredAsChargedGal: required,
    status, problems,
    notChecked: assumed ? ["Supply pressure stands in for cold static pressure at the tank. Verify elevation and regulators or enter fillPressurePsi.", ...NOT_CHECKED] : NOT_CHECKED,
  };
}

/** What a sheet that prints this read must watch: the tank, everything its water reaches, and the types and systems behind it. */
export function expansionTankReads(model: ModelState, review: ExpansionTankReview): readonly ElementId[] {
  const { elements } = model;
  const tank = elements[review.tank];
  if (tank?.kind !== "part") return [];
  const far = reach(elements, tank, true);
  const out = new Set<string>([...far.runs, ...far.systems]);
  for (const part of far.parts.values()) { out.add(part.id); out.add(part.typeId); }
  return [...out].filter((id) => elements[id] !== undefined) as ElementId[];
}
