import type { WalkRule } from "./game";
import { walkWordRow, type WalkHappening, type WalkNow } from "./word-point";
import { DEFAULT_WALK_WITHIN_MM, inRange, isKnownWord, isWalkSeatOf, WALK_WORDS, type WalkDo, type WalkIf, type WalkWhen } from "./words";

/** A rule that goes off more often than this in one chain of events is going round in a circle. */
export const WALK_RULE_MAX_PER_CHAIN = 16;
/** Every rule's firings in one chain together, which bounds the work one event can ask for. */
export const WALK_RULES_MAX_PER_CHAIN = 512;
/** Rules waiting out their `afterSeconds` at once. */
export const WALK_RULES_MAX_WAITING = 128;
const NO_TIME = 1e-9;

/** An add-on's function that throws says no: a game goes on without it. */
function safely<T>(run: () => T, otherwise: T): T {
  try {
    return run();
  } catch {
    return otherwise;
  }
}

const same = (wanted: unknown, is: unknown) => wanted === undefined || wanted === is;
const by = (wanted: string | undefined, who: string | undefined) => wanted === undefined || (who !== undefined && isWalkSeatOf(wanted, who));

/** Whether this is what the word waits for. */
export function walkHappened(when: WalkWhen, event: WalkHappening, now: WalkNow): boolean {
  if (!isKnownWord("when", when)) {
    const row = walkWordRow("when", when.kind);
    return row !== null && safely(() => row.happens(when, event, now), false);
  }
  if (when.kind !== event.kind) return false;
  switch (when.kind) {
    case "begin":
      return true;
    case "used":
    case "state":
      return when.part === event.part && same(when.interaction, event.interaction) && same(when.state, event.state) && by("role" in when ? when.role : undefined, event.role);
    case "reading":
      return when.part === event.part && when.interaction === event.interaction && event.value !== undefined && inRange(when, event.value);
    case "enter":
    case "leave":
      return when.place === event.place && by(when.role, event.role);
    case "timer":
      return when.seconds === event.seconds && Boolean(when.every) === Boolean(event.every);
    case "counter":
      return when.counter === event.counter && inRange(when, event.value ?? NaN) && !inRange(when, event.before ?? NaN);
    case "dribble":
    case "catch":
    case "turnover":
    case "through":
    case "miss":
    case "pick":
      return when.part === event.part && by(when.role, event.role);
    case "drop":
      return when.part === event.part && by(when.role, event.role) && (when.place === undefined || (event.at !== undefined && now.covers(when.place, event.at) === true));
    case "done":
      return when.objective === event.objective;
    case "near":
      return by(when.other, event.other) && (when.role === undefined ? event.person === true : by(when.role, event.role)) && (when.withinMm ?? DEFAULT_WALK_WITHIN_MM) === event.withinMm && Boolean(when.sees) === event.sees;
  }
}

/** Undefined when it asks about something the game doesn't have. */
function reads(cond: WalkIf, event: WalkHappening, now: WalkNow): boolean | undefined {
  if (!isKnownWord("if", cond)) {
    const row = walkWordRow("if", cond.kind);
    return row ? safely(() => row.holds(cond, now, event), undefined) : undefined;
  }
  switch (cond.kind) {
    case "counter": {
      const value = now.counter(cond.counter, event.role);
      return value === undefined ? undefined : inRange(cond, value);
    }
    case "state": {
      const state = now.state(cond.part, cond.interaction);
      return state === undefined ? undefined : state === cond.state;
    }
    case "reading": {
      const value = now.reading(cond.part, cond.interaction);
      return value === undefined ? undefined : inRange(cond, value);
    }
    case "holds":
      return now.holds(cond.part, cond.role ?? event.role);
    case "role":
      return by(cond.role, event.role);
    case "inside":
      return now.inside(cond.place, cond.role ?? event.role);
    case "done":
      return now.done(cond.objective);
    case "near": {
      const role = cond.role ?? event.role;
      const mm = role === undefined ? undefined : now.apart(role, cond.other);
      if (role === undefined || mm === undefined) return undefined;
      return mm <= (cond.withinMm ?? DEFAULT_WALK_WITHIN_MM) && (!cond.sees || now.sees(cond.other, role));
    }
    // Each person answers it for themselves: see `audienceOf`.
    case "gentle":
      return undefined;
  }
}

/** Whether every condition holds. One that can't be read never does, whichever way round it is put. */
export function walkHolds(conditions: readonly WalkIf[] | undefined, event: WalkHappening, now: WalkNow): boolean {
  return (conditions ?? []).every((cond) => {
    const is = reads(cond, event, now);
    return is !== undefined && is !== (cond.not === true);
  });
}

/** The kernel's own actions a word stands for. */
export function walkActions(word: WalkDo, event: WalkHappening, now: WalkNow): readonly Extract<WalkDo, { kind: "set" | "count" | "say" | "sound" | "move" | "away" | "look" | "end" }>[] {
  if (isKnownWord("do", word)) return [word];
  const row = walkWordRow("do", word.kind);
  return row ? safely(() => row.does(word, now, event).slice(0, 8).filter((w) => isKnownWord("do", w)), []) : [];
}

/** For whom a rule that asks `gentle` is: those who want a gentle game (true) or don't (false). Undefined: everyone. Null: nobody can be both. */
function audienceOf(rule: WalkRule): boolean | undefined | null {
  const asked = new Set((rule.if ?? []).flatMap((cond) => (isKnownWord("if", cond) && cond.kind === "gentle" ? [cond.not !== true] : [])));
  return asked.size > 1 ? null : [...asked][0];
}

