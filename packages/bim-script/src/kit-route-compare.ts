// SPDX-License-Identifier: Apache-2.0
import {
  fineLengthText,
  isLiveElement,
  isReadonlyArray,
  lengthText,
  pipeRow,
  pipeSpec,
  reviewRouteSelection,
  systemRules,
  unitSystemOf,
  type Command,
  type RunDomain,
  type RunSize,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, bodiesNear, clearanceGap, elementShape, isTangentJoint, type Convex } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { buildRouteTrial, type Trial } from "./kit-conduit-routes";
import type { RouteSpec } from "./kit-routes";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * `routes.comparePreview`: a few routes a person has in mind for one pipe,
 * duct (round, rectangular or oval) or profile run (open tray or busway
 * envelope), each built by the kernel's own `route_run` on a copy of the model,
 * with the same ends, elevation, system, section and insulation, and measured
 * against the obstructions named. The copies are thrown away: nothing is staged
 * or drawn.
 */

type RouteRun = Extract<Command, { type: "route_run" }>;

export interface RouteChoice {
  /** The caller's name for it, unique in the list. */
  readonly id: string;
  /** Points between the two ends, in order. Empty: straight from start to end. */
  readonly via: readonly PlanPoint[];
}

export interface RouteCompareSpec {
  /** The level the route is drawn on (its id). */
  readonly level: string;
  /** The route's system: profile (`electrical.busway_path`, `electrical.data_tray`), duct (`supply_air`, `return_air`, …) or pipe (`domestic_cold_water`, `chilled_water_supply`, `sanitary`, `vent`, `natural_gas`, …). */
  readonly system: RouteSpec["system"];
  /** `routes.pipe(...)` for pipe, `routes.round(...)` / `routes.rect(...)` / `routes.oval(...)` for duct, or `routes.rect(...)` / `routes.openRect(...)` for profile. */
  readonly size: RunSize;
  /** Centreline height above the level. */
  readonly elevation: Measure;
  readonly start: PlanPoint;
  readonly end: PlanPoint;
  /** One to twelve routes to compare. */
  readonly choices: readonly RouteChoice[];
  /** Ids of the walls and parts to keep clear of. Nothing else is measured. */
  readonly obstacles: readonly string[];
  /** Clear distance from the route's outside (including pipe OD and any external insulation wrap) to each obstruction. No default: it is the project's to set. */
  readonly minimumClearance: Measure;
  /** As `routes.along`'s. */
  readonly fittings?: RouteSpec["fittings"];
  /** Explicit outside wrap or inside liner for duct or pipe. Pass `null` to model bare duct/pipe without system-default insulation. */
  readonly insulation?: RouteSpec["insulation"];
  /** Gravity pipe fall (`{ rise, per }`), as `routes.along`'s. */
  readonly slope?: RouteSpec["slope"];
  /** Gravity pipe flow direction, as `routes.along`'s. */
  readonly flow?: RouteSpec["flow"];
  /** Lifted/pressurized run on a gravity pipe system, as `routes.along`'s. */
  readonly pumped?: RouteSpec["pumped"];
}

/**
 * clear: built, and at least `minimumClearance` from every obstruction named. too_close: nearer than that.
 * blocked: it runs into one. unknown: an obstruction or pipe OD can't be read, so it can't be shown clear.
 * refused: the kernel won't build it (for example a bend the system has no fitting for).
 */
export type RouteChoiceStatus = "clear" | "too_close" | "blocked" | "unknown" | "refused";

export interface RouteChoiceResult {
  readonly id: string;
  readonly status: RouteChoiceStatus;
  /** 1 is the shortest clear choice. Choices of equal length and fitting count share a rank. Null unless clear. */
  readonly rank: number | null;
  /** Along the centreline, through the fittings. Null when the kernel refused it. */
  readonly length: Measure | null;
  /** The straight pieces only. Null when refused. */
  readonly straightLength: Measure | null;
  /** Fittings the kernel placed. Null when refused. */
  readonly fittings: number | null;
  /** Why it isn't clear, one sentence each. Empty when it is. */
  readonly reasons: readonly string[];
  /** Obstructions nearer than `minimumClearance`, nearest first. `gap` is null where the route runs into it; `leastGap` is set when a round/oval section's 12-sided measurement differs from its true curve. */
  readonly near: readonly { readonly id: string; readonly name: string; readonly gap: Measure | null; readonly leastGap?: Measure }[];
  /** Give this to `routes.along` once a person has picked the choice. */
  readonly route: RouteSpec;
}

