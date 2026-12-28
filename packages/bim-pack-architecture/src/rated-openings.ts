// SPDX-License-Identifier: Apache-2.0
import { elementLevel, elementsOfKind, hostedIds, organizationOf, phaseMembership, wallLength, type BimElement, type ElementId, type Opening, type Wall } from "@permitzip/bim-kernel";
import { DOOR_FIRE_RATING_KEY, FIRE_RESISTANCE_KEY, FIRE_RESISTANCE_RATING, ratingHours } from "./ratings";
import { valueOf } from "./values";

/**
 * Every opening in the fire-rated walls of one level, held to the ratings the caller gives for that wall rating. The
 * numbers are in the building code, which is protected and differs by edition, so none is built in.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** What an opening in a wall of this rating needs, such as "45 min". "not allowed": none of that kind may be in it. */
export interface RatedOpeningsRow {
  readonly wall: string;
  readonly door?: string;
  readonly window?: string;
}
export interface RatedOpeningsRule {
  readonly levelId: string;
  readonly source: string;
  readonly rows: readonly RatedOpeningsRow[];
  /** Omit to review all phases. Otherwise check the completed work in this phase. */
  readonly phaseId?: string;
  /** With phaseId, use this drawing filter in place of Show complete. */
  readonly phaseFilterId?: string;
  /** The most of a rated wall's length its openings may take, percent. */
  readonly maxWidthPercent?: number;
}
export type RatedOpeningKind = "door" | "window" | "open";
export interface RatedOpening {
  readonly id: ElementId;
  readonly mark: string;
  readonly kind: RatedOpeningKind;
  readonly wallId: ElementId;
  readonly wallHours: number;
  /** Hours. Null: none written, or it doesn't read as a time. */
  readonly hours: number | null;
  readonly neededHours: number | null;
  readonly status: "enough" | "short" | "not_allowed" | "not_known";
}
export interface RatedWall {
  readonly id: ElementId;
  readonly name: string;
  readonly hours: number;
  readonly lengthMm: number;
  readonly openingsMm: number;
}
export type RatedOpeningsProblem = "wall_rating_not_read" | "no_row" | "rating_not_read" | "rating_missing" | "rating_short" | "not_allowed" | "open" | "too_wide";
export interface RatedOpenings {
  readonly phase?: { readonly id: string; readonly name: string; readonly filterId: string; readonly filterName: string };
  readonly levelId: ElementId;
  readonly source: string;
  readonly walls: readonly RatedWall[];
  /** Worst first, then by wall and mark. */
  readonly openings: readonly RatedOpening[];
  readonly problems: readonly { readonly problem: RatedOpeningsProblem; readonly elementIds: readonly ElementId[]; readonly message: string }[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "The ratings asked for. They are used as given.",
  "Whether the wall should be rated, or carries on past a floor or ceiling.",
  "What passes through an open one: a pipe or duct, its damper and its firestop.",
  "Closers, latches, frames and labels. The Openings add-on checks a door's hardware.",
  "The size of each pane or door light, and the glass of a storefront.",
  "Openings in floors, roofs and shafts.",
] as const;
const RANK: Record<RatedOpening["status"], number> = { not_allowed: 0, short: 1, not_known: 2, enough: 3 };
const TOP = FIRE_RESISTANCE_RATING.levels?.at(-1) ?? 4;
const NONE = /^(?:-|nr|n\/a|na|none|no|(?:un|non[- ]?|not )rated|0+(?:\.0+)?(?:\s*(?:min(?:utes?)?|h(?:rs?|ours?)?))?)$/i;
const MISSING_ROW = "not allowed";

export const ratingWords = (hours: number): string => (hours < 1 ? `${Number((hours * 60).toFixed(3))} min` : `${Number(hours.toFixed(4))} hr`);

/** A rating as hours, the text that doesn't read as one, or null when none is written. "90" with no unit is 90 hours: not one. */
function written(elements: Elements, el: BimElement): { readonly hours: number } | { readonly raw: string } | null {
  const texts = [valueOf(el, elements, FIRE_RESISTANCE_KEY), valueOf(el, elements, DOOR_FIRE_RATING_KEY)]
    .filter((v) => typeof v === "string" || typeof v === "number").map((v) => String(v).trim()).filter((v) => v !== "" && !NONE.test(v));
  const [raw] = texts;
  if (raw === undefined) return null;
  const hours = FIRE_RESISTANCE_RATING.read?.(el, elements) ?? null;
  return hours === null || hours > TOP + 1e-9 ? { raw: raw.slice(0, 40) } : { hours };
}

/** Normalize only representation noise in equivalent durations such as 1-2/3 hours and 100 minutes. */
const durationKey = (hours: number) => Number(hours.toPrecision(12));

/** Rows read once, or what is wrong with them. */
function readRows(rows: readonly RatedOpeningsRow[]): Map<number, { readonly door?: number | null; readonly window?: number | null }> | string {
  const out = new Map<number, { readonly door?: number | null; readonly window?: number | null }>();
  for (const row of rows) {
    if (!row || typeof row.wall !== "string" || (row.door !== undefined && typeof row.door !== "string") || (row.window !== undefined && typeof row.window !== "string"))
      return "Write the wall, door and window ratings as text with units.";
    const wall = ratingHours(row.wall);
    if (wall === null || wall <= 0 || wall > TOP) return `"${row.wall}" doesn't read as a wall rating. Write it like 1 hr or 45 min.`;
    const need = (text: string | undefined): number | null | undefined | string => {
      if (text === undefined || text.trim() === "") return undefined;
      if (text.trim().toLowerCase() === MISSING_ROW) return null;
      const h = ratingHours(text);
      return h === null || h > TOP ? `"${text}" doesn't read as a rating. Write it like 45 min, or "${MISSING_ROW}".` : h;
    };
    const [door, window] = [need(row.door), need(row.window)];
    if (typeof door === "string") return door;
    if (typeof window === "string") return window;
    if (out.has(durationKey(wall))) return `Two rows are for a ${ratingWords(wall)} wall. Keep one.`;
    out.set(durationKey(wall), { ...(door === undefined ? {} : { door }), ...(window === undefined ? {} : { window }) });
  }
  return out;
}

/** The walls that stand on a level. */
export const wallsOn = (elements: Elements, levelId: ElementId): Wall[] => elementsOfKind(elements, "wall").filter((w) => elementLevel(elements, w)?.id === levelId);

const markOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark.trim() !== "" ? el.mark.trim() : el.id);
const kindOf = (o: Opening): RatedOpeningKind => (o.openingType === "door" ? "door" : o.openingType === "window" ? "window" : "open");