/** Something a rule does, and for whom, when it isn't for everyone. */
export interface WalkRuleAct {
  readonly word: WalkDo;
  readonly gentle: boolean | undefined;
}
/** Whether a rule may ask more of what set it off than who did it. The kernel's own words don't; an add-on's might. */
export function walkRuleAsksWhat(rule: WalkRule): boolean {
  return !(rule.if ?? []).every((w) => isKnownWord("if", w)) || !rule.do.every((w) => isKnownWord("do", w));
}

/** What a rule keeps while it waits: no more than it will ask, since everyone in the round keeps it too. */
const toKeep = (rule: WalkRule, event: WalkHappening): WalkHappening => (walkRuleAsksWhat(rule) ? event : { kind: event.kind, ...(event.role !== undefined ? { role: event.role } : {}) });

/** A rule waiting out its `afterSeconds`, and what set it off. */
interface Waiting {
  /** Its own number in this play. */
  readonly n: number;
  readonly rule: Kept;
  readonly event: WalkHappening;
  readonly at: number;
}

interface Kept {
  readonly spec: WalkRule;
  /** What must hold in the round itself. */
  readonly holds: readonly WalkIf[];
  readonly gentle: boolean | undefined;
  fired: number;
  inChain: number;
  stopped: boolean;
}

/**
 * A game's rules in one play: which to try when something happens, which are
 * waiting, and which went round in a circle. It carries nothing out; the play
 * does what `happened` and `due` hand it.
 */
export class WalkRules {
  private readonly rules: readonly Kept[];
  /** Rules by the kinds that can set them off, in list order. A rule with an add-on's word is tried on everything. */
  private readonly byKind: ReadonlyMap<string, readonly Kept[]>;
  private readonly waiting: Waiting[] = [];
  private waited = 0;
  private inChain = 0;

  constructor(rules: readonly WalkRule[], private readonly now: WalkNow) {
    this.rules = rules.map((spec) => {
      const gentle = audienceOf(spec);
      return { spec, gentle: gentle ?? undefined, holds: (spec.if ?? []).filter((cond) => gentle === null || cond.kind !== "gentle"), fired: 0, inChain: 0, stopped: false };
    });
    this.byKind = new Map(Object.keys(WALK_WORDS.when).map((kind) => [kind, this.rules.filter(({ spec }) => spec.when.some((w) => w.kind === kind || !isKnownWord("when", w)))]));
  }

  /** A new chain: something happened that no rule caused. */
  chain(): void {
    this.inChain = 0;
    for (const rule of this.rules) rule.inChain = 0;
  }

  /** What to do about this, now. A rule that waits is kept for `due`. */
  *happened(event: WalkHappening, at: number): Generator<WalkRuleAct> {
    for (const rule of this.byKind.get(event.kind) ?? []) {
      if (rule.stopped || !rule.spec.when.some((w) => walkHappened(w, event, this.now))) continue;
      if (rule.spec.afterSeconds !== undefined) {
        if (this.waiting.length < WALK_RULES_MAX_WAITING) this.waiting.push({ n: ++this.waited, rule, event: toKeep(rule.spec, event), at: at + rule.spec.afterSeconds });
        else rule.stopped = true;
      } else yield* this.fire(rule, event);
    }
  }

  /** When the next waiting rule is due. */
  next(): number {
    let at = Infinity;
    for (const w of this.waiting) at = Math.min(at, w.at);
    return at;
  }

  /** What the rules that have waited long enough do, the longest wait over first. */
  *due(at: number): Generator<WalkRuleAct & { readonly event: WalkHappening }> {
    const over = this.waiting.filter((w) => w.at <= at + NO_TIME).sort((a, b) => a.at - b.at);
    if (over.length === 0) return;
    const still = this.waiting.filter((w) => w.at > at + NO_TIME);
    this.waiting.splice(0, this.waiting.length, ...still);
    for (const { rule, event } of over) for (const act of this.fire(rule, event)) yield { event, ...act };
  }

  report(): readonly { readonly id: string; readonly fired: number; readonly stopped: boolean }[] {
    return this.rules.map(({ spec, fired, stopped }) => ({ id: spec.id, fired, stopped }));
  }

  /** The rules that wait, for someone else to go on with. */
  waits(): readonly { readonly n: number; readonly rule: string; readonly at: number; readonly event: WalkHappening }[] {
    return this.waiting.map(({ n, rule, at, event }) => ({ n, rule: rule.spec.id, at, event }));
  }

  /** Stand a rule where someone else had it. */
  stand(id: string, fired: number, stopped: boolean): void {
    const rule = this.rules.find(({ spec }) => spec.id === id);
    if (rule) Object.assign(rule, { fired, stopped });
  }

  /** Have a rule wait as someone else had it wait, or no longer. */
  wait(n: number, given: { readonly rule: string; readonly at: number; readonly event: WalkHappening } | null): void {
    const i = this.waiting.findIndex((w) => w.n === n);
    if (i >= 0) this.waiting.splice(i, 1);
    const rule = given && this.rules.find(({ spec }) => spec.id === given.rule);
    this.waited = Math.max(this.waited, n);
    if (given && rule && this.waiting.length < WALK_RULES_MAX_WAITING) this.waiting.push({ n, rule, at: given.at, event: given.event });
  }

  private *fire(rule: Kept, event: WalkHappening): Generator<WalkRuleAct> {
    if (rule.stopped || (rule.spec.times !== undefined && rule.fired >= rule.spec.times) || !walkHolds(rule.holds, event, this.now)) return;
    if (rule.inChain >= WALK_RULE_MAX_PER_CHAIN || this.inChain >= WALK_RULES_MAX_PER_CHAIN) {
      rule.stopped = true;
      return;
    }
    rule.inChain++;
    this.inChain++;
    rule.fired++;
    for (const word of rule.spec.do) yield { word, gentle: rule.gentle };
  }
}