export interface RouteComparison {
  /** compared: every choice has a status. incomplete: an input is missing and nothing was built. */
  readonly status: "compared" | "incomplete";
  readonly message: string;
  /** Inputs still to give. */
  readonly missing: readonly string[];
  /** In the order given. */
  readonly choices: readonly RouteChoiceResult[];
  /** Ids of the clear choices, shortest first, then fewest fittings. */
  readonly ranked: readonly string[];
  /** The one clear choice ranked first. Null when none is clear or two or more tie. */
  readonly best: string | null;
  /** What this didn't look at. */
  readonly notChecked: readonly string[];
}

const OPTIONS = knownOptionKeys<RouteCompareSpec>({
  level: true,
  system: true,
  size: true,
  elevation: true,
  start: true,
  end: true,
  choices: true,
  obstacles: true,
  minimumClearance: true,
  fittings: true,
  insulation: true,
  slope: true,
  flow: true,
  pumped: true,
});
const POINT_OPTIONS = knownOptionKeys<PlanPoint>({ x: true, y: true });
const CHOICE_OPTIONS = knownOptionKeys<RouteChoice>({ id: true, via: true });
const NEEDED = ["level", "system", "size", "elevation", "start", "end", "choices", "obstacles", "minimumClearance"] as const;
/** Plain walls and parts measured on their own shape. */
const MEASURED_KINDS: ReadonlySet<string> = new Set(["wall", "part"]);
const MAX_CHOICES = 12;
/** Lengths nearer than this are the same length. */
const SAME_MM = 0.1;
const ROUND_OFF_MM = 1e-6;
const TRIAL = "route-compare-trial";

const len = (mmv: number): Measure => measure("length", Math.round(mmv * 10) / 10, "mm");

function lengthMm(m: Measure | undefined, what: string): number {
  if (!m || typeof m !== "object" || m.kind !== "length") throw new ScriptRunError(`${what} is a length, like units.mm(300).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite length.`);
  return v;
}
function checkPoint(p: PlanPoint | undefined, what: string): void {
  if (p) assertKnownOptions(p, POINT_OPTIONS, what);
  lengthMm(p?.x, `${what} x`);
  lengthMm(p?.y, `${what} y`);
}

function resolveCompareDomain(size: RunSize, systemDomain: RunDomain): RunDomain {
  if (size.shape === "conduit") {
    throw new ScriptRunError("routes.comparePreview compares pipe, duct and profile routes. For conduit, use routes.suggestConduit.");
  }
  if (size.shape === "pipe") {
    if (systemDomain !== "pipe") {
      throw new ScriptRunError(`routes.comparePreview: pipe size (routes.pipe(...)) needs a pipe system, not a ${systemDomain} system.`);
    }
    return "pipe";
  }
  if (size.shape === "round" || size.shape === "oval") {
    if (systemDomain === "pipe") {
      throw new ScriptRunError('routes.comparePreview: pipe systems need a pipe size with a material so the real outside diameter is resolved: give size: routes.pipe(units.in(2), "copper") instead of routes.round(...).');
    }
    if (systemDomain === "profile") {
      throw new ScriptRunError("routes.comparePreview: profile routes need a rectangular size: give size: routes.rect(...) or routes.openRect(...).");
    }
    return "duct";
  }
  // size.shape === "rect"
  if (size.openWallMm !== undefined) {
    if (systemDomain !== "profile") {
      throw new ScriptRunError("routes.comparePreview: routes.openRect(...) is for open profile routes only.");
    }
    return "profile";
  }
  if (systemDomain === "profile") return "profile";
  if (systemDomain === "duct") return "duct";
  throw new ScriptRunError(`routes.comparePreview: rectangular size (routes.rect(...)) is for duct or profile systems, not a ${systemDomain} system.`);
}

function pipeHasListedOd(size: Extract<RunSize, { shape: "pipe" }>): boolean {
  const product = pipeSpec(size.materialId ?? size.material, size.spec);
  if (!product) return false;
  return pipeRow(size) !== null;
}

