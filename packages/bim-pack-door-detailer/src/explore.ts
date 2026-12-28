/**
 * A small explicit-state explorer: breadth-first search over a `Spec`, the way TLC explores a model with one worker.
 *
 * It mirrors what TLC counts, so the two can be compared number for number:
 * - "generated" is the initial states plus every successor produced, repeats and self-loops included;
 * - "distinct" is the number of different states reached;
 * - actions are tried in the order of the TLA+ `Next` disjuncts, and new states are queued first in, first out, so a
 *   counterexample is a shortest one (TLC's breadth-first search gives a shortest one too).
 *
 * The TLA+ model stays the authority. What this explorer says about a port is evidence only for the configurations
 * whose complete graph a test holds byte-identical to the graph TLC dumped from the TLA+ source (see
 * canonical-graph.ts); for any other constants it is a literal transcription, not a checked one.
 *
 * Not TLC's semantics in general: no CONSTRAINT or ACTION_CONSTRAINT, no fairness or liveness, one worker's order only,
 * and deadlock is checked only when asked (`checkDeadlock`; TLC checks it by default unless a cfg says
 * CHECK_DEADLOCK FALSE).
 */

export type Value = boolean | number | string;
export type State = Readonly<Record<string, Value>>;

/** One disjunct of `Next`: every successor it allows from `s` (none when it is disabled). */
export interface Action<S extends State> {
  readonly name: string;
  next(s: S): readonly S[];
}

export interface Invariant<S extends State> {
  readonly name: string;
  holds(s: S): boolean;
}

/** A property `[][A]_vars`: checked on every step that changes a variable (a stuttering step satisfies it). */
export interface ActionProperty<S extends State> {
  readonly name: string;
  holds(from: S, to: S): boolean;
}

export interface Spec<S extends State> {
  /** Every variable, so a state's key is the same however its record was built. */
  readonly variables: readonly string[];
  readonly init: readonly S[];
  /** `Next`'s disjuncts, in the order the TLA+ source lists them. */
  readonly actions: readonly Action<S>[];
  readonly invariants: readonly Invariant<S>[];
  readonly actionProperties: readonly ActionProperty<S>[];
}

/** One step of a counterexample: the action taken to reach `state` (null for the initial state). */
export interface Step<S extends State> {
  readonly action: string | null;
  readonly state: S;
}

export interface Violation<S extends State> {
  readonly property: string;
  /** "deadlock": a state with no successor at all (property "Deadlock"), only with `checkDeadlock`. */
  readonly kind: "invariant" | "action" | "deadlock";
  /** A shortest behaviour that ends in the violation, initial state first. Its length is TLC's "witness states". */
  readonly trace: readonly Step<S>[];
}

export interface ExploreOptions {
  /** Stop at the first violation, as TLC does without `-continue`. Default false: explore the whole graph. */
  readonly stopAtFirstViolation?: boolean;
  /** Refuse to explore past this many distinct states (a lint budget guard). Default 100,000. */
  readonly maxStates?: number;
  /**
   * Report a reachable state with no successor, as TLC does by default (exit 11, "Deadlock reached"). Default false.
   * A self-loop is a successor, so a state whose only move is to stay put is not a deadlock.
   */
  readonly checkDeadlock?: boolean;
}

export interface Exploration<S extends State> {
  readonly variables: readonly string[];
  /** Distinct states, in the order they were found. */
  readonly states: readonly S[];
  /** Indexes of the initial states. */
  readonly initial: readonly number[];
  /** Every successor produced, in the order produced: [from, action index, to]. Repeats are kept. */
  readonly transitions: readonly (readonly [number, number, number])[];
  readonly actionNames: readonly string[];
  readonly generated: number;
  readonly distinct: number;
  /** Breadth-first levels, counting the initial states as level 1 (TLC's "depth of the complete state graph search"). */
  readonly depth: number;
  /** False when the search stopped at a violation or at the state budget. */
  readonly complete: boolean;
  /** The first violation of each property, in the order found: each is a shortest counterexample for its property. */
  readonly violations: readonly Violation<S>[];
}

export class StateBudgetExceeded extends Error {
  constructor(readonly limit: number) {
    super(`the model has more than ${limit} distinct states`);
  }
}

export function stateKey(variables: readonly string[], s: State): string {
  return JSON.stringify(variables.map((v) => {
    const value = s[v];
    if (value === undefined) throw new Error(`state has no variable ${v}`);
    return value;
  }));
}

type TrieNode = Map<Value, TrieNode | number>;

