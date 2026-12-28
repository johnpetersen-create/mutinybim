// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind, intakeOf, isLiveElement, linkProblem, measureSelectedSpaceVolume, resolveConnectors, spaceAreaM2, spaceLabel, spacesAtPoint, unitSystemOf,
  type BimElement, type ElementId, type ModelState, type PartInstance, type PartTypeDefinition, type Space,
} from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { combustionConnectors, round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { z } from "zod";
import { isGasFiredPart } from "../lint/plumbing";
import { gasInputOf } from "../routing/pipe/gas-zones";

/**
 * Whether the room a gas appliance stands in gives it enough air to burn: by
 * the volume of the room and those open to it, or by openings to more air.
 * The ratios are in the fuel gas code and are not reproduced here: they are
 * given with their source. An appliance piped to its own air isn't counted.
 */

type Elements = ModelState["elements"];

const SLACK = 1 - 1e-9;

const id = z.string().trim().min(1);
const area = z.object({ kind: z.literal("area"), value: z.number().finite().positive() }).strict();
const volume = z.object({ kind: z.literal("volume"), value: z.number().finite().positive() }).strict();
const power = z.object({ kind: z.literal("flow_gas_energy"), value: z.number().finite().positive() }).strict();
const inputSchema = z.object({
  space: id,
  openTo: z.array(id).max(50).optional(),
  rule: z.object({
    source: z.string().trim().min(1).max(300),
    roomVolume: z.object({ volume, per: power }).strict().optional(),
    opening: z.object({ area, per: power, least: area.optional(), count: z.number().int().min(1).max(20).optional() }).strict().optional(),
  }).strict(),
  openings: z.array(z.object({ id, freeArea: area }).strict()).max(50).optional(),
  leaveOut: z.array(z.object({ id, reason: z.string().trim().min(1).max(300) }).strict()).max(100).optional(),
}).strict();

export type CombustionAirProblem = "input_missing" | "height_missing" | "floor_area_unknown" | "room_too_small" | "opening_too_small" | "too_few_openings" | "free_area_too_big" | "air_pipe_open" | "rule_missing";
export interface CombustionAirAppliance {
  readonly id: string;
  readonly mark: string;
  readonly input: Measure | null;
  /** `room`: it burns the room's air. `own_pipe`: its combustion air is piped to it. `left_out`: by the call. */
  readonly air: "room" | "own_pipe" | "left_out";
  readonly reason: string | null;
}
export interface CombustionAirReview {
  readonly space: string;
  readonly name: string;
  readonly source: string;
  readonly appliances: readonly CombustionAirAppliance[];
  /** Gas input of the appliances that burn the room's air. Null when one is not stated. */
  readonly totalInput: Measure | null;
  readonly roomVolume: Measure | null;
  readonly neededVolume: Measure | null;
  readonly openings: readonly { readonly id: string; readonly mark: string; readonly freeArea: Measure; readonly needed: Measure | null; readonly enough: boolean | null }[];
  readonly byVolume: "enough" | "short" | "not_known" | "not_used";
  readonly byOpenings: "enough" | "short" | "not_known" | "not_used";
  /** Enough when either way is enough. Nothing_to_check when no appliance burns the room's air. */
  readonly status: "enough" | "short" | "not_known" | "nothing_to_check";
  readonly problems: readonly { readonly problem: CombustionAirProblem; readonly elementIds: readonly string[]; readonly message: string }[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "The rule itself. Its ratios are used as given.",
  "How tightly the building is built. A tight one can rule out counting the room's volume.",
  "Where the openings are, such as near the floor and ceiling, and what they open to.",
  "Exhaust fans, dryers and fireplaces that pull air from the same room.",
  "Air an open doorway passes. Name the rooms that count in openTo.",
] as const;

const nameOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark !== "" ? el.mark : el.id);

/** An appliance's combustion air collar, and whether it is piped. Null: it has none and burns the room's air. */
function ownAir(model: ModelState, part: PartInstance, reads: Set<string>): { readonly piped: boolean } | null {
  const { elements } = model;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const { air } = combustionConnectors(resolveConnectors(type.definition, part.values));
  if (air.length === 0) return null;
  // Use the same joint check as routing. A stale or one-sided reference
  // must never remove the appliance from the room's air demand.
  const piped = air.every((id) => {
    const link = part.links?.[id];
    if (!link) return false;
    reads.add(link.elementId);
    const other = elements[link.elementId];
    if (other?.kind !== "run_segment" && other?.kind !== "run_fitting") return false;
    reads.add(other.systemId);
    return !linkProblem(elements, part, id, model.settings);
  });
  return { piped };
}

/** Something that burns gas. A regulator, meter or trap on the gas pipe has a gas connection too, and burns none. */
function burnsGas(part: PartInstance, def: PartTypeDefinition): boolean {
  if (def.category === "pipe_accessory") return false;
  return isGasFiredPart(part, def) || resolveConnectors(def, part.values).some((c) => c.domain === "pipe" && c.systemKind === "propane");
}

function inputMbh(elements: Elements, part: PartInstance): number | null {
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const gas = resolveConnectors(type.definition, part.values).find((c) => c.domain === "pipe" && (c.systemKind === "natural_gas" || c.systemKind === "propane"));
  const read = gasInputOf(elements, part, gas?.id ?? "", {});
  return read.found && Number.isFinite(read.mbh) && read.mbh > 0 ? read.mbh : null;
}

function review(model: ModelState, input: unknown, scope?: PackReadScope): { readonly result: CombustionAirReview; readonly reads: readonly string[] } | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { refused: "Name the space and give rule.source. roomVolume is { volume, per } and opening is { area, per, least, count }, where per is a gas input. Each opening needs its id and freeArea, and each one left out its reason." };
  if (scope && !["space", "room", "part", "part_type"].every((k) => scope.holdsAll(k)))
    return { refused: "This finds every gas appliance in the room, so read them all: add space, room, part and part_type to reads.kinds." };
  const { elements } = model;
  const { rule } = parsed.data;
  const spaces: Space[] = [];
  for (const spaceId of new Set([parsed.data.space, ...(parsed.data.openTo ?? [])])) {
    const el = elements[spaceId];
    if (el?.kind !== "space") return { refused: `${spaceId} is not a space in this read.` };
    if (el.levelId === undefined || spaceAreaM2(elements, el) === null) return { refused: `${spaceLabel(el)} isn't drawn on a level yet, so it has no size.` };
    if (scope && !elements[el.levelId]) return { refused: "Read the level for every selected space. Add level to reads.kinds." };
    spaces.push(el);
  }
  const [space] = spaces;
  if (!space) return { refused: "Name the space." };
  const openings = (parsed.data.openings ?? []).map((o) => ({ ...o, el: elements[o.id] }));
  const counted = new Set<string>();
  for (const o of openings) {
    if (!isLiveElement(o.el)) return { refused: `The opening ${o.id} is not active in this read.` };
    if (counted.has(o.id)) return { refused: `Count opening ${o.id} only once.` };
    if (o.el.kind !== "opening" && !(o.el.kind === "part" && o.el.planned === undefined))
      return { refused: `Use a wall opening or a placed louver for ${o.id}.` };
    if (o.el.kind === "part") {
      const part = o.el;
      const type = elements[part.typeId];
      if (!isLiveElement(type) || type.kind !== "part_type" || burnsGas(part, type.definition) ||
          !resolveConnectors(type.definition, part.values).some((c) => c.domain === "duct" &&
            ["outside_air", "combustion_air", "mechanical.combustion_air"].includes(c.systemKind) &&
            intakeOf(c, part.intakes) === "louver")) return { refused: `Use a placed louver for ${o.id}.` };
    }
    if (!Number.isFinite(measureIn(o.freeArea, "mm2"))) return { refused: `Check the free area units for ${o.id}.` };
    counted.add(o.id);
  }
  const leaveOut = new Map((parsed.data.leaveOut ?? []).map((l) => [l.id, l.reason]));

  const problems: { problem: CombustionAirProblem; elementIds: readonly string[]; message: string }[] = [];
  const say = (problem: CombustionAirProblem, elementIds: readonly string[], message: string): void => { problems.push({ problem, elementIds, message }); };
  const units = unitSystemOf(model);
  const heat = (mbh: number): string => (units === "metric" ? `${round(measureIn(measure("flow_gas_energy", mbh, "MBH"), "kW"), 1)} kW` : `${round(mbh, 1)} MBH`);
  const cubic = (m3: number): string => (units === "metric" ? `${round(m3, 1)} m³` : `${round(measureIn(measure("volume", m3, "m3"), "ft3"), 0).toLocaleString("en-US")} cu ft`);
  // A free area is small: say it in square inches, which is how louvers are sold.
  const free = (mm2: number): string => (units === "metric" ? `${round(mm2 / 100, 0)} cm²` : `${round(mm2 / 645.16, 0)} sq in`);

  // ---- what burns the room's air
  const inside = new Set(spaces.map((s) => s.id));
  const found = elementsOfKind(elements, "part").filter((part) => {
    const type = elements[part.typeId];
    return part.planned === undefined && type?.kind === "part_type" && burnsGas(part, type.definition) && spaces.some((s) => s.levelId === part.levelId) && spacesAtPoint(elements, part.levelId, part.position).some((s) => inside.has(s.id));
  }).sort((a, b) => nameOf(a).localeCompare(nameOf(b), "en", { numeric: true }) || a.id.localeCompare(b.id));
  for (const outId of leaveOut.keys()) if (!found.some((p) => p.id === outId)) return { refused: `${outId} in leaveOut is not a gas appliance in ${spaces.map(spaceLabel).join(" or ")}.` };
  const airReads = new Set<string>();
  const appliances = found.map((part): CombustionAirAppliance => {
    const mbh = inputMbh(elements, part);
    const reason = leaveOut.get(part.id) ?? null;
    const own = reason === null ? ownAir(model, part, airReads) : null;
    if (own && !own.piped) say("air_pipe_open", [part.id], `Check the combustion air connection at ${nameOf(part)}. The room calculation includes this appliance until all intake connections can be verified.`);
    return { id: part.id, mark: nameOf(part), input: mbh === null ? null : measure("flow_gas_energy", mbh, "MBH"), air: reason !== null ? "left_out" : own?.piped ? "own_pipe" : "room", reason };
  });
  const burning = appliances.filter((a) => a.air === "room");
  const silent = burning.filter((a) => a.input === null);
  if (silent.length > 0) say("input_missing", silent.map((a) => a.id), `Add the gas input (input_mbh) of ${silent.map((a) => a.mark).join(", ")}.`);
  const totalMbh = silent.length > 0 ? null : burning.reduce((t, a) => t + (a.input ? measureIn(a.input, "MBH") : 0), 0);

  // ---- the room's volume
  const { volumeM3: roomM3, missingHeight: flat, problems: floorProblems } = measureSelectedSpaceVolume(elements, spaces);
  const floorProblem = floorProblems[0];
  const neededM3 = rule.roomVolume && totalMbh !== null ? (measureIn(rule.roomVolume.volume, "m3") * totalMbh) / measureIn(rule.roomVolume.per, "MBH") : null;
  let [byVolume, byOpenings]: [CombustionAirReview["byVolume"], CombustionAirReview["byOpenings"]] = ["not_used", "not_used"];
  if (rule.roomVolume && burning.length > 0) {
    if (floorProblem) say("floor_area_unknown", spaces.map((s) => s.id), floorProblem);
    if (flat.length > 0) say("height_missing", flat.map((s) => s.id), `Give ${flat.map(spaceLabel).join(" and ")} a ceiling height.`);
    byVolume = roomM3 === null || neededM3 === null ? "not_known" : roomM3 >= neededM3 * SLACK ? "enough" : "short";
  }

  // ---- its openings
  const neededMm2 = rule.opening && totalMbh !== null ? Math.max((measureIn(rule.opening.area, "mm2") * totalMbh) / measureIn(rule.opening.per, "MBH"), rule.opening.least ? measureIn(rule.opening.least, "mm2") : 0) : null;
  if ([totalMbh, roomM3, neededM3, neededMm2].some((v) => v !== null && !Number.isFinite(v)))
    return { refused: "The combustion air quantities exceed the calculation range. Check the input and rule units." };
  const count = rule.opening?.count ?? 1;
  const rows = openings.map((o) => {
    const mm2 = measureIn(o.freeArea, "mm2");
    // A louver can free no more than the hole it is in. A louver placed as a part has no hole to compare.
    const drawn = o.el?.kind === "opening" ? o.el.width * o.el.height : null;
    const possible = drawn === null || mm2 <= drawn + 1;
    if (!possible) say("free_area_too_big", [o.id], `${o.el ? nameOf(o.el) : o.id} is drawn ${free(drawn ?? 0)} and can't have ${free(mm2)} free.`);
    return { id: o.id, mark: o.el ? nameOf(o.el) : o.id, freeArea: o.freeArea, needed: neededMm2 === null ? null : measure("area", round(neededMm2, 0), "mm2"), enough: neededMm2 === null || !possible ? null : mm2 >= neededMm2 * SLACK, mm2 };
  });
  if (rule.opening && burning.length > 0 && (openings.length > 0 || !rule.roomVolume)) {
    byOpenings = neededMm2 === null ? "not_known" : rows.filter((r) => r.enough).length >= count ? "enough" : rows.some((r) => r.enough === null) ? "not_known" : "short";
  }

  const status = burning.length === 0 ? "nothing_to_check" : byVolume === "enough" || byOpenings === "enough" ? "enough" : byVolume === "not_known" || byOpenings === "not_known" ? "not_known" : byVolume === "short" || byOpenings === "short" ? "short" : "not_known";
  if (burning.length > 0 && !rule.roomVolume && !rule.opening) say("rule_missing", [space.id], `Give the room volume or the opening area that ${rule.source} asks for.`);
  if (status === "short") {
    const burns = `${burning.map((a) => a.mark).join(", ")} ${burning.length === 1 ? "burns" : "burn"} ${heat(totalMbh ?? 0)}`;
    if (byVolume === "short" && roomM3 !== null && neededM3 !== null) say("room_too_small", spaces.map((s) => s.id), `${burns}. ${rule.source} asks for ${cubic(neededM3)} of room, and there is ${cubic(roomM3)}.`);
    if (byOpenings === "short" && neededMm2 !== null) {
      const small = rows.filter((r) => r.enough === false);
      if (small.length > 0) say("opening_too_small", small.map((r) => r.id), `${burns}. ${rule.source} asks for ${free(neededMm2)} free in each opening. ${small.length} of ${rows.length} ${small.length === 1 ? "has" : "have"} less.`);
      if (rows.length < count) say("too_few_openings", [space.id], `${rule.source} asks for ${count} opening${count === 1 ? "" : "s"}, and ${rows.length} ${rows.length === 1 ? "is" : "are"} given.`);
    }
  }

  return {
    result: {
      space: space.id, name: spaces.map(spaceLabel).join(" + "), source: rule.source, appliances,
      totalInput: totalMbh === null ? null : measure("flow_gas_energy", totalMbh, "MBH"),
      roomVolume: roomM3 === null ? null : measure("volume", round(roomM3, 4), "m3"), neededVolume: neededM3 === null ? null : measure("volume", round(neededM3, 4), "m3"),
      openings: rows.map(({ mm2: _mm2, ...row }) => row), byVolume, byOpenings, status, problems, notChecked: NOT_CHECKED,
    },
    reads: [...spaces.flatMap((s) => [s.id, ...(s.bounds.kind === "rooms" ? s.bounds.roomIds : []), ...(s.levelId ? [s.levelId] : [])]), ...found.flatMap((p) => [p.id, p.typeId]), ...airReads, ...openings.flatMap((o) => o.el?.kind === "part" ? [o.id, o.el.typeId] : [o.id])],
  };
}

/** Read one room's combustion air. `refused` says what the call got wrong. */
export function reviewCombustionAir(model: ModelState, input: unknown, scope?: PackReadScope): CombustionAirReview | { readonly refused: string } {
  const r = review(model, input, scope);
  return "refused" in r ? r : r.result;
}

/** The same, with every element a sheet that prints it must watch. */
export function combustionAirWithReads(model: ModelState, input: unknown): { readonly result: CombustionAirReview; readonly reads: readonly ElementId[] } | { readonly refused: string } {
  const r = review(model, input);
  return "refused" in r ? r : { result: r.result, reads: [...new Set(r.reads)].filter((x) => model.elements[x] !== undefined) as ElementId[] };
}
