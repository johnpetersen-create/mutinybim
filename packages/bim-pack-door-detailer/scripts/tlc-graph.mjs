// Plain-JavaScript twin of src/canonical-graph.ts for the machine that runs TLC (no TypeScript there).
// A test feeds the same TLC output to both and requires byte-identical JSON. Pure functions only: no file or
// process access, so it can be imported anywhere.

export const GRAPH_FORMAT = "door-detailer-graph-v1";
// A canonical graph bigger than this is pinned by its SHA-256 in the receipt instead of being written as a file
// (src/canonical-graph.ts holds the same number; a test holds the two equal).
export const GRAPH_FILE_LIMIT_BYTES = 512 * 1024;

const byCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fail = (message) => {
  throw new Error(`canonical graph: ${message}`);
};

export function parseTlcValue(text) {
  if (text === "TRUE") return true;
  if (text === "FALSE") return false;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^"(?:\\.|[^"\\])*"$/.test(text)) return JSON.parse(text);
  return fail(`unsupported TLC value ${text.slice(0, 40)}`);
}

const FIELD = /^\/\\ (\w+) = (.+)$/;

export function parseTlcState(label) {
  const s = {};
  for (const line of label.split("\n")) {
    const m = FIELD.exec(line);
    if (!m) fail(`unparsed TLC field ${line.slice(0, 40)}`);
    if (Object.prototype.hasOwnProperty.call(s, m[1])) fail(`variable ${m[1]} twice in one state`);
    s[m[1]] = parseTlcValue(m[2]);
  }
  return s;
}

export function canonicalize(records, transitions, initial) {
  if (initial.length !== 1) fail(`expected exactly one initial state, found ${initial.length}`);
  const first = records.values().next();
  if (first.done) fail("no states");
  const variables = Object.keys(first.value).sort(byCodeUnits);
  const want = JSON.stringify(variables);
  const nodes = [...records].map(([id, s]) => {
    if (JSON.stringify(Object.keys(s).sort(byCodeUnits)) !== want) fail(`state ${id} has other variables`);
    const tuple = variables.map((v) => s[v]);
    return { id, tuple, text: JSON.stringify(tuple) };
  });
  nodes.sort((a, b) => byCodeUnits(a.text, b.text));
  for (let k = 1; k < nodes.length; k++) if (nodes[k].text === nodes[k - 1].text) fail("two ids name the same state");
  const order = new Map(nodes.map((n, i) => [n.id, i]));
  const columns = variables.map((_, i) => [...new Set(nodes.map((n) => JSON.stringify(n.tuple[i])))].sort(byCodeUnits).map((t) => JSON.parse(t)));
  const dictionaries = columns.map((col) => new Map(col.map((v, i) => [JSON.stringify(v), i])));
  const actions = [...new Set(transitions.map((t) => t[1]))].sort(byCodeUnits);
  const actionIndex = new Map(actions.map((a, i) => [a, i]));
  const times = new Map();
  const edges = [];
  for (const [from, label, to] of transitions) {
    const a = order.get(from);
    const b = order.get(to);
    if (a === undefined || b === undefined) fail(`transition ${from} -> ${to} names an unknown state`);
    const edge = [a, actionIndex.get(label), b];
    const key = edge.join(",");
    const n = times.get(key);
    times.set(key, (n ?? 0) + 1);
    if (n === undefined) edges.push(edge);
  }
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  // Each edge produced more than once, as [index into edges, times produced]: kept beside the graph, not in it.
  const repeated = edges.flatMap((e, i) => {
    const n = times.get(e.join(","));
    return n > 1 ? [[i, n]] : [];
  });
  const init = order.get(initial[0]);
  if (init === undefined) fail("the initial state is not a state");
  return {
    graph: {
      format: GRAPH_FORMAT,
      variables,
      columns,
      actions,
      initial: init,
      states: nodes.map((n) => n.tuple.map((v, i) => dictionaries[i].get(JSON.stringify(v)))),
      edges,
    },
    occurrences: transitions.length,
    repeated,
  };
}

