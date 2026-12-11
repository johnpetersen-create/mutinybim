#!/usr/bin/env node
// Runs every modelled-opening case through TLC and dumps each configuration's complete state graph.
//
//   TLA2TOOLS=/abs/path/tla2tools.jar [JAVA=java] node scripts/check.mjs [--only MOR-1,STA-1] [--list] [--no-graphs]
//
// A pass case passes only when TLC exits 0 having finished the search with no error. A fault case passes only when
// TLC reports its EXACT named property, exits with the invariant (12) or action-property (13) code, and gives a
// counterexample of the expected length. Parser errors, incomplete searches, deadlocks and a missing or unpinned jar
// are errors. Every result is evidence about a bounded design model, never an installation approval.
//
// Writes, per opening: results.json, proof/<case>.txt (TLC's log with staging paths replaced), and
// graph/<case>.graph.json (canonical complete graph, scripts/tlc-graph.mjs). A graph bigger than
// GRAPH_FILE_LIMIT_BYTES is not written: the receipt pins it by the SHA-256 of its canonical JSON (file null), as it
// pins every graph. Each graph entry also pins the repeated-edge list (edges TLC produced more than once, with their
// counts). The jar is never committed: it is fetched separately and pinned here by SHA-256.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalFromDot, GRAPH_FILE_LIMIT_BYTES, parseConfig, parseTlcTrace, serializeGraph } from "./tlc-graph.mjs";

// TLC2 Version 2.19 of 08 August 2024 (rev: 5a47802), the tla2tools.jar of the tlaplus v1.7.4 release (MIT).
const TLA2TOOLS_URL = "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar";
const TLA2TOOLS_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const parts = join(root, "formal", "parts");
const openings = join(root, "formal", "openings");
const argv = process.argv.slice(2);
const java = process.env.JAVA || "java";
const timeout = Number(process.env.TLC_TIMEOUT_MS || 240000);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const shaFile = (file) => sha(readFileSync(file));
const onlyAt = argv.indexOf("--only");
const only = onlyAt < 0 ? null : (argv[onlyAt + 1] || "").split(",").filter(Boolean);
if (only && only.length === 0) throw new Error("--only needs one or more opening ids, comma-separated");

function loadCases() {
  const modules = readdirSync(parts).filter((f) => f.endsWith(".tla")).sort();
  const ids = readdirSync(openings).filter((n) => existsSync(join(openings, n, "cases.json"))).sort();
  for (const o of only ?? []) if (!ids.includes(o)) throw new Error(`unknown opening: ${o}`);
  const cases = [];
  for (const opening of ids) {
    if (only && !only.includes(opening)) continue;
    const dir = join(openings, opening);
    const rows = JSON.parse(readFileSync(join(dir, "cases.json"), "utf8"));
    const seen = new Set();
    for (const raw of rows) {
      const id = raw.id.startsWith(`${opening}/`) ? raw.id.slice(opening.length + 1) : raw.id;
      if (!/^[A-Za-z0-9_-]+$/.test(id) || !/^[A-Za-z0-9_]+$/.test(raw.module)) throw new Error(`invalid case or module name in ${opening}`);
      if (seen.has(id)) throw new Error(`duplicate case ${opening}/${id}`);
      seen.add(id);
      if (basename(raw.config) !== raw.config || !raw.config.endsWith(".cfg")) throw new Error("a config must be a local .cfg file name");
      if (!modules.includes(`${raw.module}.tla`)) throw new Error(`missing module ${raw.module}`);
      if (!existsSync(join(dir, raw.config))) throw new Error(`missing config ${raw.config}`);
      if (!["pass", "invariant", "action"].includes(raw.expected.kind)) throw new Error("unknown expected verdict kind");
      if (raw.expected.kind !== "pass" && !raw.expected.name) throw new Error("a fault case needs a property name");
      cases.push({ ...raw, id, opening, dir });
    }
    const cfgs = readdirSync(dir).filter((n) => n.endsWith(".cfg")).sort();
    if (JSON.stringify(cfgs) !== JSON.stringify(rows.map((r) => r.config).sort())) throw new Error(`unlisted or duplicate configs in ${opening}`);
  }
  return { modules, cases };
}

function verdict(log, status) {
  const invariant = /Invariant (\w+) is violated/.exec(log);
  const action = /Action property (\w+) is violated/.exec(log);
  if (invariant) return { kind: "invariant", name: invariant[1] };
  if (action) return { kind: "action", name: action[1] };
  if (status === 0 && log.includes("No error has been found") && log.includes("Model checking completed")) return { kind: "pass" };
  return { kind: "execution-error" };
}

