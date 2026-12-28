/**
 * One canonical form for a complete state graph, whether TLC dumped it (`-dump dot,actionlabels`) or the TypeScript
 * explorer built it. Two graphs are the same model behaviour exactly when their canonical JSON is byte-identical.
 *
 * Lossless for the labelled transition relation, and deterministic:
 * - variables are sorted by name, and each state is the tuple of its values in that order;
 * - states are sorted by their JSON tuple, comparing UTF-16 code units (no locale, so every Node gives one order);
 * - each column is a dictionary of the values that occur, and states store dictionary indexes;
 * - every labelled transition is kept, self-loops included, as [from, action, to], sorted; a transition produced more
 *   than once is kept once in the graph. Beside the graph (not in its JSON, so the graph format is unchanged), the
 *   total of occurrences lets "generated" be checked, and `repeated` lists each edge produced more than once with its
 *   count. Only MAG-1 has such edges: TLC follows each true disjunct of a guard as its own branch (src/models/mag1.ts).
 *
 * scripts/tlc-graph.mjs is the plain-JavaScript twin used where TLC runs; a test holds the two to the same output.
 */
import type { Exploration, State, Value } from "./explore";

export const GRAPH_FORMAT = "door-detailer-graph-v1";

export interface CanonicalGraph {
  readonly format: typeof GRAPH_FORMAT;
  readonly variables: readonly string[];
  readonly columns: readonly (readonly Value[])[];
  readonly actions: readonly string[];
  readonly initial: number;
  readonly states: readonly (readonly number[])[];
  readonly edges: readonly (readonly [number, number, number])[];
}

export interface Canonicalized {
  readonly graph: CanonicalGraph;
  /** Every transition produced, repeats included. TLC's "states generated" is this plus the initial states. */
  readonly occurrences: number;
  /** Each edge produced more than once, as [index into graph.edges, times produced], by index. */
  readonly repeated: readonly (readonly [number, number])[];
}

/**
 * A canonical graph bigger than this is pinned by its SHA-256 in TLC's receipt instead of being committed as a file
 * (scripts/tlc-graph.mjs holds the same number, and check.mjs uses that one).
 */
export const GRAPH_FILE_LIMIT_BYTES = 512 * 1024;

const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function fail(message: string): never {
  throw new Error(`canonical graph: ${message}`);
}

/** What a list or map must hold at that place, or the reason it can't be written down. */
function found<T>(value: T | undefined, what: string): T {
  return value === undefined ? fail(what) : value;
}

/** The core: states by id, labelled transitions by id, and the initial state's id. */
export function canonicalize(records: ReadonlyMap<string, State>, transitions: readonly (readonly [string, string, string])[], initial: readonly string[]): Canonicalized {
  const [initialId] = initial;
  if (initialId === undefined || initial.length !== 1) fail(`expected exactly one initial state, found ${initial.length}`);
  const first = records.values().next();
  if (first.done) fail("no states");
  const variables = Object.keys(first.value).sort(byCodeUnits);
  const want = JSON.stringify(variables);
  const nodes = [...records].map(([id, s]) => {
    if (JSON.stringify(Object.keys(s).sort(byCodeUnits)) !== want) fail(`state ${id} has other variables`);
    const tuple = variables.map((v) => found(s[v], `state ${id} has no value for ${v}`));
    return { id, tuple, text: JSON.stringify(tuple) };
  });
  nodes.sort((a, b) => byCodeUnits(a.text, b.text));
  let before: string | undefined;
  for (const { text } of nodes) {
    if (text === before) fail("two ids name the same state");
    before = text;
  }
  const order = new Map(nodes.map((n, i) => [n.id, i]));
  const columns = variables.map((_, i) => {
    const byText = new Map<string, Value>();
    for (const { tuple } of nodes) {
      const value = tuple[i];
      if (value !== undefined) byText.set(JSON.stringify(value), value);
    }
    return [...byText].sort(([a], [b]) => byCodeUnits(a, b)).map(([, value]) => value);
  });
  const dictionaries = columns.map((col) => new Map(col.map((v, i) => [JSON.stringify(v), i])));
  const actions = [...new Set(transitions.map((t) => t[1]))].sort(byCodeUnits);
  const actionIndex = new Map(actions.map((a, i) => [a, i]));
  const times = new Map<string, number>();
  const edges: [number, number, number][] = [];
  for (const [from, label, to] of transitions) {
    const a = order.get(from);
    const b = order.get(to);
    if (a === undefined || b === undefined) fail(`transition ${from} -> ${to} names an unknown state`);
    const action = found(actionIndex.get(label), `transition ${from} -> ${to} names an unknown action`);
    const edge: [number, number, number] = [a, action, b];
    const key = edge.join(",");
    const n = times.get(key);
    times.set(key, (n ?? 0) + 1);
    if (n === undefined) edges.push(edge);
  }
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  const repeated = edges.flatMap((e, i): [number, number][] => {
    const n = found(times.get(e.join(",")), `edge ${e.join(",")} was never counted`);
    return n > 1 ? [[i, n]] : [];
  });
  const init = order.get(initialId);
  if (init === undefined) fail("the initial state is not a state");
  return {
    graph: {
      format: GRAPH_FORMAT,
      variables,
      columns,
      actions,
      initial: init,
      states: nodes.map((n) => n.tuple.map((v, i) => found(dictionaries[i]?.get(JSON.stringify(v)), `state ${n.id} has a value outside its column`))),
      edges,
    },
    occurrences: transitions.length,
    repeated,
  };
}