type Obstruction =
  | { readonly id: string; readonly name: string; readonly pieces: readonly Convex[] }
  | { readonly id: string; readonly unknown: string }
  | { readonly id: string; readonly far: true };

export function compareRoutePreview(ctx: ScriptContext, spec: RouteCompareSpec, command: (spec: RouteSpec) => RouteRun): RouteComparison {
  if (!spec || typeof spec !== "object") throw new ScriptRunError("routes.comparePreview needs { level, system, size, elevation, start, end, choices, obstacles, minimumClearance }.");
  assertKnownOptions(spec, OPTIONS, "routes.comparePreview");
  const missing = NEEDED.filter((k) => spec[k] === undefined || spec[k] === null || (k === "obstacles" && Array.isArray(spec[k]) && spec[k].length === 0));
  if (missing.length) {
    return { status: "incomplete", message: `Give ${missing.join(", ")}. Nothing was built.`, missing, choices: [], ranked: [], best: null, notChecked: [] };
  }
  const clearMm = lengthMm(spec.minimumClearance, "minimumClearance");
  if (clearMm < 0) throw new ScriptRunError("minimumClearance can't be below zero.");
  lengthMm(spec.elevation, "elevation");
  checkPoint(spec.start, "start");
  checkPoint(spec.end, "end");
  if (!isReadonlyArray(spec.choices) || spec.choices.length < 1 || spec.choices.length > MAX_CHOICES) throw new ScriptRunError(`choices is a list of 1 to ${MAX_CHOICES} routes: [{ id: "direct", via: [] }, ...].`);
  const seen = new Set<string>();
  spec.choices.forEach((c, i) => {
    if (!c || typeof c !== "object") throw new ScriptRunError(`Choice ${i + 1} is { id, via }.`);
    assertKnownOptions(c, CHOICE_OPTIONS, `routes.comparePreview choice ${i + 1}`);
    if (typeof c.id !== "string" || !c.id.trim()) throw new ScriptRunError(`Choice ${i + 1} needs an id.`);
    if (seen.has(c.id)) throw new ScriptRunError(`Two choices are called "${c.id}". Give each its own id.`);
    seen.add(c.id);
    if (!isReadonlyArray(c.via)) throw new ScriptRunError(`Choice "${c.id}": via is a list of points, empty for a straight route.`);
    c.via.forEach((p, j) => checkPoint(p, `Choice "${c.id}" via ${j + 1}`));
  });
  if (!Array.isArray(spec.obstacles) || spec.obstacles.some((id) => typeof id !== "string" || !id)) throw new ScriptRunError("obstacles is a list of element ids, like [\"wall-1\"].");

  return onCompleteWorking(ctx, "routes.comparePreview", (model) => {
    const existingSys = model.elements[spec.system.id];
    const systemDomain: RunDomain = existingSys?.kind === "mep_system" && isLiveElement(existingSys)
      ? existingSys.domain
      : systemRules(spec.system.kind).domain;
    const domain = resolveCompareDomain(spec.size, systemDomain);
    const units = unitSystemOf(model);
    let trialId = TRIAL;
    while (Object.keys(model.elements).some((id) => id.startsWith(trialId))) trialId += "-x";
    const routeOf = (choice: RouteChoice): RouteSpec => ({
      level: spec.level,
      domain,
      size: spec.size,
      system: spec.system,
      height: spec.elevation,
      points: [spec.start, ...choice.via, spec.end],
      ...(spec.fittings ? { fittings: spec.fittings } : {}),
      ...(spec.insulation !== undefined ? { insulation: spec.insulation } : {}),
      ...(spec.slope !== undefined ? { slope: spec.slope } : {}),
      ...(spec.flow !== undefined ? { flow: spec.flow } : {}),
      ...(spec.pumped !== undefined ? { pumped: spec.pumped } : {}),
    });

    const unlistedPipeOd = spec.size.shape === "pipe" && !pipeHasListedOd(spec.size);

    const built = spec.choices.map((choice) => {
      const route = routeOf(choice);
      const trial = buildRouteTrial(model, command({ ...route, id: trialId }));
      const shapes = "refused" in trial ? [] : trial.pieces.map((piece) => ({
        piece, pieces: elementShape(trial.model.elements, piece, () => null)?.pieces() ?? [],
      }));
      return { choice, route, trial, shapes };
    });
    const joined = (trial: Trial): string | null => {
      const systemId = trial.pieces[0]?.systemId;
      const review = systemId ? reviewRouteSelection(trial.model, { system: systemId, members: trial.pieces.map((p) => p.id) }) : null;
      if (!review || review.components.length !== 1) return "The kernel didn't build it as one joined run.";
      if (review.issues.length) return review.issues.map((i) => i.message).join(" ");
      if (review.unexpectedOpen.length > 2) return "It has an open end between its two ends.";
      return null;
    };

    // Every body near any built choice, read once on the model as it stands.
    const allPoints = built.flatMap(({ shapes }) => shapes.flatMap((s) => s.pieces.flatMap((c) => c.points)));
    const obstructions: Obstruction[] = (() => {
      const box = allPoints.length ? aabbOfPoints(allPoints) : null;
      const found = box ? bodiesNear(model, { min: { x: box.min.x - clearMm - 1, y: box.min.y - clearMm - 1, z: box.min.z - clearMm - 1 }, max: { x: box.max.x + clearMm + 1, y: box.max.y + clearMm + 1, z: box.max.z + clearMm + 1 } }) : null;
      return [...new Set(spec.obstacles)].map((id): Obstruction => {
        const el = model.elements[id];
        if (!isLiveElement(el)) return { id, unknown: `${id} isn't in the model, so it can't be measured.` };
        if (!MEASURED_KINDS.has(el.kind)) return { id, unknown: `${id} is a ${el.kind.replace(/_/g, " ")}. This first version measures walls and parts only, so it can't be shown clear of it.` };
        if (el.kind === "part" && el.planned !== undefined) return { id, unknown: `${id} is not placed, so its clearance can't be measured.` };
        const unread = found?.unread.find((u) => u.id === id);
        if (unread) return { id, unknown: `${unread.name} can't be measured: ${unread.why}.` };
        const body = found?.bodies.find((b) => b.id === id);
        if (body?.outer) return { id, unknown: `Only a shape round ${body.name} is known, so a route near it can't be shown clear.` };
        if (body) return { id, name: body.name, pieces: body.pieces };
        return { id, far: true };
      });
    })();
    const unknownObstructions = obstructions.flatMap((o) => ("unknown" in o ? [o.unknown] : []));

    const results = built.map(({ choice, route, trial, shapes }): RouteChoiceResult & { lengthMm: number } => {
      const base = { id: choice.id, rank: null, route };
      if ("refused" in trial) return { ...base, status: "refused", length: null, straightLength: null, fittings: null, reasons: [trial.refused], near: [], lengthMm: Infinity };
      const { lengthMm, straightMm } = trial;
      const measured = { length: len(lengthMm), straightLength: len(straightMm), fittings: trial.pieces.filter((p) => p.kind === "run_fitting").length, lengthMm };
      const notJoined = joined(trial);
      if (notJoined) return { ...base, ...measured, status: "refused", reasons: [notJoined], near: [] };

      const blocked: string[] = [], close: string[] = [], unknown: string[] = [];
      const near: { id: string; name: string; gapMm: number | null; leastMm?: number }[] = [];
      if (unlistedPipeOd) unknown.push("This pipe size has no tabulated outside diameter in the active catalogue, so its clearance can't be shown clear.");
      if (shapes.some((s) => s.pieces.length === 0 && !isTangentJoint(trial.model.elements, s.piece))) unknown.push("Part of the route has no shape that can be measured.");
      for (const o of obstructions) {
        if (!("pieces" in o)) continue;
        let gapMm: number | null = Infinity, leastMm = Infinity;
        for (const s of shapes) {
          const m = clearanceGap(s.pieces, o.pieces, clearMm);
          if (m.kind === "overlap") { gapMm = null; break; }
          gapMm = Math.min(gapMm, m.gapMm);
          leastMm = Math.min(leastMm, m.leastMm);
        }
        if (gapMm !== null && leastMm >= clearMm - ROUND_OFF_MM) continue;
        const ranged = gapMm !== null && leastMm < gapMm - ROUND_OFF_MM;
        near.push({ id: o.id, name: o.name, gapMm, ...(ranged ? { leastMm } : {}) });
        if (gapMm === null) blocked.push(`Runs into ${o.name}.`);
        else if (gapMm >= clearMm - ROUND_OFF_MM) close.push(`May be too close: ${fineLengthText(leastMm, units)} to ${fineLengthText(gapMm, units)} from ${o.name}, as round sections are measured as 12-sided. ${fineLengthText(clearMm, units)} was asked for.`);
        else if (ranged) close.push(`${fineLengthText(leastMm, units)} to ${fineLengthText(gapMm, units)} from ${o.name}. ${fineLengthText(clearMm, units)} was asked for.`);
        else close.push(`${fineLengthText(gapMm, units)} from ${o.name}. ${fineLengthText(clearMm, units)} was asked for.`);
      }
      unknown.push(...unknownObstructions);
      const status: RouteChoiceStatus = blocked.length ? "blocked" : close.length ? "too_close" : unknown.length ? "unknown" : "clear";
      return {
        ...base,
        ...measured,
        status,
        reasons: [...blocked, ...close, ...unknown],
        near: near
          .sort((a, b) => (a.gapMm ?? -1) - (b.gapMm ?? -1))
          .map(({ gapMm, leastMm, ...who }) => ({
            ...who,
            gap: gapMm === null ? null : len(gapMm),
            ...(leastMm === undefined ? {} : { leastGap: len(leastMm) }),
          })),
      };
    });

    // Use the shortest member of each group as its reference. Comparing only
    // adjacent lengths can chain a tie over a distance greater than SAME_MM.
    const pending = results.filter((r) => r.status === "clear").sort((a, b) => a.lengthMm - b.lengthMm);
    const clear: typeof pending = [];
    const rankOf = new Map<string, number>();
    let start = 0;
    while (start < pending.length) {
      const first = pending[start];
      if (!first) throw new Error("Missing a clear route while ranking the choices.");
      let end = start + 1;
      while (end < pending.length) {
        const next = pending[end];
        if (!next || next.lengthMm - first.lengthMm > SAME_MM) break;
        end++;
      }
      const group = pending.slice(start, end);
      start = end;
      group.sort((a, b) => (a.fittings ?? 0) - (b.fittings ?? 0));
      let rank = clear.length + 1;
      for (const [i, r] of group.entries()) {
        if (i && r.fittings !== group[i - 1]?.fittings) rank = clear.length + 1;
        rankOf.set(r.id, rank);
        clear.push(r);
      }
    }
    const choices = results.map(({ lengthMm: _l, ...r }) => ({ ...r, rank: rankOf.get(r.id) ?? null }));
    const ranked = clear.map((r) => r.id);
    const firsts = ranked.filter((id) => rankOf.get(id) === 1);
    const best = firsts.length === 1 ? firsts[0] ?? null : null;

    const say = (id: string) => `"${id}"`;
    const winner = clear[0];
    const message = !winner
      ? `None of the ${results.length} choices is clear: see each one's reasons. Nothing was drawn.`
      : best && winner
        ? `${ranked.length} of ${results.length} choices ${ranked.length === 1 ? "is" : "are"} clear. ${say(best)} is shortest, ${lengthText(winner.lengthMm, units)} with ${winner.fittings} fitting${winner.fittings === 1 ? "" : "s"}. Nothing was drawn.`
        : `${ranked.length} of ${results.length} choices are clear. ${firsts.map(say).join(" and ")} tie for shortest, so none is best. Nothing was drawn.`;
    const domainLimit =
      domain === "pipe"
        ? "Supports, hydraulics, pressure loss, stock lengths and code rules aren't checked."
        : domain === "duct"
          ? "Supports, airflow, pressure loss, acoustics and code rules aren't checked."
          : "Supports, tray fill, busway ratings, stock lengths and code rules aren't checked.";
    const notChecked = [
      "Only the obstructions named were measured. Anything else near a route wasn't.",
      "Openings in a wall aren't taken as a way through it.",
      domainLimit,
      ...(unknownObstructions.length ? [`${unknownObstructions.length} obstruction${unknownObstructions.length === 1 ? "" : "s"} couldn't be read, so no choice is shown clear.`] : []),
    ];
    return { status: "compared", message, missing: [], choices, ranked, best, notChecked };
  }, "routes.comparePreview builds each choice on a copy of the whole model. Set reads: { all: true } and run the script again.");
}