const QUOTED = '("(?:\\\\.|[^"\\\\])*")';
const NODE = new RegExp(`^(-?\\d+) \\[label=${QUOTED}(?:,tooltip=${QUOTED})?(,style = filled)?\\];?$`);
const EDGE = new RegExp(`^(-?\\d+) -> (-?\\d+) \\[label=${QUOTED},color="black",fontcolor="black"\\];$`);

export function canonicalFromDot(dot) {
  const records = new Map();
  const transitions = [];
  const initial = [];
  for (const line of dot.split("\n")) {
    let m = EDGE.exec(line);
    if (m) {
      transitions.push([m[1], JSON.parse(m[3]), m[2]]);
      continue;
    }
    m = NODE.exec(line);
    if (m) {
      const label = JSON.parse(m[2]);
      if (m[3] !== undefined && JSON.parse(m[3]) !== label) fail("a TLC tooltip differs from its state label");
      if (records.has(m[1])) fail(`TLC id ${m[1]} twice`);
      records.set(m[1], parseTlcState(label));
      if (m[4]) initial.push(m[1]);
      continue;
    }
    if (line.includes("label=")) fail(`unparsed TLC record ${line.slice(0, 60)}`);
  }
  return canonicalize(records, transitions, initial);
}

export const serializeGraph = (g) => `${JSON.stringify(g)}\n`;

/**
 * TLC's counterexample from a log: [{action, state}], initial state first (action null). Handles both "The behavior
 * up to this point is:" traces and "violated by the initial state:" (one state, no "State 1:" header).
 */
export function parseTlcTrace(log) {
  const lines = log.split(/\r?\n/);
  const out = [];
  const readState = (start) => {
    const fields = [];
    let k = start;
    while (k < lines.length && lines[k].startsWith("/\\ ")) fields.push(lines[k++]);
    return { state: fields.length ? parseTlcState(fields.join("\n")) : null, next: k };
  };
  for (let k = 0; k < lines.length; k++) {
    if (/is violated by the initial state:$/.test(lines[k])) {
      const { state } = readState(k + 1);
      return state ? [{ action: null, state }] : [];
    }
    const header = /^State (\d+): <(.*)>$/.exec(lines[k]);
    if (!header) continue;
    if (Number(header[1]) !== out.length + 1) fail(`TLC trace state ${header[1]} out of order`);
    const action = header[2] === "Initial predicate" ? null : header[2].split(" ")[0];
    const { state, next } = readState(k + 1);
    if (!state) fail(`TLC trace state ${header[1]} has no fields`);
    out.push({ action, state });
    k = next - 1;
  }
  return out;
}

/** CONSTANTS, INVARIANTS and PROPERTY names from a .cfg (the subset these models use). */
export function parseConfig(text) {
  const out = { specification: null, constants: {}, invariants: [], properties: [] };
  let section = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\\\*.*$/, "").trim();
    if (!line) continue;
    const head = /^(SPECIFICATION|CONSTANTS?|INVARIANTS?|PROPERTY|PROPERTIES)\b\s*(.*)$/.exec(line);
    let rest = line;
    if (head) {
      section = head[1].replace(/S$/, "").replace(/IE$/, "Y");
      rest = head[2];
      if (!rest) continue;
    }
    if (section === "SPECIFICATION") out.specification = rest;
    else if (section === "CONSTANT") {
      const m = /^(\w+)\s*=\s*(TRUE|FALSE|-?\d+)$/.exec(rest);
      if (!m) throw new Error(`unsupported constant line: ${rest}`);
      out.constants[m[1]] = m[2] === "TRUE" ? true : m[2] === "FALSE" ? false : Number(m[2]);
    } else if (section === "INVARIANT") out.invariants.push(...rest.split(/\s+/));
    else if (section === "PROPERTY") out.properties.push(...rest.split(/\s+/));
    else throw new Error(`unsupported config line: ${rest}`);
  }
  if (out.specification !== "Spec") throw new Error("every case config must use SPECIFICATION Spec");
  return out;
}