/** The explorer's complete graph in canonical form. Refuses a search that stopped early. */
export function canonicalFromExploration(x: Exploration<State>): Canonicalized {
  if (!x.complete) fail("the exploration stopped before the graph was complete");
  const records = new Map(x.states.map((s, i) => [String(i), s] as const));
  const transitions = x.transitions.map(([a, act, b]) => [String(a), found(x.actionNames[act], `transition ${a} -> ${b} names an unknown action`), String(b)] as const);
  return canonicalize(records, transitions, x.initial.map(String));
}

const QUOTED = '("(?:\\\\.|[^"\\\\])*")';
const NODE = new RegExp(`^(-?\\d+) \\[label=${QUOTED}(?:,tooltip=${QUOTED})?(,style = filled)?\\];?$`);
const EDGE = new RegExp(`^(-?\\d+) -> (-?\\d+) \\[label=${QUOTED},color="black",fontcolor="black"\\];$`);
const FIELD = /^\/\\ (\w+) = (.+)$/;

/** TLC's quoted text, unescaped. */
function quotedText(quoted: string): string {
  const text: unknown = JSON.parse(quoted);
  return typeof text === "string" ? text : fail(`expected quoted text, found ${quoted.slice(0, 40)}`);
}

/** A TLC state value as text: booleans, whole numbers and strings (all STR-1 uses). Anything else is refused. */
export function parseTlcValue(text: string): Value {
  if (text === "TRUE") return true;
  if (text === "FALSE") return false;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^"(?:\\.|[^"\\])*"$/.test(text)) return quotedText(text);
  return fail(`unsupported TLC value ${text.slice(0, 40)}`);
}

/** A TLC state label ("/\ x = 1\n/\ y = TRUE") as a record. */
export function parseTlcState(label: string): State {
  const s: Record<string, Value> = {};
  for (const line of label.split("\n")) {
    const m = FIELD.exec(line);
    if (!m) fail(`unparsed TLC field ${line.slice(0, 40)}`);
    const [, name, value] = m;
    if (name === undefined || value === undefined) fail(`unparsed TLC field ${line.slice(0, 40)}`);
    if (Object.hasOwn(s, name)) fail(`variable ${name} twice in one state`);
    s[name] = parseTlcValue(value);
  }
  return s;
}

/** TLC's `-dump dot,actionlabels` output in canonical form. */
export function canonicalFromDot(dot: string): Canonicalized {
  const records = new Map<string, State>();
  const transitions: [string, string, string][] = [];
  const initial: string[] = [];
  for (const line of dot.split("\n")) {
    const [, from, to, action] = EDGE.exec(line) ?? [];
    if (from !== undefined && to !== undefined && action !== undefined) {
      transitions.push([from, quotedText(action), to]);
      continue;
    }
    const [, id, quoted, tooltip, filled] = NODE.exec(line) ?? [];
    if (id !== undefined && quoted !== undefined) {
      const label = quotedText(quoted);
      if (tooltip !== undefined && JSON.parse(tooltip) !== label) fail("a TLC tooltip differs from its state label");
      if (records.has(id)) fail(`TLC id ${id} twice`);
      records.set(id, parseTlcState(label));
      if (filled) initial.push(id);
      continue;
    }
    if (line.includes("label=")) fail(`unparsed TLC record ${line.slice(0, 60)}`);
  }
  return canonicalize(records, transitions, initial);
}

export function serializeGraph(g: CanonicalGraph): string {
  return `${JSON.stringify(g)}\n`;
}

/** Decode a canonical state back to a record (for replaying a stored graph). */
export function decodeState(g: CanonicalGraph, i: number): State {
  const coded = g.states[i];
  if (!coded) fail(`no state ${i}`);
  return Object.fromEntries(g.variables.map((v, k) => {
    const at = coded[k];
    return [v, found(at === undefined ? undefined : g.columns[k]?.[at], `state ${i} has no value for ${v}`)];
  }));
}
