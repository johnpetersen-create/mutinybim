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

/** The core: states by id, labelled transitions by id, and the initial state's id. */
export function canonicalize(records: ReadonlyMap<string, State>, transitions: readonly (readonly [string, string, string])[], initial: readonly string[]): Canonicalized {
  if (initial.length !== 1) fail(`expected exactly one initial state, found ${initial.length}`);
  const first = records.values().next();
  if (first.done) fail("no states");
  const variables = Object.keys(first.value).sort(byCodeUnits);
  const want = JSON.stringify(variables);
  const nodes = [...records].map(([id, s]) => {
    if (JSON.stringify(Object.keys(s).sort(byCodeUnits)) !== want) fail(`state ${id} has other variables`);
    const tuple = variables.map((v) => s[v]!);
    return { id, tuple, text: JSON.stringify(tuple) };
  });
  nodes.sort((a, b) => byCodeUnits(a.text, b.text));
  for (let k = 1; k < nodes.length; k++) if (nodes[k]!.text === nodes[k - 1]!.text) fail("two ids name the same state");
  const order = new Map(nodes.map((n, i) => [n.id, i]));
  const columns = variables.map((_, i) => [...new Set(nodes.map((n) => JSON.stringify(n.tuple[i])))].sort(byCodeUnits).map((t) => JSON.parse(t) as Value));
  const dictionaries = columns.map((col) => new Map(col.map((v, i) => [JSON.stringify(v), i])));
  const actions = [...new Set(transitions.map((t) => t[1]))].sort(byCodeUnits);
  const actionIndex = new Map(actions.map((a, i) => [a, i]));
  const times = new Map<string, number>();
  const edges: [number, number, number][] = [];
  for (const [from, label, to] of transitions) {
    const a = order.get(from);
    const b = order.get(to);
    if (a === undefined || b === undefined) fail(`transition ${from} -> ${to} names an unknown state`);
    const edge: [number, number, number] = [a, actionIndex.get(label)!, b];
    const key = edge.join(",");
    const n = times.get(key);
    times.set(key, (n ?? 0) + 1);
    if (n === undefined) edges.push(edge);
  }
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  const repeated = edges.flatMap((e, i): [number, number][] => {
    const n = times.get(e.join(","))!;
    return n > 1 ? [[i, n]] : [];
  });
  const init = order.get(initial[0]!);
  if (init === undefined) fail("the initial state is not a state");
  return {
    graph: {
      format: GRAPH_FORMAT,
      variables,
      columns,
      actions,
      initial: init,
      states: nodes.map((n) => n.tuple.map((v, i) => dictionaries[i]!.get(JSON.stringify(v))!)),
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
  const transitions = x.transitions.map(([a, act, b]) => [String(a), x.actionNames[act]!, String(b)] as const);
  return canonicalize(records, transitions, x.initial.map(String));
}

const QUOTED = '("(?:\\\\.|[^"\\\\])*")';
const NODE = new RegExp(`^(-?\\d+) \\[label=${QUOTED}(?:,tooltip=${QUOTED})?(,style = filled)?\\];?$`);
const EDGE = new RegExp(`^(-?\\d+) -> (-?\\d+) \\[label=${QUOTED},color="black",fontcolor="black"\\];$`);
const FIELD = /^\/\\ (\w+) = (.+)$/;

/** A TLC state value as text: booleans, whole numbers and strings (all STR-1 uses). Anything else is refused. */
export function parseTlcValue(text: string): Value {
  if (text === "TRUE") return true;
  if (text === "FALSE") return false;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^"(?:\\.|[^"\\])*"$/.test(text)) return JSON.parse(text) as string;
  return fail(`unsupported TLC value ${text.slice(0, 40)}`);
}

/** A TLC state label ("/\ x = 1\n/\ y = TRUE") as a record. */
export function parseTlcState(label: string): State {
  const s: Record<string, Value> = {};
  for (const line of label.split("\n")) {
    const m = FIELD.exec(line);
    if (!m) fail(`unparsed TLC field ${line.slice(0, 40)}`);
    if (Object.hasOwn(s, m[1]!)) fail(`variable ${m[1]} twice in one state`);
    s[m[1]!] = parseTlcValue(m[2]!);
  }
  return s;
}

/** TLC's `-dump dot,actionlabels` output in canonical form. */
export function canonicalFromDot(dot: string): Canonicalized {
  const records = new Map<string, State>();
  const transitions: [string, string, string][] = [];
  const initial: string[] = [];
  for (const line of dot.split("\n")) {
    let m = EDGE.exec(line);
    if (m) {
      transitions.push([m[1]!, JSON.parse(m[3]!) as string, m[2]!]);
      continue;
    }
    m = NODE.exec(line);
    if (m) {
      const label = JSON.parse(m[2]!) as string;
      if (m[3] !== undefined && JSON.parse(m[3]) !== label) fail("a TLC tooltip differs from its state label");
      if (records.has(m[1]!)) fail(`TLC id ${m[1]} twice`);
      records.set(m[1]!, parseTlcState(label));
      if (m[4]) initial.push(m[1]!);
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
  return Object.fromEntries(g.variables.map((v, k) => [v, g.columns[k]![coded[k]!]!]));
}
