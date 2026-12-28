// SPDX-License-Identifier: Apache-2.0
import {
  elbowFrame, fittingBody, len3, lengthText, partConnector, resolveConnectors, runLabel, runNeighbours, runNodeElementId, straightPiece, sub3, unitSystemOf,
  type BimElement, type ElementId, type ModelState, type PartInstance, type RunPoint, type RunSize,
} from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { combustionConnectors, round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { z } from "zod";

/**
 * The exhaust and combustion air pipes of one direct vent or condensing
 * appliance, measured from its connectors to where they let go, against the
 * maker's instructions. The longest length, the pipe size, what each elbow
 * counts for and how the exhaust has to rise all differ by model, so none are
 * built in: they are given with their source.
 *
 * Straight pipe is measured between fitting faces and an elbow's allowance
 * stands for its whole body, so no bend is counted twice. A length is only
 * within the limit when everything on the way could be counted.
 */

const MM_PER_FT = 304.8;
/** A leg that rises a little turns its elbow a degree or two off 90, and it is still a 90° elbow. */
const ANGLE_SLACK_DEG = 2.5;
const SIZE_SLACK_MM = 0.5;
/** A leg this steep is a riser: what condenses in it runs down whichever way it is drawn. */
const RISER_RATIO = 1;
const LEVEL_SLACK = 1e-4;

const id = z.string().trim().min(1);
const length = z.object({ kind: z.literal("length"), value: z.number().finite().min(0) }).strict();
const ruleSchema = z.object({
  source: z.string().trim().min(1).max(300),
  maxLength: length.optional(),
  diameter: length.extend({ value: z.number().finite().positive() }).optional(),
  elbows: z.array(z.object({ angleDeg: z.number().positive().max(180), counts: length, family: z.string().min(1).optional() }).strict()).max(50).optional(),
  minRise: z.object({ rise: length, per: length.extend({ value: z.number().finite().positive() }) }).strict().optional(),
}).strict();
const inputSchema = z.object({
  appliance: id,
  rule: ruleSchema,
  airRule: ruleSchema.optional(),
  exhaustConnector: id.optional(),
  airConnector: id.optional(),
  minSeparation: length.optional(),
}).strict();
type Rule = z.output<typeof ruleSchema>;

export type ApplianceVentProblem =
  | "not_connected" | "shared" | "in_line_part" | "fitting_not_counted" | "wrong_size" | "too_long" | "limit_missing" | "elbow_missing"
  | "falls_away" | "rise_too_small" | "rise_not_drawn" | "too_close";

export interface ApplianceVentElbow { readonly angleDeg: number; readonly family: string | null; readonly count: number; readonly each: Measure | null }
export interface ApplianceVentRun {
  readonly kind: "exhaust" | "air";
  readonly connector: string;
  readonly source: string;
  readonly straight: Measure;
  readonly elbows: readonly ApplianceVentElbow[];
  /** Straight pipe and every elbow's allowance. Null when something on the way couldn't be counted. */
  readonly equivalentLength: Measure | null;
  readonly maxLength: Measure | null;
  readonly diameters: readonly Measure[];
  /** Where the pipe stops, and the part there, such as a vent cap. */
  readonly endsAt: { readonly x: Measure; readonly y: Measure; readonly z: Measure } | null;
  readonly terminal: string | null;
  /** The least any level leg rises on its way out, as a ratio. Negative: it falls. Null: no level leg. */
  readonly leastRise: number | null;
  readonly status: "within_limit" | "too_long" | "not_known";
}

export interface ApplianceVentReview {
  readonly appliance: string;
  readonly mark: string;
  readonly runs: readonly ApplianceVentRun[];
  /** Straight line between where the two pipes stop. */
  readonly separation: Measure | null;
  readonly problems: readonly { readonly problem: ApplianceVentProblem; readonly elementIds: readonly string[]; readonly message: string }[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "The instructions themselves. The limits are used as given.",
  "Pipe material, joints, supports and clearance to anything that burns.",
  "Where the pipes end: distance to doors, windows, air intakes, grade, snow and lot lines, and whether the end is outdoors.",
  "Draft, for an appliance that vents by gravity. Use the fuel gas code's vent tables.",
] as const;

const mm = (value: number): Measure => measure("length", value, "mm");
const inMm = (m: Measure | undefined): number | null => (m === undefined ? null : measureIn(m, "mm"));
const nameOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark !== "" ? el.mark : el.id);
/** The bore a maker's size is for: the nominal size of pipe, the diameter of round duct. */
const boreMm = (size: RunSize): number | null => (size.shape === "pipe" ? size.nominalMm : size.shape === "round" ? size.diameter : null);

type Say = (problem: ApplianceVentProblem, ids: readonly string[], message: string) => void;

function followRun(model: ModelState, appliance: PartInstance, connector: string, kind: "exhaust" | "air", rule: Rule, say: Say): { readonly run: ApplianceVentRun; readonly ids: readonly string[] } {
  const { elements } = model;
  const units = unitSystemOf(model);
  const what = kind === "exhaust" ? "exhaust" : "combustion air";
  const owner = nameOf(appliance);
  const text = (value: number): string => lengthText(value, units);
  /** A rise is said over a foot or a meter. */
  const per = units === "metric" ? 1000 : MM_PER_FT;
  const ids: string[] = [];
  const sizes: { readonly id: string; readonly mm: number | null }[] = [];
  const bends = new Map<string, { angleDeg: number; family: string | null; count: number; eachMm: number | null }>();
  /** Legs that go down on the way out, however steep, and level legs of duct, which the model can't pitch. */
  const [falling, levelDuct]: [string[], string[]] = [[], []];
  let [straightMm, whole] = [0, true];
  let [leastRise, terminal]: [number | null, string | null] = [null, null];
  let stopsAt: RunPoint | null = null;

  const root = `${appliance.id}#${connector}`;
  const seen = new Set<string>([root]);
  // Follow physical connections even when the system ID changes. A hosted takeoff is still a branch.
  const onward = (node: string): string[] => runNeighbours(elements, node, { acrossSystems: true }).filter((n) => {
    const el = elements[runNodeElementId(n)];
    // An inline valve or test tee is on the pipe, not a way out of it.
    return !seen.has(n) && el !== undefined && el.kind !== "load_point" && !(el.kind === "run_fitting" && el.host !== undefined && el.ports.length === 0);
  });
  let from = root;
  let next = onward(root);
  if (next.length === 0) say("not_connected", [appliance.id], `No pipe is on ${owner}'s ${what} connector (${connector}).`);
  for (let node = next[0]; node !== undefined; node = next[0]) {
    const first = elements[runNodeElementId(node)];
    // A takeoff on the side of a pipe is a branch, even when it is the only way on.
    if (next.length > 1 || (first?.kind === "run_fitting" && first.host !== undefined)) {
      whole = false;
      ids.push(...next.map(runNodeElementId));
      say("shared", [appliance.id, ...next.map(runNodeElementId)], `${owner}'s ${what} joins other pipe. This follows one pipe from one appliance, and stops there.`);
      break;
    }
    seen.add(node);
    const el = elements[runNodeElementId(node)];
    if (!el) break;
    if (el.kind === "part") {
      ids.push(el.id, el.typeId);
      const beyond = onward(node);
      if (beyond.length > 0) {
        whole = false;
        say("in_line_part", [el.id], `${nameOf(el)} is in ${owner}'s ${what}. The maker's length can't be used past a fan or other equipment.`);
        break;
      }
      terminal = el.id;
      const type = elements[el.typeId];
      stopsAt = (type?.kind === "part_type" ? partConnector(el, type, node.split("#")[1] ?? "")?.position : undefined) ?? null;
      break;
    }
    let candidate: RunPoint;
    if (el.kind === "run_segment") {
      ids.push(el.id, el.systemId);
      const entered = el.links.start !== undefined && runNodeElementId(from) === el.links.start.elementId ? "start" : "end";
      const [a, b] = entered === "start" ? [el.start, el.end] : [el.end, el.start];
      straightMm += Math.max(0, straightPiece(elements, el).lengthMm);
      sizes.push({ id: el.id, mm: boreMm(el.size) });
      const flat = Math.hypot(b.x - a.x, b.y - a.y);
      if (flat > 1 && Math.abs(b.z - a.z) / flat < RISER_RATIO) leastRise = Math.min(leastRise ?? Infinity, (b.z - a.z) / flat);
      if (a.z - b.z > Math.max(1, flat * LEVEL_SLACK)) falling.push(el.id);
      else if (flat > 1 && Math.abs(b.z - a.z) <= flat * LEVEL_SLACK && el.size.shape !== "pipe") levelDuct.push(el.id);
      candidate = b;
    } else if (el.kind === "run_fitting") {
      ids.push(el.id);
      const body = fittingBody(elements, el);
      const frame = el.fittingType === "elbow" ? elbowFrame(el, elements) : null;
      if (!frame) {
        whole = false;
        say("fitting_not_counted", [el.id], `${runLabel(elements, el)} is in ${owner}'s ${what}. Only elbows have an allowance here.`);
      } else {
        const family = body.family?.id ?? null;
        const near = (rule.elbows ?? []).filter((e) => Math.abs(e.angleDeg - frame.turnDeg) <= ANGLE_SLACK_DEG)
          .sort((a, b) => Math.abs(a.angleDeg - frame.turnDeg) - Math.abs(b.angleDeg - frame.turnDeg) || a.angleDeg - b.angleDeg);
        const given = near.find((e) => e.family !== undefined && e.family === family) ?? near.find((e) => e.family === undefined);
        const angleDeg = given?.angleDeg ?? round(frame.turnDeg, 1);
        const key = `${angleDeg}|${family ?? ""}`;
        const row = bends.get(key);
        if (row) row.count += 1;
        else bends.set(key, { angleDeg, family, count: 1, eachMm: inMm(given?.counts) });
        if (!given) whole = false;
      }
      candidate = el.position;
    } else { whole = false; break; }
    from = node;
    next = onward(node);
    // A branch or an inline appliance interrupts the walk. Only a proven end can establish separation.
    if (next.length === 0) stopsAt = candidate;
  }

  const elbows = [...bends.values()].sort((a, b) => b.angleDeg - a.angleDeg);
  const missing = elbows.filter((e) => e.eachMm === null);
  if (missing.length > 0) say("elbow_missing", [appliance.id], `Give what a ${missing.map((e) => `${e.angleDeg}°`).join(" and a ")} elbow counts for in ${owner}'s ${what}, from ${rule.source}.`);
  const wanted = inMm(rule.diameter);
  const wrong = wanted === null ? [] : sizes.filter((s) => s.mm === null || Math.abs(s.mm - wanted) > SIZE_SLACK_MM);
  if (wrong.length > 0) {
    whole = false;
    say("wrong_size", wrong.map((s) => s.id), `${rule.source} is for ${text(wanted ?? 0)} pipe, and ${wrong.length} of the ${sizes.length} pieces in ${owner}'s ${what} ${wrong.length === 1 ? "isn't" : "aren't"} that size. Its length doesn't apply.`);
  }
  const counted = straightMm + elbows.reduce((t, e) => t + e.count * (e.eachMm ?? 0), 0);
  const maxMm = inMm(rule.maxLength);
  const connected = sizes.length > 0;
  if (connected && (maxMm === null || wanted === null)) say("limit_missing", [appliance.id], `Give ${[...(maxMm === null ? ["the longest length"] : []), ...(wanted === null ? ["the pipe size it is for"] : [])].join(" and ")} for ${owner}'s ${what}, from ${rule.source}.`);
  // What is counted so far only grows, so it can already be over, unless the limit is for another size.
  const over = connected && wanted !== null && maxMm !== null && wrong.length === 0 && counted > maxMm * (1 + 1e-9);
  if (over) say("too_long", [appliance.id], `${owner}'s ${what} is ${whole ? "" : "at least "}${text(counted)} long with its elbows counted. ${rule.source} allows ${text(maxMm)}.`);

  if (kind === "exhaust") {
    const min = rule.minRise ? measureIn(rule.minRise.rise, "mm") / measureIn(rule.minRise.per, "mm") : null;
    if (falling.length > 0) say("falls_away", falling, `${owner}'s exhaust goes down on its way out, so what condenses can't all run back to the appliance.`);
    else if (min !== null && min > 0) {
      const asks = `${rule.source} asks for a rise of ${text(min * per)} in ${text(per)}`;
      if (levelDuct.length > 0) say("rise_not_drawn", levelDuct, `${asks}. ${owner}'s exhaust is duct, which this model always draws level, so its rise can't be checked. Note the rise on the drawing.`);
      else if (leastRise !== null && leastRise < min - LEVEL_SLACK) say("rise_too_small", [appliance.id], `${asks}, so what condenses runs back to the appliance. A leg of ${owner}'s exhaust ${leastRise <= LEVEL_SLACK ? "is level" : `rises ${text(leastRise * per)}`}.`);
    }
  }

  return {
    ids: [...new Set(ids)],
    run: {
      kind, connector, source: rule.source, straight: mm(round(straightMm, 1)),
      elbows: elbows.map((e) => ({ angleDeg: e.angleDeg, family: e.family, count: e.count, each: e.eachMm === null ? null : mm(e.eachMm) })),
      equivalentLength: connected && whole ? mm(round(counted, 1)) : null,
      maxLength: maxMm === null ? null : mm(maxMm),
      diameters: [...new Set(sizes.flatMap((s) => (s.mm === null ? [] : [s.mm])))].sort((a, b) => a - b).map(mm),
      endsAt: stopsAt === null ? null : { x: mm(stopsAt.x), y: mm(stopsAt.y), z: mm(stopsAt.z) },
      terminal, leastRise: leastRise === null ? null : round(leastRise, 5),
      status: over ? "too_long" : connected && whole && maxMm !== null && wanted !== null ? "within_limit" : "not_known",
    },
  };
}

function review(model: ModelState, input: unknown, scope?: PackReadScope): { readonly result: ApplianceVentReview; readonly reads: readonly string[] } | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { refused: "Name the appliance and give rule.source, the instructions the limits come from. Lengths, sizes and what an elbow counts for are lengths. An elbow's angle is in degrees, and minRise is { rise, per }. The diameter and the run per rise must be positive." };
  if (scope && !["part", "part_type", "run_segment", "run_fitting", "mep_system"].every((k) => scope.holdsAll(k)))
    return { refused: "This follows the pipe to its end, so read it all: add part, part_type, run_segment, run_fitting and mep_system to reads.kinds." };
  const { appliance: applianceId, rule, airRule, minSeparation } = parsed.data;
  const part = model.elements[applianceId];
  const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
  if (part?.kind !== "part" || type?.kind !== "part_type") return { refused: `${applianceId} is not a placed part in this read.` };
  const connectors = resolveConnectors(type.definition, part.values).filter((c) => c.domain === "duct" || c.domain === "pipe");
  const has = new Set(connectors.map((c) => c.id));
  const candidates = combustionConnectors(connectors);
  for (const named of [parsed.data.exhaustConnector, parsed.data.airConnector]) if (named !== undefined && !has.has(named)) return { refused: `${nameOf(part)} has no pipe or duct connector ${named}. It has ${[...has].join(", ") || "none"}.` };
  const exhaust = parsed.data.exhaustConnector ?? (candidates.exhaust.length === 1 ? candidates.exhaust[0] ?? null : null);
  const air = parsed.data.airConnector ?? (candidates.air.length === 1 ? candidates.air[0] ?? null : null);
  if (exhaust === null) return { refused: `Can't tell which of ${nameOf(part)}'s connectors is its exhaust. Name it in exhaustConnector. It has ${[...has].join(", ") || "no pipe or duct connectors"}.` };

  if (air === exhaust) return { refused: "Exhaust and combustion air require different connectors." };
  if (air === null && (airRule || minSeparation || candidates.air.length > 1)) return { refused: "Name the combustion air connector in airConnector to check its run or separation." };
  for (const limits of [rule, airRule]) {
    const rows = limits?.elbows ?? [];
    for (const [i, row] of rows.entries()) {
      if (rows.slice(0, i).some((other) => row.family === other.family &&
        Math.abs(row.angleDeg - other.angleDeg) <= 2 * ANGLE_SLACK_DEG &&
        row.counts.value !== other.counts.value)) {
        return { refused: "Conflicting elbow allowances. Give one length for each angle and family within the angle tolerance." };
      }
    }
  }
  const problems: { problem: ApplianceVentProblem; elementIds: readonly string[]; message: string }[] = [];
  const say: Say = (problem, elementIds, message) => { problems.push({ problem, elementIds, message }); };
  const followed = [followRun(model, part, exhaust, "exhaust", rule, say), ...(air === null ? [] : [followRun(model, part, air, "air", airRule ?? rule, say)])];
  const [a, b] = followed.map((f) => f.run.endsAt);
  const at = (p: NonNullable<ApplianceVentRun["endsAt"]>): RunPoint => ({ x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm"), z: measureIn(p.z, "mm") });
  const apart = a && b ? len3(sub3(at(a), at(b))) : null;
  const least = inMm(minSeparation);
  if (apart !== null && least !== null && apart < least - 0.5) {
    const units = unitSystemOf(model);
    say("too_close", [part.id], `${nameOf(part)}'s exhaust and combustion air end ${lengthText(apart, units)} apart, and ${lengthText(least, units)} is asked for. Exhaust can be drawn back in.`);
  }
  return {
    result: { appliance: part.id, mark: nameOf(part), runs: followed.map((f) => f.run), separation: apart === null ? null : mm(round(apart, 1)), problems, notChecked: NOT_CHECKED },
    reads: [part.id, part.typeId, ...followed.flatMap((f) => f.ids)],
  };
}

/** Read one appliance's exhaust and combustion air pipes. `refused` says what the call got wrong. */
export function reviewApplianceVent(model: ModelState, input: unknown, scope?: PackReadScope): ApplianceVentReview | { readonly refused: string } {
  const r = review(model, input, scope);
  return "refused" in r ? r : r.result;
}

/** The same, with every element a sheet that prints it must watch. */
export function applianceVentWithReads(model: ModelState, input: unknown): { readonly result: ApplianceVentReview; readonly reads: readonly ElementId[] } | { readonly refused: string } {
  const r = review(model, input);
  return "refused" in r ? r : { result: r.result, reads: [...new Set(r.reads)].filter((x) => model.elements[x] !== undefined) as ElementId[] };
}
