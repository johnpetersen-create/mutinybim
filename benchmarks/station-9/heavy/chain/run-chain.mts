/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * Heavy tier: rebuild Station 9 from its public chain steps, the way a person runs scripts in the editor (each
 * step sees the model the last one left), then run every step a second time on the result. A step that edits
 * its own output on the second pass is not idempotent. Compares the result with expected.json.
 *
 *   node node_modules/tsx/dist/cli.mjs benchmarks/station-9/heavy/chain/run-chain.mts <out-dir> [--trace-reads] [step.ts ...]
 *
 * With no steps given it runs STEPS.txt. Writes <out-dir>/chain-model.json, chain-steps.json and chain-summary.json
 * (the counts bisect.mts compares).
 * --trace-reads also records what each step read: its source file (path and digest), the reads it declared, the
 * model it was given (element count and digest) and the model it ran on; and writes chain-reads.json with the files
 * the runner itself read. Each digest is algorithm-tagged ("sha512:<hex>"). The model is the same with or without it;
 * without it, a chain-reads.json left in <out-dir> by an earlier traced run is removed.
 * Exit codes: 0 matches expected.json; 1 differs; 3 setup error or a step was refused on its first pass.
 * Node prints one ExperimentalWarning for stripTypeScriptTypes; --no-warnings hides it.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { contentDigestOf, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { checkScriptOutput, resolveValues, runScript, sliceModel } from "@permitzip/bim-script";
import { serverProtocol } from "../../../../packages/bim-sync/src/protocol-version.ts";
import { rewriteLine, TypeOwners } from "./type-owners.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const [outDir, ...args] = process.argv.slice(2);
const traceReads = args.includes("--trace-reads");
const given = args.filter((a) => a !== "--trace-reads");
if (!outDir || outDir.startsWith("--")) {
  console.error("usage: run-chain.mts <out-dir> [--trace-reads] [step.ts ...]");
  process.exit(3);
}
const REPO = resolve(HERE, "..", "..", "..", "..");
// The trace's digests: algorithm-tagged ("sha512:<hex>"), as CONTENT_DIGEST_RE reads them.
const digest = (data: string | Buffer) => contentDigestOf(data);
// A path as the trace writes it: from the repository root with forward slashes, or absolute if it is outside.
const tracePath = (file: string) => {
  const rel = relative(REPO, file);
  return rel.startsWith("..") || isAbsolute(rel) ? file.replace(/\\/g, "/") : rel.split(sep).join("/");
};
// The files the runner reads itself, recorded with --trace-reads.
// Each is read once, and what was hashed is what was parsed.
const runnerReads: { path: string; digest: string }[] = [];
const readTraced = async (file: string): Promise<Buffer> => {
  const bytes = readFileSync(file);
  if (traceReads) runnerReads.push({ path: tracePath(file), digest: await digest(bytes) });
  return bytes;
};
const steps = given.length
  ? given.map((s) => resolve(s))
  : (await readTraced(join(HERE, "STEPS.txt"))).toString("utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => join(HERE, l));
const expected = JSON.parse((await readTraced(join(HERE, "expected.json"))).toString("utf8"));

installFirstPartyAddOns();
// Load each step as ESM with its kit import pointed at the very module this runner imported. Importing the .ts
// file directly gives the step its own (CommonJS) copy of the kit, which can't see the running script's context:
// level names then stop resolving ("Element Second floor does not exist").
const KIT_URL = JSON.stringify(import.meta.resolve("@permitzip/bim-script"));
async function load(source: string): Promise<any> {
  const js = stripTypeScriptTypes(source).replace(/(["'])@permitzip\/bim-script\1/g, KIT_URL);
  return (await import("data:text/javascript;base64," + Buffer.from(js, "utf8").toString("base64"))).default;
}
const FEATURES = serverProtocol().features;
let model: any = { modelId: "station9", revision: 0, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const log: any[] = [];
// Which step made each part type; a different step that saves or deletes it is named in the report (idea 238).
const owners = new TypeOwners();
const t0 = performance.now();

for (const [pass, file] of [...steps.map((f) => [1, f] as const), ...steps.map((f) => [2, f] as const)]) {
  const source = readFileSync(file, "utf8");
  const def = await load(source);
  if (!def?.manifest) {
    console.error(`SETUP ERROR: ${basename(file)} is not a defineScript(...) default export`);
    process.exit(3);
  }
  const slice = sliceModel(model, def.manifest.reads, [], FEATURES);
  // What this step read: the bill of evidence for its output (--trace-reads).
  const reads = traceReads
    ? {
        source: { path: tracePath(file), digest: await digest(source) },
        declared: def.manifest.reads,
        slice: { elements: Object.keys(slice.elements ?? {}).length, digest: await digest(JSON.stringify(slice)) },
        modelIn: { revision: model.revision, digest: await digest(JSON.stringify(model)) },
      }
    : undefined;
  const values = resolveValues(def.manifest, {});
  const output: any = await runScript(def, { slice, values, scriptHash: createHash("sha256").update(source).digest("hex") });
  let after = model;
  const check: any = checkScriptOutput(model, output, { features: FEATURES, pictures: false, onAfterEdits: (m: any) => { after = m; } });
  if (!check.ok) {
    const why = JSON.stringify(check).slice(0, 300);
    if (pass === 1) {
      console.error(`SETUP ERROR: ${basename(file)} refused on its first pass: ${why}`);
      process.exit(3);
    }
    log.push({ pass, step: basename(file), refused: why, ...(reads ? { reads } : {}) });
    console.log(`[pass 2] ${basename(file)}: REFUSED on its own output`);
    continue;
  }
  const rewrites = owners.observe(basename(file), pass, model.elements, after.elements);
  model = after;
  const edits = output.steps ?? 0;
  log.push({ pass, step: basename(file), edits, ...(reads ? { reads } : {}), ...(rewrites.length ? { rewroteTypes: rewrites.map((r) => ({ typeId: r.typeId, owner: r.owner, change: r.change })) } : {}) });
  console.log(`${pass === 2 ? "[pass 2] " : ""}${basename(file)}: ${edits} edits, ${Object.keys(model.elements).length} elements`);
}

mkdirSync(outDir, { recursive: true });
// A chain-reads.json from an earlier traced run into this folder doesn't describe this run; a traced run writes its own.
rmSync(join(outDir, "chain-reads.json"), { force: true });
const text = JSON.stringify(model) + "\n";
writeFileSync(join(outDir, "chain-model.json"), text);
writeFileSync(join(outDir, "chain-steps.json"), JSON.stringify(log, null, 2) + "\n");
const kinds: Record<string, number> = {};
for (const el of Object.values(model.elements) as any[]) kinds[el.kind] = (kinds[el.kind] ?? 0) + 1;
const got = {
  elements: Object.keys(model.elements).length,
  kinds: Object.fromEntries(Object.entries(kinds).sort()),
  pass2Edits: log.filter((s) => s.pass === 2).reduce((a, s) => a + (s.edits ?? 0), 0),
  pass2Refused: log.filter((s) => s.pass === 2 && s.refused).length,
  sha256: createHash("sha256").update(text).digest("hex"),
};

// Every element the steps built must match the public export, and every exported element must be built. An element
// is identical; or differs only in the form of an internal reference (see refForm); or differs only in fields that
// steps left out of the public chain write (expected.leftOutWrites); or is listed under an engine change that landed
// after the export (expected.engineChanges, by element id and pull request); anything else is unexplained.
const tally = { identical: 0, refFormOnly: 0, leftOutOnly: 0, engineChange: 0, notBuilt: 0, unexplained: 0 };
const unexplained: string[] = [];
// Each listed element names the fields that may differ, or "not built" (the export has it, the engine no longer makes
// it) or "added" (the engine makes it, the export doesn't). A listed element that no longer differs is unexplained too.
const listed = new Map<string, { pr: number; allow: string[] | "not built" | "added" }>();
for (const c of expected.engineChanges?.byPullRequest ?? [])
  for (const [id, allow] of Object.entries(c.elements as Record<string, string[] | "not built" | "added">)) listed.set(id, { pr: c.pr, allow });
const seen = new Set<string>();
try {
  const { gunzipSync } = await import("node:zlib");
  const pub = JSON.parse(gunzipSync(await readTraced(join(HERE, "..", "..", "model", "station9-c44-public.json.gz"))).toString("utf8"));
  const allowed: Record<string, Record<string, string>> = expected.leftOutWrites?.byKind ?? {};
  // refForm: a step that builds a reference at run time keeps the part it appends ("[internal ref]#A101-r02c01"),
  // where the export replaced file and fragment together. Both compare as "[internal ref]".
  const refForm = (s: string) => s.replace(/#\[internal ref\]/g, "").replace(/\[internal ref\][#\w/\-.,]*/g, "[internal ref]");
  const canon = (v: unknown, norm: boolean): unknown =>
    typeof v === "string" ? (norm ? refForm(v) : v)
    : Array.isArray(v) ? v.map((x) => canon(x, norm))
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, canon(x, norm)])) : v;
  // A text value holds at most 400 characters, so a step runs a long note on into station9_note_2 to _4. The step
  // splits the scrubbed text, the export scrubbed the split text: the split point can move. Compare the joined note.
  const NOTE = ["station9_note", "station9_note_2", "station9_note_3", "station9_note_4"];
  const differing = (el: any, ex: any, norm: boolean) => {
    const same = (a: unknown, b: unknown) => JSON.stringify(canon(a, norm)) === JSON.stringify(canon(b, norm));
    const joined = (v: any) => NOTE.map((k) => v?.[k] ?? "").join("");
    const notesAgree = same(joined(el.values), joined(ex.values));
    const fields: string[] = [];
    for (const f of new Set([...Object.keys(el), ...Object.keys(ex)])) {
      if (f === "values") {
        for (const v of new Set([...Object.keys(el.values ?? {}), ...Object.keys(ex.values ?? {})]))
          if (!(notesAgree && NOTE.includes(v)) && !same(el.values?.[v], ex.values?.[v])) fields.push(`values.${v}`);
      } else if (!same(el[f], ex[f])) fields.push(f);
    }
    return fields;
  };
  for (const [id, el] of Object.entries(model.elements) as [string, any][]) {
    const ex = pub.elements[id];
    if (!ex) {
      if (listed.has(id)) seen.add(id);
      if (listed.get(id)?.allow === "added") tally.engineChange++;
      else { tally.unexplained++; unexplained.push(`${id}: not in the export`); }
      continue;
    }
    if (!differing(el, ex, false).length) { tally.identical++; continue; }
    const left = differing(el, ex, true);
    if (!left.length) { tally.refFormOnly++; continue; }
    const bad = left.filter((f) => !allowed[el.kind]?.[f]);
    if (!bad.length) { tally.leftOutOnly++; continue; }
    if (listed.has(id)) seen.add(id);
    const allow = listed.get(id)?.allow;
    const still = Array.isArray(allow) ? bad.filter((f) => !allow.includes(f)) : bad;
    if (Array.isArray(allow) && !still.length) { tally.engineChange++; continue; }
    tally.unexplained++;
    unexplained.push(`${id} (${el.kind}): ${still.join(", ")}`);
  }
  for (const id of Object.keys(pub.elements)) {
    if (model.elements[id]) continue;
    if (listed.has(id)) seen.add(id);
    if (listed.get(id)?.allow === "not built") tally.engineChange++;
    else { tally.notBuilt++; unexplained.push(`${id}: in the export, not built`); }
  }
  for (const [id, { pr }] of listed) if (!seen.has(id)) { tally.unexplained++; unexplained.push(`${id}: listed under #${pr}, but builds as the export does`); }
} catch (e) {
  console.error(`SETUP ERROR: cannot read the public export: ${(e as Error).message}`);
  process.exit(3);
}
if (traceReads) {
  const stepFiles = [...new Map(log.map((s) => [JSON.stringify([s.reads.source.path, s.reads.source.digest]), s.reads.source])).values()];
  writeFileSync(join(outDir, "chain-reads.json"), JSON.stringify({ runner: runnerReads, steps: stepFiles }, null, 2) + "\n");
}
// The counts bisect.mts compares, for a script to read.
writeFileSync(join(outDir, "chain-summary.json"), JSON.stringify({ elements: got.elements, unexplained: tally.unexplained + tally.notBuilt, tally, sha256: got.sha256 }, null, 2) + "\n");
const exportDetail = `${tally.identical} identical, ${tally.refFormOnly} reference form only, ${tally.leftOutOnly} left-out steps' fields only, ${tally.engineChange} listed engine changes, ${tally.notBuilt} not built, ${tally.unexplained} unexplained`;

const want = given.length ? null : expected;
const same3 = (got: typeof tally, w: any) => !w || (["identical", "refFormOnly", "leftOutOnly", "engineChange", "notBuilt"] as const).every((k) => got[k] === (w[k] ?? 0));
const rows: [string, boolean, string][] = want
  ? [
      ["elements", got.elements === want.elements, `${got.elements} (expected ${want.elements})`],
      ["kinds", JSON.stringify(got.kinds) === JSON.stringify(want.kinds), JSON.stringify(got.kinds)],
      ["second pass", got.pass2Edits === 0 && got.pass2Refused === 0, `${got.pass2Edits} edits, ${got.pass2Refused} refused`],
      ["matches export", tally.unexplained === 0 && tally.notBuilt === 0 && same3(tally, want.matchesExport), exportDetail],
      ["model sha256", got.sha256 === want.sha256, `${got.sha256.slice(0, 16)} (expected ${String(want.sha256).slice(0, 16)})`],
    ]
  : [["matches export", tally.unexplained === 0 && tally.notBuilt === 0, exportDetail]];
console.log(`\nStation 9 heavy tier, chain rebuild (${steps.length} steps, ${Math.round(performance.now() - t0)} ms)\n`);
for (const [name, ok, detail] of rows) console.log(`  ${ok ? "PASS" : "FAIL"}  ${name.padEnd(18)} ${detail}`);
console.log("");
// Not a pass/fail check: a step may mean to change another step's type. The report makes the change visible.
console.log(`  part types saved or deleted by a step other than the one that made them: ${owners.rewrites.length}`);
for (const r of owners.rewrites.slice(0, 20)) console.log(`    ${rewriteLine(r)}`);
if (owners.rewrites.length > 20) console.log(`    ... and ${owners.rewrites.length - 20} more (chain-steps.json lists them all)`);
console.log("");
for (const u of unexplained.slice(0, 20)) console.log(`  unexplained: ${u}`);
if (unexplained.length > 20) console.log(`  ... and ${unexplained.length - 20} more`);
process.exit(rows.every((r) => r[1]) ? 0 : 1);
