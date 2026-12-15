/**
 * @jest-environment node
 *
 * The canonical form has two implementations: src/canonical-graph.ts (the add-on and its tests) and
 * scripts/tlc-graph.mjs (the TLC machine, no TypeScript). Both must give byte-identical JSON for the same TLC output,
 * and the explorer's own graph must canonicalize to the same bytes. The TLC parsers are checked on TLC-shaped text.
 */
import * as js from "../scripts/tlc-graph.mjs";
import { canonicalFromDot, canonicalFromExploration, explore, MODEL_IDS, OPENING_MODELS, serializeGraph, STR1_DESIGN, str1Spec, type Exploration, type State } from "../src";
import { loadCases, openingDir } from "./helpers/formal";

/** The exploration written the way TLC 2.19's `-dump dot,actionlabels` writes a graph, with made-up fingerprint ids. */
function asTlcDot(x: Exploration<State>, repeatFirstEdge = false): string {
  const id = (i: number) => String(-1_000_003 * (i + 7) + 13 * i * i);
  const label = (s: State) => x.variables.map((v) => `/\\ ${v} = ${typeof s[v] === "string" ? JSON.stringify(s[v]) : typeof s[v] === "boolean" ? (s[v] ? "TRUE" : "FALSE") : s[v]}`).join("\n");
  const lines = ["strict digraph DiskGraph {", "nodesep=0.35;", "subgraph cluster_graph {", 'color="white";'];
  x.states.forEach((s, i) => lines.push(`${id(i)} [label=${JSON.stringify(label(s))},tooltip=${JSON.stringify(label(s))}${x.initial.includes(i) ? ",style = filled]" : "];"}`));
  const edges = repeatFirstEdge ? [x.transitions[0]!, ...x.transitions] : x.transitions;
  for (const [a, act, b] of edges) lines.push(`${id(a)} -> ${id(b)} [label=${JSON.stringify(x.actionNames[act])},color="black",fontcolor="black"];`);
  lines.push("}", "}");
  return lines.join("\n");
}

/** Every case of every opening, as [opening/case, opening id, case]. */
const ALL = MODEL_IDS.flatMap((id) => loadCases(openingDir(id)).map((c) => [`${id}/${c.short}`, id, c] as const));
const graphOf = (c: typeof STR1_DESIGN) => explore(str1Spec(c, { invariants: [], properties: [] }));

describe("canonical graphs: TypeScript and JavaScript twins agree", () => {
  it.each(ALL)("%s: TS from DOT == JS from DOT == TS from the explorer, byte for byte, with the same repeated edges", (_, id, c) => {
    const x = explore(OPENING_MODELS[id].spec(c.cfg.constants, { invariants: [], properties: [] }));
    const dot = asTlcDot(x);
    const ours = canonicalFromExploration(x);
    const fromExplorer = serializeGraph(ours.graph);
    const ts = canonicalFromDot(dot);
    const plain = js.canonicalFromDot(dot);
    expect(serializeGraph(ts.graph)).toBe(fromExplorer);
    expect(js.serializeGraph(plain.graph)).toBe(fromExplorer);
    expect([ts.occurrences, ts.repeated, plain.occurrences, plain.repeated]).toEqual([ours.occurrences, ours.repeated, ours.occurrences, ours.repeated]);
    // Only MAG-1 has repeated edges (its Card and Motion, once per live supply).
    expect([id, ours.repeated.length > 0]).toEqual([id, id === "MAG-1"]);
  });

  it("a transition TLC writes twice is kept once, counted twice, and listed as repeated", () => {
    const x = graphOf(STR1_DESIGN);
    const once = canonicalFromDot(asTlcDot(x));
    const twice = canonicalFromDot(asTlcDot(x, true));
    expect([twice.occurrences - once.occurrences, serializeGraph(twice.graph) === serializeGraph(once.graph)]).toEqual([1, true]);
    expect([once.repeated.length, twice.repeated.length, twice.repeated[0]![1]]).toEqual([0, 1, 2]);
    const plain = js.canonicalFromDot(asTlcDot(x, true));
    expect([plain.occurrences, plain.repeated]).toEqual([twice.occurrences, twice.repeated]);
  });

  it("refuses what it can't read: a tooltip that differs, an unknown record, two initial states, an unsupported value", () => {
    const dot = asTlcDot(graphOf(STR1_DESIGN));
    const lines = dot.split("\n");
    const node = lines.findIndex((l) => l.includes("tooltip="));
    const tampered = [...lines];
    tampered[node] = tampered[node]!.replace(/tooltip="[^"]*?power = TRUE/, 'tooltip="/\\\\ power = FALSE');
    for (const f of [canonicalFromDot, js.canonicalFromDot]) {
      expect(() => f(tampered.join("\n"))).toThrow(/tooltip differs/);
      expect(() => f(`${dot}\nlegend [label="x", shape=box];`)).toThrow(/unparsed TLC record/);
      expect(() => f(dot.replace(/\];$/m, ",style = filled]"))).toThrow(/exactly one initial state/);
    }
    expect(() => js.parseTlcValue("{1, 2}")).toThrow(/unsupported TLC value/);
  });
});