export function explore<S extends State>(spec: Spec<S>, options: ExploreOptions = {}): Exploration<S> {
  const maxStates = options.maxStates ?? 100_000;
  const stopEarly = options.stopAtFirstViolation === true;
  const vars = spec.variables;
  const nVars = vars.length;
  const lastName = vars[nVars - 1];
  const root: TrieNode = new Map();
  let emptyIndex: number | undefined;
  const states: S[] = [];
  const parent: (readonly [number, number] | null)[] = [];
  const level: number[] = [];
  const initial: number[] = [];
  const transitions: [number, number, number][] = [];
  const violations: Violation<S>[] = [];
  const broken = new Set<string>();
  let generated = 0;
  let stopped = false;

  const traceTo = (i: number): Step<S>[] => {
    const out: Step<S>[] = [];
    for (let k: number | null = i; k !== null; ) {
      const p: readonly [number, number] | null = parent[k] ?? null;
      const state = states[k];
      const action = p === null ? null : spec.actions[p[1]];
      if (state === undefined || action === undefined) throw new Error(`the search kept no state or action for step ${out.length + 1} of a trace`);
      out.push({ action: action && action.name, state });
      k = p === null ? null : p[0];
    }
    return out.reverse();
  };

  /** Checks a newly found state's invariants, in the spec's order. True when the search must stop. */
  const checkState = (i: number, state: S): boolean => {
    for (const inv of spec.invariants) {
      if (broken.has(inv.name) || inv.holds(state)) continue;
      broken.add(inv.name);
      violations.push({ property: inv.name, kind: "invariant", trace: traceTo(i) });
      if (stopEarly) return true;
    }
    return false;
  };

  const add = (s: S, fromHead: number, fromAction: number, depth: number): number => {
    if (nVars === 0) {
      if (emptyIndex !== undefined) return emptyIndex;
      if (states.length >= maxStates) throw new StateBudgetExceeded(maxStates);
      emptyIndex = 0;
      states.push(s);
      parent.push(fromHead < 0 ? null : [fromHead, fromAction]);
      level.push(depth);
      return ~0;
    }
    let node: TrieNode = root;
    for (let k = 0; k < nVars - 1; k++) {
      const vName = vars[k];
      if (vName === undefined) throw new Error(`the model does not name its variable ${k + 1}`);
      const value = s[vName];
      if (value === undefined) throw new Error(`state has no variable ${vName}`);
      let next = node.get(value) as TrieNode | undefined;
      if (next === undefined) {
        next = new Map();
        node.set(value, next);
      }
      node = next;
    }
    if (lastName === undefined) throw new Error(`the model does not name its variable ${nVars}`);
    const lastValue = s[lastName];
    if (lastValue === undefined) throw new Error(`state has no variable ${lastName}`);
    const known = node.get(lastValue) as number | undefined;
    if (known !== undefined) return known;
    if (states.length >= maxStates) throw new StateBudgetExceeded(maxStates);
    const i = states.length;
    node.set(lastValue, i);
    states.push(s);
    parent.push(fromHead < 0 ? null : [fromHead, fromAction]);
    level.push(depth);
    return ~i;
  };

  for (const s of spec.init) {
    generated++;
    const res = add(s, -1, -1, 1);
    if (res >= 0) continue;
    const i = ~res;
    initial.push(i);
    if (checkState(i, s)) {
      stopped = true;
      break;
    }
  }

  const actions = spec.actions;
  const actionProps = spec.actionProperties;
  search: for (let head = 0; !stopped && head < states.length; head++) {
    const from = states[head];
    const depth = level[head];
    if (from === undefined || depth === undefined) throw new Error(`the search kept no state ${head}`);
    const nextDepth = depth + 1;
    let successors = 0;
    for (let a = 0; a < actions.length; a++) {
      const action = actions[a];
      if (action === undefined) throw new Error(`the model has no action ${a + 1}`);
      const nextStates = action.next(from);
      for (let t = 0; t < nextStates.length; t++) {
        const to = nextStates[t];
        if (to === undefined) throw new Error(`the action ${action.name} gave no state`);
        generated++;
        successors++;
        const res = add(to, head, a, nextDepth);
        const isNew = res < 0;
        const i = isNew ? ~res : res;
        transitions.push([head, a, i]);
        if (isNew && checkState(i, to)) {
          stopped = true;
          break search;
        }
        // The state index already identifies the full variable tuple, including stuttering steps.
        if (i === head) continue;
        for (const prop of actionProps) {
          if (broken.has(prop.name) || prop.holds(from, to)) continue;
          broken.add(prop.name);
          violations.push({ property: prop.name, kind: "action", trace: [...traceTo(head), { action: action.name, state: to }] });
          if (stopEarly) {
            stopped = true;
            break search;
          }
        }
      }
    }
    if (successors === 0 && options.checkDeadlock === true && !broken.has("Deadlock")) {
      broken.add("Deadlock");
      violations.push({ property: "Deadlock", kind: "deadlock", trace: traceTo(head) });
      if (stopEarly) stopped = true;
    }
  }

  return {
    variables: vars,
    states,
    initial,
    transitions,
    actionNames: spec.actions.map((a) => a.name),
    generated,
    distinct: states.length,
    depth: level.reduce((m, d) => Math.max(m, d), 0),
    complete: !stopped,
    violations,
  };
}

/** True when the action has a successor from `s` (TLA+ `ENABLED`). */
export function enabled<S extends State>(action: Action<S>, s: S): boolean {
  return action.next(s).length > 0;
}
