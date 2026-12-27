import type { RunPoint } from "../routing/types";
import { walkDistanceMm } from "./place";
import type { WalkHappening } from "./word-point";
import { DEFAULT_WALK_WITHIN_MM, walkRoleOf, type WalkWhen } from "./words";

/** Once near, two people have parted when they are this much farther off, so a step back and forth isn't a second meeting. */
const PARTED_MM = 300;

type NearWord = Extract<WalkWhen, { readonly kind: "near" }>;

interface Asked {
  readonly withinMm: number;
  readonly sees: boolean;
  /** The roles it is asked of. */
  readonly roles: Set<string>;
  /** Who has met whom and not parted since, as `<who> <whom>`. */
  readonly met: Set<string>;
}
/** Everything asked about coming near one role. */
interface Watched {
  readonly other: string;
  readonly asked: readonly Asked[];
  readonly roles: readonly string[];
  readonly widestMm: number;
}
/** Someone in the play, as this looks at them. */
interface Someone {
  readonly id: string;
  readonly at: RunPoint | null;
  readonly cast: { readonly spec: { readonly id: string; readonly npc?: boolean } };
}

/**
 * Who a game waits to see come near whom. Only the pairs its rules name are
 * looked at, each once a step however many rules ask: far apart, that is one
 * distance. A role several play is one pair for each of them. Whether someone
 * is seen is asked only once they are near enough.
 */
export class WalkNearWatch {
  private readonly watched: readonly Watched[];

  /** `people`: the roles people can play, whom a word that names nobody means. */
  constructor(words: readonly NearWord[], people: readonly string[]) {
    const found = new Map<string, Map<string, Asked>>();
    for (const { role, other, withinMm = DEFAULT_WALK_WITHIN_MM, sees = false } of words) {
      const asked = found.get(other) ?? new Map<string, Asked>();
      found.set(other, asked);
      const ask = asked.get(`${withinMm} ${sees}`) ?? { withinMm, sees, roles: new Set<string>(), met: new Set<string>() };
      asked.set(`${withinMm} ${sees}`, ask);
      for (const who of role === undefined ? people : [role]) ask.roles.add(who);
    }
    this.watched = [...found].map(([other, by]) => {
      const asked = [...by.values()];
      return { other, asked, roles: [...new Set(asked.flatMap(({ roles }) => [...roles]))], widestMm: Math.max(...asked.map((a) => a.withinMm)) + PARTED_MM };
    });
  }

  any(): boolean {
    return this.watched.length > 0;
  }

  /** `sees`: whether the first notices the second now. */
  check<T extends Someone>(everyone: Iterable<T>, sees: (who: T, whom: T) => boolean, tell: (event: WalkHappening) => void): void {
    const seats = new Map<string, T[]>();
    for (const one of everyone) {
      const those = seats.get(one.cast.spec.id);
      if (those) those.push(one);
      else seats.set(one.cast.spec.id, [one]);
    }
    for (const pair of this.watched) {
      for (const role of pair.roles) {
        for (const who of seats.get(role) ?? []) {
          for (const whom of seats.get(pair.other) ?? []) if (who !== whom) this.look(who, whom, pair, sees, tell);
        }
      }
    }
  }

  private look<T extends Someone>(who: T, whom: T, { asked, widestMm }: Watched, sees: (who: T, whom: T) => boolean, tell: (event: WalkHappening) => void): void {
    const mm = who.at && whom.at ? walkDistanceMm(who.at, whom.at) : Infinity;
    if (mm > widestMm && asked.every(({ met }) => met.size === 0)) return;
    const { id: role, npc } = who.cast.spec;
    const key = `${who.id} ${whom.id}`;
    let seen: boolean | null = null;
    for (const ask of asked) {
      if (!ask.roles.has(role)) continue;
      const was = ask.met.has(key);
      const is = mm <= ask.withinMm + (was ? PARTED_MM : 0) && (!ask.sees || (seen ??= sees(whom, who)));
      if (is === was) continue;
      if (is) ask.met.add(key);
      else ask.met.delete(key);
      if (is) tell({ kind: "near", role: who.id, other: whom.id, person: npc !== true, withinMm: ask.withinMm, sees: ask.sees });
    }
  }

  /** Someone left the play. */
  gone(id: string): void {
    for (const { asked } of this.watched) for (const { met } of asked) for (const key of met) if (key.split(" ").includes(id)) met.delete(key);
  }

  /** Who has met whom now, for someone else to go on with, each by what an entry is named after. */
  met(): readonly (readonly string[])[] {
    return this.watched.flatMap(({ asked }) => asked.flatMap(({ withinMm, sees, met }) => [...met].map((key) => [...key.split(" "), String(withinMm), sees ? "seen" : "near"])));
  }

  /** Have two people stand as someone else had them: met, or not. */
  stand([who = "", whom = "", within, how]: readonly string[], met: boolean): void {
    for (const { other, asked } of this.watched) {
      if (other !== walkRoleOf(whom)) continue;
      for (const ask of asked) {
        if (String(ask.withinMm) !== within || ask.sees !== (how === "seen") || !ask.roles.has(walkRoleOf(who))) continue;
        if (met) ask.met.add(`${who} ${whom}`);
        else ask.met.delete(`${who} ${whom}`);
      }
    }
  }
}