describe("TLC text parsers", () => {
  const fields = (power: string, exitReq: string) => [`/\\ cause = "none"`, `/\\ exitReq = "${exitReq}"`, `/\\ power = ${power}`];

  it("reads a behaviour trace: initial predicate first, then each action by name", () => {
    const log = ["Error: Invariant AuthorizedRelease is violated.", "Error: The behavior up to this point is:", "State 1: <Initial predicate>", ...fields("TRUE", "none"), "",
      "State 2: <OutsidePress line 36, col 2 to line 37, col 64 of module STR1Opening>", ...fields("TRUE", "outside"), "", "24 states generated, 18 distinct states found, 13 states left on queue."].join("\n");
    expect(js.parseTlcTrace(log)).toEqual([
      { action: null, state: { cause: "none", exitReq: "none", power: true } },
      { action: "OutsidePress", state: { cause: "none", exitReq: "outside", power: true } },
    ]);
  });

  it("reads a violation by the initial state as a one-state trace", () => {
    const log = ["Computing initial states...", "Error: Invariant SecureAtRest is violated by the initial state:", ...fields("FALSE", "none"), "", "Finished in 00s"].join("\n");
    expect(js.parseTlcTrace(log)).toEqual([{ action: null, state: { cause: "none", exitReq: "none", power: false } }]);
  });

  // #877 review: a Windows checkout with core.autocrlf gives the .cfg files CRLF; the comment then kept its \r and read
  // as an unsupported line. .gitattributes now checks formal/ out as LF; the parser reads either anyway.
  it("reads a config with CRLF line endings the same as with LF", () => {
    const lf = ["\\* STATED model settings; a comment line", "SPECIFICATION Spec", "CONSTANTS", "  StrikeTime = 4 \\* ticks", "  OutsideToRex = FALSE", "INVARIANT TypeOK SecureAtRest", "PROPERTY FreeEgress", ""].join("\n");
    const crlf = lf.replace(/\n/g, "\r\n");
    expect(js.parseConfig(crlf)).toEqual(js.parseConfig(lf));
    expect(js.parseConfig(crlf)).toEqual({ specification: "Spec", constants: { StrikeTime: 4, OutsideToRex: false }, invariants: ["TypeOK", "SecureAtRest"], properties: ["FreeEgress"] });
  });

  it.each(ALL)("parses %s: SPECIFICATION Spec, the opening's constants, TypeOK first", (name, id, c) => {
    expect([name, c.cfg.specification, Object.keys(c.cfg.constants).sort(), c.cfg.invariants[0]]).toEqual([name, "Spec", Object.keys(OPENING_MODELS[id].design).sort(), "TypeOK"]);
    if (c.short === "design") expect(c.cfg.properties).toEqual([...OPENING_MODELS[id].designProperties]);
  });
});