function runTlc(stage, scratch, tag, cfgFile, module, extra = []) {
  const args = ["-XX:-UsePerfData", "-XX:+UseParallelGC", "-Xmx768m", `-Djava.io.tmpdir=${scratch}`, "-cp", jar, "tlc2.TLC", "-workers", "1", "-seed", "1",
    "-metadir", join(scratch, `meta-${tag}`), ...extra, "-config", cfgFile, `${module}.tla`];
  const r = spawnSync(java, args, { cwd: stage, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  const log = (r.stdout || "") + (r.stderr || "") + (r.error ? `\nRUNNER ERROR: ${r.error.message}` : "");
  return { status: r.status, error: r.error, log };
}

const counts = (log) => {
  const m = [...log.matchAll(/([\d,]+) states generated, ([\d,]+) distinct states found, ([\d,]+) states left on queue/g)].pop();
  return m ? { generated: Number(m[1].replace(/,/g, "")), distinct: Number(m[2].replace(/,/g, "")), left: Number(m[3].replace(/,/g, "")) } : null;
};
const depthOf = (log) => {
  const m = /The depth of the complete state graph search is (\d+)/.exec(log);
  return m ? Number(m[1]) : null;
};

/** The graph configuration: the case's constants, no checks, deadlock allowed, as the graph exporter needs. */
const graphConfig = (constants) =>
  `INIT Init\nNEXT Next\nCHECK_DEADLOCK FALSE\nCONSTANTS\n${Object.entries(constants).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => ` ${k} = ${typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : v}`).join("\n")}\n`;

const { modules, cases } = loadCases();
if (argv.includes("--list")) {
  for (const c of cases) console.log(`${c.opening}/${c.id}: ${c.expected.kind} ${c.expected.name ?? ""}`);
  process.exit(0);
}
const jar = resolve(process.env.TLA2TOOLS || "");
if (!process.env.TLA2TOOLS || !existsSync(jar)) throw new Error(`set TLA2TOOLS to the absolute path of tla2tools.jar (${TLA2TOOLS_URL})`);
const jarSha = shaFile(jar);
if (jarSha !== TLA2TOOLS_SHA256) throw new Error(`tla2tools.jar is not the pinned build: sha256 ${jarSha}, want ${TLA2TOOLS_SHA256}`);

const scratch = mkdtempSync(join(tmpdir(), "door-detailer-tlc-"));
const stage = join(scratch, "modules");
mkdirSync(stage);
for (const name of modules) copyFileSync(join(parts, name), join(stage, name));
const moduleSha256 = Object.fromEntries(modules.map((n) => [n, shaFile(join(parts, n))]));
const normalize = (log) => log.split(stage).join("<TLC-stage>").split(scratch).join("<TLC-scratch>").split(jar).join("<TLA2TOOLS>").replace(/\[pid: \d+\]/g, "[pid]");
let failed = false;
let tool = null;
const byOpening = new Map();

try {
  for (const c of cases) {
    const cfgText = readFileSync(join(c.dir, c.config), "utf8");
    const cfg = parseConfig(cfgText);
    const staged = join(stage, `${c.opening}_${c.config}`);
    writeFileSync(staged, cfgText);
    const run = runTlc(stage, scratch, `${c.opening}_${c.id}`, staged, c.module);
    tool = tool || (/TLC2 Version ([^\n]+)/.exec(run.log) || [])[1] || null;
    const actual = verdict(run.log, run.status);
    const trace = actual.kind === "pass" || actual.kind === "execution-error" ? [] : parseTlcTrace(run.log);
    const n = counts(run.log);
    const wantExit = c.expected.kind === "pass" ? 0 : c.expected.kind === "invariant" ? 12 : 13;
    const matched = !run.error && run.status === wantExit && actual.kind === c.expected.kind &&
      (c.expected.kind === "pass" ? n !== null && n.left === 0 : actual.name === c.expected.name && trace.length > 0 &&
        (c.expected.witnessStates === undefined || trace.length === c.expected.witnessStates));
    const record = { id: c.id, config: c.config, configSha256: sha(cfgText), expected: c.expected, actual, exit: run.status, matched,
      generated: n?.generated ?? null, distinct: n?.distinct ?? null, depth: depthOf(run.log), traceStates: trace.length, trace };
    const proof = join(c.dir, "proof");
    mkdirSync(proof, { recursive: true });
    writeFileSync(join(proof, `${c.id}.txt`), normalize(run.log));
    console.log(`${matched ? "OK" : "UNEXPECTED"} ${c.opening}/${c.id}: ${actual.name || actual.kind}; exit ${run.status}; ${record.generated ?? "-"}/${record.distinct ?? "-"} states; witness ${trace.length}`);
    if (!matched) {
      failed = true;
      console.error(normalize(run.log).slice(-3000));
    }
    const entry = byOpening.get(c.opening) || { cases: [], graphs: [] };
    entry.cases.push(record);
    byOpening.set(c.opening, entry);

    if (argv.includes("--no-graphs")) continue;
    const gcfg = graphConfig(cfg.constants);
    const gfile = join(stage, `${c.opening}_${c.id}.graph.cfg`);
    writeFileSync(gfile, gcfg);
    const dotFile = join(scratch, `${c.opening}_${c.id}.dot`);
    const g = runTlc(stage, scratch, `${c.opening}_${c.id}_graph`, gfile, c.module, ["-dump", "dot,actionlabels", dotFile]);
    const gn = counts(g.log);
    const complete = !g.error && g.status === 0 && g.log.includes("Model checking completed. No error has been found.") && gn !== null && gn.left === 0;
    if (!complete) {
      failed = true;
      console.error(`GRAPH FAILED ${c.opening}/${c.id}\n${normalize(g.log).slice(-3000)}`);
      continue;
    }
    const { graph, occurrences, repeated } = canonicalFromDot(readFileSync(dotFile, "utf8"));
    const text = serializeGraph(graph);
    const bytes = Buffer.byteLength(text);
    const repeatedText = JSON.stringify(repeated);
    const want = c.completeGraph;
    const agrees = graph.states.length === gn.distinct && occurrences + 1 === gn.generated &&
      (!want || (want.generated === gn.generated && want.states === gn.distinct && want.edges === graph.edges.length));
    if (!agrees) failed = true;
    mkdirSync(join(c.dir, "graph"), { recursive: true });
    const graphFile = bytes <= GRAPH_FILE_LIMIT_BYTES ? `graph/${c.id}.graph.json` : null;
    if (graphFile) writeFileSync(join(c.dir, graphFile), text);
    writeFileSync(join(proof, `${c.id}.graph.txt`), normalize(g.log));
    entry.graphs.push({ id: c.id, file: graphFile, bytes, sha256: sha(text), graphConfigSha256: sha(gcfg), generated: gn.generated, states: graph.states.length,
      edges: graph.edges.length, occurrences, repeatedEdges: repeated.length, repeatedSha256: sha(repeatedText), depth: depthOf(g.log), agreesWithCases: agrees });
    console.log(`${agrees ? "GRAPH" : "GRAPH MISMATCH"} ${c.opening}/${c.id}: ${gn.generated} generated, ${graph.states.length} states, ${graph.edges.length} labelled edges, ${repeated.length} repeated, sha256 ${sha(text).slice(0, 16)}${graphFile ? "" : ` (${bytes} bytes: pinned by hash, no file)`}`);
  }
  // Evidence must not bind a source that changed while TLC ran.
  for (const [name, pin] of Object.entries(moduleSha256)) {
    if (shaFile(join(parts, name)) !== pin) {
      failed = true;
      console.error(`SOURCE CHANGED DURING RUN: ${name}`);
    }
  }
  for (const [opening, entry] of byOpening) {
    const receipt = { schema: "door-detailer-tlc-results/v1", opening, tool, jarSha256: jarSha, jarUrl: TLA2TOOLS_URL, workers: 1, seed: 1, tickSeconds: 0.5,
      java: (spawnSync(java, ["-version"], { encoding: "utf8" }).stderr || "").split("\n")[0] || null, node: process.version,
      command: "TLA2TOOLS=/abs/path/tla2tools.jar node scripts/check.mjs", moduleSha256, casesSha256: shaFile(join(openings, opening, "cases.json")),
      allExpectedResultsMatched: entry.cases.length > 0 && entry.cases.every((r) => r.matched),
      // One complete graph per case, each agreeing; an empty list (--no-graphs, or a failed export) is not agreement.
      allGraphsAgree: entry.graphs.length === entry.cases.length && entry.graphs.every((g) => g.agreesWithCases),
      cases: entry.cases, graphs: entry.graphs,
      note: "A reproduced counterexample is a successful regression check, never a safe-design verdict. Design intent only." };
    writeFileSync(join(openings, opening, "results.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(failed ? "FAILED" : "ALL EXPECTED RESULTS MATCHED");
process.exitCode = failed ? 1 : 0;