export function ratedOpenings(elements: Elements, rule: RatedOpeningsRule): RatedOpenings | { readonly refused: string } {
  const level = elements[rule.levelId];
  if (level?.kind !== "level") return { refused: `${rule.levelId} is not a level in this model.` };
  if (typeof rule.source !== "string" || rule.source.trim() === "") return { refused: "Say where the ratings come from in source: the code, its edition and table." };
  if (!Array.isArray(rule.rows) || rule.rows.length === 0) return { refused: "Give at least one row, such as { wall: \"1 hr\", door: \"45 min\", window: \"45 min\" }." };
  const most = rule.maxWidthPercent;
  if (most !== undefined && !(Number.isFinite(most) && most > 0 && most <= 100)) return { refused: "maxWidthPercent is a share of the wall's length, above 0 and at most 100." };
  const rows = readRows(rule.rows);
  if (typeof rows === "string") return { refused: rows };

  let phase: RatedOpenings["phase"];
  if (rule.phaseId !== undefined) {
    const org = organizationOf({ elements, connections: [] });
    const selected = org.phases.find((p) => p.id === rule.phaseId);
    if (!selected) return { refused: "Give a phaseId from the model's phases." };
    const filter = org.filterById.get(rule.phaseFilterId === undefined ? "pf-complete" : rule.phaseFilterId);
    if (!filter) return { refused: "Give a phaseFilterId from the model's phase filters." };
    phase = { id: selected.id, name: selected.entry.name, filterId: filter.id, filterName: filter.entry.name };
  } else if (rule.phaseFilterId !== undefined) return { refused: "Give phaseId with phaseFilterId." };
  const inPhase = phase && phaseMembership({ elements }, { phaseId: phase.id, phaseFilterId: phase.filterId });

  const problems: { problem: RatedOpeningsProblem; elementIds: readonly ElementId[]; message: string }[] = [];
  const say = (problem: RatedOpeningsProblem, elementIds: readonly ElementId[], message: string): void => { problems.push({ problem, elementIds, message }); };
  const walls: RatedWall[] = [];
  const openings: RatedOpening[] = [];
  const noRow = new Map<string, ElementId[]>();
  for (const wall of wallsOn(elements, level.id)) {
    if (inPhase && !inPhase(wall)) continue;
    const state = written(elements, wall);
    if (state === null) continue;
    const name = markOf(wall);
    if ("raw" in state) {
      say("wall_rating_not_read", [wall.id], `Wall ${name}'s fire rating says "${state.raw}", which isn't a time up to ${TOP} hours.`);
      continue;
    }
    const need = rows.get(durationKey(state.hours));
    let openingsMm = 0;
    for (const id of hostedIds(elements, wall.id)) {
      const o = elements[id];
      if (o?.kind !== "opening" || (inPhase && !inPhase(o))) continue;
      openingsMm += o.width;
      const kind = kindOf(o);
      const row = { id: o.id, mark: markOf(o), kind, wallId: wall.id, wallHours: state.hours };
      const inWall = `in the ${ratingWords(state.hours)} wall ${name}`;
      if (kind === "open") {
        openings.push({ ...row, hours: null, neededHours: null, status: "not_known" });
        say("open", [o.id, wall.id], `${row.mark} ${inWall} is open. Nothing rated fills it.`);
        continue;
      }
      const own = written(elements, o);
      const hours = own && "hours" in own ? own.hours : null;
      const needed = need?.[kind];
      if (needed === undefined) {
        const key = `${kind} ${ratingWords(state.hours)}`;
        noRow.set(key, [...(noRow.get(key) ?? []), o.id]);
        openings.push({ ...row, hours, neededHours: null, status: "not_known" });
      } else if (needed === null) {
        openings.push({ ...row, hours, neededHours: null, status: "not_allowed" });
        say("not_allowed", [o.id, wall.id], `${rule.source} allows no ${kind} ${inWall}. ${row.mark} is one.`);
      } else if (own && "raw" in own) {
        openings.push({ ...row, hours: null, neededHours: needed, status: "not_known" });
        say("rating_not_read", [o.id], `${row.mark}'s fire rating says "${own.raw}", which isn't a time up to ${TOP} hours. Write it like 45 min.`);
      } else if (hours === null && needed > 0) {
        openings.push({ ...row, hours, neededHours: needed, status: "short" });
        say("rating_missing", [o.id, wall.id], `${row.mark} ${inWall} needs ${ratingWords(needed)} and has no rating.`);
      } else if ((hours ?? 0) + 1e-6 < needed) {
        openings.push({ ...row, hours, neededHours: needed, status: "short" });
        say("rating_short", [o.id, wall.id], `${row.mark} ${inWall} needs ${ratingWords(needed)} and is rated ${ratingWords(hours ?? 0)}.`);
      } else openings.push({ ...row, hours, neededHours: needed, status: "enough" });
    }
    const lengthMm = wallLength(wall);
    walls.push({ id: wall.id, name, hours: state.hours, lengthMm, openingsMm });
    if (most !== undefined && lengthMm > 0 && (openingsMm / lengthMm) * 100 > most + 1e-6) say("too_wide", [wall.id], `Openings take ${((openingsMm / lengthMm) * 100).toFixed(1)}% of wall ${name}'s length. ${rule.source} allows ${most}%.`);
  }
  for (const [key, ids] of noRow) {
    const [kind = "", ...rest] = key.split(" ");
    say("no_row", ids, `Give what ${rule.source} asks of a ${kind} in a ${rest.join(" ")} wall.`);
  }
  const byName = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
  const wallName = new Map(walls.map((w) => [w.id, w.name]));
  return {
    levelId: level.id, source: rule.source.trim(), ...(phase ? { phase } : {}),
    walls: walls.sort((a, b) => byName(a.name, b.name)),
    openings: openings.sort((a, b) => RANK[a.status] - RANK[b.status] || byName(wallName.get(a.wallId) ?? "", wallName.get(b.wallId) ?? "") || byName(a.mark, b.mark)),
    problems, notChecked: NOT_CHECKED,
  };
}
